import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from './app.js';
import {
  decodeTextBufferSmart,
  extractDocxText,
  extractEmbeddedJpegsFromPdf,
  extractHtmlText,
  extractPptLegacyText,
  extractSpreadsheetPreview,
  extractSpreadsheetText
} from './doc-extract.js';
import { buildZipArchive } from './pptx-studio.js';
import {
  computeNextRunHintFromConfig,
  formatScheduleLabel,
  matchesScheduleConfig,
  normalizeScheduleConfig,
  parseCronToScheduleConfig
} from './scheduled.js';
import { formatHistoryToolReceipt } from './pi-runtime.js';
import {
  chunkText,
  formatExpandedKbHitsForPrompt,
  normalizeFileMatchText,
  readKbFileSectionForUser,
  resolveKbCitationForUser,
  stitchKbChunks
} from './kb.js';

/**
 * Generates a real valid PDF containing a standard Helvetica text page (decoded cleanly by unpdf)
 * to verify end-to-end PDF indexing, reading, and legacy 0-chunk auto-repair without depending
 * on external machine files.
 */
function buildSamplePdfBuffer(asciiText: string): Buffer {
  const safeText = asciiText.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${safeText}) Tj\nET\n`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

test('Suite 43 (v0.11.5): PDF text indexing + 0-chunk auto-repair, structured schedules & steer receipt', async () => {
  // 1. Unit assertions on structured schedule matching & formatting
  {
    // Weekdays: 2026-12-07 is Monday, 2026-12-06 is Sunday
    const wdCfg = normalizeScheduleConfig({
      repeat: 'weekdays',
      time: '08:30',
      validFrom: '2026-12-07',
      validUntil: '2026-12-18'
    });
    assert.equal(matchesScheduleConfig(wdCfg, new Date(2026, 11, 7, 8, 30)), true, 'Monday 08:30 inside range matches');
    assert.equal(matchesScheduleConfig(wdCfg, new Date(2026, 11, 6, 8, 30)), false, 'Sunday before validFrom must not match');
    assert.equal(matchesScheduleConfig(wdCfg, new Date(2026, 11, 12, 8, 30)), false, 'Saturday must not match weekdays');
    assert.equal(matchesScheduleConfig(wdCfg, new Date(2026, 11, 21, 8, 30)), false, 'Monday after validUntil must not match');
    assert.ok(formatScheduleLabel(wdCfg).includes('仅工作日 08:30'));
    assert.ok(formatScheduleLabel(wdCfg).includes('2026/12/07'));

    // Biweekly: anchor Monday 2026-12-07 -> matches Dec 7 & Dec 21, skips Dec 14
    const bwCfg = normalizeScheduleConfig({
      repeat: 'biweekly',
      time: '09:00',
      daysOfWeek: [1],
      anchorDate: '2026-12-07'
    });
    assert.equal(matchesScheduleConfig(bwCfg, new Date(2026, 11, 7, 9, 0)), true, 'Anchor week Monday matches');
    assert.equal(matchesScheduleConfig(bwCfg, new Date(2026, 11, 14, 9, 0)), false, 'Odd week Monday skipped');
    assert.equal(matchesScheduleConfig(bwCfg, new Date(2026, 11, 21, 9, 0)), true, 'Next even week Monday matches');

    // Monthly day 31 clamps cleanly to Feb 28 / Apr 30
    const monCfg = normalizeScheduleConfig({
      repeat: 'monthly',
      time: '10:00',
      dayOfMonth: 31
    });
    assert.equal(matchesScheduleConfig(monCfg, new Date(2027, 1, 28, 10, 0)), true, 'Feb 28 matches dayOfMonth=31');
    assert.equal(matchesScheduleConfig(monCfg, new Date(2027, 3, 30, 10, 0)), true, 'Apr 30 matches dayOfMonth=31');
    assert.equal(matchesScheduleConfig(monCfg, new Date(2027, 2, 30, 10, 0)), false, 'Mar 30 must not match dayOfMonth=31');

    // Once schedule + accurate far-future nextRunHint (> 7 days)
    const onceCfg = normalizeScheduleConfig({
      repeat: 'once',
      onceDate: '2027-03-15',
      time: '14:20'
    });
    assert.equal(matchesScheduleConfig(onceCfg, new Date(2027, 2, 15, 14, 20)), true);
    assert.equal(matchesScheduleConfig(onceCfg, new Date(2027, 2, 16, 14, 20)), false);
    const onceHint = computeNextRunHintFromConfig(onceCfg, true, new Date(2026, 11, 7, 10, 0));
    assert.equal(onceHint, '2027-03-15 14:20');

    // Expired validity reports '已过有效期'
    const expCfg = normalizeScheduleConfig({
      repeat: 'daily',
      time: '09:00',
      validFrom: '2026-01-01',
      validUntil: '2026-06-01'
    });
    assert.equal(computeNextRunHintFromConfig(expCfg, true, new Date(2026, 11, 7, 10, 0)), '已过有效期');

    // Interval minute floor protection (>= 5 minutes)
    const intCfg = normalizeScheduleConfig({ repeat: 'interval', intervalValue: 1, intervalUnit: 'minutes' });
    assert.equal(intCfg.intervalValue, 5, 'Interval minutes should clamp to >= 5');

    // Legacy cron conversion
    const parsedWd = parseCronToScheduleConfig('30 8 * * 1-5');
    assert.equal(parsedWd.repeat, 'weekdays');
    assert.equal(parsedWd.time, '08:30');

    // Steer receipt formatting
    const receipt = formatHistoryToolReceipt([
      { toolCallId: 's1', toolName: '__user_steer__', summary: '请补充专业核心课程表格', status: 'done' },
      { toolCallId: 't1', toolName: 'write_project_file', summary: '写入方案', status: 'done' }
    ]);
    assert.ok(receipt.includes('本轮用户中途引导：请补充专业核心课程表格'));
    assert.ok(receipt.includes('write_project_file(已完成)'));
  }

  // 2. End-to-end HTTP server verification: Scheduled Task API + PDF upload + legacy 0-chunk auto-repair
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-s43-'));
  const bundle = createServer({ dataDir: tmpDir });
  const server = bundle.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function api(urlPath: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const res = await fetch(`${base}${urlPath}`, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {})
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: setCookie };
  }

  try {
    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;

    // 2a. Create structured scheduled task (biweekly + validity range) without cronExpr
    const createSched = await api('/api/scheduled-tasks', {
      method: 'POST',
      cookie,
      body: {
        name: '双周教研室简报',
        scheduleConfig: {
          repeat: 'biweekly',
          time: '09:15',
          daysOfWeek: [1, 5],
          anchorDate: '2026-12-07',
          validFrom: '2026-12-07',
          validUntil: '2027-01-31'
        },
        prompt: '汇总本周教研室重点事项'
      }
    });
    assert.equal(createSched.status, 201);
    assert.equal(createSched.json.task.scheduleConfig.repeat, 'biweekly');
    assert.equal(createSched.json.task.scheduleConfig.time, '09:15');
    assert.equal(createSched.json.task.scheduleConfig.validUntil, '2027-01-31');
    assert.ok(createSched.json.task.scheduleLabel.includes('每双周一、五 09:15'));
    assert.ok(createSched.json.task.scheduleLabel.includes('2026/12/07'));

    // Update to weekdays with no validity end (长期有效)
    const patchSched = await api(`/api/scheduled-tasks/${createSched.json.task.id}`, {
      method: 'PATCH',
      cookie,
      body: {
        scheduleConfig: {
          repeat: 'weekdays',
          time: '08:30',
          validFrom: null,
          validUntil: null
        }
      }
    });
    assert.equal(patchSched.status, 200);
    assert.equal(patchSched.json.task.scheduleConfig.repeat, 'weekdays');
    assert.equal(patchSched.json.task.scheduleLabel, '仅工作日 08:30');

    // 2b. Create KB and upload a real PDF -> verify automatic indexing & reading
    const kbRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie,
      body: { name: '测试培养方案库', scope: 'personal' }
    });
    assert.equal(kbRes.status, 201);
    const kbId = kbRes.json.knowledgeBase.id as string;

    const pdfBuf = buildSamplePdfBuffer(
      'Big Data Accounting Program Objective: Train high-skill financial analytics specialists for modern enterprises.'
    );
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), '2025级大数据与会计专业人才培养方案.pdf');
    const upRes = await fetch(`${base}/api/knowledge-bases/${kbId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: fd
    });
    assert.equal(upRes.status, 201);
    const upJson = (await upRes.json()) as any;
    assert.ok(upJson.file.chunkCount >= 1, 'Uploaded PDF must be parsed into >= 1 chunk immediately');

    // Simulate legacy 0-chunk PDF row (as produced by v0.11.3 before unpdf fix) and verify GET /files auto-repairs it!
    const fileId = upJson.file.id as string;
    bundle.appDb.db.prepare('DELETE FROM kb_chunks WHERE file_id = ?').run(fileId);
    bundle.appDb.db.prepare('UPDATE kb_files SET chunk_count = 0 WHERE id = ?').run(fileId);

    const listRepaired = await api(`/api/knowledge-bases/${kbId}/files`, { cookie });
    assert.equal(listRepaired.status, 200);
    const repairedFile = listRepaired.json.files.find((f: any) => f.id === fileId);
    assert.ok(repairedFile && repairedFile.chunkCount >= 1, 'Opening KB must auto-repair legacy 0-chunk PDFs on disk');
    assert.ok(listRepaired.json.knowledgeBase.totalChunkCount >= 1);

    // Search hits the auto-repaired PDF content (with filename boost too)
    const searchRes = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { kbIds: [kbId], query: '大数据与会计 financial analytics', topK: 3 }
    });
    assert.equal(searchRes.status, 200);
    assert.ok(
      searchRes.json.hits.some((h: any) => h.fileId === fileId && h.snippet.includes('financial analytics')),
      'Search must find text inside auto-repaired PDF'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 44 (v0.11.5): Full-format parsing — Excel (.xlsx/.xls), Word (.docx tables & streaming ZIP), GBK CSV, HTML, legacy .ppt & multi-page scanned PDF', async () => {
  const require = createRequire(import.meta.url);
  const XLSX = require('xlsx') as typeof import('xlsx');

  // 1. Multi-sheet .xlsx AND legacy .xls BIFF8
  const wb = XLSX.utils.book_new();
  const s1 = XLSX.utils.aoa_to_sheet([
    ['课程名称', '学分', '周学时'],
    ['大数据财务分析', 4, 4],
    ['智能会计信息系统', 3.5, 4]
  ]);
  const s2 = XLSX.utils.aoa_to_sheet([
    ['实训项目', '合作企业'],
    ['业财一体化综合实训', '金蝶精一']
  ]);
  XLSX.utils.book_append_sheet(wb, s1, '核心课程');
  XLSX.utils.book_append_sheet(wb, s2, '实践实训');

  const xlsxBuf = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  const xlsBuf = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }));

  const xlsxMd = extractSpreadsheetText(xlsxBuf);
  assert.ok(xlsxMd.includes('## 工作表：核心课程'), 'xlsx must include sheet 1 heading');
  assert.ok(xlsxMd.includes('大数据财务分析'), 'xlsx must include sheet 1 content');
  assert.ok(xlsxMd.includes('## 工作表：实践实训'), 'xlsx must include sheet 2 heading');
  assert.ok(xlsxMd.includes('金蝶精一'), 'xlsx must include sheet 2 content');

  const xlsMd = extractSpreadsheetText(xlsBuf);
  assert.ok(xlsMd.includes('智能会计信息系统'), 'legacy .xls must extract Chinese cell values');
  assert.ok(xlsMd.includes('金蝶精一'), 'legacy .xls must extract second sheet');

  const xlsPreview = extractSpreadsheetPreview(xlsBuf);
  assert.deepEqual(xlsPreview.headers, ['课程名称', '学分', '周学时']);
  assert.equal(xlsPreview.rows.length, 2);

  // 2. .docx with Word tables (<w:tbl>) — verifying exact Markdown table preservation!
  const docxXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>一、专业核心课程安排</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>课程代码</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>课程名称</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>总学时</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>ACC101</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>财务大数据</w:t></w:r></w:p><w:p><w:r><w:t>实务</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>64</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:t>备注：含 &amp; 实践学时。</w:t></w:r></w:p>
  </w:body>
