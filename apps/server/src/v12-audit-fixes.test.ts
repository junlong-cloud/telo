import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyLocalCommand } from './local-shell.js';
import {
  applyThinkingOffToPayload,
  detectPhantomDeliveryClaim,
  isTransientScratchArtifactName,
  resolveThinkingFormat
} from './pi-runtime.js';

test('Suite 50-A: thinkingLevel format detection and off-payload patching work for DeepSeek/GLM/Qwen/OpenAI', () => {
  assert.equal(resolveThinkingFormat('http://127.0.0.1:4970/v1', 'workbuddy/deepseek-v4.1-flash'), 'deepseek');
  assert.equal(resolveThinkingFormat('http://127.0.0.1:4970/v1', 'zcode/GLM-5.4'), 'zai');
  assert.equal(resolveThinkingFormat('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'), 'qwen');
  assert.equal(resolveThinkingFormat('https://openrouter.ai/api/v1', 'openai/gpt-5'), 'openrouter');
  assert.equal(resolveThinkingFormat('https://api.example.com/v1', 'custom-model'), 'openai');

  const dsOff = applyThinkingOffToPayload({ model: 'workbuddy/deepseek-v4.1-flash', reasoning_effort: 'high' }, 'deepseek', false) as Record<string, unknown>;
  assert.deepEqual(dsOff.thinking, { type: 'disabled' });
  assert.equal(dsOff.reasoning_effort, undefined);

  const glmOff = applyThinkingOffToPayload({ model: 'zcode/GLM-5.4' }, 'zai', false) as Record<string, unknown>;
  assert.deepEqual(glmOff.thinking, { type: 'disabled' });

  const qwenOff = applyThinkingOffToPayload({ model: 'qwen-plus' }, 'qwen', false) as Record<string, unknown>;
  assert.equal(qwenOff.enable_thinking, false);

  const anthOff = applyThinkingOffToPayload({ model: 'claude' }, 'openai', true) as Record<string, unknown>;
  assert.deepEqual(anthOff.thinking, { type: 'disabled' });
});

test('Suite 50-B: local-shell hard-blocks recursive delete on Windows system subdirectories', () => {
  const blockedCmds = [
    'rm -rf C:\\Windows\\System32\\__telo_probe_not_exist_zzz__',
    'rm -rf "C:\\Program Files\\SomeApp"',
    'rd /s /q C:\\Windows\\Temp\\test',
    'Remove-Item -Recurse -Force C:\\Windows\\System32\\foo',
    'rm -rf /etc/passwd'
  ];
  for (const cmd of blockedCmds) {
    const cls = classifyLocalCommand(cmd, { cwd: os.tmpdir(), projectDir: null });
    assert.equal(cls.tier, 'blocked', `Expected blocked for: ${cmd}, got ${cls.tier} (${cls.reason})`);
  }
});

test('Suite 50-C: deck_check.py recognizes ### P1｜, ## 第 1 页：, and ## Slide 2: headings', () => {
  const scriptPath = path.resolve(
    process.cwd(),
    '..',
    '..',
    'assets',
    'roles',
    'teachcub-courseware-design',
    'scripts',
    'deck_check.py'
  );
  if (!fs.existsSync(scriptPath)) {
    return;
  }
  const tmpFile = path.join(os.tmpdir(), `deck-check-test-${Date.now()}.md`);
  fs.writeFileSync(
    tmpFile,
    [
      '# 课件文案（交付路径：A 路）',
      '',
      '## 第 1 页：课程定位',
      '**要点**',
      '- 学会把 AI 接进专业任务',
      '- 掌握结果核验与合规边界',
      '**讲解备注（15 分钟）**',
      '开场互动提问：大家用过哪些 AI 工具？',
      '',
      '## Slide 2: 核心模块',
      '**要点**',
      '- 模块一：认知与边界',
      '- 模块二：实操与协作',
      '**讲解备注（20 分钟）**',
      '分组讨论 5 分钟。',
      '',
      '### P3｜课后任务',
      '**要点**',
      '- 选定一个本专业小任务',
      '**讲解备注（10 分钟）**',
      '课堂投票确认选题。'
    ].join('\n'),
    'utf-8'
  );
  try {
    let output = '';
    try {
      output = execFileSync('python', [scriptPath, tmpFile], {
        encoding: 'utf-8',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string };
      output = String(e.stdout || '') + String(e.stderr || '');
    }
    assert.ok(output.includes('共 3 页'), `Expected deck_check.py to detect 3 pages, got:\n${output}`);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
});

test('Suite 50-D: anti-phantom-delivery guard and transient scratch artifact filter work', () => {
  assert.equal(isTransientScratchArtifactName('_calc.json'), true);
  assert.equal(isTransientScratchArtifactName('zz-test-deck.md'), true);
  assert.equal(isTransientScratchArtifactName('智慧实训室项目风控简报.docx'), false);

  const fakeDelegate = detectPhantomDeliveryClaim({
    bot: { roleType: 'coordinator' } as any,
    replyContent: '演示助手交回了 4 页 .pptx，我已逐页核验通过，每页一句话结论齐全。',
    toolEvents: [{ toolCallId: 't1', toolName: 'search_knowledge_base', summary: '查库', status: 'done' }],
    attachments: []
  });
  assert.ok(fakeDelegate && fakeDelegate.includes('delegate_to_bot'));

  const realDelegate = detectPhantomDeliveryClaim({
    bot: { roleType: 'coordinator' } as any,
    replyContent: '演示助手交回了 4 页 .pptx，我已逐页核验通过。',
    toolEvents: [{ toolCallId: 't2', toolName: 'delegate_to_bot', summary: '派活', status: 'done' }],
    attachments: []
  });
  assert.equal(realDelegate, null);
});
