import path from 'node:path';
import * as XLSXNamespace from 'xlsx';
import WordExtractorModule from 'word-extractor';
import { extractText as extractPdfPagesWithUnpdf, getDocumentProxy } from 'unpdf';
import type { DocxBlockDTO, DocxPreviewDTO, DocxRunDTO, SpreadsheetPreviewDTO, SpreadsheetRowDTO } from '@teachcub/shared';
import { formatPptxOutlineText, parsePptxBuffer, readZipArchive } from './pptx-studio.js';

// Handle CJS/ESM interop cleanly in both tsx/Node and single-file esbuild bundles
const XLSX = ((XLSXNamespace as unknown as { default?: typeof XLSXNamespace }).default ||
  XLSXNamespace) as typeof XLSXNamespace;
const WordExtractorCtor = ((WordExtractorModule as unknown as { default?: unknown }).default ||
  WordExtractorModule) as new () => {
  extract(input: Buffer | string): Promise<{ getBody(): string }>;
};

export const BINARY_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico']);
export const TEXT_LIKE_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.csv',
  '.json',
  '.html',
  '.htm',
  '.xml',
  '.yml',
  '.yaml',
  '.py',
  '.ts',
  '.js',
  '.css',
  '.sql',
  '.sh',
  '.log'
]);
export const RICH_BINARY_DOC_EXTS = new Set(['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt']);

export function countMeaningfulChars(text: string): number {
  return (text.match(/[\u4e00-\u9fa5A-Za-z0-9]/g) || []).length;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    });
}

/**
 * Smart text decoder: supports UTF-8 (with/without BOM), UTF-16 LE/BE, and falls back
 * seamlessly to GB18030/GBK (common in Windows Excel CSV exports & legacy Chinese TXT files).
 */
export function decodeTextBufferSmart(buffer: Buffer): string {
  if (!buffer || buffer.byteLength === 0) return '';
  // UTF-8 BOM
  if (buffer.byteLength >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  // UTF-16LE BOM
  if (buffer.byteLength >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  // UTF-16BE BOM
  if (buffer.byteLength >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    for (let i = 0; i + 1 < swapped.length; i += 2) {
      const tmp = swapped[i]!;
      swapped[i] = swapped[i + 1]!;
      swapped[i + 1] = tmp;
    }
    return swapped.toString('utf16le').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return strictUtf8.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  } catch {
    try {
      const gb = new TextDecoder('gb18030').decode(buffer);
      return gb.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    } catch {
      return buffer.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    }
  }
}

/**
 * Extracts clean readable text from HTML while stripping <script>, <style>, <svg> & tags.
 */
export function extractHtmlText(rawHtml: string): string {
  if (!rawHtml) return '';
  const cleaned = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:t[dh])>/gi, ' | ')
    .replace(/<\/(?:p|div|section|article|header|footer|main|aside|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(cleaned)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/(\s*\|\s*){2,}/g, ' | ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ============================================================================
// Word (.docx with full Markdown tables via EOCD ZIP reader + legacy .doc OLE2)
// ============================================================================

function extractWordParagraphText(pXml: string): string {
  const withControls = pXml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
  const pieces: string[] = [];
  for (const m of withControls.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n|\t/g)) {
    if (m[0] === '\n' || m[0] === '\t') {
      pieces.push(m[0]);
    } else if (m[1]) {
      pieces.push(decodeXmlEntities(m[1]));
    }
  }
  return pieces.join('').replace(/[ \t]+\n/g, '\n').trim();
}

export interface DocxBodyBlockSlice {
  kind: 'p' | 'tbl';
  xml: string;
  start: number;
  end: number;
}

/**
 * Finds top-level <w:p> and <w:tbl> elements inside a container XML fragment in exact document order
 * with character offsets (properly handles nested tables inside cells without splitting prematurely).
 */
export function splitDocxBodyBlocksWithRanges(bodyXml: string): DocxBodyBlockSlice[] {
  const blocks: DocxBodyBlockSlice[] = [];
  const tagRe = /<(\/?)w:(p|tbl)(?=[\s/>])[^>]*>/g;
  let tblDepth = 0;
  let tblStart = -1;
  let pStart = -1;

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(bodyXml)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2] as 'p' | 'tbl';
    const isSelfClosing = !isClose && m[0].endsWith('/>');
    if (isSelfClosing) continue;

    if (tag === 'tbl') {
      if (!isClose) {
        if (tblDepth === 0) tblStart = m.index;
        tblDepth += 1;
      } else if (tblDepth > 0) {
        tblDepth -= 1;
        if (tblDepth === 0 && tblStart >= 0) {
          const end = m.index + m[0].length;
          blocks.push({ kind: 'tbl', xml: bodyXml.slice(tblStart, end), start: tblStart, end });
          tblStart = -1;
        }
      }
    } else if (tag === 'p' && tblDepth === 0) {
      if (!isClose) {
        if (pStart < 0) pStart = m.index;
      } else if (pStart >= 0) {
        const end = m.index + m[0].length;
        blocks.push({ kind: 'p', xml: bodyXml.slice(pStart, end), start: pStart, end });
        pStart = -1;
      }
    }
  }
  return blocks;
}

