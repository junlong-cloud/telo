import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { createServer } from './app.js';
import {
  applyHarnessContextTransform,
  getSkillHealthSummary,
  HarnessGuard,
  recordSkillRunTelemetry
} from './harness.js';
import { compareEvalRuns, computeMultiTrialMetrics } from './biz-eval.js';
import {
  getMcpConnectorHealth,
  preflightMcpConnectorHealth,
  recordMcpConnectorFailure,
  resetMcpConnectorHealth
} from './connectors.js';
import { getBotByIdOrSlug, listBotsForUser } from './bots.js';
import { upsertProjectFileForUser } from './files.js';
import { getSkillDetailForUser, listSkillsForUser, readSkillReferenceForUser } from './catalog.js';
import { assessDelegationQuality } from './bot-intelligence.js';
import { detectPhantomDeliveryClaim } from './pi-runtime.js';
import {
  buildProjectContextPromptBlock,
  readProjectContextCardRaw,
  upsertProjectContextEntries
} from './project-context.js';
import { buildProDocxBuffer, buildProXlsxBuffer } from './office-engine.js';
import {
  auditPptxDeckLayout,
  buildPptxBuffer,
  buildZipArchive,
  editPptxBuffer,
  parsePptxBuffer,
  readZipArchive
} from './pptx-studio.js';

interface EvalCaseResult {
  id: number;
  name: string;
  category: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

const TINY_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=',
  'base64'
);

