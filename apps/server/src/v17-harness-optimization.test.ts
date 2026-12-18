import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';
import {
  applyHarnessContextTransform,
  getSkillHealthSummary,
  HarnessGuard,
  recordSkillRunTelemetry,
  sanitizeTelemetryIdentifier
} from './harness.js';
import {
  buildConnectorToolsForUser,
  getMcpConnectorHealth,
  preflightMcpConnectorHealth,
  recordMcpConnectorFailure,
  recordMcpConnectorSuccess,
  resetMcpConnectorHealth
} from './connectors.js';
import { compareEvalRuns, computeMultiTrialMetrics } from './biz-eval.js';
import { getBotByIdOrSlug } from './bots.js';
import type { AppDatabase } from './db.js';
import type { UserDTO } from '@teachcub/shared';
import { MAX_TOTAL_DELEGATIONS_PER_TURN } from './pi-runtime.js';

function getSeedAdmin(appDb: AppDatabase): UserDTO {
  const row = appDb.db
    .prepare("SELECT id, tenant_id, username, display_name, role, auth_source, created_at FROM users WHERE username = 'admin' LIMIT 1")
    .get() as { id: string; tenant_id: string; username: string; display_name: string; role: string; auth_source: string; created_at: string };
  return {
    id: row.id,
    tenantId: row.tenant_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role as UserDTO['role'],
    authSource: row.auth_source as UserDTO['authSource'],
    createdAt: row.created_at
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

async function loginCookie(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(res.status, 200, `login failed for ${username}`);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

// ============================================================================
// Item 1: Real Usage Pressure + Phase-Boundary Compaction + Delegation Wall Budget
// ============================================================================

test('Suite 54.1: Real API usage + phase-boundary compaction avoids mid-draft amnesia & orphan toolResult', async () => {
  const guard = new HarnessGuard({
    contextCompactTriggerChars: 120_000, // high char threshold so ONLY real usage triggers compaction
    contextPhaseCompactRatio: 0.5,
    contextHardCompactRatio: 0.72,
    contextHighWatermarkRatio: 0.85
  });

  // 55% real window occupancy (50k input + 5k cacheRead of 100k window) -> below hard 72%, above phase 50%
  guard.recordTurnUsage(50_000, 1_200, { cacheReadTokens: 5_000 });
  assert.ok(Math.abs(guard.getContextOccupancyRatio(100_000) - 0.55) < 0.001);

  const msgs: any[] = [
    { role: 'system', content: 'SYSTEM_BASE', timestamp: 1 },
    ...Array.from({ length: 12 }, (_, i) => ({
      role: i === 6 ? 'toolResult' : i % 2 === 0 ? 'user' : 'assistant',
      content: `第 ${i + 1} 条工作消息：已确认总学分 160，继续处理。`,
      timestamp: i + 10
    }))
  ];

  // Without a completed phase boundary tool, 55% occupancy must NOT aggressively compact mid-draft
  const untouched = await applyHarnessContextTransform(msgs, guard, 100_000);
  assert.equal(untouched.length, msgs.length, 'must NOT compact at 55% mid-draft before phase boundary');
  assert.equal(guard.harnessEvents.length, 0);

  // Once a milestone tool succeeds (e.g. export_office_document), phase-boundary compaction fires cleanly
  guard.recordToolOutcome('export_office_document', false);
  assert.equal(guard.phaseBoundaryPending, true);

  const compacted = await applyHarnessContextTransform(msgs, guard, 100_000);
  assert.equal((compacted[0] as any).role, 'system', 'must preserve leading system prompt');
  assert.ok(compacted.length < msgs.length, 'must compact messages at phase boundary');
  assert.ok(
    guard.harnessEvents.includes('context_phase_compacted'),
    `expected context_phase_compacted, got ${JSON.stringify(guard.harnessEvents)}`
  );
  assert.equal(guard.phaseBoundaryPending, false, 'phase boundary flag must be consumed');
  assert.notEqual(
    (compacted[2] as any)?.role,
    'toolResult',
    'must never leave an orphaned toolResult at the head of recent messages'
  );
  assert.match(String((compacted[1] as any).content), /阶段边界自动压缩.*Word\/Excel 导出完成/);
});

test('Suite 54.2: High-watermark (>=85% occupancy or near maxTurns) injects one-time convergence directive', async () => {
  const guard = new HarnessGuard({
    maxTurns: 10,
    contextCompactTriggerChars: 200_000,
    contextHighWatermarkRatio: 0.85
  });
  guard.recordTurnUsage(88_000, 1_500);

  const shortMsgs: any[] = [
    { role: 'system', content: 'SYS', timestamp: 1 },
    { role: 'user', content: '继续处理长任务', timestamp: 2 },
    { role: 'assistant', content: '正在处理', timestamp: 3 }
  ];

  const first = await applyHarnessContextTransform(shortMsgs, guard, 100_000);
  assert.ok(guard.harnessEvents.includes('context_high_watermark_converge'));
  assert.equal(first.length, shortMsgs.length + 1);
  assert.match(String((first[1] as any).content), /Harness 高水位收敛指令.*88%/);

  // Must NOT inject duplicate convergence directive on subsequent turns
  const second = await applyHarnessContextTransform(first, guard, 100_000);
  assert.equal(second.length, first.length, 'high-watermark directive must fire at most once');
});

test('Suite 54.3: runDelegationPaused pauses active clock while accurately tracking merged parallel wall time', async () => {
  const guard = new HarnessGuard({ delegationWallBudgetMs: 500 });
  assert.equal(MAX_TOTAL_DELEGATIONS_PER_TURN, 4);

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  await Promise.all([
    guard.runDelegationPaused(() => sleep(90)),
    guard.runDelegationPaused(() => sleep(120))
  ]);

  const activeMs = guard.getElapsedActiveMs();
  const wallMs = guard.getDelegationWallMs();
  assert.ok(wallMs >= 95 && wallMs < 240, `Expected merged parallel wall time ~120ms, got ${wallMs}ms`);
  assert.ok(activeMs < 80, `Expected coordinator active clock paused during delegation, got ${activeMs}ms`);
});

// ============================================================================
// Item 2: Privacy-Safe Skill Telemetry + Admin Health API + Baseline/Trials Eval
// ============================================================================

test('Suite 54.4: Skill telemetry sanitizes IDs (zero PII), aggregates health, and guards Admin API', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-skt-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  const srv = http.createServer(bundle.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    // Identifier hygiene
    assert.equal(sanitizeTelemetryIdentifier('fin-budget'), 'fin-budget');
    assert.equal(sanitizeTelemetryIdentifier('user prompt with spaces and secret'), null);
    assert.equal(sanitizeTelemetryIdentifier('a'.repeat(100)), null);

    const admin = getSeedAdmin(bundle.appDb);
    const inserted = recordSkillRunTelemetry(bundle.appDb, [
      {
        tenantId: admin.tenantId,
        runId: 'run_1',
        skillSlug: 'docx',
        botSlug: 'doc-writer',
        triggerMode: 'auto',
        outcome: 'done',
        reworkTriggered: false,
        durationMs: 12000
      },
      {
        tenantId: admin.tenantId,
        runId: 'run_2',
        skillSlug: 'docx',
        botSlug: 'doc-writer',
        triggerMode: 'manual_cmd',
        outcome: 'done',
        reworkTriggered: false,
        durationMs: 18000
      },
      {
        tenantId: admin.tenantId,
        runId: 'run_3',
        skillSlug: 'bid-commercial',
        botSlug: 'bid-specialist',
        triggerMode: 'tool_load',
        outcome: 'error',
        reworkTriggered: true,
        durationMs: 45000
      },
      {
        tenantId: admin.tenantId,
        runId: 'run_4',
        skillSlug: 'bid-commercial',
        botSlug: 'bid-specialist',
        triggerMode: 'ref_read',
        outcome: 'done',
        reworkTriggered: true,
        durationMs: 35000
      },
      {
        tenantId: admin.tenantId,
        runId: 'run_bad',
        skillSlug: 'free text prompt MUST BE DROPPED',
        botSlug: 'doc-writer',
        triggerMode: 'auto',
        outcome: 'done',
        durationMs: 100
      }
    ]);
    assert.equal(inserted, 4, 'Invalid prompt-like skillSlug must be dropped');

    // Configure a deterministic mock provider so runSessionTurn executes end-to-end
    const adminCookie = await loginCookie(baseUrl, 'admin', 'admin123');
    const provRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'MockEval',
        baseUrl: 'mock://local',
        apiKey: 'mock-key',
        models: ['deepseek-flash'],
        isDefault: true
      })
    });
    assert.equal(provRes.status, 201);

    // Run a real mock session turn with /skill:docx to verify live runtime telemetry capture
    const docBot = getBotByIdOrSlug(bundle.appDb, admin.tenantId, 'doc-writer')!;
    await bundle.runtime.runSessionTurn({
      user: admin,
      sessionId: 'sess_skt_live',
      projectId: null,
      selectedExpertId: null,
      selectedKbIds: [],
      mode: 'agent',
      permission: 'accept-edits',
      modelId: 'deepseek-flash',
      thinkingLevel: 'default',
      history: [],
      userContent: '/skill:docx 帮我拟一份简短通知',
      bot: docBot,
      emit: () => {}
    });

    // Direct helper check
    const summary = getSkillHealthSummary(bundle.appDb, admin.tenantId, { days: 30 });
    const docxItem = summary.skills.find((s) => s.skillSlug === 'docx');
    const bidItem = summary.skills.find((s) => s.skillSlug === 'bid-commercial');
    assert.ok(docxItem && docxItem.totalRuns >= 3, 'docx must include manual_cmd live telemetry');
    assert.equal(docxItem.status, 'healthy');
    assert.ok(docxItem.triggerBreakdown.manual_cmd >= 2);
    assert.ok(bidItem && bidItem.status === 'watch', '50% success + 100% rework must flag watch');

    // Admin API auth check: admin succeeds, normal user gets 403
    const apiRes = await fetch(`${baseUrl}/api/admin/skills/health?days=30`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(apiRes.status, 200);
    const body = (await apiRes.json()) as {
      totalCatalogSkills: number;
      activeSkillCount: number;
      unusedSkillCount: number;
      watchSkillCount: number;
      totalSkillRuns: number;
    };
    assert.ok(body.totalCatalogSkills >= 70, `Expected >=70 catalog skills, got ${body.totalCatalogSkills}`);
    assert.ok(body.activeSkillCount >= 2);
    assert.ok(body.unusedSkillCount >= 60);
    assert.equal(body.watchSkillCount, 1);

    // Register normal user and confirm 403
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'normal_skt_u', password: 'Password123!', displayName: '普通老师' })
    });
    assert.equal(reg.status, 201);
    const userCookie = reg.headers.get('set-cookie')!.split(';')[0]!;
    const forbidden = await fetch(`${baseUrl}/api/admin/skills/health`, {
      headers: { Cookie: userCookie }
    });
    assert.equal(forbidden.status, 403);
  } finally {
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 54.5: compareEvalRuns & computeMultiTrialMetrics compute promotion verdict and pass@k / pass^k', () => {
  const baseline = [
    { id: 'S1', passed: false, durationSec: 240, scores: { total: 3 } },
    { id: 'S3', passed: true, durationSec: 310, scores: { total: 4 } },
    { id: 'S5', passed: false, durationSec: 660, scores: { total: 0 } }
  ];
  const improved = [
    { id: 'S1', passed: true, durationSec: 200, scores: { total: 4 } },
    { id: 'S3', passed: true, durationSec: 90, scores: { total: 4 } },
    { id: 'S5', passed: true, durationSec: 160, scores: { total: 4 } }
  ];
  const cmpPromote = compareEvalRuns(improved, baseline, 'v0.15.0');
  assert.equal(cmpPromote.pairedCount, 3);
  assert.equal(cmpPromote.scoreDelta, 5);
  assert.equal(cmpPromote.wins, 3);
  assert.equal(cmpPromote.losses, 0);
  assert.equal(cmpPromote.regressedIds.length, 0);
  assert.equal(cmpPromote.promotionVerdict, 'promote');
  assert.ok(cmpPromote.avgDurationDeltaSec < -200);

  const regressed = [
    { id: 'S1', passed: false, durationSec: 240, scores: { total: 2 } },
    { id: 'S3', passed: true, durationSec: 310, scores: { total: 4 } },
    { id: 'S5', passed: false, durationSec: 660, scores: { total: 0 } }
  ];
  const cmpRegress = compareEvalRuns(regressed, baseline, 'v0.15.0');
  assert.equal(cmpRegress.promotionVerdict, 'regress');
  assert.deepEqual(cmpRegress.regressedIds, ['S1']);

  const mt = computeMultiTrialMetrics([
    { id: 'S1', trialResults: [{ passed: true }, { passed: true }, { passed: true }] },
    { id: 'S2', trialResults: [{ passed: false }, { passed: true }, { passed: true }] },
    { id: 'S3', trialResults: [{ passed: false }, { passed: false }, { passed: false }] }
  ]);
  assert.equal(mt.trialsPerScenario, 3);
  assert.equal(mt.passAt1Pct, 33.3);
  assert.equal(mt.passAtKPct, 66.7);
  assert.equal(mt.passCaretKPct, 33.3);
});

