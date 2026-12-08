import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { buildConnectorToolsForUser } from './connectors.js';
import { buildPluginWorkspaceTools } from './plugins.js';
import { getBotByIdOrSlug } from './bots.js';

interface JsonApiResp {
  status: number;
  json: any;
  cookie: string;
}

function makeApi(base: string) {
  return async (
    route: string,
    opts: { method?: string; cookie?: string; body?: unknown } = {}
  ): Promise<JsonApiResp> => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0]! : '';
    return { status: res.status, json, cookie };
  };
}

function startMockMcpServer(): Promise<{
  server: http.Server;
  baseUrl: string;
  calls: Array<{ endpoint: string; method: string; auth?: string; customKey?: string }>;
}> {
  const calls: Array<{ endpoint: string; method: string; auth?: string; customKey?: string }> = [];

  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body: any = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }

      const rpcMethod = String(body.method || '');
      const rpcId = body.id ?? null;
      const authHeader = req.headers.authorization;
      const customKey = req.headers['x-custom-key'] as string | undefined;
      calls.push({ endpoint: urlPath, method: rpcMethod, auth: authHeader, customKey });

      if (urlPath === '/mcp-json') {
        if (authHeader !== 'Bearer sk-mcp-secret-987654321') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Unauthorized Bearer Token' } }));
          return;
        }
        if (rpcMethod === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        if (rpcMethod === 'initialize') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Mcp-Session-Id': 'mock-json-session-01'
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'MockCampusJSON', version: '1.0.0' }
              }
            })
          );
          return;
        }
        if (rpcMethod === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                tools: [
                  {
                    name: 'campus_lookup',
                    description: '查询模拟高校专业目录与学分要求',
                    inputSchema: {
                      type: 'object',
                      properties: { query: { type: 'string', description: '查询词' } },
                      required: ['query']
                    }
                  },
                  {
                    name: 'paper_digest',
                    description: '提取学术论文摘要要点',
                    inputSchema: {
                      type: 'object',
                      properties: { doi: { type: 'string' } },
                      required: ['doi']
                    }
                  }
                ]
              }
            })
          );
          return;
        }
        if (rpcMethod === 'tools/call') {
          const toolName = String(body.params?.name || '');
          const args = body.params?.arguments || {};
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                content: [
                  {
                    type: 'text',
                    text: `[MockJSON:${toolName}] 命中查询「${String(args.query || args.doi || '')}」，总学分要求 160 学分`
                  }
                ],
                isError: false
              }
            })
          );
          return;
        }
      }

      if (urlPath === '/mcp-sse') {
        if (customKey !== 'sse-key-777') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Forbidden custom key' } }));
          return;
        }
        if (rpcMethod === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        const sendSse = (payload: unknown, extraHeaders: Record<string, string> = {}) => {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            ...extraHeaders
          });
          res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
          res.end();
        };

        if (rpcMethod === 'initialize') {
          sendSse(
            {
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'MockCampusSSE', version: '2.0.0' }
              }
            },
            { 'Mcp-Session-Id': 'mock-sse-session-02' }
          );
          return;
        }
        if (rpcMethod === 'tools/list') {
          sendSse({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              tools: [
                {
                  name: 'sse_translate',
                  description: '通过 SSE 流式协议执行学术术语翻译',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text']
                  }
                }
              ]
            }
          });
          return;
        }
        if (rpcMethod === 'tools/call') {
          const args = body.params?.arguments || {};
          sendSse({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [
                {
                  type: 'text',
                  text: `[MockSSE:sse_translate] 译文：${String(args.text || '')} -> Outcome-Based Education`
                }
              ]
            }
          });
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId, error: { code: -32601, message: 'Method not found' } }));
    });
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, calls });
    });
    server.once('error', reject);
  });
}

