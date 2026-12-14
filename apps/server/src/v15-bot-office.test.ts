import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { createServer } from './app.js';
import { initDatabase } from './db.js';
import { newId } from './crypto.js';
import {
  getSkillDetailForUser,
  listSkillsForUser,
  readSkillReferenceForUser
} from './catalog.js';
import {
  assessDelegationQuality,
  buildCompactSkillsSummary,
  selectAutoInjectedSkills
} from './bot-intelligence.js';
import { ensureTenantDefaultBots, listBotsForUser } from './bots.js';
import {
  buildProjectContextPromptBlock,
  PROJECT_CONTEXT_FILENAME,
  readProjectContextCardRaw,
  upsertProjectContextEntries
} from './project-context.js';
import { buildProDocxBuffer, buildProXlsxBuffer } from './office-engine.js';
import {
  auditPptxDeckLayout,
  buildPptxBuffer,
  buildZipArchive,
  editPptxBuffer,
  formatPptxOutlineText,
  parsePptxBuffer,
  readZipArchive
} from './pptx-studio.js';

const REPO_ROOT = path.resolve(process.cwd(), '..', '..');

function getSeedAdmin(appDb: ReturnType<typeof initDatabase>): import('@teachcub/shared').UserDTO {
  const row = appDb.db
    .prepare(`SELECT id, tenant_id, username, display_name, role, created_at FROM users ORDER BY created_at ASC LIMIT 1`)
    .get() as
    | { id: string; tenant_id: string; username: string; display_name: string; role: import('@teachcub/shared').UserRole; created_at: string }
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

function makeMultiToolOpenAiSse(opts: {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}): string {
  const chunks: string[] = [];
  const base = { id: 'chatcmpl-v15', object: 'chat.completion.chunk', created: 1700000000, model: 'test-v15-v1' };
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

async function consumeSse(res: Response): Promise<Array<{ event: string; data: any }>> {
  assert.ok(res.body);
  const reader = res.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  const events: Array<{ event: string; data: any }> = [];
  const pushBlock = (block: string) => {
    let event = 'message';
    const lines: string[] = [];
    for (const l of block.split(/\r?\n/)) {
      if (l.startsWith('event:')) event = l.slice(6).trim();
      else if (l.startsWith('data:')) lines.push(l.slice(5).trim());
    }
    if (!lines.length) return;
    let data: any;
    try {
      data = JSON.parse(lines.join('\n'));
    } catch {
      data = lines.join('\n');
    }
    events.push({ event, data });
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let m = buf.match(/\r?\n\r?\n/);
    while (m && m.index !== undefined) {
      pushBlock(buf.slice(0, m.index));
      buf = buf.slice(m.index + m[0].length);
      m = buf.match(/\r?\n\r?\n/);
    }
  }
  if (buf.trim()) pushBlock(buf.trim());
  return events;
}

// 1x1 valid transparent PNG
const TINY_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=',
  'base64'
);

test('Suite 53A: v0.15.0 Pure-Chinese 3-Layer Progressive Skills, Scoped L1 & Safe read_skill_reference', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v15-skills-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    const skills = listSkillsForUser(appDb, admin.tenantId, admin.id);
    assert.ok(skills.length >= 32, `Expected >=32 active pure-Chinese skills, got ${skills.length}`);

    // 1. Every skill's SKILL.md must be compact (<= 1,850 chars) and free of broken external python script refs
    for (const sk of skills) {
      const detail = getSkillDetailForUser(appDb, admin.tenantId, admin.id, sk.id);
      assert.ok(detail, `Skill detail missing for ${sk.id}`);
      assert.ok(
        detail.skillMd.length <= 1850,
        `Skill ${sk.id} SKILL.md too long (${detail.skillMd.length} chars > 1850)`
      );
      assert.ok(
        !/python\s+scripts\/|scripts\/office\/unpack\.py/i.test(detail.skillMd),
        `Skill ${sk.id} still references broken external scripts/`
      );
    }

    // 2. L1 compact summary scoped by preferredSkillIds is much smaller than full list
    const fullSummary = buildCompactSkillsSummary(skills, [], new Set());
    const scopedSummary = buildCompactSkillsSummary(skills, ['xlsx', 'teachcub-data-analyst'], new Set());
    assert.ok(scopedSummary.includes('xlsx'), 'Scoped summary must include preferred skill xlsx');
    assert.ok(scopedSummary.length < fullSummary.length * 0.7, 'Scoped L1 summary should be substantially shorter than full catalog');

    // 3. Auto-injected skill guide keeps full body (not destructively truncated) + references hint
    const injected = selectAutoInjectedSkills({
      appDb,
      tenantId: admin.tenantId,
      userId: admin.id,
      allEnabledSkills: skills,
      userContent: '帮我编制一份2025级大数据技术专业人才培养方案并核算学时学分'
    });
    assert.ok(injected.skills.some((s) => s.slug === 'talent-plan'), 'Must auto-inject talent-plan');
    assert.ok(injected.promptBlock.includes('read_skill_reference'), 'Should include L3 read_skill_reference hint');

    // 4. L3 readSkillReferenceForUser normal read & path-traversal rejection
    const refOk = readSkillReferenceForUser(
      appDb,
      admin.tenantId,
      admin.id,
      'talent-plan',
      '培养方案编制.md'
    );
    assert.ok(refOk.ok, `Expected valid reference read, got ${refOk.ok ? '' : refOk.error}`);
    assert.ok(refOk.content.length > 50, 'Reference content should be non-empty');

    const refTraversal1 = readSkillReferenceForUser(
      appDb,
      admin.tenantId,
      admin.id,
      'talent-plan',
      '../SKILL.md'
    );
    assert.equal(refTraversal1.ok, false, 'Path traversal with .. must be blocked');

    const refTraversal2 = readSkillReferenceForUser(
      appDb,
      admin.tenantId,
      admin.id,
      'humanizer-chinese',
      'C:\\Windows\\win.ini'
    );
    assert.equal(refTraversal2.ok, false, 'Absolute Windows path must be blocked');
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 53B: v0.15.0 Bot SOUL Slimming, telo-bot Tool Decoupling & v14->v15 Migration Preservation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v15-bots-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    const admin = getSeedAdmin(appDb);
    const bots = listBotsForUser(appDb, admin);
    assert.ok(bots.length >= 14, `Expected >=14 built-in bots, got ${bots.length}`);

    for (const b of bots) {
      assert.equal(b.roleAssetSlug, null, `Bot ${b.slug} should have retired roleAssetSlug=null`);
      assert.ok(b.duty.length <= 260, `Bot ${b.slug} duty should stay concise (<=260 chars), got ${b.duty.length}`);
    }

    const chief = bots.find((b) => b.slug === 'telo-bot')!;
    assert.ok(chief, 'telo-bot must exist');
    assert.ok(chief.toolIds.length <= 18, `telo-bot should be slimmed <=18 tools, got ${chief.toolIds.length}`);
    for (const forbidden of [
      'write_project_file',
      'export_office_document',
      'run_project_script',
      'create_pptx_deck',
      'web_browser_open',
      'run_local_command'
    ]) {
      assert.ok(!chief.toolIds.includes(forbidden), `telo-bot should NOT hold heavy tool ${forbidden}`);
    }

    // Specialist bots share Office capabilities
    const advisor = bots.find((b) => b.slug === 'teaching-expert')!;
    assert.ok(advisor.toolIds.includes('export_office_document'));
    assert.ok(advisor.toolIds.includes('run_project_script'));

    // Simulate legacy v14 DB state for telo-bot with custom name/model + heavy tools + retired skill
    appDb.db
      .prepare(
        `UPDATE bots SET name = ?, model = ?, prompt_version = 14, tool_ids_json = ?, skill_ids_json = ? WHERE tenant_id = ? AND slug = 'telo-bot'`
      )
      .run(
        '我的专属总管',
        'custom-chief-model',
        JSON.stringify([...chief.toolIds, 'write_project_file', 'export_office_document', 'web_browser_open']),
        JSON.stringify(['brainstorming', 'writing-plans', 'humanizer-chinese']),
        admin.tenantId
      );

    ensureTenantDefaultBots(appDb, admin.tenantId);
    const migrated = listBotsForUser(appDb, admin).find((b) => b.slug === 'telo-bot')!;
    assert.equal(migrated.name, '我的专属总管', 'Migration must preserve user custom bot name');
    assert.equal(migrated.model, 'custom-chief-model', 'Migration must preserve user custom model');
    assert.ok(!migrated.toolIds.includes('write_project_file'), 'Migration must strip retired heavy tools from telo-bot');
    assert.ok(!migrated.toolIds.includes('export_office_document'), 'Migration must strip export_office_document from telo-bot');
    assert.ok(!migrated.skillIds.includes('brainstorming'), 'Migration must strip retired brainstorming skill');
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 53C: v0.15.0 Shared project-context.md, Real doneMeans Gate, Parallel Fan-Out & chat_attachments Pass-Through', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v15-collab-'));
  const appDb = initDatabase({ dataDir: tmpDir, repoRoot: REPO_ROOT });
  try {
    // 1. Shared Project Context Card unit checks
    const admin = getSeedAdmin(appDb);
    const projId = newId('prj');
    appDb.db
      .prepare(`INSERT INTO projects (id, tenant_id, user_id, name, description, created_at) VALUES (?, ?, ?, ?, '', ?)`)
      .run(projId, admin.tenantId, admin.id, '人培测试项目', new Date().toISOString());

    const up1 = upsertProjectContextEntries(appDb, admin.tenantId, admin.id, projId, {
      section: 'premises',
      entries: ['省份：山东省，学制：三年制高职']
    });
    assert.equal(up1.file.name, PROJECT_CONTEXT_FILENAME);
    assert.equal(up1.addedCount, 1);

    const upNum = upsertProjectContextEntries(appDb, admin.tenantId, admin.id, projId, {
      section: 'numbers',
      entries: ['总学时 2860，总学分 148，实践占比 58.2%']
    });
    assert.equal(upNum.addedCount, 1);

    // Dedupe on duplicate write
    const up2 = upsertProjectContextEntries(appDb, admin.tenantId, admin.id, projId, {
      section: 'premises',
      entries: ['省份：山东省，学制：三年制高职']
    });
    assert.equal(up2.addedCount, 0, 'Duplicate premise should be deduplicated');

    const upDec = upsertProjectContextEntries(appDb, admin.tenantId, admin.id, projId, {
      section: 'decisions',
      entries: ['PPT 汇报移出主流程，按需派生']
    });
    assert.equal(upDec.addedCount, 1);

    const rawCard = readProjectContextCardRaw(appDb, admin.tenantId, admin.id, projId);
    assert.ok(rawCard.includes('山东省'));
    assert.ok(rawCard.includes('2860'));
    assert.ok(rawCard.includes('PPT 汇报移出主流程'));
    const promptBlock = buildProjectContextPromptBlock(appDb, admin.tenantId, admin.id, projId);
    assert.ok(promptBlock.includes('project-context.md'));

    // 2. Real doneMeans verification gate
    const bots = listBotsForUser(appDb, admin);
    const advisorBot = bots.find((b) => b.slug === 'teaching-expert')!;
    const sheetBot = bots.find((b) => b.slug === 'sheet-analyst')!;

    const failMissingDocx = assessDelegationQuality({
      targetBot: advisorBot,
      taskText: '请生成人工智能专业人才培养方案 Word 文档',
      doneMeans: '必须导出正式 Word (.docx) 方案文件并附带出处链接',
      replyContent: '已完成人工智能专业人才培养方案初稿整理，所有章节均已起草完毕并核对无误。',
      validatorReport: '',
      toolErrorCount: 0,
      toolEvents: [],
      attachments: [{ fileId: 'f0', projectId: projId, name: '初稿.md', ext: 'MD', sizeBytes: 512 }]
    });
    assert.equal(failMissingDocx.passed, false);
    assert.ok(failMissingDocx.issues.join(' ').includes('.docx'));

    const failMissingScript = assessDelegationQuality({
      targetBot: sheetBot,
      taskText: '核算总学时并导出 Excel',
      doneMeans: '必须使用脚本实算总学时并导出 .xlsx 表格',
      replyContent: '已手工核算出总学时为 2860 学时，实践占比 58%。',
      validatorReport: '',
      toolErrorCount: 0,
      toolEvents: [],
      attachments: [{ fileId: 'f1', projectId: projId, name: '汇总.xlsx', ext: 'XLSX', sizeBytes: 1024 }]
    });
    assert.equal(failMissingScript.passed, false);
    assert.ok(failMissingScript.issues.join(' ').includes('run_project_script'));

    const passFull = assessDelegationQuality({
      targetBot: sheetBot,
      taskText: '核算总学时并导出 Excel',
      doneMeans: '必须使用脚本实算并导出 .xlsx 表格且附来源链接',
      replyContent: '已通过脚本实算核对全部 42 门课程，总学时 2860、实践占比 58.2%，详见 https://edu.shandong.gov.cn/demo 。',
      validatorReport: '',
      toolErrorCount: 0,
      toolEvents: [
        { toolCallId: 't1', toolName: 'run_project_script', status: 'done', summary: 'ok' }
      ],
      attachments: [{ fileId: 'f1', projectId: projId, name: '汇总.xlsx', ext: 'XLSX', sizeBytes: 1024 }]
    });
    assert.equal(passFull.passed, true, `Expected full pass, got issues: ${passFull.issues.join('; ')}`);
  } finally {
    appDb.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Full E2E Server Test: Parallel Fan-Out (`parallel: true`) + automatic `chat_attachments` pass-through
  const srvTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v15-e2e-'));
  let mockServer: http.Server | null = null;
  let teloServer: http.Server | null = null;
  let bundleClose: (() => void) | null = null;

  const specialistTimings: Record<string, { start: number; end: number }> = {};
  const specialistPrompts: Record<string, string> = {};
  let chiefCallIndex = 0;

  try {
    mockServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const msgs: Array<{ role: string; content: string }> = body.messages || [];
      const sysPrompt = msgs.find((m) => m.role === 'system')?.content || '';
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content || '';

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

      if (sysPrompt.includes('空间总管与任务调度中枢')) {
        chiefCallIndex++;
        if (chiefCallIndex === 1) {
          res.end(
            makeMultiToolOpenAiSse({
              toolCalls: [
                {
                  id: 'tc_par_1',
                  name: 'delegate_to_bot',
                  arguments: {
                    targetBot: 'researcher',
                    task: '并行调研国家专业教学标准核心要求',
                    parallel: true
                  }
                },
                {
                  id: 'tc_par_2',
                  name: 'delegate_to_bot',
                  arguments: {
                    targetBot: 'doc-writer',
                    task: '并行提取用户上传材料中的关键结构要点',
                    parallel: true
                  }
                }
              ]
            })
          );
        } else {
          res.end(
            makeMultiToolOpenAiSse({
              text: '两位专家已并行完成调研与材料提取，结论已汇总完毕。'
            })
          );
        }
        return;
      }

      if (!sysPrompt.includes('调研助手') && !sysPrompt.includes('文档助手')) {
        // Ignore background post-turn memory extraction calls
        res.end(makeMultiToolOpenAiSse({ text: '[]' }));
        return;
      }

      const tag = sysPrompt.includes('调研助手') ? 'researcher' : 'doc-writer';
      if (!specialistPrompts[tag]) specialistPrompts[tag] = `${sysPrompt}\n${lastUser}`;
      const start = Date.now();
      await new Promise((r) => setTimeout(r, 320));
      const end = Date.now();
      if (!specialistTimings[tag]) specialistTimings[tag] = { start, end };
      res.end(
        makeMultiToolOpenAiSse({
          text: `${tag} 已完成并行任务并已读取用户随消息上传的附件核心信息，结果已整理完毕并附带完整要点说明供总管汇总交付。`
        })
      );
    });

    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockServer.address() as AddressInfo).port;

    const bundle = createServer({ dataDir: srvTmp, repoRoot: REPO_ROOT });
    bundleClose = () => bundle.close();
    teloServer = http.createServer(bundle.app);
    await new Promise<void>((resolve) => teloServer!.listen(0, '127.0.0.1', resolve));
    const port = (teloServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Login as admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;

    // Add HTTP mock provider
    const provRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'V15 Mock',
        baseUrl: `http://127.0.0.1:${mockPort}/v1`,
        apiKey: 'sk-v15-test',
        models: ['test-v15-v1'],
        isDefault: true
      })
    });
    assert.ok(provRes.status === 200 || provRes.status === 201, `Provider create failed: ${provRes.status}`);

    // Find Telo Bot DM channel
    const chListRes = await fetch(`${baseUrl}/api/channels`, { headers: { Cookie: cookie } });
    const chList = (await chListRes.json()) as { channels: Array<{ id: string; name: string; kind: string }> };
    const chiefDm = chList.channels.find((c) => c.kind === 'dm' && /Telo Bot/i.test(c.name));
    assert.ok(chiefDm, `Expected Telo Bot DM channel, got: ${chList.channels.map((c) => `${c.kind}:${c.name}`).join(', ')}`);

    // Upload chat attachment
    const form = new FormData();
    form.append(
      'file',
      new Blob(['本校2025级人工智能技术应用专业关键要求：总学分148，实践占比不少于55%。'], { type: 'text/plain' }),
      '校本模板要点.txt'
    );
    const upRes = await fetch(`${baseUrl}/api/attachments/upload`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form
    });
    assert.ok(upRes.status === 200 || upRes.status === 201, `Chat attachment upload failed: ${upRes.status}`);
    const upJson = (await upRes.json()) as { attachment: { id: string; name: string } };
    const attId = upJson.attachment.id;

    // Send message with real frontend <!--TELO_ATT:[...]--> JSON marker to Telo Bot DM
    const attHeader = `<!--TELO_ATT:${JSON.stringify([{ attachmentId: attId, name: '校本模板要点.txt', isImage: false }])}-->`;
    const msgRes = await fetch(`${baseUrl}/api/channels/${chiefDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: `${attHeader}\n请并行处理这份材料并给出调研摘要`
      })
    });
    assert.equal(msgRes.status, 200);
    const events = await consumeSse(msgRes);
    assert.ok(events.some((e) => e.event === 'done'), 'Stream must complete with done event');

    // Assert true concurrent overlap between researcher and doc-writer
    assert.ok(specialistTimings.researcher && specialistTimings['doc-writer'], 'Both specialists must have executed');
    const overlap =
      Math.min(specialistTimings.researcher.end, specialistTimings['doc-writer'].end) -
      Math.max(specialistTimings.researcher.start, specialistTimings['doc-writer'].start);
    assert.ok(
      overlap >= 120,
      `Expected parallel fan-out execution overlap >=120ms, got ${overlap}ms | debug=${JSON.stringify({
        chiefCallIndex,
        specialistTimings,
        delegateEvents: events
          .filter((e) => e.event.startsWith('delegate') || e.event.startsWith('tool'))
          .map((e) => ({ ev: e.event, name: e.data?.toolName || e.data?.botName, at: e.data?._ts }))
      })}`
    );

    // Assert automatic chat_attachments pass-through reached specialist bots
    assert.ok(
      specialistPrompts['doc-writer']!.includes(attId) && specialistPrompts['doc-writer']!.includes('校本模板要点.txt'),
      `Delegated doc-writer must automatically receive user chat_attachment metadata & excerpt, got: ${specialistPrompts['doc-writer']}`
    );
    assert.ok(
      specialistPrompts['doc-writer']!.includes('总学分148'),
      `Delegated doc-writer should receive extracted text preview of uploaded chat attachment | snippet=${specialistPrompts['doc-writer']!.slice(specialistPrompts['doc-writer']!.indexOf(attId) - 60, specialistPrompts['doc-writer']!.indexOf(attId) + 220)}`
    );
  } finally {
    if (teloServer) await new Promise<void>((r) => teloServer!.close(() => r()));
    if (mockServer) await new Promise<void>((r) => mockServer!.close(() => r()));
    if (bundleClose) bundleClose();
    fs.rmSync(srvTmp, { recursive: true, force: true });
  }
});

test('Suite 53D: v0.15.0 Office 3-Suite Pro Engines (docx + Template Injection, exceljs Formulas, pptx 4 New Visual Layouts & Audit)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v15-office-'));
  try {
    // 1. Standalone Pro Word (.docx) with cover, TOC, headers/footers, fixed tables, blockquotes & local PNG
    const imgPath = path.join(tmpDir, 'demo-chart.png');
    fs.writeFileSync(imgPath, TINY_PNG_BUF);

    const sampleMd = [
      '# 一、专业定位与培养目标',
      '本方案严格对齐 **2025 版专业教学标准**，确保 `实践占比 >= 55%`。',
      '> 注：所有课程学时均通过脚本自动核算。',
      '',
      '![学时结构图](demo-chart.png)',
      '',
      '# 二、课程学时统计表',
      '| 课程模块 | 学时 | 学分 | 占比 |',
      '| :--- | ---: | ---: | ---: |',
      '| 公共基础课 | 640 | 36 | 22.4% |',
      '| 专业核心课 | 1280 | 64 | 44.8% |',
      '| **合计** | **2860** | **148** | **100%** |',
      '',
      '# 三、实施保障',
      '- 师资队伍：双师型教师比例不低于 60%',
      '- 实训基地：校企共建 AI 算力实训室',
      '',
      '# 四、质量评价',
      '1. 过程性考核占比 50%',
      '2. 综合实训答辩占比 50%'
    ].join('\n');

    const proDocx = await buildProDocxBuffer({
      title: '人工智能技术应用专业人才培养方案',
      subtitle: '2025 级 · 三年制高职',
      organization: '某某职业技术学院',
      docNumber: '教字〔2025〕18 号',
      date: '2025-09-01',
      includeCover: true,
      includeToc: true,
      projectDir: tmpDir,
      markdownBody: sampleMd
    });
    const docxZip = readZipArchive(proDocx);
    const docXml = docxZip.get('word/document.xml')?.toString('utf8') || '';
    assert.ok(docXml.includes('<w:tbl>'), 'Pro docx must emit native Word <w:tbl>');
    assert.ok(docXml.includes('<w:tblHeader/>'), 'Pro docx table must mark <w:tblHeader/>');
    assert.ok(docXml.includes('<w:cantSplit/>'), 'Pro docx table rows must mark <w:cantSplit/>');
    assert.ok(docXml.includes('type="fixed"'), 'Pro docx table must use fixed column layout');
    assert.ok(docXml.includes('目  录'), 'Pro docx should include generated TOC section');
    assert.ok(docXml.includes('教字〔2025〕18 号'), 'Pro docx cover should render docNumber');
    assert.ok(
      Array.from(docxZip.keys()).some((k) => k.startsWith('word/media/')),
      'Pro docx should embed local project image inside word/media/'
    );
    assert.ok(
      Array.from(docxZip.keys()).some((k) => /^word\/header\d+\.xml$/.test(k)),
      'Pro docx should include header XML'
    );
    assert.ok(
      Array.from(docxZip.keys()).some((k) => /^word\/footer\d+\.xml$/.test(k)),
      'Pro docx should include footer XML'
    );

    // 2. Real .docx Template Injection preserving school redhead header/footer/styles
    const mockTemplateZip = buildZipArchive([
      {
        name: '[Content_Types].xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'
      },
      {
        name: 'word/header1.xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>红头文件页眉-山科专属模板</w:t></w:r></w:p></w:hdr>'
      },
      {
        name: 'word/footer1.xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>教务处印制</w:t></w:r></w:p></w:ftr>'
      },
      {
        name: 'word/document.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:p><w:r><w:t>{{TITLE}}</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>制订单位：{{</w:t></w:r><w:r><w:t>ORG}}</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>{{</w:t></w:r><w:r><w:t>CONTENT}}</w:t></w:r></w:p>' +
          '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>' +
          '</w:body></w:document>'
      }
    ]);
    const injectedDocx = await buildProDocxBuffer({
      title: '2025级大数据人才培养方案',
      organization: '信息工程学院',
      templateBuffer: mockTemplateZip,
      markdownBody: '# 一、培养目标\n\n| 类别 | 学时 |\n|---|---|\n| 实践教学 | 1500 |'
    });
    const injectedZip = readZipArchive(injectedDocx);
    assert.ok(
      injectedZip.get('word/header1.xml')?.toString('utf8').includes('红头文件页眉-山科专属模板'),
      'Template injection must preserve original template header verbatim'
    );
    assert.ok(
      injectedZip.get('word/footer1.xml')?.toString('utf8').includes('教务处印制'),
      'Template injection must preserve original template footer verbatim'
    );
    const injDocXml = injectedZip.get('word/document.xml')?.toString('utf8') || '';
    assert.ok(injDocXml.includes('2025级大数据人才培养方案'), 'Template {{TITLE}} must be replaced');
    assert.ok(injDocXml.includes('信息工程学院'), 'Split-run template {{ORG}} must be replaced');
    assert.ok(!injDocXml.includes('CONTENT}}'), 'Split-run {{CONTENT}} placeholder must be replaced');
    assert.ok(injDocXml.includes('<w:tbl>'), 'Injected markdown table must become native Word <w:tbl>');
    assert.ok(injDocXml.includes('实践教学'), 'Injected body content must appear in template document');

    // 3. Multi-sheet ExcelJS (.xlsx) with real formulas, cached values, percentages & anomaly highlighting
    const xlsxBuf = await buildProXlsxBuffer({
      title: '学时核验表',
      sheets: [
        {
          name: '课程学时汇总',
          headers: ['模块', '学时', '占比', '校验结论'],
          rows: [
            ['公共基础课', 640, '22.4%', '达标'],
            ['专业核心课', 1280, '44.8%', '达标'],
            ['集中实践课', 940, '32.8%', '超标异常'],
            ['合计', '=SUM(B2:B4)', '=ROUND(B4/B5,3)', '已核算']
          ],
          footnote: '注：本表由 Telo ExcelJS 专业引擎自动生成。'
        },
        {
          name: '学期分布',
          headers: ['学期', '周学时'],
          rows: [
            ['第一学期', 24],
            ['第二学期', 26],
            ['合计', '=SUM(B2:B3)']
          ]
        }
      ]
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as any);
    assert.equal(wb.worksheets.length, 2, 'Excel workbook must contain 2 sheets');
    const ws1 = wb.getWorksheet('课程学时汇总')!;
    assert.ok(ws1, 'Sheet 课程学时汇总 must exist');
    assert.equal(ws1.views?.[0]?.state, 'frozen', 'Header row must be frozen');
    const sumCellVal = ws1.getCell('B5').value as { formula?: string; result?: number };
    assert.equal(sumCellVal.formula, 'SUM(B2:B4)', 'Total cell must store real Excel formula');
    assert.equal(sumCellVal.result, 2860, 'Formula cell must pre-evaluate accurate cached result');
    const pctCell = ws1.getCell('C2');
    assert.equal(pctCell.numFmt, '0.0%', 'Percentage string should receive 0.0% number format');
    const anomalyCell = ws1.getCell('D4');
    assert.equal((anomalyCell.fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFFDE8E8', 'Anomaly cell must be highlighted rose-red');

    // 4. Enhanced PPTX Studio: 4 new visual layouts (kpi/chart/timeline/matrix) + round-trip + edit + audit
    const deckInput = {
      title: '人工智能专业建设汇报',
      theme: 'academic-navy' as const,
      slides: [
        { layout: 'title' as const, title: '人工智能专业建设汇报', subtitle: '2025 年度进展' },
        {
          layout: 'kpi' as const,
          title: '核心建设指标总览',
          kpis: [
            { label: '总学时', value: '2,860', delta: '+4.2%', note: '符合国家指导意见' },
            { label: '实践教学占比', value: '58.2%', delta: '高于50%底线', note: '理实一体化' },
            { label: '校企合作企业', value: '18 家', note: '覆盖 3 大核心岗位' }
          ],
          bullets: ['关键指标全部优于省级示范线'],
          notes: '本页展示专业核心 KPI'
        },
        {
          layout: 'chart' as const,
          title: '各模块学时占比分布',
          chart: {
            kind: 'horizontal_bar' as const,
            unit: '学时',
            items: [
              { label: '专业核心课', value: 1280, highlight: true },
              { label: '集中实践', value: 940 },
              { label: '公共基础', value: 640 }
            ]
          }
        },
        {
          layout: 'timeline' as const,
          title: '三年培养推进路线图',
          timeline: [
            { step: '第一年', title: '通识筑基', detail: 'Python、数学基础与 AI 导论' },
            { step: '第二年', title: '核心实战', detail: '机器学习、大模型应用与项目实训' },
            { step: '第三年', title: '顶岗成才', detail: '企业真实项目毕业设计与顶岗实习' }
          ]
        },
        {
          layout: 'matrix' as const,
          title: '四维能力培养矩阵',
          matrix: [
            { heading: '数据工程', badge: '基础', bullets: ['数据清洗', '标注治理'] },
            { heading: '模型应用', badge: '核心', bullets: ['提示工程', 'RAG 搭建'] },
            { heading: '系统部署', badge: '进阶', bullets: ['Docker 容器', 'API 服务'] },
            { heading: '职业素养', badge: '底线', bullets: ['信息安全', '团队协作'] }
          ]
        },
        { layout: 'summary' as const, title: '总结与下一步行动', bullets: ['落地校企共建', '推进数字化教材'] }
      ]
    };

    const cleanAudit = auditPptxDeckLayout(deckInput);
    assert.equal(cleanAudit.length, 0, `Well-designed deck should pass layout audit cleanly, got: ${cleanAudit.join('; ')}`);

    const pptxBuf = buildPptxBuffer(deckInput);
    const parsed = parsePptxBuffer(pptxBuf);
    assert.equal(parsed.slideCount, 6);
    assert.equal(parsed.slides[1]!.layout, 'kpi');
    assert.equal(parsed.slides[1]!.kpis?.length, 3);
    assert.equal(parsed.slides[1]!.kpis?.[0]!.value, '2,860');
    assert.equal(parsed.slides[2]!.layout, 'chart');
    assert.equal(parsed.slides[2]!.chart?.items.length, 3);
    assert.equal(parsed.slides[3]!.layout, 'timeline');
    assert.equal(parsed.slides[3]!.timeline?.length, 3);
    assert.equal(parsed.slides[4]!.layout, 'matrix');
    assert.equal(parsed.slides[4]!.matrix?.length, 4);

    const outline = formatPptxOutlineText(parsed);
    assert.ok(outline.includes('[KPI] 总学时：2,860'));
    assert.ok(outline.includes('专业核心课：1280学时'));
    assert.ok(outline.includes('[第一年] 通识筑基'));
    assert.ok(outline.includes('【数据工程 · 基础】'));

    // Partial edit on KPI slide preserves untouched chart/timeline/matrix slides
    const editedBuf = editPptxBuffer(pptxBuf, [
      {
        type: 'update_slide',
        slideIndex: 2,
        kpis: [
          { label: '总学时', value: '2,900', delta: '+5.5%' },
          { label: '实践教学占比', value: '60.0%' }
        ]
      }
    ]);
    const reParsed = parsePptxBuffer(editedBuf);
    assert.equal(reParsed.slides[1]!.kpis?.length, 2);
    assert.equal(reParsed.slides[1]!.kpis?.[0]!.value, '2,900');
    assert.equal(reParsed.slides[3]!.timeline?.length, 3, 'Untouched timeline slide must remain intact');

    // Audit flags overcrowded & monotonous slides
    const badAudit = auditPptxDeckLayout({
      title: '反例测试',
      slides: [
        { layout: 'bullets', title: '这是一条非常非常非常非常非常非常非常非常非常非常非常非常长的标题超过三十四个字', bullets: ['1', '2', '3', '4', '5', '6', '7'] },
        { layout: 'bullets', title: '连续第二页', bullets: ['要点'] },
        { layout: 'bullets', title: '连续第三页', bullets: ['要点'] },
        { layout: 'bullets', title: '连续第四页', bullets: ['要点'] },
        { layout: 'kpi', title: '过多 KPI', kpis: [{ label: 'a', value: '1' }, { label: 'b', value: '2' }, { label: 'c', value: '3' }, { label: 'd', value: '4' }, { label: 'e', value: '5' }] }
      ]
    });
    assert.ok(badAudit.some((w) => w.includes('标题过长')));
    assert.ok(badAudit.some((w) => w.includes('要点过多')));
    assert.ok(badAudit.some((w) => w.includes('连续 4 页')));
    assert.ok(badAudit.some((w) => w.includes('KPI 卡片超过 4 个')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
