import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { initDatabase } from './db.js';
import { createServer } from './app.js';
import { ensureTenantDefaultBots, listBotsForUser, resetBuiltInBotForUser } from './bots.js';
import {
  buildCompactSkillsSummary,
  extractRunResultSummary,
  isSkillAllowedForBot,
  listBotNotesForUser,
  migrateLegacyBotWikiPagesToNotes,
  selectAutoInjectedSkills,
  upsertBotNoteForUser
} from './bot-intelligence.js';
import { listSkillsForUser } from './catalog.js';
import { buildConnectorToolsForUser } from './connectors.js';
import { isToolDisabledByCapabilityPolicy } from './harness.js';
import {
  guardBinaryValidatorInput,
  MAX_SAME_BOT_DELEGATIONS_PER_TURN
} from './pi-runtime.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function getSeedAdmin(appDb: ReturnType<typeof initDatabase>): import('@teachcub/shared').UserDTO {
  const row = appDb.db
    .prepare(`SELECT id, tenant_id, username, display_name, role, created_at FROM users ORDER BY created_at ASC LIMIT 1`)
    .get() as
    | {
        id: string;
        tenant_id: string;
        username: string;
        display_name: string;
        role: import('@teachcub/shared').UserRole;
        created_at: string;
      }
    | undefined;
  assert.ok(row, 'Seed admin user must exist');
  return {
    id: row.id,
    tenantId: row.tenant_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    authSource: 'local',
    createdAt: row.created_at
  };
}

function makeOpenAiSse(opts: {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}): string {
  const chunks: string[] = [];
  const base = { id: 'chatcmpl-v16', object: 'chat.completion.chunk', created: 1700000000, model: 'test-v16-v1' };
  if (opts.text) {
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: opts.text }, finish_reason: null }]
      })}\n\n`
    );
  }
  if (opts.toolCalls && opts.toolCalls.length > 0) {
    opts.toolCalls.forEach((tc, idx) => {
      chunks.push(
        `data: ${JSON.stringify({
          ...base,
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
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
      })}\n\n`
    );
  } else {
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
      })}\n\n`
    );
  }
  chunks.push('data: [DONE]\n\n');
  return chunks.join('');
}

// ============================================================================
// Task 1: Guardrails (binary validator guard + delegation loop fuse) & v16 light prompts
// ============================================================================

test('Task 1.1: guardBinaryValidatorInput blocks binary .docx/.pptx/.xlsx/.pdf with actionable guidance', () => {
  const docxRes = guardBinaryValidatorInput('review_check', '/tmp/report.docx');
  assert.equal(docxRes.ok, false);
  assert.match(docxRes.message, /run_project_script|docx|纯文本/);

  const pptxRes = guardBinaryValidatorInput('deck_check', '/tmp/slides.pptx');
  assert.equal(pptxRes.ok, false);
  assert.match(pptxRes.message, /read_pptx_deck|大纲/);

  const xlsxRes = guardBinaryValidatorInput('check_plan', '/tmp/plan.xlsx');
  assert.equal(xlsxRes.ok, false);
  assert.match(xlsxRes.message, /run_project_script|纯文本/);

  const mdRes = guardBinaryValidatorInput('review_check', '/tmp/report.md');
  assert.equal(mdRes.ok, true);

  const csvRes = guardBinaryValidatorInput('check_plan', '/tmp/courses.csv');
  assert.equal(csvRes.ok, true);
});

