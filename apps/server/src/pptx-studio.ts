import zlib from 'node:zlib';
import type {
  PptxChartData,
  PptxColumnContent,
  PptxDeckInput,
  PptxKpiItem,
  PptxMatrixCard,
  PptxSlideInput,
  PptxSlideLayout,
  PptxSlidePreviewDTO,
  PptxTableData,
  PptxThemeKey,
  PptxThemePaletteDTO,
  PptxTimelineItem
} from '@teachcub/shared';

// ============================================================================
// Pure-Node Standard OOXML (.pptx PresentationML) Engine
// Build / Parse / Partial Edit — Zero External Binary Dependencies
// ============================================================================

export const SLIDE_WIDTH_EMU = 12192000; // 13.333 in (16:9 widescreen)
export const SLIDE_HEIGHT_EMU = 6858000; // 7.5 in
export const NOTES_WIDTH_EMU = 6858000;
export const NOTES_HEIGHT_EMU = 9144000;

export const PPTX_THEMES: Record<PptxThemeKey, PptxThemePaletteDTO> = {
  'banana-paper': {
    key: 'banana-paper',
    label: 'Telo 奶油暖纸',
    bgHex: 'FCFBF8',
    surfaceHex: 'F4F0E6',
    primaryHex: '1C1917',
    accentHex: 'D99B10',
    textHex: '1C1917',
    mutedHex: '655D54',
    borderHex: 'E4DDD0',
    titleBgHex: '1C1917',
    titleTextHex: 'FCFBF8',
    titleSubHex: 'E7DEC9'
  },
  'academic-navy': {
    key: 'academic-navy',
    label: '高校深蓝',
    bgHex: 'F8FAFC',
    surfaceHex: 'EDF3FA',
    primaryHex: '1B365D',
    accentHex: '2B6CB0',
    textHex: '1A202C',
    mutedHex: '4A5568',
    borderHex: 'D4E0EE',
    titleBgHex: '1B365D',
    titleTextHex: 'FFFFFF',
    titleSubHex: 'D6E4F0'
  },
  'pine-green': {
    key: 'pine-green',
    label: '松青学术',
    bgHex: 'F7FAF8',
    surfaceHex: 'EAF3EE',
    primaryHex: '145348',
    accentHex: '1E7A68',
    textHex: '162A26',
    mutedHex: '4B635D',
    borderHex: 'CFE2D9',
    titleBgHex: '145348',
    titleTextHex: 'F7FAF8',
    titleSubHex: 'CCE5DE'
  },
  'slate-modern': {
    key: 'slate-modern',
    label: '极简石板灰',
    bgHex: 'FAFAFB',
    surfaceHex: 'F0F2F5',
    primaryHex: '27303F',
    accentHex: '4F6272',
    textHex: '1E242B',
    mutedHex: '5A6573',
    borderHex: 'DBE1E8',
    titleBgHex: '27303F',
    titleTextHex: 'FFFFFF',
    titleSubHex: 'D5DCE4'
  }
};

export const VALID_PPTX_THEMES: PptxThemeKey[] = [
  'banana-paper',
  'academic-navy',
  'pine-green',
  'slate-modern'
];

export const VALID_PPTX_LAYOUTS: PptxSlideLayout[] = [
  'title',
  'agenda',
  'bullets',
  'two_column',
  'table',
  'kpi',
  'chart',
  'timeline',
  'matrix',
  'summary'
];

export function normalizePptxTheme(raw?: string): PptxThemeKey {
  if (raw && (VALID_PPTX_THEMES as string[]).includes(raw)) {
    return raw as PptxThemeKey;
  }
  return 'banana-paper';
}

export function getPptxPalette(theme?: PptxThemeKey): PptxThemePaletteDTO {
  return PPTX_THEMES[normalizePptxTheme(theme)];
}

export interface ParsedPptxDeck {
  title: string;
  theme: PptxThemeKey;
  palette: PptxThemePaletteDTO;
  slideCount: number;
  widthEmu: number;
  heightEmu: number;
  isTeloNative: boolean;
  slides: PptxSlidePreviewDTO[];
}

export type PptxEditOperation =
  | {
      type: 'update_slide';
      slideIndex: number; // 1-based
      layout?: PptxSlideLayout;
      title?: string;
      subtitle?: string;
      sectionTag?: string;
      bullets?: string[];
      leftColumn?: PptxColumnContent;
      rightColumn?: PptxColumnContent;
      table?: PptxTableData;
      kpis?: PptxKpiItem[];
      chart?: PptxChartData;
      timeline?: PptxTimelineItem[];
      matrix?: PptxMatrixCard[];
      notes?: string;
      textReplacements?: Array<{ find: string; replace: string }>;
    }
  | {
      type: 'insert_slide';
      position?: number; // 1-based; omit to append at end
      slide: PptxSlideInput;
    }
  | {
      type: 'delete_slide';
      slideIndex: number; // 1-based
    }
  | {
      type: 'reorder_slides';
      order: number[]; // 1-based permutation of 1..N
    }
  | {
      type: 'set_theme';
      theme: PptxThemeKey;
    };

interface TeloDeckMeta {
  v: number;
  title: string;
  theme: PptxThemeKey;
  slides: Array<{
    layout: PptxSlideLayout;
    sectionTag?: string;
    kpis?: PptxKpiItem[];
    chart?: PptxChartData;
    timeline?: PptxTimelineItem[];
    matrix?: PptxMatrixCard[];
  }>;
}

// ============================================================================
// Pure-Node ZIP Reader (Central Directory Aware) & Writer (CRC32 + Deflate)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function getDosTimestamp(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
}

export function buildZipArchive(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const { dosTime, dosDate } = getDosTimestamp();
  let offset = 0;

  // Deduplicate by normalized path (last wins) while keeping stable order
  const dedup = new Map<string, Buffer>();
  for (const e of entries) {
    const normName = e.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const rawBuf = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    dedup.set(normName, rawBuf);
  }

  let count = 0;
  for (const [entryName, rawBuf] of dedup.entries()) {
    const nameBuf = Buffer.from(entryName, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const useStore = compressed.length >= rawBuf.length;
    const payload = useStore ? rawBuf : compressed;
    const method = useStore ? 0 : 8;
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
    count += 1;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export function readZipArchive(buffer: Buffer): Map<string, Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('无效的 ZIP/PPTX 文件（文件过小）');
  }
  // Locate End of Central Directory (EOCD) scanning backwards (comment up to 65535 bytes)
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdPos = -1;
  for (let p = buffer.length - 22; p >= minPos; p--) {
    if (buffer.readUInt32LE(p) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(p + 20);
      if (p + 22 + commentLen === buffer.length) {
        eocdPos = p;
        break;
      }
    }
  }
  if (eocdPos === -1) {
    throw new Error('无效的 ZIP/PPTX 文件（未找到中央目录尾记录）');
  }

  const entryCount = buffer.readUInt16LE(eocdPos + 10);
  const cdSize = buffer.readUInt32LE(eocdPos + 12);
  const cdOffset = buffer.readUInt32LE(eocdPos + 16);
  if (cdOffset + cdSize > buffer.length) {
    throw new Error('ZIP 中央目录越界，文件可能已损坏');
  }

  const entries = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount && pos + 46 <= cdOffset + cdSize; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('ZIP 中央目录结构损坏');
    }
    const compMethod = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const fileName = buffer
      .subarray(pos + 46, pos + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    pos += 46 + nameLen + extraLen + commentLen;

    if (!fileName || fileName.endsWith('/')) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buffer.length) continue;

    const rawSlice = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (compMethod === 0) {
      data = Buffer.from(rawSlice);
    } else if (compMethod === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      continue;
    }
    entries.set(fileName, data);
  }
  return entries;
}

// ============================================================================
// XML Escaping, Unescaping & Relative Path Helpers
// ============================================================================

function cleanXmlText(s: string): string {
  // Strip illegal XML 1.0 control characters so PowerPoint/WPS/Keynote never reject the file
  return String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
}

