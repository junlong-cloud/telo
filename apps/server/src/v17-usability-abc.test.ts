import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';
import { initDatabase } from './db.js';
import { getUserSettings } from './settings.js';
import { buildProDocxBuffer, buildProXlsxBuffer, patchDocxSectionBuffer, patchXlsxCellsBuffer } from './office-engine.js';
import { buildPptxBuffer, parsePptxBuffer } from './pptx-studio.js';
import { extractDocxStructuredPreview, extractDocxText, extractSpreadsheetFullPreview } from './doc-extract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

function parseSseText(raw: string): Array<{ id?: string; event: string; data: any }> {
  const events: Array<{ id?: string; event: string; data: any }> = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    let id: string | undefined;
    let event = '';
    let dataStr = '';
    for (const line of lines) {
      if (line.startsWith('id:')) id = line.slice(3).trim();
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
    }
    if (!event) continue;
    let data: any = dataStr;
    try {
      data = JSON.parse(dataStr);
    } catch {
      // keep raw
    }
    events.push({ id, event, data });
  }
  return events;
}

function extractCookiesFromResponse(resp: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const headersObj = resp.headers as unknown as { getSetCookie?: () => string[] };
  const list = typeof headersObj.getSetCookie === 'function'
    ? headersObj.getSetCookie()
    : (resp.headers.get('set-cookie') || '').split(/,(?=\s*[a-zA-Z0-9_-]+=)/);
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq > 0) {
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (v) out[k] = v;
      else delete out[k];
    }
  }
  return out;
}

function formatCookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function makeOpenAiSseChunks(opts: {
  text?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}): string {
  const lines: string[] = [];
  const calls = opts.toolCalls || (opts.toolCall ? [opts.toolCall] : []);
  if (calls.length > 0) {
    for (let i = 0; i < calls.length; i++) {
      const tc = calls[i]!;
      lines.push(
        `data: ${JSON.stringify({
          id: `chatcmpl-${tc.id}`,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: 'mock-upstream',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {
                    index: i,
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })}\n\n`
      );
    }
    lines.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-end',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'mock-upstream',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 }
      })}\n\n`
    );
  } else {
    lines.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-txt',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'mock-upstream',
        choices: [{ index: 0, delta: { role: 'assistant', content: opts.text || '已完成。' }, finish_reason: null }]
      })}\n\n`
    );
    lines.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-txt-end',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'mock-upstream',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 }
      })}\n\n`
    );
  }
  lines.push('data: [DONE]\n\n');
  return lines.join('');
}

test('Suite 55.1 (Module A): Desktop auto-login, accept-edits migration, session approval memory & attachment auto-sync', async () => {
  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-moda-'));

  // 1. Verify one-time legacy migration from 'ask' -> 'accept-edits' while preserving manual switch back to 'ask'
  {
    const db1 = initDatabase({ dataDir: tmpDir, repoRoot });
    const adminRow = db1.db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string };
    assert.equal(getUserSettings(db1, adminRow.id).defaultPermission, 'accept-edits', 'New DB defaultPermission must be accept-edits');
    assert.equal(getUserSettings(db1, adminRow.id).desktopCloseToTray, true, 'New DB desktopCloseToTray must default to true');

    // Simulate an old v0.16 DB row with defaultPermission='ask' and without the v017 migration flag
    db1.db.prepare("DELETE FROM schema_flags WHERE flag = 'v017_default_accept_edits'").run();
    db1.db
      .prepare('UPDATE user_settings SET settings_json = ? WHERE user_id = ?')
      .run(JSON.stringify({ defaultPermission: 'ask', defaultMode: 'agent' }), adminRow.id);
    db1.close();

    const db2 = initDatabase({ dataDir: tmpDir, repoRoot });
    assert.equal(
      getUserSettings(db2, adminRow.id).defaultPermission,
      'accept-edits',
      'Upgraded legacy DB with ask must migrate once to accept-edits'
    );
    // Now user explicitly switches back to 'ask'
    db2.db
      .prepare('UPDATE user_settings SET settings_json = ? WHERE user_id = ?')
      .run(JSON.stringify({ defaultPermission: 'ask', defaultMode: 'agent' }), adminRow.id);
    db2.close();

    const db3 = initDatabase({ dataDir: tmpDir, repoRoot });
    assert.equal(
      getUserSettings(db3, adminRow.id).defaultPermission,
      'ask',
      'Re-opening DB after user manually switches back to ask must preserve ask'
    );
    db3.close();
  }

  // 2. Desktop local auto-login + logout persistence + desktop-local-login re-entry + attachment project sync
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-moda-srv-'));
  process.env.TELO_RUNTIME_TARGET = 'desktop';
  const bundle = createServer({ dataDir: appDir, repoRoot });
  const server = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const jar: Record<string, string> = {};

    // First call to /api/auth/me in desktop loopback auto-logs in!
    const me1 = await fetch(`${base}/api/auth/me`);
    assert.equal(me1.status, 200);
    Object.assign(jar, extractCookiesFromResponse(me1));
    const me1Json = (await me1.json()) as any;
    assert.ok(me1Json.user && me1Json.user.username === 'admin', 'Desktop loopback /api/auth/me must auto-login default local account');
    assert.equal(me1Json.autoLoggedIn, true);
    assert.equal(me1Json.authModes?.desktopLocalAutoLogin, true);
    assert.ok(jar.teachcub_session, 'Must issue teachcub_session cookie');

    // Explicit logout sets manual logout flag so refresh stays on login screen
    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: formatCookieHeader(jar) }
    });
    assert.equal(logoutRes.status, 200);
    delete jar.teachcub_session;
    Object.assign(jar, extractCookiesFromResponse(logoutRes));

    const meAfterLogout = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: formatCookieHeader(jar) }
    });
    const meAfterLogoutJson = (await meAfterLogout.json()) as any;
    assert.equal(meAfterLogoutJson.user, null, 'After explicit logout, desktop must NOT auto-login again');
    assert.equal(meAfterLogoutJson.authModes?.desktopLocalAutoLogin, true);

    // One-click desktop-local-login re-enters cleanly
    const reloginRes = await fetch(`${base}/api/auth/desktop-local-login`, {
      method: 'POST',
      headers: { Cookie: formatCookieHeader(jar) }
    });
    assert.equal(reloginRes.status, 200);
    delete jar.telo_manual_logout;
    Object.assign(jar, extractCookiesFromResponse(reloginRes));
    const reloginJson = (await reloginRes.json()) as any;
    assert.equal(reloginJson.user?.username, 'admin');

    const cookieHeader = formatCookieHeader(jar);

    // 3. Upload Excel attachment into unbound Telo Bot DM -> auto-syncs into Telo Bot default workspace!
    const chRes = await fetch(`${base}/api/channels`, { headers: { Cookie: cookieHeader } });
    const chJson = (await chRes.json()) as { channels: Array<{ id: string; name: string; projectId: string | null }> };
    const teloDm = chJson.channels.find((c) => c.name === 'Telo Bot')!;
    assert.ok(teloDm, 'Telo Bot DM must exist');

    const xlsxBuf = await buildProXlsxBuffer({
      title: '部门预算汇总',
      sheets: [{ name: '明细表', headers: ['项目', '金额'], rows: [['设备', 100], ['差旅', 200]] }]
    });
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(xlsxBuf)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '预算原表.xlsx');
    fd.append('channelId', teloDm.id);
    const upRes = await fetch(`${base}/api/attachments/upload`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: fd
    });
    assert.equal(upRes.status, 201);
    const upJson = (await upRes.json()) as { attachment: any };
    assert.ok(upJson.attachment.syncedProjectId, 'Attachment uploaded to DM must auto-sync into a project workspace');
    assert.equal(upJson.attachment.syncedFileName, '预算原表.xlsx');

    const pfRes = await fetch(`${base}/api/projects/${upJson.attachment.syncedProjectId}/files`, {
      headers: { Cookie: cookieHeader }
    });
    const pfJson = (await pfRes.json()) as { files: Array<{ name: string }> };
    assert.ok(
      pfJson.files.some((f) => f.name === '预算原表.xlsx'),
      'Synced attachment must appear in project_files immediately'
    );

    // 4. Session-remembered approval: under explicit permission='ask', clicking rememberForSession=true skips 2nd prompt
    const mockProv = await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock 测试模型',
        baseUrl: 'mock://telo-v17-moda',
        apiKey: 'mock-key',
        models: ['mock-pi-v1'],
        isDefault: true
      })
    });
    assert.equal(mockProv.status, 201);

    const sessRes = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: upJson.attachment.syncedProjectId,
        mode: 'agent',
        permission: 'ask',
        model: 'mock-pi-v1'
      })
    });
    const sessId = ((await sessRes.json()) as { session: { id: string } }).session.id;

    // Trigger 1st write approval and resolve with rememberForSession: true
    const run1Promise = fetch(`${base}/api/sessions/${sessId}/messages`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '帮我创建文件 审批记忆测试1.md' })
    }).then(async (r) => {
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let approvalSeen = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (const ev of parseSseText(buf)) {
          if (ev.event === 'approval_required' && !approvalSeen) {
            approvalSeen = true;
            assert.ok(ev.data.rememberScopeLabel, 'Approval card must provide rememberScopeLabel');
            const resAppr = await fetch(`${base}/api/approvals/${ev.data.id}/resolve`, {
              method: 'POST',
              headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
              body: JSON.stringify({ decision: 'approved', rememberForSession: true })
            });
            assert.equal(resAppr.status, 200);
            const apprJson = (await resAppr.json()) as { approval: { rememberedForSession?: boolean } };
            assert.equal(apprJson.approval.rememberedForSession, true);
          }
        }
      }
      return { events: parseSseText(buf), approvalSeen };
    });
    const r1 = await run1Promise;
    assert.equal(r1.approvalSeen, true, 'First write under ask must require approval');

    // Second write in the SAME session must skip approval_required automatically!
    const run2Resp = await fetch(`${base}/api/sessions/${sessId}/messages`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '帮我创建文件 审批记忆测试2.md' })
    });
    const r2Events = parseSseText(await run2Resp.text());
    assert.ok(
      !r2Events.some((e) => e.event === 'approval_required'),
      'Second write in same session after rememberForSession must NOT emit approval_required'
    );
    assert.ok(r2Events.some((e) => e.event === 'done'), 'Second write must complete cleanly');
  } finally {
    server.close();
    bundle.close();
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('Suite 55.2 (Module B): Background disconnect resilience, 3-concurrency queue, child-specialist steer & default parallel delegation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-modb-'));

  let steerReceivedByChild = false;
  let specialistCallCount = 0;
  const specialistIntervals: Array<{ start: number; end: number }> = [];
  let childHoldResolver: (() => void) | null = null;
  const childStartedPromise = new Promise<void>((resolve) => {
    (globalThis as any).__v17ChildStarted = resolve;
  });

  // Mock OpenAI-compatible upstream server controlling exact timing for disconnect, queue, steer & parallel checks
  const mockLlm = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: any }> };
      const msgs = body.messages || [];
      const extractText = (c: any): string =>
        typeof c === 'string'
          ? c
          : Array.isArray(c)
            ? c.map((p: any) => (typeof p === 'string' ? p : String(p?.text || ''))).join('\n')
            : JSON.stringify(c || '');
      const sysMsg = msgs.find((m) => m.role === 'system' || m.role === 'developer');
      const sysText = extractText(sysMsg?.content);
      const userMsgs = msgs.filter((m) => m.role === 'user');
      const latestUserText = extractText(userMsgs[userMsgs.length - 1]?.content);
      const allUserText = userMsgs.map((m) => extractText(m.content)).join('\n');
      const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
      const toolMsgs = msgs.slice(lastUserIdx >= 0 ? lastUserIdx + 1 : 0).filter((m) => m.role === 'tool');

      const sendSse = (sse: string) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.end(sse);
      };

      // Case 1: Disconnect resilience & concurrency slow task
      if (latestUserText.includes('SLOW_BG_RUN')) {
        setTimeout(() => {
          sendSse(makeOpenAiSseChunks({ text: `后台任务完成：${latestUserText.slice(0, 24)}` }));
        }, 420);
        return;
      }

      // Case 3: Default auto-parallel delegation (NO parallel: true passed!)
      if (latestUserText.includes('DEFAULT_PARALLEL_CASE')) {
        const isChief = sysText.includes('成员「Telo Bot」');
        if (isChief) {
          if (toolMsgs.length === 0) {
            sendSse(
              makeOpenAiSseChunks({
                toolCalls: [
                  {
                    id: 'tc_par_1',
                    name: 'delegate_to_bot',
                    arguments: { targetBot: 'teaching-expert', task: 'DEFAULT_PARALLEL_CASE 任务A' }
                  },
                  {
                    id: 'tc_par_2',
                    name: 'delegate_to_bot',
                    arguments: { targetBot: 'reviewer', task: 'DEFAULT_PARALLEL_CASE 任务B' }
                  }
                ]
              })
            );
          } else {
            sendSse(makeOpenAiSseChunks({ text: '两位专家默认并行已完成。' }));
          }
          return;
        }
        if (!sysText.includes('成员「')) {
          sendSse(makeOpenAiSseChunks({ text: '{"shouldSave":false}' }));
          return;
        }
        const s = Date.now();
        specialistCallCount += 1;
        setTimeout(() => {
          specialistIntervals.push({ start: s, end: Date.now() });
          sendSse(makeOpenAiSseChunks({ text: `专家已完成 #${specialistCallCount}` }));
        }, 280);
        return;
      }

      // Case 2: Child-specialist steer propagation
      if (allUserText.includes('STEER_CHILD_CASE')) {
        const isChief = sysText.includes('成员「Telo Bot」');
        const isSpecialist = sysText.includes('成员「教研专家」');
        if (isChief) {
          if (toolMsgs.length === 0) {
            sendSse(
              makeOpenAiSseChunks({
                toolCall: {
                  id: 'tc_steer_1',
                  name: 'delegate_to_bot',
                  arguments: { targetBot: 'teaching-expert', task: 'STEER_CHILD_CASE 起草方案初稿' }
                }
              })
            );
          } else {
            sendSse(makeOpenAiSseChunks({ text: '总管已收回专职助手按引导纠偏后的成稿。' }));
          }
          return;
        }
        if (!isSpecialist) {
          sendSse(makeOpenAiSseChunks({ text: '{"shouldSave":false}' }));
          return;
        }
        // Inside specialist: first turn calls list_project_files while paused, then second turn checks steered user message!
        if (toolMsgs.length === 0) {
          if ((globalThis as any).__v17ChildStarted) {
            (globalThis as any).__v17ChildStarted();
          }
          new Promise<void>((resolve) => {
            childHoldResolver = resolve;
            setTimeout(resolve, 1500);
          }).then(() => {
            sendSse(
              makeOpenAiSseChunks({
                toolCall: {
                  id: 'tc_child_list',
                  name: 'list_project_files',
                  arguments: {}
                }
              })
            );
          });
          return;
        }
        if (allUserText.includes('改成8页以内')) {
          steerReceivedByChild = true;
        }
        sendSse(
          makeOpenAiSseChunks({
            text: steerReceivedByChild ? '专职助手已吸收引导：改成8页以内完成交付。' : '未收到引导。'
          })
        );
        return;
      }

      sendSse(makeOpenAiSseChunks({ text: 'OK' }));
    });
  });

  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const llmUrl = `http://127.0.0.1:${(mockLlm.address() as AddressInfo).port}/v1`;

  const bundle = createServer({ dataDir: tmpDir, repoRoot });
  const server = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = formatCookieHeader(extractCookiesFromResponse(loginRes));

    const provRes = await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'V17 Mock Upstream',
        baseUrl: llmUrl,
        apiKey: 'sk-test-v17',
        models: ['deepseek-flash'],
        isDefault: true
      })
    });
    assert.equal(provRes.status, 201);

    // Create 4 channels for concurrency + disconnect tests
    const botsList = ((await (await fetch(`${base}/api/bots`, { headers: { Cookie: cookie } })).json()) as {
      bots: Array<{ id: string; slug: string }>;
    }).bots;
    const teloBotId = botsList.find((b) => b.slug === 'telo-bot')!.id;
    const chIds: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const r = await fetch(`${base}/api/channels`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `并发测试频道${i}`, memberBotIds: [teloBotId] })
      });
      assert.equal(r.status, 201);
      chIds.push(((await r.json()) as { channel: { id: string } }).channel.id);
    }

    // 1. Disconnect resilience: disconnect client 80ms into a 420ms run -> reconnect via GET /stream -> finishes & persists!
    const ac = new AbortController();
    const disconnectedFetch = fetch(`${base}/api/channels/${chIds[0]}/messages`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'SLOW_BG_RUN 断连不杀测试' }),
      signal: ac.signal
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 90));
    ac.abort();
    await disconnectedFetch;

    // Verify still listed in active-runs!
    const activeRes = await fetch(`${base}/api/channels/active-runs`, { headers: { Cookie: cookie } });
    const activeJson = (await activeRes.json()) as { runs: Array<{ scopeId: string; status: string }> };
    assert.ok(
      activeJson.runs.some((r) => r.scopeId === chIds[0] && r.status === 'running'),
      'Disconnected channel run must continue running in BackgroundRunManager'
    );

    // Reconnect via GET /api/channels/:id/stream and wait for done
    const reconnRes = await fetch(`${base}/api/channels/${chIds[0]}/stream`, { headers: { Cookie: cookie } });
    const reconnEvents = parseSseText(await reconnRes.text());
    assert.ok(reconnEvents.some((e) => e.event === 'bot_done'), 'Reconnected stream must receive bot_done');
    assert.ok(reconnEvents.some((e) => e.event === 'done'), 'Reconnected stream must receive done');

    const msgsRes = await fetch(`${base}/api/channels/${chIds[0]}/messages`, { headers: { Cookie: cookie } });
    const msgsJson = (await msgsRes.json()) as { messages: Array<{ senderType: string; content: string }> };
    assert.ok(
      msgsJson.messages.some((m) => m.senderType === 'bot' && m.content.includes('后台任务完成')),
      'Background run must persist reply even after original client disconnected'
    );

    // 2. 3-concurrency limit + auto-queue: launch 4 simultaneous runs -> 4th emits run_queued and all 4 finish!
    const fourRuns = await Promise.all(
      chIds.map((id, idx) =>
        fetch(`${base}/api/channels/${id}/messages`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: `SLOW_BG_RUN 并发任务#${idx + 1}` })
        }).then((r) => r.text())
      )
    );
    const allParsed = fourRuns.map(parseSseText);
    const queuedCount = allParsed.filter((evs) => evs.some((e) => e.event === 'run_queued')).length;
    assert.ok(queuedCount >= 1, `4th concurrent run must enter queue (got queuedCount=${queuedCount})`);
    for (let i = 0; i < 4; i++) {
      assert.ok(allParsed[i]!.some((e) => e.event === 'done'), `Run #${i + 1} must eventually complete`);
    }

    // 3. Child-specialist steering propagation
    const channelsRes = await fetch(`${base}/api/channels`, { headers: { Cookie: cookie } });
    const teloDm = ((await channelsRes.json()) as { channels: Array<{ id: string; name: string }> }).channels.find(
      (c) => c.name === 'Telo Bot'
    )!;
    const steerRunPromise = fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'STEER_CHILD_CASE 帮我起草一份教学方案' })
    }).then((r) => r.text());

    await childStartedPromise;
    const steerResp = await fetch(`${base}/api/channels/${teloDm.id}/steer`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '请改成8页以内' })
    });
    const steerJson = (await steerResp.json()) as { ok: boolean; queued: boolean; mode: string };
    assert.equal(steerJson.ok, true);
    assert.equal(steerJson.mode, 'steered', 'Steer during delegated specialist execution must succeed');
    if (childHoldResolver) (childHoldResolver as () => void)();

    const steerSseText = await steerRunPromise;
    assert.equal(steerReceivedByChild, true, 'User steer must be forwarded directly into running child specialist agent');
    assert.ok(parseSseText(steerSseText).some((e) => e.event === 'done'));

    // 4. Default auto-parallel delegation (without passing parallel: true)
    const parResp = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'DEFAULT_PARALLEL_CASE 请两位专家同时核对' })
    });
    const parEvents = parseSseText(await parResp.text());
    assert.ok(parEvents.some((e) => e.event === 'done'));
    assert.equal(specialistIntervals.length, 2, 'Two specialists must execute');
    const overlap =
      Math.min(specialistIntervals[0]!.end, specialistIntervals[1]!.end) -
      Math.max(specialistIntervals[0]!.start, specialistIntervals[1]!.start);
    assert.ok(overlap >= 100, `Default independent delegations must overlap in parallel (overlap=${overlap}ms)`);
  } finally {
    delete (globalThis as any).__v17ChildStarted;
    server.close();
    mockLlm.close();
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 55.3 (Module C): Full multi-sheet Excel & lossless cell patch, instant PPTX edit, semantic Word preview & lossless patch + PDF inline raw', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-modc-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot });
  const server = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = formatCookieHeader(extractCookiesFromResponse(loginRes));

    const projRes = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '模块C交付物验证项目' })
    });
    const projectId = ((await projRes.json()) as { project: { id: string } }).project.id;

    // 1. Multi-sheet Excel preview + formula visibility + zero-LLM single-cell patch + binary snapshot
    const xlsxBuf = await buildProXlsxBuffer({
      title: '多表预算',
      sheets: [
        { name: '总览表', headers: ['部门', '预算'], rows: [['教务处', 100], ['信息中心', 200], ['合计', '=SUM(B2:B3)']] },
        { name: '二季度明细', headers: ['科目', '金额'], rows: [['教材费', 50], ['实验耗材', 125]] }
      ]
    });
    const xlsxFd = new FormData();
    xlsxFd.append('file', new Blob([new Uint8Array(xlsxBuf)]), '财务多表.xlsx');
    const upXlsx = await fetch(`${base}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: xlsxFd
    });
    const xlsxFileId = ((await upXlsx.json()) as { file: { id: string } }).file.id;

    // Request Sheet 1 ('二季度明细') explicitly
    const prevSheet2 = await fetch(`${base}/api/projects/${projectId}/files/${xlsxFileId}/preview?sheet=1`, {
      headers: { Cookie: cookie }
    });
    const prevSheet2Json = (await prevSheet2.json()) as any;
    assert.deepEqual(prevSheet2Json.spreadsheet.sheetNames, ['总览表', '二季度明细']);
    assert.equal(prevSheet2Json.spreadsheet.activeSheetName, '二季度明细');
    assert.equal(prevSheet2Json.spreadsheet.editable, true);

    // Check Sheet 0 exposes formula metadata
    const prevSheet1 = await fetch(`${base}/api/projects/${projectId}/files/${xlsxFileId}/preview?sheet=0`, {
      headers: { Cookie: cookie }
    });
    const prevSheet1Json = (await prevSheet1.json()) as any;
    const sumCell = prevSheet1Json.spreadsheet.sheet.rows.flatMap((r: any) => r.cells).find((c: any) => c.formula);
    assert.ok(sumCell && String(sumCell.formula).includes('SUM'), 'Spreadsheet preview must expose formula metadata');

    // Patch single cell B3 on Sheet 2 (125 -> 188) and verify Sheet 1 untouched + snapshot created
    const patchRes = await fetch(`${base}/api/projects/${projectId}/files/${xlsxFileId}/xlsx-patch`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ edits: [{ sheet: '二季度明细', cell: 'B3', value: 188 }] })
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as any;
    assert.equal(patchJson.applied[0].after, '188');
    assert.equal(patchJson.spreadsheet.sheetNames.length, 2, 'Untouched Sheet 1 must remain intact');

    // Verify direct buffer helper also preserves multi-sheet
    const patchedCheck = await patchXlsxCellsBuffer(xlsxBuf, [{ sheet: 1, cell: 'B3', value: 199 }]);
    const reParsed = extractSpreadsheetFullPreview(patchedCheck.buffer, { sheet: 1 });
    assert.ok(reParsed?.sheet.rows.some((r) => r.cells.some((c) => c.value === '199')));

    // 2. PPTX zero-LLM instant edit (update title, change theme, delete slide) + snapshot
    const pptxBuf = buildPptxBuffer({
      title: '教研汇报',
      theme: 'banana-paper',
      slides: [
        { layout: 'title', title: '旧主标题', subtitle: '2026 年度' },
        { layout: 'bullets', title: '核心进展', bullets: ['进展一', '进展二'] },
        { layout: 'summary', title: '总结页', bullets: ['待删除页'] }
      ]
    });
    const pptxFd = new FormData();
    pptxFd.append('file', new Blob([new Uint8Array(pptxBuf)]), '汇报演示.pptx');
    const upPptx = await fetch(`${base}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: pptxFd
    });
    const pptxFileId = ((await upPptx.json()) as { file: { id: string } }).file.id;

    const pptEditRes = await fetch(`${base}/api/projects/${projectId}/files/${pptxFileId}/pptx-edit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operations: [
          { type: 'update_slide', slideIndex: 1, title: '新主标题（秒改）' },
          { type: 'set_theme', theme: 'academic-navy' },
          { type: 'delete_slide', slideIndex: 3 }
        ]
      })
    });
    assert.equal(pptEditRes.status, 200);
    const pptEditJson = (await pptEditRes.json()) as any;
    assert.equal(pptEditJson.deck.slideCount, 2);
    assert.equal(pptEditJson.deck.theme, 'academic-navy');
    assert.equal(pptEditJson.deck.slides[0].title, '新主标题（秒改）');

    // 3. Word semantic preview + lossless patchDocxSectionBuffer
    const docxBuf = await buildProDocxBuffer({
      title: '人工智能专业建设方案',
      markdownBody:
        '# 一、建设目标\n\n打造产教融合标杆专业。\n\n# 二、课程体系\n\n| 课程 | 学分 |\n| --- | --- |\n| Python 程序设计 | 4 |\n\n原课程说明段落需要精简。\n\n# 三、保障措施\n\n校企共建实训基地。'
    });
    const docxStruct = extractDocxStructuredPreview(docxBuf);
    assert.ok(docxStruct && docxStruct.headings.length >= 2, 'DOCX structured preview must extract headings');
    assert.ok(docxStruct.blocks.some((b) => b.kind === 'table'), 'DOCX structured preview must extract tables');

    const targetPara = docxStruct.blocks.find((b) => b.kind === 'paragraph' && b.text?.includes('原课程说明段落'));
    assert.ok(targetPara, 'Target paragraph must be located with blockIndex');

    const patchedDocx = patchDocxSectionBuffer(docxBuf, {
      blockIndex: targetPara.blockIndex,
      newText: '精简后的新课程说明段落。'
    });
    const patchedText = extractDocxText(patchedDocx.buffer);
    assert.ok(patchedText.includes('精简后的新课程说明段落。'), 'Patched paragraph must appear');
    assert.ok(!patchedText.includes('原课程说明段落需要精简'), 'Old paragraph must be replaced');
    assert.ok(patchedText.includes('Python 程序设计'), 'Untouched Word table must stay intact');
    assert.ok(patchedText.includes('校企共建实训基地'), 'Untouched sections must stay intact');

    // Upload DOCX & verify /preview returns docxPreview
    const docxFd = new FormData();
    docxFd.append('file', new Blob([new Uint8Array(docxBuf)]), '建设方案.docx');
    const upDocx = await fetch(`${base}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: docxFd
    });
    const docxFileId = ((await upDocx.json()) as { file: { id: string } }).file.id;
    const docxPrev = await (
      await fetch(`${base}/api/projects/${projectId}/files/${docxFileId}/preview`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal((docxPrev as any).kind, 'docx');
    assert.ok((docxPrev as any).docxPreview?.blocks?.length > 0, '/preview must include structured docxPreview');

    // 4. PDF native preview kind='pdf' & inline raw Content-Type
    const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
    const pdfFd = new FormData();
    pdfFd.append('file', new Blob([new Uint8Array(minimalPdf)], { type: 'application/pdf' }), '扫描文件.pdf');
    const upPdf = await fetch(`${base}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: pdfFd
    });
    const pdfFileId = ((await upPdf.json()) as { file: { id: string } }).file.id;
    const pdfPrev = await (
      await fetch(`${base}/api/projects/${projectId}/files/${pdfFileId}/preview`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal((pdfPrev as any).kind, 'pdf', 'PDF preview must return kind=pdf even when scanned/no text');

    const pdfRaw = await fetch(`${base}/api/projects/${projectId}/files/${pdfFileId}/raw`, {
      headers: { Cookie: cookie }
    });
    assert.equal(pdfRaw.status, 200);
    assert.ok((pdfRaw.headers.get('content-type') || '').includes('application/pdf'));
    assert.ok((pdfRaw.headers.get('content-disposition') || '').startsWith('inline'));

    // 5. Verify binary snapshots were automatically saved for both XLSX and PPTX edits
    const snapsRes = await fetch(`${base}/api/projects/${projectId}/snapshots`, { headers: { Cookie: cookie } });
    const snapsJson = (await snapsRes.json()) as { snapshots: Array<{ fileName: string }> };
    assert.ok(snapsJson.snapshots.some((s) => s.fileName === '财务多表.xlsx'), 'XLSX patch must create binary snapshot');
    assert.ok(snapsJson.snapshots.some((s) => s.fileName === '汇报演示.pptx'), 'PPTX edit must create binary snapshot');
  } finally {
    server.close();
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
