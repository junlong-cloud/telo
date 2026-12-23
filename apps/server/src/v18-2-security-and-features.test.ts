import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { initDatabase } from './db.js';
import { extractEmbeddedImagesFromOfficeZip } from './doc-extract.js';
import { buildZipArchive } from './pptx-studio.js';

interface ApiResult {
  status: number;
  json: any;
  cookie: string;
}

async function startTestServer(dataDir: string, repoRoot?: string) {
  const bundle = createServer({ dataDir, ...(repoRoot ? { repoRoot } : {}) });
  const server = http.createServer(bundle.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(
    urlPath: string,
    opts: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<ApiResult> {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.cookie) headers.Cookie = opts.cookie;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const resp = await fetch(`${baseUrl}${urlPath}`, {
      method: opts.method || 'GET',
      headers,
      body
    });
    const setCookie = resp.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0] || '' : opts.cookie || '';
    let json: any = null;
    try {
      json = await resp.json();
    } catch {
      json = null;
    }
    return { status: resp.status, json, cookie };
  }

  return {
    baseUrl,
    bundle,
    api,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bundle.close();
    }
  };
}

// 1x1 valid PNG (padded to >= 2.2 KB via harmless tEXt chunk to represent a real diagram)
function buildSamplePng(tag: string): Buffer {
  const minimalPng = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d66d2e0000000049454e44ae426082',
    'hex'
  );
  return Buffer.concat([minimalPng, Buffer.from(`${tag}:` + 'A'.repeat(2400), 'utf8')]);
}

function buildSampleJpeg(tag: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
    Buffer.from(`${tag}:` + 'B'.repeat(2400), 'utf8'),
    Buffer.from([0xff, 0xd9])
  ]);
}

