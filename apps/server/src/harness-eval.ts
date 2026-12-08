import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { applyHarnessContextTransform, buildDocxBuffer, buildXlsxBuffer, HarnessGuard } from './harness.js';
import { getBotByIdOrSlug } from './bots.js';
import { upsertProjectFileForUser } from './files.js';

interface EvalCaseResult {
  name: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

async function runHarnessBenchmark() {
  const results: EvalCaseResult[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-harness-eval-'));
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = await new Promise<ReturnType<typeof bundle.app.listen>>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });

  const runCase = async (name: string, fn: () => Promise<string>) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      results.push({ name, passed: true, durationMs: Date.now() - t0, detail });
      console.log(`[PASS] ${name} (${Date.now() - t0}ms) — ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ name, passed: false, durationMs: Date.now() - t0, detail });
      console.error(`[FAIL] ${name} (${Date.now() - t0}ms) — ${detail}`);
    }
  };

  try {
    const port = (httpServer.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' })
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

    // Eval 1: Loop-Breaker Fuse (blocks tool after 3 consecutive failures)
    await runCase('Harness 1: 连续报错 3 次自动熔断防死循环', async () => {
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

    // Eval 2: Automatic Context Compaction via transformContext
    await runCase('Harness 2: 超长上下文 transformContext 自动压缩保留系统提示与近期轮次', async () => {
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

    // Eval 3: Coordinator Telo Bot -> Specialist Bot Live Delegation & Run Ledger
    await runCase('Harness 3: 总协调 Telo Bot 自动委派专职 Bot 并沉淀运行轨迹账本', async () => {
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
      assert.ok(outcome.delegateTraces.length === 1, 'Expected 1 specialist delegation');
      assert.equal(outcome.delegateTraces[0]!.botName, '文档助手');
      assert.equal(outcome.delegateTraces[0]!.status, 'done');
      return `delegated=${outcome.delegateTraces[0]!.botName}, duration=${outcome.delegateTraces[0]!.durationMs}ms`;
    });

    // Eval 4: afterToolCall Closed-Loop Auto-Validator Execution (skip .md drafts for check_plan, trigger on .csv!)
    await runCase('Harness 4: 写文件后 afterToolCall 智能触发高校 Python 质检闭环', async () => {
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
        `check_plan should NOT false-alarm on narrative .md drafts, got ${JSON.stringify(mdOutcome.harnessEvents)}`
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
      assert.ok(
        outcome.harnessEvents.includes('auto_validator:check_plan'),
        `Expected auto_validator:check_plan on .csv, got ${JSON.stringify(outcome.harnessEvents)}`
      );
      assert.ok(outcome.validatorReport.includes('check_plan.py'), 'Expected validatorReport populated');
      return outcome.validatorReport.slice(0, 72);
    });

    // Eval 5: Real OpenXML .docx & .xlsx Export Validity
    await runCase('Harness 5: 安全沙箱 Office (.docx / .xlsx) 二进制导出完整性', async () => {
      const docx = buildDocxBuffer('培养方案', '# 一、培养目标\n\n- 具备工程实践能力');
      const xlsx = buildXlsxBuffer('学时统计', ['课程', '学分'], [['高数', 4], ['人工智能导论', 2]]);
      // Valid PKZIP magic header PK\x03\x04
      assert.equal(docx.subarray(0, 2).toString('utf8'), 'PK');
      assert.equal(xlsx.subarray(0, 2).toString('utf8'), 'PK');
      const savedDocx = upsertProjectFileForUser(bundle.appDb, user.tenantId, user.id, projectId, '成稿.docx', docx);
      const savedXlsx = upsertProjectFileForUser(bundle.appDb, user.tenantId, user.id, projectId, '统计.xlsx', xlsx);
      assert.ok(savedDocx.sizeBytes > 200 && savedXlsx.sizeBytes > 200);
      return `docx=${savedDocx.sizeBytes}B, xlsx=${savedXlsx.sizeBytes}B`;
    });

    // Eval 6: Runtime Capabilities & Dual-End Web/Desktop Flag Check
    await runCase('Harness 6: 一源双端能力声明与 Pi 原生 6 文件工具清单', async () => {
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.brand, 'Telo');
      assert.equal(health.version, '0.12.4');
      assert.equal(health.capabilities.piNativeFileTools.length, 6);
      return `brand=${health.brand}, target=${health.runtimeTarget}, nativeFileTools=${health.capabilities.piNativeFileTools.length}`;
    });

    const passed = results.filter((r) => r.passed).length;
    console.log(`\nTELO HARNESS EVAL SUMMARY: ${passed}/${results.length} PASSED`);
    if (passed < results.length) process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void runHarnessBenchmark();