function escapeXml(s: string): string {
  return cleanXmlText(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function resolveZipRelPath(sourcePartPath: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, '/').trim();
  if (cleanTarget.startsWith('/')) {
    return cleanTarget.replace(/^\/+/, '');
  }
  const baseParts = sourcePartPath.replace(/\\/g, '/').split('/');
  baseParts.pop(); // remove filename
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join('/');
}

function getRelsPathForPart(partPath: string): string {
  const clean = partPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  if (idx === -1) return `_rels/${clean}.rels`;
  return `${clean.slice(0, idx)}/_rels/${clean.slice(idx + 1)}.rels`;
}

// ============================================================================
// OOXML DrawingML & PresentationML Slide Builders
// ============================================================================

const FONT_LATIN = 'Microsoft YaHei';
const FONT_EA = 'Microsoft YaHei';
const FONT_CS = 'PingFang SC';

function buildRunXml(
  text: string,
  opts: { sizePt: number; colorHex: string; bold?: boolean; italic?: boolean }
): string {
  const sz = Math.max(800, Math.round(opts.sizePt * 100));
  const bAttr = opts.bold ? ' b="1"' : '';
  const iAttr = opts.italic ? ' i="1"' : '';
  return `<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${bAttr}${iAttr} dirty="0"><a:solidFill><a:srgbClr val="${opts.colorHex}"/></a:solidFill><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_CS}"/></a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
}

function buildParagraphXml(
  text: string,
  opts: {
    sizePt: number;
    colorHex: string;
    bold?: boolean;
    italic?: boolean;
    align?: 'l' | 'ctr' | 'r';
    bulletChar?: string;
    bulletColorHex?: string;
    spaceBeforePt?: number;
    spaceAfterPt?: number;
    lineSpacingPct?: number;
    marL?: number;
    indent?: number;
  }
): string {
  const alignAttr = opts.align ? ` algn="${opts.align}"` : '';
  const marLAttr = opts.marL !== undefined ? ` marL="${opts.marL}"` : '';
  const indentAttr = opts.indent !== undefined ? ` indent="${opts.indent}"` : '';
  const pPrChildren: string[] = [];
  if (opts.lineSpacingPct) {
    pPrChildren.push(`<a:lnSpc><a:spcPct val="${Math.round(opts.lineSpacingPct * 1000)}"/></a:lnSpc>`);
  }
  if (opts.spaceBeforePt) {
    pPrChildren.push(`<a:spcBef><a:spcPts val="${Math.round(opts.spaceBeforePt * 100)}"/></a:spcBef>`);
  }
  if (opts.spaceAfterPt) {
    pPrChildren.push(`<a:spcAft><a:spcPts val="${Math.round(opts.spaceAfterPt * 100)}"/></a:spcAft>`);
  }
  if (opts.bulletChar) {
    if (opts.bulletColorHex) {
      pPrChildren.push(`<a:buClr><a:srgbClr val="${opts.bulletColorHex}"/></a:buClr>`);
    }
    pPrChildren.push(`<a:buChar char="${escapeXml(opts.bulletChar)}"/>`);
  } else {
    pPrChildren.push('<a:buNone/>');
  }
  const pPr = `<a:pPr${marLAttr}${indentAttr}${alignAttr}>${pPrChildren.join('')}</a:pPr>`;
  const lines = cleanXmlText(text).split(/\r?\n/);
  const runs = lines.map((line, i) => {
    const r = buildRunXml(line, {
      sizePt: opts.sizePt,
      colorHex: opts.colorHex,
      bold: opts.bold,
      italic: opts.italic
    });
    return i === 0 ? r : `<a:br/>${r}`;
  });
  const endRPr = `<a:endParaRPr lang="zh-CN" sz="${Math.max(800, Math.round(opts.sizePt * 100))}"/>`;
  return `<a:p>${pPr}${runs.join('')}${endRPr}</a:p>`;
}

function buildRectShapeXml(opts: {
  id: number;
  name: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  fillHex?: string;
  borderHex?: string;
  borderPt?: number;
  rounded?: boolean;
  roundAdj?: number;
  paragraphs?: string[];
  anchor?: 't' | 'ctr' | 'b';
  padL?: number;
  padR?: number;
  padT?: number;
  padB?: number;
  autofit?: boolean;
}): string {
  const geom = opts.rounded
    ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${opts.roundAdj ?? 5500}"/></a:avLst></a:prstGeom>`
    : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  const fillXml = opts.fillHex
    ? `<a:solidFill><a:srgbClr val="${opts.fillHex}"/></a:solidFill>`
    : '<a:noFill/>';
  const lnXml = opts.borderHex
    ? `<a:ln w="${Math.round((opts.borderPt ?? 1) * 12700)}"><a:solidFill><a:srgbClr val="${opts.borderHex}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';

  const padL = opts.padL ?? 91440;
  const padR = opts.padR ?? 91440;
  const padT = opts.padT ?? 45720;
  const padB = opts.padB ?? 45720;
  const anchor = opts.anchor ?? 't';
  const bodyPrInner = opts.autofit ? '<a:normAutofit/>' : '';
  const bodyPr = `<a:bodyPr wrap="square" lIns="${padL}" tIns="${padT}" rIns="${padR}" bIns="${padB}" anchor="${anchor}">${bodyPrInner}</a:bodyPr>`;
  const paras = opts.paragraphs && opts.paragraphs.length > 0 ? opts.paragraphs.join('') : '<a:p><a:endParaRPr lang="zh-CN"/></a:p>';

  return `<p:sp>
  <p:nvSpPr>
    <p:cNvPr id="${opts.id}" name="${escapeXml(opts.name)}"/>
    <p:cNvSpPr${opts.paragraphs ? ' txBox="1"' : ''}/>
    <p:nvPr/>
  </p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${Math.round(opts.x)}" y="${Math.round(opts.y)}"/><a:ext cx="${Math.round(opts.cx)}" cy="${Math.round(opts.cy)}"/></a:xfrm>
    ${geom}
    ${fillXml}
    ${lnXml}
  </p:spPr>
  <p:txBody>
    ${bodyPr}
    <a:lstStyle/>
    ${paras}
  </p:txBody>
</p:sp>`;
}

function inferSlideLayout(slide: PptxSlideInput, indexZeroBased: number, totalSlides: number): PptxSlideLayout {
  if (slide.layout && (VALID_PPTX_LAYOUTS as string[]).includes(slide.layout)) {
    return slide.layout;
  }
  if (slide.kpis && slide.kpis.length > 0) {
    return 'kpi';
  }
  if (slide.chart && Array.isArray(slide.chart.items) && slide.chart.items.length > 0) {
    return 'chart';
  }
  if (slide.timeline && slide.timeline.length > 0) {
    return 'timeline';
  }
  if (slide.matrix && slide.matrix.length > 0) {
    return 'matrix';
  }
  if (slide.table && (slide.table.headers.length > 0 || slide.table.rows.length > 0)) {
    return 'table';
  }
  if (slide.leftColumn || slide.rightColumn) {
    return 'two_column';
  }
  if (indexZeroBased === 0 && (!slide.bullets || slide.bullets.length === 0)) {
    return 'title';
  }
  if (/目录|议程|提纲|大纲|日程|agenda|contents/i.test(slide.title)) {
    return 'agenda';
  }
  if (
    indexZeroBased === totalSlides - 1 &&
    totalSlides > 1 &&
    /总结|结语|核心结论|致谢|展望|行动建议|summary|conclusion/i.test(slide.title)
  ) {
    return 'summary';
  }
  return 'bullets';
}

function calcBulletFontPt(bullets: string[], maxBase = 19): number {
  const count = bullets.length;
  const totalChars = bullets.reduce((acc, b) => acc + b.length, 0);
  const maxLen = bullets.reduce((acc, b) => Math.max(acc, b.length), 0);
  let pt = maxBase;
  if (count >= 7 || totalChars > 340 || maxLen > 75) pt = Math.min(pt, 13.5);
  else if (count >= 5 || totalChars > 220 || maxLen > 52) pt = Math.min(pt, 15.5);
  else if (count >= 4 || totalChars > 140) pt = Math.min(pt, 17);
  return pt;
}

function calcTitleFontPt(title: string, base: number, minPt: number): number {
  const len = title.trim().length;
  if (len > 36) return Math.max(minPt, base - 8);
  if (len > 24) return Math.max(minPt, base - 4);
  return base;
}

function buildTableGraphicFrameXml(opts: {
  id: number;
  x: number;
  y: number;
  cx: number;
  cy: number;
  table: PptxTableData;
  palette: PptxThemePaletteDTO;
}): string {
  const headers = opts.table.headers.length > 0 ? opts.table.headers : ['项目', '说明'];
  const colCount = Math.max(1, headers.length);
  const rows = opts.table.rows || [];
  const totalRows = 1 + rows.length;
  const colW = Math.floor(opts.cx / colCount);
  const rowH = Math.max(360000, Math.min(620000, Math.floor(opts.cy / Math.max(totalRows, 2))));
  const fontPt = totalRows >= 8 || colCount >= 6 ? 11.5 : totalRows >= 6 || colCount >= 5 ? 12.5 : 14;

  const gridCols = Array.from({ length: colCount }, () => `<a:gridCol w="${colW}"/>`).join('');

  const buildCell = (text: string, isHeader: boolean, isAlt: boolean) => {
    const fillHex = isHeader ? opts.palette.primaryHex : isAlt ? opts.palette.surfaceHex : 'FFFFFF';
    const textHex = isHeader ? 'FFFFFF' : opts.palette.textHex;
    const borderLn = `<a:solidFill><a:srgbClr val="${opts.palette.borderHex}"/></a:solidFill>`;
    const pXml = buildParagraphXml(String(text ?? ''), {
      sizePt: isHeader ? Math.min(fontPt + 0.5, 15) : fontPt,
      colorHex: textHex,
      bold: isHeader,
      align: 'l'
    });
    return `<a:tc>
  <a:txBody>
    <a:bodyPr wrap="square" anchor="ctr"><a:normAutofit/></a:bodyPr>
    <a:lstStyle/>
    ${pXml}
  </a:txBody>
  <a:tcPr marL="91440" marR="91440" marT="54864" marB="54864" anchor="ctr">
    <a:lnL w="6350">${borderLn}</a:lnL>
    <a:lnR w="6350">${borderLn}</a:lnR>
    <a:lnT w="6350">${borderLn}</a:lnT>
    <a:lnB w="6350">${borderLn}</a:lnB>
    <a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>
  </a:tcPr>
</a:tc>`;
  };

  const headerRowXml = `<a:tr h="${Math.round(rowH * 1.05)}">${headers
    .map((h) => buildCell(String(h ?? ''), true, false))
    .join('')}</a:tr>`;

  const bodyRowsXml = rows
    .slice(0, 14)
    .map((row, rIdx) => {
      const cells = Array.from({ length: colCount }, (_v, cIdx) =>
        buildCell(String(row[cIdx] ?? ''), false, rIdx % 2 === 1)
      );
      return `<a:tr h="${rowH}">${cells.join('')}</a:tr>`;
    })
    .join('\n');

  return `<p:graphicFrame>
  <p:nvGraphicFramePr>
    <p:cNvPr id="${opts.id}" name="TeloTable"/>
    <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
    <p:nvPr/>
  </p:nvGraphicFramePr>
  <p:xfrm><a:off x="${Math.round(opts.x)}" y="${Math.round(opts.y)}"/><a:ext cx="${Math.round(opts.cx)}" cy="${Math.round(opts.cy)}"/></p:xfrm>
  <a:graphic>
    <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl>
        <a:tblPr firstRow="1" bandRow="1"/>
        <a:tblGrid>${gridCols}</a:tblGrid>
        ${headerRowXml}
        ${bodyRowsXml}
      </a:tbl>
    </a:graphicData>
  </a:graphic>
</p:graphicFrame>`;
}

function buildSlideXml(opts: {
  slide: PptxSlideInput;
  layout: PptxSlideLayout;
  slideIndex: number; // 1-based
  totalSlides: number;
  deckTitle: string;
  palette: PptxThemePaletteDTO;
}): string {
  const { slide, layout, slideIndex, totalSlides, deckTitle, palette } = opts;
  let idSeq = 2;
  const nextId = () => idSeq++;
  const shapes: string[] = [];

  const isDarkSlide = layout === 'title' || layout === 'summary';
  const bgHex = isDarkSlide ? palette.titleBgHex : palette.bgHex;
  const titleText = (slide.title || `第 ${slideIndex} 页`).trim();
  const subtitleText = (slide.subtitle || '').trim();
  const sectionTag = (slide.sectionTag || '').trim();
  const bullets = (slide.bullets || []).map((b) => String(b || '').trim()).filter(Boolean);

  if (layout === 'title') {
    // Left vertical accent bar
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloDecorLeftBar',
        x: 0,
        y: 0,
        cx: 240000,
        cy: SLIDE_HEIGHT_EMU,
        fillHex: palette.accentHex
      })
    );
    // Subtle decorative geometric accent top-right
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloDecorTopLine',
        x: 920000,
        y: 960000,
        cx: 1350000,
        cy: 76000,
        fillHex: palette.accentHex
      })
    );
    if (sectionTag) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloSectionTag',
          x: 920000,
          y: 1180000,
          cx: 9600000,
          cy: 420000,
          padL: 0,
          padT: 0,
          paragraphs: [
            buildParagraphXml(sectionTag, {
              sizePt: 14,
              colorHex: palette.accentHex,
              bold: true
            })
          ]
        })
      );
    }
    // Main hero title
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloTitle',
        x: 920000,
        y: sectionTag ? 1720000 : 1580000,
        cx: 10300000,
        cy: 2150000,
        padL: 0,
        padR: 0,
        anchor: 'ctr',
        autofit: true,
        paragraphs: [
          buildParagraphXml(titleText, {
            sizePt: calcTitleFontPt(titleText, 40, 28),
            colorHex: palette.titleTextHex,
            bold: true,
            lineSpacingPct: 118
          })
        ]
      })
    );
    if (subtitleText) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloSubtitle',
          x: 920000,
          y: 3980000,
          cx: 9800000,
          cy: 950000,
          padL: 0,
          padR: 0,
          autofit: true,
          paragraphs: [
            buildParagraphXml(subtitleText, {
              sizePt: 19,
              colorHex: palette.titleSubHex,
              lineSpacingPct: 132
            })
          ]
        })
      );
    }
    if (bullets.length > 0) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloBody',
          x: 920000,
          y: 5050000,
          cx: 9800000,
          cy: 1100000,
          padL: 0,
          autofit: true,
          paragraphs: bullets.slice(0, 4).map((b) =>
            buildParagraphXml(b, {
              sizePt: 13,
              colorHex: palette.titleSubHex,
              spaceAfterPt: 4
            })
          )
        })
      );
    }
    // Subtle page number on title
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloPageNum',
        x: 9900000,
        y: 6320000,
        cx: 1600000,
        cy: 320000,
        paragraphs: [
          buildParagraphXml(`${slideIndex} / ${totalSlides}`, {
            sizePt: 10,
            colorHex: palette.titleSubHex,
            align: 'r'
          })
        ]
      })
    );
  } else if (layout === 'summary') {
    // Left vertical accent bar
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloDecorLeftBar',
        x: 0,
        y: 0,
        cx: 220000,
        cy: SLIDE_HEIGHT_EMU,
        fillHex: palette.accentHex
      })
    );
    // Tag
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloSectionTag',
        x: 820000,
        y: 620000,
        cx: 6000000,
        cy: 380000,
        padL: 0,
        paragraphs: [
          buildParagraphXml(sectionTag || '核心结论与行动建议', {
            sizePt: 13,
            colorHex: palette.accentHex,
            bold: true
          })
        ]
      })
    );
    // Hero summary headline
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloTitle',
        x: 820000,
        y: 1080000,
        cx: 10550000,
        cy: 1500000,
        padL: 0,
        autofit: true,
        paragraphs: [
          buildParagraphXml(titleText, {
            sizePt: calcTitleFontPt(titleText, 34, 24),
            colorHex: palette.titleTextHex,
            bold: true,
            lineSpacingPct: 120
          })
        ]
      })
    );
    if (subtitleText) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloSubtitle',
          x: 820000,
          y: 2620000,
          cx: 10200000,
          cy: 640000,
          padL: 0,
          autofit: true,
          paragraphs: [
            buildParagraphXml(subtitleText, {
              sizePt: 16.5,
              colorHex: palette.titleSubHex,
              lineSpacingPct: 130
            })
          ]
        })
      );
    }
    if (bullets.length > 0) {
      const cardCount = Math.min(bullets.length, 3);
      if (bullets.length <= 3) {
        const gap = 260000;
        const totalW = 10550000;
        const cardW = Math.floor((totalW - gap * (cardCount - 1)) / cardCount);
        bullets.slice(0, 3).forEach((item, idx) => {
          const cx0 = 820000 + idx * (cardW + gap);
          // Card accent top bar
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloSummaryBar_${idx}`,
              x: cx0,
              y: 3560000,
              cx: cardW,
              cy: 76000,
              fillHex: palette.accentHex
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloSummaryCard_${idx}`,
              x: cx0,
              y: 3636000,
              cx: cardW,
              cy: 2240000,
              fillHex: palette.surfaceHex,
              padL: 160000,
              padR: 160000,
              padT: 160000,
              padB: 140000,
              autofit: true,
              paragraphs: [
                buildParagraphXml(`0${idx + 1}`, {
                  sizePt: 13,
                  colorHex: palette.accentHex,
                  bold: true,
                  spaceAfterPt: 8
                }),
                buildParagraphXml(item, {
                  sizePt: calcBulletFontPt([item], 15.5),
                  colorHex: palette.textHex,
                  lineSpacingPct: 132
                })
              ]
            })
          );
        });
      } else {
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: 'TeloBody',
            x: 820000,
            y: 3440000,
            cx: 10550000,
            cy: 2560000,
            fillHex: palette.surfaceHex,
            rounded: true,
            padL: 220000,
            padR: 220000,
            padT: 160000,
            padB: 160000,
            autofit: true,
            paragraphs: bullets.map((b) =>
              buildParagraphXml(b, {
                sizePt: calcBulletFontPt(bullets, 16),
                colorHex: palette.textHex,
                bulletChar: '•',
                bulletColorHex: palette.accentHex,
                marL: 240000,
                indent: -200000,
                spaceAfterPt: 8,
                lineSpacingPct: 128
              })
            )
          })
        );
      }
    }
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloFooter',
        x: 820000,
        y: 6340000,
        cx: 8200000,
        cy: 300000,
        padL: 0,
        paragraphs: [
          buildParagraphXml(deckTitle, {
            sizePt: 10,
            colorHex: palette.titleSubHex
          })
        ]
      })
    );
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloPageNum',
        x: 9900000,
        y: 6340000,
        cx: 1500000,
        cy: 300000,
        paragraphs: [
          buildParagraphXml(`${slideIndex} / ${totalSlides}`, {
            sizePt: 10,
            colorHex: palette.titleSubHex,
            align: 'r'
          })
        ]
      })
    );
  } else {
    // Standard Light Content Slide Chrome: Top accent stripe + Header + Footer
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloTopBar',
        x: 0,
        y: 0,
        cx: SLIDE_WIDTH_EMU,
        cy: 90000,
        fillHex: palette.primaryHex
      })
    );
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloTopAccent',
        x: 0,
        y: 0,
        cx: 2400000,
        cy: 90000,
        fillHex: palette.accentHex
      })
    );

    if (sectionTag) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloSectionTag',
          x: 685800,
          y: 230000,
          cx: 5000000,
          cy: 290000,
          padL: 0,
          padT: 0,
          paragraphs: [
            buildParagraphXml(sectionTag, {
              sizePt: 11.5,
              colorHex: palette.accentHex,
              bold: true
            })
          ]
        })
      );
    }

    const titleY = sectionTag ? 500000 : 340000;
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloTitle',
        x: 685800,
        y: titleY,
        cx: 10820400,
        cy: 640000,
        padL: 0,
        padR: 0,
        autofit: true,
        paragraphs: [
          buildParagraphXml(titleText, {
            sizePt: calcTitleFontPt(titleText, 26, 20),
            colorHex: palette.primaryHex,
            bold: true
          })
        ]
      })
    );

    let bodyTopY = titleY + 740000;
    if (subtitleText) {
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloSubtitle',
          x: 685800,
          y: titleY + 620000,
          cx: 10820400,
          cy: 400000,
          padL: 0,
          padR: 0,
          autofit: true,
          paragraphs: [
            buildParagraphXml(subtitleText, {
              sizePt: 13.5,
              colorHex: palette.mutedHex
            })
          ]
        })
      );
      bodyTopY = titleY + 1080000;
    }

    // Subtle header rule
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloHeaderRule',
        x: 685800,
        y: bodyTopY - 80000,
        cx: 10820400,
        cy: 16000,
        fillHex: palette.borderHex
      })
    );

    const bodyH = 6180000 - bodyTopY;

    if (layout === 'agenda') {
      const items = bullets.length > 0 ? bullets : ['背景与目标', '核心方案', '实施步骤', '阶段总结'];
      const twoCols = items.length > 4;
      const cols = twoCols ? 2 : 1;
      const rowsPerCol = Math.ceil(items.length / cols);
      const colGap = 320000;
      const rowGap = 140000;
      const cardW = twoCols ? Math.floor((10820400 - colGap) / 2) : 10820400;
      const cardH = Math.min(920000, Math.floor((bodyH - rowGap * (rowsPerCol - 1)) / Math.max(rowsPerCol, 1)));
      const itemPt = items.length >= 7 ? 14 : items.length >= 5 ? 15.5 : 17.5;

      items.slice(0, 8).forEach((item, idx) => {
        const colIdx = twoCols ? Math.floor(idx / rowsPerCol) : 0;
        const rowIdx = twoCols ? idx % rowsPerCol : idx;
        const x = 685800 + colIdx * (cardW + colGap);
        const y = bodyTopY + 60000 + rowIdx * (cardH + rowGap);
        const numLabel = String(idx + 1).padStart(2, '0');
        // Badge box
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloAgendaBadge_${idx}`,
            x,
            y,
            cx: 760000,
            cy: cardH,
            fillHex: idx % 2 === 0 ? palette.primaryHex : palette.accentHex,
            rounded: true,
            roundAdj: 12000,
            anchor: 'ctr',
            paragraphs: [
              buildParagraphXml(numLabel, {
                sizePt: 16,
                colorHex: 'FFFFFF',
                bold: true,
                align: 'ctr'
              })
            ]
          })
        );
        // Item label card
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloAgendaItem_${idx}`,
            x: x + 840000,
            y,
            cx: cardW - 840000,
            cy: cardH,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            rounded: true,
            roundAdj: 6000,
            anchor: 'ctr',
            padL: 180000,
            padR: 160000,
            autofit: true,
            paragraphs: [
              buildParagraphXml(item, {
                sizePt: itemPt,
                colorHex: palette.textHex,
                bold: true
              })
            ]
          })
        );
      });
    } else if (layout === 'two_column') {
      const half = Math.ceil(bullets.length / 2);
      const left: PptxColumnContent = slide.leftColumn || {
        heading: '左侧要点',
        bullets: bullets.slice(0, half)
      };
      const right: PptxColumnContent = slide.rightColumn || {
        heading: '右侧要点',
        bullets: bullets.slice(half)
      };
      const colGap = 360000;
      const colW = Math.floor((10820400 - colGap) / 2);
      const colY = bodyTopY + 60000;
      const colH = bodyH - 80000;
      const headerH = 560000;

      const renderCol = (
        col: PptxColumnContent,
        x: number,
        headerFill: string,
        headName: string,
        bodyName: string
      ) => {
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: headName,
            x,
            y: colY,
            cx: colW,
            cy: headerH,
            fillHex: headerFill,
            anchor: 'ctr',
            padL: 180000,
            padR: 140000,
            autofit: true,
            paragraphs: [
              buildParagraphXml(col.heading || (headName.includes('Left') ? '要点一' : '要点二'), {
                sizePt: 16,
                colorHex: 'FFFFFF',
                bold: true
              })
            ]
          })
        );
        const colBullets = (col.bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
        const colPt = calcBulletFontPt(colBullets, 16);
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: bodyName,
            x,
            y: colY + headerH,
            cx: colW,
            cy: colH - headerH,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            padL: 200000,
            padR: 180000,
            padT: 180000,
            padB: 160000,
            autofit: true,
            paragraphs:
              colBullets.length > 0
                ? colBullets.map((b) =>
                    buildParagraphXml(b, {
                      sizePt: colPt,
                      colorHex: palette.textHex,
                      bulletChar: '•',
                      bulletColorHex: headerFill,
                      marL: 240000,
                      indent: -190000,
                      spaceAfterPt: 10,
                      lineSpacingPct: 132
                    })
                  )
                : [buildParagraphXml('（待补充本栏要点）', { sizePt: 14, colorHex: palette.mutedHex })]
          })
        );
      };

      renderCol(left, 685800, palette.primaryHex, 'TeloLeftHeading', 'TeloLeftBody');
      renderCol(right, 685800 + colW + colGap, palette.accentHex, 'TeloRightHeading', 'TeloRightBody');
    } else if (layout === 'kpi') {
      const kpis: PptxKpiItem[] =
        Array.isArray(slide.kpis) && slide.kpis.length > 0
          ? slide.kpis.slice(0, 4)
          : bullets.slice(0, 4).map((b, idx) => ({
              label: `核心指标 ${idx + 1}`,
              value: b
            }));
      const count = Math.max(1, kpis.length);
      const hasFooterStrip = bullets.length > 0 && Array.isArray(slide.kpis) && slide.kpis.length > 0;
      const gap = count >= 4 ? 220000 : 300000;
      const totalW = 10820400;
      const cardW = Math.floor((totalW - gap * (count - 1)) / count);
      const cardTopY = bodyTopY + 120000;
      const cardH = hasFooterStrip ? Math.max(2200000, bodyH - 1220000) : Math.max(2600000, bodyH - 220000);
      const valPt = count >= 4 ? 30 : count === 3 ? 34 : 40;

      kpis.forEach((item, idx) => {
        const cx0 = 685800 + idx * (cardW + gap);
        const stripFill = idx % 2 === 0 ? palette.primaryHex : palette.accentHex;
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloKpiBar_${idx}`,
            x: cx0,
            y: cardTopY,
            cx: cardW,
            cy: 90000,
            fillHex: stripFill
          })
        );
        const cardParas: string[] = [
          buildParagraphXml(item.label || `指标 ${idx + 1}`, {
            sizePt: 13.5,
            colorHex: palette.mutedHex,
            bold: true,
            spaceAfterPt: 14
          }),
          buildParagraphXml(String(item.value ?? ''), {
            sizePt: valPt,
            colorHex: stripFill,
            bold: true,
            spaceAfterPt: 10
          })
        ];
        if (item.delta) {
          cardParas.push(
            buildParagraphXml(item.delta, {
              sizePt: 13,
              colorHex: palette.accentHex,
              bold: true,
              spaceAfterPt: 8
            })
          );
        }
        if (item.note) {
          cardParas.push(
            buildParagraphXml(item.note, {
              sizePt: 12.5,
              colorHex: palette.textHex,
              lineSpacingPct: 128
            })
          );
        }
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloKpiCard_${idx}`,
            x: cx0,
            y: cardTopY + 90000,
            cx: cardW,
            cy: cardH - 90000,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            padL: 180000,
            padR: 180000,
            padT: 200000,
            padB: 160000,
            autofit: true,
            paragraphs: cardParas
          })
        );
      });

      if (hasFooterStrip) {
        const stripY = cardTopY + cardH + 180000;
        const stripH = Math.max(660000, bodyTopY + bodyH - stripY - 60000);
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: 'TeloBodyAccent',
            x: 685800,
            y: stripY,
            cx: 76000,
            cy: stripH,
            fillHex: palette.accentHex
          })
        );
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: 'TeloBody',
            x: 761800,
            y: stripY,
            cx: 10744400,
            cy: stripH,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            anchor: 'ctr',
            padL: 200000,
            padR: 180000,
            autofit: true,
            paragraphs: bullets.slice(0, 2).map((b) =>
              buildParagraphXml(b, {
                sizePt: 14,
                colorHex: palette.textHex,
                bulletChar: '•',
                bulletColorHex: palette.accentHex,
                marL: 220000,
                indent: -180000,
                spaceAfterPt: 4
              })
            )
          })
        );
      }
    } else if (layout === 'chart') {
      const chartData: PptxChartData =
        slide.chart && Array.isArray(slide.chart.items) && slide.chart.items.length > 0
          ? slide.chart
          : {
              kind: 'horizontal_bar',
              unit: '',
              items:
                bullets.length > 0
                  ? bullets.slice(0, 6).map((b, i) => ({ label: b, value: Math.max(10, 100 - i * 15) }))
                  : [
                      { label: '核心维度一', value: 85, highlight: true },
                      { label: '核心维度二', value: 65 },
                      { label: '核心维度三', value: 50 }
                    ]
            };
      const items = chartData.items.slice(0, 8);
      const unit = chartData.unit || '';
      const maxVal = Math.max(1, ...items.map((it) => Math.abs(Number(it.value) || 0)));
      const useHorizontal =
        chartData.kind === 'horizontal_bar' ||
        (chartData.kind !== 'bar' && (items.length > 5 || items.some((it) => it.label.length > 8)));

      // Soft container card
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloChartBg',
          x: 685800,
          y: bodyTopY + 70000,
          cx: 10820400,
          cy: bodyH - 110000,
          fillHex: palette.surfaceHex,
          borderHex: palette.borderHex,
          borderPt: 0.75,
          rounded: true,
          roundAdj: 2500
        })
      );

      if (useHorizontal) {
        const innerTop = bodyTopY + 220000;
        const innerH = bodyH - 420000;
        const rowSlot = Math.floor(innerH / Math.max(1, items.length));
        const barH = Math.min(340000, Math.max(190000, Math.floor(rowSlot * 0.56)));
        const labelX = 880000;
        const labelW = 2650000;
        const barX = labelX + labelW + 180000;
        const barMaxW = 6050000;
        const valX = barX + barMaxW + 140000;
        const valW = 1400000;

        items.forEach((it, idx) => {
          const rowY = innerTop + idx * rowSlot + Math.floor((rowSlot - barH) / 2);
          const ratio = Math.max(0.04, Math.min(1, Math.abs(Number(it.value) || 0) / maxVal));
          const fillHex = it.highlight || idx === 0 ? palette.accentHex : palette.primaryHex;
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartLabel_${idx}`,
              x: labelX,
              y: rowY - 30000,
              cx: labelW,
              cy: barH + 60000,
              anchor: 'ctr',
              padL: 0,
              padR: 60000,
              autofit: true,
              paragraphs: [
                buildParagraphXml(it.label, {
                  sizePt: items.length >= 7 ? 12.5 : 14,
                  colorHex: palette.textHex,
                  bold: Boolean(it.highlight),
                  align: 'r'
                })
              ]
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartTrack_${idx}`,
              x: barX,
              y: rowY,
              cx: barMaxW,
              cy: barH,
              fillHex: palette.bgHex,
              borderHex: palette.borderHex,
              borderPt: 0.5,
              rounded: true,
              roundAdj: 12000
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartBar_${idx}`,
              x: barX,
              y: rowY,
              cx: Math.max(160000, Math.round(barMaxW * ratio)),
              cy: barH,
              fillHex,
              rounded: true,
              roundAdj: 12000
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartVal_${idx}`,
              x: valX,
              y: rowY - 30000,
              cx: valW,
              cy: barH + 60000,
              anchor: 'ctr',
              padL: 0,
              paragraphs: [
                buildParagraphXml(`${it.value}${unit}`, {
                  sizePt: items.length >= 7 ? 12.5 : 14,
                  colorHex: fillHex,
                  bold: true
                })
              ]
            })
          );
        });
      } else {
        // Vertical bar chart
        const chartLeft = 1020000;
        const chartW = 10150000;
        const baseLineY = bodyTopY + bodyH - 720000;
        const maxBarH = Math.max(1400000, baseLineY - (bodyTopY + 620000));
        const slotW = Math.floor(chartW / Math.max(1, items.length));
        const barW = Math.min(1150000, Math.max(420000, Math.floor(slotW * 0.52)));

        // Axis baseline
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: 'TeloChartAxis',
            x: chartLeft,
            y: baseLineY,
            cx: chartW,
            cy: 19050,
            fillHex: palette.borderHex
          })
        );

        items.forEach((it, idx) => {
          const ratio = Math.max(0.06, Math.min(1, Math.abs(Number(it.value) || 0) / maxVal));
          const h = Math.max(160000, Math.round(maxBarH * ratio));
          const xCenter = chartLeft + idx * slotW + Math.floor(slotW / 2);
          const bx = xCenter - Math.floor(barW / 2);
          const by = baseLineY - h;
          const fillHex = it.highlight || idx === 0 ? palette.accentHex : palette.primaryHex;

          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartVal_${idx}`,
              x: bx - 120000,
              y: by - 360000,
              cx: barW + 240000,
              cy: 340000,
              anchor: 'b',
              padL: 0,
              padR: 0,
              paragraphs: [
                buildParagraphXml(`${it.value}${unit}`, {
                  sizePt: 13.5,
                  colorHex: fillHex,
                  bold: true,
                  align: 'ctr'
                })
              ]
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartBar_${idx}`,
              x: bx,
              y: by,
              cx: barW,
              cy: h,
              fillHex,
              rounded: true,
              roundAdj: 4000
            })
          );
          shapes.push(
            buildRectShapeXml({
              id: nextId(),
              name: `TeloChartLabel_${idx}`,
              x: chartLeft + idx * slotW + 40000,
              y: baseLineY + 70000,
              cx: slotW - 80000,
              cy: 520000,
              padL: 20000,
              padR: 20000,
              autofit: true,
              paragraphs: [
                buildParagraphXml(it.label, {
                  sizePt: 13,
                  colorHex: palette.textHex,
                  bold: Boolean(it.highlight),
                  align: 'ctr'
                })
              ]
            })
          );
        });
      }
    } else if (layout === 'timeline') {
      const steps: PptxTimelineItem[] =
        Array.isArray(slide.timeline) && slide.timeline.length > 0
          ? slide.timeline.slice(0, 5)
          : (bullets.length > 0 ? bullets.slice(0, 5) : ['启动调研', '方案制定', '评审落地']).map((b, i) => ({
              step: `0${i + 1}`,
              title: b
            }));
      const count = Math.max(1, steps.length);
      const gap = count >= 5 ? 160000 : 240000;
      const totalW = 10820400;
      const colW = Math.floor((totalW - gap * (count - 1)) / count);
      const badgeY = bodyTopY + 260000;
      const badgeH = 480000;
      const lineY = badgeY + Math.floor(badgeH / 2) - 12700;

      // Connecting track line across timeline badges
      if (count > 1) {
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: 'TeloTimelineTrack',
            x: 685800 + Math.floor(colW / 2),
            y: lineY,
            cx: totalW - colW,
            cy: 25400,
            fillHex: palette.borderHex
          })
        );
      }

      const cardY = badgeY + badgeH + 220000;
      const cardH = Math.max(1800000, bodyTopY + bodyH - cardY - 120000);
      steps.forEach((st, idx) => {
        const cx0 = 685800 + idx * (colW + gap);
        const badgeFill = idx % 2 === 0 ? palette.primaryHex : palette.accentHex;
        const badgeW = Math.min(colW, 1380000);
        const badgeX = cx0 + Math.floor((colW - badgeW) / 2);

        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloTimelineBadge_${idx}`,
            x: badgeX,
            y: badgeY,
            cx: badgeW,
            cy: badgeH,
            fillHex: badgeFill,
            rounded: true,
            roundAdj: 24000,
            anchor: 'ctr',
            autofit: true,
            paragraphs: [
              buildParagraphXml(st.step || `0${idx + 1}`, {
                sizePt: 13.5,
                colorHex: 'FFFFFF',
                bold: true,
                align: 'ctr'
              })
            ]
          })
        );

        const cardParas: string[] = [
          buildParagraphXml(st.title || `阶段 ${idx + 1}`, {
            sizePt: count >= 5 ? 14 : 16,
            colorHex: palette.primaryHex,
            bold: true,
            spaceAfterPt: 10
          })
        ];
        if (st.detail) {
          cardParas.push(
            buildParagraphXml(st.detail, {
              sizePt: count >= 5 ? 12 : 13.5,
              colorHex: palette.textHex,
              lineSpacingPct: 132
            })
          );
        }
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloTimelineCard_${idx}`,
            x: cx0,
            y: cardY,
            cx: colW,
            cy: cardH,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            rounded: true,
            roundAdj: 4500,
            padL: 160000,
            padR: 160000,
            padT: 180000,
            padB: 160000,
            autofit: true,
            paragraphs: cardParas
          })
        );
      });
    } else if (layout === 'matrix') {
      const cards: PptxMatrixCard[] =
        Array.isArray(slide.matrix) && slide.matrix.length > 0
          ? slide.matrix.slice(0, 4)
          : (bullets.length > 0 ? bullets.slice(0, 4) : ['象限一', '象限二', '象限三', '象限四']).map((b, i) => ({
              heading: `维度 0${i + 1}`,
              bullets: [b]
            }));
      const cols = 2;
      const rows = Math.ceil(cards.length / 2);
      const colGap = 280000;
      const rowGap = 220000;
      const totalW = 10820400;
      const cardW = Math.floor((totalW - colGap) / cols);
      const availH = bodyH - 120000;
      const cardH = Math.floor((availH - rowGap * Math.max(0, rows - 1)) / Math.max(1, rows));
      const headH = 440000;

      cards.forEach((card, idx) => {
        const c = idx % 2;
        const r = Math.floor(idx / 2);
        const cx0 = 685800 + c * (cardW + colGap);
        const cy0 = bodyTopY + 70000 + r * (cardH + rowGap);
        const headFill = idx % 2 === 0 ? palette.primaryHex : palette.accentHex;
        const headingLabel = card.badge ? `${card.heading}  ·  ${card.badge}` : card.heading;

        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloMatrixHead_${idx}`,
            x: cx0,
            y: cy0,
            cx: cardW,
            cy: headH,
            fillHex: headFill,
            anchor: 'ctr',
            padL: 160000,
            padR: 140000,
            autofit: true,
            paragraphs: [
              buildParagraphXml(headingLabel || `板块 ${idx + 1}`, {
                sizePt: 14.5,
                colorHex: 'FFFFFF',
                bold: true
              })
            ]
          })
        );

        const cBullets = (card.bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
        const bPt = calcBulletFontPt(cBullets, rows >= 2 ? 14 : 15.5);
        shapes.push(
          buildRectShapeXml({
            id: nextId(),
            name: `TeloMatrixCard_${idx}`,
            x: cx0,
            y: cy0 + headH,
            cx: cardW,
            cy: cardH - headH,
            fillHex: palette.surfaceHex,
            borderHex: palette.borderHex,
            borderPt: 0.75,
            padL: 180000,
            padR: 160000,
            padT: 120000,
            padB: 120000,
            autofit: true,
            paragraphs:
              cBullets.length > 0
                ? cBullets.slice(0, 5).map((b) =>
                    buildParagraphXml(b, {
                      sizePt: bPt,
                      colorHex: palette.textHex,
                      bulletChar: '•',
                      bulletColorHex: headFill,
                      marL: 220000,
                      indent: -175000,
                      spaceAfterPt: 6,
                      lineSpacingPct: 128
                    })
                  )
                : [buildParagraphXml('（待补充要点）', { sizePt: 13, colorHex: palette.mutedHex })]
          })
        );
      });
    } else if (layout === 'table') {
      const tblData: PptxTableData = slide.table || {
        headers: ['维度', '现状/指标', '说明'],
        rows:
          bullets.length > 0
            ? bullets.map((b, i) => [`条目 ${i + 1}`, b, ''])
            : [['示例维度', '示例数据', '可在 PowerPoint 中直接编辑']]
      };
      shapes.push(
        buildTableGraphicFrameXml({
          id: nextId(),
          x: 685800,
          y: bodyTopY + 80000,
          cx: 10820400,
          cy: bodyH - 120000,
          table: tblData,
          palette
        })
      );
    } else {
      // 'bullets' standard layout
      const pt = calcBulletFontPt(bullets, 19);
      // Soft card container with left accent strip
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloBodyAccent',
          x: 685800,
          y: bodyTopY + 70000,
          cx: 76000,
          cy: bodyH - 100000,
          fillHex: palette.accentHex
        })
      );
      shapes.push(
        buildRectShapeXml({
          id: nextId(),
          name: 'TeloBody',
          x: 761800,
          y: bodyTopY + 70000,
          cx: 10744400,
          cy: bodyH - 100000,
          fillHex: palette.surfaceHex,
          borderHex: palette.borderHex,
          borderPt: 0.75,
          padL: 260000,
          padR: 220000,
          padT: 200000,
          padB: 180000,
          autofit: true,
          paragraphs:
            bullets.length > 0
              ? bullets.map((b) =>
                  buildParagraphXml(b, {
                    sizePt: pt,
                    colorHex: palette.textHex,
                    bulletChar: '•',
                    bulletColorHex: palette.accentHex,
                    marL: 280000,
                    indent: -220000,
                    spaceAfterPt: bullets.length >= 6 ? 8 : 13,
                    lineSpacingPct: 132
                  })
                )
              : [
                  buildParagraphXml('（点击编辑或向 Telo 说明本页需要补充的要点内容）', {
                    sizePt: 15,
                    colorHex: palette.mutedHex
                  })
                ]
        })
      );
    }

    // Footer rule, deck title & page number
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloFooterRule',
        x: 685800,
        y: 6320000,
        cx: 10820400,
        cy: 12700,
        fillHex: palette.borderHex
      })
    );
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloFooter',
        x: 685800,
        y: 6370000,
        cx: 8600000,
        cy: 300000,
        padL: 0,
        padT: 0,
        paragraphs: [
          buildParagraphXml(deckTitle, {
            sizePt: 10,
            colorHex: palette.mutedHex
          })
        ]
      })
    );
    shapes.push(
      buildRectShapeXml({
        id: nextId(),
        name: 'TeloPageNum',
        x: 9900000,
        y: 6370000,
        cx: 1606200,
        cy: 300000,
        padR: 0,
        padT: 0,
        paragraphs: [
          buildParagraphXml(`${slideIndex} / ${totalSlides}`, {
            sizePt: 10,
            colorHex: palette.mutedHex,
            align: 'r'
          })
        ]
      })
    );
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
      ${shapes.join('\n      ')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildNotesSlideXml(notesText: string, slideNumber: number): string {
  const lines = cleanXmlText(notesText || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd());
  const paras =
    lines.length > 0 && lines.some((l) => l.length > 0)
      ? lines
          .map(
            (line) =>
              `<a:p><a:r><a:rPr lang="zh-CN" sz="1200" dirty="0"><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_CS}"/></a:rPr><a:t>${escapeXml(line)}</a:t></a:r></a:p>`
          )
          .join('')
      : '<a:p><a:endParaRPr lang="zh-CN" sz="1200"/></a:p>';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm>
      </p:grpSpPr>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Slide Image Placeholder 1"/>
          <p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="sldImg"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="685800" y="457200"/><a:ext cx="5486400" cy="3086100"/></a:xfrm>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="3" name="Notes Placeholder 2"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="body" idx="1"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="685800" y="3886200"/><a:ext cx="5486400" cy="4572000"/></a:xfrm>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          ${paras}
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="4" name="Slide Number Placeholder 3"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="sldNum" idx="10"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="4572000" y="8686800"/><a:ext cx="1828800" cy="342900"/></a:xfrm>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:fld id="{8D12E3B7-1A41-4A10-B36B-36C6E443B001}" type="slidenum"><a:rPr lang="zh-CN" sz="1000"/><a:t>${slideNumber}</a:t></a:fld><a:endParaRPr lang="zh-CN"/></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>`;
}

function buildThemeXml(palette: PptxThemePaletteDTO): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Telo ${escapeXml(palette.label)}">
  <a:themeElements>
    <a:clrScheme name="${escapeXml(palette.key)}">
      <a:dk1><a:srgbClr val="${palette.textHex}"/></a:dk1>
      <a:lt1><a:srgbClr val="${palette.bgHex}"/></a:lt1>
      <a:dk2><a:srgbClr val="${palette.primaryHex}"/></a:dk2>
      <a:lt2><a:srgbClr val="${palette.surfaceHex}"/></a:lt2>
      <a:accent1><a:srgbClr val="${palette.accentHex}"/></a:accent1>
      <a:accent2><a:srgbClr val="${palette.primaryHex}"/></a:accent2>
      <a:accent3><a:srgbClr val="${palette.mutedHex}"/></a:accent3>
      <a:accent4><a:srgbClr val="136B5E"/></a:accent4>
      <a:accent5><a:srgbClr val="B45309"/></a:accent5>
      <a:accent6><a:srgbClr val="334155"/></a:accent6>
      <a:hlink><a:srgbClr val="2B6CB0"/></a:hlink>
      <a:folHlink><a:srgbClr val="5A6573"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Telo Academic">
      <a:majorFont>
        <a:latin typeface="${FONT_LATIN}"/>
        <a:ea typeface="${FONT_EA}"/>
        <a:cs typeface="${FONT_CS}"/>
        <a:font script="Hans" typeface="${FONT_EA}"/>
        <a:font script="Hant" typeface="${FONT_EA}"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="${FONT_LATIN}"/>
        <a:ea typeface="${FONT_EA}"/>
        <a:cs typeface="${FONT_CS}"/>
        <a:font script="Hans" typeface="${FONT_EA}"/>
        <a:font script="Hant" typeface="${FONT_EA}"/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Telo Clean">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>`;
}

function buildSlideMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg>
      <p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm>
      </p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>
      <a:lvl1pPr algn="l"><a:defRPr sz="2800" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/></a:defRPr></a:lvl1pPr>
    </p:titleStyle>
    <p:bodyStyle>
      <a:lvl1pPr algn="l"><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/></a:defRPr></a:lvl1pPr>
    </p:bodyStyle>
    <p:otherStyle>
      <a:defPPr><a:defRPr lang="zh-CN"><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/></a:defRPr></a:defPPr>
    </p:otherStyle>
  </p:txStyles>
</p:sldMaster>`;
}

function buildSlideLayoutXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm>
      </p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;
}

function buildNotesMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm>
      </p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:notesStyle>
    <a:lvl1pPr algn="l"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/></a:defRPr></a:lvl1pPr>
  </p:notesStyle>
</p:notesMaster>`;
}

