import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { inspectScriptSafety, runProjectScriptForUser } from './project-sandbox.js';
import {
  assessDelegationQuality,
  extractUserCorrectionNote,
  formatBotNotesPromptBlock,
  listBotNotesForUser,
  selectAutoInjectedSkills
} from './bot-intelligence.js';
import { listSkillsForUser } from './catalog.js';
import { getBotByIdOrSlug } from './bots.js';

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

test('Suite 42: Telo v0.12.0 Bot Intelligence — Silent Script Sandbox, Auto-Skills, Bot Notes & Auto-Capture, Premises Gate & Coordinator Rework', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v12-bot-intel-'));
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const prevSecret = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'sk-test-secret-must-not-leak';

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
    // 1. Auth & mock provider setup
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' }
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.setCookie.split(';')[0]!;
    const adminUserId = loginRes.json.user.id as string;

    const provRes = await api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock 测试模型',
        baseUrl: 'mock://telo-v12-test',
        apiKey: 'mock-key',
        models: ['deepseek-flash'],
        isDefault: true
      }
    });
    assert.equal(provRes.status, 201);

    // 2. Verify all 10 built-in bots upgraded with requiredPremises, doneMeans, run_project_script, save_bot_note, ask_clarification
    const botsRes = await api('/api/bots', { cookie });
    assert.equal(botsRes.status, 200);
    const bots = botsRes.json.bots as Array<{
      id: string;
      slug: string;
      name: string;
      requiredPremises?: string;
      doneMeans?: string;
      toolIds: string[];
      maxTurns: number;
    }>;
    const sheetBot = bots.find((b) => b.slug === 'sheet-analyst')!;
    const researcherBot = bots.find((b) => b.slug === 'researcher')!;
    const teloBot = bots.find((b) => b.slug === 'telo-bot')!;
    assert.ok(sheetBot.requiredPremises && sheetBot.requiredPremises.length > 8, 'sheet-analyst needs requiredPremises');
    assert.ok(sheetBot.doneMeans && sheetBot.doneMeans.includes('run_project_script'), 'sheet-analyst doneMeans should mandate script');
    assert.ok(sheetBot.toolIds.includes('run_project_script'), 'sheet-analyst must include run_project_script');
    assert.ok(sheetBot.toolIds.includes('save_bot_note'), 'sheet-analyst must include save_bot_note');
    assert.ok(sheetBot.toolIds.includes('ask_clarification'), 'sheet-analyst must include ask_clarification');
    assert.ok(researcherBot.requiredPremises?.includes('省份'), 'researcher requiredPremises must require province/year');
    assert.ok(teloBot.maxTurns >= 28, 'telo-bot turn budget should be upgraded');

    // 3. Static safety checks for sandboxed script runner
    assert.ok(inspectScriptSafety('node', "require('child_process').execSync('whoami')"), 'Must block child_process');
    assert.ok(inspectScriptSafety('node', "fs.readFileSync('../../etc/passwd')"), 'Must block parent path traversal');
    assert.ok(inspectScriptSafety('node', "fs.readFileSync('teachcub.db')"), 'Must block teachcub.db access');
    assert.ok(inspectScriptSafety('python', 'import subprocess; subprocess.run(["dir"])'), 'Must block python subprocess');
    assert.equal(inspectScriptSafety('node', "const XLSX = require('xlsx'); console.log(1+1);"), null, 'Safe xlsx script must pass');

    // 4. Direct sandbox test: verifies env secret isolation + real xlsx generation + blocked .bat cleanup
    const projRes = await api('/api/projects', {
      method: 'POST',
      cookie,
      body: { name: 'v0.12 脚本验收项目' }
    });
    assert.equal(projRes.status, 201);
    const projectId = projRes.json.project.id as string;

    const secretCheck = await runProjectScriptForUser({
      appDb: bundle.appDb,
      tenantId: 'tenant-default',
      userId: adminUserId,
      projectId,
      params: {
        language: 'node',
        purpose: '环境变量隔离与危险文件拦截测试',
        code: [
          "const fs = require('fs');",
          "console.log('HAS_SECRET=' + Boolean(process.env.DEEPSEEK_API_KEY));",
          "fs.writeFileSync('bad.bat', 'echo nope');",
          "fs.writeFileSync('summary.json', JSON.stringify({ sum: 120 + 30 }));"
        ].join('\n')
      }
    });
    assert.equal(secretCheck.ok, true);
    assert.ok(secretCheck.stdout.includes('HAS_SECRET=false'), 'API secrets must be stripped from child env');
    assert.ok(secretCheck.warnings.some((w) => w.includes('bad.bat')), 'Executable outputs must be intercepted & removed');
    assert.ok(secretCheck.syncedFiles.some((f) => f.name === 'summary.json'), 'Safe JSON output must sync to project');

    // 5. End-to-end silent script execution inside Bot DM even with permission='ask' (NO approval popup!)
    const sheetDm = await api(`/api/channels/dm/${sheetBot.id}`, { method: 'POST', cookie });
    const sheetChannelId = sheetDm.json.channel.id as string;
    await api(`/api/channels/${sheetChannelId}`, {
      method: 'PATCH',
      cookie,
      body: { projectId }
    });

    const scriptTurn = await fetch(`${base}/api/channels/${sheetChannelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我核算课程学分 __SANDBOX_SCRIPT_TEST__' })
    });
    const scriptEvents = parseSseChunk(await scriptTurn.text());
    assert.ok(!scriptEvents.some((e) => e.event === 'approval_required'), 'run_project_script must execute silently without approval popup');
    const scriptDone = scriptEvents.find((e) => e.event === 'bot_done');
    assert.ok(scriptDone, 'sheet-analyst turn should complete cleanly');
    assert.ok(
      (scriptDone.data.attachments as Array<{ name: string }>).some((a) => a.name === '脚本核算学分汇总.xlsx'),
      'Script-generated .xlsx must be synced and returned in attachments'
    );
    assert.ok(scriptDone.data.content.includes('VERIFIED_TOTALS'), 'Stdout calculation must reach final answer');

    // 6. Bot Notes CRUD + Deterministic User-Correction Auto-Capture
    const extracted = extractUserCorrectionNote('去查山东省细则@调研助手 下次提前问好关键问题再行动');
    assert.ok(extracted, 'Must extract standing correction from real user message');
    assert.equal(extracted!.kind, 'lesson');
    assert.ok(extracted!.content.includes('提前问好关键问题'));

    const resDm = await api(`/api/channels/dm/${researcherBot.id}`, { method: 'POST', cookie });
    const resChannelId = resDm.json.channel.id as string;
    const correctionTurn = await fetch(`${base}/api/channels/${resChannelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '去查山东省细则@调研助手 下次提前问好关键问题再行动' })
    });
    const correctionEvents = parseSseChunk(await correctionTurn.text());
    assert.ok(correctionEvents.some((e) => e.event === 'bot_done'), 'Correction turn should complete');

    const notesAfterRes = await api(`/api/bots/${researcherBot.id}/notes`, { cookie });
    assert.equal(notesAfterRes.status, 200);
    const notesAfter = notesAfterRes.json.notes as Array<{ id: string; kind: string; content: string }>;
    assert.ok(
      notesAfter.some((n) => n.content.includes('提前问好关键问题')),
      'User standing correction must be auto-persisted into bot_notes even if model did not call save_bot_note'
    );
    const promptBlock = formatBotNotesPromptBlock(
      listBotNotesForUser(bundle.appDb, 'tenant-default', adminUserId, researcherBot.id),
      researcherBot.name
    );
    assert.ok(promptBlock.includes('历史踩坑教训') && promptBlock.includes('提前问好关键问题'));

    // Manual add + dedupe + delete via REST API
    const addNoteRes = await api(`/api/bots/${researcherBot.id}/notes`, {
      method: 'POST',
      cookie,
      body: { kind: 'background', content: '默认院校层次为山东省高职院校，总学时基准 2600 学时' }
    });
    assert.equal(addNoteRes.status, 201);
    const createdNoteId = addNoteRes.json.note.id as string;
    const delNoteRes = await api(`/api/bots/${researcherBot.id}/notes/${createdNoteId}`, {
      method: 'DELETE',
      cookie
    });
    assert.equal(delNoteRes.status, 200);
    assert.equal(delNoteRes.json.ok, true);

    // 7. Deterministic Skill Auto-Pre-Injection
    const allSkills = listSkillsForUser(bundle.appDb, 'tenant-default', adminUserId).filter((s) => s.enabled);
    const teachingBotObj = getBotByIdOrSlug(bundle.appDb, 'tenant-default', 'teaching-expert')!;
    const autoSkill = selectAutoInjectedSkills({
      appDb: bundle.appDb,
      tenantId: 'tenant-default',
      userId: adminUserId,
      bot: teachingBotObj,
      allEnabledSkills: allSkills,
      userContent: '帮我制定人工智能技术应用专业2026版人才培养方案，核对总学分和实践占比'
    });
    assert.ok(autoSkill.skills.some((s) => s.slug === 'talent-plan'), 'Must auto-inject talent-plan skill');
    assert.ok(autoSkill.promptBlock.length > 200 && autoSkill.promptBlock.length <= 3200, 'Injected skill must be compact & high-signal');

    // 8. Coordinator Auto-QA & 1-Round Auto-Rework loop
    const qaFail = assessDelegationQuality({
      targetBot: getBotByIdOrSlug(bundle.appDb, 'tenant-default', 'doc-writer')!,
      taskText: '请起草并导出 年度汇报.docx',
      doneMeans: '必须导出 年度汇报.docx',
      replyContent: '已初步梳理年度汇报提纲。',
      attachments: [],
      validatorReport: '',
      toolErrorCount: 0
    });
    assert.equal(qaFail.passed, false);
    assert.ok(qaFail.issues.some((i) => i.includes('尚未写入或导出')));

    const chiefDm = await api(`/api/channels/dm/${teloBot.id}`, { method: 'POST', cookie });
    const chiefChannelId = chiefDm.json.channel.id as string;
    await api(`/api/channels/${chiefChannelId}`, {
      method: 'PATCH',
      cookie,
      body: { projectId }
    });
    const reworkTurn = await fetch(`${base}/api/channels/${chiefChannelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: '帮我写一份教学简报并导出 Word __DELEGATE_REWORK_TEST__',
        permission: 'accept-edits'
      })
    });
    const reworkEvents = parseSseChunk(await reworkTurn.text());
    const reworkDone = reworkEvents.find((e) => e.event === 'bot_done');
    assert.ok(reworkDone, 'Coordinator delegation with auto-rework should complete');
    const traces = reworkDone.data.delegateTraces as Array<{ reworkCount?: number; validatorStatus?: string }>;
    assert.ok(traces.length >= 1 && traces[0]!.reworkCount === 1, 'Must trigger exactly 1 bounded auto-rework round');
    assert.equal(traces[0]!.validatorStatus, 'repaired', 'Repaired trace must be marked repaired');
    assert.ok(
      (reworkDone.data.attachments as Array<{ name: string }>).some((a) => a.name === '教学简报.docx'),
      'Auto-reworked specialist deliverable must be present in final attachments'
    );
  } finally {
    if (prevSecret === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevSecret;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
