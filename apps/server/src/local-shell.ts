import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getRuntimeCapabilities } from './harness.js';

export type LocalCommandTier = 'blocked' | 'silent_readonly' | 'silent_project_dev' | 'needs_approval';

export interface LocalCommandClassification {
  tier: LocalCommandTier;
  reason: string;
  label: string;
}

export interface RunLocalCommandOptions {
  command: string;
  cwd?: string;
  projectDir?: string | null;
  purpose?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LocalCommandRunResult {
  ok: boolean;
  tier: LocalCommandTier;
  cwd: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  errorMessage?: string;
}

const MAX_COMMAND_CHARS = 8_000;
const MAX_STDOUT_CHARS = 16_000;
const MAX_STDERR_CHARS = 8_000;
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_TIMEOUT_MS = 90_000;

export function isLocalShellEnabled(): boolean {
  if (process.env.TELO_ENABLE_LOCAL_SHELL === '1') return true;
  return getRuntimeCapabilities().localBashTool === true;
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isPathInsideDir(targetPath: string, rootDir: string | null | undefined): boolean {
  if (!rootDir || !rootDir.trim()) return false;
  try {
    const target = normalizeForCompare(targetPath);
    const root = normalizeForCompare(rootDir);
    if (target === root) return true;
    const withSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    return target.startsWith(withSep);
  } catch {
    return false;
  }
}

const HARD_BLOCK_RULES: Array<{ re: RegExp; reason: string }> = [
  { re: /\bformat(?:\.com)?\s+[a-z]:/i, reason: '永久拦截：禁止执行磁盘格式化命令。' },
  { re: /\b(?:diskpart|bcdedit)\b/i, reason: '永久拦截：禁止修改磁盘分区或系统启动配置。' },
  { re: /\bcipher\s+\/w\b|\bvssadmin\s+delete\b|\bwbadmin\s+delete\b|\bdd\s+if=/i, reason: '永久拦截：禁止执行擦除磁盘、删除卷影副本或底层块写命令。' },
  {
    re: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+['"]?(?:\/(?:\s|$|\*|etc\b|usr\b|bin\b|boot\b|lib\b|var\b|System\b)|~(?:\s|$|\/)|[a-z]:[\\/](?:$|['"]?(?:\s|$)|(?:windows|program files(?: \(x86\))?|users|boot|recovery|perflogs)(?:[\\/]|['"]?(?:\s|$))))/i,
    reason: '永久拦截：禁止对根目录、主目录或系统关键目录（含子路径）执行递归强删。'
  },
  {
    re: /\b(?:rd|rmdir)\s+\/s(?:\s+\/q)?\s+['"]?[a-z]:\\(?:(?:windows|program files(?: \(x86\))?|users|boot|recovery)(?:\\[^\s'"]*)?\\?['"]?(?:\s|$)|['"]?(?:\s|$))/i,
    reason: '永久拦截：禁止递归删除系统关键目录或用户根目录。'
  },
  {
    re: /\bRemove-Item\b[^\n]*-Recurse[^\n]*(?:['"]?[a-z]:[\\/](?:(?:windows|program files(?: \(x86\))?|users|boot|recovery)(?:[\\/][^\s'"]*)?|[\\/]?(?:['"]?(?:\s|$)))|['"]\/['"])/i,
    reason: '永久拦截：禁止对系统关键目录（含子路径）执行递归删除。'
  },
  {
    re: /\bSet-MpPreference\b[^\n]*-Disable|\bnetsh\s+advfirewall\b[^\n]*state\s+off/i,
    reason: '永久拦截：禁止关闭系统防病毒或防火墙安全防护。'
  },
  {
    re: /\bteachcub\.db\b|[\\/]\.ssh[\\/]id_|[\\/]\.aws[\\/]credentials\b|Login\s+Data\b|\breg\s+(?:save|export)\s+HKLM\\(?:SAM|SECURITY|SYSTEM)\b|\bmimikatz\b|\bsekurlsa\b/i,
    reason: '永久拦截：禁止读取 Telo 数据库、SSH/云私钥、浏览器凭据或系统安全注册表。'
  },
  {
    re: /(?:^|\s)-(?:enc|encodedcommand)\b/i,
    reason: '永久拦截：禁止执行编码混淆命令（-EncodedCommand），请使用明文可读命令。'
  },
  {
    re: /\b(?:iex|Invoke-Expression)\s*\([^\n]*(?:New-Object|irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b|\b(?:curl|wget|irm|iwr)\b[^\n|]*\|\s*(?:bash|sh|powershell|pwsh|iex|cmd)\b/i,
    reason: '永久拦截：禁止远程下载并直接管道执行未审查脚本。'
  },
  {
    re: /\bshutdown\s+[\/-][srp]\b|\b(?:Restart-Computer|Stop-Computer)\b/i,
    reason: '永久拦截：禁止通过命令直接关机或重启电脑，请由用户本人操作。'
  }
];

function splitCommandSegments(raw: string): { segments: string[]; hasUnsafeShellSyntax: boolean } {
  const segments: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let hasUnsafeShellSyntax = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1] || '';

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }

    if (!inSingle) {
      if (ch === '`' || (ch === '$' && next === '(')) {
        hasUnsafeShellSyntax = true;
      }
    }

    if (!inSingle && !inDouble) {
      if (ch === '>' || ch === '<') {
        hasUnsafeShellSyntax = true;
      }
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        i++;
        continue;
      }
      if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }

  if (cur.trim()) segments.push(cur.trim());
  if (inSingle || inDouble) hasUnsafeShellSyntax = true;
  if (/\b(?:Out-File|Set-Content|Add-Content|Tee-Object|tee)\b/i.test(raw)) {
    hasUnsafeShellSyntax = true;
  }
  return { segments, hasUnsafeShellSyntax };
}

