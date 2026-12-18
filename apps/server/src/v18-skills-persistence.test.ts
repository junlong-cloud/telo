import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { readSkillReferenceForUser } from './catalog.js';
import { autoExtractWikiAfterTurn, makeSummary } from './library.js';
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

    // 3. Hunyuan 4 Flash -> enable_thinking: false (plus forced-thinking retry with >=768 tokens & skill-boilerplate fallback guard)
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

    // 4. Deterministic fallback strips "请使用 xxx-skill 技能，基于我上传的..." boilerplate instead of producing "使用 xxx-…"
    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'nonexistent-offline-model' }
    });
    const fallbackTitle = await srv.bundle.runtime.generateShortTitle(
      adminUser,
      '请使用 shanke-plan-revise 技能，基于我上传的 2025 级软件技术专业基准稿和 courses.json，开展 2026 级年度修订。'
    );
    assert.ok(fallbackTitle && !fallbackTitle.includes('shanke-plan'), `Fallback title must strip skill slug boilerplate (got: ${fallbackTitle})`);
    assert.ok(fallbackTitle.includes('软件技术'), `Fallback title should focus on real topic (got: ${fallbackTitle})`);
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

test('Suite 56.3 (v0.18.1): personal memory summary skips headings/attachments, prevents cross-major merge & operational command pollution', async () => {
  // 1. makeSummary skips ## headings and strips <!--TELO_ATT:...--> (complete & truncated)
  const messyContent = [
    '## 核心事实与口径',
    '',
    '- <!--TELO_ATT:[{"id":"att_1","name":"2025级新能源汽车.md","ext":"MD"',
    '- 高职专科新能源汽车技术专业，三年制，总学时 2860 学时。',
    '- 生产制造方向实践占比 55.06%，新增《800V 高压超充与热管理技术》。',
    '',
    '## 最近沉淀备注',
    '- 来源「会话 · 测试1 对话」（2026-12-17）：已核查基准稿。'
  ].join('\n');
  const sum = makeSummary(messyContent);
  assert.ok(!sum.includes('核心事实与口径'), `makeSummary must skip heading line (got: ${sum})`);
  assert.ok(!sum.includes('TELO_ATT'), `makeSummary must strip truncated attachment marker (got: ${sum})`);
  assert.ok(sum.includes('高职专科新能源汽车技术专业'), `makeSummary must extract real facts (got: ${sum})`);

  // 2. End-to-end DB & API checks: legacy corrupted summary self-heals on read, operational command blocked, cross-major not merged
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v181-mem-'));
  const srv = await startTestServer(tmpDir);
  try {
    const login = await srv.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;
    const adminUser = login.json.user;

    // Seed a legacy dirty wiki memory with summary === '核心事实与口径' and truncated TELO_ATT
    const now = new Date().toISOString();
    srv.bundle.appDb.db
      .prepare(
        `INSERT INTO wiki_pages (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', '[]', ?, ?)`
      )
      .run(
        'wiki_legacy_dirty',
        adminUser.tenantId,
        adminUser.id,
        'legacy-ev',
        '新能源汽车技术培养方案口径',
        '核心事实与口径',
        messyContent,
        JSON.stringify(['培养方案']),
        now,
        now
      );

    const list1 = await srv.api('/api/wiki/pages', { cookie });
    const legacy = list1.json.pages.find((p: any) => p.id === 'wiki_legacy_dirty');
    assert.ok(legacy, 'Legacy wiki page should be returned');
    assert.notEqual(legacy.summary, '核心事实与口径', 'Corrupted placeholder summary must auto-heal on read');
    assert.ok(legacy.summary.includes('高职专科新能源汽车技术专业'));

    // Operational skill/script command must NOT pollute memory
    const opNotice = await autoExtractWikiAfterTurn({
      appDb: srv.bundle.appDb,
      user: adminUser,
      sourceType: 'chat',
      sourceId: 'sess_op',
      sourceTitle: '测试对话',
      userText:
        '请继续严格使用 shanke-plan-revise 技能，用 1 次 run_project_script 调用 render_shanke_docx.cjs 导出 Word，总学时 2860 学时。',
      assistantReply: '已完成导出。'
    });
    assert.equal(opNotice, null, 'One-off skill/script operational instruction must not be stored in memory');

    // Different major with same broad tag ('培养方案') must NOT merge into 新能源汽车技术培养方案口径
    const swNotice = await autoExtractWikiAfterTurn({
      appDb: srv.bundle.appDb,
      user: adminUser,
      sourceType: 'chat',
      sourceId: 'sess_sw',
      sourceTitle: '测试对话',
      userText:
        '<!--TELO_ATT:[{"id":"att_sw","name":"软件技术基准稿.md"}]-->\n《软件技术专业培养方案》定稿决定：总学分：148学分，请记住这条规范。',
      assistantReply: '已记下软件技术专业总学分 148 学分。'
    });
    assert.ok(swNotice && swNotice.kind === 'created', 'Distinct major must create its own memory instead of merging by broad tag');

    const list2 = await srv.api('/api/wiki/pages', { cookie });
    const swPage = list2.json.pages.find((p: any) => String(p.title).includes('软件技术'));
    assert.ok(swPage, 'New software-tech memory should exist separately');
    assert.ok(!String(swPage.content).includes('TELO_ATT'), 'Attachment marker must be stripped before storing memory');
    assert.ok(!String(swPage.summary).includes('核心事实与口径'));

    // Updating the same memory increments facts WITHOUT overwriting summary with '核心事实与口径'
    const swNotice2 = await autoExtractWikiAfterTurn({
      appDb: srv.bundle.appDb,
      user: adminUser,
      sourceType: 'chat',
      sourceId: 'sess_sw',
      sourceTitle: '测试对话',
      userText: '《软件技术专业培养方案》拍板补充：校企合作实训周期定为第 5 学期，共 12 周，请记住。',
      assistantReply: '已补充实训周期口径。'
    });
    assert.ok(swNotice2 && swNotice2.kind === 'updated');
    const list3 = await srv.api('/api/wiki/pages', { cookie });
    const swAfter = list3.json.pages.find((p: any) => p.id === swPage.id);
    assert.notEqual(swAfter.summary, '核心事实与口径');
    assert.ok(String(swAfter.summary).includes('148学分'));
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Suite 56.4 (v0.18.1): forced-thinking mini model adaptive retry/cache + boilerplate self-intro guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v181-forcedthink-'));
  const calls: Array<{ model: string; maxTokens: number; hasThinkingOff: boolean }> = [];
  let mode: 'forced-thinking' | 'boilerplate' = 'forced-thinking';

  const mockLlm = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        const maxTokens = Number(parsed.max_tokens || 0);
        const hasThinkingOff =
          parsed.enable_thinking === false ||
          parsed.reasoning_effort !== undefined ||
          parsed.thinking !== undefined;
        calls.push({ model: String(parsed.model || ''), maxTokens, hasThinkingOff });
        res.setHeader('Content-Type', 'application/json');
        if (mode === 'boilerplate') {
          res.end(
            JSON.stringify({
              id: `mock-bp-${calls.length}`,
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    role: 'assistant',
                    content: '我是混元，是由腾讯开发的大模型，我可以协助您完成各类写作任务。'
                  }
                }
              ]
            })
          );
          return;
        }
        if (maxTokens < 512) {
          res.end(
            JSON.stringify({
              id: `mock-ft-trunc-${calls.length}`,
              choices: [
                {
                  finish_reason: 'length',
                  message: { role: 'assistant', content: null, reasoning_content: '正在分析用户输入...' }
                }
              ],
              usage: { completion_tokens_details: { reasoning_tokens: maxTokens } }
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            id: `mock-ft-ok-${calls.length}`,
            choices: [
              {
                finish_reason: 'stop',
                message: { role: 'assistant', content: '2026级软件技术专业修订' }
              }
            ],
            usage: { completion_tokens_details: { reasoning_tokens: 320 } }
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
    const adminUser = login.json.user;

    await srv.api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Forced Thinking Relay',
        presetId: 'custom',
        baseUrl: llmBase,
        apiKey: 'sk-test',
        models: ['workbuddy/hy4flash-free', 'workbuddy/hy4flash-bp']
      }
    });

    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'workbuddy/hy4flash-free' }
    });

    // 1st call: tries 64 with enable_thinking:false -> gets empty length-truncated reasoning -> retries with >=768 and succeeds
    const title1 = await srv.bundle.runtime.generateShortTitle(
      adminUser,
      '<!--TELO_ATT:[{"name":"2025级软件技术专业基准稿.docx"}]-->\n使用 shanke-plan-revise 技能开展 2026 级年度修订'
    );
    assert.equal(title1, '2026级软件技术专业修订');
    assert.equal(calls.length, 2, '1st forced-thinking title should probe then retry with >=768 tokens');
    assert.equal(calls[0].maxTokens, 64);
    assert.equal(calls[0].hasThinkingOff, true);
    assert.ok(calls[1].maxTokens >= 768);
    assert.equal(calls[1].hasThinkingOff, false);

    // 2nd call on the SAME forced-thinking model: cached -> goes straight to >=768 in 1 single roundtrip!
    const title2 = await srv.bundle.runtime.generateShortTitle(
      adminUser,
      '继续完善 2026 级软件技术专业教学进程表'
    );
    assert.equal(title2, '2026级软件技术专业修订');
    assert.equal(calls.length, 3, '2nd call for cached forced-thinking model must skip 64-token probe');
    assert.ok(calls[2].maxTokens >= 768);

    // 3rd: boilerplate self-intro from model is rejected and cleanly falls back to topic title (without skill slug)
    mode = 'boilerplate';
    await srv.api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { autoTitleModel: 'workbuddy/hy4flash-bp' }
    });
    const bpTitle = await srv.bundle.runtime.generateShortTitle(
      adminUser,
      '请使用 shanke-plan-revise 技能，基于我上传的 2025 级软件技术专业基准稿，开展年度修订。'
    );
    assert.ok(bpTitle && !bpTitle.includes('我是混元'), `Must reject boilerplate self-intro (got: ${bpTitle})`);
    assert.ok(!bpTitle.includes('shanke-plan'), `Fallback must strip skill slug (got: ${bpTitle})`);
    assert.ok(bpTitle.includes('软件技术'), `Fallback must preserve real subject (got: ${bpTitle})`);

    // 4th: ordinary English tool name without "技能" (e.g. "使用 Excel 统计毕业生就业率") is NOT stripped
    const excelTitle = await srv.bundle.runtime.generateShortTitle(
      adminUser,
      '使用 Excel 统计 2026 届毕业生就业率'
    );
    assert.ok(excelTitle && excelTitle.includes('Excel'), `Ordinary tool name must stay intact (got: ${excelTitle})`);
  } finally {
    await srv.close();
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