function splitDocxBodyBlocks(bodyXml: string): Array<{ kind: 'p' | 'tbl'; xml: string }> {
  return splitDocxBodyBlocksWithRanges(bodyXml).map(({ kind, xml }) => ({ kind, xml }));
}

function extractDirectXmlChildren(parentXml: string, tagName: string): string[] {
  const results: string[] = [];
  const re = new RegExp(`<(\\/?)w:${tagName}(?=[\\s/>])[^>]*>`, 'g');
  let depth = 0;
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(parentXml)) !== null) {
    const isClose = m[1] === '/';
    const isSelfClosing = !isClose && m[0].endsWith('/>');
    if (isSelfClosing) continue;
    if (!isClose) {
      if (depth === 0) start = m.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        results.push(parentXml.slice(start, m.index + m[0].length));
        start = -1;
      }
    }
  }
  return results;
}

function formatMarkdownTable(rows: string[][]): string {
  const nonEmpty = rows.filter((r) => r.some((cell) => cell.trim().length > 0));
  if (nonEmpty.length === 0) return '';
  const colCount = Math.min(40, Math.max(...nonEmpty.map((r) => r.length)));
  if (colCount === 0) return '';
  const escapeCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const normRow = (r: string[]) => {
    const out: string[] = [];
    for (let i = 0; i < colCount; i++) {
      out.push(escapeCell(r[i] || ''));
    }
    return `| ${out.join(' | ')} |`;
  };
  const lines: string[] = [normRow(nonEmpty[0]!)];
  lines.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
  for (let i = 1; i < nonEmpty.length; i++) {
    lines.push(normRow(nonEmpty[i]!));
  }
  return lines.join('\n');
}

function formatWordTableMarkdown(tblXml: string): string {
  const trList = extractDirectXmlChildren(tblXml, 'tr');
  const matrix: string[][] = [];
  for (const trXml of trList) {
    const tcList = extractDirectXmlChildren(trXml, 'tc');
    const rowCells: string[] = [];
    for (const tcXml of tcList) {
      const paras: string[] = [];
      for (const pm of tcXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
        const pt = extractWordParagraphText(pm[0]);
        if (pt) paras.push(pt);
      }
      rowCells.push(paras.join(' / '));
    }
    if (rowCells.some(Boolean)) {
      matrix.push(rowCells);
    }
  }
  return formatMarkdownTable(matrix);
}

/**
 * Full-fidelity DOCX extractor using Central-Directory ZIP parsing (immune to WPS/Word
 * data-descriptor streaming ZIPs) with proper Markdown table serialization for Word tables.
 */
