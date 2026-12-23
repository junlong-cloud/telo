/**
 * Telo Automated E2E Regression Gate (`npm run test:e2e`)
 *
 * Boots an isolated temporary Telo production server (fresh SQLite data dir; never touches real user DB)
 * and exercises core user flows + widescreen / responsive / light & dark theme checks in headless Chromium.
 *
 * Optional env:
 *   TELO_E2E_SCREENSHOT_DIR=<abs-dir>  Save full Light & Dark multi-viewport PNG screenshots for Visual QA.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    'playwright',
    path.join(REPO_ROOT, 'node_modules', 'playwright'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'playwright') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'npm', 'node_modules', 'playwright') : ''
  ].filter(Boolean);

  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    'Playwright is not installed locally or globally. Install with `npm i -g playwright` or `npm i -D playwright`.'
  );
}

function findFreePort(startPort = 3450) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(findFreePort(startPort + 1)));
    srv.listen(startPort, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : startPort;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return await r.json();
    } catch {
      // wait for server
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Telo server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

async function main() {
  const { chromium } = loadPlaywright();
  const serverEntry = path.join(REPO_ROOT, 'apps', 'server', 'dist', 'index.js');
  const webDist = path.join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html');
  if (!fs.existsSync(serverEntry) || !fs.existsSync(webDist)) {
    throw new Error('Build artifacts missing. Run `npm run build` before `npm run test:e2e`.');
  }

  const shotDir = process.env.TELO_E2E_SCREENSHOT_DIR
    ? path.resolve(process.env.TELO_E2E_SCREENSHOT_DIR)
    : '';
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-e2e-gate-'));
  const fakeScanHome = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-e2e-skills-home-'));
  const fakeExternalSkillDir = path.join(fakeScanHome, '.agents', 'skills', 'e2e-external-checklist');
  fs.mkdirSync(fakeExternalSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(fakeExternalSkillDir, 'SKILL.md'),
    '---\nname: e2e-external-checklist\ndescription: 教研室学期检查自动化核对清单\n---\n\n# 学期检查核对清单\n\n按条核验教学材料归档。\n',
    'utf8'
  );
  const port = await findFreePort(3460);
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverErrors = [];

  const serverProc = spawn(process.execPath, [serverEntry], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      TEACHCUB_DATA_DIR: dataDir,
      TEACHCUB_REPO_ROOT: REPO_ROOT,
      TELO_ALLOW_LOCAL_SKILLS_SCAN: '1',
      TELO_LOCAL_SKILL_SCAN_HOME: fakeScanHome
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProc.stderr?.on('data', (d) => serverErrors.push(String(d).trim()));

  let browser = null;
  const results = [];
  const pass = (name, detail = '') => {
    results.push({ name, ok: true, detail });
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    const health = await waitForHealth(baseUrl);
    assert.equal(health.ok, true);
    pass('Server boot & health', `v${health.version} @ ${baseUrl}`);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Expected 400/503 resource log during intentional 0-provider missing_api_key negative test
        if (text.includes('status of 400') || text.includes('status of 503')) return;
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const snap = async (filename) => {
      if (!shotDir) return;
      await page.screenshot({ path: path.join(shotDir, filename), fullPage: false });
    };

    // 1. Login + Dynamic Auth Ape (interactive gaze & password-focus sleep) + Cold-start onboarding banner
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    const authApe = page.locator('.auth-brand .telo-bot-avatar.is-interactive');
    await authApe.waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(220);
    await snap('00-light-1440-auth.png');

    const authEyeIdle = await authApe.locator('[data-ape-eye-side="left"]').getAttribute('d');
    assert.ok(authEyeIdle && authEyeIdle.endsWith('Z') && !/NaN|Infinity/.test(authEyeIdle), 'Auth ape idle eye path must be finite');
    assert.equal(await authApe.getAttribute('data-ape-motion'), 'interactive');

    await page.focus('#auth-password');
    await page.waitForTimeout(280);
    assert.equal(await authApe.getAttribute('data-ape-state'), 'sleeping', 'Auth ape must enter sleeping state when password input is focused');
    const authEyeSleep = await authApe.locator('[data-ape-eye-side="left"]').getAttribute('d');
    assert.ok(authEyeSleep && authEyeSleep.endsWith('Z') && !/NaN|Infinity/.test(authEyeSleep), 'Auth ape sleep eye path must be finite');
    assert.notEqual(authEyeSleep, authEyeIdle, 'Focusing password input must morph auth ape eyes into sleeping pose');

    await page.focus('#auth-username');
    await authApe.click();
    await page.waitForTimeout(180);
    pass('Dynamic auth ape interactive & password-focus sleep');

    await page.fill('input[placeholder*="用户名"], input[autocomplete="username"]', 'admin');
    await page.fill('input[type="password"]', process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('nav[aria-label="主功能导航栏"]', { timeout: 15000 });
    await page.waitForTimeout(400);

    // Verify NavRail alive ape never hijacks button clicks (pointer-events: none)
    const navApe = page.locator('nav[aria-label="主功能导航栏"] .telo-rail-brand .telo-bot-avatar');
    assert.equal(await navApe.getAttribute('data-ape-motion'), 'alive');
    const navSvgPe = await navApe.locator('svg').evaluate((el) => getComputedStyle(el).pointerEvents);
    assert.equal(navSvgPe, 'none', 'NavRail alive ape SVG must not intercept parent button clicks');
    await page.click('.telo-rail-brand');

    const hasOnboarding = await page.locator('.telo-onboarding-banner').isVisible().catch(() => false);
    assert.equal(hasOnboarding, true, 'Cold-start 0-provider onboarding banner must be visible');
    await snap('01-light-1440-messages.png');
    pass('Auth login, NavRail alive pointer hygiene & cold-start onboarding banner');

    // 2. No-key structured error card (must NOT pollute assistant chat bubble)
    const msgInput = page.locator('.telo-msg-composer textarea').first();
    await msgInput.fill('你好，测一下无密钥提示');
    await msgInput.press('Enter');
    await page.waitForSelector('.telo-stream-error, .stream-error-banner', { timeout: 10000 });
    const errText = await page.locator('.telo-stream-error, .stream-error-banner').first().innerText();
    assert.ok(errText.includes('模型') || errText.includes('服务商') || errText.includes('API'), `Unexpected error text: ${errText}`);
    pass('No-API-key structured error banner');

    // 3. Card-Grid Knowledge Base Overview -> Create KB -> Detail View -> Note -> Read -> Back -> Search -> Edit
    await page.click('button[aria-label="知识库"]');
    await page.waitForSelector('.telo-kb-card-grid', { timeout: 10000 });
    await page.waitForTimeout(300);

    const kbSubRailCount = await page.locator('.telo-sub-rail').count();
    assert.equal(kbSubRailCount, 0, 'Knowledge Base must have ZERO secondary left rail');
    const kbBodyText = await page.locator('.telo-kb-full-main').innerText();
    assert.equal(kbBodyText.includes('总览地图'), false, 'Wiki knowledge graph must not exist in Knowledge Base');
    const cardCountBefore = await page.locator('.telo-kb-card').count();
    assert.ok(cardCountBefore >= 1, 'Official KB card must be rendered in card grid');
    await snap('02-light-1440-kb-grid.png');

    // Click official KB card -> Detail view -> Back to grid
    await page.locator('.telo-kb-card').first().click();
    await page.waitForSelector('.telo-kb-back-btn', { timeout: 10000 });
    await page.waitForSelector('.telo-lib-table', { timeout: 10000 });
    await page.waitForTimeout(250);
    await snap('03-light-1440-kb-detail.png');
    await page.click('.telo-kb-back-btn');
    await page.waitForSelector('.telo-kb-card-grid', { timeout: 8000 });

    // Create a personal KB -> write a note -> verify card & edit
    await page.click('.telo-kb-overview-toolbar button:has-text("新建知识库")');
    await page.waitForSelector('.modal-backdrop', { timeout: 6000 });
    await page.locator('.modal-backdrop input').first().fill('E2E测试教研资料库');
    await page.locator('.modal-backdrop button:has-text("创建")').click();
    await page.waitForSelector('.telo-kb-back-btn', { timeout: 10000 });
    await page.click('button:has-text("写条目")');
    await page.locator('.telo-note-form input').fill('高职学分标准');
    await page.locator('.telo-note-form textarea').fill('三年制高职总学时不少于2500，实践教学占比不低于50%。');
    await page.click('.telo-note-form button:has-text("保存并建索引")');
    await page.waitForSelector('.telo-art-title-link:has-text("高职学分标准")', { timeout: 10000 });
    await page.click('.telo-kb-back-btn');
    await page.waitForSelector('.telo-kb-card:has-text("E2E测试教研资料库")', { timeout: 8000 });
    pass('Card-Grid Knowledge Base overview, drill-in, create, note & back');

    // 4. Minimalist Settings -> 个人记忆 (add, search, distilled click-to-expand read-only view, single delete, clear-all)
    // Seed a distilled wiki memory via API to test clean summary + click-to-expand + delete (no edit)
    await page.evaluate(async () => {
      await fetch('/api/wiki/pages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '新能源汽车技术培养方案口径',
          summary: '核心事实与口径',
          content:
            '## 核心事实与口径\n\n- 高职专科新能源汽车技术专业，三年制，总学时 2860 学时。\n- 新增核心课程《800V 高压超充与热管理技术》，实践教学占比 55.06%。\n\n## 最近沉淀备注\n\n- 来源「会话 · 测试1」（2026-12-17）：已完成基准稿核查与框架定稿。',
          tags: ['培养方案']
        })
      });
    });
    await page.click('button[aria-label="设置"]');
    await page.waitForSelector('.settings-dialog', { timeout: 8000 });

    // Verify red-boxed clutter hints are removed across Settings tabs while keeping KB top intro
    await page.click('.settings-nav-item:has-text("模型与服务商")');
    await page.waitForSelector('.telo-scan-card', { timeout: 6000 });
    await page.waitForTimeout(220);
    const provText = await page.locator('.settings-content').innerText();
    assert.equal(provText.includes('填地址和 API key，扫描出能用的模型'), false, 'Providers subhead hint must be removed');
    assert.equal(provText.includes('给会话起名、预测下一条输入'), false, 'Mini-task subhead hint must be removed');
    await snap('04a-light-1440-settings-providers.png');

    await page.click('.settings-nav-item:has-text("知识库检索模型")');
    await page.waitForSelector('.telo-kb-model-grid', { timeout: 6000 });
    await page.waitForTimeout(220);
    const kbModelText = await page.locator('.settings-content').innerText();
    assert.ok(kbModelText.includes('可填写自己的 API Key'), 'KB top intro paragraph must be preserved');
    assert.equal(kbModelText.includes('把 PDF、Word 和笔记切块转为语义向量'), false, 'Embedding desc must be removed');
    assert.equal(kbModelText.includes('免费推荐：'), false, 'Free tier note footer must be removed');
    await snap('04d-light-1440-settings-kb-models.png');

    await page.click('.settings-nav-item:has-text("连接器")');
    await page.waitForSelector('.telo-conn-section', { timeout: 8000 });
    await page.waitForTimeout(220);
    const connText = await page.locator('.settings-content').innerText();
    assert.equal(connText.includes('接入标准 MCP 远程服务'), false, 'Connectors intro hint must be removed');
    await snap('04e-light-1440-settings-connectors.png');

    await page.click('.settings-nav-item:has-text("IM 通信")');
    await page.waitForSelector('.telo-im-list', { timeout: 8000 });
    await page.waitForTimeout(220);
    const imText = await page.locator('.settings-content').innerText();
    assert.equal(imText.includes('通过微信官方扫码将手机微信连接到当前 Telo 空间'), false, 'IM intro hint must be removed');
    await snap('04f-light-1440-settings-im.png');

    await page.click('.settings-nav-item:has-text("应用与更新")');
    await page.waitForSelector('.about-hero', { timeout: 6000 });
    await page.waitForTimeout(220);
    const aboutText = await page.locator('.settings-content').innerText();
    assert.equal(aboutText.includes('打开 Telo 后在后台静默检查更新源'), false, 'Auto-check hint must be removed');
    assert.equal(aboutText.includes('留空默认连接：'), false, 'Update source hint must be removed');
    await snap('04g-light-1440-settings-about.png');

    await page.click('.settings-nav-item:has-text("个人记忆")');
    await page.waitForSelector('.memory-panel-surface', { timeout: 6000 });
    const memHeadText = await page.locator('.settings-content').innerText();
    assert.equal(memHeadText.includes('记录你的岗位、课程、格式偏好与已确认口径'), false, 'Memory intro paragraph must be removed');
    const evMemRow = page.locator('.memory-item-row', { hasText: '新能源汽车技术培养方案口径' });
    await evMemRow.waitFor({ state: 'visible', timeout: 6000 });
    const evCollapsedText = await evMemRow.innerText();
    assert.ok(evCollapsedText.includes('总学时 2860 学时'), 'Distilled memory card must show real summary instead of 核心事实与口径');
    assert.equal(evCollapsedText.includes('核心事实与口径'), false, 'Collapsed memory summary must not show heading text');

    // Click to expand read-only detail view -> verify bullet points visible & no edit textarea
    await evMemRow.click();
    await evMemRow.locator('.memory-item-detail').waitFor({ state: 'visible', timeout: 4000 });
    assert.ok((await evMemRow.locator('.memory-item-detail').innerText()).includes('800V 高压超充与热管理技术'));
    assert.equal(await evMemRow.locator('textarea').count(), 0, 'Expanded memory view must be read-only (no edit textarea)');
    await snap('04-light-1440-settings-memory.png');
    await evMemRow.click();
    await page.waitForTimeout(150);

    await page.click('.memory-panel-surface button:has-text("添加记忆")');
    await page.locator('.memory-add-form textarea').fill('我主讲《人工智能技术应用》，汇报喜欢先给结论。');
    await page.click('.memory-add-form button:has-text("保存记忆")');
    await page.waitForSelector('.memory-item-row:has-text("人工智能技术应用")', { timeout: 8000 });
    await page.waitForTimeout(200);

    // Search filter
    await page.locator('.memory-panel-surface input[placeholder*="搜索个人记忆"]').fill('不存在的关键词XYZ');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.memory-item-row').count(), 0, 'Memory search should filter non-matching rows');
    await page.locator('.memory-panel-surface input[placeholder*="搜索个人记忆"]').fill('');
    await page.waitForTimeout(150);
    assert.ok((await page.locator('.memory-item-row').count()) >= 1);

    // Clear all two-step confirm
    await page.click('.memory-panel-surface button:has-text("清空全部")');
    await page.click('.memory-panel-surface button:has-text("确认清空")');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.memory-item-row').count(), 0, 'Clear-all should empty personal memory list');

    // 4b. v0.18.0 Settings -> 技能 (upload .md skill + Scheme A local scan import + delete custom skill)
    await page.click('.settings-nav-item:has-text("技能")');
    await page.waitForSelector('.wb-skills-panel', { timeout: 8000 });
    await page.waitForSelector('.wb-skill-card', { timeout: 8000 });
    const skillsText = await page.locator('.settings-content').innerText();
    assert.equal(skillsText.includes('已启用的内置与自定义技能对全部助手生效'), false, 'Skills intro hint must be removed');

    // Upload a .md skill via modal
    await page.click('.wb-skills-top-actions button:has-text("导入技能")');
    await page.waitForSelector('div[role="dialog"][aria-label="导入技能"]', { timeout: 6000 });
    const uploadMdPath = path.join(fakeScanHome, 'e2e-uploaded-sop.md');
    fs.writeFileSync(
      uploadMdPath,
      '---\nname: e2e-uploaded-sop\ndescription: 上传持久化测试技能规程\n---\n\n# 上传持久化测试技能\n\n用于验收技能上传与升级保留。\n',
      'utf8'
    );
    await page.locator('div[role="dialog"][aria-label="导入技能"] input[type="file"]').setInputFiles(uploadMdPath);
    await page.click('div[role="dialog"][aria-label="导入技能"] button:has-text("确认导入")');
    await page.waitForSelector('.wb-skill-card:has-text("上传持久化测试技能")', { timeout: 8000 });
    await page.waitForTimeout(200);
    await snap('04b-light-1440-settings-skills.png');

    // Open Scheme A local scanner modal -> discover fake ~/.agents/skills -> select & import
    await page.click('.wb-skills-top-actions button:has-text("扫描本机技能")');
    const scanDialog = page.locator('div[role="dialog"][aria-label="扫描本机技能"]');
    await scanDialog.waitFor({ state: 'visible', timeout: 6000 });
    await scanDialog.locator('.wb-skill-scan-item:has-text("学期检查核对清单")').waitFor({ state: 'visible', timeout: 6000 });
    await snap('04c-light-1440-skills-local-scan.png');
    await scanDialog.locator('.wb-skill-scan-item:has-text("学期检查核对清单") input[type="checkbox"]').check();
    await scanDialog.locator('button:has-text("导入所选到 Telo")').click();
    await scanDialog.locator('.wb-skill-scan-status:has-text("已导入")').first().waitFor({ state: 'visible', timeout: 6000 });
    await scanDialog.locator('button:has-text("关闭")').click();
    await page.waitForSelector('.wb-skill-card:has-text("学期检查核对清单")', { timeout: 8000 });

    // Filter by 我的技能 & delete uploaded custom skill
    await page.click('.wb-cat-pill:has-text("我的技能")');
    await page.waitForTimeout(150);
    await page.locator('.wb-skill-card', { hasText: '上传持久化测试技能' }).getByRole('button', { name: '删除' }).click();
    await page.locator('div[role="dialog"][aria-label="确认删除技能"] button:has-text("确认删除")').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.wb-skill-card', { hasText: '上传持久化测试技能' }).count(), 0);
    pass('v0.18.0 Settings -> Skills upload, Scheme A local scan import & custom skill delete');

    // Close Settings modal
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    pass('Settings -> Personal Memory add, search & clear-all');

    // 5. Ctrl+K Global Search (verifies no "(Wiki)" jargon)
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.search-box', { timeout: 6000 });
    await page.locator('.search-box input').fill('E2E测试');
    await page.waitForTimeout(200);
    const searchText = await page.locator('.search-box').innerText();
    assert.ok(searchText.includes('E2E测试教研资料库'), 'Ctrl+K should locate created KB');
    assert.equal(searchText.includes('（Wiki）'), false, 'SearchModal must not expose (Wiki) jargon');
    await page.keyboard.press('Escape');
    pass('Ctrl+K global search');

    // 6. Widescreen 1920x1080 audit (KB grid + Members + Chat)
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.click('button[aria-label="知识库"]');
    await page.waitForSelector('.telo-kb-shell', { timeout: 8000 });
    await page.waitForTimeout(250);
    const kbWidth1920 = await page.locator('.telo-kb-shell').evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(kbWidth1920 >= 1280, `Expected wide KB shell >= 1280px on 1920px viewport, got ${kbWidth1920}px`);
    await snap('05-light-1920-kb-grid.png');

    await page.click('button[aria-label="成员"]');
    await page.waitForSelector('.telo-market-wrap', { timeout: 10000 });
    await page.waitForTimeout(300);
    const membersWidth1920 = await page.locator('.telo-market-wrap').evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(
      membersWidth1920 >= 1100,
      `Expected wide Members container >= 1100px on 1920px viewport, got ${membersWidth1920}px`
    );
    await snap('06-light-1920-members.png');
    pass('Widescreen 1920x1080 width utilization', `KB=${Math.round(kbWidth1920)}px, Members=${Math.round(membersWidth1920)}px`);

    // 6b. Dynamic Members dress-up interactive preview & headwear clipping guard
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('.telo-sub-nav-item:has-text("新建助手")');
    await page.waitForSelector('.telo-quick-preview-bar .telo-bot-avatar', { timeout: 8000 });
    const previewApe = page.locator('.telo-quick-preview-bar .telo-bot-avatar');
    assert.equal(await previewApe.getAttribute('data-ape-motion'), 'interactive');
    await page.click('.telo-quick-preview-bar button:has-text("换装微调")');
    await page.waitForSelector('.telo-avatar-dressup', { timeout: 6000 });

    for (const accLabel of ['学位帽', '小皇冠']) {
      await page.click(`.telo-dressup-chip:has-text("${accLabel}")`);
      await page.waitForTimeout(260);
      const bounds = await previewApe.evaluate((host) => {
        const svg = host.querySelector('svg');
        const hat = host.querySelector('[data-ape-acc-top]');
        if (!svg || !hat) return null;
        const sr = svg.getBoundingClientRect();
        const hr = hat.getBoundingClientRect();
        return { svgTop: sr.top, hatTop: hr.top, hatHeight: hr.height };
      });
      assert.ok(bounds && bounds.hatHeight > 0, `Headwear ${accLabel} must render`);
      assert.ok(
        bounds.hatTop >= bounds.svgTop - 1.5,
        `Headwear ${accLabel} clipped at top: hatTop=${bounds.hatTop} < svgTop=${bounds.svgTop}`
      );
    }
    await page.click('.telo-dressup-chip:has-text("弯眼笑")');
    await page.waitForTimeout(320);
    const blushDisplay = await previewApe.locator('[data-ape-blush]').getAttribute('display');
    assert.notEqual(blushDisplay, 'none', 'Happy smile expression should show soft cheeks blush');
    await snap('06b-light-1440-members-dressup.png');
    await page.click('.telo-sub-nav-item:has-text("助手市场")');
    await page.waitForSelector('.telo-market-wrap', { timeout: 8000 });
    pass('Members dress-up interactive ape & zero headwear top clipping');

    // 6c. v0.16.0 Mira-inspired Member Config Page, capabilityPolicy persistence, reset preservation & 3 new market roles
    const marketText = await page.locator('.telo-market-wrap').innerText();
    assert.ok(marketText.includes('后台运转专家团'), 'Market teams must include 后台运转专家团');
    await page.click('button:has-text("单个助手")');
    await page.waitForSelector('.telo-single-grid', { timeout: 6000 });
    const singleText = await page.locator('.telo-single-grid').innerText();
    for (const roleName of ['人事行政', '情报员', '翻译']) {
      assert.ok(singleText.includes(roleName), `Market single bots must include ${roleName}`);
    }
    const railText = await page.locator('.telo-sub-rail').innerText();
    assert.ok(!railText.includes('人事行政'), 'Market-only hr-admin must not clutter default rail');

    // Open 产品研发 detail config page
    await page.locator('.telo-member-row:has-text("产品研发")').first().click();
    await page.waitForSelector('.telo-bot-config-mira', { timeout: 8000 });
    await page.waitForTimeout(260);
    assert.ok(await page.locator('.telo-bot-sessions-sec').isVisible(), 'Top 它的会话 strip must render');
    assert.ok(await page.locator('.telo-bot-hero-duty textarea').isVisible(), 'Single lightweight 职责 box must render');
    assert.ok(await page.locator('.telo-bot-two-col').isVisible(), '2-column layout must render');
    assert.ok(await page.locator('.telo-bot-notes-card').isVisible(), 'Unified 3-tab 笔记 card must render');

    // Add a 背景 note & change 未选技能 to disabled -> save -> reload bot -> verify persistence
    await page.click('.telo-notes-tab:has-text("背景")');
    await page.locator('.telo-notes-add-bar input').fill('代码主仓位于 D:/E2E/MyRepo，使用 pnpm');
    await page.click('.telo-notes-add-bar button:has-text("添加")');
    await page.waitForSelector('.telo-notes-item-text:has-text("D:/E2E/MyRepo")', { timeout: 6000 });

    const unselectedSelect = page.locator('select[aria-label="未选技能"]');
    await unselectedSelect.selectOption('disabled');
    await page.click('.telo-bot-topbar-actions button:has-text("保存")');
    await page.waitForTimeout(450);

    // Switch away and return to verify persistence
    await page.locator('.telo-member-row:has-text("Telo Bot")').first().click();
    await page.waitForTimeout(200);
    await page.locator('.telo-member-row:has-text("产品研发")').first().click();
    await page.waitForSelector('.telo-bot-config-mira', { timeout: 6000 });
    await page.waitForTimeout(260);
    assert.equal(await page.locator('select[aria-label="未选技能"]').inputValue(), 'disabled', 'capabilityPolicy must persist');

    // Capture Light 1440 top + scrolled bottom & Light 1920 screenshots
    await snap('06c-light-1440-bot-detail.png');
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = main.scrollHeight;
    });
    await page.waitForTimeout(220);
    await snap('06d-light-1440-bot-detail-bottom.png');
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = 0;
    });

    // Click 重置默认 -> capabilityPolicy resets to enabled while 背景 note survives!
    await page.click('.telo-bot-topbar-actions button:has-text("重置默认")');
    await page.waitForTimeout(450);
    assert.equal(await page.locator('select[aria-label="未选技能"]').inputValue(), 'enabled', 'Reset must restore 未选技能 default');
    await page.click('.telo-notes-tab:has-text("背景")');
    await page.waitForSelector('.telo-notes-item-text:has-text("D:/E2E/MyRepo")', { timeout: 6000 });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = 0;
    });
    await page.waitForTimeout(240);
    await snap('06e-light-1920-bot-detail.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    pass('v0.16.0 Member Config 2-col layout, capabilityPolicy persistence, reset preservation & market roles');

    // 7. True Dark Mode toggle + verification + screenshots across views
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('button[aria-label="切换至夜间暖炭模式"]');
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = 0;
    });
    await page.waitForTimeout(300);
    const themeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(themeAttr, 'dark', 'Theme toggle must set data-theme="dark"');

    // Dark Members (Bot Detail top + bottom + card bg check, then Market)
    await snap('07b-dark-1440-bot-detail.png');
    const darkBotCardBg = await page
      .locator('.telo-config-card')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(darkBotCardBg, 'rgb(255, 255, 255)', 'Bot config cards must not render raw white in dark mode');
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = main.scrollHeight;
    });
    await page.waitForTimeout(220);
    await snap('07c-dark-1440-bot-detail-bottom.png');
    await page.evaluate(() => {
      const main = document.querySelector('.telo-sub-main');
      if (main) main.scrollTop = 0;
    });

    // Dark Settings -> Skills & Local Scanner screenshots (v0.18.0 visual QA)
    await page.click('button[aria-label="设置"]');
    await page.waitForSelector('.settings-dialog', { timeout: 8000 });
    await page.click('.settings-nav-item:has-text("技能")');
    await page.waitForSelector('.wb-skills-panel .wb-skill-card', { timeout: 8000 });
    await page.waitForTimeout(220);
    await snap('07d-dark-1440-settings-skills.png');
    await page.click('.wb-skills-top-actions button:has-text("扫描本机技能")');
    await page.waitForSelector('div[role="dialog"][aria-label="扫描本机技能"]', { timeout: 6000 });
    await page.waitForTimeout(220);
    await snap('07e-dark-1440-skills-local-scan.png');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Responsive 1024 & 390 zero-overflow + hero card inner-bounds check on redesigned Bot Detail page
    for (const vp of [
      { width: 1024, height: 768, tag: '1024' },
      { width: 390, height: 844, tag: '390' }
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => {
        const main = document.querySelector('.telo-sub-main');
        if (main) main.scrollTop = 0;
      });
      await page.waitForTimeout(240);
      const ov = await page.evaluate(() => {
        const card = document.querySelector('.telo-bot-hero-card')?.getBoundingClientRect();
        const duty = document.querySelector('.telo-bot-duty-textarea')?.getBoundingClientRect();
        return {
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
          cardRight: card ? card.right : 0,
          dutyRight: duty ? duty.right : 0
        };
      });
      assert.ok(
        ov.sw <= ov.cw + 4,
        `Bot detail horizontal overflow at ${vp.width}x${vp.height}: sw=${ov.sw} > cw=${ov.cw}`
      );
      assert.ok(
        ov.dutyRight <= ov.cardRight + 2,
        `Bot detail duty box clipped past hero card at ${vp.width}x${vp.height}: dutyRight=${ov.dutyRight} > cardRight=${ov.cardRight}`
      );
      await snap(`07d-dark-${vp.tag}-bot-detail.png`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('.telo-sub-nav-item:has-text("助手市场")');
    await page.waitForSelector('.telo-market-wrap', { timeout: 6000 });
    await page.waitForTimeout(220);
    await snap('07-dark-1440-members.png');

    // Dark KB Card Grid + check card surface is NOT raw white
    await page.click('button[aria-label="知识库"]');
    await page.waitForSelector('.telo-kb-card', { timeout: 8000 });
    await page.waitForTimeout(250);
    const darkCardBg = await page
      .locator('.telo-kb-card')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(darkCardBg, 'rgb(255, 255, 255)', 'KB cards must not render raw white in dark mode');
    await snap('08-dark-1440-kb-grid.png');

    // Dark KB Detail
    await page.locator('.telo-kb-card').first().click();
    await page.waitForSelector('.telo-lib-table', { timeout: 8000 });
    await page.waitForTimeout(250);
    await snap('09-dark-1440-kb-detail.png');

    // Dark Settings -> Personal Memory
    await page.click('button[aria-label="设置"]');
    await page.waitForSelector('.settings-dialog', { timeout: 6000 });
    await page.click('.settings-nav-item:has-text("个人记忆")');
    await page.waitForTimeout(250);
    await snap('10-dark-1440-settings-memory.png');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Dark 1920x1080 KB Grid + Chat
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.click('button[aria-label="知识库"]');
    await page.waitForSelector('.telo-kb-card-grid', { timeout: 8000 });
    await page.waitForTimeout(200);
    await snap('11-dark-1920-kb-grid.png');

    // 8. Responsive overflow checks at 1024x768 & 390x844
    for (const vp of [
      { width: 1024, height: 768, tag: '1024' },
      { width: 390, height: 844, tag: '390' }
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth
      }));
      assert.ok(
        overflow.sw <= overflow.cw + 4,
        `Horizontal overflow at ${vp.width}x${vp.height}: scrollWidth=${overflow.sw} > clientWidth=${overflow.cw}`
      );
      await snap(`12-dark-${vp.tag}-kb-grid.png`);
    }
    pass('Dark Mode & responsive checks (1440 / 1920 / 1024 / 390)');

    // 8b. Deliverable files card (预览 / 下载 / 打开文件夹), inline clickable file links & MD icon badge
    await page.setViewportSize({ width: 1440, height: 900 });
    const delivMeta = await page.evaluate(async () => {
      const provRes = await fetch('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'E2E Mock Provider',
          baseUrl: 'mock://teachcub-local',
          apiKey: 'mock-key',
          models: ['mock-teachcub'],
          isDefault: true
        })
      }).then((r) => r.json());
      const projRes = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'E2E交付卡片验证项目', description: '验证正文链接与本轮产出卡片' })
      }).then((r) => r.json());
      const sessRes = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: projRes.project.id,
          title: 'E2E产出卡片测试',
          mode: 'agent',
          permission: 'accept-edits',
          model: 'mock-teachcub'
        })
      }).then((r) => r.json());
      const msgRes = await fetch(`/api/sessions/${sessRes.session.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '请帮我写入文件 交付卡片验收稿.md' })
      });
      await msgRes.text();
      return {
        providerId: provRes.provider?.id,
        projectId: projRes.project.id,
        sessionId: sessRes.session.id
      };
    });

    await page.reload({ waitUntil: 'networkidle' });
    await page.click('button[aria-label="会话"]');
    await page.waitForSelector('text=E2E产出卡片测试', { timeout: 10000 });
    await page.getByText('E2E产出卡片测试').first().click();
    await page.waitForSelector('.telo-deliverables-card', { timeout: 10000 });

    const cardText = await page.locator('.telo-deliverables-card').first().innerText();
    assert.ok(cardText.includes('本轮产出文件'), 'Deliverables card heading must render');
    assert.ok(cardText.includes('交付卡片验收稿.md'), 'Deliverables card must list produced file');
    const mdBadgeText = await page.locator('.telo-deliverables-card .telo-file-ico-md text').first().textContent();
    assert.equal(mdBadgeText, 'MD', 'Markdown icon badge must display MD');

    const dlHref = await page
      .locator('.telo-deliverable-row', { hasText: '交付卡片验收稿.md' })
      .locator('a[download]')
      .getAttribute('href');
    assert.ok(dlHref && dlHref.includes('/download'), 'Deliverable card download link must point to download API');

    // Click 预览 on deliverable card -> right sidebar opens & displays file content
    await page
      .locator('.telo-deliverable-row', { hasText: '交付卡片验收稿.md' })
      .getByRole('button', { name: '预览' })
      .click();
    await page.waitForSelector('aside.work-panel', { timeout: 8000 });
    await page.waitForTimeout(500);
    const panelText = await page.locator('aside.work-panel').innerText();
    assert.ok(panelText.includes('交付卡片验收稿'), 'Clicking deliverable preview must open file in right panel');

    // Click 打开文件夹 -> switches right panel back to project files list cleanly
    await page
      .locator('.telo-deliverable-row', { hasText: '交付卡片验收稿.md' })
      .getByRole('button', { name: '打开文件夹' })
      .click();
    await page.waitForTimeout(300);

    // Also verify inline clickable file chip if present in markdown body
    const inlineFileChipCount = await page.locator('.telo-rich-md .telo-tok-file').count();
    if (inlineFileChipCount > 0) {
      await page.locator('.telo-rich-md .telo-tok-file').first().click();
      await page.waitForTimeout(400);
    }

    // 8b. v0.17.1 Sidebar project-child rename, "移动到项目" submenu hover close & live project session auto-naming
    await page.setViewportSize({ width: 1440, height: 900 });
    const projRow = page.locator('.project-row-wrap', { hasText: 'E2E交付卡片验证项目' }).first();
    await projRow.hover();
    await projRow.locator('button[title="在此项目新建对话"]').click();
    const projectChildList = page.locator('.project-sessions-list[aria-label="E2E交付卡片验证项目 下的对话"]');
    const childRow = projectChildList.locator('.thread-item-wrap', { hasText: 'E2E交付卡片验证项目 对话' }).first();
    await childRow.waitFor({ state: 'visible', timeout: 8000 });

    // Bug 2 check: open context menu on project child -> hover 移动到项目 -> submenu opens -> hover 重命名 -> closes immediately
    await childRow.click({ button: 'right' });
    const ctxMenu = page.locator('.sb-ctx-menu').first();
    await ctxMenu.waitFor({ state: 'visible', timeout: 4000 });
    await ctxMenu.locator('.sb-ctx-sub-trigger-wrap').hover();
    await page.locator('.sb-ctx-submenu').waitFor({ state: 'visible', timeout: 4000 });
    await ctxMenu.getByRole('menuitem', { name: '重命名' }).hover();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.sb-ctx-submenu').count(), 0, 'Hovering sibling item must immediately close move submenu');
    // Hover trigger again then move cursor outside menu -> must close after short intent delay
    await ctxMenu.locator('.sb-ctx-sub-trigger-wrap').hover();
    await page.locator('.sb-ctx-submenu').waitFor({ state: 'visible', timeout: 4000 });
    await page.mouse.move(10, 10);
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.sb-ctx-submenu').count(), 0, 'Moving mouse away from move submenu must close it');

    // Bug 1 check: click 重命名 on project child session -> exactly 1 focused input stays open & commits typed title
    await ctxMenu.getByRole('menuitem', { name: '重命名' }).click();
    await page.waitForTimeout(120);
    assert.equal(
      await page.locator('.sidebar-inline-input').count(),
      1,
      'Project child rename must mount exactly ONE inline input (not duplicated across Recent and Project tree)'
    );
    const renameInput = page.locator('.sidebar-inline-input').first();
    const isFocused = await renameInput.evaluate((el) => document.activeElement === el);
    assert.equal(isFocused, true, 'Inline rename input must remain focused without immediate blur');
    await renameInput.fill('手工重命名验收标题');
    await renameInput.press('Enter');
    await projectChildList.locator('.thread-item-title', { hasText: '手工重命名验收标题' }).waitFor({
      state: 'visible',
      timeout: 6000
    });

    // Bug 3 check: create another project child session & send first message -> auto-names from default "<项目> 对话"
    await projRow.hover();
    await projRow.locator('button[title="在此项目新建对话"]').click();
    const autoChildRow = projectChildList.locator('.thread-item-wrap', { hasText: 'E2E交付卡片验证项目 对话' }).first();
    await autoChildRow.waitFor({ state: 'visible', timeout: 8000 });
    const chatInput = page.locator('textarea.composer-textarea').first();
    await chatInput.waitFor({ state: 'visible', timeout: 8000 });
    await chatInput.fill('请帮我制定人工智能专业课程建设路线图');
    await chatInput.press('Enter');
    await projectChildList
      .locator('.thread-item-title', { hasText: '制定人工智能专业课程' })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    const headerTitle = await page.locator('.crumb-title').first().innerText();
    assert.ok(
      headerTitle.includes('制定人工智能专业课程'),
      `Chat header breadcrumb must reflect auto-generated title live (got: ${headerTitle})`
    );
    pass('v0.17.1 project child rename, move-submenu hover close & live project session auto-naming');

    // Long-conversation left-edge Question Outline Navigation check (>= 2 user turns)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
    await chatInput.fill('请再补充实践教学学时与企业导师配置方案');
    await chatInput.press('Enter');
    await page.locator('.msg-row.user').nth(1).waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('.chat-outline-nav').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('.chat-outline-rail').hover();
    await page.locator('.chat-outline-popover').waitFor({ state: 'visible', timeout: 6000 });
    const outlineItemCount = await page.locator('.chat-outline-item').count();
    assert.ok(outlineItemCount >= 2, `Expected >= 2 outline items, got ${outlineItemCount}`);
    await snap('11-chat-outline-nav.png');
    await page.locator('.chat-outline-item').first().click();
    await page.waitForTimeout(200);
    pass('Long-conversation left-edge Question Outline Navigation (hover list & click jump)');

    if (delivMeta.providerId) {
      await page.evaluate(async (id) => {
        await fetch(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      }, delivMeta.providerId);
    }
    pass('Deliverable files card (preview/download/open-folder), inline file link & MD icon');

    // 9. Logout clears draft & returns to Auth screen cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('button[aria-label="消息"]');
    await page.waitForSelector('.telo-msg-composer textarea', { timeout: 8000 });
    await page.locator('.telo-msg-composer textarea').first().fill('logout-draft-must-clear');
    await page.click('button[aria-label="退出登录"]');
    await page.waitForSelector('input[type="password"]', { timeout: 10000 });
    pass('Logout cleanly returns to Auth screen');

    // 10. prefers-reduced-motion: reduce locks animation frames while still reflecting state changes
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(160);
    const reducedApe = page.locator('.auth-brand .telo-bot-avatar.is-interactive');
    const snap1 = await reducedApe.evaluate((host) => ({
      d: host.querySelector('[data-ape-eye-side="left"]')?.getAttribute('d') || '',
      body: host.querySelector('[data-ape-body]')?.getAttribute('transform') || ''
    }));
    await page.waitForTimeout(360);
    const snap2 = await reducedApe.evaluate((host) => ({
      d: host.querySelector('[data-ape-eye-side="left"]')?.getAttribute('d') || '',
      body: host.querySelector('[data-ape-body]')?.getAttribute('transform') || ''
    }));
    assert.deepEqual(snap2, snap1, 'Under prefers-reduced-motion: reduce, ape pose must stay frozen across frames');
    await page.focus('#auth-password');
    await page.waitForTimeout(160);
    const reducedSleepD = await reducedApe.locator('[data-ape-eye-side="left"]').getAttribute('d');
    assert.notEqual(reducedSleepD, snap1.d, 'Reduced motion must still update representative eye pose on state change');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    pass('prefers-reduced-motion static pose lock & state update');

    // Verify 0 console/page errors
    assert.equal(pageErrors.length, 0, `Page runtime errors: ${pageErrors.join(' | ')}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(' | ')}`);
    pass('Zero console/page runtime errors');

    console.log(`\n[E2E GATE PASS] ${results.length}/${results.length} checks passed.`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    try {
      serverProc.kill();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch {
      // ignore Windows SQLite handle release race on temp cleanup
    }
    try {
      fs.rmSync(fakeScanHome, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    } catch {
      // ignore
    }
    if (serverErrors.length > 0 && results.length === 0) {
      console.error('Server stderr:', serverErrors.join('\n'));
    }
  }
}

main().catch((err) => {
  console.error('\n[E2E GATE FAIL]', err);
  process.exit(1);
});