function buildCustomPropsXml(meta: TeloDeckMeta): string {
  const json = JSON.stringify(meta);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="teloDeckMeta">
    <vt:lpwstr>${escapeXml(json)}</vt:lpwstr>
  </property>
</Properties>`;
}

function buildCorePropsXml(title: string): string {
  const iso = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title)}</dc:title>
  <dc:creator>Telo</dc:creator>
  <cp:lastModifiedBy>Telo</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>
</cp:coreProperties>`;
}

function buildAppPropsXml(slideCount: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Telo PPTX Studio</Application>
  <PresentationFormat>On-screen Show (16:9)</PresentationFormat>
  <Slides>${slideCount}</Slides>
  <Notes>${slideCount}</Notes>
  <HiddenSlides>0</HiddenSlides>
</Properties>`;
}

// ============================================================================
// Public Builder: buildPptxBuffer(deck)
// ============================================================================

export function buildPptxBuffer(deck: PptxDeckInput): Buffer {
  const theme = normalizePptxTheme(deck.theme);
  const palette = getPptxPalette(theme);
  const deckTitle = (deck.title || '演示文稿').trim();
  const slidesInput =
    Array.isArray(deck.slides) && deck.slides.length > 0
      ? deck.slides
      : [{ layout: 'title' as PptxSlideLayout, title: deckTitle, subtitle: '由 Telo 生成的可编辑演示文稿' }];

  const totalSlides = slidesInput.length;
  const resolvedLayouts: PptxSlideLayout[] = slidesInput.map((s, idx) =>
    inferSlideLayout(s, idx, totalSlides)
  );

  const entries: Array<{ name: string; content: string | Buffer }> = [];

  // Content Types
  const contentTypeOverrides: string[] = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>',
    '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>',
    '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
  ];

  const presRels: string[] = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>',
    '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>',
    '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>'
  ];

  const slideIdNodes: string[] = [];

  for (let i = 0; i < totalSlides; i++) {
    const num = i + 1;
    const slide = slidesInput[i]!;
    const layout = resolvedLayouts[i]!;
    const rId = `rId${6 + num}`;
    const sldId = 255 + num;

    slideIdNodes.push(`<p:sldId id="${sldId}" r:id="${rId}"/>`);
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/>`
    );
    contentTypeOverrides.push(
      `<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      `<Override PartName="/ppt/notesSlides/notesSlide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
    );

    entries.push({
      name: `ppt/slides/slide${num}.xml`,
      content: buildSlideXml({
        slide,
        layout,
        slideIndex: num,
        totalSlides,
        deckTitle,
        palette
      })
    });
    entries.push({
      name: `ppt/slides/_rels/slide${num}.xml.rels`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>
</Relationships>`
    });
    entries.push({
      name: `ppt/notesSlides/notesSlide${num}.xml`,
      content: buildNotesSlideXml(slide.notes || '', num)
    });
    entries.push({
      name: `ppt/notesSlides/_rels/notesSlide${num}.xml.rels`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${num}.xml"/>
</Relationships>`
    });
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${contentTypeOverrides.join('\n  ')}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>
</Relationships>`;

  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:notesMasterIdLst>
    <p:notesMasterId r:id="rId2"/>
  </p:notesMasterIdLst>
  <p:sldIdLst>
    ${slideIdNodes.join('\n    ')}
  </p:sldIdLst>
  <p:sldSz cx="${SLIDE_WIDTH_EMU}" cy="${SLIDE_HEIGHT_EMU}" type="screen16x9"/>
  <p:notesSz cx="${NOTES_WIDTH_EMU}" cy="${NOTES_HEIGHT_EMU}"/>
</p:presentation>`;

  const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join('\n  ')}