</w:document>`;
  const docxBuf = buildZipArchive([{ name: 'word/document.xml', content: Buffer.from(docxXml, 'utf8') }]);
  const docxExtracted = extractDocxText(docxBuf);
  assert.ok(docxExtracted.includes('一、专业核心课程安排'));
  assert.ok(docxExtracted.includes('| 课程代码 | 课程名称 | 总学时 |'), 'Word table header must be Markdown table');
  assert.ok(docxExtracted.includes('| --- | --- | --- |'), 'Word table must include Markdown separator');
  assert.ok(docxExtracted.includes('| ACC101 | 财务大数据 / 实务 | 64 |'), 'Multi-paragraph cell must stay aligned in row');
  assert.ok(docxExtracted.includes('备注：含 & 实践学时。'), 'XML entities must decode cleanly');

  // 3. GBK-encoded Chinese CSV & TXT (bytes for "姓名,成绩\n张三,95")
  // GBK bytes: 姓(D0D5) 名(C3FB) ,(2C) 成(B3C9) 绩(BCA8) \n 张(D5C5) 三(C8FD) ,(2C) 95
  const gbkCsvBuf = Buffer.from([
    0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb3, 0xc9, 0xbc, 0xa8, 0x0d, 0x0a,
    0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x39, 0x35
  ]);
  const decodedCsv = decodeTextBufferSmart(gbkCsvBuf);
  assert.equal(decodedCsv, '姓名,成绩\n张三,95');

  // 4. HTML text extraction (strips <script> & <style>, keeps clean content)
  const htmlSample = `<!doctype html><html><head><style>.a{color:red}</style><script>alert("noise")</script></head><body><h1>教务通知</h1><table><tr><td>日期</td><td>2026-12-10</td></tr></table></body></html>`;
  const htmlText = extractHtmlText(htmlSample);
  assert.ok(htmlText.includes('教务通知'));
  assert.ok(htmlText.includes('2026-12-10'));
  assert.ok(!htmlText.includes('alert("noise")'), 'Script body must be stripped');
  assert.ok(!htmlText.includes('color:red'), 'Style body must be stripped');

  // 5. Legacy .ppt (OLE2 CFB with PowerPoint Document stream containing UTF-16LE TextCharsAtom)
  const pptTextBuf = Buffer.from('高职会计专业数字化课程建设方案', 'utf16le');
  const recHeader = Buffer.alloc(8);
  recHeader.writeUInt16LE(0x0000, 0);
  recHeader.writeUInt16LE(0x0fa0, 2); // TextCharsAtom
  recHeader.writeUInt32LE(pptTextBuf.length, 4);
  const pptStream = Buffer.concat([recHeader, pptTextBuf]);
  const cfbNew = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(cfbNew, '/PowerPoint Document', pptStream);
  const pptBuf = Buffer.from(XLSX.CFB.write(cfbNew, { type: 'buffer' }));
  const pptExtracted = extractPptLegacyText(pptBuf);
  assert.ok(pptExtracted.includes('高职会计专业数字化课程建设方案'), 'Legacy .ppt TextCharsAtom must decode Chinese text');

  // 6. Multi-page scanned PDF JPEG extractor (dedupes repeated logo, extracts multiple page scans)
  const makeFakeJpeg = (seedByte: number, payloadLen: number) => {
    const body = Buffer.alloc(payloadLen, seedByte);
    body[0] = seedByte;
    body[payloadLen - 1] = seedByte ^ 0x55;
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), body, Buffer.from([0xff, 0xd9])]);
  };
  const page1Jpeg = makeFakeJpeg(0x11, 5000);
  const page2Jpeg = makeFakeJpeg(0x22, 5200);
  const tinyLogo = makeFakeJpeg(0x33, 600);
  const scannedMultiPdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n'),
    tinyLogo,
    page1Jpeg,
    tinyLogo, // duplicate logo
    page2Jpeg,
    Buffer.from('\n%%EOF\n')
  ]);
  const extractedJpegs = extractEmbeddedJpegsFromPdf(scannedMultiPdf, 8);
  assert.equal(extractedJpegs.length, 2, 'Should extract both full-page scans and filter tiny logo');

  // 7. End-to-end HTTP test: upload .xlsx, .xls, GBK .csv, multi-page scanned .pdf (with mock VLM) into KB + search!
  let vlmCalls = 0;
  const mockVlmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      vlmCalls += 1;
      const pageLabel = body.includes('第 2 / 2 页') ? '第二页：毕业最低修满142学分' : '第一页：红头文件培养目标总则';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: pageLabel } }]
        })
      );
    });
  });
  await new Promise<void>((resolve) => mockVlmServer.listen(0, '127.0.0.1', resolve));
  const vlmPort = (mockVlmServer.address() as AddressInfo).port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-s44-'));
  const bundle = createServer({ dataDir: tmpDir });
  const server = bundle.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function api(urlPath: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const res = await fetch(`${base}${urlPath}`, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {})
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: setCookie };
  }

  try {
    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const cookie = login.cookie;

    const vlmCfgRes = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie,
      body: {
        slot: 'vlm',
        enabled: true,
        providerName: 'MockVLM',
        baseUrl: `http://127.0.0.1:${vlmPort}/v1`,
        model: 'mock-vl',
        apiKey: 'sk-vlm-test'
      }
    });
    assert.equal(vlmCfgRes.status, 200);

    const kbRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie,
      body: { name: '全格式资料库', scope: 'personal' }
    });
    const kbId = kbRes.json.knowledgeBase.id as string;

    const uploadKb = async (name: string, buf: Buffer, mime: string) => {
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(buf)], { type: mime }), name);
      const r = await fetch(`${base}/api/knowledge-bases/${kbId}/files`, {
        method: 'POST',
        headers: { Cookie: cookie },
        body: fd
      });
      assert.equal(r.status, 201, `Upload ${name} must return 201`);
      return (await r.json()) as any;
    };

    const upXlsx = await uploadKb('课程学分表.xlsx', xlsxBuf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.ok(upXlsx.file.chunkCount >= 1, '.xlsx must produce indexed chunks');

    const upXls = await uploadKb('老版实训表.xls', xlsBuf, 'application/vnd.ms-excel');
    assert.ok(upXls.file.chunkCount >= 1, '.xls must produce indexed chunks');

    const upDocx = await uploadKb('课程大纲表格.docx', docxBuf, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.ok(upDocx.file.chunkCount >= 1, '.docx with tables must produce indexed chunks');

    const upCsv = await uploadKb('成绩名单_GBK.csv', gbkCsvBuf, 'text/csv');
    assert.ok(upCsv.file.chunkCount >= 1, 'GBK .csv must produce indexed chunks');

    const upScan = await uploadKb('双页红头扫描件.pdf', scannedMultiPdf, 'application/pdf');
    assert.ok(upScan.file.chunkCount >= 1, 'Multi-page scanned PDF must invoke VLM per page');
    assert.equal(vlmCalls, 2, 'Should invoke VLM for both pages of the scanned PDF');

    // Verify KB search finds Excel, Word table, GBK CSV, and Page 2 of scanned PDF!
    const sXlsx = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { kbIds: [kbId], query: '金蝶精一 业财一体化', topK: 3 }
    });
    assert.ok(sXlsx.json.hits.some((h: any) => h.snippet.includes('金蝶精一')), 'Search must find sheet 2 of Excel');

    const sScan2 = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { kbIds: [kbId], query: '142学分', topK: 3 }
    });
    assert.ok(sScan2.json.hits.some((h: any) => h.snippet.includes('142学分')), 'Search must find page 2 of multi-page scanned PDF');

    const sCsv = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { kbIds: [kbId], query: '张三 95', topK: 3 }
    });
    assert.ok(sCsv.json.hits.some((h: any) => h.snippet.includes('张三')), 'Search must find GBK-encoded Chinese CSV');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockVlmServer.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 47: KB Continuous Reader, Overlap-Free Stitching & Bulletproof Citation Resolution', async () => {
  // 1. Natural boundary chunking + overlap-free stitching preserve all 16 items without duplicated seams
  const items16 = Array.from({ length: 16 }, (_, idx) => {
    const n = idx + 1;
    return `${n}. 培养规格第${n}条要求：学生应具备扎实的大数据与会计核心素养、职业道德规范以及企业数字化财务核算与分析能力（条款编号 SPEC-${String(n).padStart(2, '0')}）。`;
  });
  const longDoc = [
    '六、培养目标与培养规格',
    '（一）培养目标',
    '本专业培养德智体美劳全面发展，掌握扎实的科学文化基础和财务会计、管理会计等知识，能够从事企业经济业务核算、企业会计风险控制、财务审计、企业财务大数据分析等工作的高技能人才。',
    '（二）培养规格',
    ...items16,
    '七、课程设置及要求',
    '本专业课程设置分为公共基础课程与专业课程两大模块，总学时 1618 学时。'
  ].join('\n\n');

  const chunks = chunkText(longDoc, 460, 80);
  assert.ok(chunks.length >= 4, `Expected multi-chunk split, got ${chunks.length}`);
  for (const c of chunks) {
    assert.ok(!c.endsWith('中国共产党领'), 'Chunk should split cleanly on boundaries');
  }

  const chunkRows = chunks.map((content, idx) => ({ chunk_index: idx + 1, content }));
  const stitched = stitchKbChunks(chunkRows);
  for (let n = 1; n <= 16; n += 1) {
    const marker = `SPEC-${String(n).padStart(2, '0')}`;
    const first = stitched.fullText.indexOf(marker);
    const last = stitched.fullText.lastIndexOf(marker);
    assert.ok(first >= 0, `Stitched doc must contain ${marker}`);
    assert.equal(first, last, `Stitched doc must NOT duplicate ${marker} across chunk overlap boundaries`);
  }
  const range2 = stitched.ranges.get(2);
  assert.ok(range2 && range2.end > range2.start, 'Stitched ranges must record exact character spans');

  // 2. Full-width vs half-width punctuation normalization
  assert.equal(
    normalizeFileMatchText('《2025级大数据与会计专业（三二连读）人才培养方案》'),
    normalizeFileMatchText('2025级大数据与会计专业（三二连读)人才培养方案.pdf')
  );

  // 3. End-to-end HTTP + DB tests: readKbFileSectionForUser, neighbor expansion, exact & fuzzy citation resolution, SSE structured citations
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-s45-'));
  const bundle = createServer({ dataDir: tmpDir });
  const server = bundle.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function api(urlPath: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const res = await fetch(`${base}${urlPath}`, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {})
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: setCookie };
  }

  try {
    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const cookie = login.cookie;
    const me = await api('/api/auth/me', { cookie });
    const adminUser = me.json.user as { id: string; tenantId: string };

    // Create a personal KB and upload a multi-chunk file with mixed full-width/half-width brackets in filename
    const kbRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie,
      body: { name: '人才培养方案', scope: 'personal' }
    });
    const kbId = kbRes.json.knowledgeBase.id as string;

    const fd = new FormData();
    const realFileName = '2025级大数据与会计专业（三二连读)人才培养方案.md';
    fd.append('file', new Blob([longDoc], { type: 'text/markdown' }), realFileName);
    const upRes = await fetch(`${base}/api/knowledge-bases/${kbId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: fd
    });
    assert.equal(upRes.status, 201);
    const upJson = (await upRes.json()) as any;
    const fileId = upJson.file.id as string;
    assert.ok(upJson.file.chunkCount >= 2, 'Uploaded multi-section doc should have multiple chunks');

    // 3a. readKbFileSectionForUser by fuzzy full-width title + query recovers ALL 16 items cleanly
    const secRead = readKbFileSectionForUser(bundle.appDb, adminUser.tenantId, adminUser.id, [kbId], {
      fileName: '《2025级大数据与会计专业（三二连读）人才培养方案》',
      query: '培养规格'
    });
    assert.equal(secRead.found, true);
    assert.equal(secRead.fileId, fileId);
    for (let n = 1; n <= 16; n += 1) {
      assert.ok(
        secRead.content?.includes(`SPEC-${String(n).padStart(2, '0')}`),
        `Continuous KB reader must include SPEC-${String(n).padStart(2, '0')} without truncation`
      );
    }

    // 3b. Missing filename returns availableFiles list so AI never goes blind
    const missingRead = readKbFileSectionForUser(bundle.appDb, adminUser.tenantId, adminUser.id, [kbId], {
      fileName: '不存在的文档'
    });
    assert.equal(missingRead.found, false);
    assert.ok(
      missingRead.availableFiles?.some((f) => f.fileId === fileId),
      'Missing file lookup should return availableFiles list'
    );

    // 3c. Citation resolution handles full-width bracket + `｜章节` hint + returns exact highlight offsets
    const fuzzyCite = await api(
      `/api/knowledge-bases/resolve-citation?${new URLSearchParams({
        citation: '出处：《2025级大数据与会计专业（三二连读）人才培养方案》｜六、培养目标与培养规格',
        quote: '高技能人才 企业财务大数据分析'
      }).toString()}`,
      { cookie }
    );
    assert.equal(fuzzyCite.status, 200);
    assert.equal(fuzzyCite.json.found, true, 'Full-width bracket + section suffix citation must resolve');
    assert.equal(fuzzyCite.json.fileId, fileId);
    assert.ok(fuzzyCite.json.matchedChunkIndex >= 1);
    assert.ok(fuzzyCite.json.totalChunks >= 2);
    assert.ok(fuzzyCite.json.highlightSnippet.includes('高技能人才'));

    // 3d. Exact fileId + chunkIndex citation resolution (used by deterministic KbSourcesBar chips)
    const exactCite = await api(
      `/api/knowledge-bases/resolve-citation?${new URLSearchParams({
        kbId,
        fileId,
        chunkIndex: '2'
      }).toString()}`,
      { cookie }
    );
    assert.equal(exactCite.status, 200);
    assert.equal(exactCite.json.found, true);
    assert.equal(exactCite.json.matchedChunkIndex, 2);
    assert.ok(typeof exactCite.json.highlightStart === 'number' && exactCite.json.highlightEnd > exactCite.json.highlightStart);

    // 3e. Cross-user isolation: another user cannot resolve admin's private KB even with exact fileId
    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_iso_s45', password: 'password123', displayName: '隔离测试老师' }
    });
    const cookieB = regB.cookie;
    const isoCite = await api(
      `/api/knowledge-bases/resolve-citation?${new URLSearchParams({ kbId, fileId, chunkIndex: '1' }).toString()}`,
      { cookie: cookieB }
    );
    assert.equal(isoCite.status, 200);
    assert.equal(isoCite.json.found, false, 'Cross-user private KB citation resolution by fileId must be denied');

    // 3f. Neighbor expansion helper stitches adjacent context without truncation
    const expanded = formatExpandedKbHitsForPrompt(bundle.appDb, adminUser.tenantId, [
      {
        kbId,
        kbName: '人才培养方案',
        fileId,
        fileName: realFileName,
        chunkIndex: 1,
        snippet: '本专业培养德智体美劳全面发展',
        score: 10
      }
    ]);
    assert.ok(expanded.includes('read_knowledge_base_file'));
    assert.ok(expanded.includes('高技能人才'));

    // 3g. Live chat stream with selected KB persists structured `citations` inside `toolEvents`
    const mockProv = await api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock Pi S47',
        baseUrl: 'mock://teachcub-local',
        models: ['mock-pi-v1'],
        isDefault: true
      }
    });
    assert.equal(mockProv.status, 201);

    const sessRes = await api('/api/sessions', {
      method: 'POST',
      cookie,
      body: { title: 'KB引用测试', model: 'mock-pi-v1' }
    });
    const sessionId = sessRes.json.session.id as string;
    const patchRes = await api(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      cookie,
      body: { selectedKbIds: [kbId] }
    });
    assert.equal(patchRes.status, 200);
    const sseResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '大数据与会计专业人培方案中的培养目标是什么' })
    });
    assert.equal(sseResp.status, 200);
    const sseBody = await sseResp.text();
    assert.ok(sseBody.includes('"citations"'), 'SSE tool_end should emit structured citations');

    const detail = await api(`/api/sessions/${sessionId}`, { cookie });
    const assistantMsg = (detail.json.messages as any[]).find((m) => m.role === 'assistant');
    assert.ok(assistantMsg, 'Assistant message should be persisted');
    const kbToolEv = (assistantMsg.toolEvents || []).find((t: any) => t.toolName === 'search_knowledge_base');
    assert.ok(kbToolEv && Array.isArray(kbToolEv.citations) && kbToolEv.citations.length > 0, 'Persisted toolEvent must carry structured citations');
    assert.equal(kbToolEv.citations[0].fileId, fileId);
    assert.equal(kbToolEv.citations[0].fileName, realFileName);

    // 3h. Auto-KB light search (NO manually selected KB) also emits & persists structured `citations`
    const autoSessRes = await api('/api/sessions', {
      method: 'POST',
      cookie,
      body: { title: '自动KB引用测试', model: 'mock-pi-v1' }
    });
    const autoSessId = autoSessRes.json.session.id as string;
    const autoSseResp = await fetch(`${base}/api/sessions/${autoSessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '大数据与会计专业人才培养方案的培养目标和高技能人才要求是什么' })
    });
    assert.equal(autoSseResp.status, 200);
    const autoSseBody = await autoSseResp.text();
    assert.ok(autoSseBody.includes('"citations"'), 'Auto-KB SSE tool_end should also emit structured citations');
    const autoDetail = await api(`/api/sessions/${autoSessId}`, { cookie });
    const autoMsg = (autoDetail.json.messages as any[]).find((m) => m.role === 'assistant');
    const autoKbEv = (autoMsg?.toolEvents || []).find((t: any) => t.toolName === 'search_knowledge_base');
    assert.ok(autoKbEv && Array.isArray(autoKbEv.citations) && autoKbEv.citations.length > 0, 'Auto-KB persisted toolEvent must carry structured citations');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