export function extractDocxText(buffer: Buffer): string {
  try {
    const entries = readZipArchive(buffer);
    const docEntry = entries.get('word/document.xml');
    if (!docEntry) return '';
    const xml = docEntry.toString('utf8');
    const bodyMatch = xml.match(/<w:body[^>]*>([\s\S]*)<\/w:body>/);
    const bodyXml = bodyMatch ? bodyMatch[1]! : xml;

    const blocks = splitDocxBodyBlocks(bodyXml);
    const sections: string[] = [];
    for (const block of blocks) {
      if (block.kind === 'p') {
        const text = extractWordParagraphText(block.xml);
        if (text) sections.push(text);
      } else {
        const mdTable = formatWordTableMarkdown(block.xml);
        if (mdTable) sections.push(mdTable);
      }
    }

    // Optional footnotes (compactly appended if meaningful)
    const footEntry = entries.get('word/footnotes.xml');
    if (footEntry) {
      const footXml = footEntry.toString('utf8');
      const notes: string[] = [];
      for (const pm of footXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
        const t = extractWordParagraphText(pm[0]);
        if (t && countMeaningfulChars(t) >= 4) notes.push(t);
      }
      if (notes.length > 0) {
        sections.push(`【脚注】\n${notes.join('\n')}`);
      }
    }

    return sections.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  }
}

function detectWordHeadingLevel(pXml: string, plainText: string): number | null {
  const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(pXml);
  const pPr = pPrMatch ? pPrMatch[1]! : '';
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(pPr);
  const styleVal = (styleMatch?.[1] || '').trim();
  if (styleVal) {
    if (/^(?:Title|DocumentTitle|Subtitle)$/i.test(styleVal)) return 1;
    const hMatch = /(?:Heading|标题|Head|TOC)[^\d]*([1-4])/i.exec(styleVal);
    if (hMatch) return Math.min(4, Math.max(1, Number(hMatch[1])));
    const numOnly = /^([1-4])$/.exec(styleVal);
    if (numOnly) return Number(numOnly[1]);
  }
  const outlineMatch = /<w:outlineLvl\b[^>]*w:val="(\d+)"/.exec(pPr);
  if (outlineMatch) {
    const lvl = Number(outlineMatch[1]) + 1;
    if (lvl >= 1 && lvl <= 4) return lvl;
  }
  if (plainText.length >= 2 && plainText.length <= 42 && !/[。；！？]$/.test(plainText)) {
    const szMatch = /<w:sz\b[^>]*w:val="(\d+)"/.exec(pXml);
    const halfPts = szMatch ? Number(szMatch[1]) : 0;
    const hasBold = /<w:b(?:\s|\/|>)/.test(pXml) && !/<w:b\b[^>]*w:val="(?:0|false)"/.test(pXml);
    if (halfPts >= 32) return 1;
    if (halfPts >= 28 && hasBold) return 2;
    if (/^(?:第[一二三四五六七八九十百\d]+[章节部分条]|[一二三四五六七八九十]+、|\d+\.\d*\s+\S)/.test(plainText) && hasBold) {
      return /^第|\s*[一二三四五六七八九十]+、/.test(plainText) ? 2 : 3;
    }
  }
  return null;
}

function extractWordRuns(pXml: string): DocxRunDTO[] {
  const runs: DocxRunDTO[] = [];
  const runMatches = pXml.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g);
  for (const rm of runMatches) {
    const rXml = rm[1] || '';
    const rPrMatch = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(rXml);
    const rPr = rPrMatch ? rPrMatch[1]! : '';
    const bold = /<w:b(?:\s|\/|>)/.test(rPr) && !/<w:b\b[^>]*w:val="(?:0|false)"/.test(rPr);
    const italic = /<w:i(?:\s|\/|>)/.test(rPr) && !/<w:i\b[^>]*w:val="(?:0|false)"/.test(rPr);

    const normalized = rXml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
    const parts: string[] = [];
    for (const tm of normalized.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n|\t/g)) {
      if (tm[0] === '\n' || tm[0] === '\t') {
        parts.push(tm[0]);
      } else if (tm[1]) {
        parts.push(decodeXmlEntities(tm[1]));
      }
    }
    const text = parts.join('');
    if (!text) continue;
    const prev = runs[runs.length - 1];
    if (prev && Boolean(prev.bold) === bold && Boolean(prev.italic) === italic) {
      prev.text += text;
    } else {
      runs.push({ text, ...(bold ? { bold: true } : {}), ...(italic ? { italic: true } : {}) });
    }
  }
  return runs;
}

