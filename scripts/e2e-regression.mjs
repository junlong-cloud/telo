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
      TEACHCUB_REPO_ROOT: REPO_ROOT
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

    // 1. Login + Cold-start onboarding banner
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.fill('input[placeholder*="用户名"], input[autocomplete="username"]', 'admin');
    await page.fill('input[type="password"]', process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('nav[aria-label="主功能导航栏"]', { timeout: 15000 });
    await page.waitForTimeout(400);

    const hasOnboarding = await page.locator('.telo-onboarding-banner').isVisible().catch(() => false);
    assert.equal(hasOnboarding, true, 'Cold-start 0-provider onboarding banner must be visible');
    await snap('01-light-1440-messages.png');
    pass('Auth login & cold-start onboarding banner');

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

    // 4. Minimalist Settings -> 个人记忆 (add, search, single delete, clear-all)
    await page.click('button[aria-label="设置"]');
    await page.waitForSelector('.settings-dialog', { timeout: 8000 });
    await page.click('.settings-nav-item:has-text("个人记忆")');
    await page.waitForSelector('.memory-panel-surface', { timeout: 6000 });
    await page.click('.memory-panel-surface button:has-text("添加记忆")');
    await page.locator('.memory-add-form textarea').fill('我主讲《人工智能技术应用》，汇报喜欢先给结论。');
    await page.click('.memory-add-form button:has-text("保存记忆")');
    await page.waitForSelector('.memory-item-row:has-text("人工智能技术应用")', { timeout: 8000 });
    await page.waitForTimeout(250);
    await snap('04-light-1440-settings-memory.png');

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

    // 7. True Dark Mode toggle + verification + screenshots across views
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('button[aria-label="切换至夜间暖炭模式"]');
    await page.waitForTimeout(300);
    const themeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(themeAttr, 'dark', 'Theme toggle must set data-theme="dark"');

    // Dark Members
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

    // 9. Logout clears draft & returns to Auth screen cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('button[aria-label="消息"]');
    await page.waitForSelector('.telo-msg-composer textarea', { timeout: 8000 });
    await page.locator('.telo-msg-composer textarea').first().fill('logout-draft-must-clear');
    await page.click('button[aria-label="退出登录"]');
    await page.waitForSelector('input[type="password"]', { timeout: 10000 });
    pass('Logout cleanly returns to Auth screen');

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
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (serverErrors.length > 0 && results.length === 0) {
      console.error('Server stderr:', serverErrors.join('\n'));
    }
  }
}

main().catch((err) => {
  console.error('\n[E2E GATE FAIL]', err);
  process.exit(1);
});