test('Suite 57.1: storage-path auth/desktop-only/allow-list/no-reseed + sibling admin authorization hardening', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v182-sec-'));
  const fakeRepo = path.join(tmpRoot, 'repo');
  const defaultDataDir = path.join(fakeRepo, 'data');
  const allowedBase = path.join(tmpRoot, 'allowed-storage');
  const desktopUd = path.join(tmpRoot, 'desktop-ud');
  fs.mkdirSync(defaultDataDir, { recursive: true });
  fs.mkdirSync(allowedBase, { recursive: true });
  fs.mkdirSync(desktopUd, { recursive: true });

  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  const prevAllowed = process.env.TELO_STORAGE_ALLOWED_ROOTS;
  const prevDesktopUd = process.env.TELO_DESKTOP_USER_DATA_DIR;
  const prevDataEnv = process.env.TEACHCUB_DATA_DIR;

  let externalEngineModelSyncCount = 0;
  const mockExternalEngine = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v1/models') {
      externalEngineModelSyncCount += 1;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => mockExternalEngine.listen(0, '127.0.0.1', () => resolve()));
  const extEngineUrl = `http://127.0.0.1:${(mockExternalEngine.address() as AddressInfo).port}`;

  delete process.env.TELO_RUNTIME_TARGET;
  delete process.env.TEACHCUB_DATA_DIR;
  process.env.TELO_STORAGE_ALLOWED_ROOTS = allowedBase;
  process.env.TELO_DESKTOP_USER_DATA_DIR = desktopUd;

  const srv = await startTestServer(defaultDataDir, fakeRepo);
  try {
    const adminLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.cookie;

    // Self-register a normal teacher account
    const teacherReg = await srv.api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_sec', password: 'Password123', displayName: '普通教师' }
    });
    assert.equal(teacherReg.status, 201);
    const teacherCookie = teacherReg.cookie;

    // 1. Teacher MUST receive 403 on all /api/system/storage* endpoints
    const tGetStorage = await srv.api('/api/system/storage', { cookie: teacherCookie });
    assert.equal(tGetStorage.status, 403, 'teacher must not read server storage paths');

    const tPatchPath = await srv.api('/api/system/storage/path', {
      method: 'PATCH',
      cookie: teacherCookie,
      body: { dataDir: path.join(allowedBase, 'hijack') }
    });
    assert.equal(tPatchPath.status, 403, 'teacher must not modify storage path');

    const tClearCache = await srv.api('/api/system/storage/clear-cache', {
      method: 'POST',
      cookie: teacherCookie
    });
    assert.equal(tClearCache.status, 403, 'teacher must not clear server cache');

    // 2. Web mode (non-desktop): even admin MUST receive 403 on PATCH /api/system/storage/path
    const aWebPatch = await srv.api('/api/system/storage/path', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { dataDir: path.join(allowedBase, 'web-attempt') }
    });
    assert.equal(aWebPatch.status, 403, 'non-desktop mode must reject PATCH /api/system/storage/path');
    assert.equal(fs.existsSync(path.join(allowedBase, 'web-attempt')), false, 'must not create dir when rejected');

    // 3. Desktop mode: admin rejected for relative path / blocked system dir / out-of-allowlist dir
    process.env.TELO_RUNTIME_TARGET = 'desktop';
    const relRes = await srv.api('/api/system/storage/path', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { dataDir: '../relative-evil' }
    });
    assert.equal(relRes.status, 400);

    const blockedDir = process.platform === 'win32' ? 'C:\\Windows\\TeloEvilProbe' : '/etc/telo-evil-probe';
    const sysRes = await srv.api('/api/system/storage/path', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { dataDir: blockedDir }
    });
    assert.equal(sysRes.status, 400);
    assert.ok(!String(sysRes.json?.error || '').includes('EPERM') && !String(sysRes.json?.error || '').includes('EACCES'));

    // 4. Desktop mode: admin allowed path succeeds & writes initializedFromExisting marker
    const legitNewDir = path.join(allowedBase, 'new-desktop-data');
    const okRes = await srv.api('/api/system/storage/path', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { dataDir: legitNewDir }
    });
    assert.equal(okRes.status, 200);
    assert.equal(path.resolve(okRes.json.storage.configuredDataDir), path.resolve(legitNewDir));
    const savedCfg = JSON.parse(fs.readFileSync(path.join(desktopUd, 'storage-path.json'), 'utf8'));
    assert.equal(savedCfg.initializedFromExisting, true);

    // 5. Sibling hardening: teacher PATCH /api/knowledge-bases/models must NOT sync tenant external engine
    const engRes = await srv.api('/api/knowledge-bases/engine', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { baseUrl: extEngineUrl, apiKey: 'secret-tenant-engine-key' }
    });
    assert.equal(engRes.status, 200);

    const teacherModelRes = await srv.api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: teacherCookie,
      body: {
        slot: 'embedding',
        providerName: 'Custom',
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'bge-m3',
        enabled: true
      }
    });
    assert.equal(teacherModelRes.status, 200);
    assert.equal(externalEngineModelSyncCount, 0, 'teacher must not trigger tenant external engine model sync');

    const adminModelRes = await srv.api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'embedding',
        providerName: 'Custom',
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'bge-m3',
        enabled: true
      }
    });
    assert.equal(adminModelRes.status, 200);
    assert.equal(externalEngineModelSyncCount, 1, 'admin should still sync tenant external engine');

    // 6. Sibling hardening: teacher must NOT rebuild vectors on official KB
    const kbsRes = await srv.api('/api/knowledge-bases', { cookie: teacherCookie });
    const officialKb = (kbsRes.json?.knowledgeBases || []).find((k: any) => k.isOfficial);
    assert.ok(officialKb, 'official KB should exist');
    const teacherRebuild = await srv.api(`/api/knowledge-bases/${encodeURIComponent(officialKb.id)}/rebuild-vectors`, {
      method: 'POST',
      cookie: teacherCookie,
      body: { force: true }
    });
    assert.equal(teacherRebuild.status, 403, 'teacher must not rebuild vectors on official KB');
  } finally {
    await srv.close();
    await new Promise<void>((resolve) => mockExternalEngine.close(() => resolve()));
  }

  // 7. Existing install redirected to empty dir MUST refuse startup instead of silently re-seeding admin/admin123
  try {
    delete process.env.TEACHCUB_DATA_DIR;
    const emptyTarget = path.join(allowedBase, 'brand-new-empty-dir');
    fs.mkdirSync(emptyTarget, { recursive: true });
    fs.writeFileSync(
      path.join(desktopUd, 'storage-path.json'),
      JSON.stringify({ dataDir: emptyTarget, initializedFromExisting: true }, null, 2),
      'utf8'
    );
    assert.throws(
      () => initDatabase({ repoRoot: fakeRepo }),
      /拒绝启动|默认管理员/,
      'existing install redirected to empty data dir must refuse to silently re-seed admin'
    );
    assert.equal(fs.existsSync(path.join(emptyTarget, 'teachcub.db')), false, 'must not create fresh seeded DB');

    // 8. Docker mode (explicit TEACHCUB_DATA_DIR on fresh empty volume) MUST continue to initialize normally
    const dockerFreshDir = path.join(tmpRoot, 'docker-app-data');
    process.env.TEACHCUB_DATA_DIR = dockerFreshDir;
    const dockerDb = initDatabase({ repoRoot: fakeRepo });
    try {
      const adminRow = dockerDb.db.prepare("SELECT username, role FROM users WHERE username = 'admin'").get() as any;
      assert.equal(adminRow?.role, 'admin');
    } finally {
      dockerDb.close();
    }
  } finally {
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;
    if (prevAllowed === undefined) delete process.env.TELO_STORAGE_ALLOWED_ROOTS;
    else process.env.TELO_STORAGE_ALLOWED_ROOTS = prevAllowed;
    if (prevDesktopUd === undefined) delete process.env.TELO_DESKTOP_USER_DATA_DIR;
    else process.env.TELO_DESKTOP_USER_DATA_DIR = prevDesktopUd;
    if (prevDataEnv === undefined) delete process.env.TEACHCUB_DATA_DIR;
    else process.env.TEACHCUB_DATA_DIR = prevDataEnv;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Suite 57.2: Office (.docx/.pptx) embedded image extraction and VLM indexing into KB search', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v182-office-vlm-'));
  const pngA = buildSamplePng('DOCX-ARCH-DIAGRAM');
  const jpgB = buildSampleJpeg('PPTX-FLOW-CHART');

  const docxBuf = buildZipArchive([
    {
      name: 'word/document.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>2026级人工智能专业实训基地建设正文说明。</w:t></w:r></w:p></w:body></w:document>',
        'utf8'
      )
    },
    { name: 'word/media/image1.png', content: pngA },
    { name: 'word/media/image2.png', content: pngA }, // duplicate -> should dedupe
    { name: 'word/media/vector.emf', content: Buffer.from('EMF-SKIP') }
  ]);

  const pptxBuf = buildZipArchive([
    {
      name: 'ppt/slides/slide1.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>学院年度汇报封面</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
        'utf8'
      )
    },
    { name: 'ppt/media/image1.jpg', content: jpgB }
  ]);

  // Unit check extraction + deduplication
  const docxImgs = extractEmbeddedImagesFromOfficeZip(docxBuf, '.docx');
  assert.equal(docxImgs.length, 1);
  assert.equal(docxImgs[0]!.mime, 'image/png');
  const pptxImgs = extractEmbeddedImagesFromOfficeZip(pptxBuf, '.pptx');
  assert.equal(pptxImgs.length, 1);
  assert.equal(pptxImgs[0]!.mime, 'image/jpeg');

  const vlmCalls: Array<{ text: string; hasImageDataUrl: boolean }> = [];
  const mockVlm = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        const userParts = parsed.messages?.[1]?.content || [];
        const textPart = String(userParts.find((p: any) => p.type === 'text')?.text || '');
        const imgUrl = String(userParts.find((p: any) => p.type === 'image_url')?.image_url?.url || '');
        vlmCalls.push({ text: textPart, hasImageDataUrl: imgUrl.startsWith('data:image/') });
        const ocr = textPart.includes('.docx')
          ? '实训室工位架构图：人工智能实训中心 2026 年规划工位 128 个，配备国产算力节点 4 台。'
          : '教学质量闭环流程图：课程目标达成度红线指标 0.78，每学期末开展三方评估。';
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: ocr } }] }));
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => mockVlm.listen(0, '127.0.0.1', () => resolve()));
  const vlmUrl = `http://127.0.0.1:${(mockVlm.address() as AddressInfo).port}/v1`;

  const srv = await startTestServer(tmpDir);
  try {
    const login = await srv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const cookie = login.cookie;

    // Configure VLM slot
    const vlmCfgRes = await srv.api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie,
      body: {
        slot: 'vlm',
        providerName: 'MockVLM',
        baseUrl: vlmUrl,
        model: 'qwen-vl-mock',
        apiKey: 'sk-vlm-test',
        enabled: true
      }
    });
    assert.equal(vlmCfgRes.status, 200);

    // Create a personal KB
    const kbCreate = await srv.api('/api/knowledge-bases', {
      method: 'POST',
      cookie,
      body: { name: '图文混排测试库', scope: 'personal' }
    });
    assert.equal(kbCreate.status, 201);
    const kbId = kbCreate.json.knowledgeBase.id;

    // Upload DOCX and PPTX via multipart form
    for (const item of [
      { name: '实训基地规划.docx', buf: docxBuf, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { name: '质量汇报.pptx', buf: pptxBuf, mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
    ]) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(item.buf)], { type: item.mime }), item.name);
      const up = await fetch(`${srv.baseUrl}/api/knowledge-bases/${encodeURIComponent(kbId)}/files`, {
        method: 'POST',
        headers: { Cookie: cookie },
        body: form
      });
      assert.equal(up.status, 201, `upload ${item.name} failed`);
    }

    assert.equal(vlmCalls.length, 2, 'VLM must be called once for each embedded Office image');
    assert.ok(vlmCalls.every((c) => c.hasImageDataUrl));

    // Search for facts that ONLY exist inside the embedded Word & PPT images
    const s1 = await srv.api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { query: '国产算力节点 128 工位', kbIds: [kbId], topK: 5 }
    });
    assert.equal(s1.status, 200);
    assert.ok(
      (s1.json.hits || []).some((h: any) => String(h.snippet || '').includes('128')),
      'KB search must recall OCR text from embedded Word image'
    );

    const s2 = await srv.api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie,
      body: { query: '课程目标达成度红线指标 0.78', kbIds: [kbId], topK: 5 }
    });
    assert.equal(s2.status, 200);
    assert.ok(
      (s2.json.hits || []).some((h: any) => String(h.snippet || '').includes('0.78')),
      'KB search must recall OCR text from embedded PPT image'
    );
  } finally {
    await srv.close();
    await new Promise<void>((resolve) => mockVlm.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 57.3: Chrome / Edge browser extension bridge pairing, SSE command relay & revoke isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v182-bext-'));
  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  delete process.env.TELO_RUNTIME_TARGET;

  const srv = await startTestServer(tmpDir);
  try {
    const login = await srv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const cookie = login.cookie;

    // 1. Web mode (non-desktop): extension bridge endpoints must return 403
    const webPing = await srv.api('/api/browser-ext/ping');
    assert.equal(webPing.status, 403);
    const webStatus = await srv.api('/api/browser/extension/status', { cookie });
    assert.equal(webStatus.status, 403);

    // 2. Desktop mode: generate single-use pairing code -> reject wrong code -> pair -> reject reuse
    process.env.TELO_RUNTIME_TARGET = 'desktop';
    const pairCodeRes = await srv.api('/api/browser/extension/pair-code', { method: 'POST', cookie });
    assert.equal(pairCodeRes.status, 200);
    const code = String(pairCodeRes.json.code);
    assert.match(code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);

    const badPair = await srv.api('/api/browser-ext/pair', {
      method: 'POST',
      body: { code: 'ZZZ-999' }
    });
    assert.equal(badPair.status, 400);

    // Case-insensitive & dash-insensitive pairing
    const goodPair = await srv.api('/api/browser-ext/pair', {
      method: 'POST',
      body: { code: code.replace('-', '').toLowerCase(), clientName: 'Chrome 测试扩展' }
    });
    assert.equal(goodPair.status, 200);
    const token = String(goodPair.json.token);
    assert.ok(token.startsWith('telo_bext_'));

    // Single-use: second attempt with same code fails
    const reusePair = await srv.api('/api/browser-ext/pair', {
      method: 'POST',
      body: { code }
    });
    assert.equal(reusePair.status, 400);

    // 3. Connect SSE stream as simulated Chrome extension & report authorized tab
    const streamCtrl = new AbortController();
    const streamResp = await fetch(`${srv.baseUrl}/api/browser-ext/stream`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: streamCtrl.signal
    });
    assert.equal(streamResp.status, 200);
    const reader = streamResp.body!.getReader();
    const decoder = new TextDecoder();

    // Background SSE command responder simulating extension execution
    const handledOps: string[] = [];
    const sseLoop = (async () => {
      let buf = '';
      let evName = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:') && evName === 'command') {
            const cmd = JSON.parse(line.slice(5).trim());
            handledOps.push(cmd.op);
            await fetch(`${srv.baseUrl}/api/browser-ext/result`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`
              },
              body: JSON.stringify({
                requestId: cmd.requestId,
                ok: true,
                data: {
                  url: 'https://jwxt.campus.edu.cn/home',
                  title: '教务管理系统（已登录）',
                  content: '欢迎张老师，当前有 3 门课程教学大纲待审核。',
                  elements: [{ ref: 'e1', tag: 'button', role: 'button', text: '进入审核' }]
                }
              })
            });
            evName = '';
          }
        }
      }
    })();

    const tabSync = await srv.api('/api/browser-ext/tabs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: {
        activeTabId: 42,
        tabs: [{ tabId: 42, url: 'https://jwxt.campus.edu.cn/home', title: '教务管理系统' }]
      }
    });
    assert.equal(tabSync.status, 200);

    // 4. AI / UI browser_read & browser_action transparently execute via authorized Chrome tab!
    const readRes = await srv.api('/api/browser/read', { cookie });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.json.active, true);
    assert.ok(String(readRes.json.content).includes('3 门课程教学大纲待审核'));

    const clickRes = await srv.api('/api/browser/action', {
      method: 'POST',
      cookie,
      body: { action: 'click', ref: 'e1' }
    });
    assert.equal(clickRes.status, 200);
    assert.ok(String(clickRes.json.state.title).includes('教务管理系统'));
    assert.deepEqual(handledOps, ['read', 'click']);

    // 5. Revoke pairing immediately invalidates Bearer token
    const revokeRes = await srv.api('/api/browser/extension/revoke', { method: 'POST', cookie });
    assert.equal(revokeRes.status, 200);
    streamCtrl.abort();
    await sseLoop.catch(() => {});

    const afterRevoke = await srv.api('/api/browser-ext/tabs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { tabs: [] }
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