function extractWordTableStructured(tblXml: string): { headers: string[]; rows: string[][] } | null {
  const trList = extractDirectXmlChildren(tblXml, 'tr');
  const matrix: string[][] = [];
  for (const trXml of trList) {
    const tcList = extractDirectXmlChildren(trXml, 'tc');
    const rowCells: string[] = [];
    for (const tcXml of tcList) {
      const paras: string[] = [];
      for (const pm of tcXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
        const pt = extractWordParagraphText(pm[0]);
        if (pt) paras.push(pt);
      }
      rowCells.push(paras.join(' / '));
    }
    if (rowCells.some(Boolean)) {
      matrix.push(rowCells);
    }
  }
  if (matrix.length === 0) return null;
  const colCount = Math.min(30, Math.max(...matrix.map((r) => r.length)));
  const norm = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] || '');
  return {
    headers: norm(matrix[0]!),
    rows: matrix.slice(1, 200).map(norm)
  };
}

export function extractDocxStructuredPreview(buffer: Buffer, maxBlocks = 260): DocxPreviewDTO | null {
  try {
    const entries = readZipArchive(buffer);
    const docEntry = entries.get('word/document.xml');
    if (!docEntry) return null;
    const xml = docEntry.toString('utf8');
    const bodyMatch = xml.match(/<w:body[^>]*>([\s\S]*)<\/w:body>/);
    const bodyXml = bodyMatch ? bodyMatch[1]! : xml;
    const slices = splitDocxBodyBlocksWithRanges(bodyXml);

    const blocks: DocxBlockDTO[] = [];
    const headings: Array<{ blockIndex: number; level: number; text: string }> = [];
    let currentSection = '';
    let docTitle = '';
    let nonEmptyTotal = 0;

    for (let idx = 0; idx < slices.length; idx++) {
      const slice = slices[idx]!;
      if (slice.kind === 'p') {
        const text = extractWordParagraphText(slice.xml);
        if (!text) continue;
        nonEmptyTotal += 1;
        const level = detectWordHeadingLevel(slice.xml, text);
        const isList = /<w:numPr\b/.test(slice.xml) || /^[•·▪◦\-*]\s+/.test(text);
        if (level) {
          if (!docTitle && level === 1) docTitle = text;
          currentSection = text;
          headings.push({ blockIndex: idx, level, text });
          if (blocks.length < maxBlocks) {
            blocks.push({
              id: `blk-${idx}`,
              blockIndex: idx,
              kind: 'heading',
              level,
              text,
              sectionTitle: text
            });
          }
        } else if (blocks.length < maxBlocks) {
          const runs = extractWordRuns(slice.xml);
          const cleanText = isList ? text.replace(/^[•·▪◦\-*]\s+/, '') : text;
          const cleanRuns =
            isList && runs.length > 0
              ? runs
                  .map((r, rIdx) => (rIdx === 0 ? { ...r, text: r.text.replace(/^[•·▪◦\-*]\s+/, '') } : r))
                  .filter((r) => r.text.length > 0)
              : runs;
          blocks.push({
            id: `blk-${idx}`,
            blockIndex: idx,
            kind: isList ? 'list_item' : 'paragraph',
            text: cleanText,
            runs: cleanRuns.length > 0 ? cleanRuns : [{ text: cleanText }],
            sectionTitle: currentSection || undefined
          });
        }
      } else {
        const tbl = extractWordTableStructured(slice.xml);
        if (!tbl) continue;
        nonEmptyTotal += 1;
        if (blocks.length < maxBlocks) {
          blocks.push({
            id: `blk-${idx}`,
            blockIndex: idx,
            kind: 'table',
            table: tbl,
            sectionTitle: currentSection || undefined
          });
        }
      }
    }

    if (blocks.length === 0) return null;
    return {
      title: docTitle || headings[0]?.text || '',
      headings,
      blocks,
      totalBlocks: nonEmptyTotal,
      truncated: nonEmptyTotal > blocks.length
    };
  } catch {
    return null;
  }
}

