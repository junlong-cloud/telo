/**
 * Telo Desktop Build Preparation Script (v0.17.0 — Fast Single-File Server Bundle + Sandbox Libs)
 *
 * 1. Renders official brand icon `apps/web/public/telo-logo.svg` into multi-size
 *    Windows `apps/desktop/build/icon.ico` + `apps/desktop/build/icon.png` (256x256).
 * 2. Bundles `apps/server/dist/index.js` + all production dependencies into a SINGLE
 *    `apps/server/dist/server-bundle.mjs` via `esbuild` (~3-4 MB, 1 file instead of
 *    12,600+ loose node_modules files!), cutting Windows NSIS install time from ~6 min to ~15s!
 * 3. Stages lean `apps/desktop/build-staging/telo-runtime/` and isolated `build-staging/app/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');
const buildDir = path.join(desktopDir, 'build');
const stagingRoot = path.join(desktopDir, 'build-staging', 'telo-runtime');

function buildPngIcoBuffer(pngBuffers) {
  const count = pngBuffers.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  const parts = [header];
  for (let i = 0; i < count; i++) {
    const { size, buf } = pngBuffers[i];
    const entryOff = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entryOff + 0);
    header.writeUInt8(size >= 256 ? 0 : size, entryOff + 1);
    header.writeUInt8(0, entryOff + 2);
    header.writeUInt8(0, entryOff + 3);
    header.writeUInt16LE(1, entryOff + 4);
    header.writeUInt16LE(32, entryOff + 6);
    header.writeUInt32LE(buf.length, entryOff + 8);
    header.writeUInt32LE(offset, entryOff + 12);
    parts.push(buf);
    offset += buf.length;
  }
  return Buffer.concat(parts);
}

async function generateBrandIcons() {
  fs.mkdirSync(buildDir, { recursive: true });
  const svgPath = path.join(repoRoot, 'apps', 'web', 'public', 'telo-logo.svg');
  if (!fs.existsSync(svgPath)) {
    throw new Error(`Brand SVG not found: ${svgPath}`);
  }
  const pngOut = path.join(buildDir, 'icon.png');
  const icoOut = path.join(buildDir, 'icon.ico');
  const forceRegen = process.argv.includes('--regen-icons');
  if (!forceRegen && fs.existsSync(pngOut) && fs.existsSync(icoOut)) {
    const svgMtime = fs.statSync(svgPath).mtimeMs;
    const pngStat = fs.statSync(pngOut);
    const icoStat = fs.statSync(icoOut);
    if (pngStat.size > 100 && icoStat.size > 100 && pngStat.mtimeMs >= svgMtime && icoStat.mtimeMs >= svgMtime) {
      console.log(
        `[prepare-build] Reusing up-to-date icon.png (${pngStat.size} B) and icon.ico (${icoStat.size} B)`
      );
      return;
    }
  }
  const svgMarkup = fs.readFileSync(svgPath, 'utf8');

  const require = createRequire(import.meta.url);
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    const globalPw = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'playwright');
    ({ chromium } = require(globalPw));
  }

  const sizes = [256, 128, 64, 48, 32, 16];
  const pngFrames = [];
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;">${svgMarkup.replace(
        /<svg\b/,
        '<svg style="width:100%;height:100%;display:block;"'
      )}</body></html>`,
      { waitUntil: 'load' }
    );
    for (const size of sizes) {
      await page.setViewportSize({ width: size, height: size });
      const buf = await page.screenshot({ type: 'png', omitBackground: true });
      pngFrames.push({ size, buf });
      if (size === 256) {
        fs.writeFileSync(path.join(buildDir, 'icon.png'), buf);
      }
    }
  } finally {
    await browser.close();
  }

  const icoBuffer = buildPngIcoBuffer(pngFrames);
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuffer);
  console.log(
    `[prepare-build] Generated icon.png (${pngFrames[0].buf.length} B) and multi-size icon.ico (${icoBuffer.length} B)`
  );
}

function copyDirClean(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Required build directory missing: ${src}`);
  }
  fs.cpSync(src, dst, { recursive: true, dereference: true });
}

function countFiles(dir) {
  let count = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFiles(full);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      count += 1;
      bytes += fs.statSync(full).size;
    }
  }
  return { count, bytes };
}

async function stageTeloRuntime() {
  if (fs.existsSync(stagingRoot)) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(stagingRoot, { recursive: true });

  fs.writeFileSync(
    path.join(stagingRoot, 'package.json'),
    JSON.stringify(
      {
        name: 'telo-desktop-runtime',
        version: '0.17.0',
        private: true,
        type: 'module'
      },
      null,
      2
    ),
    'utf8'
  );

  // 1. Bundle entire server + @teachcub/shared + all runtime npm dependencies into ONE single file!
  const require = createRequire(import.meta.url);
  const esbuild = require(path.join(repoRoot, 'node_modules', 'esbuild'));

  const serverEntrySrc = path.join(repoRoot, 'apps', 'server', 'dist', 'index.js');
  const serverBundleOut = path.join(stagingRoot, 'apps', 'server', 'dist', 'server-bundle.mjs');
  fs.mkdirSync(path.dirname(serverBundleOut), { recursive: true });

  await esbuild.build({
    entryPoints: [serverEntrySrc],
    outfile: serverBundleOut,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    sourcemap: false,
    external: ['node:*', 'playwright', 'playwright-core'],
    banner: {
      js: [
        "import { createRequire as __teloCreateRequire } from 'node:module';",
        "import { fileURLToPath as __teloFileURLToPath } from 'node:url';",
        "import __teloPath from 'node:path';",
        'const require = __teloCreateRequire(import.meta.url);',
        'const __filename = __teloFileURLToPath(import.meta.url);',
        'const __dirname = __teloPath.dirname(__filename);'
      ].join(' ')
    }
  });

  const bundleSizeMb = (fs.statSync(serverBundleOut).size / 1024 / 1024).toFixed(2);
  console.log(`[prepare-build] Bundled single-file server runtime: ${bundleSizeMb} MB -> ${serverBundleOut}`);

  // 1b. Bundle single-file offline Office helper libs (`xlsx`, `exceljs`, `docx`) into sandbox-libs/node_modules
  // so packaged desktop run_project_script can require() them 100% offline with zero global installs.
  const sandboxLibSpecs = [
    { name: 'xlsx', entry: path.join(repoRoot, 'node_modules', 'xlsx', 'xlsx.js') },
    { name: 'exceljs', entry: path.join(repoRoot, 'node_modules', 'exceljs', 'excel.js') },
    { name: 'docx', entry: path.join(repoRoot, 'node_modules', 'docx', 'dist', 'index.cjs') }
  ];
  for (const lib of sandboxLibSpecs) {
    const outDir = path.join(stagingRoot, 'sandbox-libs', 'node_modules', lib.name);
    fs.mkdirSync(outDir, { recursive: true });
    await esbuild.build({
      entryPoints: [lib.entry],
      outfile: path.join(outDir, 'index.js'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      minify: true,
      sourcemap: false
    });
    fs.writeFileSync(
      path.join(outDir, 'package.json'),
      JSON.stringify({ name: lib.name, main: 'index.js' }),
      'utf8'
    );
    const libMb = (fs.statSync(path.join(outDir, 'index.js')).size / 1024 / 1024).toFixed(2);
    console.log(`[prepare-build] Bundled offline sandbox ${lib.name} lib (${libMb} MB) -> ${outDir}`);
  }

  // 2. Copy compiled Web frontend & repo assets (templates, skills, role validators)
  copyDirClean(path.join(repoRoot, 'apps', 'web', 'dist'), path.join(stagingRoot, 'apps', 'web', 'dist'));
  const assetsSrc = path.join(repoRoot, 'assets');
  if (fs.existsSync(assetsSrc)) {
    copyDirClean(assetsSrc, path.join(stagingRoot, 'assets'));
  }

  const stats = countFiles(stagingRoot);
  console.log(
    `[prepare-build] Staged ultra-lean telo-runtime: ${stats.count} files (${(stats.bytes / 1024 / 1024).toFixed(1)} MB)`
  );

  // 3. Stage isolated non-workspace Electron app dir
  const appStageDir = path.join(desktopDir, 'build-staging', 'app');
  if (fs.existsSync(appStageDir)) {
    fs.rmSync(appStageDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(appStageDir, 'build'), { recursive: true });
  fs.copyFileSync(path.join(desktopDir, 'main.mjs'), path.join(appStageDir, 'main.mjs'));
  fs.copyFileSync(path.join(desktopDir, 'updater.mjs'), path.join(appStageDir, 'updater.mjs'));
  fs.copyFileSync(path.join(desktopDir, 'preload.cjs'), path.join(appStageDir, 'preload.cjs'));
  fs.copyFileSync(path.join(buildDir, 'icon.png'), path.join(appStageDir, 'build', 'icon.png'));
  fs.copyFileSync(path.join(buildDir, 'icon.ico'), path.join(appStageDir, 'build', 'icon.ico'));
  const desktopPkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(appStageDir, 'package.json'),
    JSON.stringify(
      {
        name: 'telo-desktop',
        version: desktopPkg.version || '0.17.0',
        private: true,
        type: 'module',
        main: 'main.mjs',
        description: 'Telo 桌面端（高校 AI 工作伙伴）',
        author: 'TeachCub / Telo'
      },
      null,
      2
    ),
    'utf8'
  );
  console.log(`[prepare-build] Staged isolated Electron app dir -> ${appStageDir}`);
}

async function main() {
  await generateBrandIcons();
  await stageTeloRuntime();
}

main().catch((err) => {
  console.error('[prepare-build] FAILED:', err);
  process.exit(1);
});
