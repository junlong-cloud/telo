import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { decodeFloat32Blob } from './kb.js';

// Valid minimal 1x1 transparent PNG
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

// Minimal scanned PDF stub (no BT/ET readable text)
const MINIMAL_SCANNED_PDF_BUFFER = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n%%EOF\n',
  'latin1'
);

function mockSemanticVector(text: string): number[] {
  // Concept A: travel reimbursement (doc & zero-overlap query share ZERO characters!)
  if (
    text.includes('住宿费') ||
    text.includes('每晚480元') ||
    text.includes('电子普票') ||
    text.includes('订酒店') ||
    text.includes('报账')
  ) {
    return [0.97, 0.22, 0.05, 0, 0, 0, 0, 0];
  }
  // Concept B: lab safety (orthogonal distractor)
  if (text.includes('危化品') || text.includes('通风橱') || text.includes('实验室')) {
    return [0, 0, 0, 0.98, 0.18, 0, 0, 0];
  }
  // Concept C: curriculum / rerank test
  if (text.includes('培养方案') || text.includes('跨学科选修')) {
    return [0, 0, 0, 0, 0, 0.95, 0.28, 0];
  }
  // Concept D: VLM extracted course schedule
  if (text.includes('逸夫楼B302') || text.includes('量子计算导论')) {
    return [0, 0, 0.12, 0, 0, 0, 0.25, 0.96];
  }
  // Concept E: VLM extracted scanned PDF
  if (text.includes('科研仪器共享开放基金') || text.includes('11月30日')) {
    return [0.15, 0.96, 0, 0, 0.12, 0, 0, 0];
  }
  return [0.1, 0.1, 0.95, 0.1, 0, 0, 0, 0];
}

async function getClosedLocalPort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