export async function extractDocLegacyTextAsync(buffer: Buffer): Promise<string> {
  if (!buffer || buffer.byteLength === 0) return '';
  try {
    const extractor = new WordExtractorCtor();
    const doc = await extractor.extract(buffer);
    return String(doc.getBody() || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return '';
  }
}

// ============================================================================
// Excel (.xlsx & legacy .xls multi-sheet via SheetJS)
// ============================================================================

export function extractSpreadsheetText(buffer: Buffer, maxSheets = 20, maxRowsPerSheet = 500): string {
  if (!buffer || buffer.byteLength === 0) return '';
  try {
    const wb = XLSX.read(buffer, {
      type: 'buffer',
      cellHTML: false,
      cellStyles: false,
      cellFormula: false
    });
    const sections: string[] = [];
    const sheetNames = wb.SheetNames.slice(0, maxSheets);
    for (const sheetName of sheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: '',
        blankrows: false
      });
      const cleanedRows: string[][] = [];
      for (const r of rawRows) {
        if (cleanedRows.length >= maxRowsPerSheet) break;
        if (!Array.isArray(r)) continue;
        const cells = r.slice(0, 40).map((cell) => {
          if (cell === null || cell === undefined) return '';
          return String(cell).replace(/\r?\n/g, ' ').trim();
        });
        while (cells.length > 0 && !cells[cells.length - 1]) {
          cells.pop();
        }
        if (cells.some(Boolean)) {
          cleanedRows.push(cells);
        }
      }
      if (cleanedRows.length === 0) continue;
      const mdTable = formatMarkdownTable(cleanedRows);
      if (mdTable) {
        const truncatedNote =
          rawRows.length > maxRowsPerSheet ? `\n（注：工作表共 ${rawRows.length} 行，已索引前 ${maxRowsPerSheet} 行）` : '';
        sections.push(`## 工作表：${sheetName}\n${mdTable}${truncatedNote}`);
      }
    }
    return sections.join('\n\n').trim();
  } catch {
    return '';
  }
}

export function extractSpreadsheetPreview(
  buffer: Buffer,
  maxRows = 200
): { headers: string[]; rows: string[][] } {
  const full = extractSpreadsheetFullPreview(buffer, { offset: 0, limit: maxRows, editable: false });
  if (!full || full.sheet.rows.length === 0) return { headers: [], rows: [] };
  const firstRow = full.sheet.rows[0]!;
  return {
    headers: firstRow.cells.map((c) => c.value),
    rows: full.sheet.rows.slice(1).map((r) => r.cells.map((c) => c.value))
  };
}