test('Task 1.2: MAX_SAME_BOT_DELEGATIONS_PER_TURN=2 stops infinite same-bot re-delegation loops', async () => {
  assert.equal(MAX_SAME_BOT_DELEGATIONS_PER_TURN, 2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t1-'));
  let chiefRound = 0;
  const seenToolErrors: string[] = [];

  const mockLlm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf-8');
    });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages?: Array<{ role?: string; content?: unknown }> };
      const msgs = parsed.messages || [];
      const sysPrompt = msgs
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n');

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

      const isChief = sysPrompt.includes('你是「Telo Bot」') || sysPrompt.includes('空间总管与任务调度中枢');
      if (!isChief && sysPrompt.includes('调研助手')) {
        res.end(makeOpenAiSse({ text: '已完成本次政策查证并整理要点（来源：教育部官网），核心口径明确可直接汇总交付。' }));
        return;
      }

      if (!isChief) {
        // Ignore post-turn memory extraction
        res.end(makeOpenAiSse({ text: '[]' }));
        return;
      }

      for (const m of msgs) {
        const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
        if (m.role === 'tool' && text.includes('已达上限')) {
          seenToolErrors.push(text);
        }
      }

      chiefRound += 1;
      if (chiefRound <= 3) {
        res.end(
          makeOpenAiSse({
            toolCalls: [
              {
                id: `call_loop_${chiefRound}`,
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'researcher',
                  task: `第 ${chiefRound} 次查证高校 AI 政策要点`
                }
              }
            ]
          })
        );
      } else {
        res.end(makeOpenAiSse({ text: '已汇总前两次查证结果并直接交付最终结论。' }));
      }
    });
  });

  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const llmAddr = mockLlm.address() as AddressInfo;
  const mockBaseUrl = `http://127.0.0.1:${llmAddr.port}/v1`;

  const bundle = createServer({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  const teloServer = http.createServer(bundle.app);
  await new Promise<void>((resolve) => teloServer.listen(0, '127.0.0.1', () => resolve()));
  const srvAddr = teloServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${srvAddr.port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const headers = { 'Content-Type': 'application/json', Cookie: cookie };

    const provRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'v16-mock',
        baseUrl: mockBaseUrl,
        apiKey: 'sk-test',
        models: ['test-v16-v1'],
        isDefault: true
      })
    });
    assert.ok(provRes.status < 300);

    const chListRes = await fetch(`${baseUrl}/api/channels`, { headers });
    const chList = (await chListRes.json()) as { channels: Array<{ id: string; name: string; kind: string }> };
    const chiefDm = chList.channels.find((c) => c.kind === 'dm' && /Telo Bot/i.test(c.name));
    assert.ok(chiefDm);

    const msgRes = await fetch(`${baseUrl}/api/channels/${chiefDm.id}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: '帮我查证高校 AI 政策并整理要点' })
    });
    assert.equal(msgRes.status, 200);
    await msgRes.text();

    assert.ok(
      seenToolErrors.length >= 1,
      `Expected 3rd same-bot delegation to hit MAX_SAME_BOT_DELEGATIONS_PER_TURN fuse, got errors=${JSON.stringify(seenToolErrors)}`
    );
    assert.match(seenToolErrors[0], /已达上限（2 次）/);
  } finally {
    await new Promise<void>((resolve) => teloServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Task 1.3: v16 built-in bots follow Mira ultra-light JOB.md budget and positive phrasing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-bots-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const bots = listBotsForUser(appDb, admin).filter((b) => b.isBuiltin);
    assert.ok(bots.length >= 14, `Expected >=14 built-in bots, got ${bots.length}`);

    for (const bot of bots) {
      assert.ok(
        bot.duty.length >= 24 && bot.duty.length <= 85,
        `Bot ${bot.slug} duty length ${bot.duty.length} out of [24, 85]: ${bot.duty}`
      );
      assert.doesNotMatch(
        bot.duty,
        /严禁|绝不|切忌/,
        `Bot ${bot.slug} duty should use positive Mira phrasing without negative rule walls: ${bot.duty}`
      );
      const prem = bot.requiredPremises || '';
      assert.ok(
        prem.length >= 12 && prem.length <= 68,
        `Bot ${bot.slug} requiredPremises length ${prem.length} out of [12, 68]: ${prem}`
      );
      if (bot.roleType !== 'coordinator') {
        assert.match(
          prem,
          /背景里有就不问/,
          `Specialist bot ${bot.slug} requiredPremises should tie into background notes: ${prem}`
        );
      }
    }
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Task 2: Per-bot capabilityPolicy, unselectedSkills gating, mcpPolicy, & reset defaults
// ============================================================================

test('Task 2.1: capabilityPolicy.unselectedSkills and capability groups are enforced across skill/tool selection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t2-cap-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const allSkills = listSkillsForUser(appDb, admin.tenantId, admin.id);
    const baseBot = listBotsForUser(appDb, admin).find((b) => b.slug === 'doc-writer')!;
    assert.ok(baseBot);

    const lockedBot = {
      ...baseBot,
      skillIds: ['docx'],
      capabilityPolicy: {
        unselectedSkills: 'disabled' as const,
        officeExport: 'enabled' as const,
        scriptSandbox: 'disabled' as const,
        webResearch: 'disabled' as const,
        browser: 'disabled' as const,
        scheduled: 'disabled' as const,
        localShell: 'disabled' as const
      }
    };

    assert.equal(isSkillAllowedForBot(lockedBot, 'docx'), true);
    assert.equal(isSkillAllowedForBot(lockedBot, 'bid-disqualification-audit'), false);

    const autoDisabled = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      bot: lockedBot,
      allEnabledSkills: allSkills,
      userContent: '帮我查一下这份招标文件的废标红线与最高限价核对'
    });
    assert.equal(
      autoDisabled.skills.some((s) => s.slug === 'bid-disqualification-audit'),
      false,
      'disabled unselectedSkills must block auto-injection of unselected skill'
    );

    const summaryDisabled = buildCompactSkillsSummary(allSkills, lockedBot.skillIds, new Set(), 'disabled');
    assert.ok(!summaryDisabled.includes('bid-disqualification-audit'));

    // on_demand blocks auto-inject of unselected skills, yet still allows explicit load_skill_guide
    const onDemandBot = {
      ...lockedBot,
      capabilityPolicy: { ...lockedBot.capabilityPolicy, unselectedSkills: 'on_demand' as const }
    };
    assert.equal(isSkillAllowedForBot(onDemandBot, 'bid-disqualification-audit'), true);
    const autoOnDemand = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      bot: onDemandBot,
      allEnabledSkills: allSkills,
      userContent: '帮我查一下这份招标文件的废标红线与最高限价核对'
    });
    assert.equal(autoOnDemand.skills.some((s) => s.slug === 'bid-disqualification-audit'), false);

    // Capability tool groups
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'run_project_script'), true);
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'web_search'), true);
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'browser_navigate'), true);
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'manage_scheduled_task'), true);
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'run_local_command'), true);
    assert.equal(isToolDisabledByCapabilityPolicy(lockedBot.capabilityPolicy, 'export_office_document'), false);
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Task 2.2: mcpPolicy scopes buildConnectorToolsForUser to none, selected, or all', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t2-mcp-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    const now = new Date().toISOString();
    const insertConn = (id: string, name: string, toolName: string) => {
      appDb.db
        .prepare(
          `INSERT INTO mcp_connectors (
            id, tenant_id, user_id, preset_id, name, description, category, transport,
            endpoint_url, auth_type, auth_header_name, secret_enc, custom_headers_enc,
            enabled, status, tools_json, last_error, created_at, updated_at
          ) VALUES (?, ?, ?, '', ?, '', '通用', 'http', 'http://127.0.0.1:9999/mcp', 'none', 'Authorization', '', '', 1, 'ok', ?, '', ?, ?)`
        )
        .run(
          id,
          admin.tenantId,
          admin.id,
          name,
          JSON.stringify([{ name: toolName, description: `tool ${toolName}`, inputSchema: { type: 'object', properties: {} } }]),
          now,
          now
        );
    };
    insertConn('conn_alpha', 'Alpha MCP', 'alpha_query');
    insertConn('conn_beta', 'Beta MCP', 'beta_query');

    const allTools = buildConnectorToolsForUser(appDb, admin.tenantId, admin.id, { mode: 'all' });
    assert.equal(allTools.length, 2);

    const noneTools = buildConnectorToolsForUser(appDb, admin.tenantId, admin.id, { mode: 'none' });
    assert.equal(noneTools.length, 0);

    const selTools = buildConnectorToolsForUser(appDb, admin.tenantId, admin.id, {
      mode: 'selected',
      connectorIds: ['conn_alpha']
    });
    assert.equal(selTools.length, 1);
    assert.match(selTools[0].label, /Alpha MCP/);
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Task 2.3: resetBuiltInBotForUser restores defaults while preserving user notes, model, and defaultProjectId', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t2-reset-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  const srv = http.createServer(bundle.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    const admin = getSeedAdmin(bundle.appDb);
    ensureTenantDefaultBots(bundle.appDb, admin.tenantId);
    const devBot = listBotsForUser(bundle.appDb, admin).find((b) => b.slug === 'product-dev')!;
    const origDuty = devBot.duty;

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const headers = { 'Content-Type': 'application/json', Cookie: cookie };

    // Mutate duty, skills, capabilityPolicy, mcpPolicy, model, defaultProjectId
    const patchRes = await fetch(`${baseUrl}/api/bots/${devBot.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        duty: '被用户改乱的职责',
        skillIds: ['docx'],
        model: 'custom/my-model',
        defaultProjectId: 'proj_keep_me',
        capabilityPolicy: {
          unselectedSkills: 'disabled',
          officeExport: 'disabled',
          scriptSandbox: 'disabled',
          webResearch: 'disabled',
          browser: 'disabled',
          scheduled: 'disabled',
          localShell: 'disabled'
        },
        mcpPolicy: { mode: 'none' }
      })
    });
    assert.equal(patchRes.status, 200);

    // Save a user note that MUST survive reset
    upsertBotNoteForUser(bundle.appDb, admin.tenantId, admin.id, devBot.id, {
      kind: 'background',
      content: '代码主仓位于 D:/Work/MyRepo，使用 pnpm'
    });

    // Trigger reset via HTTP endpoint
    const resetRes = await fetch(`${baseUrl}/api/bots/${devBot.id}/reset`, { method: 'POST', headers });
    assert.equal(resetRes.status, 200);
    const resetJson = (await resetRes.json()) as { bot: import('@teachcub/shared').BotDTO };
    assert.equal(resetJson.bot.duty, origDuty);
    assert.ok(resetJson.bot.skillIds.includes('code-engineering'));
    assert.equal(resetJson.bot.capabilityPolicy.localShell, 'enabled');
    assert.equal(resetJson.bot.mcpPolicy.mode, 'all');
    // Strictly preserved user settings & notes!
    assert.equal(resetJson.bot.model, 'custom/my-model');
    assert.equal(resetJson.bot.defaultProjectId, 'proj_keep_me');
    const notesAfter = listBotNotesForUser(bundle.appDb, admin.tenantId, admin.id, devBot.id);
    assert.equal(notesAfter.length, 1);
    assert.match(notesAfter[0].content, /MyRepo/);

    // Custom non-builtin bot cannot be reset -> 400
    const customRes = await fetch(`${baseUrl}/api/bots`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '临时自定义', duty: '测试自定义助手' })
    });
    const customJson = (await customRes.json()) as { bot: { id: string } };
    const badReset = await fetch(`${baseUrl}/api/bots/${customJson.bot.id}/reset`, { method: 'POST', headers });
    assert.equal(badReset.status, 400);
    assert.throws(() => resetBuiltInBotForUser(bundle.appDb, admin.tenantId, customJson.bot.id));
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Task 3: Batch 1 — 15 license-clean skills (sci-* MIT, legal-* & fin-* Apache-2.0)
// ============================================================================