test('Suite 37 (v0.10.0): SQLite hybrid vector KB — Embedding / Rerank / VLM, cloud & keyless compute box, rebuild, offline fallback & isolation', async () => {
  const recordedCalls: Array<{
    path: string;
    authorization: string | undefined;
    body: any;
  }> = [];

  // 1. Local Mock OpenAI-compatible Server (/v1/embeddings, /v1/rerank, /v1/chat/completions)
  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: any = {};
      try {
        parsed = raw ? JSON.parse(raw) : {};
      } catch {
        parsed = {};
      }
      recordedCalls.push({
        path: req.url || '',
        authorization: req.headers.authorization,
        body: parsed
      });

      if (req.url === '/v1/embeddings') {
        const inputs: string[] = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input || '')];
        const data = inputs.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: mockSemanticVector(String(text))
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', model: parsed.model, data }));
        return;
      }

      if (req.url === '/v1/rerank') {
        const docs: string[] = Array.isArray(parsed.documents) ? parsed.documents : [];
        const topN = typeof parsed.top_n === 'number' ? parsed.top_n : docs.length;
        const scored = docs.map((doc, index) => ({
          index,
          relevance_score: doc.includes('特别加权目标') ? 0.995 : Number((0.18 - index * 0.01).toFixed(4))
        }));
        scored.sort((a, b) => b.relevance_score - a.relevance_score);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: parsed.model, results: scored.slice(0, topN) }));
        return;
      }

      if (req.url === '/v1/chat/completions') {
        const userMsg = Array.isArray(parsed.messages)
          ? parsed.messages.find((m: any) => m.role === 'user')
          : null;
        const imagePart = Array.isArray(userMsg?.content)
          ? userMsg.content.find((p: any) => p.type === 'image_url')
          : null;
        const imgUrl = String(imagePart?.image_url?.url || '');

        let md = '';
        if (imgUrl.startsWith('data:image/png;base64,')) {
          md =
            '# 2026春季实验课表\n\n| 星期 | 节次 | 教室 |\n| --- | --- | --- |\n| 周三 | 第3-4节 | 逸夫楼B302 |\n\n主讲内容：量子计算导论实验操作规范。';
        } else if (imgUrl.startsWith('data:application/pdf;base64,') || imgUrl.startsWith('data:image/jpeg;base64,')) {
          md =
            '# 扫描红头文件纪要\n\n2026年度科研仪器共享开放基金申报截止时间为11月30日，请各院系按时汇总提交。';
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'mock-vlm-1',
            choices: [{ index: 0, message: { role: 'assistant', content: md } }]
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown mock endpoint' }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    mockServer.listen(0, '127.0.0.1', () => resolve());
    mockServer.once('error', reject);
  });
  const mockPort = (mockServer.address() as AddressInfo).port;
  const mockBaseNoV1 = `http://127.0.0.1:${mockPort}`;
  const mockBaseWithV1 = `${mockBaseNoV1}/v1`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teachcub-hybrid-kb-'));
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = await new Promise<ReturnType<typeof bundle.app.listen>>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });
  const port = (httpServer.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function api(p: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${p}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: setCookie };
  }

  async function uploadMultipart(kbId: string, cookie: string, fileName: string, buffer: Buffer, mime: string) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), fileName);
    const res = await fetch(`${base}/api/knowledge-bases/${encodeURIComponent(kbId)}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  try {
    // Login default admin
    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const adminCookie = login.cookie;

    // ------------------------------------------------------------------------
    // 1. Public Cloud Mode Embedding (with API Key) -> Auto Float32Array BLOB
    // ------------------------------------------------------------------------
    const cfgEmbCloud = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'embedding',
        enabled: true,
        providerName: 'CloudMock',
        baseUrl: mockBaseWithV1,
        model: 'BAAI/bge-m3',
        apiKey: 'sk-cloud-pub-key-01'
      }
    });
    assert.equal(cfgEmbCloud.status, 200);
    assert.equal(cfgEmbCloud.json.slots.embedding.enabled, true);
    assert.equal(cfgEmbCloud.json.slots.embedding.hasApiKey, true);

    const kb1Res = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '高校财务与安全制度库', scope: 'personal' }
    });
    assert.equal(kb1Res.status, 201);
    const kb1Id = kb1Res.json.knowledgeBase.id as string;

    // Upload unrelated distractor FIRST (proves semantic search isn't returning leading-chunk fallback)
    const upDistractor = await api(`/api/knowledge-bases/${kb1Id}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '实验室安全守则.md',
        content: '化学实验室危化品双人双锁管理，每日离岗前必须切断通风橱总闸并登记台账。'
      }
    });
    assert.equal(upDistractor.status, 201);

    // Upload target doc SECOND (zero character overlap with query "外地开会订酒店怎么报账？")
    const upTravel = await api(`/api/knowledge-bases/${kb1Id}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '差旅住宿报销标准.md',
        content: '教职工国内公务出差住宿费上限按副高以下每晚480元执行，须附电子普票与审批单。'
      }
    });
    assert.equal(upTravel.status, 201);

    // Verify SQLite kb_chunk_embeddings contains exact Float32Array little-endian BLOBs
    const embRows = bundle.appDb.db
      .prepare('SELECT chunk_id, file_id, model, dims, vector_blob FROM kb_chunk_embeddings WHERE kb_id = ?')
      .all(kb1Id) as Array<{
      chunk_id: string;
      file_id: string;
      model: string;
      dims: number;
      vector_blob: Uint8Array;
    }>;
    assert.equal(embRows.length, 2, 'Both uploaded docs must be automatically embedded into kb_chunk_embeddings');
    for (const row of embRows) {
      assert.equal(row.model, 'BAAI/bge-m3');
      assert.equal(row.dims, 8);
      assert.equal(row.vector_blob.byteLength, 32, '8 float32 dims must occupy exactly 32 bytes');
      const vec = decodeFloat32Blob(row.vector_blob, row.dims);
      assert.ok(vec && vec.length === 8);
    }
    const travelEmbRow = embRows.find((r) => r.file_id === upTravel.json.file.id)!;
    const travelVec = decodeFloat32Blob(travelEmbRow.vector_blob, 8)!;
    assert.ok(Math.abs(travelVec[0]! - 0.97) < 1e-4, 'Float32 little-endian roundtrip must match mock vector');

    // Verify Authorization header was attached in cloud API mode
    const cloudEmbCalls = recordedCalls.filter((c) => c.path === '/v1/embeddings');
    assert.ok(cloudEmbCalls.length >= 2);
    assert.equal(cloudEmbCalls[0]!.authorization, 'Bearer sk-cloud-pub-key-01');

    // Verify GET /api/knowledge-bases reports hybrid vector stats
    const kbListRes = await api('/api/knowledge-bases', { cookie: adminCookie });
    assert.equal(kbListRes.status, 200);
    const kb1Dto = kbListRes.json.knowledgeBases.find((k: any) => k.id === kb1Id);
    assert.ok(kb1Dto);
    assert.equal(kb1Dto.vectorChunkCount, 2);
    assert.equal(kb1Dto.totalChunkCount, 2);
    assert.equal(kb1Dto.vectorModel, 'BAAI/bge-m3');
    assert.equal(kb1Dto.hybridReady, true);

    // ------------------------------------------------------------------------
    // 2. Semantic Search Hits ZERO-Keyword-Overlap Target Document
    // ------------------------------------------------------------------------
    const zeroOverlapQuery = '外地开会订酒店怎么报账？';
    const semRes = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kb1Id], query: zeroOverlapQuery, topK: 3 }
    });
    assert.equal(semRes.status, 200);
    assert.ok(semRes.json.hits.length >= 1);
    assert.equal(
      semRes.json.hits[0].fileName,
      '差旅住宿报销标准.md',
      'Cosine vector search must rank zero-keyword-overlap semantic match #1 over earlier distractor'
    );
    assert.ok(semRes.json.hits[0].snippet.includes('每晚480元'));
    assert.equal(
      semRes.json.hits[0].retrievalMode,
      'vector',
      'Zero keyword overlap semantic match must report retrievalMode=vector'
    );

    // ------------------------------------------------------------------------
    // 3. Rerank Secondary Reordering + Keyless Campus Compute Box Mode (no /v1, empty apiKey)
    // ------------------------------------------------------------------------
    const kbRerankRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '培养方案精排验证库', scope: 'personal' }
    });
    const kbRerankId = kbRerankRes.json.knowledgeBase.id as string;

    await api(`/api/knowledge-bases/${kbRerankId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '培养方案总则.md',
        content: '培养方案总则：本科培养方案须明确培养方案目标、培养方案课程结构与培养方案学分分配。'
      }
    });
    await api(`/api/knowledge-bases/${kbRerankId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '培养方案补充细则.md',
        content: '培养方案补充说明（特别加权目标）：研究生跨学科选修学分上限为12分。'
      }
    });

    // Before enabling Rerank, doc with higher keyword match ranks #1
    const preRerankSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kbRerankId], query: '培养方案', topK: 2 }
    });
    assert.equal(preRerankSearch.status, 200);
    assert.equal(preRerankSearch.json.hits[0].fileName, '培养方案总则.md');
    assert.equal(preRerankSearch.json.hits[0].retrievalMode, 'hybrid');

    // Enable Rerank using keyless campus box mode (apiKey='' and baseUrl WITHOUT /v1)
    const cfgRerankBox = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'rerank',
        enabled: true,
        providerName: '校内算力盒子',
        baseUrl: mockBaseNoV1,
        model: 'bge-reranker-v2-m3',
        apiKey: ''
      }
    });
    assert.equal(cfgRerankBox.status, 200);
    assert.equal(cfgRerankBox.json.slots.rerank.enabled, true);
    assert.equal(cfgRerankBox.json.slots.rerank.hasApiKey, false);

    const rerankedSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kbRerankId], query: '培养方案', topK: 2 }
    });
    assert.equal(rerankedSearch.status, 200);
    assert.equal(
      rerankedSearch.json.hits[0].fileName,
      '培养方案补充细则.md',
      'Rerank must reorder candidates by relevance_score'
    );
    assert.equal(rerankedSearch.json.hits[0].retrievalMode, 'reranked');
    assert.equal(rerankedSearch.json.hits[0].score, 0.995);

    const rerankCalls = recordedCalls.filter((c) => c.path === '/v1/rerank');
    assert.ok(rerankCalls.length >= 1, 'Auto /v1 URL builder must hit /v1/rerank even when baseUrl omits /v1');
    assert.equal(
      rerankCalls[rerankCalls.length - 1]!.authorization,
      undefined,
      'Keyless compute box mode must NOT send Authorization header'
    );

    // Disable rerank so later assertions can inspect pure embedding/keyword modes cleanly
    await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { slot: 'rerank', enabled: false }
    });

    // ------------------------------------------------------------------------
    // 4. VLM Visual Extraction for Uploaded PNG Image + Scanned PDF (Keyless Box Mode)
    // ------------------------------------------------------------------------
    const cfgVlmBox = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'vlm',
        enabled: true,
        providerName: '校内视觉算力盒子',
        baseUrl: mockBaseNoV1,
        model: 'Qwen2.5-VL-7B-Instruct',
        apiKey: ''
      }
    });
    assert.equal(cfgVlmBox.status, 200);

    const pngUpload = await uploadMultipart(kb1Id, adminCookie, '课表截图.png', TINY_PNG_BUFFER, 'image/png');
    assert.equal(pngUpload.status, 201);
    assert.equal(pngUpload.json.file.fileType, '图片文档');
    assert.ok(pngUpload.json.file.chunkCount >= 1, 'VLM must extract text chunks from uploaded PNG');

    // Verify reading PNG file content returns VLM-extracted Markdown
    const pngContent = await api(`/api/knowledge-bases/${kb1Id}/files/${pngUpload.json.file.id}/content`, {
      cookie: adminCookie
    });
    assert.equal(pngContent.status, 200);
    assert.ok(pngContent.json.content.includes('逸夫楼B302'));

    // Verify searching extracted PNG text hits the image file
    const pngSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kb1Id], query: '逸夫楼B302 量子计算导论', topK: 3 }
    });
    assert.equal(pngSearch.status, 200);
    assert.ok(
      pngSearch.json.hits.some((h: any) => h.fileName === '课表截图.png' && h.snippet.includes('逸夫楼B302')),
      'Uploaded PNG parsed via VLM must be searchable'
    );

    // Also verify scanned PDF (<40 meaningful chars) triggers VLM extraction
    const pdfUpload = await uploadMultipart(
      kb1Id,
      adminCookie,
      '红头文件扫描件.pdf',
      MINIMAL_SCANNED_PDF_BUFFER,
      'application/pdf'
    );
    assert.equal(pdfUpload.status, 201);
    assert.ok(pdfUpload.json.file.chunkCount >= 1, 'Scanned PDF must invoke VLM and produce chunks');
    const pdfSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kb1Id], query: '科研仪器共享开放基金', topK: 3 }
    });
    assert.equal(pdfSearch.status, 200);
    assert.ok(
      pdfSearch.json.hits.some((h: any) => h.fileName === '红头文件扫描件.pdf' && h.snippet.includes('11月30日')),
      'Scanned PDF parsed via VLM must be searchable'
    );

    const vlmCalls = recordedCalls.filter((c) => c.path === '/v1/chat/completions');
    assert.ok(vlmCalls.length >= 2);
    assert.equal(vlmCalls[0]!.authorization, undefined, 'Keyless VLM box must omit Authorization header');

    // ------------------------------------------------------------------------
    // 5. Upload Before Embedding -> Rebuild Vectors -> Incremental Skip -> Edit/Delete Cleanup
    // ------------------------------------------------------------------------
    await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { slot: 'embedding', enabled: false }
    });

    const kbLegacyRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '存量补建向量库', scope: 'personal' }
    });
    assert.equal(kbLegacyRes.status, 201);
    const kbLegacyId = kbLegacyRes.json.knowledgeBase.id as string;

    const legacyDoc1 = await api(`/api/knowledge-bases/${kbLegacyId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '存量文档A.md',
        content: '教职工国内公务出差住宿费上限按副高以下每晚480元执行，须附电子普票与审批单。'
      }
    });
    const legacyDoc2 = await api(`/api/knowledge-bases/${kbLegacyId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '存量文档B.md',
        content: '化学实验室危化品双人双锁管理，每日离岗前必须切断通风橱总闸并登记台账。'
      }
    });
    assert.equal(legacyDoc1.status, 201);
    assert.equal(legacyDoc2.status, 201);

    // Before enabling embedding: 0 vectors
    const beforeEnableList = await api('/api/knowledge-bases', { cookie: adminCookie });
    const legacyBefore = beforeEnableList.json.knowledgeBases.find((k: any) => k.id === kbLegacyId);
    assert.equal(legacyBefore.vectorChunkCount, 0);
    assert.equal(legacyBefore.totalChunkCount, 2);
    assert.equal(legacyBefore.hybridReady, false);

    // Enable Embedding in keyless campus box mode (apiKey='', no /v1 suffix)
    const enableBoxEmb = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'embedding',
        enabled: true,
        providerName: '校内Ollama盒子',
        baseUrl: mockBaseNoV1,
        model: 'box-bge-m3',
        apiKey: ''
      }
    });
    assert.equal(enableBoxEmb.status, 200);
    assert.equal(enableBoxEmb.json.slots.embedding.hasApiKey, false);

    const embCallsBeforeRebuild = recordedCalls.filter((c) => c.path === '/v1/embeddings').length;
    const rebuild1 = await api(`/api/knowledge-bases/${kbLegacyId}/rebuild-vectors`, {
      method: 'POST',
      cookie: adminCookie,
      body: {}
    });
    assert.equal(rebuild1.status, 200);
    assert.equal(rebuild1.json.kbId, kbLegacyId);
    assert.equal(rebuild1.json.totalChunks, 2);
    assert.equal(rebuild1.json.embeddedChunks, 2);
    assert.equal(rebuild1.json.skippedChunks, 0);
    assert.equal(rebuild1.json.model, 'box-bge-m3');
    assert.ok(typeof rebuild1.json.durationMs === 'number' && rebuild1.json.durationMs >= 0);
    assert.ok(rebuild1.json.message.includes('box-bge-m3'));

    // Verify keyless embedding request had NO Authorization header
    const embCallsAfterRebuild = recordedCalls.filter((c) => c.path === '/v1/embeddings');
    assert.ok(embCallsAfterRebuild.length > embCallsBeforeRebuild);
    assert.equal(
      embCallsAfterRebuild[embCallsAfterRebuild.length - 1]!.authorization,
      undefined,
      'Keyless compute box embedding must not send Authorization header'
    );

    // Calling rebuild-vectors a second time skips already-vectorized chunks
    const rebuild2 = await api(`/api/knowledge-bases/${kbLegacyId}/rebuild-vectors`, {
      method: 'POST',
      cookie: adminCookie,
      body: {}
    });
    assert.equal(rebuild2.status, 200);
    assert.equal(rebuild2.json.embeddedChunks, 0);
    assert.equal(rebuild2.json.skippedChunks, 2);

    // Editing a file updates its embeddings cleanly, deleting cleans up kb_chunk_embeddings
    const editRes = await api(`/api/knowledge-bases/${kbLegacyId}/files/${legacyDoc1.json.file.id}/content`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { content: '更新后的差旅住宿费电子普票管理条款：支持电子发票直报。' }
    });
    assert.equal(editRes.status, 200);
    const delFileRes = await api(`/api/knowledge-bases/${kbLegacyId}/files/${legacyDoc2.json.file.id}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    assert.equal(delFileRes.status, 200);
    const remainingVecs = bundle.appDb.db
      .prepare('SELECT file_id FROM kb_chunk_embeddings WHERE kb_id = ?')
      .all(kbLegacyId) as Array<{ file_id: string }>;
    assert.equal(remainingVecs.length, 1);
    assert.equal(remainingVecs[0]!.file_id, legacyDoc1.json.file.id);

    // ------------------------------------------------------------------------
    // 6. Model Server Unreachable -> Graceful Degradation to Keyword Search (Zero 500s)
    // ------------------------------------------------------------------------
    const deadPort = await getClosedLocalPort();
    const deadBase = `http://127.0.0.1:${deadPort}/v1`;
    for (const slot of ['embedding', 'rerank', 'vlm'] as const) {
      const p = await api('/api/knowledge-bases/models', {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          slot,
          enabled: true,
          providerName: 'OfflineBox',
          baseUrl: deadBase,
          model: `offline-${slot}`,
          apiKey: ''
        }
      });
      assert.equal(p.status, 200);
    }

    const offlineDoc = await api(`/api/knowledge-bases/${kbLegacyId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '离线兜底制度.md',
        content: '离线兜底专属口令：校内算力断网时自动降级本地关键词检索绝不报错。'
      }
    });
    assert.equal(offlineDoc.status, 201, 'Upload must succeed without 500 when embedding server is unreachable');

    const offlinePng = await uploadMultipart(kbLegacyId, adminCookie, '离线截图.png', TINY_PNG_BUFFER, 'image/png');
    assert.equal(offlinePng.status, 201, 'PNG upload must degrade gracefully without 500 when VLM is unreachable');

    const offlineSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kbLegacyId], query: '离线兜底专属口令', topK: 3 }
    });
    assert.equal(offlineSearch.status, 200, 'Search must degrade gracefully without 500 when embedding/rerank unreachable');
    assert.ok(
      offlineSearch.json.hits.some(
        (h: any) => h.fileName === '离线兜底制度.md' && h.retrievalMode === 'keyword'
      ),
      'Offline fallback must still return local keyword hit with retrievalMode=keyword'
    );

    const offlineRebuild = await api(`/api/knowledge-bases/${kbLegacyId}/rebuild-vectors`, {
      method: 'POST',
      cookie: adminCookie,
      body: {}
    });
    assert.equal(offlineRebuild.status, 200, 'rebuild-vectors must return 200 with graceful message when model is offline');
    assert.equal(offlineRebuild.json.embeddedChunks, 0);

    // ------------------------------------------------------------------------
    // 7. Strict Multi-User Isolation on rebuild-vectors (404 / 403)
    // ------------------------------------------------------------------------
    const regUserB = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_iso_v10', password: 'password123', displayName: '隔离测试教师' }
    });
    assert.equal(regUserB.status, 201);
    const userBCookie = regUserB.cookie;

    // Personal KB of admin -> 404 for user B
    const crossPersonalRebuild = await api(`/api/knowledge-bases/${kb1Id}/rebuild-vectors`, {
      method: 'POST',
      cookie: userBCookie,
      body: {}
    });
    assert.ok(
      crossPersonalRebuild.status === 404 || crossPersonalRebuild.status === 403,
      `Expected 404/403 for cross-user personal KB rebuild, got ${crossPersonalRebuild.status}`
    );

    // Shared KB owned by admin -> 403 for non-admin user B
    const sharedKbRes = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '学院共享制度库', scope: 'shared' }
    });
    assert.equal(sharedKbRes.status, 201);
    const sharedKbId = sharedKbRes.json.knowledgeBase.id as string;

    const crossSharedRebuild = await api(`/api/knowledge-bases/${sharedKbId}/rebuild-vectors`, {
      method: 'POST',
      cookie: userBCookie,
      body: {}
    });
    assert.equal(crossSharedRebuild.status, 403, 'Non-admin user must get 403 when rebuilding another user shared KB');

    // Built-in Official Guide KB -> non-admin user with own Embedding model CAN rebuild vectors (v0.11.3)
    const listUserBKbs = await api('/api/knowledge-bases', { cookie: userBCookie });
    const officialKb = (listUserBKbs.json.knowledgeBases as Array<{ id: string; isOfficial?: boolean }>).find(
      (k) => k.isOfficial
    );
    assert.ok(officialKb, 'Official guide KB should exist');
    await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: userBCookie,
      body: {
        slot: 'embedding',
        enabled: true,
        providerName: 'Mock Cloud',
        baseUrl: mockBaseNoV1,
        model: 'BAAI/bge-m3',
        apiKey: 'sk-userb-test'
      }
    });
    const officialRebuild = await api(`/api/knowledge-bases/${officialKb!.id}/rebuild-vectors`, {
      method: 'POST',
      cookie: userBCookie,
      body: {}
    });
    assert.equal(officialRebuild.status, 200, 'Logged-in user must be able to rebuild vectors for built-in Official Guide KB');

    // Protected host WeKnora private KB ID -> strictly blocked (404)
    const protectedRebuild = await api(
      '/api/knowledge-bases/7d30f2c8-e61c-49de-bbc2-a9fb2f2e6a46/rebuild-vectors',
      {
        method: 'POST',
        cookie: adminCookie,
        body: {}
      }
    );
    assert.equal(protectedRebuild.status, 404, 'Protected host KB ID must never be accessible');
  } finally {
    httpServer.close();
    mockServer.close();
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
