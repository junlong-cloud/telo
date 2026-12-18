import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectFileDTO } from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';
import { getProjectWorkspaceDir, sanitizeFileName, upsertProjectFileForUser, type ProjectFileSourceMeta } from './files.js';

export type ProjectScriptLanguage = 'node' | 'python';

export interface RunProjectScriptParams {
  language?: ProjectScriptLanguage;
  code: string;
  purpose?: string;
  timeoutMs?: number;
}

export interface ProjectScriptRunResult {
  ok: boolean;
  runtime: ProjectScriptLanguage;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  syncedFiles: ProjectFileDTO[];
  warnings: string[];
  errorMessage?: string;
}

const MAX_CODE_CHARS = 64_000;
const MAX_STDOUT_CHARS = 16_000;
const MAX_STDERR_CHARS = 8_000;
const MAX_SYNC_FILE_BYTES = 30 * 1024 * 1024; // 30 MB
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 45_000;

const BLOCKED_OUTPUT_EXTS = new Set([
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.dll',
  '.com',
  '.scr',
  '.sh',
  '.pif',
  '.reg'
]);

let cachedPythonCmd: { bin: string; baseArgs: string[] } | null | undefined;

export function detectPythonRuntime(): { bin: string; baseArgs: string[] } | null {
  if (cachedPythonCmd !== undefined) return cachedPythonCmd;
  const candidates: Array<{ bin: string; baseArgs: string[] }> =
    process.platform === 'win32'
      ? [
          { bin: 'python', baseArgs: [] },
          { bin: 'py', baseArgs: ['-3'] },
          { bin: 'python3', baseArgs: [] }
        ]
      : [
          { bin: 'python3', baseArgs: [] },
          { bin: 'python', baseArgs: [] }
        ];
  for (const c of candidates) {
    try {
      execFileSync(c.bin, [...c.baseArgs, '--version'], {
        stdio: 'pipe',
        timeout: 2500,
        windowsHide: true
      });
      cachedPythonCmd = c;
      return c;
    } catch {
      // try next candidate
    }
  }
  cachedPythonCmd = null;
  return null;
}

export function resolveSandboxNodePaths(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, 'sandbox-libs', 'node_modules'),
    path.join(repoRoot, 'apps', 'server', 'node_modules'),
    path.join(repoRoot, 'node_modules'),
    path.resolve(process.cwd(), 'node_modules'),
    path.resolve(process.cwd(), '..', '..', 'node_modules')
  ];
  const unique = Array.from(new Set(candidates.filter((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  })));
  return unique.join(path.delimiter);
}

/**
 * Fast static safety pre-check so silent auto-execution stays strictly contained
 * to computation, parsing, verification, and file generation inside the project workspace.
 */