test('Task 3.1: Batch 1 (15 sci/legal/fin skills) pass <=1800 char budget, carry LICENSE+NOTICE, bind to target bots, and auto-trigger', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t3-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const allSkills = listSkillsForUser(appDb, admin.tenantId, admin.id);
    const bySlug = new Map(allSkills.map((s) => [s.slug, s]));
    const bots = listBotsForUser(appDb, admin);

    const sciSlugs = ['sci-literature', 'sci-review', 'sci-writing', 'sci-rebuttal', 'sci-journal'];
    const legalSlugs = ['legal-triage-nda', 'legal-draft', 'legal-compliance-check', 'legal-risk-assessment', 'legal-research'];
    const finSlugs = ['fin-budget', 'fin-forecast', 'fin-check-anomalies', 'fin-statements', 'fin-month-close'];
    const batch1 = [...sciSlugs, ...legalSlugs, ...finSlugs];

    for (const slug of batch1) {
      const dir = path.join(REPO_ROOT, 'assets', 'skills', slug);
      const mdPath = path.join(dir, 'SKILL.md');
      assert.ok(fs.existsSync(mdPath), `Missing SKILL.md for ${slug}`);
      assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), `Missing LICENSE for ${slug}`);
      assert.ok(fs.existsSync(path.join(dir, 'NOTICE.md')), `Missing NOTICE.md for ${slug}`);

      const raw = fs.readFileSync(mdPath, 'utf-8');
      const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
      assert.ok(body.length >= 200 && body.length <= 1800, `${slug} SKILL.md body length ${body.length} out of [200, 1800]`);
      assert.doesNotMatch(body, /mirasim|Mira Bot|python-pptx/i, `${slug} has leftover Mira/Python terms`);

      const dto = bySlug.get(slug);
      assert.ok(dto, `Catalog missing ${slug}`);
      assert.notEqual(dto.label, slug, `${slug} should have Chinese label in catalog`);
    }

    const researchBot = bots.find((b) => b.slug === 'research-expert')!;
    const legalBot = bots.find((b) => b.slug === 'legal-counsel')!;
    const finBot = bots.find((b) => b.slug === 'finance-specialist')!;
    for (const s of sciSlugs) assert.ok(researchBot.skillIds.includes(s), `research-expert missing ${s}`);
    for (const s of legalSlugs) assert.ok(legalBot.skillIds.includes(s), `legal-counsel missing ${s}`);
    for (const s of finSlugs) assert.ok(finBot.skillIds.includes(s), `finance-specialist missing ${s}`);

    // Verify deterministic auto-injection triggers for low-cost models
    const rRebuttal = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      bot: researchBot,
      allEnabledSkills: allSkills,
      userContent: '审稿意见回来了，帮我写一封逐条回应审稿人的 response letter 和修改说明'
    });
    assert.ok(rRebuttal.skills.some((s) => s.slug === 'sci-rebuttal'), 'Expected sci-rebuttal auto-trigger');

    const rNda = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      bot: legalBot,
      allEnabledSkills: allSkills,
      userContent: '帮我快审一下对方发来的这份保密协议 NDA，看能不能直接签'
    });
    assert.ok(rNda.skills.some((s) => s.slug === 'legal-triage-nda'), 'Expected legal-triage-nda auto-trigger');

    const rBudget = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      bot: finBot,
      allEnabledSkills: allSkills,
      userContent: '帮我做今年院系经费的预算编制和月度执行偏差分析'
    });
    assert.ok(rBudget.skills.some((s) => s.slug === 'fin-budget'), 'Expected fin-budget auto-trigger');
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Task 4: Batch 2 — 12 upgraded skills (dev/data/bid/ppt/research) + 3 ref enrichments
// ============================================================================