</Relationships>`;

  const meta: TeloDeckMeta = {
    v: 2,
    title: deckTitle,
    theme,
    slides: slidesInput.map((s, idx) => ({
      layout: resolvedLayouts[idx]!,
      sectionTag: s.sectionTag?.trim() || undefined,
      kpis: s.kpis && s.kpis.length > 0 ? s.kpis : undefined,
      chart: s.chart && s.chart.items && s.chart.items.length > 0 ? s.chart : undefined,
      timeline: s.timeline && s.timeline.length > 0 ? s.timeline : undefined,
      matrix: s.matrix && s.matrix.length > 0 ? s.matrix : undefined
    }))
  };

  entries.unshift(
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'docProps/core.xml', content: buildCorePropsXml(deckTitle) },
    { name: 'docProps/app.xml', content: buildAppPropsXml(totalSlides) },
    { name: 'docProps/custom.xml', content: buildCustomPropsXml(meta) },
    { name: 'ppt/presentation.xml', content: presentationXml },
    { name: 'ppt/_rels/presentation.xml.rels', content: presRelsXml },
    { name: 'ppt/theme/theme1.xml', content: buildThemeXml(palette) },
    { name: 'ppt/slideMasters/slideMaster1.xml', content: buildSlideMasterXml() },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: buildSlideLayoutXml() },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
    },
    { name: 'ppt/notesMasters/notesMaster1.xml', content: buildNotesMasterXml() },
    {
      name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    },
    {
      name: 'ppt/presProps.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`
    },
    {
      name: 'ppt/viewProps.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" lastView="sldView">
  <p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>
</p:viewPr>`
    },
    {
      name: 'ppt/tableStyles.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`
    }
  );

  return buildZipArchive(entries);
}

