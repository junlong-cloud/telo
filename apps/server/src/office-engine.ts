import fs from 'node:fs';
import path from 'node:path';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType
} from 'docx';
import ExcelJS from 'exceljs';
import { buildZipArchive, readZipArchive } from './pptx-studio.js';

// ============================================================================
// Professional Office Engines (Word .docx via `docx` + Excel .xlsx via `exceljs`)
// ============================================================================

const DOC_FONT_EA = 'Microsoft YaHei';
const DOC_FONT_ASCII = 'Calibri';
const DOC_COLOR_PRIMARY = '1B365D';
const DOC_COLOR_ACCENT = 'D99B10';
const DOC_COLOR_TEXT = '1F2328';
const DOC_COLOR_MUTED = '5F6B7A';
const DOC_COLOR_BORDER = 'D4DCE8';
const DOC_COLOR_TH_FILL = 'EDF2F7';
const DOC_COLOR_ZEBRA = 'FAFBFD';
const DOC_COLOR_TOTAL_FILL = 'F4EFE2';
const DOC_COLOR_QUOTE_FILL = 'FAF8F2';
const DOC_COLOR_CODE_FILL = 'F5F7FA';
const DOC_CONTENT_WIDTH_TWIPS = 9026; // A4 (11906) - 2 * 1440 (1 inch margins)

export interface ProDocxOptions {
  title: string;
  markdownBody: string;
  subtitle?: string;
  organization?: string;
  docNumber?: string;
  date?: string;
  includeCover?: boolean;
  includeToc?: boolean;
  headerText?: string;
  projectDir?: string;
  templateBuffer?: Buffer;
}

export interface ProXlsxSheetInput {
  name: string;
  headers: string[];
  rows: Array<Array<string | number | null | undefined>>;
  footnote?: string;
}

export interface ProXlsxOptions {
  sheets: ProXlsxSheetInput[];
  title?: string;
}

function makeFont(font = DOC_FONT_EA) {
  return {
    ascii: font === 'Consolas' ? 'Consolas' : DOC_FONT_ASCII,
    hAnsi: font === 'Consolas' ? 'Consolas' : DOC_FONT_ASCII,
    eastAsia: font === 'Consolas' ? DOC_FONT_EA : DOC_FONT_EA,
    cs: DOC_FONT_EA
  };
}

function visualTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) || 0;
    width += cp > 0x2e7f ? 2 : 1;
  }
  return width;
}