test('Task 4.1: Batch 2 (12 skills + 3 refs) pass budget/license/native-PPT rules and exclude Python/video/social', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t4-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const allSkills = listSkillsForUser(appDb, admin.tenantId, admin.id);
    const bySlug = new Map(allSkills.map((s) => [s.slug, s]));
    const bots = listBotsForUser(appDb, admin);

    const batch2 = [
      'pm-prioritize',
      'pm-synthesize-feedback',
      'review-tests',
      'oncall-postmortem',
      'data-check',
      'data-sql',
      'bid-commercial',
      'bid-grant',
      'ppt-outline',
      'ppt-data-slide',
      'research-sector',
      'research-morning-note'
    ];

    for (const slug of batch2) {
      const dir = path.join(REPO_ROOT, 'assets', 'skills', slug);
      assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')), `Missing SKILL.md for ${slug}`);
      assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), `Missing LICENSE for ${slug}`);
      assert.ok(fs.existsSync(path.join(dir, 'NOTICE.md')), `Missing NOTICE.md for ${slug}`);
      const body = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
      assert.ok(body.length >= 200 && body.length <= 1800, `${slug} body length ${body.length} out of [200, 1800]`);
      assert.doesNotMatch(body, /mirasim|Mira Bot|python-pptx|LibreOffice|astock\.py/i, `${slug} contains forbidden external ref`);
      assert.ok(bySlug.has(slug) && bySlug.get(slug)!.label !== slug, `Catalog label missing for ${slug}`);
    }

    // Forbidden exclusions must never exist
    for (const forbidden of ['ppt-build', 'ppt-revise', 'social-comment-replies', 'social-repost-list', 'social-trending', 'social-weekly-report', 'video-edit']) {
      assert.equal(fs.existsSync(path.join(REPO_ROOT, 'assets', 'skills', forbidden)), false, `Forbidden skill ${forbidden} must not exist`);
    }

    // Native ppt-data-slide targets Telo's create_pptx_deck
    const pptDataMd = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'skills', 'ppt-data-slide', 'SKILL.md'), 'utf-8');
    assert.match(pptDataMd, /create_pptx_deck/);

    // research-sector carries 5-tier source tags
    const sectorMd = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'skills', 'research-sector', 'SKILL.md'), 'utf-8');
    assert.match(sectorMd, /\[披露\]/);
    assert.match(sectorMd, /\[推断\]/);

    // 3 reference enrichments exist
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'assets', 'skills', 'quiz-grading-review', 'references', 'question-import-formats.md')));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'assets', 'skills', 'quiz-grading-review', 'references', 'grading-rubric-templates.md')));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'assets', 'roles', 'teachcub-data-analyst', 'references', 'data-profiling-checklist.md')));

    // Bot bindings
    const dev = bots.find((b) => b.slug === 'product-dev')!;
    const sheet = bots.find((b) => b.slug === 'sheet-analyst')!;
    const bid = bots.find((b) => b.slug === 'bid-specialist')!;
    const slide = bots.find((b) => b.slug === 'slide-designer')!;
    const res = bots.find((b) => b.slug === 'researcher')!;
    for (const s of ['pm-prioritize', 'pm-synthesize-feedback', 'review-tests', 'oncall-postmortem']) assert.ok(dev.skillIds.includes(s));
    for (const s of ['data-check', 'data-sql']) assert.ok(sheet.skillIds.includes(s));
    for (const s of ['bid-commercial', 'bid-grant']) assert.ok(bid.skillIds.includes(s));
    for (const s of ['ppt-outline', 'ppt-data-slide']) assert.ok(slide.skillIds.includes(s));
    for (const s of ['research-sector', 'research-morning-note']) assert.ok(res.skillIds.includes(s));
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Task 5: 3 Market-Only Bots (hr-admin, scout, translator), back-office-team & Global OSS Audit
// ============================================================================