// ============================================================================
// OOXML Parser: parsePptxBuffer(buffer) — Compatible with Telo & External .pptx
// ============================================================================

interface ParsedRel {
  id: string;
  type: string;
  target: string;
}

function parseRelationshipsXml(xml: string): ParsedRel[] {
  const rels: ParsedRel[] = [];
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = m[1] || '';
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1] || '';
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] || '';
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1] || '';
    if (id && target) {
      rels.push({ id, type, target });
    }
  }
  return rels;
}

function extractParagraphsFromXml(xmlFragment: string): string[] {
  const paras: string[] = [];
  for (const pMatch of xmlFragment.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const inner = pMatch[1] || '';
    let text = '';
    for (const token of inner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>|<a:tab\b[^>]*\/?>/g)) {
      const full = token[0];
      if (full.startsWith('<a:br')) {
        text += '\n';
      } else if (full.startsWith('<a:tab')) {
        text += '\t';
      } else {
        text += decodeXmlEntities(token[1] || '');
      }
    }
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (cleaned) paras.push(cleaned);
  }
  return paras;
}

interface ParsedShape {
  name: string;
  phType: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  maxSz: number;
  paragraphs: string[];
}

function parseSlideShapes(slideXml: string): ParsedShape[] {
  const shapes: ParsedShape[] = [];
  for (const m of slideXml.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)) {
    const inner = m[1] || '';
    const cNvPrAttrs = /<p:cNvPr\b([^>]*)\/?>/.exec(inner)?.[1] || '';
    const name = decodeXmlEntities(/\bname="([^"]*)"/.exec(cNvPrAttrs)?.[1] || '');
    const phMatch = /<p:ph\b([^>]*)\/?>/.exec(inner);
    const phType = phMatch ? /\btype="([^"]*)"/.exec(phMatch[1] || '')?.[1] || 'body' : '';

    const offMatch = /<a:off\b([^>]*)\/?>/.exec(inner);
    const extMatch = /<a:ext\b([^>]*)\/?>/.exec(inner);
    const x = Number(/\bx="(-?\d+)"/.exec(offMatch?.[1] || '')?.[1] || 0);
    const y = Number(/\by="(-?\d+)"/.exec(offMatch?.[1] || '')?.[1] || 0);
    const cx = Number(/\bcx="(\d+)"/.exec(extMatch?.[1] || '')?.[1] || 0);
    const cy = Number(/\bcy="(\d+)"/.exec(extMatch?.[1] || '')?.[1] || 0);

    let maxSz = 0;
    for (const szM of inner.matchAll(/\bsz="(\d+)"/g)) {
      const v = Number(szM[1] || 0);
      if (v > maxSz) maxSz = v;
    }

    const txBody = /<p:txBody\b[^>]*>([\s\S]*?)<\/p:txBody>/.exec(inner)?.[1] || '';
    const paragraphs = txBody ? extractParagraphsFromXml(txBody) : [];
    shapes.push({ name, phType, x, y, cx, cy, maxSz, paragraphs });
  }
  return shapes;
}

function parseSlideTable(slideXml: string): { headers: string[]; rows: string[][] } | undefined {
  const tblMatch = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/.exec(slideXml);
  if (!tblMatch) return undefined;
  const matrix: string[][] = [];
  for (const trM of tblMatch[1]!.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
    const cells: string[] = [];
    for (const tcM of trM[1]!.matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
      const paras = extractParagraphsFromXml(tcM[1] || '');
      cells.push(paras.join(' / ').trim());
    }
    if (cells.length > 0) matrix.push(cells);
  }
  if (matrix.length === 0) return undefined;
  return {
    headers: matrix[0]!,
    rows: matrix.slice(1)
  };
}

function parseNotesSlideXml(notesXml: string): string {
  const shapes = parseSlideShapes(notesXml);
  const bodyShapes = shapes.filter(
    (s) =>
      s.phType !== 'sldNum' &&
      s.phType !== 'ftr' &&
      s.phType !== 'hdr' &&
      s.phType !== 'dt' &&
      s.phType !== 'sldImg' &&
      s.paragraphs.length > 0
  );
  if (bodyShapes.length > 0) {
    return bodyShapes
      .flatMap((s) => s.paragraphs)
      .join('\n')
      .trim();
  }
  return '';
}

function parseTeloMeta(entries: Map<string, Buffer>): TeloDeckMeta | null {
  const customBuf = entries.get('docProps/custom.xml');
  if (!customBuf) return null;
  const xml = customBuf.toString('utf8');
  const propMatch = /name="teloDeckMeta"[\s\S]*?<vt:lpwstr>([\s\S]*?)<\/vt:lpwstr>/.exec(xml);
  if (!propMatch) return null;
  try {
    const decoded = decodeXmlEntities(propMatch[1] || '');
    const parsed = JSON.parse(decoded) as TeloDeckMeta;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.slides)) {
      return parsed;
    }
  } catch {
    // ignore malformed custom metadata
  }
  return null;
}

function detectThemeFromXml(entries: Map<string, Buffer>): PptxThemeKey {
  const themeBuf = entries.get('ppt/theme/theme1.xml');
  if (!themeBuf) return 'banana-paper';
  const xml = themeBuf.toString('utf8');
  const schemeName = /<a:clrScheme\b[^>]*name="([^"]+)"/.exec(xml)?.[1];
  if (schemeName && (VALID_PPTX_THEMES as string[]).includes(schemeName)) {
    return schemeName as PptxThemeKey;
  }
  if (/1B365D|2B6CB0/i.test(xml)) return 'academic-navy';
  if (/145348|1E7A68/i.test(xml)) return 'pine-green';
  if (/27303F|4F6272/i.test(xml)) return 'slate-modern';
  return 'banana-paper';
}

interface OrderedSlideEntry {
  slideId: string;
  relId: string;
  slidePath: string;
  relsPath: string;
  notesPath?: string;
  notesRelsPath?: string;
}

function getOrderedSlideEntries(entries: Map<string, Buffer>): {
  ordered: OrderedSlideEntry[];
  widthEmu: number;
  heightEmu: number;
} {
  const presBuf = entries.get('ppt/presentation.xml');
  if (!presBuf) {
    throw new Error('无效的 .pptx 文件：缺少 ppt/presentation.xml');
  }
  const presXml = presBuf.toString('utf8');
  const sldSzMatch = /<p:sldSz\b([^>]*)\/?>/.exec(presXml);
  const widthEmu = Number(/\bcx="(\d+)"/.exec(sldSzMatch?.[1] || '')?.[1] || SLIDE_WIDTH_EMU);
  const heightEmu = Number(/\bcy="(\d+)"/.exec(sldSzMatch?.[1] || '')?.[1] || SLIDE_HEIGHT_EMU);

  const presRelsBuf = entries.get('ppt/_rels/presentation.xml.rels');
  const presRels = presRelsBuf ? parseRelationshipsXml(presRelsBuf.toString('utf8')) : [];
  const relById = new Map(presRels.map((r) => [r.id, r]));

  const ordered: OrderedSlideEntry[] = [];
  const sldIdLst = /<p:sldIdLst\b[^>]*>([\s\S]*?)<\/p:sldIdLst>/.exec(presXml)?.[1] || '';
  for (const m of sldIdLst.matchAll(/<p:sldId\b([^>]*)\/?>/g)) {
    const attrs = m[1] || '';
    const slideId = /\bid="(\d+)"/.exec(attrs)?.[1] || '';
    const relId = /\br:id="([^"]+)"/.exec(attrs)?.[1] || '';
    const rel = relById.get(relId);
    if (!rel) continue;
    const slidePath = resolveZipRelPath('ppt/presentation.xml', rel.target);
    const relsPath = getRelsPathForPart(slidePath);
    let notesPath: string | undefined;
    let notesRelsPath: string | undefined;
    const slideRelsBuf = entries.get(relsPath);
    if (slideRelsBuf) {
      const sRels = parseRelationshipsXml(slideRelsBuf.toString('utf8'));
      const notesRel = sRels.find((r) => /\/notesSlide$/i.test(r.type));
      if (notesRel) {
        notesPath = resolveZipRelPath(slidePath, notesRel.target);
        notesRelsPath = getRelsPathForPart(notesPath);
      }
    }
    ordered.push({ slideId, relId, slidePath, relsPath, notesPath, notesRelsPath });
  }

  return { ordered, widthEmu, heightEmu };
}