function cleanText(raw: string): string {
  return String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function parseInlineRuns(
  rawText: string,
  base: { size?: number; color?: string; bold?: boolean; italics?: boolean } = {}
): TextRun[] {
  const text = cleanText(rawText);
  const runs: TextRun[] = [];
  const size = base.size ?? 21; // 10.5pt
  const color = base.color ?? DOC_COLOR_TEXT;

  // Match **bold**, *italic*, `code`, or [label](url)
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(
        new TextRun({
          text: text.slice(lastIndex, match.index),
          size,
          color,
          bold: base.bold,
          italics: base.italics,
          font: makeFont()
        })
      );
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      runs.push(
        new TextRun({
          text: token.slice(2, -2),
          size,
          color,
          bold: true,
          italics: base.italics,
          font: makeFont()
        })
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      runs.push(
        new TextRun({
          text: token.slice(1, -1),
          size,
          color,
          bold: base.bold,
          italics: true,
          font: makeFont()
        })
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      runs.push(
        new TextRun({
          text: token.slice(1, -1),
          size: Math.max(18, size - 2),
          color: DOC_COLOR_PRIMARY,
          bold: base.bold,
          font: makeFont('Consolas'),
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: DOC_COLOR_CODE_FILL }
        })
      );
    } else if (token.startsWith('[')) {
      const mLink = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (mLink) {
        runs.push(
          new TextRun({
            text: mLink[1],
            size,
            color: DOC_COLOR_PRIMARY,
            bold: base.bold,
            underline: {},
            font: makeFont()
          })
        );
        runs.push(
          new TextRun({
            text: ` (${mLink[2]})`,
            size: Math.max(17, size - 3),
            color: DOC_COLOR_MUTED,
            font: makeFont()
          })
        );
      } else {
        runs.push(new TextRun({ text: token, size, color, bold: base.bold, font: makeFont() }));
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length || runs.length === 0) {
    runs.push(
      new TextRun({
        text: text.slice(lastIndex),
        size,
        color,
        bold: base.bold,
        italics: base.italics,
        font: makeFont()
      })
    );
  }
  return runs;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function parseTableAlignments(sepLine: string, colCount: number): Array<(typeof AlignmentType)[keyof typeof AlignmentType] | null> {
  const cells = splitTableRow(sepLine);
  return Array.from({ length: colCount }, (_, i) => {
    const raw = (cells[i] || '').trim();
    if (raw.startsWith(':') && raw.endsWith(':')) return AlignmentType.CENTER;
    if (raw.endsWith(':')) return AlignmentType.RIGHT;
    if (raw.startsWith(':')) return AlignmentType.LEFT;
    return null;
  });
}

function isNumericCellText(text: string): boolean {
  const t = text.replace(/\*\*/g, '').trim();
  if (!t) return false;
  return /^[+-]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|学时|学分|周|元|万元|人|门|项))?$/.test(t);
}

function readImageDimensions(buf: Buffer, ext: string): { width: number; height: number } | null {
  try {
    if (ext === 'png' && buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (ext === 'gif' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (ext === 'bmp' && buf.length >= 26) {
      return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
    }
    if ((ext === 'jpg' || ext === 'jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 8 < buf.length) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1]!;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {
    // ignore malformed image headers
  }
  return null;
}

function resolveProjectImage(
  rawSrc: string,
  projectDir?: string
): { buffer: Buffer; type: 'png' | 'jpg' | 'gif' | 'bmp'; width: number; height: number } | null {
  if (!projectDir) return null;
  const cleaned = rawSrc.trim().replace(/^<|>$/g, '');
  if (!cleaned || /^https?:\/\//i.test(cleaned) || /^data:/i.test(cleaned)) return null;
  const root = path.resolve(projectDir);
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;

  const rawExt = path.extname(resolved).toLowerCase().replace(/^\./, '');
  const imgType: 'png' | 'jpg' | 'gif' | 'bmp' | null =
    rawExt === 'png'
      ? 'png'
      : rawExt === 'jpg' || rawExt === 'jpeg'
        ? 'jpg'
        : rawExt === 'gif'
          ? 'gif'
          : rawExt === 'bmp'
            ? 'bmp'
            : null;
  if (!imgType) return null;

  const buffer = fs.readFileSync(resolved);
  if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) return null;
  const dims = readImageDimensions(buffer, rawExt) || { width: 480, height: 300 };
  const maxW = 520;
  const maxH = 380;
  const scale = Math.min(1, maxW / Math.max(1, dims.width), maxH / Math.max(1, dims.height));
  return {
    buffer,
    type: imgType,
    width: Math.max(48, Math.round(dims.width * scale)),
    height: Math.max(36, Math.round(dims.height * scale))
  };
}

function buildStyledDocxTable(
  headers: string[],
  rows: string[][],
  explicitAligns: Array<(typeof AlignmentType)[keyof typeof AlignmentType] | null>
): Table {
  const colCount = Math.max(1, headers.length, ...rows.map((r) => r.length));
  const paddedHeaders = Array.from({ length: colCount }, (_, i) => headers[i] ?? '');
  const paddedRows = rows.map((r) => Array.from({ length: colCount }, (_, i) => r[i] ?? ''));

  // Compute proportional column widths in twips
  const colWeights = Array.from({ length: colCount }, (_, ci) => {
    let maxW = Math.max(4, visualTextWidth(paddedHeaders[ci] || ''));
    for (const r of paddedRows.slice(0, 60)) {
      const w = visualTextWidth((r[ci] || '').replace(/\*\*/g, ''));
      if (w > maxW) maxW = w;
    }
    return Math.min(40, Math.max(6, maxW));
  });
  const totalWeight = colWeights.reduce((a, b) => a + b, 0) || colCount;
  const minColTwips = Math.min(850, Math.floor(DOC_CONTENT_WIDTH_TWIPS / colCount));
  const rawWidths = colWeights.map((w) => Math.max(minColTwips, Math.floor((w / totalWeight) * DOC_CONTENT_WIDTH_TWIPS)));
  const rawSum = rawWidths.reduce((a, b) => a + b, 0);
  const colWidths = rawWidths.map((w) => Math.max(600, Math.floor((w / rawSum) * DOC_CONTENT_WIDTH_TWIPS)));
  // Adjust rounding difference onto widest column
  const diff = DOC_CONTENT_WIDTH_TWIPS - colWidths.reduce((a, b) => a + b, 0);
  if (colWidths.length > 0 && diff !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < colWidths.length; i++) {
      if (colWidths[i]! > colWidths[maxIdx]!) maxIdx = i;
    }
    colWidths[maxIdx] = Math.max(600, colWidths[maxIdx]! + diff);
  }

  // Detect numeric columns automatically when no explicit alignment given
  const colIsNumeric = Array.from({ length: colCount }, (_, ci) => {
    if (explicitAligns[ci]) return false;
    const nonEmpty = paddedRows.map((r) => r[ci] || '').filter((v) => v.trim().length > 0);
    if (nonEmpty.length === 0) return false;
    const numCount = nonEmpty.filter(isNumericCellText).length;
    return numCount / nonEmpty.length >= 0.7;
  });

  const cellMargins = { top: 90, bottom: 90, left: 120, right: 120 };
  const fontSize = colCount >= 7 ? 17 : colCount >= 5 ? 18 : 19;

  const headerRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: paddedHeaders.map((h, ci) => {
      const align = explicitAligns[ci] ?? (colIsNumeric[ci] ? AlignmentType.RIGHT : AlignmentType.LEFT);
      return new TableCell({
        width: { size: colWidths[ci]!, type: WidthType.DXA },
        verticalAlign: VerticalAlign.CENTER,
        margins: cellMargins,
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: DOC_COLOR_TH_FILL },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 8, color: DOC_COLOR_PRIMARY },
          bottom: { style: BorderStyle.SINGLE, size: 8, color: DOC_COLOR_PRIMARY },
          left: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
          right: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER }
        },
        children: [
          new Paragraph({
            alignment: align,
            spacing: { before: 20, after: 20, line: 260 },
            children: parseInlineRuns(h, { size: fontSize, color: DOC_COLOR_PRIMARY, bold: true })
          })
        ]
      });
    })
  });

  const bodyRows = paddedRows.map((row, ri) => {
    const firstCell = (row[0] || '').replace(/\*\*/g, '').trim();
    const isTotalRow = /^(合计|总计|小计|汇总|总学时|总学分)/.test(firstCell);
    const fill = isTotalRow ? DOC_COLOR_TOTAL_FILL : ri % 2 === 1 ? DOC_COLOR_ZEBRA : 'FFFFFF';
    const isLast = ri === paddedRows.length - 1;

    return new TableRow({
      cantSplit: true,
      children: row.map((cellText, ci) => {
        const align =
          explicitAligns[ci] ?? (colIsNumeric[ci] || isNumericCellText(cellText) ? AlignmentType.RIGHT : AlignmentType.LEFT);
        return new TableCell({
          width: { size: colWidths[ci]!, type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          margins: cellMargins,
          shading: { type: ShadingType.CLEAR, color: 'auto', fill },
          borders: {
            top: isTotalRow
              ? { style: BorderStyle.SINGLE, size: 6, color: DOC_COLOR_PRIMARY }
              : { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
            bottom: isLast
              ? { style: BorderStyle.SINGLE, size: 8, color: DOC_COLOR_PRIMARY }
              : { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
            left: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
            right: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER }
          },
          children: [
            new Paragraph({
              alignment: align,
              spacing: { before: 15, after: 15, line: 260 },
              children: parseInlineRuns(cellText, {
                size: fontSize,
                color: isTotalRow ? DOC_COLOR_PRIMARY : DOC_COLOR_TEXT,
                bold: isTotalRow
              })
            })
          ]
        });
      })
    });
  });

  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: DOC_CONTENT_WIDTH_TWIPS, type: WidthType.DXA },
    columnWidths: colWidths,
    rows: [headerRow, ...bodyRows]
  });
}

