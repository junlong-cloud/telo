import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { ensureTenantDefaultBots, getBotByIdOrSlug } from './bots.js';
import {
  applyHarnessContextTransform,
  HarnessGuard,
  resolveContextCompactTriggerChars
} from './harness.js';
import { loadRecentWikiMemorySummaryBlock } from './library.js';
import { quickLocalSearchAccessibleKbs } from './kb.js';
import { formatHistoryToolReceipt, shouldSkipAutoKbLightSearch } from './pi-runtime.js';
import { buildTeloChiefTools } from './telo-chief-tools.js';
import {
  buildPptxBuffer,
  buildZipArchive,
  editPptxBuffer,
  parsePptxBuffer,
  readZipArchive,
  SLIDE_HEIGHT_EMU,
  SLIDE_WIDTH_EMU
} from './pptx-studio.js';

function parseSseChunk(raw: string): Array<{ event: string; data: any }> {
  const blocks = raw.split('\n\n').filter(Boolean);
  const events: Array<{ event: string; data: any }> = [];
  for (const b of blocks) {
    const evLine = b.split('\n').find(l => l.startsWith('event: '));
    const dataLine = b.split('\n').find(l => l.startsWith('data: '));
    if (evLine && dataLine) {
      events.push({
        event: evLine.slice(7).trim(),
        data: JSON.parse(dataLine.slice(6))
      });
    }
  }
  return events;
}