function parseSingleSlide(
  slideXml: string,
  notesXml: string | undefined,
  slideIndex: number,
  totalSlides: number,
  widthEmu: number,
  metaHint?: TeloDeckMeta['slides'][number]
): PptxSlidePreviewDTO {
  const shapes = parseSlideShapes(slideXml);
  const table = parseSlideTable(slideXml);
  const notes = notesXml ? parseNotesSlideXml(notesXml) : '';

  const byName = new Map(shapes.map((s) => [s.name, s]));
  const isTeloSlide =
    byName.has('TeloTitle') ||
    byName.has('TeloBody') ||
    byName.has('TeloLeftBody') ||
    byName.has('TeloTable') ||
    byName.has('TeloKpiCard_0') ||
    byName.has('TeloChartBg') ||
    byName.has('TeloTimelineCard_0') ||
    byName.has('TeloMatrixCard_0');

  if (isTeloSlide) {
    const title = byName.get('TeloTitle')?.paragraphs.join(' ') || `第 ${slideIndex} 页`;
    const subtitle = byName.get('TeloSubtitle')?.paragraphs.join('\n') || undefined;
    const sectionTag =
      byName.get('TeloSectionTag')?.paragraphs.join(' ') || metaHint?.sectionTag || undefined;

    // Collect agenda items if present
    const agendaShapes = shapes
      .filter((s) => /^TeloAgendaItem_\d+$/.test(s.name))
      .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));

    // Collect summary cards if present
    const summaryCardShapes = shapes
      .filter((s) => /^TeloSummaryCard_\d+$/.test(s.name))
      .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));

    let leftColumn: PptxColumnContent | undefined;
    let rightColumn: PptxColumnContent | undefined;
    if (byName.has('TeloLeftBody') || byName.has('TeloRightBody')) {
      leftColumn = {
        heading: byName.get('TeloLeftHeading')?.paragraphs.join(' ') || '左侧要点',
        bullets: byName.get('TeloLeftBody')?.paragraphs || []
      };
      rightColumn = {
        heading: byName.get('TeloRightHeading')?.paragraphs.join(' ') || '右侧要点',
        bullets: byName.get('TeloRightBody')?.paragraphs || []
      };
    }

    let bullets: string[] = [];
    if (agendaShapes.length > 0) {
      bullets = agendaShapes.map((s) => s.paragraphs.join(' ')).filter(Boolean);
    } else if (summaryCardShapes.length > 0) {
      bullets = summaryCardShapes
        .map((s) => {
          // Skip the leading "01"/"02" index paragraph inside summary cards
          const ps = s.paragraphs.filter((p, idx) => !(idx === 0 && /^0\d$/.test(p)));
          return ps.join(' ');
        })
        .filter(Boolean);
    } else if (byName.has('TeloBody')) {
      bullets = byName.get('TeloBody')!.paragraphs;
    }

    // Parse v0.15 visual layouts (prefer lossless metaHint, fallback to named shapes)
    let kpis = metaHint?.kpis;
    if (!kpis) {
      const kpiShapes = shapes
        .filter((s) => /^TeloKpiCard_\d+$/.test(s.name))
        .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));
      if (kpiShapes.length > 0) {
        kpis = kpiShapes.map((s) => ({
          label: s.paragraphs[0] || '',
          value: s.paragraphs[1] || '',
          delta: s.paragraphs.length >= 4 ? s.paragraphs[2] : undefined,
          note: s.paragraphs.length >= 4 ? s.paragraphs.slice(3).join(' ') : s.paragraphs[2]
        }));
      }
    }

    const chart = metaHint?.chart;

    let timeline = metaHint?.timeline;
    if (!timeline) {
      const tlCards = shapes
        .filter((s) => /^TeloTimelineCard_\d+$/.test(s.name))
        .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));
      if (tlCards.length > 0) {
        timeline = tlCards.map((s, idx) => ({
          step: byName.get(`TeloTimelineBadge_${idx}`)?.paragraphs.join(' ') || `0${idx + 1}`,
          title: s.paragraphs[0] || '',
          detail: s.paragraphs.slice(1).join(' ') || undefined
        }));
      }
    }

    let matrix = metaHint?.matrix;
    if (!matrix) {
      const mxCards = shapes
        .filter((s) => /^TeloMatrixCard_\d+$/.test(s.name))
        .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));
      if (mxCards.length > 0) {
        matrix = mxCards.map((s, idx) => ({
          heading: byName.get(`TeloMatrixHead_${idx}`)?.paragraphs.join(' ') || `板块 ${idx + 1}`,
          bullets: s.paragraphs
        }));
      }
    }

    let layout: PptxSlideLayout = metaHint?.layout || 'bullets';
    if (!metaHint) {
      if (kpis && kpis.length > 0) layout = 'kpi';
      else if (chart || byName.has('TeloChartBg')) layout = 'chart';
      else if (timeline && timeline.length > 0) layout = 'timeline';
      else if (matrix && matrix.length > 0) layout = 'matrix';
      else if (table) layout = 'table';
      else if (leftColumn || rightColumn) layout = 'two_column';
      else if (agendaShapes.length > 0) layout = 'agenda';
      else if (summaryCardShapes.length > 0) layout = 'summary';
      else if (byName.has('TeloDecorLeftBar') && slideIndex === 1) layout = 'title';
      else if (byName.has('TeloDecorLeftBar')) layout = 'summary';
      else layout = 'bullets';
    }

    return {
      index: slideIndex,
      layout,
      title,
      subtitle,
      sectionTag,
      bullets,
      leftColumn,
      rightColumn,
      table,
      kpis,
      chart,
      timeline,
      matrix,
      notes
    };
  }

  // External .pptx heuristic parser (PowerPoint / WPS / Keynote / python-pptx)
  const contentShapes = shapes.filter(
    (s) =>
      s.paragraphs.length > 0 &&
      s.phType !== 'sldNum' &&
      s.phType !== 'ftr' &&
      s.phType !== 'dt' &&
      s.phType !== 'hdr'
  );

  // Pick title shape: explicit title/ctrTitle placeholder first, otherwise topmost largest-font shape
  let titleShape = contentShapes.find((s) => s.phType === 'ctrTitle' || s.phType === 'title');
  if (!titleShape && contentShapes.length > 0) {
    titleShape = [...contentShapes].sort((a, b) => {
      if (a.y < SLIDE_HEIGHT_EMU * 0.35 && b.y >= SLIDE_HEIGHT_EMU * 0.35) return -1;
      if (b.y < SLIDE_HEIGHT_EMU * 0.35 && a.y >= SLIDE_HEIGHT_EMU * 0.35) return 1;
      if (b.maxSz !== a.maxSz) return b.maxSz - a.maxSz;
      return a.y - b.y;
    })[0];
  }

  const remaining = contentShapes.filter((s) => s !== titleShape);
  const subShape =
    remaining.find((s) => s.phType === 'subTitle') ||
    (slideIndex === 1 && remaining.length === 1 && !table ? remaining[0] : undefined);
  const bodyShapes = remaining.filter((s) => s !== subShape);

  const title = titleShape ? titleShape.paragraphs.join(' ') : `第 ${slideIndex} 页`;
  const subtitle = subShape ? subShape.paragraphs.join('\n') : undefined;

  let leftColumn: PptxColumnContent | undefined;
  let rightColumn: PptxColumnContent | undefined;
  let bullets: string[] = [];

  // Detect two-column layout in external slide
  if (!table && bodyShapes.length >= 2) {
    const midX = widthEmu * 0.48;
    const leftGroup = bodyShapes.filter((s) => s.cx > 0 && s.x + s.cx * 0.5 < midX);
    const rightGroup = bodyShapes.filter((s) => s.x >= widthEmu * 0.42);
    if (leftGroup.length > 0 && rightGroup.length > 0 && leftGroup.length + rightGroup.length === bodyShapes.length) {
      const leftParas = leftGroup.sort((a, b) => a.y - b.y).flatMap((s) => s.paragraphs);
      const rightParas = rightGroup.sort((a, b) => a.y - b.y).flatMap((s) => s.paragraphs);
      leftColumn = {
        heading: leftParas.length > 1 ? leftParas[0] : '左侧内容',
        bullets: leftParas.length > 1 ? leftParas.slice(1) : leftParas
      };
      rightColumn = {
        heading: rightParas.length > 1 ? rightParas[0] : '右侧内容',
        bullets: rightParas.length > 1 ? rightParas.slice(1) : rightParas
      };
    }
  }

  if (!leftColumn && !rightColumn) {
    bullets = bodyShapes
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .flatMap((s) => s.paragraphs);
  }

  let layout: PptxSlideLayout = 'bullets';
  if (table) layout = 'table';
  else if (leftColumn && rightColumn) layout = 'two_column';
  else if (slideIndex === 1 && bullets.length === 0) layout = 'title';
  else if (/目录|议程|提纲|大纲|agenda|contents/i.test(title)) layout = 'agenda';
  else if (slideIndex === totalSlides && totalSlides > 1 && /总结|结语|致谢|结论|summary|thank/i.test(title)) {
    layout = 'summary';
  }

  return {
    index: slideIndex,
    layout,
    title,
    subtitle,
    bullets,
    leftColumn,
    rightColumn,
    table,
    notes
  };
}

export function parsePptxBuffer(buffer: Buffer): ParsedPptxDeck {
  const entries = readZipArchive(buffer);
  const { ordered, widthEmu, heightEmu } = getOrderedSlideEntries(entries);
  const meta = parseTeloMeta(entries);
  const isTeloNative = Boolean(meta);
  const theme = meta ? normalizePptxTheme(meta.theme) : detectThemeFromXml(entries);
  const palette = getPptxPalette(theme);

  const coreXml = entries.get('docProps/core.xml')?.toString('utf8') || '';
  const coreTitle = decodeXmlEntities(/<dc:title>([\s\S]*?)<\/dc:title>/.exec(coreXml)?.[1] || '').trim();

  const slides: PptxSlidePreviewDTO[] = [];
  const totalSlides = ordered.length;
  for (let i = 0; i < totalSlides; i++) {
    const item = ordered[i]!;
    const slideBuf = entries.get(item.slidePath);
    if (!slideBuf) continue;
    const notesBuf = item.notesPath ? entries.get(item.notesPath) : undefined;
    const hint = meta && meta.slides.length === totalSlides ? meta.slides[i] : undefined;
    slides.push(
      parseSingleSlide(
        slideBuf.toString('utf8'),
        notesBuf?.toString('utf8'),
        i + 1,
        totalSlides,
        widthEmu,
        hint
      )
    );
  }

  const deckTitle = meta?.title || coreTitle || slides[0]?.title || '演示文稿';
  return {
    title: deckTitle,
    theme,
    palette,
    slideCount: slides.length,
    widthEmu,
    heightEmu,
    isTeloNative,
    slides
  };
}

// ============================================================================
// Partial Surgical Editor: editPptxBuffer(buffer, operations)
// Preserves Untouched Slides & External Assets Byte-for-Byte
// ============================================================================

function patchPageNumberInTeloSlideXml(slideXml: string, newIndex: number, newTotal: number): string {
  // Only updates text inside the TeloPageNum shape while leaving all other XML untouched
  return slideXml.replace(
    /(<p:cNvPr\b[^>]*name="TeloPageNum"[^>]*\/?>[\s\S]*?<a:t>)([\s\S]*?)(<\/a:t>)/,
    `$1${newIndex} / ${newTotal}$3`
  );
}