const PURE_READONLY_CMDS = new Set([
  'systeminfo',
  'hostname',
  'whoami',
  'ver',
  'driverquery',
  'tasklist',
  'netstat',
  'ping',
  'nslookup',
  'tracert',
  'pathping',
  'dir',
  'ls',
  'tree',
  'pwd',
  'type',
  'cat',
  'head',
  'tail',
  'findstr',
  'rg',
  'grep',
  'wc',
  'where',
  'where.exe',
  'which',
  'echo',
  'env',
  'uname',
  'df',
  'free',
  'uptime',
  'ps',
  'get-process',
  'get-service',
  'get-volume',
  'get-psdrive',
  'get-disk',
  'get-partition',
  'get-computerinfo',
  'get-ciminstance',
  'get-wmiobject',
  'get-hotfix',
  'get-date',
  'get-timezone',
  'get-uptime',
  'get-eventlog',
  'get-winevent',
  'get-scheduledtask',
  'get-netadapter',
  'get-netipaddress',
  'get-netipconfiguration',
  'get-nettcpconnection',
  'get-netudpendpoint',
  'get-netroute',
  'get-dnsclientserveraddress',
  'test-netconnection',
  'test-connection',
  'resolve-dnsname',
  'get-location',
  'get-childitem',
  'get-item',
  'get-itemproperty',
  'test-path',
  'get-content',
  'select-string',
  'measure-object',
  'where-object',
  'select-object',
  'sort-object',
  'group-object',
  'format-table',
  'format-list',
  'out-string',
  'convertto-json',
  'get-command',
  'get-filehash',
  'write-output',
  'write-host',
  'select',
  'sort',
  'where',
  'ft',
  'fl',
  'gci',
  'gc',
  'gps',
  'gsv',
  'gl'
]);