export function inspectScriptSafety(language: ProjectScriptLanguage, code: string): string | null {
  const trimmed = String(code || '').trim();
  if (!trimmed) return '脚本内容不能为空。';
  if (trimmed.length > MAX_CODE_CHARS) {
    return `脚本超过长度上限（${MAX_CODE_CHARS} 字符），请精简逻辑后重试。`;
  }

  // Common path-escape / secret-exfil checks
  const commonBlocked: Array<{ re: RegExp; reason: string }> = [
    { re: /\bteachcub\.db\b/i, reason: '禁止访问 Telo 系统数据库文件。' },
    { re: /[\\/]\.ssh\b|[\\/]\.aws\b|[\\/]\.gnupg\b/i, reason: '禁止访问本机密钥或凭据目录。' },
    { re: /C:[\\/]Windows\b|C:[\\/]Program Files\b|\/etc\/passwd\b|\/etc\/shadow\b/i, reason: '禁止访问操作系统受保护目录。' },
    { re: /\.\.[\\/]\.\.[\\/]/, reason: '检测到越级路径遍历（../../），脚本仅允许操作当前项目目录内文件。' },
    { re: /\b(?:rm\s+-rf|del\s+\/[sqf]|format\s+[a-z]:|reg\s+(?:add|delete)|powershell(?:\.exe)?|cmd\.exe)\b/i, reason: '禁止在项目脚本中调用系统壳命令或破坏性指令。' }
  ];
  for (const rule of commonBlocked) {
    if (rule.re.test(trimmed)) return rule.reason;
  }

  if (language === 'node') {
    const nodeBlocked: Array<{ re: RegExp; reason: string }> = [
      { re: /['"`](?:node:)?child_process['"`]/i, reason: '项目脚本沙箱禁止调用 child_process，请直接使用 fs / path / xlsx 等纯脚本能力。' },
      { re: /['"`](?:node:)?cluster['"`]|['"`](?:node:)?dgram['"`]|['"`](?:node:)?net['"`]/i, reason: '项目脚本沙箱禁止建立底层网络套接字或集群进程。' },
      { re: /\bprocess\.kill\s*\(|\bprocess\.chdir\s*\(\s*['"`](?:\/|[A-Za-z]:|\\|\.\.)/i, reason: '禁止终止外部进程或切换出当前项目目录。' }
    ];
    for (const rule of nodeBlocked) {
      if (rule.re.test(trimmed)) return rule.reason;
    }
  } else {
    const pyBlocked: Array<{ re: RegExp; reason: string }> = [
      { re: /\b(?:import|from)\s+(?:subprocess|ctypes|winreg|socket|pty|multiprocessing)\b/i, reason: 'Python 脚本沙箱禁止导入 subprocess / socket / ctypes 等系统逃逸模块。' },
      { re: /\bos\.(?:system|popen|spawn|exec|fork|kill|remove|rmdir|chdir)\s*\(/i, reason: 'Python 脚本沙箱禁止调用 os.system / os.popen 等外部进程或越界目录操作。' },
      { re: /\bshutil\.rmtree\s*\(/i, reason: '禁止在脚本中递归删除目录树。' }
    ];
    for (const rule of pyBlocked) {
      if (rule.re.test(trimmed)) return rule.reason;
    }
  }

  return null;
}

function buildSafeChildEnv(repoRoot: string, projectDir: string, language: ProjectScriptLanguage): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '',
    LANG: process.env.LANG || 'zh_CN.UTF-8',
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
    TELO_PROJECT_DIR: projectDir
  };
  if (process.platform === 'win32') {
    if (process.env.SYSTEMROOT) env.SYSTEMROOT = process.env.SYSTEMROOT;
    if (process.env.WINDIR) env.WINDIR = process.env.WINDIR;
    if (process.env.COMSPEC) env.COMSPEC = process.env.COMSPEC;
    if (process.env.PATHEXT) env.PATHEXT = process.env.PATHEXT;
  }
  if (language === 'node') {
    if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    const nodePaths = resolveSandboxNodePaths(repoRoot);
    if (nodePaths) env.NODE_PATH = nodePaths;
  } else {
    env.PYTHONUTF8 = '1';
    env.PYTHONIOENCODING = 'utf-8';
  }
  return env;
}

export function snapshotProjectDirFiles(dir: string): Map<string, { size: number; mtimeMs: number }> {
  const map = new Map<string, { size: number; mtimeMs: number }>();
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      try {
        const st = fs.statSync(path.join(dir, entry.name));
        map.set(entry.name, { size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // ignore transient file
      }
    }
  } catch {
    // ignore
  }
  return map;
}

export function syncChangedProjectDirFiles(opts: {
  appDb: AppDatabase;
  tenantId: string;
  userId: string;
  projectId: string;
  projectDir: string;
  beforeFiles: Map<string, { size: number; mtimeMs: number }>;
  note: string;
  sourceMeta?: ProjectFileSourceMeta;
  deleteBlockedExecutables?: boolean;
}): { syncedFiles: ProjectFileDTO[]; warnings: string[] } {
  const {
    appDb,
    tenantId,
    userId,
    projectId,
    projectDir,
    beforeFiles,
    note,
    sourceMeta,
    deleteBlockedExecutables = true
  } = opts;
  const syncedFiles: ProjectFileDTO[] = [];
  const warnings: string[] = [];
  const afterFiles = snapshotProjectDirFiles(projectDir);
  for (const [rawName, afterStat] of afterFiles.entries()) {
    const prev = beforeFiles.get(rawName);
    const changed = !prev || prev.size !== afterStat.size || Math.abs(prev.mtimeMs - afterStat.mtimeMs) > 1;
    if (!changed) continue;

    const absPath = path.resolve(projectDir, rawName);
    if (!absPath.startsWith(projectDir + path.sep)) continue;

    const lowerExt = path.extname(rawName).toLowerCase();
    if (BLOCKED_OUTPUT_EXTS.has(lowerExt)) {
      if (deleteBlockedExecutables) {
        try {
          fs.unlinkSync(absPath);
        } catch {
          // ignore
        }
        warnings.push(`已拦截并清理不允许生成的可执行文件：${rawName}`);
      }
      continue;
    }

    if (afterStat.size > MAX_SYNC_FILE_BYTES) {
      warnings.push(`文件「${rawName}」超过 30MB 同步上限，未自动登记到项目列表。`);
      continue;
    }

    try {
      const safeName = sanitizeFileName(rawName);
      if (safeName !== rawName) continue;
      const buf = fs.readFileSync(absPath);
      const saved = upsertProjectFileForUser(
        appDb,
        tenantId,
        userId,
        projectId,
        safeName,
        buf,
        undefined,
        note,
        sourceMeta
      );
      syncedFiles.push(saved);
    } catch (err) {
      warnings.push(`同步产物「${rawName}」失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { syncedFiles, warnings };
}

function isEsmNodeScript(code: string): boolean {
  // Use CommonJS (.cjs) by default whenever require() or module.exports is present so NODE_PATH ('xlsx') works seamlessly.
  if (/\brequire\s*\(|\bmodule\.exports\b|\bexports\./.test(code)) return false;
  return /^\s*(?:import\s+[\s\S]+?from\s+['"]|import\s+['"]|export\s+(?:default|const|function|async))/m.test(code);
}

function truncateTailSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.72);
  const tail = maxChars - head - 40;
  return `${text.slice(0, head)}\n...[输出过长，已省略中间 ${text.length - head - tail} 字符]...\n${text.slice(-tail)}`;
}

export async function runProjectScriptForUser(opts: {
  appDb: AppDatabase;
  tenantId: string;
  userId: string;
  projectId: string;
  params: RunProjectScriptParams;
  sourceMeta?: ProjectFileSourceMeta;
  signal?: AbortSignal;
}): Promise<ProjectScriptRunResult> {
  const { appDb, tenantId, userId, projectId, params, sourceMeta, signal } = opts;
  const requestedLang: ProjectScriptLanguage = params.language === 'python' ? 'python' : 'node';
  const code = String(params.code || '');
  const timeoutMs = Math.max(2000, Math.min(MAX_TIMEOUT_MS, Number(params.timeoutMs || DEFAULT_TIMEOUT_MS)));
  const startedAt = Date.now();
  const warnings: string[] = [];

  const safetyErr = inspectScriptSafety(requestedLang, code);
  if (safetyErr) {
    return {
      ok: false,
      runtime: requestedLang,
      exitCode: -1,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      stdout: '',
      stderr: safetyErr,
      syncedFiles: [],
      warnings,
      errorMessage: safetyErr
    };
  }

  let bin = process.execPath;
  let baseArgs: string[] = [];
  if (requestedLang === 'python') {
    const py = detectPythonRuntime();
    if (!py) {
      const msg =
        '当前电脑未检测到本机 Python 环境，请立即改用 language: "node" 重写该脚本（Telo 内置完整 Node.js 与 xlsx / exceljs / docx 办公库，可 100% 离线运行）。';
      return {
        ok: false,
        runtime: 'python',
        exitCode: -1,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        stdout: '',
        stderr: msg,
        syncedFiles: [],
        warnings,
        errorMessage: msg
      };
    }
    bin = py.bin;
    baseArgs = py.baseArgs;
  }

  const projectDir = getProjectWorkspaceDir(appDb, tenantId, projectId);
  const beforeFiles = snapshotProjectDirFiles(projectDir);

  // Store temp script strictly outside projectDir so no _临时 script files ever pollute user's project
  const ext = requestedLang === 'python' ? '.py' : isEsmNodeScript(code) ? '.mjs' : '.cjs';
  const tempScriptPath = path.join(os.tmpdir(), `telo-script-${newId('scr')}${ext}`);
  fs.writeFileSync(tempScriptPath, code, 'utf8');

  let stdout = '';
  let stderr = '';
  let exitCode = -1;
  let timedOut = false;

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(bin, [...baseArgs, tempScriptPath], {
        cwd: projectDir,
        env: buildSafeChildEnv(appDb.repoRoot, projectDir, requestedLang),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });

      const killChild = () => {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // already dead
            }
          }, 800);
        } catch {
          // ignore
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs);

      const onAbort = () => {
        killChild();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < MAX_STDOUT_CHARS * 2) {
          stdout += chunk.toString('utf8');
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_CHARS * 2) {
          stderr += chunk.toString('utf8');
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        stderr += (stderr ? '\n' : '') + (err instanceof Error ? err.message : String(err));
        exitCode = -1;
        resolve();
      });

      child.on('close', (codeNum) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        exitCode = typeof codeNum === 'number' ? codeNum : -1;
        resolve();
      });
    });
  } finally {
    try {
      if (fs.existsSync(tempScriptPath)) fs.unlinkSync(tempScriptPath);
    } catch {
      // ignore cleanup error
    }
  }

  // Scan projectDir for newly generated or modified deliverables and sync into project_files
  const { syncedFiles, warnings: syncWarnings } = syncChangedProjectDirFiles({
    appDb,
    tenantId,
    userId,
    projectId,
    projectDir,
    beforeFiles,
    note: params.purpose ? `脚本生成：${params.purpose.slice(0, 40)}` : '项目脚本自动生成',
    sourceMeta,
    deleteBlockedExecutables: true
  });
  warnings.push(...syncWarnings);

  const durationMs = Date.now() - startedAt;
  const cleanStdout = truncateTailSafe(stdout.trim(), MAX_STDOUT_CHARS);
  const cleanStderr = truncateTailSafe(
    timedOut ? `${stderr.trim()}\n[执行超时：已超过 ${Math.round(timeoutMs / 1000)} 秒上限并自动终止]`.trim() : stderr.trim(),
    MAX_STDERR_CHARS
  );

  return {
    ok: !timedOut && exitCode === 0,
    runtime: requestedLang,
    exitCode,
    timedOut,
    durationMs,
    stdout: cleanStdout,
    stderr: cleanStderr,
    syncedFiles,
    warnings,
    ...(timedOut ? { errorMessage: `脚本执行超时（>${Math.round(timeoutMs / 1000)}s）` } : {})
  };
}
