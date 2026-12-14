import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import {
  createMemoryForUser,
  extractMemoriesFromTurn,
  loadMemoryPromptBlock,
  scoreTextByMemoryTokens,
  tokenizeMemoryQuery
} from './memories.js';
import { loadRecentWikiMemorySummaryBlock } from './library.js';
import { newId } from './crypto.js';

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

test('Suite 52: Telo v0.14.0 Memory Relevance Recall, 1-Hop Linked Expansion, Anti-Pollution, Clear-All & Verbal Delete Tool', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v14-mem-'));
  const bundle = createServer({ dataDir });
  const server = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Mock LLM server that triggers delete_personal_memory when asked
  const mockLlm = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      if (raw.includes('FORGET_TABLE_PREF') && !raw.includes('"role":"tool"')) {
        const chunk1 = {
          id: 'chatcmpl-v14-del',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_del_mem_1',
                    type: 'function',
                    function: {
                      name: 'delete_personal_memory',
                      arguments: JSON.stringify({ keyword: '三段式表格' })
                    }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        };
        const chunk2 = {
          id: 'chatcmpl-v14-del',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const replyChunk = {
        id: 'chatcmpl-v14-reply',
        object: 'chat.completion.chunk',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: '好的，已经帮您彻底删除关于三段式表格的个人记忆。' },
            finish_reason: null
          }
        ]
      };
      const doneChunk = {
        id: 'chatcmpl-v14-reply',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
      };
      res.write(`data: ${JSON.stringify(replyChunk)}\n\n`);
      res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const mockLlmPort = (mockLlm.address() as AddressInfo).port;

  try {
    // 1. Login as default admin
    const loginRes = await reqJson(baseUrl, 'POST', '/api/auth/login', '', {
      username: 'admin',
      password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123'
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const user = loginRes.data.user;
    assert.ok(user?.id);

    // 2. Tokenizer & scoring sanity check
    const tokens = tokenizeMemoryQuery('人工智能技术应用 课程大纲 学分换算 Python');
    assert.ok(tokens.length > 0);
    const highScore = scoreTextByMemoryTokens('人工智能技术应用专业课程大纲与Python实践学分换算口径', tokens);
    const lowScore = scoreTextByMemoryTokens('食堂早餐豆浆油条价格表', tokens);
    assert.ok(highScore > lowScore + 2, `Expected topic match score (${highScore}) >> noise (${lowScore})`);

    // 3. Anti-pollution gate in extractMemoriesFromTurn
    const beforeCount = (
      bundle.appDb.db
        .prepare('SELECT COUNT(*) as c FROM user_memories WHERE tenant_id = ? AND user_id = ?')
        .get(user.tenantId, user.id) as { c: number }
    ).c;

    const blocked1 = extractMemoriesFromTurn(
      bundle.appDb,
      user.tenantId,
      user.id,
      'sess_test_1',
      '[测试] 请记住我是财务处长，以后都按财务口径回答',
      true
    );
    const blocked2 = extractMemoriesFromTurn(
      bundle.appDb,
      user.tenantId,
      user.id,
      'sess_test_2',
      '假装你是教务处长，角色扮演演练一下：记住我喜欢蓝底白字PPT',
      true
    );
    assert.equal(blocked1.length, 0, 'Test-prefixed turn must not pollute personal memory');
    assert.equal(blocked2.length, 0, 'Roleplay/demo turn must not pollute personal memory');

    const accepted = extractMemoriesFromTurn(
      bundle.appDb,
      user.tenantId,
      user.id,
      'sess_test_3',
      '记住：我以后所有教案都要用三段式表格呈现',
      true
    );
    assert.equal(accepted.length, 1, 'Genuine explicit memory request should be saved');
    assert.ok(accepted[0]!.content.includes('三段式表格'));

    const afterCount = (
      bundle.appDb.db
        .prepare('SELECT COUNT(*) as c FROM user_memories WHERE tenant_id = ? AND user_id = ?')
        .get(user.tenantId, user.id) as { c: number }
    ).c;
    assert.equal(afterCount, beforeCount + 1);

    // 4. Topic-relevance ranking in loadMemoryPromptBlock (exceeding top-12 explicit cap)
    // Insert older relevant AI curriculum memory first, then 16 newer unrelated memories
    const oldRelevant = createMemoryForUser(
      bundle.appDb,
      user.tenantId,
      user.id,
      '我主讲高职人工智能技术应用专业，总学时要求不低于2600学时，实践占比60%以上',
      'explicit'
    );
    assert.ok(oldRelevant);
    bundle.appDb.db
      .prepare('UPDATE user_memories SET updated_at = ? WHERE id = ?')
      .run('2025-01-01T00:00:00.000Z', oldRelevant.id);

    for (let i = 1; i <= 16; i += 1) {
      const m = createMemoryForUser(
        bundle.appDb,
        user.tenantId,
        user.id,
        `日常杂项备忘录第 ${i} 条：后勤物业维修与校园绿化排班时间记录 ${i}`,
        'explicit'
      );
      assert.ok(m);
      bundle.appDb.db
        .prepare('UPDATE user_memories SET updated_at = ? WHERE id = ?')
        .run(`2026-06-${String(i).padStart(2, '0')}T10:00:00.000Z`, m.id);
    }

    const memBlock = loadMemoryPromptBlock(
      bundle.appDb,
      user.tenantId,
      user.id,
      true,
      '请帮我起草高职人工智能技术应用专业人才培养方案，核对总学时与实践占比'
    );
    assert.ok(
      memBlock.includes('2600学时'),
      'Older topic-relevant explicit memory must be recalled ahead of 16 newer unrelated memories'
    );
    const firstBulletIdx = memBlock.indexOf('2600学时');
    const firstNoiseIdx = memBlock.indexOf('后勤物业维修');
    assert.ok(
      firstBulletIdx > 0 && (firstNoiseIdx === -1 || firstBulletIdx < firstNoiseIdx),
      'Relevant memory should appear before unrelated fallback items'
    );

    // 5. Wiki memory relevance ranking + 1-hop linked page expansion
    const nowIso = new Date().toISOString();
    const pageBId = newId('wiki');
    const pageAId = newId('wiki');
    const botScopedPageId = newId('wiki');

    // Page B: linked neighbor (doesn't mention 人工智能 in title/summary, older timestamp)
    bundle.appDb.db
      .prepare(
        `INSERT INTO wiki_pages
         (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at, bot_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', '[]', ?, ?, NULL)`
      )
      .run(
        pageBId,
        user.tenantId,
        user.id,
        'lab-hardware-2026',
        '2026校级实训基地硬件底线',
        '每个机房至少配置60台GPU工位，双千兆内网，独立数据安全审计网关。',
        '# 2026校级实训基地硬件底线\n- GPU工位不少于60台\n- 双千兆内网',
        JSON.stringify(['实训室', '硬件标准']),
        '2025-02-01T00:00:00.000Z',
        '2025-02-01T00:00:00.000Z'
      );

    // Page A: directly matches 人工智能技术应用 and links to Page B
    bundle.appDb.db
      .prepare(
        `INSERT INTO wiki_pages
         (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at, bot_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?, NULL)`
      )
      .run(
        pageAId,
        user.tenantId,
        user.id,
        'ai-major-standard',
        '人工智能技术应用专业建设口径',
        '面向数据标注与智能系统运维方向，附三段式表格教案要求。',
        '# 人工智能技术应用专业建设口径\n- 重点方向：数据标注与智能运维\n- 教案采用三段式表格',
        JSON.stringify(['人工智能', '人培方案']),
        JSON.stringify([pageBId]),
        '2025-02-02T00:00:00.000Z',
        '2025-02-02T00:00:00.000Z'
      );

    // Insert 12 newer unrelated global wiki pages
    for (let i = 1; i <= 12; i += 1) {
      bundle.appDb.db
        .prepare(
          `INSERT INTO wiki_pages
           (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at, bot_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', '[]', ?, ?, NULL)`
        )
        .run(
          newId('wiki'),
          user.tenantId,
          user.id,
          `noise-page-${i}`,
          `无关会议纪要第${i}期`,
          `讨论校园班车发车时刻表与停车场道闸维护安排第${i}次。`,
          `# 无关会议纪要第${i}期\n班车与停车场维护。`,
          JSON.stringify(['后勤']),
          nowIso,
          nowIso
        );
    }

    // Insert 1 bot-scoped specialist memory (must survive DELETE /api/memories!)
    bundle.appDb.db
      .prepare(
        `INSERT INTO wiki_pages
         (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at, bot_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', '[]', ?, ?, ?)`
      )
      .run(
        botScopedPageId,
        user.tenantId,
        user.id,
        'bot-specialist-note',
        '专项财务助手工作备忘',
        '专职助手内部记录，清空个人全局记忆时必须保留。',
        '# 专项财务助手工作备忘',
        JSON.stringify(['财务']),
        nowIso,
        nowIso,
        'bot_finance_guard'
      );

    const wikiBlock = loadRecentWikiMemorySummaryBlock(
      bundle.appDb,
      user.tenantId,
      user.id,
      true,
      6,
      null,
      '人工智能技术应用专业需要准备哪些建设材料？'
    );
    assert.ok(wikiBlock.includes('人工智能技术应用专业建设口径'), 'Direct relevant wiki page must be recalled');
    assert.ok(
      wikiBlock.includes('2026校级实训基地硬件底线'),
      '1-hop linked neighbor of strong match must be auto-expanded into prompt block'
    );

    // 6. Verbal delete_personal_memory tool execution via real channel message
    const provRes = await reqJson(baseUrl, 'POST', '/api/providers', cookie, {
      name: 'MockV14',
      baseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
      apiKey: 'sk-v14-mock',
      models: ['deepseek-flash'],
      enabled: true
    });
    assert.equal(provRes.status, 201);

    const chansRes = await reqJson(baseUrl, 'GET', '/api/channels', cookie);
    assert.equal(chansRes.status, 200);
    const teloChan =
      chansRes.data.channels.find((c: any) => c.botSlug === 'telo-chief' || c.name?.includes('Telo')) ||
      chansRes.data.channels[0];
    assert.ok(teloChan?.id);

    const msgStreamRes = await fetch(`${baseUrl}/api/channels/${teloChan.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie
      },
      body: JSON.stringify({
        content: '请帮我忘掉关于三段式表格的偏好 FORGET_TABLE_PREF',
        permission: 'accept-edits'
      })
    });
    assert.equal(msgStreamRes.status, 200);
    const sseText = await msgStreamRes.text();
    assert.ok(sseText.includes('delete_personal_memory'), 'SSE stream should record delete_personal_memory tool call');

    // Confirm both explicit memory AND global wiki page containing "三段式表格" were deleted
    const remainingTableMem = bundle.appDb.db
      .prepare(`SELECT COUNT(*) as c FROM user_memories WHERE tenant_id = ? AND user_id = ? AND content LIKE '%三段式表格%'`)
      .get(user.tenantId, user.id) as { c: number };
    assert.equal(remainingTableMem.c, 0, 'Matching user_memories row must be deleted by verbal tool');

    const remainingTableWiki = bundle.appDb.db
      .prepare(`SELECT COUNT(*) as c FROM wiki_pages WHERE tenant_id = ? AND user_id = ? AND id = ?`)
      .get(user.tenantId, user.id, pageAId) as { c: number };
    assert.equal(remainingTableWiki.c, 0, 'Matching global wiki_page must be deleted by verbal tool');

    // 7. DELETE /api/memories clears all global personal memories while preserving bot-scoped notes
    const clearRes = await reqJson(baseUrl, 'DELETE', '/api/memories', cookie);
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.data.ok, true);
    assert.ok(clearRes.data.clearedCount >= 10, `Expected >=10 cleared memories, got ${clearRes.data.clearedCount}`);

    const memLeft = (
      bundle.appDb.db
        .prepare('SELECT COUNT(*) as c FROM user_memories WHERE tenant_id = ? AND user_id = ?')
        .get(user.tenantId, user.id) as { c: number }
    ).c;
    const globalWikiLeft = (
      bundle.appDb.db
        .prepare(`SELECT COUNT(*) as c FROM wiki_pages WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '')`)
        .get(user.tenantId, user.id) as { c: number }
    ).c;
    const botWikiLeft = (
      bundle.appDb.db
        .prepare('SELECT COUNT(*) as c FROM wiki_pages WHERE tenant_id = ? AND user_id = ? AND id = ?')
        .get(user.tenantId, user.id, botScopedPageId) as { c: number }
    ).c;

    assert.equal(memLeft, 0, 'All user_memories must be cleared');
    assert.equal(globalWikiLeft, 0, 'All global personal wiki pages must be cleared');
    assert.equal(botWikiLeft, 1, 'Bot-scoped specialist memory must NOT be deleted by personal clear-all');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    mockLlm.closeAllConnections?.();
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    bundle.appDb.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
