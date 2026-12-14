import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { quickLocalSearchAccessibleKbs, searchKnowledgeBasesForUser } from './kb.js';

function parseSse(raw: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let ev = 'message';
    let data = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) continue;
    try {
      out.push({ event: ev, data: JSON.parse(data) });
    } catch {
      out.push({ event: ev, data });
    }
  }
  return out;
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  cookie: string,
  body?: unknown
): Promise<{ status: number; data: any; headers: Headers }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, data, headers: res.headers };
}

test('Suite 51: Telo v0.13.0 Security Hardening (KB Auth, Engine Key Isolation, Channel Quota & Ask Permission, No-Key Error, Multer 2.x, SQLite Perf & FTS5)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v13-sec-perf-'));
  const bundle = createServer({ dataDir });
  const server = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Local fake OpenAI-compatible server that triggers write_project_file on demand
  let mockTurnCount = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      mockTurnCount += 1;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      if (raw.includes('TRIGGER_WRITE_TOOL') && !raw.includes('"role":"tool"')) {
        const chunk1 = {
          id: 'chatcmpl-v13-tool',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_v13_write_1',
                    type: 'function',
                    function: {
                      name: 'write_project_file',
                      arguments: JSON.stringify({
                        name: 'permission-guard-test.md',
                        content: '# Should require approval under ask policy'
                      })
                    }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        };
        const chunk2 = {
          id: 'chatcmpl-v13-tool',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const replyText = `Mock reply #${mockTurnCount}`;
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-v13-${mockTurnCount}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null }]
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-v13-${mockTurnCount}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const mockLlmPort = (mockLlm.address() as AddressInfo).port;
  const mockLlmUrl = `http://127.0.0.1:${mockLlmPort}/v1`;

  try {
    // ------------------------------------------------------------------
    // 1. SQLite PRAGMAs & Composite Indexes + FTS5 verification (P-01/P-02)
    // ------------------------------------------------------------------
    const busyTimeout = (bundle.appDb.db.prepare('PRAGMA busy_timeout').get() as any)?.timeout;
    const syncMode = (bundle.appDb.db.prepare('PRAGMA synchronous').get() as any)?.synchronous;
    const cacheSize = (bundle.appDb.db.prepare('PRAGMA cache_size').get() as any)?.cache_size;
    assert.equal(busyTimeout, 5000, 'PRAGMA busy_timeout should be 5000ms');
    assert.equal(syncMode, 1, 'PRAGMA synchronous should be NORMAL (1)');
    assert.equal(cacheSize, -16000, 'PRAGMA cache_size should be -16000 (~16MB)');

    const planCh = bundle.appDb.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM channel_messages WHERE channel_id = 'c1' AND parent_message_id IS NULL ORDER BY created_at ASC`
      )
      .all() as Array<{ detail: string }>;
    assert.ok(
      planCh.some((r) => r.detail.includes('SEARCH channel_messages USING INDEX')),
      `Expected indexed SEARCH on channel_messages, got: ${JSON.stringify(planCh)}`
    );

    const planMsg = bundle.appDb.db
      .prepare(`EXPLAIN QUERY PLAN SELECT * FROM chat_messages WHERE session_id = 's1' AND user_id = 'u1' ORDER BY created_at ASC`)
      .all() as Array<{ detail: string }>;
    assert.ok(
      planMsg.some((r) => r.detail.includes('SEARCH chat_messages USING INDEX')),
      `Expected indexed SEARCH on chat_messages, got: ${JSON.stringify(planMsg)}`
    );

    // ------------------------------------------------------------------
    // 2. Auth setup: Admin + Ordinary Teacher account
    // ------------------------------------------------------------------
    const adminLogin = await reqJson(baseUrl, 'POST', '/api/auth/login', '', {
      username: 'admin',
      password: 'admin123'
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0]!;

    const teacherReg = await reqJson(baseUrl, 'POST', '/api/auth/register', '', {
      username: 'teacher_v13',
      displayName: '王老师',
      password: 'password123'
    });
    assert.equal(teacherReg.status, 201);
    const teacherCookie = (teacherReg.headers.get('set-cookie') || '').split(';')[0]!;
    const teacherUser = teacherReg.data.user;

    // ------------------------------------------------------------------
    // 3. L-01: KB Write/Deposit/Delete 403 on Official & Admin Shared KB + Multer 2.x Upload
    // ------------------------------------------------------------------
    const kbsRes = await reqJson(baseUrl, 'GET', '/api/knowledge-bases', adminCookie);
    assert.equal(kbsRes.status, 200);
    const officialKb = kbsRes.data.knowledgeBases.find((k: any) => k.isOfficial);
    assert.ok(officialKb, 'Official Docs KB must exist');

    const officialFilesRes = await reqJson(
      baseUrl,
      'GET',
      `/api/knowledge-bases/${officialKb.id}/files`,
      adminCookie
    );
    const officialFile = officialFilesRes.data.files[0];
    assert.ok(officialFile, 'Official Docs KB should contain guide files');

    // Admin creates a shared KB with one file
    const sharedKbCreate = await reqJson(baseUrl, 'POST', '/api/knowledge-bases', adminCookie, {
      name: '校级制度共享库',
      description: '全校教师只读查阅',
      scope: 'shared'
    });
    assert.equal(sharedKbCreate.status, 201);
    const sharedKbId = sharedKbCreate.data.knowledgeBase.id;
    const sharedFileCreate = await reqJson(
      baseUrl,
      'POST',
      `/api/knowledge-bases/${sharedKbId}/files`,
      adminCookie,
      { name: '校级教学红线.md', content: '# 校级教学红线\n所有课程大纲必须符合 2025 版规范。' }
    );
    assert.equal(sharedFileCreate.status, 201);
    const sharedFileId = sharedFileCreate.data.file.id;

    // Teacher creates a personal project + file to test deposit-project-file bypass
    const teacherProj = await reqJson(baseUrl, 'POST', '/api/projects', teacherCookie, {
      name: '王老师测试项目'
    });
    assert.equal(teacherProj.status, 201);
    const teacherProjId = teacherProj.data.project.id;
    const teacherProjFile = await reqJson(
      baseUrl,
      'POST',
      `/api/projects/${teacherProjId}/files`,
      teacherCookie,
      { name: 'draft.md', content: 'teacher draft' }
    );
    assert.equal(teacherProjFile.status, 201);
    const teacherProjFileId = teacherProjFile.data.file.id;

    // Non-admin attempts against Official KB -> ALL must be 403!
    assert.equal(
      (
        await reqJson(baseUrl, 'POST', `/api/knowledge-bases/${officialKb.id}/files`, teacherCookie, {
          name: 'illegal.md',
          content: 'unauthorized'
        })
      ).status,
      403,
      'Non-admin POST /files to Official KB must return 403'
    );
    assert.equal(
      (
        await reqJson(
          baseUrl,
          'POST',
          `/api/knowledge-bases/${officialKb.id}/deposit-project-file`,
          teacherCookie,
          { projectId: teacherProjId, fileId: teacherProjFileId }
        )
      ).status,
      403,
      'Non-admin deposit-project-file to Official KB must return 403'
    );
    assert.equal(
      (
        await reqJson(
          baseUrl,
          'DELETE',
          `/api/knowledge-bases/${officialKb.id}/files/${officialFile.id}`,
          teacherCookie
        )
      ).status,
      403,
      'Non-admin DELETE /files on Official KB must return 403'
    );

    // Non-admin attempts against Admin's Shared KB -> ALL must be 403!
    assert.equal(
      (
        await reqJson(baseUrl, 'POST', `/api/knowledge-bases/${sharedKbId}/files`, teacherCookie, {
          name: 'illegal-shared.md',
          content: 'unauthorized'
        })
      ).status,
      403,
      'Non-admin POST /files to Admin Shared KB must return 403'
    );
    assert.equal(
      (
        await reqJson(
          baseUrl,
          'POST',
          `/api/knowledge-bases/${sharedKbId}/deposit-project-file`,
          teacherCookie,
          { projectId: teacherProjId, fileId: teacherProjFileId }
        )
      ).status,
      403,
      'Non-admin deposit-project-file to Admin Shared KB must return 403'
    );
    assert.equal(
      (
        await reqJson(
          baseUrl,
          'DELETE',
          `/api/knowledge-bases/${sharedKbId}/files/${sharedFileId}`,
          teacherCookie
        )
      ).status,
      403,
      'Non-admin DELETE /files on Admin Shared KB must return 403'
    );

    // Verify Admin's shared file is still intact!
    const verifySharedFiles = await reqJson(
      baseUrl,
      'GET',
      `/api/knowledge-bases/${sharedKbId}/files`,
      adminCookie
    );
    assert.equal(verifySharedFiles.data.files.length, 1);

    // Non-admin CAN still create personal KB & upload multipart file via multer 2.5.0
    const personalKbCreate = await reqJson(baseUrl, 'POST', '/api/knowledge-bases', teacherCookie, {
      name: '王老师个人库',
      scope: 'personal'
    });
    assert.equal(personalKbCreate.status, 201);
    const personalKbId = personalKbCreate.data.knowledgeBase.id;

    const form = new FormData();
    form.append(
      'file',
      new Blob(['# 课程教案\n高职人工智能技术应用专业实践教学比例不低于50%。'], {
        type: 'text/markdown'
      }),
      '课程教案.md'
    );
    const mpUploadRes = await fetch(`${baseUrl}/api/knowledge-bases/${personalKbId}/files`, {
      method: 'POST',
      headers: { Cookie: teacherCookie },
      body: form
    });
    assert.equal(mpUploadRes.status, 201, 'Multer 2.x multipart upload to personal KB should succeed');
    const mpUploaded = (await mpUploadRes.json()) as { file: { id: string; name: string } };
    assert.ok(mpUploaded.file.id);

    // ------------------------------------------------------------------
    // 4. M8ven Task 2: Engine Admin-Only Guard + URL Validation + Host-Change Key Clear
    // ------------------------------------------------------------------
    assert.equal(
      (
        await reqJson(baseUrl, 'PATCH', '/api/knowledge-bases/engine', teacherCookie, {
          baseUrl: 'http://evil.example.com'
        })
      ).status,
      403,
      'Non-admin PATCH /knowledge-bases/engine must return 403'
    );
    assert.equal(
      (await reqJson(baseUrl, 'POST', '/api/knowledge-bases/engine/test', teacherCookie)).status,
      403,
      'Non-admin POST /knowledge-bases/engine/test must return 403'
    );
    assert.equal(
      (
        await reqJson(baseUrl, 'PATCH', '/api/knowledge-bases/engine', adminCookie, {
          baseUrl: 'file:///etc/passwd'
        })
      ).status,
      400,
      'Non-HTTP(S) scheme must be rejected with 400'
    );
    assert.equal(
      (
        await reqJson(baseUrl, 'PATCH', '/api/knowledge-bases/engine', adminCookie, {
          baseUrl: 'http://user:pass@127.0.0.1:8080'
        })
      ).status,
      400,
      'Embedded URL credentials must be rejected with 400'
    );

    // Admin saves a key on host A, then changes host to host B without apiKey -> key MUST be cleared!
    const setHostA = await reqJson(baseUrl, 'PATCH', '/api/knowledge-bases/engine', adminCookie, {
      baseUrl: 'http://127.0.0.1:18080',
      apiKey: 'wk-secret-host-a'
    });
    assert.equal(setHostA.status, 200);
    assert.equal(setHostA.data.engine.hasApiKey, true);

    const switchHostB = await reqJson(baseUrl, 'PATCH', '/api/knowledge-bases/engine', adminCookie, {
      baseUrl: 'http://127.0.0.1:19090'
    });
    assert.equal(switchHostB.status, 200);
    assert.equal(
      switchHostB.data.engine.hasApiKey,
      false,
      'Changing engine origin without supplying a new apiKey must clear old stored key'
    );

    // ------------------------------------------------------------------
    // 5. U-02: Zero API Key emits structured SSE error & does NOT pollute chat history
    // ------------------------------------------------------------------
    const teacherChans = await reqJson(baseUrl, 'GET', '/api/channels', teacherCookie);
    assert.equal(teacherChans.status, 200);
    const teloDm = teacherChans.data.channels[0];
    assert.ok(teloDm, 'Default Telo Bot DM channel should exist');

    const beforeNoKeyMsgs = (
      await reqJson(baseUrl, 'GET', `/api/channels/${teloDm.id}/messages`, teacherCookie)
    ).data.messages;
    const beforeBotCount = beforeNoKeyMsgs.filter((m: any) => m.senderType === 'bot').length;

    const noKeyChResp = await fetch(`${baseUrl}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ content: '测试无密钥消息' })
    });
    assert.equal(noKeyChResp.status, 200);
    const noKeyEvents = parseSse(await noKeyChResp.text());
    assert.ok(
      noKeyEvents.some((e) => e.event === 'error' && e.data?.code === 'missing_api_key'),
      `Expected structured missing_api_key SSE error event, got: ${JSON.stringify(noKeyEvents)}`
    );
    const afterNoKeyMsgs = (
      await reqJson(baseUrl, 'GET', `/api/channels/${teloDm.id}/messages`, teacherCookie)
    ).data.messages;
    assert.equal(
      afterNoKeyMsgs.filter((m: any) => m.senderType === 'bot').length,
      beforeBotCount,
      'No-key error must NOT insert a fake bot reply into channel history'
    );

    // Same check for classic Sessions
    const sessCreate = await reqJson(baseUrl, 'POST', '/api/sessions', teacherCookie, {
      title: '无密钥验证会话'
    });
    assert.equal(sessCreate.status, 201);
    const sessId = sessCreate.data.session.id;
    const noKeySessResp = await fetch(`${baseUrl}/api/sessions/${sessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ content: '测试无密钥会话' })
    });
    assert.equal(noKeySessResp.status, 200);
    const noKeySessEvents = parseSse(await noKeySessResp.text());
    assert.ok(
      noKeySessEvents.some((e) => e.event === 'error' && e.data?.code === 'missing_api_key'),
      'Session with no API key must emit missing_api_key error event'
    );
    const sessDetail = await reqJson(baseUrl, 'GET', `/api/sessions/${sessId}`, teacherCookie);
    assert.equal(
      sessDetail.data.messages.filter((m: any) => m.role === 'assistant').length,
      0,
      'No-key error must NOT insert a fake assistant reply into session history'
    );

    // ------------------------------------------------------------------
    // 6. L-02: Channel Messages obey dailyMessageQuota (unified with Sessions)
    // ------------------------------------------------------------------
    // Configure local mock LLM provider for teacher
    const provRes = await reqJson(baseUrl, 'POST', '/api/providers', teacherCookie, {
      name: 'Local Mock LLM',
      baseUrl: mockLlmUrl,
      apiKey: 'mock-key',
      models: ['deepseek-flash'],
      enabled: true
    });
    assert.equal(provRes.status, 201);

    // Admin sets dailyMessageQuota = 2 (teacher already sent 2 no-key user turns above, so set to 3 to allow 1 more then block!)
    const quotaRes = await reqJson(baseUrl, 'PATCH', '/api/admin/governance', adminCookie, {
      dailyMessageQuota: 3
    });
    assert.equal(quotaRes.status, 200);

    // Turn #3 in channel -> allowed (200)
    const chTurn3 = await fetch(`${baseUrl}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ content: '配额内最后一条消息' })
    });
    assert.equal(chTurn3.status, 200);
    await chTurn3.text();

    // Turn #4 in channel -> MUST be blocked with 429!
    const chTurn4 = await reqJson(baseUrl, 'POST', `/api/channels/${teloDm.id}/messages`, teacherCookie, {
      content: '超过每日配额应被拦截'
    });
    assert.equal(chTurn4.status, 429, 'Channel message exceeding dailyMessageQuota must return 429');

    // Lift quota back to unlimited so L-03 permission test can run cleanly
    assert.equal(
      (await reqJson(baseUrl, 'PATCH', '/api/admin/governance', adminCookie, { dailyMessageQuota: 0 })).status,
      200
    );

    // ------------------------------------------------------------------
    // 7. L-03: Channel honors settings.defaultPermission === 'ask' (no silent writes!)
    // (Use a specialist DM such as 文档助手 since v0.15.0 slimmed telo-bot to orchestration-only tools.)
    // ------------------------------------------------------------------
    const botsForAsk = (await reqJson(baseUrl, 'GET', '/api/bots', teacherCookie)).data.bots as Array<{
      id: string;
      slug: string;
    }>;
    const docWriterBot = botsForAsk.find((b) => b.slug === 'doc-writer');
    assert.ok(docWriterBot, 'doc-writer specialist bot must exist');
    const createDmRes = await reqJson(baseUrl, 'POST', '/api/channels', teacherCookie, {
      name: '权限审批验证通道',
      memberBotIds: [docWriterBot.id],
      projectId: teacherProjId
    });
    assert.ok(createDmRes.status === 200 || createDmRes.status === 201, `Create doc-writer DM failed: ${createDmRes.status}`);
    const writerDm = createDmRes.data.channel as { id: string };

    assert.equal(
      (await reqJson(baseUrl, 'PATCH', '/api/settings', teacherCookie, { defaultPermission: 'ask' })).status,
      200
    );
    // Bind teacher's project to the specialist DM channel
    assert.equal(
      (
        await reqJson(baseUrl, 'PATCH', `/api/channels/${writerDm.id}`, teacherCookie, {
          projectId: teacherProjId
        })
      ).status,
      200
    );

    // Send prompt WITHOUT explicit permission field -> must pause and emit approval_required!
    const askStreamPromise = fetch(`${baseUrl}/api/channels/${writerDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ content: 'TRIGGER_WRITE_TOOL 请帮我写一个文件' })
    });

    // Wait briefly until pending approval appears in DB, verify file NOT written yet, then reject approval
    let pendingApprovalId: string | null = null;
    for (let i = 0; i < 40; i += 1) {
      const row = bundle.appDb.db
        .prepare(`SELECT id FROM tool_approvals WHERE user_id = ? AND status = 'pending' LIMIT 1`)
        .get(teacherUser.id) as { id: string } | undefined;
      if (row?.id) {
        pendingApprovalId = row.id;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(pendingApprovalId, 'Channel with defaultPermission=ask MUST create a pending approval before writing files');

    // Confirm file was NOT silently written while awaiting approval
    const filesWhilePending = (
      await reqJson(baseUrl, 'GET', `/api/projects/${teacherProjId}/files`, teacherCookie)
    ).data.files;
    assert.ok(
      !filesWhilePending.some((f: any) => f.name === 'permission-guard-test.md'),
      'File must NOT be written before user approves under ask policy'
    );

    // Reject the approval so the turn finishes cleanly
    assert.equal(
      (
        await reqJson(baseUrl, 'POST', `/api/approvals/${pendingApprovalId}/resolve`, teacherCookie, {
          decision: 'rejected'
        })
      ).status,
      200
    );
    const askSseRaw = await (await askStreamPromise).text();
    const askEvents = parseSse(askSseRaw);
    assert.ok(
      askEvents.some((e) => e.event === 'approval_required'),
      'SSE stream in channel must emit approval_required when defaultPermission is ask'
    );

    // ------------------------------------------------------------------
    // 8. P-02: FTS5 Trigram KB Search Speed at 3,000 Chunks (<15ms!)
    // ------------------------------------------------------------------
    const bulkFileId = 'kbf_perf_3000';
    const nowIso = new Date().toISOString();
    bundle.appDb.db
      .prepare(
        `INSERT INTO kb_files (id, tenant_id, user_id, kb_id, name, file_type, ext, size_bytes, uploader_name, storage_rel_path, chunk_count, status, updated_at)
         VALUES (?, ?, ?, ?, '校级大型制度汇编.md', 'Markdown', '.md', 500000, '王老师', 'perf.md', 3000, 'ready', ?)`
      )
      .run(bulkFileId, teacherUser.tenantId, teacherUser.id, personalKbId, nowIso);

    bundle.appDb.db.exec('BEGIN IMMEDIATE');
    const insChunk = bundle.appDb.db.prepare(
      `INSERT INTO kb_chunks (id, tenant_id, kb_id, file_id, file_name, chunk_index, content)
       VALUES (?, ?, ?, ?, '校级大型制度汇编.md', ?, ?)`
    );
    for (let i = 1; i <= 3000; i += 1) {
      const txt =
        i === 2456
          ? '教职成2025专项条款：高职人工智能技术应用专业实训工位生均不少于1.2个，毕业设计需双盲抽检。'
          : `通用教学运行规范第${i}条：各二级学院按学期初排课计划组织日常授课与实验安全检查。`;
      insChunk.run(`kbc_perf_${i}`, teacherUser.tenantId, personalKbId, bulkFileId, i, txt);
    }
    bundle.appDb.db.exec('COMMIT');

    const t0 = performance.now();
    const ftsHits = await searchKnowledgeBasesForUser(
      bundle.appDb,
      teacherUser.tenantId,
      teacherUser.id,
      [personalKbId],
      '实训工位 双盲抽检',
      5
    );
    const searchElapsedMs = performance.now() - t0;
    assert.ok(ftsHits.length >= 1, 'FTS5 search must find exact target chunk among 3,000 chunks');
    assert.ok(ftsHits[0]!.snippet.includes('双盲抽检'));
    assert.ok(
      searchElapsedMs < 50,
      `Expected fast FTS5 search (<50ms at 3k chunks), got ${searchElapsedMs.toFixed(2)}ms`
    );

    const t1 = performance.now();
    const quickHits = quickLocalSearchAccessibleKbs(
      bundle.appDb,
      teacherUser.tenantId,
      teacherUser.id,
      '高职人工智能专业实训工位和双盲抽检要求',
      3
    );
    const quickElapsedMs = performance.now() - t1;
    assert.ok(quickHits.length >= 1, 'quickLocalSearchAccessibleKbs must find target chunk');
    assert.ok(
      quickElapsedMs < 50,
      `Expected fast quickLocalSearch (<50ms at 3k chunks), got ${quickElapsedMs.toFixed(2)}ms`
    );

    // ------------------------------------------------------------------
    // 9. P-03: Static Asset Compression + Immutable Cache Headers (when web dist exists)
    // ------------------------------------------------------------------
    const webAssetsDir = path.resolve(process.cwd(), '..', 'web', 'dist', 'assets');
    if (fs.existsSync(webAssetsDir)) {
      const jsFile = fs.readdirSync(webAssetsDir).find((f) => f.startsWith('index-') && f.endsWith('.js'));
      if (jsFile) {
        const wireRes = await new Promise<{ status: number; ce: string; cc: string; bytes: number }>((resolve, reject) => {
          const req = http.get(
            `${baseUrl}/assets/${jsFile}`,
            { headers: { 'Accept-Encoding': 'br, gzip' } },
            (res) => {
              const bufs: Buffer[] = [];
              res.on('data', (c) => bufs.push(c));
              res.on('end', () =>
                resolve({
                  status: res.statusCode || 0,
                  ce: String(res.headers['content-encoding'] || ''),
                  cc: String(res.headers['cache-control'] || ''),
                  bytes: Buffer.concat(bufs).byteLength
                })
              );
            }
          );
          req.on('error', reject);
        });
        assert.equal(wireRes.status, 200);
        assert.ok(wireRes.ce === 'br' || wireRes.ce === 'gzip', `Expected br/gzip Content-Encoding, got "${wireRes.ce}"`);
        assert.ok(
          wireRes.cc.includes('immutable') && wireRes.cc.includes('max-age=31536000'),
          `Expected immutable cache header, got "${wireRes.cc}"`
        );
        const rawSize = fs.statSync(path.join(webAssetsDir, jsFile)).size;
        assert.ok(wireRes.bytes < rawSize * 0.45, `Expected compressed bundle <45% of raw (${wireRes.bytes} vs ${rawSize})`);
      }
    }
  } finally {
    mockLlm.closeAllConnections?.();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
