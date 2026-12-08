/**
 * Telo Desktop In-App Auto-Updater Core (v0.11.2)
 *
 * Supports dual update channels with zero external dependencies:
 * 1. Local / LAN folder (e.g. C:\Users\<user>\Downloads\Telo-Updates or \\nas\telo-updates)
 * 2. Remote HTTP / HTTPS URL (e.g. https://telo.univ.edu.cn/releases)
 *
 * Reads `latest.json`, compares semver, downloads/copies the NSIS installer with
 * live byte progress + SHA-256 verification, and triggers clean in-place upgrade.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_GITHUB_UPDATE_SOURCE =
  'https://github.com/junlong-cloud/telo/releases/latest/download';

export function getDefaultUpdateSource() {
  return DEFAULT_GITHUB_UPDATE_SOURCE;
}

export function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => {
        const parsed = Number.parseInt(n, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(3, pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function isHttpSource(source) {
  return /^https?:\/\//i.test(String(source || '').trim());
}

export function validateUpdateSource(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (isHttpSource(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('更新地址格式无效，请填写有效的 http(s):// 地址或本机目录');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅支持 http:// 或 https:// 远程更新地址');
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('本地更新源必须是完整绝对路径（如 C:\\Users\\...\\Downloads\\Telo-Updates）或 http(s):// 地址');
  }
  return path.resolve(trimmed);
}

function sanitizeInstallerName(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed || path.basename(trimmed) !== trimmed) {
    throw new Error('更新清单中的安装包文件名不合法');
  }
  if (!/^[A-Za-z0-9._-]+\.exe$/i.test(trimmed)) {
    throw new Error('仅支持安全的 Windows .exe 安装包文件名');
  }
  return trimmed;
}

export function createDesktopUpdater({
  currentVersion,
  getConfig,
  saveConfig,
  stagingDir,
  onStateChange,
  launchInstaller
}) {
  let activeManifest = null;
  let state = {
    status: 'idle',
    currentVersion,
    latestVersion: null,
    releasedAt: null,
    notes: [],
    installerFile: null,
    sizeBytes: 0,
    sha256: null,
    downloadedBytes: 0,
    progressPercent: 0,
    downloadedPath: null,
    source: '',
    checkedAt: null,
    message: '',
    error: null
  };

  function emitState(patch) {
    state = { ...state, ...patch };
    try {
      onStateChange?.({ ...state });
    } catch {
      // ignore listener errors
    }
    return { ...state };
  }

  function resolveEffectiveSource() {
    const cfg = getConfig() || {};
    const raw = String(cfg.updateSource || '').trim();
    return raw || getDefaultUpdateSource();
  }

  function getUpdateConfig() {
    const cfg = getConfig() || {};
    return {
      updateSource: String(cfg.updateSource || '').trim(),
      effectiveSource: resolveEffectiveSource(),
      defaultUpdateSource: getDefaultUpdateSource(),
      autoCheckUpdates: cfg.autoCheckUpdates !== false
    };
  }

  function setUpdateConfig(patch) {
    const prev = getConfig() || {};
    const next = { ...prev };
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'updateSource')) {
      next.updateSource = validateUpdateSource(patch.updateSource);
    }
    if (patch && typeof patch.autoCheckUpdates === 'boolean') {
      next.autoCheckUpdates = patch.autoCheckUpdates;
    }
    saveConfig(next);
    return getUpdateConfig();
  }

  async function readManifestFromSource(source) {
    if (isHttpSource(source)) {
      const manifestUrl = source.endsWith('.json')
        ? source
        : `${source.replace(/\/+$/, '')}/latest.json`;
      const baseUrl = source.endsWith('.json')
        ? source.slice(0, source.lastIndexOf('/'))
        : source.replace(/\/+$/, '');
      const res = await fetch(manifestUrl, {
        headers: {
          'Cache-Control': 'no-cache',
          'User-Agent': 'Telo-Desktop-Updater'
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        throw new Error(`无法读取更新清单（HTTP ${res.status}）`);
      }
      const data = await res.json();
      return { manifest: data, baseUrl, isRemote: true };
    }

    const manifestPath = source.toLowerCase().endsWith('.json')
      ? source
      : path.join(source, 'latest.json');
    const baseDir = source.toLowerCase().endsWith('.json') ? path.dirname(source) : source;
    if (!fs.existsSync(manifestPath)) {
      return { manifest: null, baseDir, isRemote: false };
    }
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const data = JSON.parse(raw);
    return { manifest: data, baseDir, isRemote: false };
  }

  async function checkForUpdates() {
    if (state.status === 'downloading') {
      return { ...state };
    }
    const source = resolveEffectiveSource();
    emitState({
      status: 'checking',
      source,
      error: null,
      message: '正在检查新版本…'
    });

    try {
      const loaded = await readManifestFromSource(source);
      const checkedAt = new Date().toISOString();
      if (!loaded.manifest) {
        activeManifest = null;
        return emitState({
          status: 'up-to-date',
          latestVersion: currentVersion,
          releasedAt: null,
          notes: [],
          installerFile: null,
          sizeBytes: 0,
          sha256: null,
          downloadedPath: null,
          progressPercent: 0,
          downloadedBytes: 0,
          checkedAt,
          error: null,
          message: '当前已是最新版本（更新目录内暂无新版本清单）'
        });
      }

      const m = loaded.manifest;
      const latestVersion = String(m.version || '').trim();
      if (!latestVersion) {
        throw new Error('更新清单缺少 version 版本号字段');
      }
      const installerFile = sanitizeInstallerName(m.installerFile || `Telo-Setup-${latestVersion}.exe`);
      const notes = Array.isArray(m.notes)
        ? m.notes.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 12)
        : [];
      const sizeBytes = Number(m.sizeBytes || 0);
      const sha256 = typeof m.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(m.sha256.trim())
        ? m.sha256.trim().toLowerCase()
        : null;
      const releasedAt = typeof m.releasedAt === 'string' ? m.releasedAt : null;

      if (compareSemver(latestVersion, currentVersion) <= 0) {
        activeManifest = null;
        return emitState({
          status: 'up-to-date',
          latestVersion,
          releasedAt,
          notes,
          installerFile,
          sizeBytes,
          sha256,
          downloadedPath: null,
          progressPercent: 0,
          downloadedBytes: 0,
          checkedAt,
          error: null,
          message: `当前 v${currentVersion} 已是最新版本`
        });
      }

      // Build safe download source for this manifest
      let downloadSource;
      if (loaded.isRemote) {
        if (typeof m.downloadUrl === 'string' && isHttpSource(m.downloadUrl)) {
          downloadSource = m.downloadUrl.trim();
        } else {
          downloadSource = `${loaded.baseUrl}/${encodeURIComponent(installerFile)}`;
        }
      } else {
        const localFile = path.join(loaded.baseDir, installerFile);
        if (!fs.existsSync(localFile)) {
          throw new Error(`更新目录缺少安装包文件：${installerFile}`);
        }
        downloadSource = localFile;
      }

      activeManifest = {
        version: latestVersion,
        releasedAt,
        notes,
        installerFile,
        sizeBytes,
        sha256,
        isRemote: loaded.isRemote,
        downloadSource
      };

      return emitState({
        status: 'available',
        latestVersion,
        releasedAt,
        notes,
        installerFile,
        sizeBytes,
        sha256,
        downloadedBytes: 0,
        progressPercent: 0,
        downloadedPath: null,
        checkedAt,
        error: null,
        message: `发现新版本 v${latestVersion}`
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '检查更新失败';
      return emitState({
        status: 'error',
        checkedAt: new Date().toISOString(),
        error: msg,
        message: msg
      });
    }
  }

  async function downloadUpdate() {
    if (!activeManifest) {
      const checked = await checkForUpdates();
      if (checked.status !== 'available' || !activeManifest) {
        return checked;
      }
    }
    const m = activeManifest;
    fs.mkdirSync(stagingDir, { recursive: true });
    const finalPath = path.join(stagingDir, m.installerFile);
    const partPath = `${finalPath}.part`;

    emitState({
      status: 'downloading',
      downloadedBytes: 0,
      progressPercent: 0,
      downloadedPath: null,
      error: null,
      message: `正在获取 Telo v${m.version} 安装包…`
    });

    try {
      const hash = crypto.createHash('sha256');
      let totalBytes = m.sizeBytes || 0;
      let downloadedBytes = 0;
      let lastReportAt = 0;

      const reportProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastReportAt < 120) return;
        lastReportAt = now;
        const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
        emitState({
          status: 'downloading',
          sizeBytes: totalBytes || downloadedBytes,
          downloadedBytes,
          progressPercent: pct,
          message: `正在下载 v${m.version}（${pct}%）…`
        });
      };

      if (m.isRemote) {
        const res = await fetch(m.downloadSource, {
          headers: { 'User-Agent': 'Telo-Desktop-Updater' },
          redirect: 'follow',
          signal: AbortSignal.timeout(10 * 60 * 1000)
        });
        if (!res.ok || !res.body) {
          throw new Error(`下载更新失败（HTTP ${res.status}）`);
        }
        const cl = Number(res.headers.get('content-length') || 0);
        if (cl > 0) totalBytes = cl;
        const out = fs.createWriteStream(partPath);
        try {
          for await (const chunk of res.body) {
            const buf = Buffer.from(chunk);
            hash.update(buf);
            downloadedBytes += buf.length;
            if (!out.write(buf)) {
              await new Promise((r) => out.once('drain', r));
            }
            reportProgress();
          }
          await new Promise((resolve, reject) => {
            out.end((e) => (e ? reject(e) : resolve()));
          });
        } catch (err) {
          out.destroy();
          throw err;
        }
      } else {
        const stat = fs.statSync(m.downloadSource);
        totalBytes = stat.size;
        await new Promise((resolve, reject) => {
          const inp = fs.createReadStream(m.downloadSource, { highWaterMark: 1024 * 1024 });
          const out = fs.createWriteStream(partPath);
          inp.on('data', (chunk) => {
            hash.update(chunk);
            downloadedBytes += chunk.length;
            reportProgress();
          });
          inp.on('error', (e) => {
            out.destroy();
            reject(e);
          });
          out.on('error', (e) => {
            inp.destroy();
            reject(e);
          });
          out.on('finish', resolve);
          inp.pipe(out);
        });
      }

      const computedHash = hash.digest('hex').toLowerCase();
      if (m.sha256 && computedHash !== m.sha256) {
        try {
          fs.rmSync(partPath, { force: true });
        } catch {
          // ignore
        }
        throw new Error('安装包完整性校验失败（SHA-256 不匹配），已自动取消更新');
      }

      if (fs.existsSync(finalPath)) {
        fs.rmSync(finalPath, { force: true });
      }
      fs.renameSync(partPath, finalPath);

      return emitState({
        status: 'downloaded',
        sizeBytes: downloadedBytes,
        downloadedBytes,
        progressPercent: 100,
        downloadedPath: finalPath,
        error: null,
        message: `Telo v${m.version} 已准备就绪，点击「立即重启并升级」完成更新`
      });
    } catch (err) {
      try {
        if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : '下载更新失败';
      return emitState({
        status: 'error',
        error: msg,
        message: msg
      });
    }
  }

  async function installUpdate(options = {}) {
    const silent = options?.silent !== false;
    if (!state.downloadedPath || !fs.existsSync(state.downloadedPath)) {
      return { ok: false, error: '尚未下载可用的新版安装包，请先下载更新' };
    }
    emitState({
      status: 'installing',
      error: null,
      message: silent ? '正在退出当前版本并执行静默原地升级…' : '正在启动新版安装向导…'
    });
    try {
      await launchInstaller({
        installerPath: state.downloadedPath,
        version: state.latestVersion || '',
        silent
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动更新安装失败';
      emitState({
        status: 'error',
        error: msg,
        message: msg
      });
      return { ok: false, error: msg };
    }
  }

  return {
    getState: () => ({ ...state }),
    getUpdateConfig,
    setUpdateConfig,
    checkForUpdates,
    downloadUpdate,
    installUpdate
  };
}
