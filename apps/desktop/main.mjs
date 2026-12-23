/**
 * Telo Desktop Shell (v0.11.0) — Single-Codebase Dual-End Electron App
 *
 * - 本机私密模式（默认）：使用 Electron 内建 Node 24（含原生 node:sqlite）在本地空闲端口拉起同一份
 *   `apps/server/dist/index.js`，注入 `TELO_RUNTIME_TARGET=desktop` 与独立 `%APPDATA%\Telo\data` 数据目录，
 *   开箱即用本机文件夹直连、WPS/Office 一键打开、原生丝滑侧边栏浏览器与本地混合向量知识库。
 * - 校内协作模式：在设置中或通过环境变量 `TELO_REMOTE_SERVER_URL` 配置学校部署地址后，直接连接校内团队服务。
 * - 自动化验收模式：传入 `--smoke-test`（可选 `--smoke-report=<path>`）执行无头端到端健康与渲染校验并干净退出。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDesktopUpdater } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_VERSION = '0.18.2';
const SMOKE_TEST = process.argv.includes('--smoke-test');
const smokeReportArg = process.argv.find((a) => a.startsWith('--smoke-report='));
const SMOKE_REPORT_PATH = smokeReportArg ? smokeReportArg.slice('--smoke-report='.length) : '';

function findFreePort(startPort = 3180) {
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

const THEME_BG = {
  light: '#f8f6f2',
  dark: '#181613'
};

function resolveInitialTheme(desktopCfg, nativeTheme) {
  if (desktopCfg && desktopCfg.resolvedTheme === 'dark') return 'dark';
  if (desktopCfg && desktopCfg.resolvedTheme === 'light') return 'light';
  if (desktopCfg && desktopCfg.themeMode === 'dark') return 'dark';
  if (desktopCfg && desktopCfg.themeMode === 'system' && nativeTheme?.shouldUseDarkColors) {
    return 'dark';
  }
  return 'light';
}

function buildSplashDataUrl(theme) {
  const isDark = theme === 'dark';
  const bg = isDark ? '#181613' : '#f8f6f2';
  const fg = isDark ? '#f5f2eb' : '#1c1917';
  const muted = isDark ? '#a8a29e' : '#78716c';
  const accent = isDark ? '#d97706' : '#c26d1f';
  const track = isDark ? 'rgba(245,242,235,0.12)' : 'rgba(28,25,23,0.1)';
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><style>html,body{margin:0;height:100%;background:${bg};color:${fg};font-family:"Microsoft YaHei UI",system-ui,sans-serif;display:flex;align-items:center;justify-content:center;user-select:none;overflow:hidden}.box{display:flex;flex-direction:column;align-items:center;gap:14px}.ring{width:28px;height:28px;border-radius:999px;border:2.5px solid ${track};border-top-color:${accent};animation:s .75s linear infinite}@keyframes s{to{transform:rotate(360deg)}}.t{font-size:16px;font-weight:700;letter-spacing:.02em}.s{font-size:12px;color:${muted}}</style></head><body><div class="box"><div class="ring"></div><div class="t">Telo</div><div class="s">正在唤醒本地工作台…</div></div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function waitForServerHealth(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`, {
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(1200) : undefined
      });
      if (r.ok) {
        return await r.json();
      }
    } catch {
      // Wait for embedded server boot
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

function readDesktopConfig(configPath) {
  try {
    if (!fs.existsSync(configPath)) return {};
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDesktopConfig(configPath, next) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
}

function validateRemoteUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('服务器地址格式无效，请以 http:// 或 https:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的服务器地址');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

async function boot() {
  const bootStartMs = Date.now();
  const electron = await import('electron');
  const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, nativeTheme, shell } = electron;

  app.setName('Telo');
  if (process.platform === 'win32') {
    app.setAppUserModelId('cn.teachcub.telo');
  }

  let mainWindow = null;
  let tray = null;
  let isQuitting = false;
  let trayHintShown = false;
  let serverProc = null;
  let serverLogStream = null;
  let serverBootErrors = [];

  if (!SMOKE_TEST) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      app.quit();
      return;
    }
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }

  const runtimeRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'telo-runtime')
    : path.resolve(__dirname, '..', '..');

  const pngIconCandidates = [
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(__dirname, 'build', 'icon.png'),
    path.join(runtimeRoot, 'apps', 'desktop', 'build', 'icon.png')
  ];
  const icoIconCandidates = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(__dirname, 'build', 'icon.ico'),
    path.join(runtimeRoot, 'apps', 'desktop', 'build', 'icon.ico')
  ];
  const pngIconPath = pngIconCandidates.find((p) => p && fs.existsSync(p)) || '';
  const icoIconPath = icoIconCandidates.find((p) => p && fs.existsSync(p)) || '';
  // On Windows, prefer multi-size `.ico` (256/128/64/48/32/16) for crisp Taskbar & Window titlebar rendering
  const iconPath = process.platform === 'win32' ? icoIconPath || pngIconPath : pngIconPath || icoIconPath;

  await app.whenReady();

  const userDataDir = app.getPath('userData');
  const configPath = path.join(userDataDir, 'desktop-config.json');
  const desktopCfg = readDesktopConfig(configPath);
  const defaultDesktopDataDir = path.join(userDataDir, 'data');
  let configuredDesktopDataDir = '';
  if (!process.env.TEACHCUB_DATA_DIR) {
    try {
      const storageCfgPath = path.join(userDataDir, 'storage-path.json');
      if (fs.existsSync(storageCfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(storageCfgPath, 'utf8'));
        const candidate = typeof parsed?.dataDir === 'string' ? parsed.dataDir.trim() : '';
        if (candidate && path.isAbsolute(candidate)) {
          configuredDesktopDataDir = path.resolve(candidate);
        }
      }
    } catch {
      configuredDesktopDataDir = '';
    }
  }
  const dataDir = process.env.TEACHCUB_DATA_DIR
    ? path.resolve(process.env.TEACHCUB_DATA_DIR)
    : configuredDesktopDataDir || defaultDesktopDataDir;
  const existingInstallRedirected = Boolean(
    configuredDesktopDataDir &&
      path.resolve(configuredDesktopDataDir).toLowerCase() !== path.resolve(defaultDesktopDataDir).toLowerCase() &&
      fs.existsSync(path.join(defaultDesktopDataDir, 'teachcub.db'))
  );
  if (!existingInstallRedirected) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const envRemote = (process.env.TELO_REMOTE_SERVER_URL || '').trim();
  const configuredRemote = SMOKE_TEST
    ? ''
    : envRemote || String(desktopCfg.remoteServerUrl || '').trim();

  const initialTheme = resolveInitialTheme(desktopCfg, nativeTheme);
  let targetUrl = configuredRemote;
  let healthPayload = null;
  let serverHealthPromise = null;
  let serverReadyMs = 0;

  function stopEmbeddedServer() {
    if (serverProc && !serverProc.killed) {
      const pid = serverProc.pid;
      if (process.platform === 'win32' && pid) {
        try {
          execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
            windowsHide: true,
            stdio: 'ignore',
            timeout: 4000
          });
        } catch {
          try {
            serverProc.kill();
          } catch {
            // ignore
          }
        }
      } else {
        try {
          serverProc.kill('SIGTERM');
        } catch {
          try {
            serverProc.kill();
          } catch {
            // ignore
          }
        }
      }
      serverProc = null;
    }
    if (serverLogStream) {
      try {
        serverLogStream.end();
      } catch {
        // ignore
      }
      serverLogStream = null;
    }
  }

  if (!targetUrl) {
    const port = await findFreePort(SMOKE_TEST ? 3380 : 3180);
    targetUrl = `http://127.0.0.1:${port}`;
    const bundledEntry = path.join(runtimeRoot, 'apps', 'server', 'dist', 'server-bundle.mjs');
    const fallbackEntry = path.join(runtimeRoot, 'apps', 'server', 'dist', 'index.js');
    const serverEntry = fs.existsSync(bundledEntry) ? bundledEntry : fallbackEntry;

    if (!fs.existsSync(serverEntry)) {
      const msg = `未找到内置服务入口：${serverEntry}`;
      if (SMOKE_TEST) {
        if (SMOKE_REPORT_PATH) {
          fs.writeFileSync(SMOKE_REPORT_PATH, JSON.stringify({ ok: false, error: msg }, null, 2), 'utf8');
        }
        app.exit(1);
        return;
      }
      dialog.showErrorBox('Telo 启动失败', msg);
      app.quit();
      return;
    }

    try {
      const logDir = path.join(userDataDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const stream = fs.createWriteStream(path.join(logDir, 'server.log'), { flags: 'a' });
      stream.on('error', () => {
        if (serverLogStream === stream) serverLogStream = null;
      });
      serverLogStream = stream;
      serverLogStream.write(`\n--- Telo Desktop v${APP_VERSION} boot ${new Date().toISOString()} ---\n`);
    } catch {
      serverLogStream = null;
    }

    const childEnv = { ...process.env };
    delete childEnv.NODE_PATH;
    delete childEnv.NODE_OPTIONS;
    childEnv.ELECTRON_RUN_AS_NODE = '1';
    childEnv.HOST = '127.0.0.1';
    childEnv.PORT = String(port);
    childEnv.TELO_RUNTIME_TARGET = 'desktop';
    childEnv.TELO_ALLOW_LOCAL_MCP = '1';
    childEnv.TEACHCUB_REPO_ROOT = runtimeRoot;
    childEnv.TEACHCUB_DATA_DIR = dataDir;
    childEnv.TELO_DESKTOP_USER_DATA_DIR = userDataDir;
    if (existingInstallRedirected) {
      childEnv.TELO_EXISTING_INSTALL_REDIRECT = '1';
    }

    serverProc = spawn(process.execPath, [serverEntry], {
      cwd: runtimeRoot,
      env: childEnv,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    serverProc.stdout?.on('data', (chunk) => {
      serverLogStream?.write(chunk);
    });
    serverProc.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      serverLogStream?.write(chunk);
      if (serverBootErrors.length < 20) serverBootErrors.push(text.trim());
    });

    // Kick off health polling immediately so embedded server boots in parallel with window creation
    serverHealthPromise = waitForServerHealth(targetUrl, 25000).then((res) => {
      serverReadyMs = Date.now() - bootStartMs;
      return res;
    });
  }

  // ---- Secure Desktop IPC Handlers ----
  ipcMain.handle('telo:open-native-path', async (_ev, targetPath) => {
    try {
      const raw = typeof targetPath === 'string' ? targetPath.trim() : '';
      if (!raw || !path.isAbsolute(raw)) {
        return { ok: false, error: '仅支持打开有效的本机绝对路径' };
      }
      const resolved = path.resolve(raw);
      if (!fs.existsSync(resolved)) {
        return { ok: false, error: '目标文件或文件夹不存在' };
      }
      const errMsg = await shell.openPath(resolved);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '打开本机文件失败' };
    }
  });

  ipcMain.handle('telo:show-item-in-folder', async (_ev, targetPath) => {
    try {
      const raw = typeof targetPath === 'string' ? targetPath.trim() : '';
      if (!raw || !path.isAbsolute(raw)) return { ok: false, error: '路径无效' };
      const resolved = path.resolve(raw);
      if (!fs.existsSync(resolved)) return { ok: false, error: '文件不存在' };
      shell.showItemInFolder(resolved);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '定位文件夹失败' };
    }
  });

  ipcMain.handle('telo:pick-folder', async (_ev, defaultPath) => {
    const opts = {
      title: '选择要直连的本机文件夹',
      properties: ['openDirectory', 'createDirectory']
    };
    if (typeof defaultPath === 'string' && defaultPath.trim() && fs.existsSync(defaultPath.trim())) {
      opts.defaultPath = path.resolve(defaultPath.trim());
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true };
    }
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('telo:get-desktop-info', async () => {
    return {
      isDesktop: true,
      platform: process.platform,
      version: APP_VERSION,
      dataDir,
      remoteServerUrl: configuredRemote,
      mode: configuredRemote ? 'remote' : 'local',
      serverUrl: targetUrl
    };
  });

  ipcMain.handle('telo:set-remote-server-url', async (_ev, rawUrl) => {
    try {
      const validated = validateRemoteUrl(rawUrl);
      const nextCfg = { ...readDesktopConfig(configPath), remoteServerUrl: validated };
      writeDesktopConfig(configPath, nextCfg);
      if (!SMOKE_TEST) {
        setTimeout(() => {
          stopEmbeddedServer();
          app.relaunch();
          app.exit(0);
        }, 350);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '保存服务器地址失败' };
    }
  });

  ipcMain.handle('telo:open-data-dir', async () => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const errMsg = await shell.openPath(dataDir);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '打开数据目录失败' };
    }
  });

  ipcMain.handle('telo:open-browser-ext-dir', async () => {
    try {
      const extDir = path.join(runtimeRoot, 'assets', 'browser-extension');
      if (!fs.existsSync(extDir)) {
        return { ok: false, error: '未找到内置浏览器扩展目录' };
      }
      const errMsg = await shell.openPath(extDir);
      return errMsg ? { ok: false, error: errMsg } : { ok: true, path: extDir };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '打开浏览器扩展目录失败' };
    }
  });

  ipcMain.handle('telo:set-theme', async (_ev, payload) => {
    try {
      const resolved = payload?.resolvedTheme === 'dark' ? 'dark' : 'light';
      const themeMode =
        payload?.themeMode === 'dark' || payload?.themeMode === 'light' || payload?.themeMode === 'system'
          ? payload.themeMode
          : resolved;
      const nextCfg = {
        ...readDesktopConfig(configPath),
        resolvedTheme: resolved,
        themeMode
      };
      writeDesktopConfig(configPath, nextCfg);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(THEME_BG[resolved]);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '同步主题失败' };
    }
  });

  ipcMain.handle('telo:get-close-to-tray', async () => {
    const cfg = readDesktopConfig(configPath);
    return { closeToTray: cfg.closeToTray !== false };
  });

  ipcMain.handle('telo:set-close-to-tray', async (_ev, enabled) => {
    try {
      const nextVal = enabled !== false;
      const nextCfg = {
        ...readDesktopConfig(configPath),
        closeToTray: nextVal
      };
      writeDesktopConfig(configPath, nextCfg);
      return { ok: true, closeToTray: nextVal };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '保存托盘设置失败' };
    }
  });

  ipcMain.handle('telo:notify', async (_ev, payload) => {
    try {
      if (SMOKE_TEST || !Notification?.isSupported?.()) return { ok: false };
      const title = String(payload?.title || 'Telo 工作台').slice(0, 80);
      const body = String(payload?.body || '').slice(0, 180);
      const force = Boolean(payload?.force);
      const windowVisibleFocused = Boolean(
        mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()
      );
      if (windowVisibleFocused && !force) return { ok: false, skipped: 'focused' };

      const notif = new Notification({
        title,
        body,
        icon: pngIconPath || iconPath || undefined
      });
      notif.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('telo:notification-click', {
            channelId: payload?.channelId || null,
            sessionId: payload?.sessionId || null
          });
        }
      });
      notif.show();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  // ---- In-App Desktop Auto-Updater ----
  const updaterStagingDir = path.join(
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp') : os.tmpdir(),
    'Telo-Updater'
  );

  const updater = createDesktopUpdater({
    currentVersion: APP_VERSION,
    getConfig: () => readDesktopConfig(configPath),
    saveConfig: (next) => writeDesktopConfig(configPath, next),
    stagingDir: updaterStagingDir,
    onStateChange: (nextState) => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('telo:update-state', nextState);
        }
      } catch {
        // ignore if window already closed
      }
    },
    launchInstaller: async ({ installerPath, version, silent }) => {
      if (SMOKE_TEST) return;
      fs.mkdirSync(updaterStagingDir, { recursive: true });
      const escPs = (s) => String(s || '').replace(/'/g, "''");
      const escVbs = (s) => String(s || '').replace(/"/g, '""');
      const psScriptPath = path.join(updaterStagingDir, 'apply-telo-update.ps1');
      const vbsLauncherPath = path.join(updaterStagingDir, 'launch-telo-update.vbs');
      const logFilePath = path.join(updaterStagingDir, 'update.log');
      const relaunchExe = app.isPackaged ? process.execPath : '';
      const installDir = relaunchExe ? path.dirname(relaunchExe) : '';
      const targetVer = String(version || '').replace(/^v/i, '').trim();
      const runToken = `UPD_${Date.now()}_${process.pid}`;
      const scriptLines = [
        `$ErrorActionPreference = 'Continue'`,
        `$logFile = '${escPs(logFilePath)}'`,
        `function Write-UpdateLog([string]$msg) {`,
        `  try { Add-Content -Path $logFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8 } catch {}`,
        `}`,
        `Write-UpdateLog "${runToken} Starting Telo update -> v${escPs(targetVer)} (silent=${silent ? 'true' : 'false'}, triggerPid=${process.pid})"`,
        `$deadline = (Get-Date).AddSeconds(12)`,
        `while ((Get-Date) -lt $deadline) {`,
        `  $procs = @(Get-Process -Name 'Telo' -ErrorAction SilentlyContinue)`,
        `  if ($procs.Count -eq 0) { break }`,
        `  Start-Sleep -Milliseconds 300`,
        `}`,
        `$remaining = @(Get-Process -Name 'Telo' -ErrorAction SilentlyContinue)`,
        `if ($remaining.Count -gt 0) {`,
        `  Write-UpdateLog ("Force-stopping " + $remaining.Count + " lingering Telo process(es) to release file locks")`,
        `  $remaining | Stop-Process -Force -ErrorAction SilentlyContinue`,
        `  Start-Sleep -Milliseconds 1200`,
        `} else {`,
        `  Start-Sleep -Milliseconds 600`,
        `}`,
        `$installer = '${escPs(installerPath)}'`,
        `$relaunch = '${escPs(relaunchExe)}'`,
        `$installDir = '${escPs(installDir)}'`,
        `$targetVer = '${escPs(targetVer)}'`,
        ...(silent
          ? [
              `$nsisArgs = if ($installDir) { "/S /currentuser --updated /D=$installDir" } else { "/S /currentuser --updated" }`,
              `Write-UpdateLog "Launching silent NSIS installer: $installer $nsisArgs"`,
              `$p = Start-Process -FilePath $installer -ArgumentList $nsisArgs -PassThru -Wait`,
              `$exitCode = if ($p) { $p.ExitCode } else { -1 }`,
              `Write-UpdateLog "Silent installer exited with code=$exitCode"`,
              `Start-Sleep -Milliseconds 1000`,
              `$installedVer = ''`,
              `if ($relaunch -and (Test-Path $relaunch)) {`,
              `  try { $installedVer = [string](Get-Item $relaunch).VersionInfo.ProductVersion } catch {}`,
              `}`,
              `Write-UpdateLog "Post-install Telo.exe ProductVersion=$installedVer (expected=$targetVer)"`,
              `if ($exitCode -ne 0 -or ($targetVer -and $installedVer -and ($installedVer -ne $targetVer))) {`,
              `  Write-UpdateLog "Silent upgrade did not complete cleanly; falling back to interactive installer wizard"`,
              `  Start-Process -FilePath $installer`,
              `  exit 0`,
              `}`,
              `if ($relaunch -and (Test-Path $relaunch)) {`,
              `  Write-UpdateLog "Relaunching upgraded Telo: $relaunch"`,
              `  if ($installDir) { Start-Process -FilePath $relaunch -WorkingDirectory $installDir } else { Start-Process -FilePath $relaunch }`,
              `}`
            ]
          : [
              `Write-UpdateLog "Launching interactive installer wizard: $installer"`,
              `Start-Process -FilePath $installer`
            ])
      ];
      fs.writeFileSync(psScriptPath, `\uFEFF${scriptLines.join('\r\n')}\r\n`, 'utf8');

      // On Windows + Node 24 / Electron 40 (libuv), combining `detached: true` with `windowsHide: true`
      // on powershell.exe passes conflicting CreateProcess flags and kills PowerShell silently before line 1 runs!
      // Fix: launch via GUI-subsystem `wscript.exe` (UTF-16LE BOM for Unicode user paths, zero console flash)
      // with `windowsHide: false`, and verify the startup heartbeat token in update.log before exiting Telo.
      const waitForHeartbeat = async (timeoutMs) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          try {
            if (fs.existsSync(logFilePath) && fs.readFileSync(logFilePath, 'utf8').includes(runToken)) {
              return true;
            }
          } catch {
            // file may be mid-write
          }
          await new Promise((r) => setTimeout(r, 80));
        }
        return false;
      };

      const vbsBody = [
        `Set sh = CreateObject("WScript.Shell")`,
        `sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""${escVbs(psScriptPath)}""", 0, False`
      ].join('\r\n');
      fs.writeFileSync(vbsLauncherPath, Buffer.from(`\uFEFF${vbsBody}\r\n`, 'utf16le'));

      let started = false;
      try {
        const vbsChild = spawn('wscript.exe', ['//B', '//Nologo', vbsLauncherPath], {
          detached: true,
          windowsHide: false,
          stdio: 'ignore'
        });
        vbsChild.on('error', () => {});
        vbsChild.unref();
        started = await waitForHeartbeat(2400);
      } catch {
        started = false;
      }

      if (!started) {
        // Fallback 1 (e.g. if enterprise policy disables WScript): spawn powershell.exe with windowsHide: false
        try {
          const psChild = spawn(
            'powershell.exe',
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', psScriptPath],
            {
              detached: true,
              windowsHide: false,
              stdio: 'ignore'
            }
          );
          psChild.on('error', () => {});
          psChild.unref();
          started = await waitForHeartbeat(2400);
        } catch {
          started = false;
        }
      }

      if (!started) {
        // Fallback 2: open the interactive NSIS installer directly so the update never silently vanishes
        try {
          await shell.openPath(installerPath);
        } catch {
          // ignore
        }
      }

      setTimeout(() => {
        stopEmbeddedServer();
        if (tray) {
          try {
            tray.destroy();
          } catch {
            // ignore
          }
          tray = null;
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          try {
            mainWindow.destroy();
          } catch {
            // ignore
          }
        }
        app.exit(0);
      }, 250);
    }
  });

  ipcMain.handle('telo:get-update-state', async () => updater.getState());
  ipcMain.handle('telo:get-update-config', async () => updater.getUpdateConfig());
  ipcMain.handle('telo:set-update-config', async (_ev, patch) => {
    try {
      const config = updater.setUpdateConfig(patch || {});
      return { ok: true, config };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '保存更新设置失败' };
    }
  });
  ipcMain.handle('telo:check-updates', async () => updater.checkForUpdates());
  ipcMain.handle('telo:download-update', async () => updater.downloadUpdate());
  ipcMain.handle('telo:install-update', async (_ev, options) => updater.installUpdate(options || {}));

  // ---- Create Main BrowserWindow (in parallel with embedded server boot; zero dark-mode white flash) ----
  const savedBounds = desktopCfg.windowBounds || {};
  mainWindow = new BrowserWindow({
    width: typeof savedBounds.width === 'number' && savedBounds.width >= 1000 ? savedBounds.width : 1420,
    height: typeof savedBounds.height === 'number' && savedBounds.height >= 680 ? savedBounds.height : 880,
    minWidth: 1080,
    minHeight: 680,
    show: !SMOKE_TEST,
    title: 'Telo — 高校 AI 工作伙伴',
    backgroundColor: THEME_BG[initialTheme],
    autoHideMenuBar: true,
    icon: iconPath || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });

  if (!SMOKE_TEST && serverHealthPromise) {
    // Show instant theme-matched splash while embedded Node server finishes warming up
    void mainWindow.loadURL(buildSplashDataUrl(initialTheme)).catch(() => {});
  }

  mainWindow.setMenuBarVisibility(false);

  if (process.platform === 'win32' && iconPath) {
    try {
      mainWindow.setIcon(iconPath);
    } catch {
      // ignore icon set error
    }
    if (icoIconPath && typeof mainWindow.setAppDetails === 'function') {
      try {
        mainWindow.setAppDetails({
          appId: 'cn.teachcub.telo',
          appIconPath: icoIconPath,
          appIconIndex: 0,
          relaunchDisplayName: 'Telo',
          relaunchCommand: `"${process.execPath}"`
        });
      } catch {
        // ignore setAppDetails error
      }
    }
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', (ev) => {
    if (SMOKE_TEST || !mainWindow) return;
    try {
      const bounds = mainWindow.getBounds();
      const currentCfg = readDesktopConfig(configPath);
      const nextCfg = {
        ...currentCfg,
        windowBounds: { width: bounds.width, height: bounds.height }
      };
      writeDesktopConfig(configPath, nextCfg);

      const closeToTray = currentCfg.closeToTray !== false;
      if (!isQuitting && closeToTray && tray) {
        ev.preventDefault();
        mainWindow.hide();
        if (!trayHintShown && Notification?.isSupported?.()) {
          trayHintShown = true;
          try {
            const hint = new Notification({
              title: 'Telo 已收进系统托盘',
              body: '后台任务会继续执行，双击右下角托盘图标可随时回到工作台。',
              icon: pngIconPath || iconPath || undefined
            });
            hint.show();
          } catch {
            // ignore hint notification errors
          }
        }
      }
    } catch {
      // ignore window state write errors
    }
  });

  // Optional System Tray (skip in smoke-test mode)
  const trayIconSource = pngIconPath || iconPath;
  if (!SMOKE_TEST && trayIconSource) {
    try {
      const trayImg = nativeImage.createFromPath(trayIconSource).resize({ width: 16, height: 16 });
      tray = new Tray(trayImg);
      tray.setToolTip(`Telo v${APP_VERSION} — 高校 AI 工作伙伴`);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          {
            label: '打开 Telo 工作台',
            click: () => {
              if (mainWindow) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.show();
                mainWindow.focus();
              }
            }
          },
          {
            label: '打开本地数据目录',
            click: () => {
              void shell.openPath(dataDir);
            }
          },
          {
            label: '检查更新',
            click: () => {
              if (mainWindow) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.show();
                mainWindow.focus();
              }
              void updater.checkForUpdates();
            }
          },
          { type: 'separator' },
          {
            label: '退出 Telo',
            click: () => {
              isQuitting = true;
              app.quit();
            }
          }
        ])
      );
      tray.on('double-click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
    } catch {
      // Tray optional
    }
  }

  const rendererErrors = [];
  mainWindow.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 3) rendererErrors.push(message);
  });

  if (serverHealthPromise) {
    healthPayload = await serverHealthPromise;
    if (!healthPayload) {
      stopEmbeddedServer();
      const errDetail = serverBootErrors.filter(Boolean).join('\n').slice(0, 600);
      const msg = `Telo 内置服务端未能在 25 秒内就绪。\n${errDetail}`;
      if (SMOKE_TEST) {
        if (SMOKE_REPORT_PATH) {
          fs.writeFileSync(SMOKE_REPORT_PATH, JSON.stringify({ ok: false, error: msg }, null, 2), 'utf8');
        }
        app.exit(1);
        return;
      }
      dialog.showErrorBox('Telo 启动超时', msg);
      app.quit();
      return;
    }
  }

  await mainWindow.loadURL(targetUrl);
  const totalBootMs = Date.now() - bootStartMs;

  if (!SMOKE_TEST && updater.getUpdateConfig().autoCheckUpdates) {
    setTimeout(() => {
      void updater.checkForUpdates();
    }, 4500);
  }

  if (SMOKE_TEST) {
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const check = await mainWindow.webContents.executeJavaScript(`(async () => {
        const bridge = window.teloDesktop;
        const info = bridge ? await bridge.getDesktopInfo() : null;
        return {
          title: document.title,
          hasRoot: Boolean(document.getElementById('root')?.innerHTML?.length),
          bodySnippet: (document.body?.innerText || '').trim().slice(0, 120),
          isDesktopBridge: Boolean(bridge?.isDesktop),
          bridgeVersion: bridge?.version || '',
          info
        };
      })()`);

      const report = {
        ok:
          Boolean(healthPayload?.ok) &&
          healthPayload?.version === APP_VERSION &&
          healthPayload?.runtimeTarget === 'desktop' &&
          Boolean(healthPayload?.capabilities?.localFolderMount) &&
          Boolean(healthPayload?.capabilities?.nativeOfficeOpen) &&
          Boolean(check?.isDesktopBridge) &&
          Boolean(check?.hasRoot) &&
          rendererErrors.length === 0,
        packaged: app.isPackaged,
        appVersion: APP_VERSION,
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node,
        targetUrl,
        dataDir,
        initialTheme,
        bootMetrics: {
          serverReadyMs,
          totalBootMs
        },
        health: healthPayload,
        renderer: check,
        rendererErrors
      };
      if (SMOKE_REPORT_PATH) {
        fs.mkdirSync(path.dirname(SMOKE_REPORT_PATH), { recursive: true });
        fs.writeFileSync(SMOKE_REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
      } else {
        console.log(JSON.stringify(report, null, 2));
      }
      stopEmbeddedServer();
      app.exit(report.ok ? 0 : 1);
      return;
    } catch (err) {
      const failReport = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        rendererErrors
      };
      if (SMOKE_REPORT_PATH) {
        fs.writeFileSync(SMOKE_REPORT_PATH, JSON.stringify(failReport, null, 2), 'utf8');
      }
      stopEmbeddedServer();
      app.exit(1);
      return;
    }
  }

  app.on('window-all-closed', () => {
    const closeToTray = readDesktopConfig(configPath).closeToTray !== false;
    if (SMOKE_TEST || isQuitting || !closeToTray || !tray) {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopEmbeddedServer();
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}

void boot();