test('Suite 38 (v0.10.0): Real MCP Connectors (HTTP JSON + SSE, presets, JSON import, live tools/call, SSRF guard, cross-user isolation & default inheritance)', async () => {
  const prevAllowLocal = process.env.TELO_ALLOW_LOCAL_MCP;
  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  delete process.env.TELO_ALLOW_LOCAL_MCP;
  delete process.env.TELO_RUNTIME_TARGET;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-connectors-test-'));
  const mockMcp = await startMockMcpServer();
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = await new Promise<ReturnType<typeof bundle.app.listen>>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });

  try {
    const port = (httpServer.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const api = makeApi(base);

    // Login as default admin
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.cookie;
    const adminUser = loginRes.json.user;

    // Register a second isolated user
    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_iso_b', password: 'Password123!', displayName: '隔离测试教师B' }
    });
    assert.equal(regB.status, 201);
    const userBCookie = regB.cookie;
    const userB = regB.json.user;

    // 1. Curated 10 presets catalog check
    const listInit = await api('/api/connectors', { cookie: adminCookie });
    assert.equal(listInit.status, 200);
    assert.equal(listInit.json.presets.length, 10, 'Should expose 10 curated MCP presets');
    assert.equal(listInit.json.connectors.length, 0);
    const presetCategories = new Set(listInit.json.presets.map((p: any) => p.category));
    for (const expectedCat of ['联网与搜索', '学术与知识', '办公与协同', '绘图与工具']) {
      assert.ok(presetCategories.has(expectedCat), `Presets should cover category ${expectedCat}`);
    }
    for (const p of listInit.json.presets) {
      assert.ok(p.presetId && p.name && p.summary && p.defaultEndpointUrl && p.authType && p.authHint && p.docsUrl);
      assert.equal(typeof p.requiresKey, 'boolean');
    }

    // 2. Strict SSRF protection when TELO_ALLOW_LOCAL_MCP is NOT set
    const ssrfLocal = await api('/api/connectors', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '被拦截回环服务',
        endpointUrl: `${mockMcp.baseUrl}/mcp-json`
      }
    });
    assert.equal(ssrfLocal.status, 400, '127.0.0.1 must be blocked without TELO_ALLOW_LOCAL_MCP=1');
    assert.match(String(ssrfLocal.json.error || ''), /安全策略已拦截/);

    const ssrfMeta = await api('/api/connectors', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '被拦截元数据服务',
        endpointUrl: 'http://169.254.169.254/latest/meta-data/'
      }
    });
    assert.equal(ssrfMeta.status, 400, '169.254.169.254 metadata address must always be blocked');
    assert.match(String(ssrfMeta.json.error || ''), /安全策略已拦截/);

    const ssrfImport = await api('/api/connectors/import-json', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        json: JSON.stringify({
          mcpServers: {
            blocked: { url: `${mockMcp.baseUrl}/mcp-json` }
          }
        })
      }
    });
    assert.equal(ssrfImport.status, 400, 'JSON import of 127.0.0.1 must also be blocked without local flag');

    // 3. Enable TELO_ALLOW_LOCAL_MCP=1 for local MCP testing
    process.env.TELO_ALLOW_LOCAL_MCP = '1';

    // Cloud metadata IP MUST STILL be blocked even when local MCP is allowed
    const ssrfMetaStillBlocked = await api('/api/connectors', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '元数据仍应拦截',
        endpointUrl: 'http://169.254.169.254/latest/meta-data/'
      }
    });
    assert.equal(ssrfMetaStillBlocked.status, 400);

    // 4. Create custom HTTP JSON MCP connector with Bearer secret + autoTest
    const createJsonRes = await api('/api/connectors', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '教务模拟 MCP',
        description: '本地 JSON-RPC 测试服务',
        category: '学术与知识',
        endpointUrl: `${mockMcp.baseUrl}/mcp-json`,
        authType: 'bearer',
        secret: 'sk-mcp-secret-987654321',
        autoTest: true
      }
    });
    assert.equal(createJsonRes.status, 201);
    const jsonConn = createJsonRes.json.connector;
    assert.equal(createJsonRes.json.test.ok, true);
    assert.equal(jsonConn.status, 'connected');
    assert.equal(jsonConn.hasSecret, true);
    assert.ok(jsonConn.secretMasked.includes('••••'), 'Secret must be masked');
    assert.ok(
      !JSON.stringify(createJsonRes.json).includes('sk-mcp-secret-987654321'),
      'Plaintext secret must NEVER be returned in API response'
    );
    assert.equal(jsonConn.tools.length, 2);
    assert.deepEqual(
      jsonConn.tools.map((t: any) => t.name),
      ['campus_lookup', 'paper_digest']
    );

    // 5. Batch import standard mcpServers JSON (1 SSE HTTP remote + 1 local stdio command)
    const importRes = await api('/api/connectors/import-json', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        json: JSON.stringify({
          mcpServers: {
            'sse-academic': {
              url: `${mockMcp.baseUrl}/mcp-sse`,
              headers: {
                'x-custom-key': 'sse-key-777'
              }
            },
            'local-fs-stdio': {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']
            }
          }
        })
      }
    });
    assert.equal(importRes.status, 201);
    assert.equal(importRes.json.imported.length, 1, 'Should import the HTTP/SSE remote server');
    assert.equal(importRes.json.skipped.length, 1, 'Should skip the local stdio command server');
    assert.equal(importRes.json.skipped[0].name, 'local-fs-stdio');
    assert.match(importRes.json.skipped[0].reason, /桌面端/);
    assert.ok(
      !JSON.stringify(importRes.json).includes('sse-key-777'),
      'Imported header secret must NEVER be returned in plaintext'
    );
    const sseConn = importRes.json.imported[0];
    assert.equal(sseConn.authType, 'api_key_header');
    assert.equal(sseConn.authHeaderName, 'x-custom-key');
    assert.equal(sseConn.hasSecret, true);

    // 6. One-click test on SSE connector -> parses text/event-stream data: frames
    const testSseRes = await api(`/api/connectors/${sseConn.id}/test`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(testSseRes.status, 200);
    assert.equal(testSseRes.json.ok, true);
    assert.equal(testSseRes.json.serverName, 'MockCampusSSE');
    assert.equal(testSseRes.json.tools.length, 1);
    assert.equal(testSseRes.json.tools[0].name, 'sse_translate');

    // 7. buildConnectorToolsForUser -> real remote tools/call for both JSON & SSE connectors
    const liveTools = buildConnectorToolsForUser(bundle.appDb, adminUser.tenantId, adminUser.id);
    assert.equal(liveTools.length, 3, 'Should expose 2 JSON tools + 1 SSE tool');
    const lookupTool = liveTools.find((t) => t.name.endsWith('_campus_lookup'));
    const translateTool = liveTools.find((t) => t.name.endsWith('_sse_translate'));
    assert.ok(lookupTool && lookupTool.name.startsWith('mcp_'), 'Tool name must match mcp_<shortId>_<name>');
    assert.ok(lookupTool.label.includes('教务模拟 MCP'), 'Tool label must include Chinese connector name');
    assert.ok(translateTool && translateTool.name.startsWith('mcp_'));

    const lookupOut = await lookupTool.execute('call-1', { query: '计算机科学与技术' } as any);
    assert.ok(!(lookupOut as any).isError);
    assert.match((lookupOut.content[0] as any).text, /160 学分/);

    const sseOut = await translateTool.execute('call-2', { text: '成果导向教育' } as any);
    assert.ok(!(sseOut as any).isError);
    assert.match((sseOut.content[0] as any).text, /Outcome-Based Education/);

    // 8. Verify disabling a connector immediately unloads its tools
    const disableJson = await api(`/api/connectors/${jsonConn.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { enabled: false }
    });
    assert.equal(disableJson.status, 200);
    assert.equal(disableJson.json.connector.enabled, false);
    const toolsAfterDisable = buildConnectorToolsForUser(bundle.appDb, adminUser.tenantId, adminUser.id);
    assert.equal(toolsAfterDisable.length, 1, 'Disabled connector tools must unload immediately');
    assert.ok(toolsAfterDisable[0]!.name.endsWith('_sse_translate'));

    // 9. Call-time SSRF guard: if TELO_ALLOW_LOCAL_MCP is later unset, executing or re-testing 127.0.0.1 is blocked
    delete process.env.TELO_ALLOW_LOCAL_MCP;
    const blockedExec = await toolsAfterDisable[0]!.execute('call-blocked', { text: 'test' } as any);
    assert.equal((blockedExec as any).isError, true);
    assert.match((blockedExec.content[0] as any).text, /安全策略已拦截/);
    const blockedRetest = await api(`/api/connectors/${sseConn.id}/test`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(blockedRetest.status, 200);
    assert.equal(blockedRetest.json.ok, false);
    assert.match(String(blockedRetest.json.message || ''), /安全策略已拦截/);
    process.env.TELO_ALLOW_LOCAL_MCP = '1';

    // 10. Cross-user strict isolation (User B cannot see, test, update or delete Admin's connectors)
    const userBList = await api('/api/connectors', { cookie: userBCookie });
    assert.equal(userBList.status, 200);
    assert.equal(userBList.json.connectors.length, 0, 'User B must not see Admin connectors');
    assert.equal(buildConnectorToolsForUser(bundle.appDb, userB.tenantId, userB.id).length, 0);

    const userBPatch = await api(`/api/connectors/${jsonConn.id}`, {
      method: 'PATCH',
      cookie: userBCookie,
      body: { name: '越权篡改' }
    });
    assert.equal(userBPatch.status, 404);

    const userBTest = await api(`/api/connectors/${sseConn.id}/test`, {
      method: 'POST',
      cookie: userBCookie
    });
    assert.equal(userBTest.status, 404);

    const userBDel = await api(`/api/connectors/${jsonConn.id}`, {
      method: 'DELETE',
      cookie: userBCookie
    });
    assert.equal(userBDel.status, 404);

    // 11. Platform base tools (previously hardcoded plugins) always available without manual install
    const projB = await api('/api/projects', {
      method: 'POST',
      cookie: userBCookie,
      body: { name: '基础工具默认可用测试项目' }
    });
    assert.equal(projB.status, 201);
    const baseToolsB = buildPluginWorkspaceTools(
      bundle.appDb,
      userB,
      projB.json.project.id,
      () => {}
    );
    const baseToolNames = new Set(baseToolsB.map((t) => t.name));
    for (const expectedTool of [
      'fetch_url',
      'format_academic_citation',
      'search_project_files',
      'edit_project_file',
      'export_ics_calendar',
      'generate_quiz_sheet',
      'analyze_csv_table'
    ]) {
      assert.ok(baseToolNames.has(expectedTool), `Platform base tool ${expectedTool} must always be available`);
    }

    // 12. All-Bot default inheritance check: specialist Bot with restricted toolIds inherits enabled MCP tools & load_skill_guide
    const specialistBot = getBotByIdOrSlug(bundle.appDb, adminUser.tenantId, 'doc-writer');
    assert.ok(specialistBot, 'Specialist bot doc-writer should exist');
    assert.equal(specialistBot.toolMode, 'selected');
    const wsToolsForSpecialist = (bundle.runtime as any).buildWorkspaceTools({
      user: adminUser,
      sessionId: 'test-inherit-sess',
      sourceType: 'session',
      sourceTitle: '继承校验',
      projectId: null,
      selectedKbIds: [],
      emit: () => {},
      bot: specialistBot,
      mode: 'agent',
      permission: 'accept-edits',
      fallbackModelId: 'mock-pi-v1',
      fallbackThinking: 'default',
      delegateDepth: 0,
      delegateTraces: [],
      attachments: [],
      guard: { truncateToolText: (s: string) => s }
    }) as Array<{ name: string }>;
    const specToolNames = new Set(wsToolsForSpecialist.map((t) => t.name));
    assert.ok(
      Array.from(specToolNames).some((n) => n.startsWith('mcp_') && n.endsWith('_sse_translate')),
      'Specialist bot must automatically inherit enabled MCP connector tools'
    );
    assert.ok(specToolNames.has('load_skill_guide'), 'Specialist bot must have load_skill_guide for general skill inheritance');

    // 13. Delete connector cleanup
    const delJson = await api(`/api/connectors/${jsonConn.id}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    assert.equal(delJson.status, 200);
    const listAfterDel = await api('/api/connectors', { cookie: adminCookie });
    assert.equal(listAfterDel.json.connectors.length, 1);
  } finally {
    if (prevAllowLocal === undefined) delete process.env.TELO_ALLOW_LOCAL_MCP;
    else process.env.TELO_ALLOW_LOCAL_MCP = prevAllowLocal;
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;

    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockMcp.server.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
