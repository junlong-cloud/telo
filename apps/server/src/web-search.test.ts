import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import {
  BrowserEngineManager,
  decodeResponseBuffer,
  evaluateSearchRelevance,
  parseBaiduHtml,
  parseSogouHtml
} from './browser-engine.js';
import { resolveConfiguredSearchConnector } from './connectors.js';
import { stripLeadingBotPrefix } from './channels.js';
import { extractDocxText } from './doc-extract.js';
import { buildDocxBuffer, cleanupInterruptedRuns, HarnessGuard } from './harness.js';
import { shouldAutoRunValidator } from './pi-runtime.js';

function makeOpenAiSseChunks(opts: {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}): string {
  const chunks: string[] = [];
  if (opts.toolCalls && opts.toolCalls.length > 0) {
    opts.toolCalls.forEach((tc, idx) => {
      chunks.push(
        `data: ${JSON.stringify({
          id: `chatcmpl-${idx}`,
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: idx === 0 ? 'assistant' : undefined,
                tool_calls: [
                  {
                    index: idx,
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
    });
    chunks.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-end',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 }
      })}\n\n`
    );
  } else {
    chunks.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-t',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: opts.text || '' }, finish_reason: null }]
      })}\n\n`
    );
    chunks.push(
      `data: ${JSON.stringify({
        id: 'chatcmpl-t-end',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 }
      })}\n\n`
    );
  }
  chunks.push('data: [DONE]\n\n');
  return chunks.join('');
}

function parseSseText(raw: string): Array<{ event: string; data: any }> {
  const events: Array<{ event: string; data: any }> = [];
  for (const block of raw.split('\n\n')) {
    const lines = block.trim().split('\n');
    let event = 'message';
    let dataStr = '';
    for (const ln of lines) {
      if (ln.startsWith('event:')) event = ln.slice(6).trim();
      else if (ln.startsWith('data:')) dataStr += ln.slice(5).trim();
    }
    if (dataStr) {
      try {
        events.push({ event, data: JSON.parse(dataStr) });
      } catch {
        events.push({ event, data: dataStr });
      }
    }
  }
  return events;
}

test('Suite 45 (v0.11.6): Connector-First Web Search, Multi-Engine Parsers, Relevance Guard & GBK Decoding', async () => {
  // 1. Baidu HTML parser prefers real `mu` URL and filters noise entries
  const mockBaiduHtml = `
    <div class="result c-container" mu="http://28608.recommend_list.baidu.com"><h3><a href="http://28608.recommend_list.baidu.com">推荐</a></h3></div>
    <div class="result c-container" mu="http://edu.shandong.gov.cn/art/2024/8/23/art_107079_10339957.html">
      <h3><a href="http://www.baidu.com/link?url=opaque123"><em>山东省教育厅</em>关于职业院校专业人才培养方案制订与实施工作的指导意见</a></h3>
      <span class="content-right_8Zs40">规范职业院校专业人才培养全过程，明确公共基础课与专业核心课学时占比。</span>
    </div>
  `;
  const baiduItems = parseBaiduHtml(mockBaiduHtml, 6);
  assert.equal(baiduItems.length, 1);
  assert.equal(baiduItems[0]!.url, 'http://edu.shandong.gov.cn/art/2024/8/23/art_107079_10339957.html');
  assert.ok(baiduItems[0]!.title.includes('山东省教育厅'));
  assert.ok(baiduItems[0]!.snippet.includes('学时占比'));

  // 2. Sogou HTML parser extracts clean embedded JSON payload + date
  const mockSogouHtml = `
    <div class="vrwrap">
      <h3 class="vr-title"><a href="http://edu.shandong.gov.cn/fallback">fallback</a></h3>
      <script id="data-123" type="application/json">{"url":"http:\\/\\/edu.shandong.gov.cn\\/art\\/2024\\/8\\/23\\/art_107079_10339957.html","title":"<em><!--red_beg-->山东省教育厅<!--red_end--></em> 人才培养方案指导意见","content":"加强联办五年制高职教育人才培养方案制订的科学性。","date":"2024-08-23"}</script>
    </div>
  `;
  const sogouItems = parseSogouHtml(mockSogouHtml, 6);
  assert.equal(sogouItems.length, 1);
  assert.equal(sogouItems[0]!.url, 'http://edu.shandong.gov.cn/art/2024/8/23/art_107079_10339957.html');
  assert.equal(sogouItems[0]!.title, '山东省教育厅 人才培养方案指导意见');
  assert.ok(sogouItems[0]!.snippet.includes('2024-08-23'));

  // 3. Relevance guard rejects degraded Bing-style tourist/encyclopedia honeypot results
  const policyQuery = '山东省教育厅 职业院校专业人才培养方案 制订 实施 指导意见';
  const honeypotResults = [
    { title: '山东省_百度百科', url: 'https://baike.baidu.com/item/sd', snippet: '山东省位于华东地区，省会济南。' },
    { title: '百度地图', url: 'https://map.baidu.com/', snippet: '浏览地图、搜索地点、查看实时路况。' },
    { title: '山东旅游景点大全', url: 'https://zhuanlan.zhihu.com/p/123', snippet: '青岛济南泰山50个最值得打卡景点。' }
  ];
  assert.equal(evaluateSearchRelevance(policyQuery, honeypotResults).relevant, false);
  assert.equal(evaluateSearchRelevance(policyQuery, baiduItems).relevant, true);

  const siteQuery = '山东省 人才培养方案 site:edu.shandong.gov.cn';
  assert.equal(evaluateSearchRelevance(siteQuery, honeypotResults).relevant, false);
  assert.equal(evaluateSearchRelevance(siteQuery, sogouItems).relevant, true);

  // 4. GBK / GB2312 Chinese .gov.cn HTML decoding (GBK bytes for "山东省教育厅")
  // GBK bytes: 山=C9 BD, 东=B6 AB, 省=CA A1, 教=BD CC, 育=D3 FD, 厅=CC FC
  const gbkTitleBytes = Buffer.from([0xc9, 0xbd, 0xb6, 0xab, 0xca, 0xa1, 0xbd, 0xcc, 0xd3, 0xfd, 0xcc, 0xfc]);
  const gbkHtmlBytes = Buffer.concat([
    Buffer.from('<html><head><meta charset="gb2312"><title>', 'ascii'),
    gbkTitleBytes,
    Buffer.from('</title></head><body>', 'ascii'),
    gbkTitleBytes,
    Buffer.from('</body></html>', 'ascii')
  ]);
  const decodedByMeta = decodeResponseBuffer(gbkHtmlBytes, 'text/html');
  assert.ok(decodedByMeta.includes('山东省教育厅'), `Expected GBK meta decode, got: ${decodedByMeta}`);
  const decodedByHeader = decodeResponseBuffer(gbkTitleBytes, 'text/html; charset=gbk');
  assert.equal(decodedByHeader, '山东省教育厅');

  // 5. Official Bocha & Tavily Search APIs + HTTP 401 graceful fallback
  let bochaMode: 'ok' | 'fail' = 'ok';
  let lastBochaAuth = '';
  let lastTavilyKey = '';
  const apiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      if (req.url === '/bocha') {
        lastBochaAuth = String(req.headers.authorization || '');
        if (bochaMode === 'fail') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'invalid key' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: {
              webPages: {
                value: [
                  {
                    name: '山东省教育厅专业人才培养方案指导意见（博查命中）',
                    url: 'http://edu.shandong.gov.cn/bocha-hit.html',
                    summary: '博查官方检索返回的精准政策摘要。'
                  }
                ]
              }
            }
          })
        );
        return;
      }
      if (req.url === '/tavily') {
        lastTavilyKey = String(parsed.api_key || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            results: [
              {
                title: 'AI Curriculum Standards 2026 (Tavily Hit)',
                url: 'https://example.edu/ai-curriculum',
                content: 'Clean Tavily summary snippet for academic research.'
              }
            ]
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => apiMock.listen(0, '127.0.0.1', resolve));
  const mockPort = (apiMock.address() as AddressInfo).port;

  const mgr = new BrowserEngineManager();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-websearch-suite45-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: path.resolve(process.cwd(), '../..') });
  const appSrv = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(appSrv.address() as AddressInfo).port}`;

  try {
    const bochaRes = await mgr.webSearch(policyQuery, 4, {
      provider: 'bocha',
      apiKey: 'sk-bocha-demo-1234',
      bochaEndpoint: `http://127.0.0.1:${mockPort}/bocha`
    });
    assert.equal(bochaRes.engine, 'bocha');
    assert.equal(lastBochaAuth, 'Bearer sk-bocha-demo-1234');
    assert.equal(bochaRes.results.length, 1);

    const tavilyRes = await mgr.webSearch('AI curriculum standards', 4, {
      provider: 'tavily',
      apiKey: 'tvly-demo-5678',
      tavilyEndpoint: `http://127.0.0.1:${mockPort}/tavily`
    });
    assert.equal(tavilyRes.engine, 'tavily');
    assert.equal(lastTavilyKey, 'tvly-demo-5678');

    bochaMode = 'fail';
    const fallbackRes = await mgr.webSearch(policyQuery, 4, {
      provider: 'bocha',
      apiKey: 'sk-bad-key',
      bochaEndpoint: `http://127.0.0.1:${mockPort}/bocha`
    });
    assert.equal(fallbackRes.fallbackUsed, true);
    assert.ok(String(fallbackRes.note || '').includes('博查'));
    bochaMode = 'ok';

    // 6. Connector-first resolution via Settings -> Connectors (no separate web-search settings tab!)
    const loginResp = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginResp.status, 200);
    const cookie = loginResp.headers.get('set-cookie')?.split(';')[0] || '';
    const adminRow = bundle.appDb.db.prepare('SELECT id, tenant_id FROM users WHERE username = ?').get('admin') as {
      id: string;
      tenant_id: string;
    };

    // Initially no connector -> free multi-engine
    assert.equal(resolveConfiguredSearchConnector(bundle.appDb, adminRow.tenant_id, adminRow.id).provider, 'free');

    // Add enabled Bocha connector -> web_search automatically upgrades to Bocha
    const addBochaResp = await fetch(`${base}/api/connectors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        presetId: 'bocha-search',
        name: '博查联网搜索',
        endpointUrl: 'https://mcp.bochaai.com/sse',
        authType: 'bearer',
        secret: 'sk-connector-bocha-7788',
        enabled: true
      })
    });
    assert.equal(addBochaResp.status, 201);
    const bochaConnectorId = ((await addBochaResp.json()) as any).connector.id as string;
    const resolved1 = resolveConfiguredSearchConnector(bundle.appDb, adminRow.tenant_id, adminRow.id);
    assert.equal(resolved1.provider, 'bocha');
    assert.equal(resolved1.apiKey, 'sk-connector-bocha-7788');

    // Disable Bocha & add Tavily via URL query param -> automatically picks Tavily
    await fetch(`${base}/api/connectors/${bochaConnectorId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ enabled: false })
    });
    const addTavilyResp = await fetch(`${base}/api/connectors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        presetId: 'tavily-search',
        name: 'Tavily 深度搜索',
        endpointUrl: 'https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-url-key-9900',
        authType: 'none',
        enabled: true
      })
    });
    assert.equal(addTavilyResp.status, 201);
    const tavilyConnectorId = ((await addTavilyResp.json()) as any).connector.id as string;
    const resolved2 = resolveConfiguredSearchConnector(bundle.appDb, adminRow.tenant_id, adminRow.id);
    assert.equal(resolved2.provider, 'tavily');
    assert.equal(resolved2.apiKey, 'tvly-url-key-9900');

    // Disable Tavily -> cleanly reverts to free multi-engine
    await fetch(`${base}/api/connectors/${tavilyConnectorId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(resolveConfiguredSearchConnector(bundle.appDb, adminRow.tenant_id, adminRow.id).provider, 'free');
  } finally {
    await new Promise<void>((resolve) => appSrv.close(() => resolve()));
    await new Promise<void>((resolve) => apiMock.close(() => resolve()));
    bundle.appDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 46 (v0.11.6): Timeout Pause, Serialized Delegation + Shared Clarity, Auto-Coordinator Group, Native Word Tables & Hygiene', async () => {
  // 1. HarnessGuard wall-clock pause during user waits & specialist delegations
  const guard = new HarnessGuard({ timeoutMs: 120 });
  await guard.runPaused(async () => {
    // Nested pause check
    await guard.runPaused(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
  });
  assert.ok(guard.getElapsedActiveMs() < 80, `Paused wait must not consume active budget, got ${guard.getElapsedActiveMs()}ms`);
  assert.equal(guard.checkBeforeTool('delegate_to_bot'), null, 'Must not trigger timeout_guard_triggered after paused wait');

  // Unpaused active time exceeding timeoutMs MUST still trigger timeout guard
  await new Promise((r) => setTimeout(r, 150));
  const timedOut = guard.checkBeforeTool('delegate_to_bot');
  assert.ok(timedOut?.block, 'Real active time exceeding timeoutMs must still trigger timeout guard');
  assert.ok(guard.harnessEvents.includes('timeout_guard_triggered'));

  // 2. Native Word <w:tbl> conversion + round-trip via extractDocxText
  const samplePlanMd = [
    '# 人工智能技术应用专业人才培养方案',
    '',
    '> 依据**2025年国家专业教学标准**与校本口径编制。',
    '',
    '## 一、课程学时学分分配表',
    '',
    '| 课程名称 | 课程类别 | 学分 | 总学时 |',
    '| --- | --- | --- | --- |',
    '| **高等数学** | 公共基础课 | 4 | 64 |',
    '| Python程序设计 | 专业核心课 | 4 | 64 |',
    '| 人工智能综合实训 | 集中实践 | 6 | 156 |',
    '',
    '- 毕业总学分：**145 学分**',
    '1. 实践教学学时占比不低于 50%'
  ].join('\n');
  const docxBuf = buildDocxBuffer('2025级人才培养方案', samplePlanMd);
  assert.equal(docxBuf.subarray(0, 2).toString('utf8'), 'PK');
  // Inflate word/document.xml from ZIP archive and verify genuine OOXML table elements
  let docXml = '';
  let off = 0;
  while (off + 30 <= docxBuf.length && docxBuf.readUInt32LE(off) === 0x04034b50) {
    const compMethod = docxBuf.readUInt16LE(off + 8);
    const compSize = docxBuf.readUInt32LE(off + 18);
    const nameLen = docxBuf.readUInt16LE(off + 26);
    const extraLen = docxBuf.readUInt16LE(off + 28);
    const entryName = docxBuf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    const rawData = docxBuf.subarray(dataStart, dataStart + compSize);
    if (entryName === 'word/document.xml') {
      docXml = (compMethod === 8 ? zlib.inflateRawSync(rawData) : rawData).toString('utf8');
      break;
    }
    off = dataStart + compSize;
  }
  assert.ok(docXml.includes('<w:tbl>'), 'buildDocxBuffer must emit real native Word <w:tbl> elements');
  assert.ok(docXml.includes('<w:tblHeader/>'), 'buildDocxBuffer must mark header row with <w:tblHeader/>');
  assert.ok(docXml.includes('<w:b/>'), 'buildDocxBuffer must emit bold runs for **bold**');
  const extractedBack = extractDocxText(docxBuf);
  assert.ok(extractedBack.includes('| 课程名称 | 课程类别 | 学分 | 总学时 |'), `Round-trip table header missing:\n${extractedBack}`);
  assert.ok(extractedBack.includes('Python程序设计') && extractedBack.includes('156'), `Round-trip rows missing:\n${extractedBack}`);

  // 3. Auto-validator scoping: check_plan skips .md drafts, runs on .csv; review_check still runs on .md
  assert.equal(shouldAutoRunValidator('check_plan', '人才培养方案-框架稿.md'), false);
  assert.equal(shouldAutoRunValidator('check_plan', '待补清单.txt'), false);
  assert.equal(shouldAutoRunValidator('check_plan', '课程数据表.csv'), true);
  assert.equal(shouldAutoRunValidator('review_check', '审校意见.md'), true);
  assert.equal(shouldAutoRunValidator('deck_check', '课件逐页文案.md'), true);

  // 4. stripLeadingBotPrefix strips both ASCII [BotName] and Chinese 【BotName】
  assert.equal(stripLeadingBotPrefix('【调研助手】先记下这条反馈', '调研助手'), '先记下这条反馈');
  assert.equal(stripLeadingBotPrefix('【调研助手】：已查到山东省细则', '调研助手'), '已查到山东省细则');
  assert.equal(stripLeadingBotPrefix('[教研专家] 方案如下', '教研专家'), '方案如下');

  // 5. E2E Multi-Expert Orchestration:
  //    - create_team_group auto-includes Telo Bot as coordinator
  //    - Simultaneous 2x delegate_to_bot in 1 LLM turn executes SERIALLY
  //    - Expert #1 clarity confirmation is injected into Expert #2 (zero duplicate clarification!)
  //    - Repeated edit_project_file deduplicates attachments cleanly
  //    - Startup cleanupInterruptedRuns recovers zombie running rows
  const executionTimeline: string[] = [];
  let sheetAnalystSawConfirmedClarity = false;
  let sheetAnalystSawExpert1Output = false;
  let groupUnmentionedRoutedToTelo = false;

  const llmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const extractText = (c: unknown): string =>
        typeof c === 'string'
          ? c
          : Array.isArray(c)
            ? c.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('\n')
            : '';
      const sysText = messages
        .filter((m: any) => m.role === 'system')
        .map((m: any) => extractText(m.content))
        .join('\n');
      const lastUserIdx = [...messages].map((m: any) => m.role).lastIndexOf('user');
      const userText = lastUserIdx >= 0 ? extractText(messages[lastUserIdx]?.content) : '';
      const turnToolMsgs = messages.slice(lastUserIdx + 1).filter((m: any) => m.role === 'tool');

      const isTeloBot = sysText.includes('成员「Telo Bot」');
      const isTeachingExpert = sysText.includes('成员「教研专家」');
      const isSheetAnalyst = sysText.includes('成员「表格助手」');

      let sse = makeOpenAiSseChunks({ text: '已处理。' });

      if (userText.includes('GROUP_UNMENTIONED_PING')) {
        if (isTeloBot) groupUnmentionedRoutedToTelo = true;
        sse = makeOpenAiSseChunks({ text: isTeloBot ? 'Telo Bot 收到群内补充口径。' : '非总管误回复' });
      } else if (isTeloBot && userText.includes('PARALLEL_DELEGATE_E2E')) {
        if (turnToolMsgs.length === 0) {
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_grp_1',
                name: 'create_team_group',
                arguments: {
                  name: 'AI人培专家团',
                  memberBotIdsOrSlugs: ['teaching-expert', 'sheet-analyst']
                }
              }
            ]
          });
        } else if (turnToolMsgs.length === 1) {
          const grpOut = extractText(turnToolMsgs[0]?.content);
          const grpId = grpOut.match(/chn_[a-zA-Z0-9]+/)?.[0] || '';
          // Emit TWO delegate_to_bot tool calls in the SAME turn (simulating real parallel LLM tool emission!)
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_del_1',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'teaching-expert',
                  channelId: grpId,
                  task: '编写AI人培框架稿并确认集中实践折算学时'
                }
              },
              {
                id: 'tc_del_2',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'sheet-analyst',
                  channelId: grpId,
                  task: '按前序已确认口径核对学时汇总表'
                }
              }
            ]
          });
        } else {
          sse = makeOpenAiSseChunks({ text: '两位专家已按顺序完成接力与汇总。' });
        }
      } else if (isTeachingExpert) {
        if (turnToolMsgs.length === 0) {
          executionTimeline.push('expert1:start');
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_e1_clr',
                name: 'ask_clarification',
                arguments: {
                  title: '确认集中实践周学时口径',
                  questions: [
                    {
                      id: 'practice_hours',
                      question: '集中实践每周按多少学时折算？',
                      options: [
                        { value: '26学时/周', label: '26学时/周（山东常见口径）', recommended: true },
                        { value: '28学时/周', label: '28学时/周' }
                      ]
                    }
                  ]
                }
              }
            ]
          });
        } else if (turnToolMsgs.length === 1) {
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_e1_write',
                name: 'write_project_file',
                arguments: {
                  name: '人培方案框架.md',
                  content: '# 人工智能技术应用方案\n\n口径：待更新\n'
                }
              }
            ]
          });
        } else if (turnToolMsgs.length === 2) {
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_e1_edit1',
                name: 'edit_project_file',
                arguments: {
                  name: '人培方案框架.md',
                  target: '口径：待更新',
                  replacement: '口径：26学时/周（第一轮）'
                }
              }
            ]
          });
        } else if (turnToolMsgs.length === 3) {
          sse = makeOpenAiSseChunks({
            toolCalls: [
              {
                id: 'tc_e1_edit2',
                name: 'edit_project_file',
                arguments: {
                  name: '人培方案框架.md',
                  target: '（第一轮）',
                  replacement: '（终版核定）'
                }
              }
            ]
          });
        } else {
          executionTimeline.push('expert1:end');
          sse = makeOpenAiSseChunks({ text: '【教研专家】已完成框架稿 EXPERT1_MARKER_OK，采用26学时/周。' });
        }
      } else if (isSheetAnalyst) {
        executionTimeline.push('expert2:start');
        sheetAnalystSawConfirmedClarity =
          sysText.includes('本轮用户已确认口径') && sysText.includes('26学时/周');
        sheetAnalystSawExpert1Output = sysText.includes('EXPERT1_MARKER_OK');
        executionTimeline.push('expert2:end');
        sse = makeOpenAiSseChunks({ text: '表格助手已直接沿用26学时/周完成学时汇总，无需重复询问用户。' });
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(sse);
    });
  });
  await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', resolve));
  const llmPort = (llmServer.address() as AddressInfo).port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-orch-suite46-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: path.resolve(process.cwd(), '../..') });
  const appSrv = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(appSrv.address() as AddressInfo).port}`;

  try {
    // Login & configure local mock LLM provider
    const loginResp = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = loginResp.headers.get('set-cookie')?.split(';')[0] || '';
    const adminRow = bundle.appDb.db.prepare('SELECT id, tenant_id FROM users WHERE username = ?').get('admin') as {
      id: string;
      tenant_id: string;
    };

    const provResp = await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Local-Suite46-LLM',
        baseUrl: `http://127.0.0.1:${llmPort}/v1`,
        apiKey: 'sk-suite46',
        models: ['deepseek-flash'],
        isDefault: true
      })
    });
    assert.equal(provResp.status, 201);

    // Find Telo Bot DM channel
    const chans1 = (await (await fetch(`${base}/api/channels`, { headers: { Cookie: cookie } })).json()) as any;
    const teloDm = chans1.channels.find((c: any) => c.kind === 'dm' && c.name === 'Telo Bot');
    assert.ok(teloDm, 'Telo Bot DM channel must exist');

    // Fire parallel-delegate turn and auto-resolve Expert #1's clarity card as soon as it arrives!
    const sseResp = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: 'PARALLEL_DELEGATE_E2E 请组专家团完成AI人培方案与学时汇总',
        permission: 'accept-edits'
      })
    });
    assert.equal(sseResp.status, 200);

    const reader = sseResp.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let resolvedClarityCount = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      sseBuffer += chunk;

      // Detect clarity_required event and submit user confirmation via real REST endpoint!
      const parsedSoFar = parseSseText(sseBuffer);
      for (const ev of parsedSoFar) {
        if (ev.event === 'clarity_required' && ev.data?.id && resolvedClarityCount === 0) {
          resolvedClarityCount += 1;
          await fetch(`${base}/api/clarity/${ev.data.id}/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ answers: { practice_hours: ['26学时/周'] } })
          });
        }
      }
    }

    assert.equal(resolvedClarityCount, 1, 'Exactly one clarity card should be presented (no duplicate by Expert #2!)');
    assert.deepEqual(
      executionTimeline,
      ['expert1:start', 'expert1:end', 'expert2:start', 'expert2:end'],
      `Simultaneous delegate_to_bot calls MUST serialize strictly, got: ${JSON.stringify(executionTimeline)}`
    );
    assert.equal(sheetAnalystSawConfirmedClarity, true, 'Expert #2 must receive Expert #1 confirmed clarity in prompt');
    assert.equal(sheetAnalystSawExpert1Output, true, 'Expert #2 must receive Expert #1 group output');

    // Verify attachment deduplication (1x write + 2x edit -> only 1 attachment entry!)
    const allEvs = parseSseText(sseBuffer);
    const botDoneEv = allEvs.find((e) => e.event === 'bot_done');
    assert.ok(botDoneEv, 'Expected bot_done SSE event');
    const finalAttachments = Array.isArray(botDoneEv.data?.attachments) ? botDoneEv.data.attachments : [];
    const matchingPlanAtts = finalAttachments.filter((a: any) => a.name === '人培方案框架.md');
    assert.equal(matchingPlanAtts.length, 1, `Expected deduplicated attachment count=1, got ${matchingPlanAtts.length}`);

    // Verify created group auto-included Telo Bot AND stripped 【教研专家】 prefix in group message!
    const chans2 = (await (await fetch(`${base}/api/channels`, { headers: { Cookie: cookie } })).json()) as any;
    const teamGroup = chans2.channels.find((c: any) => c.kind === 'group' && c.name === 'AI人培专家团');
    assert.ok(teamGroup, 'Expert group must exist');
    const memberSlugs = (teamGroup.memberBots || []).map((b: any) => b.slug);
    assert.ok(memberSlugs.includes('telo-bot'), `Expert group must auto-include telo-bot, got ${JSON.stringify(memberSlugs)}`);
    assert.ok(memberSlugs.includes('teaching-expert') && memberSlugs.includes('sheet-analyst'));

    const grpMsgs = (await (
      await fetch(`${base}/api/channels/${teamGroup.id}/messages`, { headers: { Cookie: cookie } })
    ).json()) as any;
    const expert1Msg = (grpMsgs.messages || []).find((m: any) => m.senderName === '教研专家');
    assert.ok(expert1Msg, 'Expert #1 message must be synced into group channel');
    assert.equal(
      String(expert1Msg.content).startsWith('【教研专家】'),
      false,
      'Chinese 【BotName】 prefix must be stripped from persisted delegate output'
    );

    // Send un-@mentioned message in the expert group -> MUST route to Telo Bot (NOT teaching-expert)!
    const grpPingResp = await fetch(`${base}/api/channels/${teamGroup.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: 'GROUP_UNMENTIONED_PING 按山东省标准执行' })
    });
    assert.equal(grpPingResp.status, 200);
    await grpPingResp.text();
    assert.equal(groupUnmentionedRoutedToTelo, true, 'Un-@mentioned group message must route to Telo Bot coordinator');

    // 6. Startup zombie recovery (cleanupInterruptedRuns)
    const now = new Date().toISOString();
    bundle.appDb.db
      .prepare(
        `INSERT INTO agent_runs (id, tenant_id, user_id, bot_id, bot_name, avatar_style, source_type, source_id, source_title, task_preview, model, status, started_at)
         VALUES ('run_zombie_1', ?, ?, NULL, '表格助手', 'sheet-amber', 'delegate', 'sub_z1', 'test', 'zombie', 'deepseek-flash', 'running', ?)`
      )
      .run(adminRow.tenant_id, adminRow.id, now);
    bundle.appDb.db
      .prepare(
        `INSERT INTO clarity_requests (id, tenant_id, user_id, source_type, source_id, title, subtitle, questions_json, status, created_at)
         VALUES ('clr_zombie_1', ?, ?, 'messages', 'sub_z1', 'zombie', '', '[]', 'pending', ?)`
      )
      .run(adminRow.tenant_id, adminRow.id, now);
    bundle.appDb.db
      .prepare(
        `INSERT INTO tool_approvals (id, tenant_id, user_id, session_id, tool_name, summary, args_preview, status, created_at)
         VALUES ('apr_zombie_1', ?, ?, 'sub_z1', 'write_project_file', 'zombie', '{}', 'pending', ?)`
      )
      .run(adminRow.tenant_id, adminRow.id, now);

    const recovered = cleanupInterruptedRuns(bundle.appDb);
    assert.ok(recovered.abortedRuns >= 1);
    assert.ok(recovered.skippedClarities >= 1);
    assert.ok(recovered.rejectedApprovals >= 1);

    const zRun = bundle.appDb.db.prepare("SELECT status FROM agent_runs WHERE id = 'run_zombie_1'").get() as {
      status: string;
    };
    const zClr = bundle.appDb.db.prepare("SELECT status FROM clarity_requests WHERE id = 'clr_zombie_1'").get() as {
      status: string;
    };
    const zApr = bundle.appDb.db.prepare("SELECT status FROM tool_approvals WHERE id = 'apr_zombie_1'").get() as {
      status: string;
    };
    assert.equal(zRun.status, 'aborted');
    assert.equal(zClr.status, 'skipped');
    assert.equal(zApr.status, 'rejected');
  } finally {
    await new Promise<void>((resolve) => appSrv.close(() => resolve()));
    await new Promise<void>((resolve) => llmServer.close(() => resolve()));
    bundle.appDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