// ============================================================================
// Item 3: MCP Connector Health Preflight, Exponential Backoff & Auto-Reset
// ============================================================================

test('Suite 54.6: MCP health preflight caches healthy, exponentially backs off failures, short-circuits dead calls, and resets on PATCH', async () => {
  const prevLocal = process.env.TELO_ALLOW_LOCAL_MCP;
  process.env.TELO_ALLOW_LOCAL_MCP = '1';
  resetMcpConnectorHealth();

  let serverMode: 'ok' | 'http503' | 'http401' = 'ok';
  let hits = 0;

  const mockMcp = http.createServer((req, res) => {
    hits += 1;
    if (req.method === 'HEAD') {
      res.writeHead(serverMode === 'http503' ? 503 : 200);
      res.end();
      return;
    }
    if (serverMode === 'http401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid token' }));
      return;
    }
    if (serverMode === 'http503') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'service unavailable' }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { id?: number; method?: string };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (parsed.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'MockMCP', version: '1.0' } } }));
      } else if (parsed.method === 'tools/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { tools: [{ name: 'ping', description: 'Ping test', inputSchema: { type: 'object', properties: {} } }] } }));
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { content: [{ type: 'text', text: 'PONG_OK' }] } }));
      }
    });
  });

  await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
  const mcpPort = (mockMcp.address() as AddressInfo).port;
  const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-mcp-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  const appSrv = http.createServer(bundle.app);
  await new Promise<void>((resolve) => appSrv.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(appSrv.address() as AddressInfo).port}`;

  try {
    const admin = getSeedAdmin(bundle.appDb);
    const cookie = await loginCookie(baseUrl, 'admin', 'admin123');

    const createRes = await fetch(`${baseUrl}/api/connectors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '健康探测测试MCP',
        endpointUrl: mcpUrl,
        transport: 'http',
        authType: 'none',
        autoTest: true
      })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { connector: { id: string } };
    const connId = created.connector.id;

    // 1. After successful autoTest, health is cached healthy -> preflight skips network (cached=true)
    const h0 = getMcpConnectorHealth(connId);
    assert.equal(h0?.status, 'healthy');
    const row = bundle.appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ?')
      .get(connId) as any;
    const hitsBeforeCached = hits;
    const preOk = await preflightMcpConnectorHealth(row);
    assert.equal(preOk.ok, true);
    if (preOk.ok) assert.equal(preOk.cached, true);
    assert.equal(hits, hitsBeforeCached, 'Fresh healthy cache must not make extra HEAD probes');

    // 2. Real tool call succeeds when server is OK
    const tools = buildConnectorToolsForUser(bundle.appDb, admin.tenantId, admin.id);
    assert.equal(tools.length, 1);
    const res1 = await tools[0]!.execute('tc1', {}, undefined as any, undefined as any);
    assert.match(String((res1.content[0] as any)?.text), /PONG_OK/);

    // 3. Server starts returning 401 -> failure recorded with authError=true & exponential backoff
    serverMode = 'http401';
    const resFail = await tools[0]!.execute('tc2', {}, undefined as any, undefined as any);
    assert.equal((resFail as any).isError, true);
    assert.match(String((resFail.content[0] as any)?.text), /鉴权异常/);
    const hFail = getMcpConnectorHealth(connId);
    assert.equal(hFail?.status, 'unhealthy');
    assert.equal(hFail?.authError, true);
    assert.equal(hFail?.consecutiveFailures, 1);

    // 4. Subsequent call during backoff must short-circuit in 0ms with ZERO network hits!
    const hitsBeforeBackoff = hits;
    const resSkip = await tools[0]!.execute('tc3', {}, undefined as any, undefined as any);
    assert.equal(hits, hitsBeforeBackoff, 'Backoff must short-circuit without touching remote MCP server');
    assert.equal((resSkip as any).isError, true);
    assert.equal((resSkip.details as any)?.skippedByBackoff, true);
    assert.match(String((resSkip.content[0] as any)?.text), /故障退避中/);

    // 5. Verify exponential backoff progression helper (30s -> 60s -> 120s)
    const tBase = 1_000_000;
    resetMcpConnectorHealth('exp_test');
    const f1 = recordMcpConnectorFailure('exp_test', new Error('503'), { nowMs: tBase, baseBackoffMs: 30_000 });
    const f2 = recordMcpConnectorFailure('exp_test', new Error('503'), { nowMs: tBase, baseBackoffMs: 30_000 });
    const f3 = recordMcpConnectorFailure('exp_test', new Error('503'), { nowMs: tBase, baseBackoffMs: 30_000 });
    assert.equal(f1.backoffUntil - tBase, 30_000);
    assert.equal(f2.backoffUntil - tBase, 60_000);
    assert.equal(f3.backoffUntil - tBase, 120_000);
    recordMcpConnectorSuccess('exp_test', tBase + 10);
    assert.equal(getMcpConnectorHealth('exp_test')?.consecutiveFailures, 0);

    // 6. Fixing auth/secret via PATCH /api/connectors/:id immediately clears backoff so next call works!
    serverMode = 'ok';
    const patchRes = await fetch(`${baseUrl}/api/connectors/${connId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ authType: 'bearer', secret: 'fresh-valid-token' })
    });
    assert.equal(patchRes.status, 200);
    assert.equal(getMcpConnectorHealth(connId), null, 'PATCH connection change must reset backoff immediately');

    const resRecovered = await tools[0]!.execute('tc4', {}, undefined as any, undefined as any);
    assert.match(String((resRecovered.content[0] as any)?.text), /PONG_OK/);
    assert.equal(getMcpConnectorHealth(connId)?.status, 'healthy');
  } finally {
    if (prevLocal === undefined) delete process.env.TELO_ALLOW_LOCAL_MCP;
    else process.env.TELO_ALLOW_LOCAL_MCP = prevLocal;
    resetMcpConnectorHealth();
    mockMcp.closeAllConnections?.();
    await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
    appSrv.closeAllConnections?.();
    await new Promise<void>((resolve) => appSrv.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