function extractOutlineHeadings(markdownBody: string): Array<{ level: number; text: string }> {
  const out: Array<{ level: number; text: string }> = [];
  let inCode = false;
  for (const raw of markdownBody.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.trim().startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = /^(#{1,2})\s+(.+)$/.exec(raw.trim());
    if (m) {
      out.push({
        level: m[1]!.length,
        text: m[2]!.replace(/\*\*/g, '').replace(/`/g, '').trim()
      });
    }
  }
  return out;
}

function parseMarkdownToDocxChildren(
  markdownBody: string,
  opts: { projectDir?: string; allowImages: boolean }
): Array<Paragraph | Table> {
  const lines = cleanText(markdownBody).replace(/\r\n/g, '\n').split('\n');
  const children: Array<Paragraph | Table> = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      children.push(
        new Paragraph({
          spacing: { before: 80, after: 120, line: 260 },
          indent: { left: 180, right: 180 },
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: DOC_COLOR_CODE_FILL },
          border: {
            top: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER },
            left: { style: BorderStyle.SINGLE, size: 12, color: DOC_COLOR_PRIMARY },
            right: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER }
          },
          children: codeLines.flatMap((cl, idx) => {
            const r = new TextRun({
              text: cl || ' ',
              size: 18,
              color: DOC_COLOR_TEXT,
              font: makeFont('Consolas')
            });
            return idx === 0 ? [r] : [new TextRun({ break: 1 }), r];
          })
        })
      );
      continue;
    }

    // Horizontal rule
    if (/^([-*_]){3,}$/.test(trimmed)) {
      children.push(
        new Paragraph({
          spacing: { before: 120, after: 120 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: DOC_COLOR_BORDER } },
          children: []
        })
      );
      i++;
      continue;
    }

    // GFM Pipe Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
      const headers = splitTableRow(trimmed);
      const aligns = parseTableAlignments(lines[i + 1]!, headers.length);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!.trim();
        if (!rowLine || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine));
        i++;
      }
      children.push(buildStyledDocxTable(headers, rows, aligns));
      children.push(new Paragraph({ spacing: { before: 0, after: 100 }, children: [] }));
      continue;
    }

    // Markdown image: ![alt](path)
    const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
    if (imgMatch) {
      const alt = (imgMatch[1] || '').trim();
      const src = (imgMatch[2] || '').trim();
      const resolvedImg = opts.allowImages ? resolveProjectImage(src, opts.projectDir) : null;
      if (resolvedImg) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: alt ? 40 : 120 },
            children: [
              new ImageRun({
                data: resolvedImg.buffer,
                type: resolvedImg.type,
                transformation: { width: resolvedImg.width, height: resolvedImg.height }
              })
            ]
          })
        );
        if (alt) {
          children.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 0, after: 120 },
              children: [
                new TextRun({
                  text: `图：${alt}`,
                  size: 18,
                  color: DOC_COLOR_MUTED,
                  italics: true,
                  font: makeFont()
                })
              ]
            })
          );
        }
      } else {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 80, after: 100 },
            children: [
              new TextRun({
                text: `[附图：${alt || src}]`,
                size: 19,
                color: DOC_COLOR_MUTED,
                italics: true,
                font: makeFont()
              })
            ]
          })
        );
      }
      i++;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1]!.length;
      const headingText = hMatch[2]!.trim();
      const levelEnum =
        level === 1
          ? HeadingLevel.HEADING_1
          : level === 2
            ? HeadingLevel.HEADING_2
            : level === 3
              ? HeadingLevel.HEADING_3
              : HeadingLevel.HEADING_4;
      const size = level === 1 ? 30 : level === 2 ? 26 : level === 3 ? 23 : 21;
      children.push(
        new Paragraph({
          heading: levelEnum,
          keepNext: true,
          spacing: { before: level === 1 ? 260 : level === 2 ? 200 : 140, after: level <= 2 ? 120 : 80, line: 280 },
          border:
            level === 1
              ? { bottom: { style: BorderStyle.SINGLE, size: 6, color: DOC_COLOR_BORDER } }
              : undefined,
          children: parseInlineRuns(headingText, {
            size,
            color: level <= 2 ? DOC_COLOR_PRIMARY : DOC_COLOR_TEXT,
            bold: true
          })
        })
      );
      i++;
      continue;
    }

    // Blockquote (merge consecutive > lines)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      children.push(
        new Paragraph({
          spacing: { before: 90, after: 110, line: 300 },
          indent: { left: 220, right: 160 },
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: DOC_COLOR_QUOTE_FILL },
          border: {
            left: { style: BorderStyle.SINGLE, size: 18, color: DOC_COLOR_ACCENT }
          },
          children: quoteLines.flatMap((ql, idx) => {
            const runs = parseInlineRuns(ql, { size: 20, color: DOC_COLOR_MUTED });
            return idx === 0 ? runs : [new TextRun({ break: 1 }), ...runs];
          })
        })
      );
      continue;
    }

    // Unordered list item
    const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
    if (ulMatch) {
      const depth = Math.min(2, Math.floor((ulMatch[1]?.length || 0) / 2));
      const bulletChar = depth === 0 ? '• ' : depth === 1 ? '◦ ' : '▪ ';
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 65, line: 310 },
          indent: { left: 360 + depth * 280, hanging: 200 },
          children: [
            new TextRun({
              text: bulletChar,
              size: 21,
              color: DOC_COLOR_ACCENT,
              bold: true,
              font: makeFont()
            }),
            ...parseInlineRuns(ulMatch[2]!.trim(), { size: 21, color: DOC_COLOR_TEXT })
          ]
        })
      );
      i++;
      continue;
    }

    // Ordered list item
    const olMatch = /^(\s*)(\d+)[.)]\s+(.+)$/.exec(line);
    if (olMatch) {
      const depth = Math.min(2, Math.floor((olMatch[1]?.length || 0) / 2));
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 65, line: 310 },
          indent: { left: 400 + depth * 280, hanging: 260 },
          children: [
            new TextRun({
              text: `${olMatch[2]}. `,
              size: 21,
              color: DOC_COLOR_PRIMARY,
              bold: true,
              font: makeFont()
            }),
            ...parseInlineRuns(olMatch[3]!.trim(), { size: 21, color: DOC_COLOR_TEXT })
          ]
        })
      );
      i++;
      continue;
    }

    // Normal paragraph
    children.push(
      new Paragraph({
        spacing: { before: 40, after: 110, line: 324 },
        children: parseInlineRuns(trimmed, { size: 21, color: DOC_COLOR_TEXT })
      })
    );
    i++;
  }

  return children;
}

function escapeXmlText(raw: string): string {
  return cleanText(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function replaceTemplatePlaceholdersInXml(xml: string, map: Record<string, string>): string {
  // Replace placeholders both in contiguous runs and split across <w:r> runs within a <w:p>
  let out = xml;
  for (const [key, val] of Object.entries(map)) {
    if (!val) continue;
    const escaped = escapeXmlText(val);
    out = out.split(key).join(escaped);
  }
  out = out.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (pXml) => {
    const plain = Array.from(pXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g))
      .map((m) => m[1] || '')
      .join('');
    let matchedKey: string | null = null;
    for (const key of Object.keys(map)) {
      if (map[key] && plain.includes(key)) {
        matchedKey = key;
        break;
      }
    }
    if (!matchedKey) return pXml;
    let nextPlain = plain;
    for (const [key, val] of Object.entries(map)) {
      if (val) nextPlain = nextPlain.split(key).join(escapeXmlText(val));
    }
    // Put replaced text into the first <w:t> and clear subsequent <w:t> runs in this paragraph
    let first = true;
    return pXml.replace(/<w:t(\b[^>]*)>[\s\S]*?<\/w:t>/g, (_m, attrs: string) => {
      if (first) {
        first = false;
        const spaceAttr = /xml:space=/.test(attrs) ? attrs : `${attrs} xml:space="preserve"`;
        return `<w:t${spaceAttr}>${nextPlain}</w:t>`;
      }
      return '<w:t></w:t>';
    });
  });
  return out;
}

function injectIntoDocxTemplate(
  templateBuffer: Buffer,
  generatedBodyDocxBuffer: Buffer,
  opts: ProDocxOptions
): Buffer {
  const tplEntries = readZipArchive(templateBuffer);
  const tplDocXmlBuf = tplEntries.get('word/document.xml');
  if (!tplDocXmlBuf) {
    throw new Error('所选模板不是有效的 .docx 文件（缺少 word/document.xml）');
  }

  const genEntries = readZipArchive(generatedBodyDocxBuffer);
  const genDocXml = genEntries.get('word/document.xml')?.toString('utf8') || '';
  const genBodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(genDocXml);
  if (!genBodyMatch) {
    return generatedBodyDocxBuffer;
  }
  // Strip trailing <w:sectPr> from generated body so template's page setup/headers/footers win
  const injectedXml = genBodyMatch[1]!.replace(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>\s*$/, '').trim();

  let tplDocXml = tplDocXmlBuf.toString('utf8');
  tplDocXml = replaceTemplatePlaceholdersInXml(tplDocXml, {
    '{{TITLE}}': opts.title || '',
    '{{标题}}': opts.title || '',
    '{{SUBTITLE}}': opts.subtitle || '',
    '{{副标题}}': opts.subtitle || '',
    '{{ORG}}': opts.organization || '',
    '{{单位}}': opts.organization || '',
    '{{DATE}}': opts.date || '',
    '{{日期}}': opts.date || '',
    '{{DOC_NO}}': opts.docNumber || '',
    '{{文号}}': opts.docNumber || ''
  });

  // Find body placeholder paragraph ({{CONTENT}}, {{正文}}, {{BODY}}, 【正文】) even if Word split runs
  let replacedBodyPlaceholder = false;
  tplDocXml = tplDocXml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (pXml) => {
    if (replacedBodyPlaceholder) return pXml;
    const plain = Array.from(pXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g))
      .map((m) => m[1] || '')
      .join('')
      .trim();
    if (/^(\{\{\s*(?:CONTENT|BODY|正文)\s*\}\}|【正文】)$/.test(plain)) {
      replacedBodyPlaceholder = true;
      return injectedXml;
    }
    return pXml;
  });

  if (!replacedBodyPlaceholder) {
    // Append generated body right before the final <w:sectPr> (preserving template redhead/header content)
    const lastSectIdx = tplDocXml.lastIndexOf('<w:sectPr');
    if (lastSectIdx !== -1) {
      tplDocXml = `${tplDocXml.slice(0, lastSectIdx)}${injectedXml}${tplDocXml.slice(lastSectIdx)}`;
    } else {
      tplDocXml = tplDocXml.replace(/<\/w:body>/, `${injectedXml}</w:body>`);
    }
  }

  tplEntries.set('word/document.xml', Buffer.from(tplDocXml, 'utf8'));
  return buildZipArchive(Array.from(tplEntries.entries()).map(([name, content]) => ({ name, content })));
}

export async function buildProDocxBuffer(opts: ProDocxOptions): Promise<Buffer> {
  const title = cleanText(opts.title || '未命名文档').trim() || '未命名文档';
  const markdownBody = cleanText(opts.markdownBody || '');
  const useTemplate = Boolean(opts.templateBuffer && opts.templateBuffer.length > 0);
  const children: Array<Paragraph | Table> = [];

  if (!useTemplate) {
    if (opts.includeCover) {
      if (opts.docNumber) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 0, after: 600 },
            children: [
              new TextRun({ text: cleanText(opts.docNumber), size: 20, color: DOC_COLOR_MUTED, font: makeFont() })
            ]
          })
        );
      } else {
        children.push(new Paragraph({ spacing: { before: 1200, after: 400 }, children: [] }));
      }
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 400, after: 220 },
          border: {
            top: { style: BorderStyle.SINGLE, size: 18, color: DOC_COLOR_ACCENT },
            bottom: { style: BorderStyle.SINGLE, size: 6, color: DOC_COLOR_PRIMARY }
          },
          children: [
            new TextRun({
              text: title,
              size: 48,
              bold: true,
              color: DOC_COLOR_PRIMARY,
              font: makeFont()
            })
          ]
        })
      );
      if (opts.subtitle) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 160, after: 240 },
            children: [
              new TextRun({
                text: cleanText(opts.subtitle),
                size: 28,
                color: DOC_COLOR_MUTED,
                font: makeFont()
              })
            ]
          })
        );
      }
      children.push(new Paragraph({ spacing: { before: 2400, after: 200 }, children: [] }));
      if (opts.organization) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 80, after: 80 },
            children: [
              new TextRun({
                text: cleanText(opts.organization),
                size: 24,
                bold: true,
                color: DOC_COLOR_TEXT,
                font: makeFont()
              })
            ]
          })
        );
      }
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 40, after: 120 },
          children: [
            new TextRun({
              text: cleanText(opts.date || new Date().toISOString().slice(0, 10)),
              size: 22,
              color: DOC_COLOR_MUTED,
              font: makeFont()
            })
          ]
        })
      );
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } else {
      // Clean inline document banner header
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 40, after: opts.subtitle ? 80 : 200 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: DOC_COLOR_PRIMARY } },
          children: [
            new TextRun({
              text: title,
              size: 36,
              bold: true,
              color: DOC_COLOR_PRIMARY,
              font: makeFont()
            })
          ]
        })
      );
      if (opts.subtitle || opts.organization || opts.date || opts.docNumber) {
        const metaParts = [opts.subtitle, opts.organization, opts.docNumber, opts.date]
          .map((s) => (s || '').trim())
          .filter(Boolean);
        if (metaParts.length > 0) {
          children.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 60, after: 220 },
              children: [
                new TextRun({
                  text: metaParts.join('  ｜  '),
                  size: 19,
                  color: DOC_COLOR_MUTED,
                  font: makeFont()
                })
              ]
            })
          );
        }
      }
    }

    // Auto outline directory (TOC) when requested or document is structured and long
    const outlineHeadings = extractOutlineHeadings(markdownBody);
    const shouldEmitToc =
      opts.includeToc === true ||
      (opts.includeToc !== false && outlineHeadings.filter((h) => h.level === 1).length >= 4 && markdownBody.length >= 900);

    if (shouldEmitToc && outlineHeadings.length > 0) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 80, after: 180 },
          children: [
            new TextRun({
              text: '目  录',
              size: 32,
              bold: true,
              color: DOC_COLOR_PRIMARY,
              font: makeFont()
            })
          ]
        })
      );
      for (const h of outlineHeadings.slice(0, 40)) {
        children.push(
          new Paragraph({
            spacing: { before: h.level === 1 ? 70 : 30, after: 40 },
            indent: { left: h.level === 1 ? 0 : 360 },
            children: [
              new TextRun({
                text: h.level === 1 ? `▪ ${h.text}` : `· ${h.text}`,
                size: h.level === 1 ? 21 : 19,
                bold: h.level === 1,
                color: h.level === 1 ? DOC_COLOR_PRIMARY : DOC_COLOR_MUTED,
                font: makeFont()
              })
            ]
          })
        );
      }
      children.push(new Paragraph({ children: [new PageBreak()] }));
    }
  }

  // Body blocks
  const bodyBlocks = parseMarkdownToDocxChildren(markdownBody, {
    projectDir: opts.projectDir,
    allowImages: !useTemplate
  });
  children.push(...bodyBlocks);

  const headerLabel = cleanText(opts.headerText || title);
  const doc = new Document({
    creator: 'Telo',
    title,
    description: opts.subtitle || title,
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
          }
        },
        headers: useTemplate
          ? undefined
          : {
              default: new Header({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: DOC_COLOR_BORDER } },
                    children: [
                      new TextRun({
                        text: headerLabel,
                        size: 17,
                        color: DOC_COLOR_MUTED,
                        font: makeFont()
                      })
                    ]
                  })
                ]
              })
            },
        footers: useTemplate
          ? undefined
          : {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ text: '第 ', size: 17, color: DOC_COLOR_MUTED, font: makeFont() }),
                      new TextRun({ children: [PageNumber.CURRENT], size: 17, color: DOC_COLOR_MUTED, font: makeFont() }),
                      new TextRun({ text: ' 页 / 共 ', size: 17, color: DOC_COLOR_MUTED, font: makeFont() }),
                      new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 17, color: DOC_COLOR_MUTED, font: makeFont() }),
                      new TextRun({ text: ' 页', size: 17, color: DOC_COLOR_MUTED, font: makeFont() })
                    ]
                  })
                ]
              })
            },
        children: children.length > 0 ? children : [new Paragraph({ children: [new TextRun({ text: '' })] })]
      }
    ]
  });

  const generatedBuf = await Packer.toBuffer(doc);
  if (useTemplate && opts.templateBuffer) {
    return injectIntoDocxTemplate(opts.templateBuffer, generatedBuf, opts);
  }
  return generatedBuf;
}

// ============================================================================
// Professional Excel (.xlsx) Builder via `exceljs`
// ============================================================================

function sanitizeSheetName(raw: string, used: Set<string>, index: number): string {
  const base =
    cleanText(raw || `Sheet${index + 1}`)
      .replace(/[\\/*?:[\]]/g, '_')
      .trim()
      .slice(0, 28) || `Sheet${index + 1}`;
  let name = base;
  let seq = 2;
  while (used.has(name.toLowerCase())) {
    name = `${base.slice(0, 25)}_${seq++}`;
  }
  used.add(name.toLowerCase());
  return name;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (const ch of letters.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1; // 0-based
}

function evalSimpleNumericFormula(
  formulaBody: string,
  grid: Array<Array<number | null>>
): number | undefined {
  const f = formulaBody.trim();

  const readCell = (colStr: string, rowStr: string): number | null => {
    const ci = colLettersToIndex(colStr);
    const ri = Number(rowStr) - 2; // row 1 is headers; grid[0] is Excel row 2
    if (ri < 0 || ri >= grid.length || ci < 0) return null;
    const val = grid[ri]?.[ci];
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  };

  const readRange = (c1: string, r1: string, c2: string, r2: string): number[] => {
    const colStart = Math.min(colLettersToIndex(c1), colLettersToIndex(c2));
    const colEnd = Math.max(colLettersToIndex(c1), colLettersToIndex(c2));
    const rowStart = Math.min(Number(r1), Number(r2)) - 2;
    const rowEnd = Math.max(Number(r1), Number(r2)) - 2;
    const nums: number[] = [];
    for (let r = Math.max(0, rowStart); r <= Math.min(grid.length - 1, rowEnd); r++) {
      for (let c = Math.max(0, colStart); c <= colEnd; c++) {
        const v = grid[r]?.[c];
        if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
      }
    }
    return nums;
  };

  // ROUND(inner, digits)
  const roundMatch = /^ROUND\((.+),\s*(\d+)\)$/i.exec(f);
  if (roundMatch) {
    const inner = evalSimpleNumericFormula(roundMatch[1]!, grid);
    if (inner === undefined) return undefined;
    const d = Math.min(6, Number(roundMatch[2]));
    const p = 10 ** d;
    return Math.round(inner * p) / p;
  }

  // SUM / AVERAGE / COUNT / MIN / MAX on single range
  const aggMatch = /^(SUM|AVERAGE|COUNT|MIN|MAX)\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i.exec(f);
  if (aggMatch) {
    const fn = aggMatch[1]!.toUpperCase();
    const nums = readRange(aggMatch[2]!, aggMatch[3]!, aggMatch[4]!, aggMatch[5]!);
    if (fn === 'COUNT') return nums.length;
    if (nums.length === 0) return 0;
    if (fn === 'SUM') return Math.round(nums.reduce((a, b) => a + b, 0) * 1e6) / 1e6;
    if (fn === 'AVERAGE') return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 1e6) / 1e6;
    if (fn === 'MIN') return Math.min(...nums);
    if (fn === 'MAX') return Math.max(...nums);
  }

  // Simple cell arithmetic: A2+B2, C2/C10, C2/C10*100, etc. (only safe digits, ops, parens, cell refs)
  if (/^[A-Z0-9+\-*/().\s]+$/i.test(f) && /[A-Z]+\d+/i.test(f)) {
    let failed = false;
    const substituted = f.replace(/\b([A-Z]+)(\d+)\b/gi, (_m, c: string, r: string) => {
      const val = readCell(c, r);
      if (val === null) {
        failed = true;
        return '0';
      }
      return String(val);
    });
    if (!failed && /^[0-9+\-*/().\s]+$/.test(substituted)) {
      try {
        const res = Function(`"use strict"; return (${substituted});`)() as unknown;
        if (typeof res === 'number' && Number.isFinite(res)) {
          return Math.round(res * 1e6) / 1e6;
        }
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export async function buildProXlsxBuffer(opts: ProXlsxOptions): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Telo';
  workbook.created = new Date();
  workbook.modified = new Date();

  const rawSheets =
    Array.isArray(opts.sheets) && opts.sheets.length > 0
      ? opts.sheets
      : [{ name: opts.title || '统计汇总', headers: ['项目', '数值'], rows: [] }];

  const usedNames = new Set<string>();
  const thinBorder: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FFD4DCE8' } };
  const primaryBorder: Partial<ExcelJS.Border> = { style: 'medium', color: { argb: 'FF1B365D' } };

  for (let sIdx = 0; sIdx < rawSheets.length; sIdx++) {
    const sheetSpec = rawSheets[sIdx]!;
    const safeName = sanitizeSheetName(sheetSpec.name, usedNames, sIdx);
    const headers =
      Array.isArray(sheetSpec.headers) && sheetSpec.headers.length > 0
        ? sheetSpec.headers.map((h) => cleanText(String(h ?? '')))
        : ['项目', '数值'];
    const rows = Array.isArray(sheetSpec.rows) ? sheetSpec.rows : [];
    const colCount = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));
    const paddedHeaders = Array.from({ length: colCount }, (_, i) => headers[i] || `列${i + 1}`);

    const ws = workbook.addWorksheet(safeName, {
      views: [{ state: 'frozen', ySplit: 1 }]
    });

    // Track numeric grid for safe formula pre-evaluation
    const numericGrid: Array<Array<number | null>> = [];
    const maxColWidths = paddedHeaders.map((h) => Math.max(10, Math.min(42, visualTextWidth(h) + 4)));

    // Header row
    const headerRow = ws.addRow(paddedHeaders);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
      cell.font = { name: DOC_FONT_EA, size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B365D' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = { top: primaryBorder, bottom: primaryBorder, left: thinBorder, right: thinBorder };
    });

    // Data rows
    for (let ri = 0; ri < rows.length; ri++) {
      const rawRow = Array.isArray(rows[ri]) ? rows[ri]! : [];
      const rowNums: Array<number | null> = Array.from({ length: colCount }, () => null);
      numericGrid.push(rowNums);

      const firstText = cleanText(String(rawRow[0] ?? '')).trim();
      const isTotalRow = /^(合计|总计|小计|汇总|总学时|总学分)/.test(firstText);

      const excelValues: Array<ExcelJS.CellValue> = [];
      const cellMeta: Array<{ isNum: boolean; isPct: boolean; tone: 'none' | 'danger' | 'warn' }> = [];

      for (let ci = 0; ci < colCount; ci++) {
        const rawVal = rawRow[ci];
        let isNum = false;
        let isPct = false;
        let tone: 'none' | 'danger' | 'warn' = 'none';

        if (rawVal === null || rawVal === undefined || rawVal === '') {
          excelValues.push('');
        } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          excelValues.push(rawVal);
          rowNums[ci] = rawVal;
          isNum = true;
          maxColWidths[ci] = Math.max(maxColWidths[ci]!, Math.min(42, String(rawVal).length + 4));
        } else {
          const str = cleanText(String(rawVal)).trim();
          if (str.startsWith('=') && str.length > 1) {
            const formulaBody = str.slice(1).trim();
            const cached = evalSimpleNumericFormula(formulaBody, numericGrid);
            excelValues.push(cached !== undefined ? { formula: formulaBody, result: cached } : { formula: formulaBody });
            if (cached !== undefined) rowNums[ci] = cached;
            isNum = true;
            maxColWidths[ci] = Math.max(maxColWidths[ci]!, 13);
          } else if (/^[+-]?\d+(?:\.\d+)?%$/.test(str)) {
            const num = Number(str.slice(0, -1)) / 100;
            if (Number.isFinite(num)) {
              excelValues.push(num);
              rowNums[ci] = num;
              isNum = true;
              isPct = true;
            } else {
              excelValues.push(str);
            }
            maxColWidths[ci] = Math.max(maxColWidths[ci]!, 11);
          } else if (/^[+-]?\d+(?:\.\d+)?$/.test(str) && !(str.length > 1 && str.startsWith('0') && !str.startsWith('0.'))) {
            const num = Number(str);
            if (Number.isFinite(num) && Math.abs(num) < 1e15) {
              excelValues.push(num);
              rowNums[ci] = num;
              isNum = true;
            } else {
              excelValues.push(str);
            }
            maxColWidths[ci] = Math.max(maxColWidths[ci]!, Math.min(42, str.length + 4));
          } else {
            excelValues.push(str);
            if (/异常|超标|缺口|不通过|高风险|不足|冲突|超限|预警|废标/.test(str)) {
              tone = 'danger';
            } else if (/待确认|中风险|需核对|偏高|偏低|待补充/.test(str)) {
              tone = 'warn';
            }
            maxColWidths[ci] = Math.max(maxColWidths[ci]!, Math.min(44, visualTextWidth(str) + 4));
          }
        }
        cellMeta.push({ isNum, isPct, tone });
      }

      const rowObj = ws.addRow(excelValues);
      rowObj.height = 22;

      rowObj.eachCell({ includeEmpty: true }, (cell, colNum) => {
        const meta = cellMeta[colNum - 1] || { isNum: false, isPct: false, tone: 'none' };
        const bgArgb =
          meta.tone === 'danger'
            ? 'FFFDE8E8'
            : meta.tone === 'warn'
              ? 'FFFEF3C7'
              : isTotalRow
                ? 'FFF4EFE2'
                : ri % 2 === 1
                  ? 'FFF8FAFC'
                  : 'FFFFFFFF';
        const fgArgb =
          meta.tone === 'danger'
            ? 'FFB91C1C'
            : meta.tone === 'warn'
              ? 'FF92400E'
              : isTotalRow
                ? 'FF1B365D'
                : 'FF1F2328';

        cell.font = {
          name: DOC_FONT_EA,
          size: 10,
          bold: isTotalRow || meta.tone === 'danger',
          color: { argb: fgArgb }
        };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
        cell.alignment = {
          vertical: 'middle',
          horizontal: meta.isNum ? 'right' : 'left',
          wrapText: true
        };
        if (meta.isPct) {
          cell.numFmt = '0.0%';
        } else if (meta.isNum && typeof cell.value === 'number' && !Number.isInteger(cell.value)) {
          cell.numFmt = '#,##0.00';
        }
        cell.border = {
          top: isTotalRow ? primaryBorder : thinBorder,
          bottom: ri === rows.length - 1 ? primaryBorder : thinBorder,
          left: thinBorder,
          right: thinBorder
        };
      });
    }

    // Optional footnote below table
    if (sheetSpec.footnote && sheetSpec.footnote.trim()) {
      const noteRow = ws.addRow([cleanText(sheetSpec.footnote.trim())]);
      noteRow.height = 20;
      if (colCount > 1) {
        ws.mergeCells(noteRow.number, 1, noteRow.number, colCount);
      }
      const noteCell = noteRow.getCell(1);
      noteCell.font = { name: DOC_FONT_EA, size: 9, italic: true, color: { argb: 'FF5F6B7A' } };
      noteCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    }

    // Apply CJK-aware column widths
    for (let ci = 0; ci < colCount; ci++) {
      ws.getColumn(ci + 1).width = Math.max(10, Math.min(44, maxColWidths[ci] || 14));
    }

    // Enable autoFilter on header row when data exists
    if (rows.length > 0 && colCount >= 1) {
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: colCount }
      };
    }
  }

  const arrBuf = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(arrBuf) ? arrBuf : Buffer.from(arrBuf);
}