function colIndexToLetter(col1Based: number): string {
  let n = col1Based;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

export function extractSpreadsheetFullPreview(
  buffer: Buffer,
  opts?: { sheet?: string | number; offset?: number; limit?: number; editable?: boolean }
): SpreadsheetPreviewDTO | null {
  if (!buffer || buffer.byteLength === 0) return null;
  try {
    const wb = XLSX.read(buffer, {
      type: 'buffer',
      cellHTML: false,
      cellStyles: false,
      cellFormula: true,
      cellNF: true
    });
    const sheetNames = wb.SheetNames || [];
    if (sheetNames.length === 0) return null;

    let activeIdx = 0;
    if (typeof opts?.sheet === 'number' && Number.isFinite(opts.sheet)) {
      activeIdx = Math.max(0, Math.min(sheetNames.length - 1, Math.trunc(opts.sheet)));
    } else if (typeof opts?.sheet === 'string' && opts.sheet.trim()) {
      const trimmed = opts.sheet.trim();
      const byName = sheetNames.indexOf(trimmed);
      if (byName >= 0) {
        activeIdx = byName;
      } else if (/^\d+$/.test(trimmed)) {
        activeIdx = Math.max(0, Math.min(sheetNames.length - 1, Number(trimmed)));
      }
    }

    const activeSheetName = sheetNames[activeIdx]!;
    const ws = wb.Sheets[activeSheetName];
    if (!ws) return null;

    const refStr = ws['!ref'];
    const range = refStr ? XLSX.utils.decode_range(refStr) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const totalRows = Math.max(0, range.e.r - range.s.r + 1);
    const totalCols = Math.min(50, Math.max(1, range.e.c - range.s.c + 1));

    const offsetRow = Math.max(0, Math.trunc(opts?.offset ?? 0));
    const limitRows = Math.max(1, Math.min(300, Math.trunc(opts?.limit ?? 100)));
    const startR = range.s.r + offsetRow;
    const endR = Math.min(range.e.r, startR + limitRows - 1);
    const editable = Boolean(opts?.editable);

    const headers: string[] = [];
    for (let c = range.s.c; c < range.s.c + totalCols; c++) {
      headers.push(colIndexToLetter(c + 1));
    }

    const rows: SpreadsheetRowDTO[] = [];
    if (totalRows > 0 && startR <= range.e.r) {
      for (let r = startR; r <= endR; r++) {
        const cells: SpreadsheetRowDTO['cells'] = [];
        for (let c = range.s.c; c < range.s.c + totalCols; c++) {
          const ref = XLSX.utils.encode_cell({ r, c });
          const cellObj = ws[ref] as XLSXNamespace.CellObject | undefined;
          let value = '';
          let formula: string | undefined;
          if (cellObj) {
            if (typeof cellObj.f === 'string' && cellObj.f.trim()) {
              formula = `=${cellObj.f.trim()}`;
            }
            if (cellObj.w !== undefined && cellObj.w !== null && String(cellObj.w) !== '') {
              value = String(cellObj.w);
            } else if (cellObj.v !== undefined && cellObj.v !== null) {
              value = String(cellObj.v);
            } else if (formula) {
              value = formula;
            }
          }
          cells.push({
            col: c + 1,
            ref,
            value,
            ...(formula ? { formula } : {}),
            editable
          });
        }
        rows.push({
          rowNumber: r + 1,
          cells
        });
      }
    }

    return {
      sheetNames,
      activeSheetIndex: activeIdx,
      activeSheetName,
      editable,
      sheet: {
        name: activeSheetName,
        index: activeIdx,
        totalRows,
        totalCols,
        offsetRow,
        limitRows,
        headers,
        rows
      }
    };
  } catch {
    return null;
  }
}

// ============================================================================
// Legacy PowerPoint (.ppt 97-2003 OLE2 TextCharsAtom / TextBytesAtom extractor)
// ============================================================================

export function extractPptLegacyText(buffer: Buffer): string {
  if (!buffer || buffer.byteLength < 512) return '';
  try {
    const cfb = XLSX.CFB.read(buffer, { type: 'buffer' });
    const entry = XLSX.CFB.find(cfb, '/PowerPoint Document') || XLSX.CFB.find(cfb, 'PowerPoint Document');
    if (!entry || !entry.content || entry.content.length < 8) return '';
    const stream = Buffer.from(entry.content);
    const pieces: string[] = [];
    const seen = new Set<string>();

    const walk = (start: number, end: number, depth: number) => {
      if (depth > 16) return;
      let pos = start;
      while (pos + 8 <= end) {
        const verInst = stream.readUInt16LE(pos);
        const recType = stream.readUInt16LE(pos + 2);
        const recLen = stream.readUInt32LE(pos + 4);
        const dataStart = pos + 8;
        const dataEnd = dataStart + recLen;
        if (recLen > end - dataStart || dataEnd > end) break;

        const isContainer = (verInst & 0x0f) === 0x0f;
        if (isContainer) {
          walk(dataStart, dataEnd, depth + 1);
        } else if (recType === 0x0fa0 && recLen >= 2) {
          // TextCharsAtom: UTF-16LE
          const text = stream
            .subarray(dataStart, dataEnd)
            .toString('utf16le')
            .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
            .replace(/\r/g, '\n')
            .trim();
          if (text && countMeaningfulChars(text) >= 2 && !seen.has(text)) {
            seen.add(text);
            pieces.push(text);
          }
        } else if (recType === 0x0fa8 && recLen >= 1) {
          // TextBytesAtom: Latin1 / ASCII
          const text = stream
            .subarray(dataStart, dataEnd)
            .toString('latin1')
            .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
            .replace(/\r/g, '\n')
            .trim();
          if (text && countMeaningfulChars(text) >= 2 && !seen.has(text)) {
            seen.add(text);
            pieces.push(text);
          }
        }
        pos = dataEnd;
      }
    };

    walk(0, stream.length, 0);
    return pieces.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  }
}

// ============================================================================
// PDF (full PDF.js via unpdf + heuristic fallback + multi-page scanned JPEG finder)
// ============================================================================

function unescapePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractPdfOperatorsText(src: string): string[] {
  const parts: string[] = [];
  const btBlocks = src.match(/BT[\s\S]*?ET/g) || [];
  for (const block of btBlocks) {
    for (const m of block.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/g)) {
      const lit = m[0].replace(/\)\s*Tj$/, '').slice(1);
      const text = unescapePdfLiteral(lit).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
      if (text) parts.push(text);
    }
    for (const m of block.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const inner = m[1] || '';
      const segs: string[] = [];
      for (const s of inner.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
        segs.push(unescapePdfLiteral(s[0].slice(1, -1)));
      }
      const joined = segs.join('').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
      if (joined) parts.push(joined);
    }
  }
  return parts;
}