test('Task 5.1: 3 new market-only bots (hr-admin, scout, translator) + back-office-team stay uninstalled by default', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t5-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const bots = listBotsForUser(appDb, admin);
    const hr = bots.find((b) => b.slug === 'hr-admin');
    const scout = bots.find((b) => b.slug === 'scout');
    const trans = bots.find((b) => b.slug === 'translator');

    assert.ok(hr && scout && trans, 'All 3 new market built-in bots must exist');
    assert.equal(hr.installed, false, 'hr-admin must default to market-only (uninstalled)');
    assert.equal(scout.installed, false, 'scout must default to market-only (uninstalled)');
    assert.equal(trans.installed, false, 'translator must default to market-only (uninstalled)');

    assert.equal(scout.skillIds.length, 0, 'scout follows Mira 0-skill monitoring archetype');
    assert.equal(scout.capabilityPolicy.webResearch, 'enabled');
    assert.equal(scout.capabilityPolicy.scheduled, 'enabled');
    assert.equal(hr.capabilityPolicy.localShell, 'disabled');
    assert.equal(hr.skillIds.length >= 9, true);
    assert.ok(trans.skillIds.includes('trans-glossary') && trans.skillIds.includes('trans-localize') && trans.skillIds.includes('trans-review'));
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Task 5.2: global open-source license, attribution, and <=1800 char audit across ALL 39 new skills', () => {
  const allNew39 = [
    'sci-literature', 'sci-review', 'sci-writing', 'sci-rebuttal', 'sci-journal',
    'legal-triage-nda', 'legal-draft', 'legal-compliance-check', 'legal-risk-assessment', 'legal-research',
    'fin-budget', 'fin-forecast', 'fin-check-anomalies', 'fin-statements', 'fin-month-close',
    'pm-prioritize', 'pm-synthesize-feedback', 'review-tests', 'oncall-postmortem',
    'data-check', 'data-sql', 'bid-commercial', 'bid-grant', 'ppt-outline', 'ppt-data-slide',
    'research-sector', 'research-morning-note',
    'hr-hiring', 'hr-interview', 'hr-offer-onboarding', 'hr-payroll', 'hr-performance', 'hr-policy',
    'admin-purchase', 'admin-assets', 'admin-notice-event',
    'trans-glossary', 'trans-localize', 'trans-review'
  ];
  assert.equal(allNew39.length, 39);

  const skillDirs = fs
    .readdirSync(path.join(REPO_ROOT, 'assets', 'skills'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  for (const name of skillDirs) {
    assert.doesNotMatch(name, /^(social-|video-|ppt-build$|ppt-revise$)/, `Forbidden skill directory found: ${name}`);
  }

  for (const slug of allNew39) {
    const dir = path.join(REPO_ROOT, 'assets', 'skills', slug);
    assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')), `Missing SKILL.md for ${slug}`);
    assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), `Missing LICENSE for ${slug}`);
    assert.ok(fs.existsSync(path.join(dir, 'NOTICE.md')), `Missing NOTICE.md for ${slug}`);
    const body = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    assert.ok(body.length >= 200 && body.length <= 1800, `${slug} SKILL.md body length ${body.length} > 1800`);
    assert.doesNotMatch(body, /mirasim|Mira Bot|python-pptx|LibreOffice/i, `${slug} leaked forbidden reference`);
  }

  const notices = fs.readFileSync(path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf-8');
  assert.match(notices, /anthropics\/knowledge-work-plugins/);
  assert.match(notices, /zai-org\/zcode-plugins/);
  assert.match(notices, /K-Dense Inc\./);
  assert.match(notices, /Mirasim/);
});

