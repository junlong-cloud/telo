import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { readSkillReferenceForUser } from './catalog.js';
import { buildZipArchive } from './pptx-studio.js';

async function startTestServer(dataDir: string) {
  const bundle = createServer({ dataDir });
  const httpServer = http.createServer(bundle.app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  async function api(
    urlPath: string,
    opts: { method?: string; cookie?: string; body?: unknown; formData?: FormData } = {}
  ): Promise<{ status: number; json: any; cookie: string }> {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    let body: any = undefined;
    if (opts.formData) {
      body = opts.formData;
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const resp = await fetch(`${base}${urlPath}`, {
      method: opts.method || 'GET',
      headers,
      body
    });
    const setCookie = resp.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0] || '' : '';
    const json = await resp.json().catch(() => null);
    return { status: resp.status, json, cookie };
  }

  return {
    bundle,
    httpServer,
    base,
    api,
    async close() {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      bundle.close();
    }
  };
}

test('Suite 56.1 (v0.18.0): autoTitle & predictNextUserInput hard-disable thinking across OpenAI/DeepSeek/Hunyuan', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v18-nothink-'));
  const seen: Array<{ model: string; payload: Record<string, unknown> }> = [];

  const mockLlm = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        seen.push({ model: String(parsed.model || ''), payload: parsed });
        const sys = JSON.stringify(parsed.messages || []);
        const text = sys.includes('简洁中文对话标题')
          ? '课程考核细则'
          : '帮我再导出成正式 Word 表格';
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            id: `mock-${seen.length}`,
            choices: [{ message: { role: 'assistant', content: text } }]
          })
        );
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const llmBase = `http://127.0.0.1:${(mockLlm.address() as AddressInfo).port}/v1`;

  const srv = await startTestServer(tmpDir);
  try {
    const login = await srv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;

    await srv.api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Multi Mini Provider',
        presetId: 'custom',
        baseUrl: llmBase,
        apiKey: 'sk-test',
        models: ['gpt-5-mini', 'workbuddy/deepseek-v4.1-flash', 'workbuddy/hy4flash-free']
      }
    });

    // 1. Generic OpenAI-compatible model -> reasoning_effort: 'none' (NOT 'low') for BOTH autoTitle & predictNext
    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'gpt-5-mini', predictNextInput: true }
    });
    const adminUser = login.json.user;
    const title1 = await srv.bundle.runtime.generateShortTitle(adminUser, '帮我起草人工智能课程考核细则');
    assert.equal(title1, '课程考核细则');

    const pred1 = await srv.api('/api/prompt/predict-next', {
      method: 'POST',
      cookie,
      body: {
        userText: '<!--TELO_ATT:[{"name":"大纲.docx"}]-->\n帮我整理课程考核细则',
        assistantText: '已完成人工智能专业实践课考核细则初稿，涵盖平时成绩40%、实验项目30%与期末答辩30%。'
      }
    });
    assert.equal(pred1.status, 200);
    assert.equal(pred1.json.prediction, '帮我再导出成正式 Word 表格');

    const gptCalls = seen.filter((s) => s.model === 'gpt-5-mini');
    assert.equal(gptCalls.length, 2);
    for (const c of gptCalls) {
      assert.equal(c.payload.reasoning_effort, 'none', 'Generic OpenAI model must receive reasoning_effort: none');
    }

    // 2. DeepSeek model -> thinking: { type: 'disabled' }
    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'workbuddy/deepseek-v4.1-flash', predictNextInput: true }
    });
    await srv.bundle.runtime.generateShortTitle(adminUser, '帮我核对年度预算表');
    const dsCall = seen.find((s) => s.model === 'workbuddy/deepseek-v4.1-flash');
    assert.deepEqual(dsCall?.payload.thinking, { type: 'disabled' });

    // 3. Hunyuan 4 Flash -> enable_thinking: false
    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'workbuddy/hy4flash-free', predictNextInput: true }
    });
    await srv.api('/api/prompt/predict-next', {
      method: 'POST',
      cookie,
      body: {
        userText: '帮我对比两版教学计划差异',
        assistantText: '已对比 2025 与 2026 两版培养方案，发现实践学分增加 4 分、专业核心课调整 2 门。'
      }
    });
    const hyCall = seen.find((s) => s.model === 'workbuddy/hy4flash-free');
    assert.equal(hyCall?.payload.enable_thinking, false);
  } finally {
    await srv.close();
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 56.2 (v0.18.0): persistent user skills upload (.md/.zip), conflict/override/restore, upgrade survival & Scheme A local scan', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v18-skills-data-'));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v18-skills-home-'));
  const tmpCustomDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v18-skills-custom-'));

  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  const prevScanAllow = process.env.TELO_ALLOW_LOCAL_SKILLS_SCAN;
  const prevScanHome = process.env.TELO_LOCAL_SKILL_SCAN_HOME;

  // Prepare isolated fake external tool skill dirs under tmpHome
  const agentsSkillDir = path.join(tmpHome, '.agents', 'skills', 'weekly-kpi-helper');
  fs.mkdirSync(path.join(agentsSkillDir, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(agentsSkillDir, 'SKILL.md'),
    `---\nname: weekly-kpi-helper\ndescription: 高校周报与KPI进度梳理规范\nversion: v1.2\n---\n\n# 周报 KPI 助手\n\n按周汇总教学与科研进度。\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(agentsSkillDir, 'references', 'metrics.md'),
    '# KPI 口径说明\n\n完成率 = 已闭环项 / 总计划项。\n',
    'utf8'
  );

  // Also put a built-in conflicting skill `docx` inside ~/.agents/skills to verify live-link NEVER clobbers built-in
  const agentsDocxDir = path.join(tmpHome, '.agents', 'skills', 'docx');
  fs.mkdirSync(agentsDocxDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentsDocxDir, 'SKILL.md'),
    `---\nname: docx\ndescription: External English docx skill\n---\n\n# External Docx\n`,
    'utf8'
  );

  // Custom extra local directory
  const extraSkillDir = path.join(tmpCustomDir, 'campus-notice');
  fs.mkdirSync(extraSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(extraSkillDir, 'SKILL.md'),
    `---\nname: campus-notice\ndescription: 校内通知公告标准化起草\n---\n\n# 校内通知起草\n`,
    'utf8'
  );

  // 1. First verify Web mode blocks local disk scanning (403) while still allowing upload!
  delete process.env.TELO_RUNTIME_TARGET;
  delete process.env.TELO_ALLOW_LOCAL_SKILLS_SCAN;
  process.env.TELO_LOCAL_SKILL_SCAN_HOME = tmpHome;

  const webSrv = await startTestServer(tmpData);
  try {
    const login = await webSrv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const cookie = login.cookie;
    const scanWeb = await webSrv.api('/api/skills/local/scan', { cookie });
    assert.equal(scanWeb.status, 200);
    assert.equal(scanWeb.json.supported, false, 'Web mode must report localScanSupported=false');

    const forbiddenImport = await webSrv.api('/api/skills/local/import', {
      method: 'POST',
      cookie,
      body: { folderPath: agentsSkillDir }
    });
    assert.equal(forbiddenImport.status, 403, 'Web mode must block local folder import with 403');
  } finally {
    await webSrv.close();
  }

  // 2. Desktop mode: full upload (.md + .zip + traversal block), conflict/override/restore, upgrade persistence & Scheme A scan
  process.env.TELO_RUNTIME_TARGET = 'desktop';
  process.env.TELO_LOCAL_SKILL_SCAN_HOME = tmpHome;

  const deskSrv = await startTestServer(tmpData);
  try {
    const login = await deskSrv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;
    const adminUser = login.json.user;

    // 2a. Upload single .md skill -> persists into dataDir/skills
    const mdForm = new FormData();
    mdForm.append(
      'file',
      new Blob(
        [
          `---\nname: syllabus-audit\nlabel: 课程大纲核查\ndescription: 核查课程大纲学时与培养目标对齐度\n---\n\n# 课程大纲核查\n\n逐条核对学时和达成度。`
        ],
        { type: 'text/markdown' }
      ),
      'syllabus-audit.md'
    );
    const upMd = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: mdForm });
    assert.equal(upMd.status, 201);
    assert.equal(upMd.json.skill.slug, 'syllabus-audit');
    assert.equal(upMd.json.skill.source, 'user');
    assert.equal(upMd.json.skill.removable, true);
    assert.ok(fs.existsSync(path.join(tmpData, 'skills', 'syllabus-audit', 'SKILL.md')));

    // Uploading duplicate without overwrite -> 409 SKILL_EXISTS
    const dupForm = new FormData();
    dupForm.append('file', new Blob(['# 课程大纲核查 v2\n\n更新版。'], { type: 'text/markdown' }), 'syllabus-audit.md');
    const dupRes = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: dupForm });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.code, 'SKILL_EXISTS');

    // Re-upload with overwrite=true -> 201 overwritten=true
    const ovForm = new FormData();
    ovForm.append('file', new Blob(['# 课程大纲核查 v2\n\n更新版规程正文。'], { type: 'text/markdown' }), 'syllabus-audit.md');
    ovForm.append('overwrite', 'true');
    const ovRes = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: ovForm });
    assert.equal(ovRes.status, 201);
    assert.equal(ovRes.json.overwritten, true);

    // 2b. Upload .zip skill pack with wrapper dir + references/ + scripts/ -> unpacks & readSkillReferenceForUser works!
    const zipBuf = buildZipArchive([
      {
        name: 'exam-pack/SKILL.md',
        content: '---\nname: exam-pack\ndescription: 期末试卷命题与双向细目表规范\n---\n\n# 期末命题技能\n'
      },
      { name: 'exam-pack/references/blueprint.md', content: '# 双向细目表模板\n\n题型分布参考。' },
      { name: 'exam-pack/scripts/check_score.py', content: 'print("ok")\n' }
    ]);
    const zipForm = new FormData();
    zipForm.append('file', new Blob([new Uint8Array(zipBuf)], { type: 'application/zip' }), 'exam-pack.zip');
    const upZip = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: zipForm });
    assert.equal(upZip.status, 201);
    assert.equal(upZip.json.skill.slug, 'exam-pack');
    assert.equal(upZip.json.skill.hasScripts, true);

    const refRead = readSkillReferenceForUser(
      deskSrv.bundle.appDb,
      adminUser.tenantId,
      adminUser.id,
      'sk-exam-pack',
      'blueprint.md'
    );
    assert.equal(refRead.ok, true, 'User uploaded ZIP skill references must be readable by runtime');
    if (refRead.ok) {
      assert.ok(refRead.content.includes('双向细目表模板'));
    }

    // Malicious path-traversal ZIP -> rejected with 400
    const badZip = buildZipArchive([
      { name: '../escape.txt', content: 'boom' },
      { name: 'SKILL.md', content: '# Bad\n' }
    ]);
    const badForm = new FormData();
    badForm.append('file', new Blob([new Uint8Array(badZip)], { type: 'application/zip' }), 'bad.zip');
    const badRes = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: badForm });
    assert.equal(badRes.status, 400);

    // 2c. Built-in override + restore via DELETE; built-in itself cannot be deleted
    const delBuiltin = await deskSrv.api('/api/skills/sk-docx', { method: 'DELETE', cookie });
    assert.equal(delBuiltin.status, 400, 'Official built-in skill must not be deletable');

    const ovBuiltinForm = new FormData();
    ovBuiltinForm.append('file', new Blob(['---\nname: docx\n---\n\n# 自定义 Word 覆盖版\n'], { type: 'text/markdown' }), 'docx.md');
    ovBuiltinForm.append('overwrite', 'true');
    const ovBuiltinRes = await deskSrv.api('/api/skills/upload', { method: 'POST', cookie, formData: ovBuiltinForm });
    assert.equal(ovBuiltinRes.status, 201);
    assert.equal(ovBuiltinRes.json.skill.overridesBuiltin, true);

    const restoreRes = await deskSrv.api('/api/skills/sk-docx', { method: 'DELETE', cookie });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.json.restoredBuiltin, true);
    const afterRestore = await deskSrv.api('/api/skills/sk-docx', { cookie });
    assert.equal(afterRestore.json.skill.source, 'builtin');

    // 2d. Scheme A Local Computer Scan: by default external skills do NOT pollute /api/skills
    const listBeforeScan = await deskSrv.api('/api/skills', { cookie });
    assert.equal(listBeforeScan.json.localScanSupported, true);
    assert.equal(
      listBeforeScan.json.skills.some((s: any) => s.slug === 'weekly-kpi-helper'),
      false,
      'Scheme A default must NOT auto-inject external skills before user imports or enables live-link'
    );

    const scan1 = await deskSrv.api('/api/skills/local/scan', { cookie });
    assert.equal(scan1.status, 200);
    assert.equal(scan1.json.supported, true);
    const foundKpi = scan1.json.discovered.find((d: any) => d.slug === 'weekly-kpi-helper');
    const foundDocx = scan1.json.discovered.find((d: any) => d.slug === 'docx');
    assert.ok(foundKpi, 'Scan must discover ~/.agents/skills/weekly-kpi-helper');
    assert.equal(foundKpi.status, 'new');
    assert.equal(foundKpi.hasReferences, true);
    assert.equal(foundDocx?.status, 'builtin_conflict');

    // Selective import copies external skill + references into Telo persistent directory
    const impRes = await deskSrv.api('/api/skills/local/import', {
      method: 'POST',
      cookie,
      body: {
        items: [{ skillPath: foundKpi.skillPath, slug: foundKpi.slug, sourceDirLabel: foundKpi.sourceDirLabel }]
      }
    });
    assert.equal(impRes.status, 200);
    assert.equal(impRes.json.imported.length, 1);
    assert.equal(impRes.json.imported[0].source, 'user');
    assert.ok(fs.existsSync(path.join(tmpData, 'skills', 'weekly-kpi-helper', 'references', 'metrics.md')));

    // Touch external SKILL.md -> scan detects update_available!
    const extMdPath = path.join(agentsSkillDir, 'SKILL.md');
    const futureTime = new Date(Date.now() + 5000);
    fs.writeFileSync(extMdPath, `---\nname: weekly-kpi-helper\ndescription: 更新后的周报规范\n---\n\n# 周报 KPI v2\n`, 'utf8');
    fs.utimesSync(extMdPath, futureTime, futureTime);
    const scanAfterTouch = await deskSrv.api('/api/skills/local/scan', { cookie });
    const kpiUpdated = scanAfterTouch.json.discovered.find((d: any) => d.slug === 'weekly-kpi-helper');
    assert.equal(kpiUpdated?.status, 'update_available');

    // Add custom directory & toggle optional per-directory liveLink=true
    const addDir = await deskSrv.api('/api/skills/local/directories', {
      method: 'POST',
      cookie,
      body: { dirPath: tmpCustomDir, liveLink: true }
    });
    assert.equal(addDir.status, 200);
    assert.ok(addDir.json.discovered.some((d: any) => d.slug === 'campus-notice' && d.status === 'live_linked'));

    const listLinked = await deskSrv.api('/api/skills', { cookie });
    const linkedSkill = listLinked.json.skills.find((s: any) => s.slug === 'campus-notice');
    assert.equal(linkedSkill?.source, 'linked');
    assert.equal(linkedSkill?.removable, false);

    // Enable liveLink on ~/.agents/skills -> verify built-in `docx` is NEVER clobbered!
    const agentsDir = path.join(tmpHome, '.agents', 'skills');
    await deskSrv.api('/api/skills/local/directories', {
      method: 'POST',
      cookie,
      body: { dirPath: agentsDir, liveLink: true }
    });
    const docxCheck = await deskSrv.api('/api/skills/sk-docx', { cookie });
    assert.equal(docxCheck.json.skill.source, 'builtin', 'Live-link directory must NEVER clobber official built-in skill');

    // Turn off custom directory liveLink -> cleanly unmounts
    await deskSrv.api('/api/skills/local/directories', {
      method: 'POST',
      cookie,
      body: { dirPath: tmpCustomDir, liveLink: false }
    });
    const listAfterUnlink = await deskSrv.api('/api/skills', { cookie });
    assert.equal(listAfterUnlink.json.skills.some((s: any) => s.slug === 'campus-notice'), false);
  } finally {
    await deskSrv.close();
  }

  // 3. Simulate Telo upgrade/restart against the SAME persistent dataDir -> uploaded & imported skills survive 100%!
  const upgradedSrv = await startTestServer(tmpData);
  try {
    const login = await upgradedSrv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    const skillsAfterRestart = await upgradedSrv.api('/api/skills', { cookie: login.cookie });
    const slugs = new Set(skillsAfterRestart.json.skills.map((s: any) => s.slug));
    assert.ok(slugs.has('syllabus-audit'), 'Uploaded .md skill must survive restart/upgrade');
    assert.ok(slugs.has('exam-pack'), 'Uploaded .zip skill must survive restart/upgrade');
    assert.ok(slugs.has('weekly-kpi-helper'), 'Locally imported skill must survive restart/upgrade');
  } finally {
    await upgradedSrv.close();
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;
    if (prevScanAllow === undefined) delete process.env.TELO_ALLOW_LOCAL_SKILLS_SCAN;
    else process.env.TELO_ALLOW_LOCAL_SKILLS_SCAN = prevScanAllow;
    if (prevScanHome === undefined) delete process.env.TELO_LOCAL_SKILL_SCAN_HOME;
    else process.env.TELO_LOCAL_SKILL_SCAN_HOME = prevScanHome;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpCustomDir, { recursive: true, force: true });
  }
});