export function extractPdfTextHeuristic(buffer: Buffer): string {
  try {
    const latin = buffer.toString('latin1');
    const pieces = extractPdfOperatorsText(latin);
    const combined = pieces.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const replacementRatio = (combined.match(/\ufffd/g) || []).length / Math.max(combined.length, 1);
    return replacementRatio < 0.08 ? combined : '';
  } catch {
    return '';
  }
}

export async function extractPdfTextAsync(buffer: Buffer): Promise<string> {
  if (!buffer || buffer.byteLength === 0) return '';
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text: pages } = await extractPdfPagesWithUnpdf(pdf, { mergePages: false });
    const cleanedPages = (Array.isArray(pages) ? pages : [String(pages || '')])
      .map((pageText) =>
        String(pageText || '')
          .replace(/\r\n/g, '\n')
          .replace(/\u0000/g, '')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      )
      .filter(Boolean);
    const joined = cleanedPages.join('\n\n').trim();
    if (countMeaningfulChars(joined) >= 12) {
      return joined;
    }
  } catch {
    // Fall back to lightweight heuristic below
  } finally {
    try {
      await (pdf as { destroy?: () => Promise<void> } | null)?.destroy?.();
    } catch {
      // ignore cleanup error
    }
  }
  return extractPdfTextHeuristic(buffer);
}

/**
 * Extracts distinct embedded JPEG page scans from a scanned PDF (capped at `maxPages`
 * to protect VLM quota while capturing multi-page red-header documents cleanly).
 */
export function extractEmbeddedJpegsFromPdf(buffer: Buffer, maxPages = 8): Buffer[] {
  const soiSig = Buffer.from([0xff, 0xd8, 0xff]);
  const eoiSig = Buffer.from([0xff, 0xd9]);
  const all: Buffer[] = [];
  const seenFingerprints = new Set<string>();

  let cursor = 0;
  while (cursor < buffer.length && all.length < maxPages * 3) {
    const soi = buffer.indexOf(soiSig, cursor);
    if (soi === -1) break;
    const eoi = buffer.indexOf(eoiSig, soi + 3);
    if (eoi === -1) break;
    const slice = buffer.subarray(soi, eoi + 2);
    cursor = eoi + 2;
    if (slice.byteLength < 256) continue;
    const fp = `${slice.byteLength}:${slice.subarray(0, 16).toString('hex')}:${slice.subarray(Math.max(0, slice.byteLength - 16)).toString('hex')}`;
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    all.push(slice);
  }

  if (all.length === 0) return [];
  // Prefer full-page scans (>= 4 KB) when present so tiny repeated school emblems don't consume page slots
  const pageSized = all.filter((b) => b.byteLength >= 4096);
  const chosen = pageSized.length > 0 ? pageSized : all;
  return chosen.slice(0, maxPages);
}

export interface ExtractedOfficeImage {
  name: string;
  entryPath: string;
  mime: string;
  buffer: Buffer;
}

const OFFICE_MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

/**
 * Extracts distinct embedded raster images (PNG/JPEG/WebP) from Office OOXML archives
 * (`.docx` -> `word/media/*`, `.pptx` -> `ppt/media/*`, `.xlsx` -> `xl/media/*`) for VLM OCR indexing.
 */