// ============================================================================
// Task 6: Unified Bot Activity (它的会话 + 做过的), auto summary, note edit & legacy wiki migration
// ============================================================================

test('Task 6.1: extractRunResultSummary strips markdown/code/citations into crisp 1-line summary <=140 chars', () => {
  const messy = `# 核查结论\n\n已完成三季度流水核对并输出公式 Excel（差异 0 元）。\n\n\`\`\`js\nconsole.log('ignore me');\n\`\`\`\n\n---\n参考来源：银行流水.xlsx`;
  const summary = extractRunResultSummary(messy);
  assert.ok(summary.length > 10 && summary.length <= 140, `Bad summary length: ${summary.length}`);
  assert.doesNotMatch(summary, /```|console\.log|参考来源|^#/);
  assert.match(summary, /已完成三季度流水核对/);
});

test('Task 6.2: GET /api/bots/:id/activity, soft-hide, and PATCH /api/bots/:id/notes/:noteId work with dead-link protection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t6-act-'));
  const bundle = createServer({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  const srv = http.createServer(bundle.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    const admin = getSeedAdmin(bundle.appDb);
    ensureTenantDefaultBots(bundle.appDb, admin.tenantId);
    const devBot = listBotsForUser(bundle.appDb, admin).find((b) => b.slug === 'product-dev')!;

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const headers = { 'Content-Type': 'application/json', Cookie: cookie };

    // Create 1 real DM channel and 1 real group channel
    const ch1Res = await fetch(`${baseUrl}/api/channels`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'dm', name: '产品研发', memberBotIds: [devBot.id] })
    });
    const ch1 = ((await ch1Res.json()) as { channel: { id: string } }).channel;
    const ch2Res = await fetch(`${baseUrl}/api/channels`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'group', name: '研发攻坚群', memberBotIds: [devBot.id] })
    });
    const ch2 = ((await ch2Res.json()) as { channel: { id: string } }).channel;

    // Seed 6 completed runs (2 sharing ch1, 1 on ch2, 1 pointing to deleted channel, 2 more) + 1 running
    const insertRun = (
      id: string,
      status: string,
      sourceType: string,
      sourceId: string,
      channelId: string | null,
      title: string,
      summary: string,
      startedAt: string
    ) => {
      bundle.appDb.db
        .prepare(
          `INSERT INTO agent_runs (
            id, tenant_id, user_id, bot_id, bot_name, avatar_style,
            source_type, source_id, source_title, task_preview, result_summary,
            channel_id, task_session_id, hidden_in_notes, status, model,
            steps_count, prompt_tokens, completion_tokens, duration_ms,
            validator_report, harness_events_json, error_message, started_at, finished_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, 'mock', 2, 10, 10, 500, '', '[]', '', ?, ?)`
        )
        .run(
          id,
          admin.tenantId,
          admin.id,
          devBot.id,
          devBot.name,
          devBot.avatarStyle,
          sourceType,
          sourceId,
          title,
          title,
          summary,
          channelId,
          status,
          startedAt,
          status === 'done' ? startedAt : null
        );
    };

    insertRun('run_1', 'done', 'channel', `chn:${ch1.id}`, ch1.id, '安装 MCP 工具', '已安装并测试通过', '2026-12-10T10:00:00Z');
    insertRun('run_2', 'done', 'channel', `chn:${ch1.id}`, ch1.id, '排查 3100 端口占用', '已定位 Node 进程并释放', '2026-12-11T10:00:00Z');
    insertRun('run_3', 'done', 'channel', `chn:${ch2.id}`, ch2.id, '评审登录权限代码', '发现 2 处越权边界已修复', '2026-12-12T10:00:00Z');
    insertRun('run_4', 'done', 'channel', 'chn:deleted_ch_999', 'deleted_ch_999', '已删会话任务', '旧记录摘要', '2026-12-12T11:00:00Z');
    insertRun('run_5', 'done', 'delegate', `chn:${ch1.id}`, ch1.id, '补齐单测套件', '新增 8 条单测全绿', '2026-12-13T09:00:00Z');
    insertRun('run_6', 'done', 'channel', `chn:${ch2.id}`, ch2.id, '复盘昨日构建失败', '已落盘根因和改进清单', '2026-12-13T10:00:00Z');
    insertRun('run_7', 'running', 'channel', `chn:${ch1.id}`, ch1.id, '正在跑压力测试', '', '2026-12-13T11:00:00Z');

    const actRes = await fetch(`${baseUrl}/api/bots/${devBot.id}/activity`, { headers });
    assert.equal(actRes.status, 200);
    const act = (await actRes.json()) as import('@teachcub/shared').BotActivityResponse;
    assert.equal(act.runningCount, 1);
    assert.equal(act.completedCount, 6);
    assert.ok(act.recentSessions.length >= 2 && act.recentSessions.length <= 4, `recentSessions len=${act.recentSessions.length}`);
    assert.equal(act.doneItems.length, 6);

    const dmItem = act.doneItems.find((x) => x.runId === 'run_2')!;
    assert.equal(dmItem.sourceLabel, '私信');
    assert.deepEqual(dmItem.jumpTarget, { kind: 'channel', id: ch1.id });

    const grpItem = act.doneItems.find((x) => x.runId === 'run_3')!;
    assert.equal(grpItem.sourceLabel, '群聊');
    assert.deepEqual(grpItem.jumpTarget, { kind: 'channel', id: ch2.id });

    const deadItem = act.doneItems.find((x) => x.runId === 'run_4')!;
    assert.equal(deadItem.jumpTarget, null, 'Deleted channel must resolve to null jumpTarget instead of dead link');

    // Soft-hide run_4
    const delRes = await fetch(`${baseUrl}/api/bots/${devBot.id}/activity/run_4`, { method: 'DELETE', headers });
    assert.equal(delRes.status, 200);
    const actAfter = (await (await fetch(`${baseUrl}/api/bots/${devBot.id}/activity`, { headers })).json()) as import('@teachcub/shared').BotActivityResponse;
    assert.equal(actAfter.doneItems.length, 5);
    assert.equal(actAfter.doneItems.some((x) => x.runId === 'run_4'), false);
    // Original DB row still intact for usage stats
    const rawCount = (bundle.appDb.db.prepare('SELECT COUNT(*) AS c FROM agent_runs WHERE id = ?').get('run_4') as { c: number }).c;
    assert.equal(rawCount, 1);

    // Edit a bot note via PATCH
    const savedNote = upsertBotNoteForUser(bundle.appDb, admin.tenantId, admin.id, devBot.id, {
      kind: 'lesson',
      content: '旧踩坑记录'
    });
    const editNoteRes = await fetch(`${baseUrl}/api/bots/${devBot.id}/notes/${savedNote.note.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ kind: 'background', content: '更新后的长期代码库背景说明' })
    });
    assert.equal(editNoteRes.status, 200);
    const edited = ((await editNoteRes.json()) as { note: import('@teachcub/shared').BotNoteDTO }).note;
    assert.equal(edited.kind, 'background');
    assert.equal(edited.content, '更新后的长期代码库背景说明');
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Task 6.3: migrateLegacyBotWikiPagesToNotes folds old wiki_pages.bot_id into bot_notes idempotently', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v16-t6-mig-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    ensureTenantDefaultBots(appDb, admin.tenantId);
    const bot = listBotsForUser(appDb, admin).find((b) => b.slug === 'teaching-expert')!;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO wiki_pages (
          id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, bot_id, bot_name, created_at, updated_at
        ) VALUES ('wp_legacy_1', ?, ?, 'legacy-1', '我校人培学分背景口径', '高职三年制总学分固定 145', '高职三年制总学分固定 145', '[]', 'ai', '[]', ?, ?, ?, ?)`
      )
      .run(admin.tenantId, admin.id, bot.id, bot.name, now, now);

    const first = migrateLegacyBotWikiPagesToNotes(appDb, admin.tenantId, admin.id, bot.id);
    assert.equal(first, 1);
    const notes1 = listBotNotesForUser(appDb, admin.tenantId, admin.id, bot.id);
    assert.equal(notes1.length, 1);
    assert.equal(notes1[0].kind, 'background');
    assert.match(notes1[0].content, /145/);

    // Second run must be 100% idempotent (0 duplicates)
    const second = migrateLegacyBotWikiPagesToNotes(appDb, admin.tenantId, admin.id, bot.id);
    assert.equal(second, 0);
    assert.equal(listBotNotesForUser(appDb, admin.tenantId, admin.id, bot.id).length, 1);
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