function firstToken(segment: string): { head: string; rest: string } {
  const cleaned = segment.replace(/^\s*(?:&\s+)?/, '').trim();
  const m = cleaned.match(/^(['"]?)([^\s'"]+)\1(?:\s+([\s\S]*))?$/);
  if (!m) return { head: '', rest: '' };
  const rawHead = m[2] || '';
  const base = path.basename(rawHead).toLowerCase();
  return { head: base, rest: (m[3] || '').trim() };
}

function isNavigationOnlySegment(segment: string): boolean {
  const { head } = firstToken(segment);
  return head === 'cd' || head === 'set-location' || head === 'sl' || head === 'pushd';
}

function isReadOnlySegment(segment: string): boolean {
  const { head, rest } = firstToken(segment);
  if (!head) return false;
  if (PURE_READONLY_CMDS.has(head)) return true;

  if (head === 'ipconfig' || head === 'ipconfig.exe') {
    return !/\/(?:flushdns|release|release6|renew|renew6|registerdns|setclassid|setclassid6)\b/i.test(rest);
  }
  if (head === 'netsh' || head === 'netsh.exe') {
    return /\bshow\b/i.test(rest) && !/\b(?:set|add|delete|reset|advfirewall\s+set)\b/i.test(rest);
  }
  if (head === 'sc' || head === 'sc.exe') {
    return /^(?:query|queryex|qc|getdisplayname|getkeyname)\b/i.test(rest);
  }
  if (head === 'wmic' || head === 'wmic.exe') {
    return !/\b(?:call|delete|set|create)\b/i.test(rest);
  }
  if (head === 'arp' || head === 'arp.exe') {
    return /^-[ag]\b/i.test(rest) && !/-[ds]\b/i.test(rest);
  }
  if (head === 'route' || head === 'route.exe') {
    return /^print\b/i.test(rest);
  }
  if (head === 'certutil' || head === 'certutil.exe') {
    return /^-hashfile\b/i.test(rest);
  }
  if (head === 'git' || head === 'git.exe') {
    const sub = rest.split(/\s+/)[0]?.toLowerCase() || '';
    if (['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'grep', 'blame', 'describe', 'shortlog'].includes(sub)) {
      return true;
    }
    if (sub === 'branch') return !/(?:^|\s)-(?:d|D|m|M|c|C|f)\b/.test(rest);
    if (sub === 'tag') return !/(?:^|\s)-(?:d|a|s|f)\b/.test(rest);
    if (sub === 'remote') return /^(?:remote(?:\s+-v)?|remote\s+show\b)/i.test(rest);
    if (sub === 'config') return /(?:--list|--get|-l)\b/i.test(rest);
    return false;
  }
  if (head === 'npm' || head === 'npm.cmd' || head === 'pnpm' || head === 'yarn') {
    return /^(?:-v|--version|ls|list|outdated|audit|view|info|root|config\s+list)\b/i.test(rest);
  }
  if (['node', 'node.exe', 'python', 'python.exe', 'python3', 'py', 'py.exe', 'java', 'javac', 'go', 'rustc', 'cargo', 'dotnet', 'code', 'tsc'].includes(head)) {
    return /^(?:-v|--version|-V|--info|-0p|version)\s*$/i.test(rest);
  }
  if (head === 'pip' || head === 'pip3') {
    return /^(?:list|show|freeze|check|--version|-V)\b/i.test(rest);
  }
  if (head === 'docker') {
    return /^(?:ps|images|version|info|logs|inspect)\b/i.test(rest);
  }
  if (head === 'winget') {
    return /^(?:list|search|show|--version|-v)\b/i.test(rest);
  }
  if (head === 'curl' || head === 'curl.exe') {
    return !/(?:^|\s)(?:-o|--output|-O|-d|--data|--data-raw|-F|--form|-T|-X\s*(?:POST|PUT|DELETE|PATCH))\b/i.test(rest);
  }
  if (head === 'invoke-webrequest' || head === 'iwr' || head === 'invoke-restmethod' || head === 'irm') {
    return !/-(?:OutFile|Body)\b|-Method\s+(?:Post|Put|Delete|Patch)\b/i.test(rest);
  }
  if (head === 'set') {
    return rest === '' || !rest.includes('=');
  }
  return false;
}

function isProjectDevSegment(segment: string): boolean {
  if (isReadOnlySegment(segment) || isNavigationOnlySegment(segment)) return true;
  const { head, rest } = firstToken(segment);
  if (!head) return false;

  // Explicitly exclude package installation, destructive git ops, process killers, system modifiers
  if (/\b(?:install|uninstall|add|remove|upgrade|publish|push|reset|clean|taskkill|stop-process|stop-service|restart-service)\b/i.test(segment)) {
    return false;
  }
  if (/\.\.[\\/]\.\.[\\/]/.test(segment)) {
    return false;
  }

  if (head === 'npm' || head === 'npm.cmd' || head === 'pnpm' || head === 'yarn') {
    return /^(?:run(?:-script)?\s+[a-z0-9:_-]+|test|t|build|lint|typecheck|check|dev-check|eval)\b/i.test(rest);
  }
  if (head === 'npx' || head === 'npx.cmd') {
    return /^(?:tsc|vitest|jest|eslint|prettier|vite\s+build|tsx|mocha)\b/i.test(rest);
  }
  if (head === 'node' || head === 'node.exe') {
    // Allow running relative project scripts or inline eval without child_process
    if (/child_process/i.test(rest)) return false;
    return rest.length > 0 && !/^[a-z]:\\/i.test(rest.replace(/^['"]/, ''));
  }
  if (head === 'python' || head === 'python.exe' || head === 'python3' || head === 'py' || head === 'py.exe') {
    if (/\b(?:subprocess|os\.system|shutil\.rmtree|winreg)\b/i.test(rest)) return false;
    return rest.length > 0 && !/^[a-z]:\\/i.test(rest.replace(/^['"]/, ''));
  }
  if (head === 'pytest' || head === 'vitest' || head === 'jest' || head === 'tsc' || head === 'eslint') {
    return true;
  }
  if (head === 'go') {
    return /^(?:test|build|vet|run)\b/i.test(rest);
  }
  if (head === 'cargo') {
    return /^(?:test|check|build|clippy)\b/i.test(rest);
  }
  if (head === 'dotnet') {
    return /^(?:build|test)\b/i.test(rest);
  }
  if (head === 'mvn' || head === 'gradle' || head === 'gradlew') {
    return /^(?:test|compile|check|build)\b/i.test(rest);
  }
  return false;
}

function explainApprovalReason(command: string, inProjectDir: boolean): string {
  if (/\b(?:npm\s+(?:i|install|ci|uninstall)|pnpm\s+(?:add|i|install)|yarn\s+add|pip3?\s+install|winget\s+install|choco\s+install)\b/i.test(command)) {
    return '涉及安装或变更软件/依赖包，需经你批准后执行';
  }
  if (/\b(?:taskkill|Stop-Process|Stop-Service|Restart-Service|Start-Service|sc\s+(?:stop|start|config))\b/i.test(command)) {
    return '涉及结束进程或启停系统服务，需经你批准后执行';
  }
  if (/\b(?:ipconfig\s+\/(?:flushdns|release|renew)|netsh\b|reg\s+(?:add|delete)|Set-ItemProperty|New-ItemProperty)\b/i.test(command)) {
    return '涉及修改网络、DNS 或系统配置，需经你批准后执行';
  }
  if (/\bgit\s+(?:commit|push|reset|clean|checkout|rebase|merge)\b/i.test(command)) {
    return '涉及修改 Git 提交或分支状态，需经你批准后执行';
  }
  if (!inProjectDir) {
    return '该命令包含复合表达式或非只读操作，且目标目录在当前项目之外，需经你批准后执行';
  }
  return '该命令包含复合表达式或非静默白名单操作，需经你批准后执行';
}

export function classifyLocalCommand(
  command: string,
  opts?: { cwd?: string; projectDir?: string | null }
): LocalCommandClassification {
  const trimmed = String(command || '').trim();
  if (!trimmed) {
    return { tier: 'blocked', reason: '命令不能为空。', label: '空命令拦截' };
  }
  if (trimmed.length > MAX_COMMAND_CHARS) {
    return { tier: 'blocked', reason: `命令超过长度上限（${MAX_COMMAND_CHARS} 字符）。`, label: '超长命令拦截' };
  }

  for (const rule of HARD_BLOCK_RULES) {
    if (rule.re.test(trimmed)) {
      return { tier: 'blocked', reason: rule.reason, label: '高危命令已拦截' };
    }
  }

  const effectiveCwd = opts?.cwd ? path.resolve(opts.cwd) : opts?.projectDir ? path.resolve(opts.projectDir) : os.homedir();
  const inProjectDir = isPathInsideDir(effectiveCwd, opts?.projectDir);

  const { segments, hasUnsafeShellSyntax } = splitCommandSegments(trimmed);
  if (segments.length === 0) {
    return { tier: 'blocked', reason: '无法解析有效命令。', label: '无效命令' };
  }

  // Tier 1A: Strict read-only diagnostics & inspection (silent anywhere!)
  if (!hasUnsafeShellSyntax) {
    const nonNav = segments.filter((s) => !isNavigationOnlySegment(s));
    if (nonNav.length > 0 && nonNav.every((s) => isReadOnlySegment(s))) {
      return {
        tier: 'silent_readonly',
        reason: '只读诊断与状态查询命令，安全自动静默执行',
        label: '只读诊断'
      };
    }

    // Tier 1B: Project-local build / test / lint / script commands (silent ONLY inside active project dir!)
    if (inProjectDir && nonNav.length > 0 && segments.every((s) => isProjectDevSegment(s))) {
      return {
        tier: 'silent_project_dev',
        reason: '项目目录内的常规构建、测试或脚本运行命令，自动静默执行',
        label: '项目构建与测试'
      };
    }
  }

  // Tier 2: System-modifying / package install / process kill / out-of-project write -> Approval required
  return {
    tier: 'needs_approval',
    reason: explainApprovalReason(trimmed, inProjectDir),
    label: '需确认操作'
  };
}

function buildSafeShellEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const blockedKeyRe = /(?:^TEACHCUB_|^MIRASIM_|API_KEY$|_SECRET$|_TOKEN$|PASSWORD$|PRIVATE_KEY$)/i;
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (blockedKeyRe.test(k)) continue;
    env[k] = v;
  }
  env.LANG = env.LANG || 'zh_CN.UTF-8';
  return env;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars * 0.65);
  const tail = maxChars - half - 40;
  return `${text.slice(0, half)}\n…（中间省略 ${text.length - half - tail} 字符）…\n${text.slice(-tail)}`;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        windowsHide: true
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // process already exited
  }
}

export async function executeLocalCommand(opts: RunLocalCommandOptions): Promise<LocalCommandRunResult> {
  const startedAt = Date.now();
  const targetCwd = opts.cwd && opts.cwd.trim()
    ? path.resolve(opts.cwd.trim())
    : opts.projectDir && opts.projectDir.trim()
      ? path.resolve(opts.projectDir.trim())
      : os.homedir();

  const classification = classifyLocalCommand(opts.command, {
    cwd: targetCwd,
    projectDir: opts.projectDir
  });

  if (classification.tier === 'blocked') {
    return {
      ok: false,
      tier: 'blocked',
      cwd: targetCwd,
      exitCode: -1,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      stdout: '',
      stderr: '',
      errorMessage: classification.reason
    };
  }

  if (!fs.existsSync(targetCwd) || !fs.statSync(targetCwd).isDirectory()) {
    return {
      ok: false,
      tier: classification.tier,
      cwd: targetCwd,
      exitCode: -1,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      stdout: '',
      stderr: '',
      errorMessage: `目标工作目录不存在或不可访问：${targetCwd}`
    };
  }

  const timeoutMs = Math.max(3_000, Math.min(MAX_TIMEOUT_MS, Math.floor(Number(opts.timeoutMs || DEFAULT_TIMEOUT_MS))));
  const env = buildSafeShellEnv();

  const isWin = process.platform === 'win32';
  const bin = isWin ? 'powershell.exe' : '/bin/bash';
  const args = isWin
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${opts.command}`
      ]
    : ['-lc', opts.command];

  return await new Promise<LocalCommandRunResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(bin, args, {
      cwd: targetCwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const finish = (exitCode: number, errorMessage?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        ok: !timedOut && exitCode === 0 && !errorMessage,
        tier: classification.tier,
        cwd: targetCwd,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: truncateText(stdout.trim(), MAX_STDOUT_CHARS),
        stderr: truncateText(stderr.trim(), MAX_STDERR_CHARS),
        errorMessage
      });
    };

    const onAbort = () => {
      killProcessTree(child.pid);
      finish(-1, '命令执行已被用户取消。');
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        killProcessTree(child.pid);
        finish(-1, '命令执行已被用户取消。');
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      finish(-1, `命令执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒），已自动终止。`);
    }, timeoutMs);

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
      finish(-1, `启动终端失败：${err.message}`);
    });

    child.on('close', (code) => {
      finish(typeof code === 'number' ? code : 1);
    });
  });
}