export function extractEmbeddedImagesFromOfficeZip(
  buffer: Buffer,
  ext: string,
  maxImages = 10
): ExtractedOfficeImage[] {
  const lowerExt = ext.toLowerCase();
  const prefix =
    lowerExt === '.docx'
      ? 'word/media/'
      : lowerExt === '.pptx'
        ? 'ppt/media/'
        : lowerExt === '.xlsx'
          ? 'xl/media/'
          : '';
  if (!prefix || !buffer || buffer.byteLength === 0) return [];

  let entries: Map<string, Buffer>;
  try {
    entries = readZipArchive(buffer);
  } catch {
    return [];
  }

  const maxSingleBytes = 8 * 1024 * 1024;
  const candidates: ExtractedOfficeImage[] = [];
  const seenFingerprints = new Set<string>();
  const sortedNames = Array.from(entries.keys())
    .filter((entryPath) => entryPath.toLowerCase().startsWith(prefix))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  for (const entryPath of sortedNames) {
    const imgBuf = entries.get(entryPath);
    if (!imgBuf || imgBuf.byteLength < 64 || imgBuf.byteLength > maxSingleBytes) continue;
    const imgExt = path.extname(entryPath).toLowerCase();
    const mime = OFFICE_MEDIA_MIME_BY_EXT[imgExt];
    if (!mime) continue;
    const fp = `${imgBuf.byteLength}:${imgBuf.subarray(0, 16).toString('hex')}:${imgBuf
      .subarray(Math.max(0, imgBuf.byteLength - 16))
      .toString('hex')}`;
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    candidates.push({
      name: path.basename(entryPath),
      entryPath,
      mime,
      buffer: imgBuf
    });
  }

  if (candidates.length === 0) return [];
  // Prefer meaningful figures/diagrams (>= 2 KB) over tiny bullet icons when both exist
  const substantial = candidates.filter((c) => c.buffer.byteLength >= 2048);
  const chosen = substantial.length > 0 ? substantial : candidates;
  return chosen.slice(0, Math.max(1, maxImages));
}

// ============================================================================
// Unified Sync & Async Extractors (KB + Chat Attachments + Project Read/Preview)
// ============================================================================

export function extractDocumentTextSync(fileName: string, buffer: Buffer): string {
  const ext = path.extname(fileName).toLowerCase();
  if (BINARY_IMAGE_EXTS.has(ext)) return '';
  if (ext === '.pdf') return extractPdfTextHeuristic(buffer);
  if (ext === '.docx') return extractDocxText(buffer);
  if (ext === '.xlsx' || ext === '.xls') return extractSpreadsheetText(buffer);
  if (ext === '.pptx') {
    try {
      const parsed = parsePptxBuffer(buffer);
      const outline = formatPptxOutlineText(parsed);
      if (outline) return outline;
    } catch {
      // fall through
    }
    return '';
  }
  if (ext === '.ppt') return extractPptLegacyText(buffer);
  if (ext === '.doc') return ''; // async OLE2 extractor handles .doc
  if (ext === '.html' || ext === '.htm') {
    return extractHtmlText(decodeTextBufferSmart(buffer));
  }
  if (TEXT_LIKE_EXTS.has(ext) || !ext) {
    return decodeTextBufferSmart(buffer).trim();
  }
  // Best-effort readable text fallback for unknown small text-like files
  const preview = decodeTextBufferSmart(buffer);
  const replacementRatio = (preview.match(/\ufffd/g) || []).length / Math.max(preview.length, 1);
  return replacementRatio < 0.05 ? preview.trim() : '';
}

export async function extractDocumentTextAsync(fileName: string, buffer: Buffer): Promise<string> {
  const ext = path.extname(fileName).toLowerCase();
  if (BINARY_IMAGE_EXTS.has(ext)) return '';
  if (ext === '.pdf') return extractPdfTextAsync(buffer);
  if (ext === '.docx') {
    const primary = extractDocxText(buffer);
    if (countMeaningfulChars(primary) >= 8) return primary;
    const fallback = await extractDocLegacyTextAsync(buffer);
    return fallback || primary;
  }
  if (ext === '.doc') return extractDocLegacyTextAsync(buffer);
  return extractDocumentTextSync(fileName, buffer);
}
