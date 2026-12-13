import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { ensureTenantDefaultBots } from './bots.js';
import { selectAutoInjectedSkills } from './bot-intelligence.js';

function parseSseChunk(raw: string): Array<{ event: string; data: any }> {
  const events: Array<{ event: string; data: any }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    let dataLine = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    if (!dataLine) continue;
    try {
      events.push({ event: eventName, data: JSON.parse(dataLine) });
    } catch {
      events.push({ event: eventName, data: dataLine });
    }
  }
  return events;
}

test('Suite 39: Telo v0.10.0 10-Bot Roster, 6 Teams, 11 Promoted Domain Skills, Bot Workspaces, Linked Task Sessions, Scheduled DM Reports & Bot Experience Memory', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v10-bots-'));
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const bundle = createServer({ dataDir: tmpDir, repoRoot });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function api(urlPath: string, opts?: { method?: string; cookie?: string; body?: unknown }) {
    const headers: Record<string, string> = {};
    if (opts?.cookie) headers.Cookie = opts.cookie;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${base}${urlPath}`, {
      method: opts?.method || 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const json = await resp.json().catch(() => ({}));
    return { status: resp.status, json, setCookie: resp.headers.get('set-cookie') || '' };
  }

  try {
    // 1. Login as admin
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' }
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.setCookie.split(';')[0]!;

    // Configure deterministic mock:// provider for tool execution tests
    const provRes = await api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock 测试模型',
        baseUrl: 'mock://telo-v10-test',
        apiKey: 'mock-key',
        models: ['deepseek-flash'],
        isDefault: true
      }
    });
    assert.equal(provRes.status, 201);

    // 2. Verify 1 Chief + 9 Core Bots & 6 Expert Teams
    const botsRes = await api('/api/bots', { cookie });
    assert.equal(botsRes.status, 200);
    const slugs = (botsRes.json.bots as Array<{ slug: string }>).map((b) => b.slug);
    for (const reqSlug of [
      'telo-bot',
      'doc-writer',
      'sheet-analyst',
      'slide-designer',
      'web-builder',
      'product-dev',
      'researcher',
      'reviewer',
      'teaching-expert',
      'research-expert',
      'growth-mentor',
      'bid-specialist',
      'legal-counsel',
      'finance-specialist'
    ]) {
      assert.ok(slugs.includes(reqSlug), `Core Bot ${reqSlug} must be present`);
    }
    const botsBySlug = new Map(
      (botsRes.json.bots as Array<{ slug: string; installed: boolean; skillIds: string[]; toolIds: string[]; shortTitle: string }>).map(
        (b) => [b.slug, b]
      )
    );
    // New commerce/compliance trio live in marketplace (defaultInstalled=false) so default sidebar stays clean
    for (const marketSlug of ['bid-specialist', 'legal-counsel', 'finance-specialist']) {
      assert.equal(botsBySlug.get(marketSlug)?.installed, false, `${marketSlug} should start uninstalled in marketplace`);
    }
    assert.ok(
      botsBySlug.get('teaching-expert')?.skillIds.includes('course-syllabus-handout') &&
        botsBySlug.get('teaching-expert')?.skillIds.includes('quiz-grading-review'),
      '教研专家 must include both new course-design skills'
    );
    assert.ok(
      botsBySlug.get('finance-specialist')?.toolIds.includes('manage_scheduled_task'),
      '财务 must include manage_scheduled_task for tax/budget reminders'
    );

    assert.equal(botsRes.json.teams.length, 8, 'Must expose 8 Campus & All-Office Expert Teams');
    const teamSlugs = (botsRes.json.teams as Array<{ slug: string }>).map((t) => t.slug);
    assert.ok(teamSlugs.includes('deep-report-team'), 'Must include 深度研究与领导汇报团');
    assert.ok(teamSlugs.includes('brand-campaign-team'), 'Must include 品牌宣发与专题策划团');
    assert.ok(teamSlugs.includes('product-dev-team'), 'Must include 产品研发与数字工具团');
    assert.ok(teamSlugs.includes('commerce-compliance-team'), 'Must include 商务合规与招投标团');

    // Installing 商务合规与招投标团 enables bid/legal/finance and reuses researcher
    const commInstall = await api('/api/bots/teams/commerce-compliance-team/install', {
      method: 'POST',
      cookie
    });
    assert.equal(commInstall.status, 200);
    assert.equal(commInstall.json.installedNow.length, 3, 'Should install bid-specialist, legal-counsel & finance-specialist');
    assert.equal(commInstall.json.reused.length, 1, 'Should reuse already-installed researcher');

    // 3. Verify legacy fragmented built-ins are deprecated while user custom bots are preserved
    const customBot = await api('/api/bots/quick-create', {
      method: 'POST',
      cookie,
      body: { prompt: '建一个「实验室安全巡检官」，负责检查危化品台账与安全规范' }
    });
    assert.equal(customBot.status, 201);
    const customBotId = customBot.json.bot.id;

    bundle.appDb.db
      .prepare(
        `INSERT OR IGNORE INTO bots (id, tenant_id, slug, name, short_title, avatar_style, avatar_text, role_type, duty, is_builtin, installed, enabled, created_at, updated_at)
         VALUES ('bot_legacy_docsec', 'tenant-default', 'doc-secretary', '公文秘书', '行政', 'doc-emerald', '文', 'specialist', 'old', 1, 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
      )
      .run();
    ensureTenantDefaultBots(bundle.appDb, 'tenant-default');

    const botsAfterMig = await api('/api/bots', { cookie });
    const afterSlugs = (botsAfterMig.json.bots as Array<{ slug: string; id: string }>).map((b) => b.slug);
    assert.ok(!afterSlugs.includes('doc-secretary'), 'Legacy fragmented built-in doc-secretary should be retired from active list');
    assert.ok(
      (botsAfterMig.json.bots as Array<{ id: string }>).some((b) => b.id === customBotId),
      'User-created custom bot must be 100% preserved across migration'
    );

    // 4. Verify 11 promoted domain Skills & zero fake plugin items in /api/skills
    const skillsRes = await api('/api/skills', { cookie });
    assert.equal(skillsRes.status, 200);
    const skills = skillsRes.json.skills as Array<{ id: string; slug: string; kind: string; group?: string }>;
    assert.ok(skills.every((s) => s.kind === 'skill'), '/api/skills should contain only real skills (zero fake plugins)');
    const domainSkills = skills.filter((s) => s.group === 'domain');
    assert.equal(domainSkills.length, 11, 'All 11 university/office SOP packs must be promoted to domain skills');
    const offWritingDetail = await api('/api/skills/sk-official-writing', { cookie });
    assert.equal(offWritingDetail.status, 200);
    for (const newSkillSlug of [
      'bid-rfp-breakdown',
      'bid-proposal-drafting',
      'bid-disqualification-audit',
      'contract-risk-review',
      'finance-bookkeeping-reconcile',
      'finance-tax-budget-reminder',
      'course-syllabus-handout',
      'quiz-grading-review'
    ]) {
      assert.ok(skills.some((s) => s.slug === newSkillSlug), `New original skill ${newSkillSlug} must appear in /api/skills`);
      const detail = await api(`/api/skills/sk-${newSkillSlug}`, { cookie });
      assert.equal(detail.status, 200, `Skill ${newSkillSlug} detail must load SKILL.md`);
      assert.ok(String(detail.json.skillMd || '').length > 200, `Skill ${newSkillSlug} must have substantive SKILL.md`);
    }

    // Verify intent-based auto-skill pre-injection works for all 4 new domains against real SKILL.md files on disk
    const meRes = await api('/api/auth/me', { cookie });
    const adminUser = meRes.json.user as { id: string; tenantId: string };
    const allSkillsDto = skills as any[];
    const bidAuto = selectAutoInjectedSkills({
      appDb: bundle.appDb,
      tenantId: adminUser.tenantId,
      userId: adminUser.id,
      userContent: '帮我拆解这份招标文件，核对废标风险和评分细则',
      bot: botsBySlug.get('bid-specialist') as any,
      allEnabledSkills: allSkillsDto
    });
    assert.ok(
      bidAuto.skills.some((s) => s.slug === 'bid-rfp-breakdown' || s.slug === 'bid-disqualification-audit'),
      'Bidding intent must auto-inject bidding skills'
    );
    const legalAuto = selectAutoInjectedSkills({
      appDb: bundle.appDb,
      tenantId: adminUser.tenantId,
      userId: adminUser.id,
      userContent: '帮我审查这份客户合同有没有风险陷阱',
      bot: botsBySlug.get('legal-counsel') as any,
      allEnabledSkills: allSkillsDto
    });
    assert.ok(legalAuto.skills.some((s) => s.slug === 'contract-risk-review'), 'Contract review intent must auto-inject contract-risk-review');
    const finAuto = selectAutoInjectedSkills({
      appDb: bundle.appDb,
      tenantId: adminUser.tenantId,
      userId: adminUser.id,
      userContent: '帮我核对银行流水发票对账，并设个每月报税提醒',
      bot: botsBySlug.get('finance-specialist') as any,
      allEnabledSkills: allSkillsDto
    });
    assert.ok(
      finAuto.skills.some((s) => s.slug === 'finance-bookkeeping-reconcile') &&
        finAuto.skills.some((s) => s.slug === 'finance-tax-budget-reminder'),
      'Finance intent must auto-inject both bookkeeping and tax reminder skills'
    );
    const teachAuto = selectAutoInjectedSkills({
      appDb: bundle.appDb,
      tenantId: adminUser.tenantId,
      userId: adminUser.id,
      userContent: '帮我写课程大纲、逐讲讲义并批改作业',
      bot: botsBySlug.get('teaching-expert') as any,
      allEnabledSkills: allSkillsDto
    });
    assert.ok(
      teachAuto.skills.some((s) => s.slug === 'course-syllabus-handout') &&
        teachAuto.skills.some((s) => s.slug === 'quiz-grading-review'),
      'Course design intent must auto-inject syllabus/handout and quiz/grading skills'
    );
    assert.ok(offWritingDetail.json.skillMd.length > 200, 'Promoted domain skill must load full SKILL.md SOP');

    // 5. Verify Bot Default Dedicated Workspace + File Landing + Linked Independent Task Session
    const docBot = (botsAfterMig.json.bots as Array<{ id: string; slug: string }>).find((b) => b.slug === 'doc-writer')!;
    const wsRes = await api(`/api/bots/${docBot.id}/workspace`, { method: 'POST', cookie });
    assert.equal(wsRes.status, 200);
    const botWsProjectId = wsRes.json.workspace.projectId;
    assert.ok(botWsProjectId, 'Bot default workspace should be auto-provisioned');

    const projList = await api('/api/projects', { cookie });
    const botWsProj = (projList.json.projects as Array<{ id: string; isBotWorkspace?: boolean; ownerBotId?: string }>).find(
      (p) => p.id === botWsProjectId
    );
    assert.ok(botWsProj?.isBotWorkspace && botWsProj.ownerBotId === docBot.id, 'Bot workspace project metadata must be flagged');

    // Open DM with doc-writer (unbound to any manual project) and ask it to export a Word document
    const dmRes = await api(`/api/channels/dm/${docBot.id}`, { method: 'POST', cookie });
    assert.ok(dmRes.status === 200 || dmRes.status === 201, `Expected 200/201 creating DM, got ${dmRes.status}`);
    const docDmId = dmRes.json.channel.id;

    const sendRes = await fetch(`${base}/api/channels/${docDmId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '请导出 Word 年度教学工作汇报.docx', permission: 'accept-edits' })
    });
    const sendEvents = parseSseChunk(await sendRes.text());
    const botDoneEvt = sendEvents.find((e) => e.event === 'bot_done');
    assert.ok(botDoneEvt, 'doc-writer DM should complete');
    assert.ok(botDoneEvt.data.attachments.length >= 1, 'File should be created inside Bot default workspace without binding manual project');
    assert.equal(botDoneEvt.data.attachments[0].projectId, botWsProjectId, 'Deliverable must land in doc-writer default workspace');
    assert.ok(botDoneEvt.data.taskSessionId, 'Substantive tool turn must link an independent task session');

    // Verify linked task session actually exists and holds the transcript
    const linkedSess = await api(`/api/sessions/${botDoneEvt.data.taskSessionId}`, { cookie });
    assert.equal(linkedSess.status, 200);
    assert.ok(linkedSess.json.messages.length >= 2, 'Linked task session must persist prompt + full assistant reply');

    // 6. Verify Scheduled Task Auto-Report to Telo Bot DM with unread badge
    const schedCreate = await api('/api/scheduled-tasks', {
      method: 'POST',
      cookie,
      body: {
        name: '每日教务巡检简报',
        cronExpr: '0 8 * * *',
        prompt: '请输出今日教学巡检要点摘要'
      }
    });
    assert.equal(schedCreate.status, 201);
    const taskId = schedCreate.json.task.id;

    const runNow = await api(`/api/scheduled-tasks/${taskId}/run`, { method: 'POST', cookie });
    assert.equal(runNow.status, 200);
    assert.equal(runNow.json.run.status, 'success');

    const chansAfterSched = await api('/api/channels', { cookie });
    const teloDm = (chansAfterSched.json.channels as Array<any>).find((c) => c.name === 'Telo Bot');
    assert.ok(teloDm, 'Telo Bot DM channel must exist');
    assert.ok(teloDm.unreadCount >= 1, 'Scheduled task report must increment Telo Bot DM unread count');
    assert.ok(teloDm.lastMessagePreview.includes('每日教务巡检简报'), 'Telo Bot preview should mention scheduled task');

    const teloMsgs = await api(`/api/channels/${teloDm.id}/messages`, { cookie });
    const reportMsg = (teloMsgs.json.messages as Array<any>).find((m) =>
      String(m.content || '').includes('每日教务巡检简报')
    );
    assert.ok(reportMsg, 'Telo Bot DM must contain scheduled task report message');
    assert.equal(reportMsg.taskSessionId, runNow.json.run.sessionId, 'Scheduled report must link directly to run session');

    // 7. Verify Bot-Scoped Job Experience Memory (save & filter cleanly)
    const expCreate = await api('/api/wiki/pages', {
      method: 'POST',
      cookie,
      body: {
        title: '报到率统计固定分母口径',
        content: '全校新生报到率分母统一扣除休学与保留入学资格人数。',
        tags: ['岗位经验', '口径'],
        botId: docBot.id
      }
    });
    assert.equal(expCreate.status, 201);
    assert.equal(expCreate.json.page.botId, docBot.id);
    assert.equal(expCreate.json.page.botName, '文档助手');

    const botOnlyMem = await api(`/api/wiki/pages?botId=${encodeURIComponent(docBot.id)}`, { cookie });
    assert.equal(botOnlyMem.status, 200);
    assert.equal(botOnlyMem.json.pages.length, 1);
    assert.equal(botOnlyMem.json.pages[0].title, '报到率统计固定分母口径');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