test('TeachCub Server v0.1.0 full integration: auth, isolation, projects, Pi stream, beforeToolCall approval & enhance', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teachcub-test-'));
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = await new Promise<ReturnType<typeof bundle.app.listen>>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });
  const port = (httpServer.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function api(p: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${p}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: setCookie };
  }

  try {
    // 1. Health & default admin login
    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.role, 'admin');
    const adminCookie = login.cookie;

    // 2. Register second user & verify strict data isolation
    const reg = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_li', password: 'password123', displayName: '李老师' }
    });
    assert.equal(reg.status, 201);
    const teacherCookie = reg.cookie;

    // 3. Project group, project, file upload & preview + path traversal rejection
    const grp = await api('/api/project-groups', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '2026 春季课程' }
    });
    assert.equal(grp.status, 201);

    const proj = await api('/api/projects', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '数据库课程建设', groupId: grp.json.group.id }
    });
    assert.equal(proj.status, 201);
    const projectId = proj.json.project.id;

    // Teacher cannot access admin's project
    const forbidden = await api(`/api/projects/${projectId}/files`, { cookie: teacherCookie });
    assert.equal(forbidden.status, 404);

    // Create markdown file & verify preview
    const createdFile = await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '课程说明.md', content: '# 数据库课程\n\n第一周导论' }
    });
    assert.equal(createdFile.status, 201);

    const preview = await api(`/api/projects/${projectId}/files/${createdFile.json.file.id}/content`, {
      cookie: adminCookie
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.isText, true);
    assert.match(preview.json.content, /第一周导论/);

    // 4. Add mock Pi provider & test streaming + beforeToolCall approval gate!
    const mockProv = await api('/api/providers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'Mock Pi Test',
        baseUrl: 'mock://teachcub-local',
        models: ['mock-pi-v1'],
        isDefault: true
      }
    });
    assert.equal(mockProv.status, 201);

    const sess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { projectId, mode: 'agent', permission: 'ask', model: 'mock-pi-v1' }
    });
    assert.equal(sess.status, 201);
    const sessionId = sess.json.session.id;

    // 4a. Trigger write_project_file under permission='ask' and approve mid-stream!
    const sseResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '帮我创建文件 教学大纲.md' })
    });
    assert.equal(sseResp.status, 200);

    const reader = sseResp.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const collected: Array<{ event: string; data: any }> = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const part of parts) {
        for (const ev of parseSseChunk(part + '\n\n')) {
          collected.push(ev);
          if (ev.event === 'approval_required') {
            const approved = await api(`/api/approvals/${ev.data.id}/resolve`, {
              method: 'POST',
              cookie: adminCookie,
              body: { decision: 'approved' }
            });
            assert.equal(approved.status, 200);
            assert.equal(approved.json.approval.status, 'approved');
          }
        }
      }
    }

    assert.ok(collected.some(e => e.event === 'approval_required'), 'should emit approval_required');
    assert.ok(collected.some(e => e.event === 'approval_resolved'), 'should emit approval_resolved');
    assert.ok(collected.some(e => e.event === 'project_files_changed'), 'should emit project_files_changed');
    assert.ok(collected.some(e => e.event === 'done'), 'should emit done');

    // Verify new file actually exists in project!
    const filesAfter = await api(`/api/projects/${projectId}/files`, { cookie: adminCookie });
    assert.ok(filesAfter.json.files.some((f: any) => f.name === '教学大纲.md'), 'written file persisted');

    // 4b. Trigger write_project_file under permission='ask' and REJECT mid-stream!
    const rejectResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '帮我创建文件 被拒绝的文件.md' })
    });
    assert.equal(rejectResp.status, 200);
    const rejReader = rejectResp.body!.getReader();
    let rejBuf = '';
    const rejEvents: Array<{ event: string; data: any }> = [];
    while (true) {
      const { value, done } = await rejReader.read();
      if (done) break;
      rejBuf += decoder.decode(value, { stream: true });
      const parts = rejBuf.split('\n\n');
      rejBuf = parts.pop() || '';
      for (const part of parts) {
        for (const ev of parseSseChunk(part + '\n\n')) {
          rejEvents.push(ev);
          if (ev.event === 'approval_required') {
            const rejected = await api(`/api/approvals/${ev.data.id}/resolve`, {
              method: 'POST',
              cookie: adminCookie,
              body: { decision: 'rejected' }
            });
            assert.equal(rejected.status, 200);
            assert.equal(rejected.json.approval.status, 'rejected');
          }
        }
      }
    }
    assert.ok(rejEvents.some(e => e.event === 'approval_required'), 'reject branch emits approval_required');
    assert.ok(!rejEvents.some(e => e.event === 'project_files_changed'), 'reject branch does not mutate files');
    const filesAfterReject = await api(`/api/projects/${projectId}/files`, { cookie: adminCookie });
    assert.ok(!filesAfterReject.json.files.some((f: any) => f.name === '被拒绝的文件.md'), 'rejected file must not exist');

    // 4c. Plan mode blocks write_project_file automatically without creating an approval
    const patchPlan = await api(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { mode: 'plan' }
    });
    assert.equal(patchPlan.status, 200);
    assert.equal(patchPlan.json.session.mode, 'plan');
    const planResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '帮我创建文件 规划模式拦截.md' })
    });
    const planText = await planResp.text();
    const planEvents = parseSseChunk(planText);
    assert.ok(!planEvents.some(e => e.event === 'approval_required'), 'plan mode blocks directly without approval prompt');
    assert.ok(!planEvents.some(e => e.event === 'project_files_changed'), 'plan mode does not write files');

    // 5. Enhance prompt endpoint
    const enh = await api('/api/prompt/enhance', {
      method: 'POST',
      cookie: adminCookie,
      body: { text: '写一份数据库课程教案' }
    });
    assert.equal(enh.status, 200);
    assert.match(enh.json.enhanced, /数据库课程教案/);

    // 6. v0.2.0 Experts (12 roles) & Skills (21 skills + platform tools)
    const expRes = await api('/api/experts', { cookie: adminCookie });
    assert.equal(expRes.status, 200);
    assert.equal(expRes.json.experts.length, 12, 'should load all 12 college roles');
    const tpDetail = await api('/api/experts/talent-plan', { cookie: adminCookie });
    assert.equal(tpDetail.status, 200);
    assert.equal(tpDetail.json.expert.hasValidatorScript, true);
    assert.ok(tpDetail.json.skillMd.length > 100, 'should load real SKILL.md');
    assert.ok(tpDetail.json.references.length > 0, 'should list reference docs');

    const skRes = await api('/api/skills', { cookie: adminCookie });
    assert.equal(skRes.status, 200);
    assert.ok(skRes.json.skills.filter((s: any) => s.kind === 'skill').length >= 32, 'should load 21 universal + 11 promoted domain skills');
    const toggleSk = await api('/api/skills/sk-docx', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { enabled: false }
    });
    assert.equal(toggleSk.status, 200);
    assert.equal(toggleSk.json.skill.enabled, false);

    // 7. v0.2.0 Knowledge Base Governance & Hard Isolation from existing personal KBs
    const blockedProtected = await api('/api/knowledge-bases/7d30f2c8-e61c-49de-bbc2-a9fb2f2e6a46/files', {
      cookie: adminCookie
    });
    assert.equal(blockedProtected.status, 404, 'must NEVER expose protected personal host KBs');

    const kbCreated = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '教务制度测试库', description: '2026版人才培养方案标准', scope: 'personal' }
    });
    assert.equal(kbCreated.status, 201);
    const kbId = kbCreated.json.knowledgeBase.id;

    // Upload standard doc & deposit existing project file
    const kbFileRes = await api(`/api/knowledge-bases/${kbId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '高职人才培养方案指导意见.md',
        content: '# 教育部关于职业院校专业人才培养方案制订与实施工作的指导意见\n\n三年制高职总学时一般不低于2500学时，实践性教学学时原则上占总学时数50%以上，公共基础课程学时应当不少于总学时的1/4。'
      }
    });
    assert.equal(kbFileRes.status, 201);
    assert.ok(kbFileRes.json.file.chunkCount >= 1);

    const depositRes = await api(`/api/knowledge-bases/${kbId}/deposit-project-file`, {
      method: 'POST',
      cookie: adminCookie,
      body: { projectId, fileId: createdFile.json.file.id }
    });
    assert.equal(depositRes.status, 201);

    // Verify protected UUID search returns empty
    const protectedSearch = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: ['7d30f2c8-e61c-49de-bbc2-a9fb2f2e6a46'], query: '个人信息' }
    });
    assert.equal(protectedSearch.status, 200);
    assert.equal(protectedSearch.json.hits.length, 0);

    // 8. v0.2.0 Expert + KB Grounded Chat + Real Python check_plan.py Validator!
    const csvFile = await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '课程数据.csv',
        content:
          '课程名称,课程类别,课程性质,学分,总学时,理论学时,实践学时,开课学期\n思想道德与法治,公共基础,必修,3,48,32,16,1\n机械制图实训,专业核心,必修,4,64,16,48,1\n数控加工综合实训,集中实践,必修,6,96,0,96,2\n'
      }
    });
    assert.equal(csvFile.status, 201);

    const expSess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { projectId, mode: 'agent', permission: 'ask', model: 'mock-pi-v1' }
    });
    const expSessId = expSess.json.session.id;
    await api(`/api/sessions/${expSessId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { selectedExpertId: 'talent-plan', selectedKbIds: [kbId] }
    });

    const groundedResp = await fetch(`${base}/api/sessions/${expSessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '三年制高职实践性教学学时占比要求是多少？' })
    });
    const groundedText = await groundedResp.text();
    const groundedEvents = parseSseChunk(groundedText);
    const doneEv = groundedEvents.find(e => e.event === 'done');
    assert.ok(doneEv, 'grounded expert+KB turn should emit done');
    assert.match(doneEv.data.message.content, /人才培养方案编制专家/, 'should activate expert role');
    assert.match(doneEv.data.message.content, /出处：教务制度测试库/, 'should cite mounted KB source');

    // Run real Python check_plan.py validator on project CSV!
    const valResp = await fetch(`${base}/api/sessions/${expSessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请调用 check_plan 校验 课程数据.csv' })
    });
    const valText = await valResp.text();
    const valEvents = parseSseChunk(valText);
    const valDone = valEvents.find(e => e.event === 'done');
    assert.ok(valDone, 'validator turn should emit done');
    assert.match(valDone.data.message.content, /check_plan\.py/, 'should execute real python validator');

    // 9. v0.2.0 Explicit Memory + New Session Recall + Reset Global Instructions
    const memAdd = await api('/api/memories', {
      method: 'POST',
      cookie: adminCookie,
      body: { content: '汇报材料一律优先用三段式结论加要点列表呈现' }
    });
    assert.equal(memAdd.status, 201);

    const freshSess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { mode: 'agent', permission: 'ask', model: 'mock-pi-v1' }
    });
    const memChatResp = await fetch(`${base}/api/sessions/${freshSess.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '你还记得我的写作偏好吗？' })
    });
    const memChatEvents = parseSseChunk(await memChatResp.text());
    const memDone = memChatEvents.find(e => e.event === 'done');
    assert.ok(memDone, 'memory recall turn should emit done');
    assert.match(memDone.data.message.content, /三段式结论/, 'new session should recall saved memory');

    const resetInst = await api('/api/settings/reset-instructions', { method: 'POST', cookie: adminCookie });
    assert.equal(resetInst.status, 200);
    assert.ok(resetInst.json.settings.globalInstructions.length > 20, 'reset should load preset AGENT.md');

    // 10. v0.3.0 Multimodal Preview, Annotations Sidecar, Auto Snapshots & Rollback
    const csvPreview = await api(`/api/projects/${projectId}/files/${csvFile.json.file.id}/preview`, {
      cookie: adminCookie
    });
    assert.equal(csvPreview.status, 200);
    assert.equal(csvPreview.json.kind, 'table');
    assert.ok(csvPreview.json.table.headers.includes('课程名称'));
    assert.equal(csvPreview.json.table.rows.length, 3);

    const ann1 = await api(`/api/projects/${projectId}/files/${createdFile.json.file.id}/annotations`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        mode: 'text',
        anchor: { quote: '第一周导论' },
        comment: '补充实验课学时安排'
      }
    });
    assert.equal(ann1.status, 201);

    const ann2 = await api(`/api/projects/${projectId}/files/${csvFile.json.file.id}/annotations`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        mode: 'cell',
        anchor: { rowStart: 0, rowEnd: 0, colStart: 3, colEnd: 3, cellLabel: '第1行 · 学分' },
        comment: '核对学分是否应为 3.5'
      }
    });
    assert.equal(ann2.status, 201);

    const projAnns = await api(`/api/projects/${projectId}/annotations`, { cookie: adminCookie });
    assert.equal(projAnns.status, 200);
    assert.equal(projAnns.json.annotations.length, 2);

    // Overwrite file -> verify automatic pre-edit snapshot -> rollback restores original content!
    await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '课程说明.md', content: '# 数据库课程（修订版）\n\n已补充实验课学时安排' }
    });
    const snapsRes = await api(`/api/projects/${projectId}/snapshots`, { cookie: adminCookie });
    assert.equal(snapsRes.status, 200);
    assert.ok(snapsRes.json.snapshots.length >= 1, 'overwrite must capture pre-edit snapshot');
    const snapId = snapsRes.json.snapshots[0].id;
    assert.match(snapsRes.json.snapshots[0].beforeContent, /第一周导论/);

    const rbRes = await api(`/api/projects/${projectId}/snapshots/${snapId}/rollback`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(rbRes.status, 200);
    const afterRb = await api(`/api/projects/${projectId}/files/${createdFile.json.file.id}/content`, {
      cookie: adminCookie
    });
    assert.match(afterRb.json.content, /第一周导论/, 'rollback must restore exact prior content');

    // 11. v0.3.0 Independent Admin Backend & RBAC Enforcement
    const nonAdminDenied = await api('/api/admin/overview', { cookie: teacherCookie });
    assert.equal(nonAdminDenied.status, 403, 'non-admin must receive 403 on admin endpoints');

    const adminOverview = await api('/api/admin/overview', { cookie: adminCookie });
    assert.equal(adminOverview.status, 200);
    assert.ok(adminOverview.json.users.length >= 2);

    const newTeacher = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'teacher_wang', password: 'password123', displayName: '王老师', role: 'teacher' }
    });
    assert.equal(newTeacher.status, 201);
    const wangId = newTeacher.json.user.id;

    // Restrict teacher_wang to only 'talent-plan' expert
    await api(`/api/admin/users/${wangId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { allowedExpertIds: ['talent-plan'] }
    });
    const wangLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'teacher_wang', password: 'password123' }
    });
    assert.equal(wangLogin.status, 200);
    const wangCookie = wangLogin.cookie;
    const wangExperts = await api('/api/experts', { cookie: wangCookie });
    assert.equal(wangExperts.json.experts.length, 1);
    assert.equal(wangExperts.json.experts[0].id, 'talent-plan');

    // Shared KB restricted access check
    const sharedKb = await api('/api/knowledge-bases', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '校级核心评审规范库', scope: 'shared' }
    });
    assert.equal(sharedKb.status, 201);
    const sharedKbId = sharedKb.json.knowledgeBase.id;
    await api(`/api/admin/shared-kbs/${sharedKbId}/access`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { accessMode: 'restricted', allowedUserIds: [wangId] }
    });
    const liDeniedKb = await api(`/api/knowledge-bases/${sharedKbId}/files`, { cookie: teacherCookie });
    assert.equal(liDeniedKb.status, 404, 'ungranted teacher must not access restricted shared KB');
    const wangAllowedKb = await api(`/api/knowledge-bases/${sharedKbId}/files`, { cookie: wangCookie });
    assert.equal(wangAllowedKb.status, 200, 'granted teacher must access restricted shared KB');

    // Enable Campus SSO & verify /api/auth/me reflects it
    await api('/api/admin/governance', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { sso: { enabled: true, protocol: 'cas', providerName: '示范高校统一认证', issuerUrl: 'https://sso.edu.cn' } }
    });
    const meAfterSso = await api('/api/auth/me');
    assert.equal(meAfterSso.json.authModes.campusSsoEnabled, true);

    // Disable teacher_wang -> login rejected with 403
    await api(`/api/admin/users/${wangId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { disabled: true }
    });
    const wangBlocked = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'teacher_wang', password: 'password123' }
    });
    assert.equal(wangBlocked.status, 403);

    // 12. v0.3.0 Scheduled Tasks CRUD, Manual Run & Run History
    const stCreate = await api('/api/scheduled-tasks', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '每周教学简报汇总',
        cronExpr: '0 9 * * 1',
        scheduleLabel: '每周一 09:00',
        prompt: '请汇总本周教研室工作要点',
        model: 'mock-pi-v1'
      }
    });
    assert.equal(stCreate.status, 201);
    const stId = stCreate.json.task.id;

    const stRun = await api(`/api/scheduled-tasks/${stId}/run`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(stRun.status, 200);
    assert.equal(stRun.json.run.status, 'success');
    assert.ok(stRun.json.run.output.length > 5);

    const stHistory = await api(`/api/scheduled-tasks/${stId}/runs`, { cookie: adminCookie });
    assert.equal(stHistory.status, 200);
    assert.equal(stHistory.json.runs.length, 1);

    // 13. v0.4.0 Storage, Cache Clear, Subscription & Jev Classifier Providers
    const storageBefore = await api('/api/system/storage', { cookie: adminCookie });
    assert.equal(storageBefore.status, 200);
    assert.ok(storageBefore.json.storage.dataDir.length > 0);
    const cacheClear = await api('/api/system/storage/clear-cache', { method: 'POST', cookie: adminCookie });
    assert.equal(cacheClear.status, 200);
    assert.equal(cacheClear.json.ok, true);

    const jevCreate = await api('/api/providers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'Jev 结构化分类器',
        baseUrl: 'https://api.typesafe.ai/v1/systemone',
        apiKey: 'jev-test-key',
        models: ['jev-classifier-v1'],
        authType: 'api-key',
        category: 'classifier',
        presetId: 'jev-classifier'
      }
    });
    assert.equal(jevCreate.status, 201);
    assert.equal(jevCreate.json.provider.category, 'classifier');

    const subCreate = await api('/api/providers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'OpenAI (ChatGPT Plus/Pro)',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sub-token-demo',
        models: ['gpt-5.4'],
        authType: 'subscription',
        subscriptionAccount: 'dean@univ.edu.cn'
      }
    });
    assert.equal(subCreate.status, 201);
    assert.equal(subCreate.json.provider.authType, 'subscription');

    // 14. v0.4.0 Pi Web Plugin Marketplace: Install -> Live Pi Tool Execution -> Uninstall
    const marketBefore = await api('/api/plugins/market', { cookie: adminCookie });
    assert.equal(marketBefore.status, 200);
    assert.ok(marketBefore.json.plugins.length >= 7);

    const installCit = await api('/api/plugins/academic-citation/install', {
      method: 'POST',
      cookie: adminCookie,
      body: { enabled: true }
    });
    assert.equal(installCit.status, 201);
    assert.equal(installCit.json.plugin.installed, true);

    const plugSess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: '插件工具实测', model: 'mock-pi-v1', mode: 'agent', permission: 'accept-edits' }
    });
    assert.equal(plugSess.status, 201);
    const plugTurn = await fetch(`${base}/api/sessions/${plugSess.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请帮我按 GB/T 7714 格式化引文' })
    });
    const plugSse = await plugTurn.text();
    assert.ok(plugSse.includes('format_academic_citation'), 'Expected installed plugin tool format_academic_citation to run');
    assert.ok(plugSse.includes('中国大学教学'), 'Expected formatted GB/T 7714 citation output');

    const uninstallCit = await api('/api/plugins/academic-citation', { method: 'DELETE', cookie: adminCookie });
    assert.equal(uninstallCit.status, 200);

    // 15. v0.4.0 Multi-Platform IM Bot CRUD, QR Bind, Feishu Challenge, Inbound Webhook -> Pi Reply & Allowlist
    const imCreate = await api('/api/im/bots', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'feishu',
        name: '教务飞书助手',
        appId: 'cli_demo_123',
        appSecret: 'sec_demo_456',
        model: 'mock-pi-v1',
        accessMode: 'open',
        enableChat: true,
        notifyScheduled: true
      }
    });
    assert.equal(imCreate.status, 201);
    const bot = imCreate.json.bot;
    assert.ok(bot.inboundWebhookPath.startsWith('/api/im/webhook/'));

    const qrRes = await api(`/api/im/bots/${bot.id}/qr-start`, { method: 'POST', cookie: adminCookie });
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.json.qr.qrSvgDataUrl.startsWith('data:image/svg+xml;base64,'));
    const qrOk = await api(`/api/im/bots/${bot.id}/qr-confirm`, { method: 'POST', cookie: adminCookie });
    assert.equal(qrOk.status, 200);
    assert.equal(qrOk.json.bot.status, 'connected');

    // Feishu url_verification challenge handshake
    const feishuChallenge = await api(bot.inboundWebhookPath, {
      method: 'POST',
      body: { type: 'url_verification', challenge: 'challenge-xyz-99' }
    });
    assert.equal(feishuChallenge.status, 200);
    assert.equal(feishuChallenge.json.challenge, 'challenge-xyz-99');

    // Real inbound IM message -> Pi Agent reply -> recorded in logs
    const inboundRes = await api(bot.inboundWebhookPath, {
      method: 'POST',
      body: { sender: '王院长', text: '汇总本学期 AI 通识课安排' }
    });
    assert.equal(inboundRes.status, 200);
    assert.equal(inboundRes.json.ok, true);
    assert.ok(inboundRes.json.reply.length > 5);

    // Test push simulation & logs
    const testPush = await api(`/api/im/bots/${bot.id}/test-push`, {
      method: 'POST',
      cookie: adminCookie,
      body: { prompt: '测试 IM 推送连通' }
    });
    assert.equal(testPush.status, 200);
    assert.equal(testPush.json.ok, true);

    const imLogs = await api(`/api/im/bots/${bot.id}/logs`, { cookie: adminCookie });
    assert.equal(imLogs.status, 200);
    assert.ok(imLogs.json.logs.length >= 2);

    // 16. v0.4.0 Session Export (.md) & Context Compaction (/compact)
    const exportMdRes = await fetch(`${base}/api/sessions/${plugSess.json.session.id}/export`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(exportMdRes.status, 200);
    const expMd = await exportMdRes.text();
    assert.ok(expMd.includes('# 插件工具实测') && expMd.includes('中国大学教学'));

    // Add 3 more turns to trigger real compaction
    for (const q of ['第2轮补充说明', '第3轮补充说明', '第4轮补充说明']) {
      await fetch(`${base}/api/sessions/${plugSess.json.session.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: q })
      });
    }
    const compactRes = await api(`/api/sessions/${plugSess.json.session.id}/compact`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(compactRes.status, 200);
    assert.equal(compactRes.json.ok, true);
    assert.ok(compactRes.json.compactedCount >= 4);
    assert.equal(compactRes.json.remainingCount, 3);

    // 17. v0.10.0 Telo Bots (1 Chief + 9 Core Bots), 6 Expert Teams (cross-team reuse), One-Sentence Bot Create & Full Bot Config
    const botsInit = await api('/api/bots', { cookie: adminCookie });
    assert.equal(botsInit.status, 200);
    assert.ok(botsInit.json.bots.length >= 14, 'should seed Telo Bot + 13 core bots including product-dev & commerce/compliance trio');
    assert.equal(botsInit.json.teams.length, 9, 'should expose 9 campus & all-office expert teams');
    assert.ok(botsInit.json.toolCatalog.length >= 18, 'should expose full native + safe campus tool catalog');

    // Install 教研课程建设团 and verify reused bots (演示/调研/审核 already installed, 教研专家 newly installed!)
    const teamInstall = await api('/api/bots/teams/teaching-team/install', {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(teamInstall.status, 200);
    assert.equal(teamInstall.json.installedNow.length, 1, 'only 教研专家 should be newly installed');
    assert.equal(teamInstall.json.reused.length, 3, '3 existing bots should be reused cleanly');

    // One-sentence Bot creation + full config edit
    const quickBotRes = await api('/api/bots/quick-create', {
      method: 'POST',
      cookie: adminCookie,
      body: { prompt: '帮我建一个「高数助教」，负责微积分启发讲解与随堂测验，绝不代写作业。' }
    });
    assert.equal(quickBotRes.status, 201);
    const customBotId = quickBotRes.json.bot.id;
    const patchBotRes = await api(`/api/bots/${customBotId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        thinkingLevel: 'high',
        maxTurns: 16,
        backgroundNotes: '面向大一理工科本科生，强调步骤推导',
        skillIds: ['teach', 'verification-before-completion']
      }
    });
    assert.equal(patchBotRes.status, 200);
    assert.equal(patchBotRes.json.bot.thinkingLevel, 'high');
    assert.equal(patchBotRes.json.bot.maxTurns, 16);

    // 18. v0.5.0 Messages Channels: Default Telo Bot DM Delegation + Multi-Bot Work Group + @Bot + Thread + Group Summary
    const chansInit = await api('/api/channels', { cookie: adminCookie });
    assert.equal(chansInit.status, 200);
    assert.ok(chansInit.json.channels.length >= 1, 'should auto-seed Telo Bot DM');
    const teloDmId = chansInit.json.channels[0].id;

    // Ask Telo Bot to assign work -> live delegate_to_bot -> specialist executes & returns result
    const delResp = await fetch(`${base}/api/channels/${teloDmId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请安排教研专家帮我拟一份 90 分钟课程教案骨架' })
    });
    const delEvents = parseSseChunk(await delResp.text());
    const delDone = delEvents.find((e) => e.event === 'bot_done');
    assert.ok(delDone, 'Telo Bot DM should emit bot_done');
    assert.ok(delDone.data.delegateTraces.length === 1, 'Telo Bot should delegate to 教研专家');
    assert.equal(delDone.data.delegateTraces[0].botName, '教研专家');

    // Create Multi-Bot Work Group bound to projectId, @mention specific Bot, verify rolling group summary & thread follow-up
    const teachBot = botsInit.json.bots.find((b: any) => b.slug === 'teaching-expert');
    const revBot = botsInit.json.bots.find((b: any) => b.slug === 'reviewer');
    const grpChan = await api('/api/channels', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        kind: 'group',
        name: '人工智能建课群',
        memberBotIds: [teachBot.id, revBot.id],
        projectId
      }
    });
    assert.equal(grpChan.status, 201);
    const grpId = grpChan.json.channel.id;

    const grpMsgResp = await fetch(`${base}/api/channels/${grpId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        content: '@审核助手 请导出 Word 规范审校报告.docx',
        permission: 'accept-edits'
      })
    });
    const grpEvents = parseSseChunk(await grpMsgResp.text());
    const grpBotDone = grpEvents.find((e) => e.event === 'bot_done');
    assert.ok(grpBotDone, 'group @审核助手 should respond');
    assert.equal(grpBotDone.data.senderName, '审核助手', 'ONLY explicitly @mentioned Bot should respond');
    assert.ok(
      grpBotDone.data.attachments.some((a: any) => a.name.endsWith('.docx')),
      'export_office_document should attach generated .docx deliverable'
    );

    // Follow-up in Thread (parentMessageId) -> sticks to 审核助手!
    const threadResp = await fetch(`${base}/api/channels/${grpId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '补充核查一下附件学分表', parentMessageId: grpBotDone.data.id })
    });
    const threadEvents = parseSseChunk(await threadResp.text());
    const threadBotDone = threadEvents.find((e) => e.event === 'bot_done');
    assert.ok(threadBotDone && threadBotDone.data.senderName === '审核助手', 'thread follow-up should keep same Bot');

    // Verify rolling group summary populated + Agent Runs ledger recorded runs
    const grpAfter = await api(`/api/channels/${grpId}/messages`, { cookie: adminCookie });
    assert.ok(grpAfter.json.channel.groupSummary.includes('审核助手'), 'groupSummary should auto-update');

    const runsRes = await api('/api/bots/runs', { cookie: adminCookie });
    assert.equal(runsRes.status, 200);
    assert.ok(runsRes.json.runs.length >= 3, 'agent_runs ledger should capture main + delegated runs');

    // 19. v0.5.0 Session @Bot mention + Steer endpoint sanity
    const steerIdle = await api(`/api/sessions/${plugSess.json.session.id}/steer`, {
      method: 'POST',
      cookie: adminCookie,
      body: { content: '补充一条约束' }
    });
    assert.equal(steerIdle.status, 200);
    assert.equal(steerIdle.json.ok, true);

    // 20. v0.6.0 Unified Library Artifacts Index + Reveal + Per-Project Handoff
    const artAll = await api('/api/library/artifacts', { cookie: adminCookie });
    assert.equal(artAll.status, 200);
    assert.ok(artAll.json.artifacts.length >= 1, 'should list generated/uploaded artifacts');
    const docArt = artAll.json.artifacts.find((a: any) => a.ext === '.docx' || a.category === 'doc');
    assert.ok(docArt, 'should classify exported .docx artifact into doc category');
    const artByCat = await api('/api/library/artifacts?category=doc', { cookie: adminCookie });
    assert.equal(artByCat.status, 200);
    assert.ok(artByCat.json.artifacts.some((a: any) => a.id === docArt.id));

    const revealRes = await api(`/api/library/artifacts/${docArt.id}/reveal`, {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(revealRes.status, 200);
    assert.equal(revealRes.json.ok, true);
    assert.equal(revealRes.json.projectId, projectId);

    const handoffInit = await api(`/api/projects/${projectId}/handoff`, { cookie: adminCookie });
    assert.equal(handoffInit.status, 200);
    assert.ok(typeof handoffInit.json.handoff.content === 'string');
    const handoffSave = await api(`/api/projects/${projectId}/handoff`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { content: '# 项目交接\n\n- 当前里程碑：完成 2026 版培养方案初稿审校\n- 下一步：提交教务处终审' }
    });
    assert.equal(handoffSave.status, 200);
    assert.ok(handoffSave.json.handoff.content.includes('2026 版培养方案初稿审校'));

    // 21. v0.6.0 Personal Wiki Auto-Extraction, Factual Conflict Detection/Resolution, Revision Restore,
    //     Knowledge Graph, @Wiki Citation & Source Snapshot Survival after Deleting Original Session
    const wikiSessRes = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: '课程学分定稿沟通' }
    });
    assert.equal(wikiSessRes.status, 201);
    const wikiSessId = wikiSessRes.json.session.id;

    // Turn 1: establishes fact (总学分：160学分) -> auto-creates Wiki page
    const w1 = await fetch(`${base}/api/sessions/${wikiSessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        content: '《人工智能专业培养方案》定稿决定：总学分：160学分，计划 2026年9月1日 正式实施，请记住这条规范。'
      })
    });
    const w1Events = parseSseChunk(await w1.text());
    assert.ok(w1Events.some((e) => e.event === 'done'), 'wiki turn 1 should complete');

    // Turn 2: introduces conflicting value (总学分：152学分) -> flags explicit conflict instead of silent overwrite
    const w2 = await fetch(`${base}/api/sessions/${wikiSessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        content: '教务处最新通知：《人工智能专业培养方案》调整为 总学分：152学分，并按新标准执行。'
      })
    });
    const w2Events = parseSseChunk(await w2.text());
    const w2Notice = w2Events.find((e) => e.event === 'wiki_notice');
    assert.ok(w2Notice, 'turn 2 should emit wiki_notice SSE event');

    const wikiList = await api('/api/wiki/pages', { cookie: adminCookie });
    assert.equal(wikiList.status, 200);
    assert.ok(wikiList.json.pages.length >= 1, 'should auto-extract at least 1 Wiki page');
    assert.ok(wikiList.json.pendingConflicts.length >= 1, 'should detect factual conflict on 总学分');
    const targetWikiPage = wikiList.json.pages[0];
    const targetConflict = wikiList.json.pendingConflicts[0];

    // Manual second Wiki page with shared tag to verify Knowledge Graph edge connectivity
    const manualWiki = await api('/api/wiki/pages', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: '教学质量评估标准',
        content: '参考 [[人工智能专业培养方案]] 与课程达成度评价指标。',
        tags: [...(targetWikiPage.tags || []), '培养方案']
      }
    });
    assert.equal(manualWiki.status, 201);

    const graphRes = await api('/api/wiki/graph', { cookie: adminCookie });
    assert.equal(graphRes.status, 200);
    assert.ok(graphRes.json.graph.nodes.length >= 2, 'knowledge graph should include both Wiki nodes');

    // Resolve conflict with 'merge' and verify revision restore + Markdown export
    const resolveCf = await api(`/api/wiki/conflicts/${targetConflict.id}/resolve`, {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'merge' }
    });
    assert.equal(resolveCf.status, 200);
    assert.equal(resolveCf.json.conflict.status, 'merged');

    const wikiDetailBeforeDel = await api(`/api/wiki/pages/${targetWikiPage.id}`, { cookie: adminCookie });
    assert.equal(wikiDetailBeforeDel.status, 200);
    assert.ok(wikiDetailBeforeDel.json.sources.length >= 1, 'should retain Source Chat snapshots');
    assert.ok(wikiDetailBeforeDel.json.revisions.length >= 1, 'should keep version history snapshots');

    // Export Wiki page as Markdown
    const wikiExp = await fetch(`${base}/api/wiki/pages/${targetWikiPage.id}/export`, {
      headers: { Cookie: adminCookie }
    });
    assert.equal(wikiExp.status, 200);
    assert.ok((await wikiExp.text()).includes(targetWikiPage.title));

    // Delete original session -> verify Wiki Source Snapshot survives with sourceStatus === 'deleted'
    const delOrigSess = await api(`/api/sessions/${wikiSessId}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    assert.equal(delOrigSess.status, 200);
    const wikiDetailAfterDel = await api(`/api/wiki/pages/${targetWikiPage.id}`, { cookie: adminCookie });
    assert.equal(wikiDetailAfterDel.status, 200);
    const survivedSnap = wikiDetailAfterDel.json.sources.find((s: any) => s.sourceId === wikiSessId);
    assert.ok(survivedSnap, 'Wiki source snapshot must survive deletion of original session');
    assert.equal(survivedSnap.sourceStatus, 'deleted');
    assert.ok(survivedSnap.userQuote.length > 0, 'original quote must remain intact');

    // 22. v0.6.0 KB Retrieval 3-Model Config (Embedding / Rerank / VLM) & Free Guide
    const kbModelsInit = await api('/api/knowledge-bases/models', { cookie: adminCookie });
    assert.equal(kbModelsInit.status, 200);
    assert.equal(kbModelsInit.json.freeRecommendations.length, 3);
    assert.ok(!/weknora/i.test(kbModelsInit.json.guideMarkdown), 'guideMarkdown must never mention WeKnora');
    const patchEmb = await api('/api/knowledge-bases/models', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        slot: 'embedding',
        enabled: true,
        providerName: 'SiliconFlow',
        baseUrl: 'https://api.siliconflow.cn/v1',
        model: 'BAAI/bge-m3',
        apiKey: 'sk-test-free-embedding-123456'
      }
    });
    assert.equal(patchEmb.status, 200);
    assert.equal(patchEmb.json.slots.embedding.hasApiKey, true);
    assert.ok(!patchEmb.json.slots.embedding.apiKeyMasked.includes('123456'), 'API key must be masked');

    // 23. v0.6.0 Clarity Interactive Clarification Tool (pause -> resolve -> resume)
    const claritySess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: '澄清卡片交互实测' }
    });
    const claritySessId = claritySess.json.session.id;
    const clarityStreamPromise = fetch(`${base}/api/sessions/${claritySessId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请先澄清需求，再帮我规划毕业设计开题模板' })
    }).then(async (res) => {
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let resolved = false;
      const allEvents: Array<{ event: string; data: any }> = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const blk of parts) {
          const parsed = parseSseChunk(blk);
          for (const ev of parsed) {
            allEvents.push(ev);
            if (ev.event === 'clarity_required' && !resolved) {
              resolved = true;
              const r = await api(`/api/clarity/${ev.data.id}/resolve`, {
                method: 'POST',
                cookie: adminCookie,
                body: {
                  answers: {
                    [ev.data.questions[0].id]: [ev.data.questions[0].options[0].value]
                  },
                  customNotes: { [ev.data.questions[0].id]: '面向计算机学院大四本科生' }
                }
              });
              assert.equal(r.status, 200);
            }
          }
        }
      }
      return allEvents;
    });
    const clarityEvents = await clarityStreamPromise;
    assert.ok(clarityEvents.some((e) => e.event === 'clarity_required'), 'should emit clarity_required');
    assert.ok(clarityEvents.some((e) => e.event === 'clarity_resolved'), 'should emit clarity_resolved');
    assert.ok(clarityEvents.some((e) => e.event === 'done'), 'should resume and finish cleanly after clarity');

    // 24. v0.7.5 Real WeChat iLink Official QR Binding + Live Long-Polling + Hide Other Platforms
    const imPlatsInit = await api('/api/im/platforms', { cookie: adminCookie });
    assert.equal(imPlatsInit.status, 200);
    assert.equal(imPlatsInit.json.platforms.length, 1, 'should only expose WeChat while other IM platforms are hidden');
    assert.equal(imPlatsInit.json.platforms[0].platform, 'wechat');

    const nonWechatStart = await api('/api/im/platforms/feishu/qr-start', { method: 'POST', cookie: adminCookie });
    assert.equal(nonWechatStart.status, 400, 'hidden non-WeChat platforms must not issue fake QR codes');

    // Spin up a local test iLink server to verify the exact real HTTP protocol end-to-end
    let qrPollCount = 0;
    let sentWeChatMsgs: any[] = [];
    let pushedInboundOnce = false;
    const mockILinkServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/ilink/bot/get_bot_qrcode') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ret: 0,
            qrcode: 'test_ilink_qr_001',
            qrcode_img_content: 'https://liteapp.weixin.qq.com/q/test?qrcode=test_ilink_qr_001&bot_type=3'
          })
        );
        return;
      }
      if (url.pathname === '/ilink/bot/get_qrcode_status') {
        qrPollCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (qrPollCount === 1) {
          res.end(JSON.stringify({ status: 'scaned' }));
        } else {
          res.end(
            JSON.stringify({
              status: 'confirmed',
              bot_token: 'test-bot-token-xyz',
              ilink_bot_id: 'bot-telo@im.bot',
              ilink_user_id: 'owner-wx@im.wechat',
              baseurl: `http://127.0.0.1:${(mockILinkServer.address() as AddressInfo).port}`
            })
          );
        }
        return;
      }
      if (url.pathname === '/ilink/bot/getupdates') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (!pushedInboundOnce) {
          pushedInboundOnce = true;
          res.end(
            JSON.stringify({
              ret: 0,
              get_updates_buf: 'cursor_1',
              msgs: [
                {
                  message_id: 'wxmsg_1',
                  from_user_id: 'owner-wx@im.wechat',
                  message_type: 1,
                  context_token: 'ctx_tok_wx_001',
                  item_list: [{ type: 1, text_item: { text: '帮我梳理一下本周教研重点' } }]
                }
              ]
            })
          );
        } else {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.end(JSON.stringify({ ret: 0, get_updates_buf: 'cursor_1', msgs: [] }));
            }
          }, 120);
        }
        return;
      }
      if (url.pathname === '/ilink/bot/sendmessage') {
        let rawBody = '';
        req.on('data', (c) => (rawBody += c));
        req.on('end', () => {
          try {
            sentWeChatMsgs.push(JSON.parse(rawBody));
          } catch {
            // ignore
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockILinkServer.listen(0, '127.0.0.1', () => resolve()));
    const prevILinkBase = process.env.TELO_ILINK_BASE_URL;
    process.env.TELO_ILINK_BASE_URL = `http://127.0.0.1:${(mockILinkServer.address() as AddressInfo).port}`;

    try {
      const qrStart = await api('/api/im/platforms/wechat/qr-start', {
        method: 'POST',
        cookie: adminCookie
      });
      assert.equal(qrStart.status, 200);
      assert.equal(qrStart.json.liveUpstream, true, 'WeChat QR must come from real iLink upstream');
      assert.ok(qrStart.json.qrSvg.includes('<svg'), 'should generate genuine scannable ISO QR SVG');
      assert.ok(qrStart.json.qrLink.startsWith('https://liteapp.weixin.qq.com/'), 'qrLink must be real WeChat URL');

      // Wait briefly for background status poller to reach confirmed & handle 1 inbound message
      let confirmedStatus: any = null;
      for (let i = 0; i < 20; i++) {
        const stRes = await api(
          `/api/im/platforms/wechat/qr-status?ticket=${encodeURIComponent(qrStart.json.ticket)}`,
          { cookie: adminCookie }
        );
        if (stRes.json?.status === 'confirmed') {
          confirmedStatus = stRes.json;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(confirmedStatus, 'WeChat iLink QR status should auto-confirm once phone confirms');
      assert.equal(confirmedStatus.platforms?.[0]?.bound, true, 'wechat should be bound after confirmed');
      assert.equal(confirmedStatus.platforms?.[0]?.pollerActive, true, 'live WeChat long-poller should be active');

      // Wait for inbound WeChat message -> AI turn -> sendmessage echo
      for (let i = 0; i < 25 && sentWeChatMsgs.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(sentWeChatMsgs.length >= 1, 'WeChat poller should auto-reply to inbound message via sendmessage');
      assert.equal(sentWeChatMsgs[0]?.msg?.context_token, 'ctx_tok_wx_001', 'must echo context_token');
      assert.equal(sentWeChatMsgs[0]?.msg?.to_user_id, 'owner-wx@im.wechat');

      const unbindRes = await api('/api/im/platforms/wechat/unbind', {
        method: 'POST',
        cookie: adminCookie
      });
      assert.equal(unbindRes.status, 200);
      assert.equal(unbindRes.json.platforms[0]?.bound, false, 'wechat should return to unbound after unbind');
      assert.equal(unbindRes.json.platforms[0]?.pollerActive, false, 'poller must stop on unbind');
    } finally {
      if (prevILinkBase === undefined) delete process.env.TELO_ILINK_BASE_URL;
      else process.env.TELO_ILINK_BASE_URL = prevILinkBase;
      await new Promise<void>((resolve) => mockILinkServer.close(() => resolve()));
    }

    // 25. v0.6.1 Official Usage Docs KB auto-seeding, full-text reader, delete guard & 6 delivery categories
    const kbListWithOfficial = await api('/api/knowledge-bases', { cookie: adminCookie });
    assert.equal(kbListWithOfficial.status, 200);
    const officialKb = kbListWithOfficial.json.knowledgeBases.find((k: any) => k.isOfficial);
    assert.ok(officialKb, 'should auto-seed 官方使用说明 official KB');
    assert.equal(officialKb.name, '官方使用说明');
    assert.ok(officialKb.fileCount >= 4, 'official KB should include 4 guide docs');

    const officialFilesRes = await api(`/api/knowledge-bases/${officialKb.id}/files`, { cookie: adminCookie });
    assert.equal(officialFilesRes.status, 200);
    const freeModelGuideDoc = officialFilesRes.json.files.find((f: any) => f.name.includes('免费领取'));
    assert.ok(freeModelGuideDoc, 'official KB should include free model guide doc');

    const readGuideRes = await api(
      `/api/knowledge-bases/${officialKb.id}/files/${freeModelGuideDoc.id}/content`,
      { cookie: adminCookie }
    );
    assert.equal(readGuideRes.status, 200);
    assert.equal(readGuideRes.json.isText, true);
    assert.ok(readGuideRes.json.content.includes('BAAI/bge-m3'));
    assert.ok(!/weknora/i.test(readGuideRes.json.content), 'official guide must not mention WeKnora');

    const delOfficialRes = await api(`/api/knowledge-bases/${officialKb.id}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    assert.equal(delOfficialRes.status, 400, 'official KB must be protected from accidental deletion');

    // Verify 6 delivery categories (.html & .json -> webcode, .pdf/.md/.docx -> doc)
    await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '互动页面.html', content: '<h1>Demo</h1>' }
    });
    const webcodeArts = await api('/api/library/artifacts?category=webcode', { cookie: adminCookie });
    assert.equal(webcodeArts.status, 200);
    assert.ok(
      webcodeArts.json.artifacts.some((a: any) => a.name === '互动页面.html' && a.category === 'webcode'),
      'HTML deliverable should classify into webcode category'
    );

    // 26. v0.7.0 Provider Model Scan + Background Mini-Task Models (autoTitle / predictNext / enhancePrompt)
    const scanRes = await api('/api/providers/scan', {
      method: 'POST',
      cookie: adminCookie,
      body: { baseUrl: 'mock://scan-v070', apiKey: 'sk-mock-scan' }
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.json.ok, true);
    assert.ok(scanRes.json.models.length >= 4, 'provider scan should discover available models');

    const patchMini = await api('/api/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        autoTitleModel: 'deepseek-flash',
        predictNextInput: true,
        enhancePromptModel: 'deepseek-flash'
      }
    });
    assert.equal(patchMini.status, 200);
    assert.equal(patchMini.json.settings.predictNextInput, true);
    assert.equal(patchMini.json.settings.enhancePromptModel, 'deepseek-flash');

    const predSkipRes = await api('/api/prompt/predict-next', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        userText: '你好',
        assistantText: '你好，请问有什么可以帮您？'
      }
    });
    assert.equal(predSkipRes.status, 200);
    assert.equal(predSkipRes.json.prediction, '', 'greeting / short turn must skip next-input prediction');

    const predMockUnavailable = await api('/api/prompt/predict-next', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        userText: '帮我整理人工智能专业课程大纲',
        assistantText: '已整理 16 周课程大纲与学时表格，接下来你可以选择继续补充考核方式或导出 Word 文档。'
      }
    });
    assert.equal(predMockUnavailable.status, 200);
    assert.equal(predMockUnavailable.json.prediction, '', 'without real configured LLM, prediction stays silent empty (no fake boilerplate)');

    // Verify auto-title shortens default "新建任务" cleanly
    const autoSess = await api('/api/sessions', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: '新建任务' }
    });
    await fetch(`${base}/api/sessions/${autoSess.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请帮我拟定人工智能本科实践教学考核细则' })
    }).then((r) => r.text());
    const autoSessAfter = await api(`/api/sessions/${autoSess.json.session.id}`, { cookie: adminCookie });
    assert.ok(
      autoSessAfter.json.session.title !== '新建任务' &&
        autoSessAfter.json.session.title.includes('拟定人工智能'),
      `auto-title should strip polite filler and name concisely (got: ${autoSessAfter.json.session.title})`
    );

    // 27. v0.7.0 Inline Markdown Editing inside Knowledge Base + Chunk Re-indexing
    const editKbFileRes = await api(`/api/knowledge-bases/${kbId}/files/${kbFileRes.json.file.id}/content`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        content: '# 修订后的培养方案标准\n\n新增 2026 年特色要求：每学期须安排不少于 18 学时的大模型实训课。'
      }
    });
    assert.equal(editKbFileRes.status, 200);
    assert.ok(editKbFileRes.json.content.includes('18 学时的大模型实训课'));
    const searchReindexed = await api('/api/knowledge-bases/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { kbIds: [kbId], query: '大模型实训课' }
    });
    assert.equal(searchReindexed.status, 200);
    assert.ok(
      searchReindexed.json.hits.some((h: any) => h.snippet.includes('18 学时的大模型实训课')),
      'edited KB Markdown content must immediately re-index into kb_chunks'
    );

    // 28. v0.7.1 Channel Pinning Sort Order, WeChat Quote-Reply Snapshot & Stateless `/btw` Side-Question
    const chListInit = await api('/api/channels', { cookie: adminCookie });
    assert.equal(chListInit.status, 200);
    const teloDm = chListInit.json.channels.find((c: any) => c.kind === 'dm' && c.name === 'Telo Bot');
    assert.ok(teloDm, 'Telo Bot DM exists');
    assert.equal(teloDm.pinned, true, 'Telo Bot DM is pinned by default');

    const botsForGroup = await api('/api/bots', { cookie: adminCookie });
    const fourBotIds = (botsForGroup.json.bots || []).slice(0, 4).map((b: any) => b.id);
    const createPinGrp = await api('/api/channels', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        kind: 'group',
        name: '教研置顶测试群',
        memberBotIds: fourBotIds
      }
    });
    assert.equal(createPinGrp.status, 201);
    const pinGrpId = createPinGrp.json.channel.id;
    assert.equal(createPinGrp.json.channel.pinned, false);

    // Pin the new group -> floats to index 0 ahead of earlier-pinned Telo Bot
    const pinGrpRes = await api(`/api/channels/${pinGrpId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { pinned: true }
    });
    assert.equal(pinGrpRes.status, 200);
    assert.equal(pinGrpRes.json.channel.pinned, true);
    const chListAfterPin = await api('/api/channels', { cookie: adminCookie });
    assert.equal(chListAfterPin.json.channels[0].id, pinGrpId, 'newly pinned group floats to top');

    // Unpin the group -> Telo Bot stays #1
    const unpinGrpRes = await api(`/api/channels/${pinGrpId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { pinned: false }
    });
    assert.equal(unpinGrpRes.status, 200);
    assert.equal(unpinGrpRes.json.channel.pinned, false);
    const chListAfterUnpin = await api('/api/channels', { cookie: adminCookie });
    assert.equal(chListAfterUnpin.json.channels[0].id, teloDm.id, 'pinned Telo Bot returns to #1');

    // WeChat-style Quote-Reply persistence inside channel
    const dmMsgsBefore = await api(`/api/channels/${teloDm.id}/messages`, { cookie: adminCookie });
    const welcomeMsg = dmMsgsBefore.json.messages[0];
    assert.ok(welcomeMsg, 'Telo Bot welcome message exists for quoting');
    const quotedStreamRes = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '我引用这条问一下具体分工', replyToMessageId: welcomeMsg.id })
    });
    assert.equal(quotedStreamRes.status, 200);
    await quotedStreamRes.text();
    const dmMsgsAfterQuote = await api(`/api/channels/${teloDm.id}/messages`, { cookie: adminCookie });
    const quotedUserMsg = dmMsgsAfterQuote.json.messages.find(
      (m: any) => m.senderType === 'user' && m.content.includes('我引用这条问一下具体分工')
    );
    assert.ok(quotedUserMsg?.replyTo, 'quoted reply snapshot persisted on user message');
    assert.equal(quotedUserMsg.replyTo.id, welcomeMsg.id);
    assert.equal(quotedUserMsg.replyTo.senderName, 'Telo Bot');

    // Stateless `/btw` side-question in BOTH Messages (channelId) and Sessions (sessionId): zero history pollution!
    const channelCountBeforeBtw = dmMsgsAfterQuote.json.messages.length;
    const btwChannelRes = await api('/api/btw', {
      method: 'POST',
      cookie: adminCookie,
      body: { channelId: teloDm.id, question: '1学分一般对应多少理论学时？' }
    });
    assert.equal(btwChannelRes.status, 200);
    assert.ok(btwChannelRes.json.answer.includes('16'), 'btw returns relevant concise answer');
    const dmMsgsAfterBtw = await api(`/api/channels/${teloDm.id}/messages`, { cookie: adminCookie });
    assert.equal(
      dmMsgsAfterBtw.json.messages.length,
      channelCountBeforeBtw,
      '/btw must NOT add messages to channel history'
    );

    const sessDetailBeforeBtw = await api(`/api/sessions/${sessionId}`, { cookie: adminCookie });
    const sessCountBeforeBtw = sessDetailBeforeBtw.json.messages.length;
    const btwSessionRes = await api('/api/btw', {
      method: 'POST',
      cookie: adminCookie,
      body: { sessionId, question: '过程性考核占比常见怎么配？' }
    });
    assert.equal(btwSessionRes.status, 200);
    assert.ok(btwSessionRes.json.answer.length > 10);
    const sessDetailAfterBtw = await api(`/api/sessions/${sessionId}`, { cookie: adminCookie });
    assert.equal(
      sessDetailAfterBtw.json.messages.length,
      sessCountBeforeBtw,
      '/btw must NOT add messages to session history'
    );

    // 29. v0.7.3 Native `/skill:<slug>` Invocation across Messages & Sessions (honors enabled toggle!)
    const skListRes = await api('/api/skills', { cookie: adminCookie });
    assert.equal(skListRes.status, 200);
    const enabledSk = (skListRes.json.skills || []).find((s: any) => s.kind === 'skill' && s.enabled);
    assert.ok(enabledSk, 'at least one enabled skill exists');

    // Invoke via Messages DM
    const skMsgResp = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: `/skill:${enabledSk.slug} 请按规程梳理课程建设框架` })
    });
    assert.equal(skMsgResp.status, 200);
    const skMsgEvents = parseSseChunk(await skMsgResp.text());
    const skToolEnd = skMsgEvents.find(
      (e) => e.event === 'tool_end' && e.data?.toolName === 'load_skill_guide'
    );
    assert.ok(skToolEnd, '/skill:<slug> in Messages emits load_skill_guide trace');
    const skBotDone = skMsgEvents.find((e) => e.event === 'bot_done');
    assert.ok(
      skBotDone && String(skBotDone.data?.content || '').includes(enabledSk.label),
      'Messages reply explicitly acknowledges invoked skill guide'
    );

    // Invoke via Sessions
    const skSessResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: `/skill:${enabledSk.slug} 整理本学期考核细则` })
    });
    assert.equal(skSessResp.status, 200);
    const skSessEvents = parseSseChunk(await skSessResp.text());
    assert.ok(
      skSessEvents.some((e) => e.event === 'tool_end' && e.data?.toolName === 'load_skill_guide'),
      '/skill:<slug> in Sessions emits load_skill_guide trace'
    );

    // Disable that skill -> `/skill:<slug>` must NOT load its guide!
    const disSkRes = await api(`/api/skills/${encodeURIComponent(enabledSk.id)}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { enabled: false }
    });
    assert.equal(disSkRes.status, 200);
    const disSessResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: `/skill:${enabledSk.slug} 停用后不应加载规程` })
    });
    const disSessEvents = parseSseChunk(await disSessResp.text());
    assert.ok(
      !disSessEvents.some((e) => e.event === 'tool_end' && e.data?.toolName === 'load_skill_guide'),
      'disabled skill must NOT be injected by /skill:<slug>'
    );
    // Restore skill enabled state
    await api(`/api/skills/${encodeURIComponent(enabledSk.id)}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { enabled: true }
    });

    // 30. v0.7.4 Smart Memory Gate: capability inquiries & how-to questions MUST NOT create bogus memory pages
    const memBefore = await api('/api/wiki/pages', { cookie: adminCookie });
    const countBeforeMeta = memBefore.json.pages.length;

    const capPrompt =
      '请说明你在高校工作场景中可提供的支持事项。要求：1. 按教学支持、科研辅助、行政办公、学生事务、材料撰写、数据分析与信息整理等类别分项列出；2. 每项说明可执行的具体任务、通常需要的输入材料及可输出的成果形式；3. 仅基于实际具备的能力作答，不编造功能、案例或数据；4. 对需用户补充的高校类型、部门、岗位、工作对象等信息标注【待补充】；5. 用中文清单式呈现，语言简洁明确。';
    const capResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: capPrompt })
    });
    assert.equal(capResp.status, 200);
    const capEvents = parseSseChunk(await capResp.text());
    assert.ok(
      !capEvents.some((e) => e.event === 'wiki_notice'),
      'capability inquiry prompt must NOT emit wiki_notice or create a memory page'
    );

    const howtoResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '怎么绑定微信助手并配置模型密钥？' })
    });
    const howtoEvents = parseSseChunk(await howtoResp.text());
    assert.ok(!howtoEvents.some((e) => e.event === 'wiki_notice'), 'how-to onboarding question must NOT create memory');

    const memAfterMeta = await api('/api/wiki/pages', { cookie: adminCookie });
    assert.equal(
      memAfterMeta.json.pages.length,
      countBeforeMeta,
      'memory page count must remain completely unchanged after capability/how-to queries'
    );

    // Real user identity/preference statement SHOULD create a clean memory page with plain-text summary
    const realFactResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '我负责计算机学院本科实验教学，我的偏好是周三下午固定指导学生、不安排例会，请记住。' })
    });
    const realFactEvents = parseSseChunk(await realFactResp.text());
    const realNotice = realFactEvents.find((e) => e.event === 'wiki_notice');
    assert.ok(realNotice, 'explicit personal preference/identity should trigger memory distillation');
    assert.ok(
      String(realNotice.data?.notices?.[0]?.summary || '').includes('记忆'),
      'memory notice should use unified 记忆 wording instead of Wiki'
    );

    // Respect settings.memoryEnabled = false
    await api('/api/settings', { method: 'PATCH', cookie: adminCookie, body: { memoryEnabled: false } });
    const disabledMemResp = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ content: '请记住我在机械学院主讲《机械原理》课程，总学时 64 学时。' })
    });
    const disabledMemEvents = parseSseChunk(await disabledMemResp.text());
    assert.ok(
      !disabledMemEvents.some((e) => e.event === 'wiki_notice'),
      'memory extraction must stay silent when settings.memoryEnabled is false'
    );
    await api('/api/settings', { method: 'PATCH', cookie: adminCookie, body: { memoryEnabled: true } });

    // 31. v0.7.5 Mini-Task Low-Thinking + Tail Prediction + Scanner Metadata + Channel Unread & Delete
    let capturedPayloads: any[] = [];
    const mockOpenAiSrv = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'qwen3-plus', context_length: 131072, max_output_tokens: 16384 },
              { id: 'deepseek-v3', context_window: 65536 }
            ]
          })
        );
        return;
      }
      if (req.url === '/v1/chat/completions') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const parsed = JSON.parse(raw);
          capturedPayloads.push(parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: '导出成标准 Word 审阅' } }]
            })
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockOpenAiSrv.listen(0, '127.0.0.1', () => resolve()));
    const mockOpenAiUrl = `http://127.0.0.1:${(mockOpenAiSrv.address() as AddressInfo).port}/v1`;
    try {
      const realScan = await api('/api/providers/scan', {
        method: 'POST',
        cookie: adminCookie,
        body: { baseUrl: mockOpenAiUrl, apiKey: 'sk-v075-test', presetId: 'bailian' }
      });
      assert.equal(realScan.status, 200);
      assert.equal(realScan.json.suggestedName, '阿里百炼');
      const scannedQwen = realScan.json.models.find((m: any) => m.id === 'qwen3-plus');
      assert.equal(scannedQwen?.contextWindow, 131072, 'scanner should capture upstream context_length');
      assert.equal(scannedQwen?.maxTokens, 16384, 'scanner should capture upstream max_output_tokens');

      const createdLiveProv = await api('/api/providers', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          name: '阿里百炼',
          baseUrl: mockOpenAiUrl,
          apiKey: 'sk-v075-test',
          models: ['qwen3-plus'],
          modelMeta: { 'qwen3-plus': { contextWindow: 131072, maxTokens: 16384 } },
          isDefault: true
        }
      });
      assert.equal(createdLiveProv.status, 201);
      assert.equal(createdLiveProv.json.provider.modelMeta?.['qwen3-plus']?.contextWindow, 131072);

      // Follow defaultModel with empty autoTitleModel & enhancePromptModel
      await api('/api/settings', {
        method: 'PATCH',
        cookie: adminCookie,
        body: { defaultModel: 'qwen3-plus', autoTitleModel: '', enhancePromptModel: '', predictNextInput: true }
      });

      const livePred = await api('/api/prompt/predict-next', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          userText: '帮我整理人工智能专业课程大纲并列出各学期学分结构',
          assistantText: `${'前期调研背景说明。'.repeat(40)} 最后建议确认是否需要把这份课程大纲导出成标准 Word 模板。`
        }
      });
      assert.equal(livePred.status, 200);
      assert.equal(livePred.json.prediction, '导出成标准 Word 审阅');
      assert.equal(livePred.json.usedModel, 'qwen3-plus', 'mini-task should follow defaultModel when unset');
      assert.equal(capturedPayloads[0]?.enable_thinking, false, 'mini-task must request low/disabled thinking');
      assert.equal(capturedPayloads[0]?.max_tokens, 32, 'next-input prediction must cap output tokens tightly');
      assert.ok(
        String(capturedPayloads[0]?.messages?.[1]?.content || '').includes('导出成标准 Word 模板'),
        'next-input prediction must pass TAIL of assistant reply rather than only head'
      );

      // Verify channel mark-unread -> mark-read -> delete conversation (and Telo Bot guard)
      const chBefore = await api('/api/channels', { cookie: adminCookie });
      const createdGrp = await api('/api/channels', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          kind: 'group',
          name: '待删除测试群',
          memberBotIds: chBefore.json.channels[0].memberBotIds
        }
      });
      assert.equal(createdGrp.status, 201);
      const grpId = createdGrp.json.channel.id;
      const markUnread = await api(`/api/channels/${grpId}`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { unreadCount: 1 }
      });
      assert.equal(markUnread.status, 200);
      assert.equal(markUnread.json.channel.unreadCount, 1, 'should persist unread mark');

      const delGrp = await api(`/api/channels/${grpId}`, { method: 'DELETE', cookie: adminCookie });
      assert.equal(delGrp.status, 200);
      const chAfterDel = await api('/api/channels', { cookie: adminCookie });
      assert.ok(!chAfterDel.json.channels.some((c: any) => c.id === grpId), 'deleted conversation must disappear');

      const teloMain = chAfterDel.json.channels.find((c: any) => c.name === 'Telo Bot');
      if (teloMain) {
        const delMain = await api(`/api/channels/${teloMain.id}`, { method: 'DELETE', cookie: adminCookie });
        assert.equal(delMain.status, 400, 'Telo Bot main DM must be protected from deletion');
      }
    } finally {
      await new Promise<void>((resolve) => mockOpenAiSrv.close(() => resolve()));
    }

    // 32. v0.8.0 Telo Bot Chief Capabilities, Idempotent Legacy Upgrade, 60-Msg Long Context & Auto Memory Injection
    {
      // 32.1 Restore deterministic mock provider as default for Chief Bot tool tests
      const mockProv32 = await api('/api/providers', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          name: 'Telo v0.8.0 Chief Mock',
          baseUrl: 'mock://teachcub-local',
          models: ['deepseek-flash'],
          isDefault: true
        }
      });
      assert.equal(mockProv32.status, 201);
      await api('/api/settings', {
        method: 'PATCH',
        cookie: adminCookie,
        body: { defaultModel: 'deepseek-flash', memoryEnabled: true }
      });

      const meRes32 = await api('/api/auth/me', { cookie: adminCookie });
      const adminUser32 = meRes32.json.user;
      assert.ok(adminUser32?.tenantId);

      // 32.2 Verify Telo Bot lean chief tools (v0.15.0 slimmed coordinator) + maxTurns=28 + safe idempotent upgrade
      const expectedChiefTools = [
        'list_workspace_resources',
        'create_or_update_bot',
        'create_team_group',
        'manage_scheduled_task',
        'search_personal_memory',
        'save_personal_memory',
        'delegate_to_bot',
        'ask_clarification'
      ];
      const teloNow = getBotByIdOrSlug(bundle.appDb, adminUser32.tenantId, 'telo-bot')!;
      assert.ok(teloNow, 'telo-bot must exist');
      assert.equal(teloNow.maxTurns, 28, 'Telo Bot maxTurns should be upgraded to 28');
      assert.equal(teloNow.shortTitle, '空间总管');
      for (const toolId of expectedChiefTools) {
        assert.ok(teloNow.toolIds.includes(toolId), `Telo Bot default tools must include ${toolId}`);
      }
      assert.ok(!teloNow.toolIds.includes('export_office_document'), 'v0.15.0 slimmed Telo Bot must NOT carry heavy export_office_document');
      assert.ok(!teloNow.toolIds.includes('browser_navigate'), 'v0.15.0 slimmed Telo Bot must NOT carry browser_navigate');

      // Simulate legacy v0.7.5 DB row with custom name/model/avatar & only old 8 tools
      const legacy8Tools = [
        'list_project_files',
        'find_project_files',
        'read_project_file',
        'search_project_files',
        'search_knowledge_base',
        'manage_task_checklist',
        'delegate_to_bot',
        'load_skill_guide'
      ];
      bundle.appDb.db
        .prepare(
          `UPDATE bots
           SET name = '我的定制总管', short_title = '空间协调者', model = 'custom-user-model',
               avatar_style = 'star-amber', duty = '旧版协调者职责', workflow_hint = '旧流程',
               tool_ids_json = ?, max_turns = 12
           WHERE tenant_id = ? AND slug = 'telo-bot'`
        )
        .run(JSON.stringify(legacy8Tools), adminUser32.tenantId);

      // Trigger idempotent upgrade
      ensureTenantDefaultBots(bundle.appDb, adminUser32.tenantId);
      const upgradedTelo = getBotByIdOrSlug(bundle.appDb, adminUser32.tenantId, 'telo-bot')!;
      for (const toolId of [...legacy8Tools, ...expectedChiefTools]) {
        assert.ok(upgradedTelo.toolIds.includes(toolId), `Legacy upgrade must merge tool ${toolId}`);
      }
      assert.equal(upgradedTelo.maxTurns, 28, 'Legacy upgrade must bump max_turns to 28');
      assert.equal(upgradedTelo.shortTitle, '空间总管', 'Legacy short_title should upgrade to 空间总管');
      assert.ok(upgradedTelo.duty.includes('空间总管'), 'Legacy duty should upgrade to chief positioning');
      assert.equal(upgradedTelo.name, '我的定制总管', 'Legacy upgrade MUST NOT overwrite user custom name');
      assert.equal(upgradedTelo.model, 'custom-user-model', 'Legacy upgrade MUST NOT overwrite user custom model');
      assert.equal(upgradedTelo.avatarStyle, 'star-amber', 'Legacy upgrade MUST NOT overwrite user custom avatar');

      // Re-run upgrade to confirm strict idempotency
      const upgradedUpdatedAt = upgradedTelo.updatedAt;
      ensureTenantDefaultBots(bundle.appDb, adminUser32.tenantId);
      const afterSecondEnsure = getBotByIdOrSlug(bundle.appDb, adminUser32.tenantId, 'telo-bot')!;
      assert.equal(afterSecondEnsure.updatedAt, upgradedUpdatedAt, 'Second upgrade call must be a no-op');

      // Restore default Telo Bot name/model/avatar so subsequent E2E tests use clean mock model
      bundle.appDb.db
        .prepare(
          `UPDATE bots SET name = 'Telo Bot', model = '', avatar_style = 'bot-blue' WHERE tenant_id = ? AND slug = 'telo-bot'`
        )
        .run(adminUser32.tenantId);

      // Locate Telo Bot DM channel
      const chRes32 = await api('/api/channels', { cookie: adminCookie });
      const teloDm32 = chRes32.json.channels.find(
        (c: any) => c.kind === 'dm' && c.memberBots?.some((b: any) => b.slug === 'telo-bot')
      );
      assert.ok(teloDm32, 'Telo Bot DM channel must exist');

      // 32.3 E2E list_workspace_resources via Telo Bot DM
      const resOverviewResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: '请帮我查看空间资源概览' })
      });
      assert.equal(resOverviewResp.status, 200);
      const resOverviewEvents = parseSseChunk(await resOverviewResp.text());
      assert.ok(
        resOverviewEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'list_workspace_resources'),
        'Telo Bot should invoke list_workspace_resources'
      );
      const resOverviewDone = resOverviewEvents.find((e) => e.event === 'bot_done');
      assert.ok(resOverviewDone?.data?.content.includes('专家团模板'), 'Resource overview should include teams');

      // 32.4 E2E create_or_update_bot -> creates bot with synthesized monkey avatar + auto DM + SSE workspace_updated
      const createBotResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: '帮我新建一个英语论文润色助手，专门负责 SCI 论文润色和审稿回复' })
      });
      assert.equal(createBotResp.status, 200);
      const createBotEvents = parseSseChunk(await createBotResp.text());
      assert.ok(
        createBotEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'create_or_update_bot'),
        'Telo Bot should invoke create_or_update_bot'
      );
      const botWsEvent = createBotEvents.find(
        (e) =>
          e.event === 'workspace_updated' &&
          Array.isArray(e.data?.scopes) &&
          e.data.scopes.includes('bots') &&
          e.data.scopes.includes('channels')
      );
      assert.ok(botWsEvent, 'create_or_update_bot must emit workspace_updated with bots & channels scopes');

      const botsAfterCreate = await api('/api/bots', { cookie: adminCookie });
      const createdEngBot = botsAfterCreate.json.bots.find((b: any) => b.name.includes('英语论文润色'));
      assert.ok(createdEngBot, 'Newly created bot must persist in /api/bots');
      assert.equal(createdEngBot.installed, true);
      assert.equal(createdEngBot.enabled, true);
      assert.ok(createdEngBot.avatarConfig?.palette, 'New bot must have synthesized monkey avatarConfig');

      const chansAfterCreateBot = await api('/api/channels', { cookie: adminCookie });
      const autoDmChannel = chansAfterCreateBot.json.channels.find(
        (c: any) => c.kind === 'dm' && c.memberBotIds?.includes(createdEngBot.id)
      );
      assert.ok(autoDmChannel, 'create_or_update_bot must automatically ensure DM channel');

      // Direct updateExistingSlug verification
      const directEmits: Array<{ ev: string; data: any }> = [];
      const directTools = buildTeloChiefTools({
        appDb: bundle.appDb,
        user: adminUser32,
        sessionId: `chn:${teloDm32.id}`,
        sourceType: 'channel',
        sourceTitle: '私信 · Telo Bot',
        emit: (ev, data) => directEmits.push({ ev, data }),
        guard: new HarnessGuard(),
        allowTool: () => true
      });
      const botTool = directTools.find((t) => t.name === 'create_or_update_bot')!;
      const updateRes = await botTool.execute('tc_upd_bot', {
        name: createdEngBot.name,
        shortTitle: 'SCI 润色',
        duty: '专攻高校 SCI/SSCI 英语学术论文润色与审稿意见逐条回应。',
        updateExistingSlug: createdEngBot.slug
      });
      assert.ok(!(updateRes as any).isError, 'Updating existing bot by slug should succeed');
      const updatedEngBot = getBotByIdOrSlug(bundle.appDb, adminUser32.tenantId, createdEngBot.slug)!;
      assert.equal(updatedEngBot.shortTitle, 'SCI 润色');

      // 32.5 E2E create_team_group -> builds multi-bot group by Chinese names/slugs + emits workspace_updated(['channels'])
      const createGrpResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: '帮我拉群组建「教研质量提升专家团」，拉入文档助手和审核助手' })
      });
      assert.equal(createGrpResp.status, 200);
      const createGrpEvents = parseSseChunk(await createGrpResp.text());
      assert.ok(
        createGrpEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'create_team_group'),
        'Telo Bot should invoke create_team_group'
      );
      assert.ok(
        createGrpEvents.some(
          (e) => e.event === 'workspace_updated' && Array.isArray(e.data?.scopes) && e.data.scopes.includes('channels')
        ),
        'create_team_group must emit workspace_updated with channels scope'
      );
      const chansAfterTeam = await api('/api/channels', { cookie: adminCookie });
      const createdTeamGrp = chansAfterTeam.json.channels.find(
        (c: any) => c.kind === 'group' && c.name === '教研质量提升专家团'
      );
      assert.ok(createdTeamGrp, 'New multi-bot team group must exist in /api/channels');
      const teamMemberNames = (createdTeamGrp.memberBots || []).map((b: any) => b.name);
      assert.ok(teamMemberNames.includes('文档助手') && teamMemberNames.includes('审核助手'));

      // 32.6 E2E manage_scheduled_task (create, list, toggle, invalid cron guard, delete)
      const createSchedResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: '请新建一个定时任务「每周教研简报」，每周一早上自动汇总本周教学动态' })
      });
      assert.equal(createSchedResp.status, 200);
      const createSchedEvents = parseSseChunk(await createSchedResp.text());
      assert.ok(
        createSchedEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'manage_scheduled_task'),
        'Telo Bot should invoke manage_scheduled_task'
      );
      assert.ok(
        createSchedEvents.some(
          (e) => e.event === 'workspace_updated' && Array.isArray(e.data?.scopes) && e.data.scopes.includes('scheduled')
        ),
        'manage_scheduled_task create must emit workspace_updated with scheduled scope'
      );
      const schedList1 = await api('/api/scheduled-tasks', { cookie: adminCookie });
      const createdSched = schedList1.json.tasks.find((t: any) => t.name === '每周教研简报');
      assert.ok(createdSched, 'Scheduled task created by Telo Bot must exist in /api/scheduled-tasks');
      assert.equal(createdSched.enabled, true);

      const schedTool = directTools.find((t) => t.name === 'manage_scheduled_task')!;
      const badCronRes = await schedTool.execute('tc_bad_cron', {
        action: 'create',
        name: '非法周期任务',
        cronExpr: '99 25 * * *',
        prompt: '测试非法 cron'
      });
      assert.equal((badCronRes as any).isError, true, 'Invalid cron expression must be rejected');

      const toggleRes = await schedTool.execute('tc_tog_sched', {
        action: 'toggle',
        taskId: createdSched.id,
        enabled: false
      });
      assert.ok(!(toggleRes as any).isError);
      const schedList2 = await api('/api/scheduled-tasks', { cookie: adminCookie });
      assert.equal(
        schedList2.json.tasks.find((t: any) => t.id === createdSched.id)?.enabled,
        false,
        'Toggled scheduled task should be paused'
      );
      const delRes = await schedTool.execute('tc_del_sched', { action: 'delete', taskId: createdSched.id });
      assert.ok(!(delRes as any).isError);
      const schedList3 = await api('/api/scheduled-tasks', { cookie: adminCookie });
      assert.ok(!schedList3.json.tasks.some((t: any) => t.id === createdSched.id), 'Deleted task must disappear');

      // 32.7 E2E save_personal_memory & search_personal_memory (wiki_pages + wiki_sources + wiki_revisions + memoryEnabled gate)
      const saveMemResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          content: '请记住：「教研室工作口径」我是人工智能学院教研室主任，每周四下午固定组织教研活动，报告一律用简体中文分点呈现。'
        })
      });
      assert.equal(saveMemResp.status, 200);
      const saveMemEvents = parseSseChunk(await saveMemResp.text());
      assert.ok(
        saveMemEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'save_personal_memory'),
        'Telo Bot should invoke save_personal_memory'
      );
      assert.ok(
        saveMemEvents.some(
          (e) => e.event === 'workspace_updated' && Array.isArray(e.data?.scopes) && e.data.scopes.includes('wiki')
        ),
        'save_personal_memory must emit workspace_updated with wiki scope'
      );

      const wikiPagesAfterSave = await api('/api/wiki/pages', { cookie: adminCookie });
      const savedMemPage = wikiPagesAfterSave.json.pages.find((p: any) => p.title.includes('教研室工作口径'));
      assert.ok(savedMemPage, 'Saved personal memory page must persist in wiki_pages');
      assert.ok(!/[#`*]/.test(savedMemPage.summary), 'Memory page summary must stay clean plain text');
      const savedMemDetail = await api(`/api/wiki/pages/${savedMemPage.id}`, { cookie: adminCookie });
      assert.ok(savedMemDetail.json.sources.length >= 1, 'save_personal_memory must write wiki_sources');
      assert.ok(savedMemDetail.json.revisions.length >= 1, 'save_personal_memory must write wiki_revisions');

      // Search memory back via Telo Bot DM
      const searchMemResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ content: '帮我查一下个人记忆里关于教研室的记录' })
      });
      assert.equal(searchMemResp.status, 200);
      const searchMemEvents = parseSseChunk(await searchMemResp.text());
      assert.ok(
        searchMemEvents.some((e) => e.event === 'tool_start' && e.data?.toolName === 'search_personal_memory'),
        'Telo Bot should invoke search_personal_memory'
      );
      const searchMemDone = searchMemEvents.find((e) => e.event === 'bot_done');
      assert.ok(searchMemDone?.data?.content.includes('教研室工作口径'), 'search_personal_memory should recall page');

      // Verify settings.memoryEnabled = false blocks both search_personal_memory & save_personal_memory
      await api('/api/settings', { method: 'PATCH', cookie: adminCookie, body: { memoryEnabled: false } });
      const searchMemTool = directTools.find((t) => t.name === 'search_personal_memory')!;
      const saveMemTool = directTools.find((t) => t.name === 'save_personal_memory')!;
      const blockedSearch = await searchMemTool.execute('tc_mem_off_1', { query: '教研室' });
      assert.equal((blockedSearch.details as any)?.memoryEnabled, false);
      const blockedSave = await saveMemTool.execute('tc_mem_off_2', { title: '禁止写入测试', facts: ['不应落库'] });
      assert.equal((blockedSave.details as any)?.saved, false);
      await api('/api/settings', { method: 'PATCH', cookie: adminCookie, body: { memoryEnabled: true } });

      // 32.8 Long Context (LIMIT 60 + no duplicate [Telo Bot] prefix + dynamic compaction keeping 16 tail msgs + auto Wiki memory summary injection)
      assert.equal(resolveContextCompactTriggerChars(32000), 28000, 'Small context window floors at 28000 chars');
      assert.equal(resolveContextCompactTriggerChars(200000), 90000, 'Large context window caps at 90000 chars');

      // Verify applyHarnessContextTransform keeps leading system + structured summary + 16 tail messages
      const longGuard = new HarnessGuard({ contextCompactTriggerChars: 28000 });
      const thirtyMsgs: any[] = [
        { role: 'system', content: 'SYS_ROOT', timestamp: 1 },
        ...Array.from({ length: 30 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content:
            i === 2
              ? `第 3 轮定稿决定：本科培养方案总学分固定 156 学分，要求保留结构化要点。${'补充背景细节。'.repeat(120)}`
              : i === 5
                ? `已完成：已写入项目文件 培养方案终稿.md 并通过质检。${'过程说明。'.repeat(120)}`
                : `第 ${i + 1} 轮讨论内容：${'高校教研与课程建设细化要点。'.repeat(90)}`,
          timestamp: 100 + i
        }))
      ];
      const compactedLong = await applyHarnessContextTransform(thirtyMsgs, longGuard, 32000);
      assert.equal((compactedLong[0] as any).role, 'system');
      assert.equal(compactedLong.length, 18, 'Long compaction should preserve 1 system + 1 summary + 16 recent verbatim messages');
      assert.ok(
        String((compactedLong[1] as any).content || '').includes('已确认目标与关键决策'),
        'Compacted summary should structure confirmed goals & decisions'
      );
      assert.ok(
        String((compactedLong[1] as any).content || '').includes('已完成任务与工具产出'),
        'Compacted summary should structure completed tasks & tool outputs'
      );
      assert.ok(
        String((compactedLong[compactedLong.length - 1] as any).content || '').includes('第 30 轮讨论内容'),
        'Latest verbatim message must be preserved intact'
      );

      // Verify loadRecentWikiMemorySummaryBlock caps at 8 most recent memory pages
      const memBlock = loadRecentWikiMemorySummaryBlock(bundle.appDb, adminUser32.tenantId, adminUser32.id, true, 8);
      assert.ok(memBlock.includes('教研室工作口径'), 'Recent Wiki memory summary block must include saved memory page');
      assert.ok(memBlock.includes('search_personal_memory'), 'Summary block must instruct bot how to drill down');
      const memBlockOff = loadRecentWikiMemorySummaryBlock(bundle.appDb, adminUser32.tenantId, adminUser32.id, false, 8);
      assert.equal(memBlockOff, '', 'Summary block must stay empty when memoryEnabled is false');

      // Seed 65 channel messages into a fresh DM channel and capture the exact upstream OpenAI payload
      // to verify: (a) 60-message history window (far beyond legacy 14), (b) clean DM history with zero `[Telo Bot]` prefix,
      // and (c) automatic system-prompt injection of personal memory pages!
      const capturedLongPayloads: any[] = [];
      const longCtxSrv = http.createServer((req, res) => {
        if (req.url === '/v1/chat/completions') {
          let raw = '';
          req.on('data', (c) => (raw += c));
          req.on('end', () => {
            const parsedBody = JSON.parse(raw);
            capturedLongPayloads.push(parsedBody);
            if (!parsedBody.stream) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { content: '{"shouldRemember":false}' } }] }));
              return;
            }
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache'
            });
            const chunk1 = {
              id: 'chatcmpl-v080-ctx',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: 'long-ctx-model',
              choices: [{ index: 0, delta: { role: 'assistant', content: '[Telo Bot] 已收到全部历史与个人记忆摘要。' }, finish_reason: null }]
            };
            const chunk2 = {
              id: 'chatcmpl-v080-ctx',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: 'long-ctx-model',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 600, completion_tokens: 20, total_tokens: 620 }
            };
            res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
            res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => longCtxSrv.listen(0, '127.0.0.1', () => resolve()));
      const longCtxUrl = `http://127.0.0.1:${(longCtxSrv.address() as AddressInfo).port}/v1`;
      try {
        const longProvRes = await api('/api/providers', {
          method: 'POST',
          cookie: adminCookie,
          body: {
            name: 'LongCtx Capture Provider',
            baseUrl: longCtxUrl,
            apiKey: 'sk-long-ctx-test',
            models: ['long-ctx-model'],
            modelMeta: { 'long-ctx-model': { contextWindow: 128000, maxTokens: 8192 } },
            isDefault: true
          }
        });
        assert.equal(longProvRes.status, 201);
        await api('/api/settings', {
          method: 'PATCH',
          cookie: adminCookie,
          body: { defaultModel: 'long-ctx-model', memoryEnabled: true }
        });

        // Clear existing messages in Telo DM and insert 65 chronological history rows (including legacy `[Telo Bot] ` prefixed bot msgs)
        bundle.appDb.db.prepare('DELETE FROM channel_messages WHERE channel_id = ?').run(teloDm32.id);
        const baseTs = Date.now() - 120_000;
        const insertHist = bundle.appDb.db.prepare(
          `INSERT INTO channel_messages (
            id, tenant_id, user_id, channel_id, parent_message_id,
            sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
            content, created_at
          ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'bot-blue', 'T', ?, ?)`
        );
        for (let i = 1; i <= 65; i++) {
          const isBot = i % 2 === 0;
          const ts = new Date(baseTs + i * 1000).toISOString();
          insertHist.run(
            `cmsg_hist_${i}`,
            adminUser32.tenantId,
            adminUser32.id,
            teloDm32.id,
            isBot ? 'bot' : 'user',
            isBot ? 'Telo Bot' : '管理员',
            isBot ? teloNow.id : null,
            isBot ? `[Telo Bot] [Telo Bot] 历史回复 #${i}` : `历史提问 #${i}`,
            ts
          );
        }

        const longResp = await fetch(`${base}/api/channels/${teloDm32.id}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ content: '确认你看到了长上下文和我的个人记忆' })
        });
        assert.equal(longResp.status, 200);
        const longEvents = parseSseChunk(await longResp.text());
        const longBotDone = longEvents.find((e) => e.event === 'bot_done');
        assert.ok(longBotDone, 'Long-context turn should finish cleanly');
        assert.ok(
          !String(longBotDone.data?.content || '').startsWith('[Telo Bot]'),
          'Persisted DM reply must strip redundant leading [Telo Bot] prefix'
        );

        const primaryPayload = capturedLongPayloads.find((p) => p.stream) || capturedLongPayloads[0];
        assert.ok(primaryPayload?.messages?.length, 'Upstream OpenAI server must receive full prompt payload');
        const sentMessages: Array<{ role: string; content: string }> = primaryPayload.messages;
        const sysMsg = sentMessages.find((m) => m.role === 'system' || m.role === 'developer');
        assert.ok(sysMsg, 'System prompt must be sent to upstream model');
        const sysTextStr = typeof sysMsg.content === 'string' ? sysMsg.content : JSON.stringify(sysMsg.content);
        assert.ok(
          sysTextStr.includes('教研室工作口径'),
          'System prompt must automatically inject recent personal memory page summaries'
        );
        const nonSysMsgs = sentMessages.filter((m) => m.role === 'user' || m.role === 'assistant');
        // 60 history rows + 1 current user message = 61
        assert.equal(nonSysMsgs.length, 61, 'Channel history loader must load 60 recent messages + 1 current turn');
        const allAsstHist = nonSysMsgs.filter((m) => m.role === 'assistant');
        assert.ok(
          allAsstHist.every((m) => !String(m.content).includes('[Telo Bot]')),
          'DM history sent to LLM must NOT contain redundant [Telo Bot] prefixes'
        );
      } finally {
        await new Promise<void>((resolve) => longCtxSrv.close(() => resolve()));
      }
    }

    // 33. Suite 33 (v0.8.0): 联网读取与右侧边栏 Playwright 真实浏览器引擎（含 SSRF 拦截）
    const prevAllowLocal = process.env.TELO_ALLOW_LOCAL_BROWSER;
    process.env.TELO_ALLOW_LOCAL_BROWSER = '1';
    const localPageSrv = http.createServer((req, res) => {
      if (req.url === '/spa') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>动态渲染测试页</title></head>
<body>
  <div id="app"></div>
  <script>
    document.getElementById('app').innerHTML =
      '<h1>动态 SPA 内容已渲染</h1><p>这是一段由客户端 JavaScript 异步注入的高校教务通知正文，用于验证 fetchWebpage 在静态抓取正文不足 120 字时自动切换至 Playwright 渲染抓取完整正文的能力。</p>';
  </script>
</body>
</html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Telo 浏览器引擎测试页</title></head>
<body style="font-family:sans-serif;padding:24px;">
  <h1>高校教研协同测试工作台</h1>
  <p id="status-banner">当前状态：等待操作</p>
  <input id="note-input" placeholder="请输入备注" />
  <button id="apply-btn" type="button">更新状态</button>
  <a href="/spa">查看动态页</a>
  <script>
    let count = 0;
    document.getElementById('apply-btn').addEventListener('click', () => {
      count += 1;
      const val = document.getElementById('note-input').value || '默认任务';
      document.getElementById('status-banner').textContent = '已更新：' + val + '（第 ' + count + ' 次）';
    });
  </script>
</body>
</html>`);
    });
    await new Promise<void>((resolve) => localPageSrv.listen(0, '127.0.0.1', () => resolve()));
    const localTestBase = `http://127.0.0.1:${(localPageSrv.address() as AddressInfo).port}`;
    try {
      // 33.1 SSRF protection must block file://, cloud metadata 169.254.169.254, and javascript: with HTTP 400
      const ssrfFile = await api('/api/browser/open', {
        method: 'POST',
        cookie: adminCookie,
        body: { url: 'file:///etc/passwd' }
      });
      assert.equal(ssrfFile.status, 400, 'SSRF guard must reject file:// protocol with 400');

      const ssrfMeta = await api('/api/browser/open', {
        method: 'POST',
        cookie: adminCookie,
        body: { url: 'http://169.254.169.254/latest/meta-data/' }
      });
      assert.equal(ssrfMeta.status, 400, 'SSRF guard must reject 169.254.169.254 metadata endpoint with 400');

      const ssrfJs = await api('/api/browser/open', {
        method: 'POST',
        cookie: adminCookie,
        body: { url: 'javascript:alert(1)' }
      });
      assert.equal(ssrfJs.status, 400, 'SSRF guard must reject javascript: URI with 400');

      // 33.2 Open real local HTML test page in Chromium -> verify title, real JPEG base64 screenshot & interactive elements
      const openRes = await api('/api/browser/open', {
        method: 'POST',
        cookie: adminCookie,
        body: { url: `${localTestBase}/` }
      });
      assert.equal(openRes.status, 200, `Expected 200 opening local test page, got ${openRes.status}: ${JSON.stringify(openRes.json)}`);
      assert.equal(openRes.json.state.active, true);
      assert.equal(openRes.json.state.title, 'Telo 浏览器引擎测试页');
      assert.ok(
        typeof openRes.json.state.screenshotDataUrl === 'string' &&
          openRes.json.state.screenshotDataUrl.startsWith('data:image/jpeg;base64,') &&
          openRes.json.state.screenshotDataUrl.length > 1000,
        'should return real base64 JPEG screenshot'
      );
      assert.ok(
        Array.isArray(openRes.json.state.elements) &&
          openRes.json.state.elements.some((el: any) => el.tag === 'button' && String(el.text).includes('更新状态')),
        'should extract clickable button element summary'
      );

      // 33.3 Type into input + click button to mutate DOM -> GET /api/browser/read sees updated body text
      const typeRes = await api('/api/browser/action', {
        method: 'POST',
        cookie: adminCookie,
        body: { action: 'type', selector: '#note-input', text: '培养方案核验' }
      });
      assert.equal(typeRes.status, 200);

      const clickRes = await api('/api/browser/action', {
        method: 'POST',
        cookie: adminCookie,
        body: { action: 'click', text: '更新状态' }
      });
      assert.equal(clickRes.status, 200);
      assert.ok(
        String(clickRes.json.state.textExcerpt || '').includes('已更新：培养方案核验（第 1 次）'),
        'DOM mutation should reflect in click response excerpt'
      );

      const readRes = await api('/api/browser/read', { cookie: adminCookie });
      assert.equal(readRes.status, 200);
      assert.equal(readRes.json.active, true);
      assert.equal(readRes.json.title, 'Telo 浏览器引擎测试页');
      assert.ok(
        String(readRes.json.content || '').includes('已更新：培养方案核验（第 1 次）'),
        'GET /api/browser/read must return updated DOM text'
      );

      // 33.4 Verify fetchWebpage SPA automatic Playwright rendering fallback
      const spaFetch = await bundle.browserEngine.fetchWebpage(`${localTestBase}/spa`);
      assert.equal(spaFetch.renderedByBrowser, true, 'SPA page with short static HTML should fall back to Playwright rendering');
      assert.ok(spaFetch.content.includes('动态 SPA 内容已渲染'), 'SPA fallback should extract JS-rendered content');

      // 33.5 Close browser session cleanly and release resources
      const closeRes = await api('/api/browser/action', {
        method: 'POST',
        cookie: adminCookie,
        body: { action: 'close' }
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.json.state.active, false);
      assert.equal(closeRes.json.state.screenshotDataUrl, null);

      const stateAfterClose = await api('/api/browser/state', { cookie: adminCookie });
      assert.equal(stateAfterClose.status, 200);
      assert.equal(stateAfterClose.json.state.active, false);
    } finally {
      await bundle.browserEngine.closeAll();
      await new Promise<void>((resolve) => localPageSrv.close(() => resolve()));
      if (prevAllowLocal === undefined) {
        delete process.env.TELO_ALLOW_LOCAL_BROWSER;
      } else {
        process.env.TELO_ALLOW_LOCAL_BROWSER = prevAllowLocal;
      }
    }

    // 34. Suite 34 (v0.9.0): History Tool Receipt, Tightened Auto-KB Light Search & Citation Resolve API + Privacy Isolation
    {
      // 34.1 Compact history tool receipt (excludes noisy search_knowledge_base)
      const receipt = formatHistoryToolReceipt([
        { toolCallId: 't1', toolName: 'search_knowledge_base', summary: 'kb', status: 'done' },
        { toolCallId: 't2', toolName: 'list_workspace_resources', summary: 'list', status: 'done' },
        { toolCallId: 't3', toolName: 'create_or_update_bot', summary: 'bot', status: 'done' }
      ]);
      assert.ok(receipt.includes('list_workspace_resources(已完成)'), 'receipt should include real completed tools');
      assert.ok(receipt.includes('create_or_update_bot(已完成)'), 'receipt should include create_or_update_bot');
      assert.ok(!receipt.includes('search_knowledge_base'), 'receipt should skip noisy search_knowledge_base');

      // 34.2 Smart auto-KB skip guard & tightened scoring prevent spurious Official Guide hits
      assert.equal(
        shouldSkipAutoKbLightSearch('请用工具帮我：1) 盘点当前空间已安装的助手数量；2) 新建一个名为「测试英文润色」的专职助手'),
        true,
        'chief bot creation task must skip auto KB light search'
      );
      assert.equal(
        shouldSkipAutoKbLightSearch('请用工具新建一个定时任务「测试周报提醒」，cron 填 "0 9 * * 1"'),
        true,
        'scheduled task creation must skip auto KB light search'
      );
      assert.equal(
        shouldSkipAutoKbLightSearch('/skill:humanizer-chinese 把下面这句改得自然口语一点：「赋能高校教育数字化转型，构建高质量发展新格局。」'),
        true,
        'pure copy rewrite must skip auto KB light search'
      );
      assert.equal(
        shouldSkipAutoKbLightSearch('官方使用说明里，免费领取知识库检索模型额度推荐了哪些平台？'),
        false,
        'explicit guide/KB question must NOT be skipped'
      );

      const me34 = await api('/api/auth/me', { cookie: adminCookie });
      const adminUser34 = me34.json.user;
      const spuriousHits = quickLocalSearchAccessibleKbs(
        bundle.appDb,
        adminUser34.tenantId,
        adminUser34.id,
        '把下面这句改得自然口语一点：赋能高校教育数字化转型，构建高质量发展新格局'
      );
      assert.equal(spuriousHits.length, 0, 'unrelated rewrite sentence must produce 0 auto-KB false hits');

      const realGuideHits = quickLocalSearchAccessibleKbs(
        bundle.appDb,
        adminUser34.tenantId,
        adminUser34.id,
        '免费领取知识库检索与视觉模型额度推荐平台 SiliconFlow'
      );
      assert.ok(realGuideHits.length >= 1, 'real official-guide query must still hit accurately');

      // 34.3 Resolve citation endpoint supports both `[出处：...]` and `出处：《...》` + strict cross-user isolation
      const cite1 = await api(
        `/api/knowledge-bases/resolve-citation?citation=${encodeURIComponent('[出处：官方使用说明 / 免费领取知识库检索与视觉模型额度指南.md #片段1]')}`,
        { cookie: adminCookie }
      );
      assert.equal(cite1.status, 200);
      assert.equal(cite1.json.found, true, 'bracketed citation with chunk index must resolve');
      assert.equal(cite1.json.kbName, '官方使用说明');
      assert.ok(cite1.json.fileName.includes('免费领取知识库检索与视觉模型额度指南'));
      assert.equal(cite1.json.matchedChunkIndex, 1);
      assert.ok(cite1.json.content.includes('SiliconFlow'));
      assert.ok(cite1.json.highlightSnippet.length > 20);

      const cite2 = await api(
        `/api/knowledge-bases/resolve-citation?citation=${encodeURIComponent('出处：《免费领取知识库检索与视觉模型额度指南》')}&quote=${encodeURIComponent('SiliconFlow 向量 重排 视觉模型')}`,
        { cookie: adminCookie }
      );
      assert.equal(cite2.status, 200);
      assert.equal(cite2.json.found, true, 'book-title citation format must resolve cleanly');
      assert.ok(cite2.json.highlightSnippet.includes('SiliconFlow') || cite2.json.content.includes('SiliconFlow'));

      // Verify personal KB privacy isolation: userB cannot resolve admin's personal KB citation
      const privKb = await api('/api/knowledge-bases', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: '管理员机密政策库', scope: 'personal' }
      });
      assert.equal(privKb.status, 201);
      const privDoc = await api(`/api/knowledge-bases/${privKb.json.knowledgeBase.id}/files`, {
        method: 'POST',
        cookie: adminCookie,
        body: { name: '内部奖金细则2026.md', content: '# 内部奖金细则\n仅限管理员本人审阅的私密条款 98765。' }
      });
      assert.equal(privDoc.status, 201);

      const adminPrivCite = await api(
        `/api/knowledge-bases/resolve-citation?citation=${encodeURIComponent('[出处：管理员机密政策库 / 内部奖金细则2026.md]')}`,
        { cookie: adminCookie }
      );
      assert.equal(adminPrivCite.json.found, true, 'owner must resolve their own personal KB citation');

      const otherUserCite = await api(
        `/api/knowledge-bases/resolve-citation?citation=${encodeURIComponent('[出处：管理员机密政策库 / 内部奖金细则2026.md]')}`,
        { cookie: teacherCookie }
      );
      assert.equal(otherUserCite.status, 200);
      assert.equal(otherUserCite.json.found, false, 'other user MUST NOT resolve admin personal KB citation');
    }

    // 35. Suite 35 (v0.9.0): PPTX 制作 / 读取 / 局部修改 / 16:9 预览 API 与存量 Bot 升级
    {
      // 35.1 Pure-Node OOXML buildPptxBuffer + ZIP/XML compliance + parsePptxBuffer round-trip (all 6 layouts + notes)
      const builtBuf = buildPptxBuffer({
        title: 'AI 赋能高校教学改革 <2026>',
        theme: 'banana-paper',
        slides: [
          {
            layout: 'title',
            sectionTag: '教务处专题报告',
            title: 'AI 赋能高校教学改革 <2026>',
            subtitle: '课程体系重构 & 课堂实训升级',
            notes: '封面备注：开场介绍核心背景。'
          },
          {
            layout: 'agenda',
            title: '汇报议程',
            bullets: ['课程现状诊断', '双轨培养对比', '学时统计表格', '核心结论与计划'],
            notes: '目录备注：控制在 30 秒。'
          },
          {
            layout: 'bullets',
            title: '当前课堂痛点与突破口',
            bullets: ['理论与实验脱节，学生动手偏晚', '作业批改反馈周期长', '缺乏可视化过程评估指标'],
            notes: '要点备注：重点展开第二条。'
          },
          {
            layout: 'two_column',
            title: '改革前后双栏对比',
            leftColumn: {
              heading: '原有课程模式',
              bullets: ['单向讲授为主', '期末一次定成绩']
            },
            rightColumn: {
              heading: '新工科理实一体',
              bullets: ['项目任务驱动', '全过程多维评价']
            },
            notes: '双栏对比备注。'
          },
          {
            layout: 'table',
            title: '课程学时与考核权重表',
            table: {
              headers: ['教学单元', '理论学时', '实践学时', '权重'],
              rows: [
                ['导论与工具', 6, 4, '20%'],
                ['核心案例实战', 10, 14, '50%'],
                ['综合答辩', 2, 6, '30%']
              ]
            },
            notes: '表格备注：合计 42 学时。'
          },
          {
            layout: 'summary',
            title: '以学生能力达成为导向，形成持续迭代闭环',
            subtitle: '本学期完成示范课程上线',
            bullets: ['完善大纲', '建设案例库', '全院推广'],
            notes: '结尾备注：感谢各位专家指导。'
          }
        ]
      });

      const zipMap = readZipArchive(builtBuf);
      assert.ok(zipMap.has('[Content_Types].xml'), 'PPTX must contain [Content_Types].xml');
      assert.ok(zipMap.has('_rels/.rels'), 'PPTX must contain _rels/.rels');
      assert.ok(zipMap.has('ppt/presentation.xml'), 'PPTX must contain ppt/presentation.xml');
      assert.ok(zipMap.has('ppt/slideMasters/slideMaster1.xml'), 'PPTX must contain slideMaster1.xml');
      assert.ok(zipMap.has('ppt/slideLayouts/slideLayout1.xml'), 'PPTX must contain slideLayout1.xml');
      assert.ok(zipMap.has('ppt/notesMasters/notesMaster1.xml'), 'PPTX must contain notesMaster1.xml');
      assert.ok(zipMap.has('ppt/theme/theme1.xml'), 'PPTX must contain theme1.xml');
      assert.ok(zipMap.has('ppt/slides/slide6.xml'), 'PPTX must contain slide6.xml');
      assert.ok(zipMap.has('ppt/notesSlides/notesSlide5.xml'), 'PPTX must contain notesSlide5.xml');
      assert.ok(
        zipMap.get('ppt/notesSlides/notesSlide5.xml')!.toString('utf8').includes('表格备注：合计 42 学时'),
        'Speaker notes must be natively stored in notesSlideN.xml'
      );

      const parsedDeck = parsePptxBuffer(builtBuf);
      assert.equal(parsedDeck.slideCount, 6);
      assert.equal(parsedDeck.widthEmu, SLIDE_WIDTH_EMU);
      assert.equal(parsedDeck.heightEmu, SLIDE_HEIGHT_EMU);
      assert.equal(parsedDeck.theme, 'banana-paper');
      assert.equal(parsedDeck.isTeloNative, true);
      assert.equal(parsedDeck.slides[0]!.title, 'AI 赋能高校教学改革 <2026>');
      assert.equal(parsedDeck.slides[3]!.layout, 'two_column');
      assert.equal(parsedDeck.slides[3]!.leftColumn?.heading, '原有课程模式');
      assert.equal(parsedDeck.slides[3]!.rightColumn?.bullets[0], '项目任务驱动');
      assert.equal(parsedDeck.slides[4]!.layout, 'table');
      assert.deepEqual(parsedDeck.slides[4]!.table?.headers, ['教学单元', '理论学时', '实践学时', '权重']);
      assert.equal(parsedDeck.slides[4]!.table?.rows[1]?.[0], '核心案例实战');
      assert.equal(parsedDeck.slides[5]!.notes, '结尾备注：感谢各位专家指导。');

      // 35.2 Surgical single-slide edit must keep all untouched slides byte-for-byte identical
      const beforeSlide1Xml = zipMap.get('ppt/slides/slide1.xml')!.toString('utf8');
      const beforeSlide5Xml = zipMap.get('ppt/slides/slide5.xml')!.toString('utf8');
      const singleEditedBuf = editPptxBuffer(builtBuf, [
        {
          type: 'update_slide',
          slideIndex: 3,
          title: '核心课堂痛点（精准修订）',
          notes: '已更新第 3 页讲解备注'
        }
      ]);
      const singleEditedMap = readZipArchive(singleEditedBuf);
      assert.equal(
        singleEditedMap.get('ppt/slides/slide1.xml')!.toString('utf8'),
        beforeSlide1Xml,
        'Untouched slide 1 XML must stay byte-for-byte identical'
      );
      assert.equal(
        singleEditedMap.get('ppt/slides/slide5.xml')!.toString('utf8'),
        beforeSlide5Xml,
        'Untouched slide 5 XML must stay byte-for-byte identical'
      );
      const singleParsed = parsePptxBuffer(singleEditedBuf);
      assert.equal(singleParsed.slides[2]!.title, '核心课堂痛点（精准修订）');
      assert.deepEqual(
        singleParsed.slides[2]!.bullets,
        ['理论与实验脱节，学生动手偏晚', '作业批改反馈周期长', '缺乏可视化过程评估指标'],
        'Unmodified fields of updated slide must be preserved'
      );
      assert.equal(singleParsed.slides[2]!.notes, '已更新第 3 页讲解备注');

      // 35.3 Multi-operation edit: update slide 2 + insert slide + reorder + delete + set_theme + guard delete-all
      const multiBuf = editPptxBuffer(builtBuf, [
        { type: 'update_slide', slideIndex: 2, title: '全新汇报目录' },
        {
          type: 'insert_slide',
          position: 3,
          slide: {
            layout: 'bullets',
            title: '新增师资培训计划',
            bullets: ['开展 AI 助教工作坊', '建立示范教研共同体'],
            notes: '插页备注'
          }
        },
        { type: 'set_theme', theme: 'academic-navy' }
      ]);
      const multiParsed = parsePptxBuffer(multiBuf);
      assert.equal(multiParsed.slideCount, 7);
      assert.equal(multiParsed.theme, 'academic-navy');
      assert.equal(multiParsed.slides[1]!.title, '全新汇报目录');
      assert.equal(multiParsed.slides[2]!.title, '新增师资培训计划');
      assert.equal(multiParsed.slides[5]!.layout, 'table', 'Shifted table slide must remain intact');

      const reorderedBuf = editPptxBuffer(multiBuf, [
        { type: 'delete_slide', slideIndex: 7 },
        { type: 'reorder_slides', order: [1, 3, 2, 4, 5, 6] }
      ]);
      const reorderedParsed = parsePptxBuffer(reorderedBuf);
      assert.equal(reorderedParsed.slideCount, 6);
      assert.equal(reorderedParsed.slides[1]!.title, '新增师资培训计划');
      assert.equal(reorderedParsed.slides[2]!.title, '全新汇报目录');

      const oneSlideBuf = buildPptxBuffer({
        title: '单页测试',
        slides: [{ layout: 'title', title: '唯一封面' }]
      });
      assert.throws(
        () => editPptxBuffer(oneSlideBuf, [{ type: 'delete_slide', slideIndex: 1 }]),
        /至少需保留 1 页/,
        'delete_slide must refuse deleting the last remaining slide'
      );

      // 35.4 External non-Telo .pptx compatibility: preserve binary media & untouched slide XML
      const externalPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const extSlide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>外部第二页原样保留</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;
      const externalPptx = buildZipArchive([
        {
          name: '[Content_Types].xml',
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>`
        },
        {
          name: '_rels/.rels',
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
        },
        {
          name: 'ppt/presentation.xml',
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`
        },
        {
          name: 'ppt/_rels/presentation.xml.rels',
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`
        },
        {
          name: 'ppt/slides/slide1.xml',
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>外部上传旧标题</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`
        },
        { name: 'ppt/slides/slide2.xml', content: extSlide2Xml },
        { name: 'ppt/media/image1.png', content: externalPng }
      ]);

      const extParsed = parsePptxBuffer(externalPptx);
      assert.equal(extParsed.isTeloNative, false);
      assert.equal(extParsed.slideCount, 2);
      assert.equal(extParsed.slides[0]!.title, '外部上传旧标题');
      assert.equal(extParsed.slides[1]!.title, '外部第二页原样保留');

      const extEdited = editPptxBuffer(externalPptx, [
        { type: 'update_slide', slideIndex: 1, title: '外部上传新标题', notes: '为外部 PPT 补写演讲备注' }
      ]);
      const extEditedMap = readZipArchive(extEdited);
      assert.ok(
        extEditedMap.get('ppt/media/image1.png')?.equals(externalPng),
        'External media asset must be preserved byte-for-byte after partial edit'
      );
      assert.equal(
        extEditedMap.get('ppt/slides/slide2.xml')?.toString('utf8'),
        extSlide2Xml,
        'External untouched slide 2 XML must be preserved byte-for-byte'
      );
      const extAfter = parsePptxBuffer(extEdited);
      assert.equal(extAfter.slides[0]!.title, '外部上传新标题');
      assert.equal(extAfter.slides[0]!.notes, '为外部 PPT 补写演讲备注');
      assert.equal(extAfter.slides[1]!.title, '外部第二页原样保留');

      // 35.5 End-to-end AI tool execution (create_pptx_deck -> read_pptx_deck -> edit_pptx_deck) via PiRuntime
      const adminMe35 = await api('/api/auth/me', { cookie: adminCookie });
      const adminUser35 = adminMe35.json.user;
      const slideDesignerBot = getBotByIdOrSlug(bundle.appDb, adminUser35.tenantId, 'slide-designer')!;
      assert.ok(slideDesignerBot, 'slide-designer built-in bot must exist');
      for (const toolId of ['create_pptx_deck', 'read_pptx_deck', 'edit_pptx_deck']) {
        assert.ok(slideDesignerBot.toolIds.includes(toolId), `slide-designer must include ${toolId}`);
      }

      const sseEvents35: Array<{ event: string; payload: unknown }> = [];
      const createOutcome = await bundle.runtime.runSessionTurn({
        user: adminUser35,
        sessionId: 'sess-pptx-e2e-1',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'auto',
        modelId: 'deepseek-flash',
        thinkingLevel: 'off',
        history: [],
        userContent: '请制作一份 课程创新汇报.pptx，使用松青主题',
        bot: slideDesignerBot,
        emit: (event, payload) => {
          sseEvents35.push({ event, payload });
        }
      });
      assert.ok(
        createOutcome.toolEvents.some((t) => t.toolName === 'create_pptx_deck' && t.status === 'done'),
        'create_pptx_deck tool must execute and succeed'
      );
      assert.ok(
        sseEvents35.some((e) => e.event === 'project_files_changed'),
        'create_pptx_deck must emit project_files_changed SSE'
      );

      // read_pptx_deck is read-only and must succeed even under permission="ask" without triggering write approval
      const readOutcome = await bundle.runtime.runSessionTurn({
        user: adminUser35,
        sessionId: 'sess-pptx-e2e-2',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'ask',
        modelId: 'deepseek-flash',
        thinkingLevel: 'off',
        history: [],
        userContent: '请读取 课程创新汇报.pptx 的全部页面内容',
        bot: slideDesignerBot,
        emit: () => {}
      });
      assert.ok(
        readOutcome.toolEvents.some((t) => t.toolName === 'read_pptx_deck' && t.status === 'done'),
        'read_pptx_deck must execute without write approval under permission=ask'
      );
      assert.ok(
        readOutcome.toolEvents.some(
          (t) =>
            t.toolName === 'read_pptx_deck' &&
            String(t.resultPreview || '').includes('高校课程改革与教学创新汇报')
        ),
        'read_pptx_deck must return parsed titles/content'
      );

      // edit_pptx_deck: update slide 2 + insert new slide + switch to academic-navy theme
      const editSse35: Array<{ event: string; payload: unknown }> = [];
      const editOutcome = await bundle.runtime.runSessionTurn({
        user: adminUser35,
        sessionId: 'sess-pptx-e2e-3',
        projectId,
        selectedExpertId: null,
        selectedKbIds: [],
        mode: 'agent',
        permission: 'auto',
        modelId: 'deepseek-flash',
        thinkingLevel: 'off',
        history: [],
        userContent: '请修改 课程创新汇报.pptx 第2页，并插入一页实训安排，同时切换为深蓝主题',
        bot: slideDesignerBot,
        emit: (event, payload) => {
          editSse35.push({ event, payload });
        }
      });
      assert.ok(
        editOutcome.toolEvents.some((t) => t.toolName === 'edit_pptx_deck' && t.status === 'done'),
        'edit_pptx_deck tool must execute and succeed'
      );
      assert.ok(
        editSse35.some((e) => e.event === 'project_files_changed'),
        'edit_pptx_deck must emit project_files_changed SSE'
      );

      // Verify pre-edit snapshot was recorded for 课程创新汇报.pptx
      const snaps35 = await api(`/api/projects/${projectId}/snapshots`, { cookie: adminCookie });
      assert.equal(snaps35.status, 200);
      assert.ok(
        snaps35.json.snapshots.some((s: any) => s.fileName === '课程创新汇报.pptx'),
        'edit_pptx_deck must automatically record a pre-edit snapshot in file_snapshots'
      );

      // 35.6 GET /api/projects/:projectId/files/:fileId/pptx-slides + cross-user 403/404 isolation
      const files35 = await api(`/api/projects/${projectId}/files`, { cookie: adminCookie });
      const pptxRow = files35.json.files.find((f: any) => f.name === '课程创新汇报.pptx');
      assert.ok(pptxRow, '课程创新汇报.pptx must exist in project files');

      const previewSlidesRes = await api(
        `/api/projects/${projectId}/files/${pptxRow.id}/pptx-slides`,
        { cookie: adminCookie }
      );
      assert.equal(previewSlidesRes.status, 200);
      assert.equal(previewSlidesRes.json.theme, 'academic-navy');
      assert.equal(previewSlidesRes.json.slideCount, 6, '5 initial slides + 1 inserted slide = 6');
      assert.equal(previewSlidesRes.json.slides[0].title, '高校课程改革与教学创新汇报', 'Slide 1 untouched');
      assert.equal(previewSlidesRes.json.slides[1].title, '修订后的第 2 页重点', 'Slide 2 updated');
      assert.equal(previewSlidesRes.json.slides[3].layout, 'table', 'Slide 4 table preserved');
      assert.equal(previewSlidesRes.json.slides[5].title, '新增实训与互动安排', 'Inserted slide present');
      assert.ok(previewSlidesRes.json.slides[5].notes.includes('新增页面'), 'Inserted slide notes preserved');

      const crossUserPptx = await api(
        `/api/projects/${projectId}/files/${pptxRow.id}/pptx-slides`,
        { cookie: teacherCookie }
      );
      assert.ok(
        crossUserPptx.status === 403 || crossUserPptx.status === 404,
        `Cross-user pptx-slides access must be rejected with 403/404, got ${crossUserPptx.status}`
      );

      // 35.7 Legacy bot idempotent migration for BOTH slide-designer & telo-bot (preserving custom fields!)
      const legacySlideTools = ['read_project_file', 'write_project_file', 'run_role_validator'];
      const legacyTeloTools = ['list_project_files', 'delegate_to_bot', 'export_office_document'];
      bundle.appDb.db
        .prepare(
          `UPDATE bots
           SET name = '我的课件定制助手', model = 'custom-slide-model', avatar_style = 'chart-orange',
               duty = '旧版仅输出逐页文案', tool_ids_json = ?
           WHERE tenant_id = ? AND slug = 'slide-designer'`
        )
        .run(JSON.stringify(legacySlideTools), adminUser35.tenantId);
      bundle.appDb.db
        .prepare(
          `UPDATE bots
           SET name = '我的专属总管', model = 'custom-telo-model', avatar_style = 'star-amber',
               tool_ids_json = ?
           WHERE tenant_id = ? AND slug = 'telo-bot'`
        )
        .run(JSON.stringify(legacyTeloTools), adminUser35.tenantId);

      ensureTenantDefaultBots(bundle.appDb, adminUser35.tenantId);

      const upgradedSlide = getBotByIdOrSlug(bundle.appDb, adminUser35.tenantId, 'slide-designer')!;
      const upgradedChief = getBotByIdOrSlug(bundle.appDb, adminUser35.tenantId, 'telo-bot')!;
      for (const t of ['create_pptx_deck', 'read_pptx_deck', 'edit_pptx_deck']) {
        assert.ok(upgradedSlide.toolIds.includes(t), `Upgraded slide-designer must contain ${t}`);
      }
      assert.ok(upgradedChief.toolIds.includes('delegate_to_bot'), 'Upgraded telo-bot must retain delegate_to_bot');
      assert.ok(!upgradedChief.toolIds.includes('create_pptx_deck'), 'v0.15.0 slimmed telo-bot must not add heavy PPTX tools');
      assert.ok(upgradedSlide.duty.includes('.pptx'), 'Upgraded slide-designer duty must mention .pptx');
      assert.equal(upgradedSlide.name, '我的课件定制助手', 'Migration must NOT overwrite custom name');
      assert.equal(upgradedSlide.model, 'custom-slide-model', 'Migration must NOT overwrite custom model');
      assert.equal(upgradedSlide.avatarStyle, 'chart-orange', 'Migration must NOT overwrite custom avatar');
      assert.equal(upgradedChief.name, '我的专属总管', 'Migration must NOT overwrite telo-bot custom name');
      assert.equal(upgradedChief.model, 'custom-telo-model', 'Migration must NOT overwrite telo-bot custom model');

      // Re-run migration to prove strict idempotency
      const slideTsBefore = upgradedSlide.updatedAt;
      const chiefTsBefore = upgradedChief.updatedAt;
      ensureTenantDefaultBots(bundle.appDb, adminUser35.tenantId);
      assert.equal(
        getBotByIdOrSlug(bundle.appDb, adminUser35.tenantId, 'slide-designer')!.updatedAt,
        slideTsBefore,
        'Second migration call must be a no-op for slide-designer'
      );
      assert.equal(
        getBotByIdOrSlug(bundle.appDb, adminUser35.tenantId, 'telo-bot')!.updatedAt,
        chiefTsBefore,
        'Second migration call must be a no-op for telo-bot'
      );
    }
  } finally {
    await new Promise<void>(resolve => httpServer.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 36 (v0.9.0): dual-mode browser engine (e1/e2 refs, multi-tab, persistent profile isolation, raw-preview bridge, human takeover & SSRF regression)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teachcub-test-s36-'));
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = await new Promise<ReturnType<typeof bundle.app.listen>>((resolve, reject) => {
    const srv = bundle.app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });
  const port = (httpServer.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function api(p: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${p}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers, cookie: setCookie };
  }

  const prevAllowLocal = process.env.TELO_ALLOW_LOCAL_BROWSER;
  process.env.TELO_ALLOW_LOCAL_BROWSER = '1';

  const localSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/page2') {
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>第二个标签页</title></head>
<body><h1>第二标签内容</h1><a href="/">返回首页</a></body>
</html>`);
      return;
    }
    if (req.url === '/login') {
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>高校统一身份认证登录</title></head>
<body>
  <h1>统一身份认证</h1>
  <form>
    <input id="user" type="text" placeholder="学工号" />
    <input id="pwd" type="password" placeholder="请输入密码" />
    <button type="submit">登录</button>
  </form>
</body>
</html>`);
      return;
    }
    if (req.url === '/captcha') {
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>安全中心</title></head>
<body>
  <h1>请完成安全验证</h1>
  <p>为保障账号安全，请拖动滑块完成人机验证。</p>
  <div class="captcha-widget" style="width:240px;height:60px;">验证码区域</div>
</body>
</html>`);
      return;
    }
    if (req.url === '/storage') {
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>持久登录态测试</title></head>
<body>
  <p id="token-view">token=empty</p>
  <button id="save-token-btn" type="button">保存凭据</button>
  <script>
    const view = document.getElementById('token-view');
    const cur = window.localStorage.getItem('telo_profile_token');
    view.textContent = 'token=' + (cur || 'empty');
    document.getElementById('save-token-btn').addEventListener('click', () => {
      window.localStorage.setItem('telo_profile_token', 'admin-persisted-v090');
      view.textContent = 'token=' + window.localStorage.getItem('telo_profile_token');
    });
  </script>
</body>
</html>`);
      return;
    }
    res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Telo v0.9 编号与多标签测试页</title></head>