function makeMultiToolOpenAiSse(opts: {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}): string {
  const chunks: string[] = [];
  const base = { id: 'chatcmpl-heval', object: 'chat.completion.chunk', created: 1700000000, model: 'harness-mock-v15' };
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

async function consumeSseText(res: Response): Promise<string> {
  return await res.text();
}

async function runHarnessBenchmark() {
  const results: EvalCaseResult[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-harness-eval-'));
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const bundle = createServer({ dataDir: tmpDir, repoRoot });
  const httpServer = await new Promise<http.Server>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });

  let caseIdx = 0;
  const runCase = async (category: string, name: string, fn: () => Promise<string>) => {
    caseIdx += 1;
    const id = caseIdx;
    const t0 = Date.now();
    try {
      const detail = await fn();
      const durationMs = Date.now() - t0;
      results.push({ id, category, name, passed: true, durationMs, detail });
      console.log(`[PASS] Harness ${id} [${category}]: ${name} (${durationMs}ms) — ${detail}`);
    } catch (err) {
      const durationMs = Date.now() - t0;
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ id, category, name, passed: false, durationMs, detail });
      console.error(`[FAIL] Harness ${id} [${category}]: ${name} (${durationMs}ms) — ${detail}`);
    }
  };

  try {
    const port = (httpServer.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const { user } = (await loginRes.json()) as { user: any };

    // Configure deterministic mock Pi provider
    await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Harness Eval Mock',
        baseUrl: 'mock://teachcub-local',
        models: ['deepseek-flash'],
        isDefault: true
      })
    });
    const projRes = await (
      await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name: 'Harness 评测工作区' })
      })
    ).json();
    const projectId = projRes.project.id as string;

    // 1. Loop-Breaker Fuse
    await runCase('Guardrails', '连续报错 3 次自动熔断防死循环', async () => {
      const bot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'talent-plan')!;
      const outcome = await bundle.runtime.runSessionTurn({
        user,
        sessionId: 'eval-loop-1',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'accept-edits',
        modelId: 'deepseek-flash',
        thinkingLevel: 'medium',
        history: [],
        userContent: '__HARNESS_LOOP_TEST__',
        bot,
        harnessOverrides: { maxConsecutiveToolErrors: 3, maxTurns: 10 },
        emit: () => {}
      });
      assert.ok(
        outcome.harnessEvents.some((e) => e.startsWith('loop_breaker:')),
        `Expected loop_breaker event, got ${JSON.stringify(outcome.harnessEvents)}`
      );
      assert.ok(outcome.content.includes('自动熔断'), 'Expected reply to report loop breaker halt');
      return `events=${outcome.harnessEvents.join(',')}, tools=${outcome.toolEvents.length}`;
    });

    // 2. Context Compaction
    await runCase('Guardrails', '超长上下文 transformContext 自动压缩保留系统提示与近期轮次', async () => {
      const guard = new HarnessGuard({ contextCompactTriggerChars: 600 });
      const bigMessages: any[] = [
        { role: 'system', content: 'SYSTEM_BASE', timestamp: 1 },
        ...Array.from({ length: 14 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `第 ${i + 1} 轮高校教研讨论记录：${'学时学分对齐要点'.repeat(18)}`,
          timestamp: i + 10
        }))
      ];
      const compacted = await applyHarnessContextTransform(bigMessages, guard);
      assert.equal((compacted[0] as any).role, 'system', 'must preserve leading system prompt');
      assert.ok(compacted.length < bigMessages.length, 'must shrink message count');
      assert.ok(guard.harnessEvents.includes('context_auto_compacted'), 'must log compaction event');
      return `${bigMessages.length} -> ${compacted.length} messages`;
    });

    // 3. Coordinator Telo Bot Delegation
    await runCase('Orchestration', '总协调 Telo Bot 自动委派专职 Bot 并沉淀运行轨迹账本', async () => {
      const teloBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'telo-bot')!;
      const outcome = await bundle.runtime.runSessionTurn({
        user,
        sessionId: 'eval-delegate-1',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'accept-edits',
        modelId: 'deepseek-flash',
        thinkingLevel: 'medium',
        history: [],
        userContent: '请安排文档助手帮我起草一份人工智能通识课公文与建设框架',
        bot: teloBot,
        sourceType: 'channel',
        sourceTitle: 'Harness 评测私信',
        emit: () => {}
      });
      assert.equal(outcome.delegateTraces.length, 1, 'Expected 1 specialist delegation');
      assert.equal(outcome.delegateTraces[0]!.botName, '文档助手');
      assert.equal(outcome.delegateTraces[0]!.status, 'done');
      return `delegated=${outcome.delegateTraces[0]!.botName}, duration=${outcome.delegateTraces[0]!.durationMs}ms`;
    });

    // 4. afterToolCall Auto-Validator
    await runCase('Guardrails', '写文件后 afterToolCall 智能触发高校 Python 质检闭环', async () => {
      const planBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'teaching-expert')!;
      const mdOutcome = await bundle.runtime.runSessionTurn({
        user,
        sessionId: 'eval-validator-md-1',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'accept-edits',
        modelId: 'deepseek-flash',
        thinkingLevel: 'medium',
        history: [],
        userContent: '请创建文件 方案框架草稿.md',
        bot: planBot,
        emit: () => {}
      });
      assert.ok(
        !mdOutcome.harnessEvents.includes('auto_validator:check_plan'),
        `check_plan should NOT false-alarm on narrative .md drafts`
      );
      const outcome = await bundle.runtime.runSessionTurn({
        user,
        sessionId: 'eval-validator-csv-1',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'accept-edits',
        modelId: 'deepseek-flash',
        thinkingLevel: 'medium',
        history: [],
        userContent: '请创建文件 课程数据校验.csv',
        bot: planBot,
        emit: () => {}
      });
      assert.ok(outcome.harnessEvents.includes('auto_validator:check_plan'), 'Expected auto_validator:check_plan on .csv');
      assert.ok(outcome.validatorReport.includes('check_plan.py'), 'Expected validatorReport populated');
      return outcome.validatorReport.replace(/\s+/g, ' ').slice(0, 68);
    });

    // 5. Anti-Phantom Delivery Claim Guard (v0.12.6 / v0.15.0)
    await runCase('Guardrails', '防假委派/假交付幻觉确定性拦截（拦截空口宣称，放行真实交付）', async () => {
      const chiefBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'telo-bot')!;
      const slideBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'slide-designer')!;
      const caughtPpt = detectPhantomDeliveryClaim({
        bot: chiefBot,
        replyContent: '已委派演示助手完成 4 页课件，演示助手交回了并已逐页核验《人工智能导论.pptx》，请查收。',
        toolEvents: [{ toolCallId: 't1', toolName: 'search_knowledge_base', status: 'done', summary: 'kb' }],
        attachments: []
      });
      assert.ok(caughtPpt, 'Must catch phantom delegation & fake .pptx claim when 0 delegate/export calls occurred');

      const allowedReal = detectPhantomDeliveryClaim({
        bot: slideBot,
        replyContent: '已生成《人工智能导论.pptx》并核验通过。',
        toolEvents: [{ toolCallId: 't2', toolName: 'create_pptx_deck', status: 'done', summary: 'ok' }],
        attachments: [{ fileId: 'f1', projectId, name: '人工智能导论.pptx', ext: 'PPTX', sizeBytes: 4096 }]
      });
      assert.equal(allowedReal, null, 'Must allow genuine delivery backed by real tool + attachment');
      return `caught="${String(caughtPpt).slice(0, 42)}..."`;
    });

    // 6. Dual-End Capabilities & Health
    await runCase('Runtime', '一源双端能力声明与 Pi 原生 6 文件工具清单', async () => {
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.brand, 'Telo');
      assert.equal(health.version, '0.18.1');
      assert.equal(health.capabilities.piNativeFileTools.length, 6);
      return `brand=${health.brand}, v${health.version}, nativeFileTools=${health.capabilities.piNativeFileTools.length}`;
    });

    // 7. Pure-Chinese 3-Layer Progressive Skills & Safe read_skill_reference (v0.15.0)
    await runCase('Skills', '纯中文三层渐进技能规范（<=1850字/零假脚本）与安全按需读 references/', async () => {
      const skills = listSkillsForUser(bundle.appDb, user.tenantId, user.id);
      assert.ok(skills.length >= 32, `Expected >=32 active skills, got ${skills.length}`);
      let refSkillSlug = '';
      let refRelPath = '';
      for (const sk of skills) {
        const detail = getSkillDetailForUser(bundle.appDb, user.tenantId, user.id, sk.id);
        assert.ok(detail, `Missing detail for ${sk.id}`);
        assert.ok(detail.skillMd.length <= 1850, `Skill ${sk.id} too long (${detail.skillMd.length} > 1850)`);
        assert.ok(!/python\s+scripts\/|scripts\/office\/unpack\.py/i.test(detail.skillMd), `Broken script ref in ${sk.id}`);
        const refs = detail.references || [];
        if (!refSkillSlug && refs.length > 0) {
          refSkillSlug = detail.skill.slug;
          refRelPath = refs[0]!;
        }
      }
      assert.ok(refSkillSlug && refRelPath, 'Expected at least one skill with references/');
      const okRef = readSkillReferenceForUser(bundle.appDb, user.tenantId, user.id, refSkillSlug, refRelPath);
      assert.ok(okRef.ok && okRef.content.length > 20, `Valid reference read failed: ${okRef.ok ? '' : okRef.error}`);
      const blockedTraversal = readSkillReferenceForUser(
        bundle.appDb,
        user.tenantId,
        user.id,
        refSkillSlug,
        '../../../package.json'
      );
      assert.equal(blockedTraversal.ok, false, 'Path traversal must be rejected');
      return `skills=${skills.length}, ref=${refSkillSlug}/${refRelPath} (${okRef.content.length}B), traversalBlocked=true`;
    });

    // 8. Lightweight Bot SOUL & Coordinator Decoupling (v0.15.0)
    await runCase('Bots', '14 位内置助手轻量化 SOUL 与总管解耦边界校验', async () => {
      const bots = listBotsForUser(bundle.appDb, user);
      assert.ok(bots.length >= 14, `Expected >=14 bots, got ${bots.length}`);
      for (const b of bots) {
        assert.equal(b.roleAssetSlug, null, `Bot ${b.slug} should have retired roleAssetSlug=null`);
      }
      const chief = bots.find((b) => b.slug === 'telo-bot');
      assert.ok(chief, 'telo-bot must exist');
      assert.ok(chief.toolIds.length <= 18, `telo-bot should be lean (<=18 tools), got ${chief.toolIds.length}`);
      assert.ok(!chief.toolIds.includes('export_office_document'), 'telo-bot must decouple heavy Office export');
      assert.ok(!chief.toolIds.includes('create_pptx_deck'), 'telo-bot must decouple heavy PPT creation');
      assert.ok(!chief.toolIds.includes('write_project_file'), 'telo-bot must decouple direct write_project_file');
      const teaching = bots.find((b) => b.slug === 'teaching-expert');
      const slideDesigner = bots.find((b) => b.slug === 'slide-designer');
      const sheetAnalyst = bots.find((b) => b.slug === 'sheet-analyst');
      assert.ok(teaching?.toolIds.includes('export_office_document'), 'teaching-expert must own export_office_document');
      assert.ok(slideDesigner?.toolIds.includes('create_pptx_deck'), 'slide-designer must own create_pptx_deck');
      assert.ok(sheetAnalyst?.toolIds.includes('run_project_script'), 'sheet-analyst must own run_project_script');
      return `bots=${bots.length}, chiefTools=${chief.toolIds.length}, decoupled=true`;
    });

    // 9. Shared Project Context Card (v0.15.0)
    await runCase('Collab', '项目共享口径卡 project-context.md 读写去重与 Prompt 注入', async () => {
      const u1 = upsertProjectContextEntries(bundle.appDb, user.tenantId, user.id, projectId, {
        section: 'premises',
        entries: ['省份：山东省，学制：三年制高职，总学时 >= 2600']
      });
      assert.equal(u1.addedCount, 1);
      upsertProjectContextEntries(bundle.appDb, user.tenantId, user.id, projectId, {
        section: 'decisions',
        entries: ['严禁编造师资与实训室数字，缺项统一标【待补充】', '输出送审 Word 稿 + 学分核算 Excel 表']
      });
      // Re-insert duplicate premise to confirm idempotent dedupe
      const uDup = upsertProjectContextEntries(bundle.appDb, user.tenantId, user.id, projectId, {
        section: 'premises',
        entries: ['省份：山东省，学制：三年制高职，总学时 >= 2600']
      });
      assert.equal(uDup.addedCount, 0, 'Duplicate premise must be deduplicated');
      const raw = readProjectContextCardRaw(bundle.appDb, user.tenantId, user.id, projectId);
      const matches = raw.match(/总学时 >= 2600/g) || [];
      assert.equal(matches.length, 1, 'Duplicate decisions must be deduplicated');
      const promptBlock = buildProjectContextPromptBlock(bundle.appDb, user.tenantId, user.id, projectId);
      assert.ok(promptBlock.includes('严禁编造师资') && promptBlock.includes('送审 Word 稿'));
      return `cardBytes=${Buffer.byteLength(raw, 'utf8')}B, deduped=true`;
    });

    // 10. Objective doneMeans Quality Gate (v0.15.0)
    await runCase('QualityGate', 'doneMeans 客观验收门禁（缺文件/未脚本实算自动拦截，达标放行）', async () => {
      const sheetBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'sheet-analyst')!;
      const failNoFile = assessDelegationQuality({
        targetBot: sheetBot,
        taskText: '核对经费并导出 Excel',
        doneMeans: '必须使用脚本实算并导出 .xlsx 文件',
        replyContent: '已口算合计 120 万元。',
        validatorReport: '',
        toolErrorCount: 0,
        toolEvents: [],
        attachments: []
      });
      assert.equal(failNoFile.passed, false);
      assert.ok(failNoFile.issues.some((x) => x.includes('.xlsx') || x.includes('run_project_script')));

      const passOk = assessDelegationQuality({
        targetBot: sheetBot,
        taskText: '核对经费并导出 Excel',
        doneMeans: '必须使用脚本实算并导出 .xlsx 文件',
        replyContent: '已运行脚本核验全部 45 条凭证并生成对账表。',
        validatorReport: '',
        toolErrorCount: 0,
        toolEvents: [{ toolCallId: 't1', toolName: 'run_project_script', status: 'done', summary: 'ok' }],
        attachments: [{ fileId: 'f1', projectId, name: '对账表.xlsx', ext: 'XLSX', sizeBytes: 2048 }]
      });
      assert.equal(passOk.passed, true);
      return `rejectedIssues=${failNoFile.issues.length}, validPassed=true`;
    });

    // 11. Parallel Fan-Out + Chat Attachment Passthrough (v0.15.0)
    await runCase('Collab', '多专家并行扇出 (parallel:true) 与 chat_attachments 自动透传', async () => {
      const parTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-heval-par-'));
      const timings: Record<string, { start: number; end: number }> = {};
      const prompts: Record<string, string> = {};
      let chiefCalls = 0;
      const mockLlm = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const msgs: Array<{ role: string; content: string }> = body.messages || [];
        const sys = msgs.find((m) => m.role === 'system')?.content || '';
        const usr = [...msgs].reverse().find((m) => m.role === 'user')?.content || '';
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        if (sys.includes('空间总管与任务调度中枢')) {
          chiefCalls += 1;
          if (chiefCalls === 1) {
            res.end(
              makeMultiToolOpenAiSse({
                toolCalls: [
                  { id: 'p1', name: 'delegate_to_bot', arguments: { targetBot: 'researcher', task: '并行调研口径', parallel: true } },
                  { id: 'p2', name: 'delegate_to_bot', arguments: { targetBot: 'doc-writer', task: '并行整理附件结构', parallel: true } }
                ]
              })
            );
          } else {
            res.end(makeMultiToolOpenAiSse({ text: '两位专家已并行收工汇总。' }));
          }
          return;
        }
        if (!sys.includes('调研助手') && !sys.includes('文档助手')) {
          res.end(makeMultiToolOpenAiSse({ text: '[]' }));
          return;
        }
        const tag = sys.includes('调研助手') ? 'researcher' : 'doc-writer';
        if (!prompts[tag]) prompts[tag] = `${sys}\n${usr}`;
        const start = Date.now();
        await new Promise((r) => setTimeout(r, 240));
        const end = Date.now();
        if (!timings[tag]) timings[tag] = { start, end };
        res.end(makeMultiToolOpenAiSse({ text: `${tag} 已读取用户上传附件并完成并行任务输出。` }));
      });
      await new Promise<void>((r) => mockLlm.listen(0, '127.0.0.1', r));
      const mPort = (mockLlm.address() as AddressInfo).port;
      const parBundle = createServer({ dataDir: parTmp, repoRoot });
      const parSrv = await new Promise<http.Server>((r) => {
        const s = parBundle.app.listen(0, '127.0.0.1', () => r(s));
      });
      const pPort = (parSrv.address() as AddressInfo).port;
      const pBase = `http://127.0.0.1:${pPort}`;
      try {
        const lg = await fetch(`${pBase}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
        });
        const pCookie = (lg.headers.get('set-cookie') || '').split(';')[0]!;
        await fetch(`${pBase}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: pCookie },
          body: JSON.stringify({
            name: 'ParMock',
            baseUrl: `http://127.0.0.1:${mPort}/v1`,
            apiKey: 'sk-par',
            models: ['harness-mock-v15'],
            isDefault: true
          })
        });
        const chs = (await (await fetch(`${pBase}/api/channels`, { headers: { Cookie: pCookie } })).json()) as {
          channels: Array<{ id: string; name: string; kind: string }>;
        };
        const chiefDm = chs.channels.find((c) => c.kind === 'dm' && /Telo Bot/i.test(c.name))!;
        const form = new FormData();
        form.append('file', new Blob(['核心指标：实训学时不少于1560学时。'], { type: 'text/plain' }), '校本要求.txt');
        const up = (await (
          await fetch(`${pBase}/api/attachments/upload`, { method: 'POST', headers: { Cookie: pCookie }, body: form })
        ).json()) as { attachment: { id: string; name: string } };
        const attTag = `<!--TELO_ATT:${JSON.stringify([{ attachmentId: up.attachment.id, name: '校本要求.txt', isImage: false }])}-->`;
        const resp = await fetch(`${pBase}/api/channels/${chiefDm.id}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: pCookie },
          body: JSON.stringify({ content: `${attTag}\n请两位专家并行处理` })
        });
        await consumeSseText(resp);
        assert.ok(timings.researcher && timings['doc-writer'], 'Both parallel specialists must execute');
        const overlapMs =
          Math.min(timings.researcher.end, timings['doc-writer'].end) -
          Math.max(timings.researcher.start, timings['doc-writer'].start);
        assert.ok(overlapMs >= 80, `Expected concurrent overlap >=80ms, got ${overlapMs}ms`);
        assert.ok(prompts['doc-writer']!.includes('1560学时'), 'Specialist must auto-receive attachment excerpt');
        return `overlap=${overlapMs}ms, attachmentPassedThrough=true`;
      } finally {
        parSrv.closeAllConnections?.();
        await new Promise<void>((r) => parSrv.close(() => r()));
        mockLlm.closeAllConnections?.();
        await new Promise<void>((r) => mockLlm.close(() => r()));
        parBundle.close();
        fs.rmSync(parTmp, { recursive: true, force: true });
      }
    });

    // 12. Pro Word Engine + Real .docx Red-Header Template Injection (v0.15.0)
    await runCase('Office', 'Pro Word 引擎（封面/目录/真表格/插图）与红头母版无损套版', async () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-heval-docx-'));
      try {
        fs.writeFileSync(path.join(workDir, 'chart.png'), TINY_PNG_BUF);
        const proBuf = await buildProDocxBuffer({
          title: '人才培养方案评审稿',
          organization: '信息工程学院',
          docNumber: '教字〔2026〕08 号',
          includeCover: true,
          includeToc: true,
          projectDir: workDir,
          markdownBody: '# 一、学时结构\n\n![结构图](chart.png)\n\n| 模块 | 学时 |\n|---|---|\n| 实践教学 | 1560 |'
        });
        const z1 = readZipArchive(proBuf);
        const xml1 = z1.get('word/document.xml')?.toString('utf8') || '';
        assert.ok(xml1.includes('<w:tbl>') && xml1.includes('<w:tblHeader/>') && xml1.includes('目  录'));
        assert.ok(Array.from(z1.keys()).some((k) => k.startsWith('word/media/')));

        const tplBuf = buildZipArchive([
          {
            name: '[Content_Types].xml',
            content:
              '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'
          },
          {
            name: 'word/header1.xml',
            content:
              '<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>校级红头母版页眉</w:t></w:r></w:p></w:hdr>'
          },
          {
            name: 'word/document.xml',
            content:
              '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{{TITLE}}</w:t></w:r></w:p><w:p><w:r><w:t>{{</w:t></w:r><w:r><w:t>CONTENT}}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
          }
        ]);
        const merged = await buildProDocxBuffer({
          title: '红头套版验证稿',
          templateBuffer: tplBuf,
          markdownBody: '# 一、总则\n\n已无损套入红头母版。'
        });
        const z2 = readZipArchive(merged);
        assert.ok(z2.get('word/header1.xml')?.toString('utf8').includes('校级红头母版页眉'));
        assert.ok((z2.get('word/document.xml')?.toString('utf8') || '').includes('已无损套入红头母版'));
        const saved = upsertProjectFileForUser(bundle.appDb, user.tenantId, user.id, projectId, '母版成稿.docx', merged);
        return `pro=${proBuf.length}B, merged=${saved.sizeBytes}B`;
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    });

    // 13. Pro ExcelJS Multi-Sheet Real Formulas & Anomaly Highlight (v0.15.0)
    await runCase('Office', 'Pro Excel 引擎多工作表、真公式缓存预计算与异常高亮', async () => {
      const xlsxBuf = await buildProXlsxBuffer({
        title: '经费核算台账',
        sheets: [
          {
            name: '预算明细',
            headers: ['科目', '金额', '占比', '校验状态'],
            rows: [
              ['设备购置', 120000, '60.0%', '正常'],
              ['实训耗材', 80000, '40.0%', '超标异常'],
              ['合计', '=SUM(B2:B3)', '=ROUND(B2/B4,3)', '已核验']
            ]
          },
          {
            name: '复核摘要',
            headers: ['项目', '数值'],
            rows: [['总预算', 200000]]
          }
        ]
      });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxBuf as any);
      assert.equal(wb.worksheets.length, 2);
      const ws = wb.getWorksheet('预算明细')!;
      const totalCell = ws.getCell('B4').value as { formula?: string; result?: number };
      assert.equal(totalCell.formula, 'SUM(B2:B3)');
      assert.equal(totalCell.result, 200000);
      const anomaly = ws.getCell('D3');
      assert.equal((anomaly.fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFFDE8E8');
      return `sheets=2, formula=${totalCell.formula} -> ${totalCell.result}, anomalyFill=rose`;
    });

    // 14. Pro PPTX Studio 4 Visual Layouts + Edit + Layout Audit (v0.15.0)
    await runCase('Office', 'Pro PPTX 四大视觉版式 (kpi/chart/timeline/matrix) 与溢出密度自检', async () => {
      const deck = {
        title: '专业建设汇报',
        theme: 'academic-navy' as const,
        slides: [
          { layout: 'title' as const, title: '专业建设汇报', subtitle: '2026 年度' },
          {
            layout: 'kpi' as const,
            title: '核心指标',
            kpis: [
              { label: '总学时', value: '2,860', delta: '+4%' },
              { label: '实践占比', value: '58.2%', delta: '达标' }
            ]
          },
          {
            layout: 'chart' as const,
            title: '学时结构',
            chart: {
              kind: 'horizontal_bar' as const,
              unit: '学时',
              items: [
                { label: '专业核心', value: 1280, highlight: true },
                { label: '集中实践', value: 940 }
              ]
            }
          },
          {
            layout: 'timeline' as const,
            title: '建设路线',
            timeline: [
              { step: '一期', title: '标准对齐', detail: '锁定主干课' },
              { step: '二期', title: '实训落地', detail: '校企项目交付' }
            ]
          },
          {
            layout: 'matrix' as const,
            title: '能力矩阵',
            matrix: [
              { heading: '数据工程', badge: '基础', bullets: ['清洗', '标注'] },
              { heading: '应用部署', badge: '进阶', bullets: ['服务', '监控'] }
            ]
          }
        ]
      };
      assert.equal(auditPptxDeckLayout(deck).length, 0, 'Clean visual deck should have 0 layout warnings');
      const buf = buildPptxBuffer(deck);
      const edited = editPptxBuffer(buf, [
        { type: 'update_slide', slideIndex: 2, kpis: [{ label: '总学时', value: '2,920' }] }
      ]);
      const parsed = parsePptxBuffer(edited);
      assert.equal(parsed.slideCount, 5);
      assert.equal(parsed.slides[1]!.kpis?.[0]!.value, '2,920');
      assert.equal(parsed.slides[4]!.layout, 'matrix');

      const badWarnings = auditPptxDeckLayout({
        title: '超密反例',
        slides: [
          {
            layout: 'bullets',
            title: '这是一条非常非常非常非常非常非常非常非常非常非常非常非常长的标题超过三十四个字',
            bullets: ['1', '2', '3', '4', '5', '6', '7']
          }
        ]
      });
      assert.ok(badWarnings.length >= 2, 'Overcrowded slide must trigger layout audit warnings');
      return `slides=5, editedKpi=2,920, badWarnings=${badWarnings.length}`;
    });

    // 15. Real-Usage Phase-Boundary Compaction & High-Watermark Convergence
    await runCase('Guardrails', '真实 Token 占用驱动阶段边界压缩与高水位收敛指令', async () => {
      const g = new HarnessGuard({
        contextCompactTriggerChars: 200_000,
        contextPhaseCompactRatio: 0.5,
        contextHighWatermarkRatio: 0.85
      });
      g.recordTurnUsage(52_000, 800, { cacheReadTokens: 4_000 });
      const msgs: any[] = [
        { role: 'system', content: 'SYS', timestamp: 1 },
        ...Array.from({ length: 12 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `阶段记录 ${i + 1}`,
          timestamp: i + 2
        }))
      ];
      const before = await applyHarnessContextTransform(msgs, g, 100_000);
      assert.equal(before.length, msgs.length, 'must not compact mid-draft at 56%');
      g.recordToolOutcome('delegate_to_bot', false);
      const afterPhase = await applyHarnessContextTransform(msgs, g, 100_000);
      assert.ok(afterPhase.length < msgs.length && g.harnessEvents.includes('context_phase_compacted'));
      g.recordTurnUsage(88_000, 1_000);
      const afterWarn = await applyHarnessContextTransform(afterPhase, g, 100_000);
      assert.ok(g.harnessEvents.includes('context_high_watermark_converge'));
      assert.ok(afterWarn.some((m: any) => String(m.content || '').includes('高水位收敛指令')));
      return `phaseCompacted=${msgs.length}->${afterPhase.length}, highWatermark=true`;
    });

    // 16. Privacy-Safe Skill Telemetry & Baseline/Multi-Trial Eval Comparator
    await runCase('Observability', '极轻技能健康度遥测（零隐私留存）与基线/pass^k 评测门禁', async () => {
      const before = getSkillHealthSummary(bundle.appDb, user.tenantId, { days: 7 });
      const inserted = recordSkillRunTelemetry(bundle.appDb, [
        {
          tenantId: user.tenantId,
          runId: 'heval_1',
          skillSlug: 'docx',
          botSlug: 'doc-writer',
          triggerMode: 'auto',
          outcome: 'done',
          durationMs: 8500
        },
        {
          tenantId: user.tenantId,
          runId: 'heval_2',
          skillSlug: 'invalid prompt text with spaces',
          botSlug: 'doc-writer',
          triggerMode: 'auto',
          outcome: 'done',
          durationMs: 100
        }
      ]);
      assert.equal(inserted, 1);
      const health = getSkillHealthSummary(bundle.appDb, user.tenantId, { days: 7 });
      assert.equal(health.totalSkillRuns, before.totalSkillRuns + 1);
      const cmp = compareEvalRuns(
        [{ id: 'S1', passed: true, durationSec: 120, scores: { total: 4 } }],
        [{ id: 'S1', passed: false, durationSec: 300, scores: { total: 2 } }],
        'prev'
      );
      assert.equal(cmp.promotionVerdict, 'promote');
      const mt = computeMultiTrialMetrics([
        { id: 'S1', trialResults: [{ passed: true }, { passed: true }] }
      ]);
      assert.equal(mt.passCaretKPct, 100);
      return `telemetryRuns=${before.totalSkillRuns}->${health.totalSkillRuns}, verdict=${cmp.promotionVerdict}, pass^2=${mt.passCaretKPct}%`;
    });

    // 17. MCP Connector Health Preflight & Exponential Backoff Short-Circuit
    await runCase('Resilience', 'MCP 连接器故障退避短路与指数退避恢复', async () => {
      resetMcpConnectorHealth('heval_mcp');
      const t0 = Date.now();
      const f1 = recordMcpConnectorFailure('heval_mcp', Object.assign(new Error('401 Unauthorized'), { httpStatus: 401 }), {
        nowMs: t0,
        baseBackoffMs: 30_000
      });
      assert.equal(f1.authError, true);
      const pre = await preflightMcpConnectorHealth(
        { id: 'heval_mcp', name: '模拟连接器', endpoint_url: 'https://example.invalid/mcp' } as any,
        { nowMs: t0 + 1000 }
      );
      assert.equal(pre.ok, false);
      if (!pre.ok) {
        assert.equal(pre.skippedByBackoff, true);
        assert.equal(pre.authError, true);
      }
      resetMcpConnectorHealth('heval_mcp');
      assert.equal(getMcpConnectorHealth('heval_mcp'), null);
      return `backoffShortCircuit=true, authError=true, resetCleared=true`;
    });

    const passed = results.filter((r) => r.passed).length;
    const rate = ((passed / results.length) * 100).toFixed(1);
    console.log(`\nTELO HARNESS EVAL SUMMARY: ${passed}/${results.length} PASSED (${rate}%)`);
    if (passed < results.length) process.exitCode = 1;
  } finally {
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void runHarnessBenchmark();