function patchExternalSlideXmlInPlace(
  slideXml: string,
  patch: {
    title?: string;
    subtitle?: string;
    bullets?: string[];
    textReplacements?: Array<{ find: string; replace: string }>;
  }
): string {
  let xml = slideXml;

  // 1. Direct text replacements across <a:t> nodes (XML-safe)
  if (patch.textReplacements && patch.textReplacements.length > 0) {
    xml = xml.replace(/<a:t(\b[^>]*)>([\s\S]*?)<\/a:t>/g, (_m, attrs: string, rawText: string) => {
      let decoded = decodeXmlEntities(rawText);
      for (const rep of patch.textReplacements!) {
        if (rep.find) {
          decoded = decoded.split(rep.find).join(rep.replace);
        }
      }
      return `<a:t${attrs}>${escapeXml(decoded)}</a:t>`;
    });
  }

  const replaceFirstParagraphTextInShape = (shapeXml: string, newText: string): string => {
    let replaced = false;
    return shapeXml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (pBlock) => {
      if (!replaced) {
        replaced = true;
        // Preserve existing <a:pPr> and first <a:rPr> style from the original external deck!
        const pPr = /<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/.exec(pBlock)?.[0] || '';
        const rPr = /<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/.exec(pBlock)?.[0] || '<a:rPr lang="zh-CN"/>';
        return `<a:p>${pPr}<a:r>${rPr}<a:t>${escapeXml(newText)}</a:t></a:r></a:p>`;
      }
      return '';
    });
  };

  const replaceBulletsInShape = (shapeXml: string, newBullets: string[]): string => {
    const firstP = /<a:p\b[^>]*>[\s\S]*?<\/a:p>/.exec(shapeXml)?.[0] || '';
    const pPr = /<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/.exec(firstP)?.[0] || '';
    const rPr = /<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/.exec(firstP)?.[0] || '<a:rPr lang="zh-CN"/>';
    const newParas = (newBullets.length > 0 ? newBullets : [''])
      .map((line) => `<a:p>${pPr}<a:r>${rPr}<a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join('');
    return shapeXml.replace(
      /(<p:txBody\b[^>]*>[\s\S]*?<a:lstStyle\b[^>]*\/?>(?:<\/a:lstStyle>)?)([\s\S]*?)(<\/p:txBody>)/,
      `$1${newParas}$3`
    );
  };

  if (patch.title !== undefined || patch.subtitle !== undefined || patch.bullets !== undefined) {
    let titleDone = false;
    let subDone = false;
    let bodyDone = false;
    xml = xml.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (spBlock) => {
      const phType = /<p:ph\b[^>]*type="([^"]*)"/.exec(spBlock)?.[1] || '';
      const hasPh = /<p:ph\b/.test(spBlock);
      const hasText = /<a:t\b/.test(spBlock);
      if (patch.title !== undefined && !titleDone && (phType === 'title' || phType === 'ctrTitle')) {
        titleDone = true;
        return replaceFirstParagraphTextInShape(spBlock, patch.title);
      }
      if (patch.subtitle !== undefined && !subDone && phType === 'subTitle') {
        subDone = true;
        return replaceFirstParagraphTextInShape(spBlock, patch.subtitle);
      }
      if (
        patch.bullets !== undefined &&
        !bodyDone &&
        (phType === 'body' || (hasPh && phType === '') || (!hasPh && hasText && titleDone))
      ) {
        bodyDone = true;
        return replaceBulletsInShape(spBlock, patch.bullets);
      }
      return spBlock;
    });
    // Fallback if external slide had no explicit title placeholder
    if (patch.title !== undefined && !titleDone) {
      xml = xml.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/, (spBlock) =>
        /<a:t\b/.test(spBlock) ? replaceFirstParagraphTextInShape(spBlock, patch.title!) : spBlock
      );
    }
  }

  return xml;
}

function rewriteRelTargetByType(relsXml: string, typeSuffix: string, newTarget: string): string {
  return relsXml.replace(/<Relationship\b([^>]*)\/?>/g, (tag, attrs: string) => {
    const typeVal = /\bType="([^"]+)"/.exec(attrs)?.[1] || '';
    if (!typeVal.endsWith(typeSuffix)) return tag;
    return tag.replace(/\bTarget="[^"]*"/, `Target="${escapeXml(newTarget)}"`);
  });
}

function patchThemeClrScheme(themeXml: string, palette: PptxThemePaletteDTO): string {
  const newScheme = `<a:clrScheme name="${escapeXml(palette.key)}">
      <a:dk1><a:srgbClr val="${palette.textHex}"/></a:dk1>
      <a:lt1><a:srgbClr val="${palette.bgHex}"/></a:lt1>
      <a:dk2><a:srgbClr val="${palette.primaryHex}"/></a:dk2>
      <a:lt2><a:srgbClr val="${palette.surfaceHex}"/></a:lt2>
      <a:accent1><a:srgbClr val="${palette.accentHex}"/></a:accent1>
      <a:accent2><a:srgbClr val="${palette.primaryHex}"/></a:accent2>
      <a:accent3><a:srgbClr val="${palette.mutedHex}"/></a:accent3>
      <a:accent4><a:srgbClr val="136B5E"/></a:accent4>
      <a:accent5><a:srgbClr val="B45309"/></a:accent5>
      <a:accent6><a:srgbClr val="334155"/></a:accent6>
      <a:hlink><a:srgbClr val="2B6CB0"/></a:hlink>
      <a:folHlink><a:srgbClr val="5A6573"/></a:folHlink>
    </a:clrScheme>`;
  if (/<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/.test(themeXml)) {
    return themeXml.replace(/<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/, newScheme);
  }
  return buildThemeXml(palette);
}

interface EditableSlideSlot {
  kind: 'preserved' | 'regenerated';
  origIndex: number; // original 1-based index (0 for newly inserted)
  origSlideXml?: Buffer;
  origSlideRelsXml?: Buffer;
  origNotesXml?: Buffer;
  origNotesRelsXml?: Buffer;
  notesModified?: boolean;
  data: PptxSlideInput;
  layout: PptxSlideLayout;
}

export function editPptxBuffer(buffer: Buffer, operations: PptxEditOperation[]): Buffer {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('请至少提供一项 PPT 修改操作');
  }

  const entries = readZipArchive(buffer);
  const { ordered } = getOrderedSlideEntries(entries);
  const parsed = parsePptxBuffer(buffer);
  const isTeloNative = parsed.isTeloNative;
  let activeTheme: PptxThemeKey = parsed.theme;
  let themeChanged = false;
  const origTotal = ordered.length;

  const slots: EditableSlideSlot[] = ordered.map((entry, idx) => {
    const pSlide = parsed.slides[idx] || {
      index: idx + 1,
      layout: 'bullets' as PptxSlideLayout,
      title: `第 ${idx + 1} 页`,
      bullets: [],
      notes: ''
    };
    return {
      kind: 'preserved',
      origIndex: idx + 1,
      origSlideXml: entries.get(entry.slidePath),
      origSlideRelsXml: entries.get(entry.relsPath),
      origNotesXml: entry.notesPath ? entries.get(entry.notesPath) : undefined,
      origNotesRelsXml: entry.notesRelsPath ? entries.get(entry.notesRelsPath) : undefined,
      layout: pSlide.layout,
      data: {
        layout: pSlide.layout,
        title: pSlide.title,
        subtitle: pSlide.subtitle,
        sectionTag: pSlide.sectionTag,
        bullets: [...(pSlide.bullets || [])],
        leftColumn: pSlide.leftColumn
          ? { heading: pSlide.leftColumn.heading, bullets: [...pSlide.leftColumn.bullets] }
          : undefined,
        rightColumn: pSlide.rightColumn
          ? { heading: pSlide.rightColumn.heading, bullets: [...pSlide.rightColumn.bullets] }
          : undefined,
        table: pSlide.table
          ? { headers: [...pSlide.table.headers], rows: pSlide.table.rows.map((r) => [...r]) }
          : undefined,
        kpis: pSlide.kpis ? pSlide.kpis.map((k) => ({ ...k })) : undefined,
        chart: pSlide.chart ? { ...pSlide.chart, items: pSlide.chart.items.map((it) => ({ ...it })) } : undefined,
        timeline: pSlide.timeline ? pSlide.timeline.map((t) => ({ ...t })) : undefined,
        matrix: pSlide.matrix ? pSlide.matrix.map((m) => ({ ...m, bullets: [...m.bullets] })) : undefined,
        notes: pSlide.notes || ''
      }
    };
  });

  if (slots.length === 0) {
    throw new Error('当前演示文稿没有任何幻灯片可编辑');
  }

  // Apply each operation in order
  for (const op of operations) {
    if (op.type === 'set_theme') {
      activeTheme = normalizePptxTheme(op.theme);
      themeChanged = true;
      if (isTeloNative) {
        for (const s of slots) {
          s.kind = 'regenerated';
        }
      }
      continue;
    }

    if (op.type === 'update_slide') {
      const idx = Math.trunc(op.slideIndex) - 1;
      if (idx < 0 || idx >= slots.length) {
        throw new Error(`页码越界：当前共 ${slots.length} 页，无法修改第 ${op.slideIndex} 页`);
      }
      const slot = slots[idx]!;
      const prevLayout = slot.layout;
      if (op.title !== undefined) slot.data.title = op.title;
      if (op.subtitle !== undefined) slot.data.subtitle = op.subtitle;
      if (op.sectionTag !== undefined) slot.data.sectionTag = op.sectionTag;
      if (op.bullets !== undefined) slot.data.bullets = op.bullets;
      if (op.leftColumn !== undefined) slot.data.leftColumn = op.leftColumn;
      if (op.rightColumn !== undefined) slot.data.rightColumn = op.rightColumn;
      if (op.table !== undefined) slot.data.table = op.table;
      if (op.kpis !== undefined) slot.data.kpis = op.kpis;
      if (op.chart !== undefined) slot.data.chart = op.chart;
      if (op.timeline !== undefined) slot.data.timeline = op.timeline;
      if (op.matrix !== undefined) slot.data.matrix = op.matrix;
      if (op.notes !== undefined) {
        slot.data.notes = op.notes;
        slot.notesModified = true;
      }
      if (op.layout !== undefined && (VALID_PPTX_LAYOUTS as string[]).includes(op.layout)) {
        slot.data.layout = op.layout;
        slot.layout = op.layout;
      }

      if (op.textReplacements && op.textReplacements.length > 0) {
        const applyRep = (s?: string) => {
          if (s === undefined) return undefined;
          let out = s;
          for (const r of op.textReplacements!) {
            if (r.find) out = out.split(r.find).join(r.replace);
          }
          return out;
        };
        slot.data.title = applyRep(slot.data.title) || slot.data.title;
        slot.data.subtitle = applyRep(slot.data.subtitle);
        slot.data.bullets = (slot.data.bullets || []).map((b) => applyRep(b) || b);
        if (slot.data.notes) slot.data.notes = applyRep(slot.data.notes);
      }

      const structuralChange =
        (op.layout !== undefined && op.layout !== prevLayout) ||
        op.table !== undefined ||
        op.leftColumn !== undefined ||
        op.rightColumn !== undefined ||
        op.kpis !== undefined ||
        op.chart !== undefined ||
        op.timeline !== undefined ||
        op.matrix !== undefined;

      if (!isTeloNative && slot.kind === 'preserved' && slot.origSlideXml && !structuralChange) {
        // Safe in-place XML patch for external .pptx slides — preserves images, fonts, animations & all other slides
        const patchedXml = patchExternalSlideXmlInPlace(slot.origSlideXml.toString('utf8'), {
          title: op.title,
          subtitle: op.subtitle,
          bullets: op.bullets,
          textReplacements: op.textReplacements
        });
        slot.origSlideXml = Buffer.from(patchedXml, 'utf8');
      } else {
        slot.kind = 'regenerated';
      }
      continue;
    }

    if (op.type === 'insert_slide') {
      const insertPos =
        op.position === undefined
          ? slots.length
          : Math.max(0, Math.min(slots.length, Math.trunc(op.position) - 1));
      const newSlide: PptxSlideInput = {
        ...op.slide,
        title: (op.slide?.title || '新增幻灯片').trim()
      };
      const newLayout = inferSlideLayout(newSlide, insertPos, slots.length + 1);
      slots.splice(insertPos, 0, {
        kind: 'regenerated',
        origIndex: 0,
        layout: newLayout,
        data: { ...newSlide, layout: newLayout }
      });
      continue;
    }

    if (op.type === 'delete_slide') {
      if (slots.length <= 1) {
        throw new Error('演示文稿至少需保留 1 页幻灯片，不能全部删除');
      }
      const idx = Math.trunc(op.slideIndex) - 1;
      if (idx < 0 || idx >= slots.length) {
        throw new Error(`页码越界：当前共 ${slots.length} 页，无法删除第 ${op.slideIndex} 页`);
      }
      slots.splice(idx, 1);
      continue;
    }

    if (op.type === 'reorder_slides') {
      const order = op.order;
      if (!Array.isArray(order) || order.length !== slots.length) {
        throw new Error(`重排顺序长度不匹配：当前共 ${slots.length} 页`);
      }
      const seen = new Set<number>();
      for (const n of order) {
        const v = Math.trunc(n);
        if (v < 1 || v > slots.length || seen.has(v)) {
          throw new Error(`无效的重排页码序列：必须是 1 到 ${slots.length} 的完整排列`);
        }
        seen.add(v);
      }
      const reordered = order.map((n) => slots[Math.trunc(n) - 1]!);
      slots.splice(0, slots.length, ...reordered);
      continue;
    }
  }

  // Repackage safely while keeping ALL untouched assets, masters, layouts, media, charts, and untouched slide XMLs intact!
  const palette = getPptxPalette(activeTheme);
  const deckTitle = slots[0]?.layout === 'title' ? slots[0].data.title || parsed.title : parsed.title;
  const newTotal = slots.length;

  const outEntries = new Map<string, Buffer>();
  // 1. Copy every non-slide & non-notesSlide part byte-for-byte
  for (const [partName, partBuf] of entries.entries()) {
    if (
      /^ppt\/slides\/slide\d+\.xml$/i.test(partName) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/i.test(partName) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(partName) ||
      /^ppt\/notesSlides\/_rels\/notesSlide\d+\.xml\.rels$/i.test(partName)
    ) {
      continue;
    }
    outEntries.set(partName, partBuf);
  }

  // 2. Discover an existing blank/default slideLayout path for any regenerated slides
  let defaultLayoutTarget = '../slideLayouts/slideLayout1.xml';
  const existingLayouts = Array.from(outEntries.keys())
    .filter((k) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/i.test(k))
    .sort();
  if (existingLayouts.length > 0) {
    // Prefer a blank layout if one exists
    const blankLayout = existingLayouts.find((p) => {
      const x = outEntries.get(p)?.toString('utf8') || '';
      return /type="blank"/i.test(x);
    });
    const chosen = blankLayout || existingLayouts[0]!;
    defaultLayoutTarget = `../slideLayouts/${chosen.split('/').pop()}`;
  } else {
    outEntries.set('ppt/slideLayouts/slideLayout1.xml', Buffer.from(buildSlideLayoutXml(), 'utf8'));
    outEntries.set(
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
        'utf8'
      )
    );
  }

  // Ensure notesMaster exists when notes are emitted
  const hasNotesMaster = Array.from(outEntries.keys()).some((k) =>
    /^ppt\/notesMasters\/notesMaster\d+\.xml$/i.test(k)
  );
  let addedNotesMaster = false;
  if (!hasNotesMaster) {
    outEntries.set('ppt/notesMasters/notesMaster1.xml', Buffer.from(buildNotesMasterXml(), 'utf8'));
    outEntries.set(
      'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
        'utf8'
      )
    );
    addedNotesMaster = true;
  }

  // Update theme XML if theme changed
  if (themeChanged) {
    const themeKey =
      Array.from(outEntries.keys()).find((k) => /^ppt\/theme\/theme1\.xml$/i.test(k)) ||
      Array.from(outEntries.keys()).find((k) => /^ppt\/theme\/theme\d+\.xml$/i.test(k)) ||
      'ppt/theme/theme1.xml';
    const existingThemeBuf = outEntries.get(themeKey);
    const updatedThemeXml = existingThemeBuf
      ? patchThemeClrScheme(existingThemeBuf.toString('utf8'), palette)
      : buildThemeXml(palette);
    outEntries.set(themeKey, Buffer.from(updatedThemeXml, 'utf8'));
  }

  // 3. Emit slides 1..newTotal and their notesSlides
  const newSlideOverrideLines: string[] = [];
  const emittedNotesNums = new Set<number>();

  for (let i = 0; i < newTotal; i++) {
    const num = i + 1;
    const slot = slots[i]!;
    const slidePart = `ppt/slides/slide${num}.xml`;
    const slideRelsPart = `ppt/slides/_rels/slide${num}.xml.rels`;
    const notesPart = `ppt/notesSlides/notesSlide${num}.xml`;
    const notesRelsPart = `ppt/notesSlides/_rels/notesSlide${num}.xml.rels`;

    newSlideOverrideLines.push(
      `<Override PartName="/${slidePart}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );

    if (slot.kind === 'preserved' && slot.origSlideXml) {
      let slideBuf = slot.origSlideXml;
      // For Telo-native untouched slides, only adjust the page badge if page index/total shifted
      if (isTeloNative && (slot.origIndex !== num || origTotal !== newTotal)) {
        slideBuf = Buffer.from(patchPageNumberInTeloSlideXml(slideBuf.toString('utf8'), num, newTotal), 'utf8');
      }
      outEntries.set(slidePart, slideBuf);

      const shouldHaveNotes = Boolean(slot.origNotesXml || slot.notesModified || (slot.data.notes && slot.data.notes.trim()));
      let relsXml = slot.origSlideRelsXml?.toString('utf8');
      if (relsXml) {
        if (shouldHaveNotes) {
          if (/\/notesSlide"/.test(relsXml)) {
            relsXml = rewriteRelTargetByType(relsXml, '/notesSlide', `../notesSlides/notesSlide${num}.xml`);
          } else {
            const existingIds = Array.from(relsXml.matchAll(/Id="rId(\d+)"/g)).map((m) => Number(m[1]));
            const nextRelNum = (existingIds.length ? Math.max(...existingIds) : 1) + 1;
            relsXml = relsXml.replace(
              /<\/Relationships>/,
              `  <Relationship Id="rId${nextRelNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>\n</Relationships>`
            );
          }
        }
        outEntries.set(slideRelsPart, Buffer.from(relsXml, 'utf8'));
      } else {
        outEntries.set(
          slideRelsPart,
          Buffer.from(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${defaultLayoutTarget}"/>
  ${shouldHaveNotes ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>` : ''}
</Relationships>`,
            'utf8'
          )
        );
      }

      if (shouldHaveNotes) {
        emittedNotesNums.add(num);
        newSlideOverrideLines.push(
          `<Override PartName="/${notesPart}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        );
        if (slot.origNotesXml && !slot.notesModified) {
          outEntries.set(notesPart, slot.origNotesXml);
        } else {
          outEntries.set(notesPart, Buffer.from(buildNotesSlideXml(slot.data.notes || '', num), 'utf8'));
        }
        const notesRelsXml = slot.origNotesRelsXml
          ? rewriteRelTargetByType(slot.origNotesRelsXml.toString('utf8'), '/slide', `../slides/slide${num}.xml`)
          : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${num}.xml"/>
</Relationships>`;
        outEntries.set(notesRelsPart, Buffer.from(notesRelsXml, 'utf8'));
      }
    } else {
      // Regenerated or newly inserted slide
      const xml = buildSlideXml({
        slide: slot.data,
        layout: slot.layout,
        slideIndex: num,
        totalSlides: newTotal,
        deckTitle,
        palette
      });
      outEntries.set(slidePart, Buffer.from(xml, 'utf8'));
      outEntries.set(
        slideRelsPart,
        Buffer.from(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${defaultLayoutTarget}"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>
</Relationships>`,
          'utf8'
        )
      );
      emittedNotesNums.add(num);
      newSlideOverrideLines.push(
        `<Override PartName="/${notesPart}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
      );
      outEntries.set(notesPart, Buffer.from(buildNotesSlideXml(slot.data.notes || '', num), 'utf8'));
      outEntries.set(
        notesRelsPart,
        Buffer.from(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${num}.xml"/>
</Relationships>`,
          'utf8'
        )
      );
    }
  }

  // 4. Rebuild ppt/_rels/presentation.xml.rels (preserve non-slide rels, replace slide rels cleanly)
  const origPresRelsXml = outEntries.get('ppt/_rels/presentation.xml.rels')?.toString('utf8') || '';
  const nonSlidePresRels = parseRelationshipsXml(origPresRelsXml).filter(
    (r) => !/\/slide$/i.test(r.type)
  );
  const usedRelNums = new Set<number>();
  for (const r of nonSlidePresRels) {
    const m = /^rId(\d+)$/.exec(r.id);
    if (m) usedRelNums.add(Number(m[1]));
  }
  const allocRelId = () => {
    let n = 1;
    while (usedRelNums.has(n)) n++;
    usedRelNums.add(n);
    return `rId${n}`;
  };

  let notesMasterRelId = nonSlidePresRels.find((r) => /\/notesMaster$/i.test(r.type))?.id;
  if (addedNotesMaster && !notesMasterRelId) {
    notesMasterRelId = allocRelId();
    nonSlidePresRels.push({
      id: notesMasterRelId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster',
      target: 'notesMasters/notesMaster1.xml'
    });
  }

  const newPresRelXmlLines: string[] = nonSlidePresRels.map(
    (r) => `<Relationship Id="${escapeXml(r.id)}" Type="${escapeXml(r.type)}" Target="${escapeXml(r.target)}"/>`
  );
  const newSlideIdNodes: string[] = [];
  for (let i = 0; i < newTotal; i++) {
    const num = i + 1;
    const rid = allocRelId();
    newPresRelXmlLines.push(
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/>`
    );
    newSlideIdNodes.push(`<p:sldId id="${255 + num}" r:id="${rid}"/>`);
  }

  outEntries.set(
    'ppt/_rels/presentation.xml.rels',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${newPresRelXmlLines.join('\n  ')}
</Relationships>`,
      'utf8'
    )
  );

  // 5. Update ppt/presentation.xml <p:sldIdLst> (and add notesMasterIdLst if newly created)
  let presXml = outEntries.get('ppt/presentation.xml')!.toString('utf8');
  const sldIdLstXml = `<p:sldIdLst>\n    ${newSlideIdNodes.join('\n    ')}\n  </p:sldIdLst>`;
  if (/<p:sldIdLst\b[^>]*>[\s\S]*?<\/p:sldIdLst>/.test(presXml)) {
    presXml = presXml.replace(/<p:sldIdLst\b[^>]*>[\s\S]*?<\/p:sldIdLst>/, sldIdLstXml);
  } else if (/<p:sldIdLst\b[^>]*\/>/.test(presXml)) {
    presXml = presXml.replace(/<p:sldIdLst\b[^>]*\/>/, sldIdLstXml);
  } else {
    presXml = presXml.replace(/<p:sldSz\b/, `${sldIdLstXml}\n  <p:sldSz`);
  }
  if (addedNotesMaster && notesMasterRelId && !/<p:notesMasterIdLst\b/.test(presXml)) {
    presXml = presXml.replace(
      /<\/p:sldMasterIdLst>/,
      `</p:sldMasterIdLst>\n  <p:notesMasterIdLst><p:notesMasterId r:id="${notesMasterRelId}"/></p:notesMasterIdLst>`
    );
  }
  outEntries.set('ppt/presentation.xml', Buffer.from(presXml, 'utf8'));

  // 6. Update [Content_Types].xml preserving all existing non-slide/non-notes overrides & defaults
  let ctXml = outEntries.get('[Content_Types].xml')?.toString('utf8') || '';
  if (ctXml) {
    ctXml = ctXml
      .replace(/\s*<Override\b[^>]*PartName="\/ppt\/slides\/slide\d+\.xml"[^>]*\/>/gi, '')
      .replace(/\s*<Override\b[^>]*PartName="\/ppt\/notesSlides\/notesSlide\d+\.xml"[^>]*\/>/gi, '');
    const extraOverrides: string[] = [...newSlideOverrideLines];
    if (addedNotesMaster && !/notesMaster1\.xml/i.test(ctXml)) {
      extraOverrides.push(
        '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>'
      );
    }
    ctXml = ctXml.replace(/<\/Types>/, `  ${extraOverrides.join('\n  ')}\n</Types>`);
    outEntries.set('[Content_Types].xml', Buffer.from(ctXml, 'utf8'));
  }

  // 7. Update docProps/app.xml slide count & docProps/custom.xml metadata
  const appXmlBuf = outEntries.get('docProps/app.xml');
  if (appXmlBuf) {
    const nextApp = appXmlBuf
      .toString('utf8')
      .replace(/<Slides>\d+<\/Slides>/, `<Slides>${newTotal}</Slides>`)
      .replace(/<Notes>\d+<\/Notes>/, `<Notes>${emittedNotesNums.size}</Notes>`);
    outEntries.set('docProps/app.xml', Buffer.from(nextApp, 'utf8'));
  }

  if (isTeloNative) {
    const nextMeta: TeloDeckMeta = {
      v: 2,
      title: deckTitle,
      theme: activeTheme,
      slides: slots.map((s) => ({
        layout: s.layout,
        sectionTag: s.data.sectionTag?.trim() || undefined,
        kpis: s.data.kpis && s.data.kpis.length > 0 ? s.data.kpis : undefined,
        chart: s.data.chart && s.data.chart.items && s.data.chart.items.length > 0 ? s.data.chart : undefined,
        timeline: s.data.timeline && s.data.timeline.length > 0 ? s.data.timeline : undefined,
        matrix: s.data.matrix && s.data.matrix.length > 0 ? s.data.matrix : undefined
      }))
    };
    outEntries.set('docProps/custom.xml', Buffer.from(buildCustomPropsXml(nextMeta), 'utf8'));
  }

  return buildZipArchive(
    Array.from(outEntries.entries()).map(([name, content]) => ({ name, content }))
  );
}

// ============================================================================
// Readable Text / Snapshot Outline Formatter (for KB indexing, Snapshots & Tools)
// ============================================================================

export function formatPptxOutlineText(deck: ParsedPptxDeck): string {
  const lines: string[] = [
    `# ${deck.title}`,
    `主题：${deck.palette.label}（${deck.theme}）｜共 ${deck.slideCount} 页`,
    ''
  ];
  for (const s of deck.slides) {
    lines.push(`## 第 ${s.index} 页 [${s.layout}] ${s.title}`);
    if (s.sectionTag) lines.push(`标签：${s.sectionTag}`);
    if (s.subtitle) lines.push(`副标题：${s.subtitle}`);
    if (s.bullets.length > 0) {
      for (const b of s.bullets) lines.push(`- ${b}`);
    }
    if (s.leftColumn || s.rightColumn) {
      if (s.leftColumn) {
        lines.push(`【左栏：${s.leftColumn.heading || ''}】`);
        for (const b of s.leftColumn.bullets) lines.push(`  - ${b}`);
      }
      if (s.rightColumn) {
        lines.push(`【右栏：${s.rightColumn.heading || ''}】`);
        for (const b of s.rightColumn.bullets) lines.push(`  - ${b}`);
      }
    }
    if (s.table) {
      lines.push(`| ${s.table.headers.join(' | ')} |`);
      for (const r of s.table.rows) {
        lines.push(`| ${r.join(' | ')} |`);
      }
    }
    if (s.kpis && s.kpis.length > 0) {
      for (const k of s.kpis) {
        lines.push(`- [KPI] ${k.label}：${k.value}${k.delta ? `（${k.delta}）` : ''}${k.note ? ` — ${k.note}` : ''}`);
      }
    }
    if (s.chart && s.chart.items.length > 0) {
      const unit = s.chart.unit || '';
      lines.push(`【图表：${s.chart.kind === 'bar' ? '柱状图' : '条形图'}】`);
      for (const it of s.chart.items) {
        lines.push(`  - ${it.label}：${it.value}${unit}`);
      }
    }
    if (s.timeline && s.timeline.length > 0) {
      for (const t of s.timeline) {
        lines.push(`- [${t.step}] ${t.title}${t.detail ? `：${t.detail}` : ''}`);
      }
    }
    if (s.matrix && s.matrix.length > 0) {
      for (const m of s.matrix) {
        lines.push(`【${m.heading}${m.badge ? ` · ${m.badge}` : ''}】`);
        for (const b of m.bullets) lines.push(`  - ${b}`);
      }
    }
    if (s.notes) {
      lines.push(`备注：${s.notes}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

// ============================================================================
// v0.15.0: Visual Density & Layout Overflow Audit (Lightweight Pure-Node Gate)
// ============================================================================

export function auditPptxDeckLayout(deck: PptxDeckInput): string[] {
  const warnings: string[] = [];
  const slides = Array.isArray(deck.slides) ? deck.slides : [];
  const total = slides.length;
  let consecutiveBullets = 0;

  for (let i = 0; i < total; i++) {
    const s = slides[i]!;
    const page = i + 1;
    const layout = inferSlideLayout(s, i, total);
    const title = (s.title || '').trim();
    if (title.length > 34) {
      warnings.push(`第 ${page} 页标题过长（${title.length} 字），建议精简到 28 字以内避免折行挤占正文。`);
    }

    if (layout === 'bullets') {
      consecutiveBullets++;
      const bullets = (s.bullets || []).map((b) => String(b || '').trim()).filter(Boolean);
      const totalChars = bullets.reduce((acc, b) => acc + b.length, 0);
      const longest = bullets.reduce((acc, b) => Math.max(acc, b.length), 0);
      if (bullets.length > 6) {
        warnings.push(`第 ${page} 页要点过多（${bullets.length} 条），建议拆分为两页或改用 two_column / matrix 版式。`);
      }
      if (longest > 55) {
        warnings.push(`第 ${page} 页存在超长单条要点（${longest} 字），建议压缩为核心短句并把展开讲解放入演讲者备注。`);
      }
      if (totalChars > 260) {
        warnings.push(`第 ${page} 页正文总字数偏高（${totalChars} 字），画面较拥挤，建议精简文字或拆分页面。`);
      }
    } else {
      consecutiveBullets = 0;
    }

    if (consecutiveBullets === 4) {
      warnings.push(`第 ${page - 3}–${page} 页连续 4 页使用纯文字 bullets 版式，建议穿插 kpi / chart / timeline / matrix / two_column 提升视觉节奏。`);
    }

    if (layout === 'table' && s.table) {
      if (s.table.rows.length > 10) {
        warnings.push(`第 ${page} 页表格有 ${s.table.rows.length} 行，建议保留前 8–10 行核心数据或分两页展示。`);
      }
      if (s.table.headers.length > 7) {
        warnings.push(`第 ${page} 页表格有 ${s.table.headers.length} 列，字号会被迫缩小，建议精简至 5–6 列以内。`);
      }
    }

    if (layout === 'kpi' && s.kpis && s.kpis.length > 4) {
      warnings.push(`第 ${page} 页 KPI 卡片超过 4 个（当前 ${s.kpis.length} 个），超出部分将被截断，请精选最核心的 3–4 项指标。`);
    }
    if (layout === 'timeline' && s.timeline && s.timeline.length > 5) {
      warnings.push(`第 ${page} 页时间线超过 5 个节点（当前 ${s.timeline.length} 个），建议合并为 3–5 个关键阶段。`);
    }
    if (layout === 'chart' && s.chart && s.chart.items.length > 8) {
      warnings.push(`第 ${page} 页图表条目超过 8 项（当前 ${s.chart.items.length} 项），建议只保留 Top 6–8 项。`);
    }
    if (layout === 'matrix' && s.matrix && s.matrix.length > 4) {
      warnings.push(`第 ${page} 页矩阵卡片超过 4 块（当前 ${s.matrix.length} 块），建议控制在 2×2 四象限以内。`);
    }
  }

  return warnings;
}