<body style="font-family:sans-serif;padding:24px;">
  <h1>教研浏览器升级测试</h1>
  <p id="status-banner">当前状态：待命</p>
  <input id="note-input" placeholder="输入关键词" />
  <button id="apply-btn" type="button">提交变更</button>
  <a href="/page2">前往第二页</a>
  <script>
    let n = 0;
    document.getElementById('apply-btn').addEventListener('click', () => {
      n += 1;
      const val = document.getElementById('note-input').value || '空';
      document.getElementById('status-banner').textContent = '已提交：' + val + '（第 ' + n + ' 次）';
    });
  </script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => localSrv.listen(0, '127.0.0.1', () => resolve()));
  const localBase = `http://127.0.0.1:${(localSrv.address() as AddressInfo).port}`;

  try {
    // Login admin & register second user teacher_s36
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.cookie;
    const adminUserId = loginRes.json.user.id as string;

    const regRes = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'teacher_s36', password: 'password123', displayName: '张老师' }
    });
    assert.equal(regRes.status, 201);
    const teacherCookie = regRes.cookie;
    const teacherUserId = regRes.json.user.id as string;

    // 36.1 SSRF regression (open + new_tab)
    for (const badUrl of [
      'file:///etc/passwd',
      'http://169.254.169.254/latest/meta-data/',
      'javascript:alert(1)',
      'http://10.0.0.1/admin'
    ]) {
      const r = await api('/api/browser/open', {
        method: 'POST',
        cookie: adminCookie,
        body: { url: badUrl }
      });
      assert.equal(r.status, 400, `SSRF guard must block ${badUrl}`);
    }
    const ssrfNewTab = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'new_tab', url: 'http://169.254.169.254/latest/meta-data/' }
    });
    assert.equal(ssrfNewTab.status, 400, 'new_tab must also enforce SSRF guard');

    // 36.2 e1/e2 ref scanning, ref-based typing & clicking, invalid ref rejection
    const openHome = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/` }
    });
    assert.equal(openHome.status, 200);
    const homeState = openHome.json.state;
    assert.equal(homeState.active, true);
    assert.equal(homeState.needsHumanTakeover, false);
    assert.ok(Array.isArray(homeState.elements) && homeState.elements.length >= 3);
    assert.equal(homeState.elements[0].ref, 'e1');
    assert.equal(homeState.elements[1].ref, 'e2');

    const inputEl = homeState.elements.find((e: any) => e.tag === 'input');
    const btnEl = homeState.elements.find((e: any) => e.tag === 'button');
    assert.ok(inputEl?.ref, 'input element must have stable ref');
    assert.ok(btnEl?.ref, 'button element must have stable ref');

    const refType = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'type', ref: inputEl.ref, text: '教改立项' }
    });
    assert.equal(refType.status, 200);
    assert.ok(String(refType.json.state.lastActionHint || '').includes(`[${inputEl.ref}]`));

    const refClick = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'click', ref: btnEl.ref }
    });
    assert.equal(refClick.status, 200);
    assert.ok(String(refClick.json.state.textExcerpt || '').includes('已提交：教改立项（第 1 次）'));
    assert.ok(String(refClick.json.state.lastActionHint || '').includes(`[${btnEl.ref}]`));

    const badRef = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'click', ref: 'e999' }
    });
    assert.equal(badRef.status, 400, 'unknown element ref should return 400');

    // 36.3 Multi-tab: new_tab, switch_tab, max-5 enforcement, close_tab
    const tab1Id = refClick.json.state.activeTabId as string;
    assert.ok(tab1Id);

    const newTab2 = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'new_tab', url: `${localBase}/page2` }
    });
    assert.equal(newTab2.status, 200);
    assert.equal(newTab2.json.state.tabs.length, 2);
    assert.equal(newTab2.json.state.title, '第二个标签页');
    const tab2Id = newTab2.json.state.activeTabId as string;
    assert.notEqual(tab2Id, tab1Id);

    const switchedBack = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'switch_tab', tabId: tab1Id }
    });
    assert.equal(switchedBack.status, 200);
    assert.equal(switchedBack.json.state.activeTabId, tab1Id);
    assert.equal(switchedBack.json.state.title, 'Telo v0.9 编号与多标签测试页');

    // Open up to 5 tabs, then 6th must fail with 400
    for (let i = 3; i <= 5; i++) {
      const nt = await api('/api/browser/action', {
        method: 'POST',
        cookie: adminCookie,
        body: { action: 'new_tab' }
      });
      assert.equal(nt.status, 200);
      assert.equal(nt.json.state.tabs.length, i);
    }
    const overLimit = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'new_tab' }
    });
    assert.equal(overLimit.status, 400, 'opening 6th external tab should be rejected with 400');

    const closedTab2 = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'close_tab', tabId: tab2Id }
    });
    assert.equal(closedTab2.status, 200);
    assert.equal(closedTab2.json.state.tabs.length, 4);

    // 36.4 Human takeover detection (password login form & captcha challenge)
    const loginPage = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/login` }
    });
    assert.equal(loginPage.status, 200);
    assert.equal(loginPage.json.state.needsHumanTakeover, true);
    assert.ok(String(loginPage.json.state.humanTakeoverReason || '').includes('登录'));

    const captchaPage = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/captcha` }
    });
    assert.equal(captchaPage.status, 200);
    assert.equal(captchaPage.json.state.needsHumanTakeover, true);
    assert.ok(String(captchaPage.json.state.humanTakeoverReason || '').includes('验证'));

    // 36.5 Per-user persistent profile isolation & clear_profile
    const storage1 = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/storage` }
    });
    assert.equal(storage1.status, 200);
    assert.equal(storage1.json.state.persistentProfile, true);
    assert.ok(String(storage1.json.state.textExcerpt || '').includes('token=empty'));

    const saveBtn = storage1.json.state.elements.find((e: any) => e.tag === 'button');
    assert.ok(saveBtn?.ref);
    const saved = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'click', ref: saveBtn.ref }
    });
    assert.equal(saved.status, 200);
    assert.ok(String(saved.json.state.textExcerpt || '').includes('token=admin-persisted-v090'));

    const adminProfileDir = bundle.browserEngine.getUserProfileDir(adminUserId)!;
    const teacherProfileDir = bundle.browserEngine.getUserProfileDir(teacherUserId)!;
    assert.notEqual(adminProfileDir, teacherProfileDir);
    assert.ok(fs.existsSync(adminProfileDir), 'admin persistent profile directory should exist inside tmpDir');

    // Close admin browser & reopen -> localStorage must persist
    await api('/api/browser/action', { method: 'POST', cookie: adminCookie, body: { action: 'close' } });
    const reopenedAdmin = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/storage` }
    });
    assert.equal(reopenedAdmin.status, 200);
    assert.ok(
      String(reopenedAdmin.json.state.textExcerpt || '').includes('token=admin-persisted-v090'),
      'admin persistent profile should retain localStorage across session restart'
    );

    // Second user teacher_s36 must be completely isolated
    const teacherStorage = await api('/api/browser/open', {
      method: 'POST',
      cookie: teacherCookie,
      body: { url: `${localBase}/storage` }
    });
    assert.equal(teacherStorage.status, 200);
    assert.ok(
      String(teacherStorage.json.state.textExcerpt || '').includes('token=empty'),
      'second user must not see admin persistent profile storage'
    );
    assert.ok(fs.existsSync(teacherProfileDir), 'teacher should have separate profile directory');

    // clear_profile wipes admin profile cleanly without affecting teacher
    const cleared = await api('/api/browser/action', {
      method: 'POST',
      cookie: adminCookie,
      body: { action: 'clear_profile' }
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.state.active, false);
    assert.equal(fs.existsSync(adminProfileDir), false, 'admin profile directory should be removed after clear_profile');
    assert.equal(fs.existsSync(teacherProfileDir), true, 'teacher profile directory must remain intact');

    const afterClear = await api('/api/browser/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { url: `${localBase}/storage` }
    });
    assert.equal(afterClear.status, 200);
    assert.ok(
      String(afterClear.json.state.textExcerpt || '').includes('token=empty'),
      'admin storage should be reset after clear_profile'
    );

    // 36.6 Project HTML raw-preview: auth, cross-user isolation, non-HTML 400, headers & bridge injection
    const projRes = await api('/api/projects', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: '网页原型项目' }
    });
    assert.equal(projRes.status, 201);
    const projectId = projRes.json.project.id as string;

    const htmlFileRes = await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'poster.html',
        content: '<!doctype html><html><head><title>学院海报</title></head><body><h1>春季教研沙龙</h1><button id="join">报名参加</button></body></html>'
      }
    });
    assert.equal(htmlFileRes.status, 201);
    const htmlFileId = htmlFileRes.json.file.id as string;

    const mdFileRes = await api(`/api/projects/${projectId}/files`, {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'notes.md', content: '# 会议纪要\n普通文本文件' }
    });
    assert.equal(mdFileRes.status, 201);
    const mdFileId = mdFileRes.json.file.id as string;

    // Unauthenticated -> 401
    const unauthPreview = await api(`/api/projects/${projectId}/files/${htmlFileId}/raw-preview`);
    assert.equal(unauthPreview.status, 401);

    // Cross-user -> 403/404
    const crossUserPreview = await api(`/api/projects/${projectId}/files/${htmlFileId}/raw-preview`, {
      cookie: teacherCookie
    });
    assert.ok(
      crossUserPreview.status === 403 || crossUserPreview.status === 404,
      `Cross-user raw-preview must return 403/404, got ${crossUserPreview.status}`
    );

    // Non-HTML file -> 400
    const nonHtmlPreview = await api(`/api/projects/${projectId}/files/${mdFileId}/raw-preview`, {
      cookie: adminCookie
    });
    assert.equal(nonHtmlPreview.status, 400, 'raw-preview must reject non-HTML files with 400');

    // Authorized HTML raw-preview -> 200 + headers + TeloAnnotateBridge injection
    const okPreview = await api(`/api/projects/${projectId}/files/${htmlFileId}/raw-preview`, {
      cookie: adminCookie
    });
    assert.equal(okPreview.status, 200);
    assert.ok((okPreview.headers.get('content-type') || '').includes('text/html'));
    assert.equal(okPreview.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.ok((okPreview.headers.get('cache-control') || '').includes('no-store'));
    assert.ok(okPreview.text.includes('<h1>春季教研沙龙</h1>'), 'original HTML must be preserved');
    assert.ok(okPreview.text.includes('TeloAnnotateBridge'), 'bridge script marker must be injected');
    assert.ok(okPreview.text.includes('telo:set-annotate'));
    assert.ok(okPreview.text.includes('telo:element-picked'));
    assert.ok(okPreview.text.includes('telo:region-picked'));
    assert.ok(okPreview.text.includes('telo:render-pins'));
  } finally {
    await bundle.browserEngine.closeAll();
    await new Promise<void>((resolve) => localSrv.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    bundle.close();
    if (prevAllowLocal === undefined) {
      delete process.env.TELO_ALLOW_LOCAL_BROWSER;
    } else {
      process.env.TELO_ALLOW_LOCAL_BROWSER = prevAllowLocal;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.17.1 project session auto-naming, attachment stripping, and hy4flash mini-task retry', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v171-autotitle-'));
  const bundle = createServer({ dataDir: tmpDir });
  const httpServer = http.createServer(bundle.app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  // Local mock OpenAI-compatible relay simulating workbuddy/hy4flash-free:
  // 1st call returns HTTP 200 with empty content (e.g. reasoning consumed max_tokens),
  // 2nd retry call (higher max_tokens, no thinking hint) returns <think>...</think>\n标题：人工智能培养方案
  const seenPayloads: Array<Record<string, unknown>> = [];
  let miniCallCount = 0;
  const mockLlmSrv = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        seenPayloads.push(parsed);
        miniCallCount += 1;
        res.setHeader('Content-Type', 'application/json');
        if (miniCallCount === 1) {
          res.end(
            JSON.stringify({
              id: 'mock-1',
              choices: [{ message: { role: 'assistant', content: '' } }]
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            id: 'mock-2',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '<think>分析一下用户的首条提问</think>\n标题：人工智能培养方案'
                }
              }
            ]
          })
        );
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => mockLlmSrv.listen(0, '127.0.0.1', () => resolve()));
  const mockLlmBase = `http://127.0.0.1:${(mockLlmSrv.address() as AddressInfo).port}/v1`;

  async function reqJson(
    urlPath: string,
    opts: { method?: string; cookie?: string; body?: unknown } = {}
  ): Promise<{ status: number; json: any; cookie: string }> {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${base}${urlPath}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = resp.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0] || '' : '';
    const json = await resp.json().catch(() => null);
    return { status: resp.status, json, cookie };
  }

  try {
    const login = await reqJson('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;

    // Configure default mock provider for main chat streaming
    const mockProv = await reqJson('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock Main Provider',
        baseUrl: 'mock://teachcub-local',
        models: ['mock-pi-v1'],
        isDefault: true
      }
    });
    assert.equal(mockProv.status, 201);
    await reqJson('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { defaultModel: 'mock-pi-v1' }
    });

    // Create project "测试1"
    const proj = await reqJson('/api/projects', {
      method: 'POST',
      cookie,
      body: { name: '测试1' }
    });
    assert.equal(proj.status, 201);
    const projectId = proj.json.project.id as string;

    // 1) Project session with default title "测试1 对话" auto-names cleanly & emits session_updated
    const sess1 = await reqJson('/api/sessions', {
      method: 'POST',
      cookie,
      body: { projectId, title: '测试1 对话' }
    });
    assert.equal(sess1.status, 201);
    const sse1Raw = await fetch(`${base}/api/sessions/${sess1.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '请帮我起草2026人工智能专业实践课方案' })
    }).then((r) => r.text());
    const sse1Events = parseSseChunk(sse1Raw);
    const updatedEv1 = sse1Events.find((e) => e.event === 'session_updated');
    assert.ok(updatedEv1?.data?.session?.title, 'project session auto-title must emit session_updated SSE');
    assert.notEqual(updatedEv1.data.session.title, '测试1 对话');
    assert.ok(String(updatedEv1.data.session.title).includes('起草2026人工智能'));

    // 2) Attachment-prefixed and attachment-only messages strip <!--TELO_ATT:...--> cleanly
    const sessAtt = await reqJson('/api/sessions', {
      method: 'POST',
      cookie,
      body: { projectId, title: '测试1 对话' }
    });
    const attOnlyContent = '<!--TELO_ATT:[{"id":"a1","name":"实训设备采购预算.xlsx","ext":"XLSX","isImage":false}]-->';
    await fetch(`${base}/api/sessions/${sessAtt.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: attOnlyContent })
    }).then((r) => r.text());
    const sessAttAfter = await reqJson(`/api/sessions/${sessAtt.json.session.id}`, { cookie });
    assert.ok(
      !String(sessAttAfter.json.session.title).includes('TELO_ATT'),
      `attachment marker must never leak into title (got: ${sessAttAfter.json.session.title})`
    );
    assert.ok(
      String(sessAttAfter.json.session.title).includes('实训设备采购预算'),
      `attachment-only message should name from attachment file (got: ${sessAttAfter.json.session.title})`
    );

    // 3) Manually renamed project session must NEVER be overwritten on first message
    const sessManual = await reqJson('/api/sessions', {
      method: 'POST',
      cookie,
      body: { projectId, title: '人工定好的标题' }
    });
    await fetch(`${base}/api/sessions/${sessManual.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我整理下学期课程安排' })
    }).then((r) => r.text());
    const sessManualAfter = await reqJson(`/api/sessions/${sessManual.json.session.id}`, { cookie });
    assert.equal(sessManualAfter.json.session.title, '人工定好的标题');

    // 4) When autoTitleModel === 'off', project default title stays untouched
    await reqJson('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'off' }
    });
    const sessOff = await reqJson('/api/sessions', {
      method: 'POST',
      cookie,
      body: { projectId, title: '测试1 对话' }
    });
    await fetch(`${base}/api/sessions/${sessOff.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我整理实训室安全制度' })
    }).then((r) => r.text());
    const sessOffAfter = await reqJson(`/api/sessions/${sessOff.json.session.id}`, { cookie });
    assert.equal(sessOffAfter.json.session.title, '测试1 对话');

    // 5) Live mini-task provider with workbuddy/hy4flash-free:
    //    sends enable_thinking: false first, retries on empty 200 content with higher max_tokens, strips <think> & prefix
    const provRes = await reqJson('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock WorkBuddy',
        presetId: 'custom',
        baseUrl: mockLlmBase,
        apiKey: 'sk-mock-wb',
        models: ['workbuddy/hy4flash-free']
      }
    });
    assert.equal(provRes.status, 201);
    await reqJson('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'workbuddy/hy4flash-free' }
    });
    const sessLive = await reqJson('/api/sessions', {
      method: 'POST',
      cookie,
      body: { projectId, title: '测试1 对话' }
    });
    await fetch(`${base}/api/sessions/${sessLive.json.session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我做一份高职人工智能技术应用专业人才培养方案框架' })
    }).then((r) => r.text());
    const sessLiveAfter = await reqJson(`/api/sessions/${sessLive.json.session.id}`, { cookie });
    assert.equal(sessLiveAfter.json.session.title, '人工智能培养方案');
    const titlePayloads = seenPayloads.filter((p) =>
      JSON.stringify(p.messages || []).includes('简洁中文对话标题')
    );
    assert.equal(titlePayloads.length, 2, 'must retry once when HTTP 200 returns empty content');
    assert.equal(titlePayloads[0]?.enable_thinking, false, 'hy4flash must send enable_thinking: false');
    assert.equal(titlePayloads[0]?.max_tokens, 64);
    assert.equal('enable_thinking' in (titlePayloads[1] || {}), false, 'retry must omit thinking hint');
    assert.ok(Number(titlePayloads[1]?.max_tokens || 0) >= 160, 'retry must raise max_tokens');
  } finally {
    await new Promise<void>((resolve) => mockLlmSrv.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
