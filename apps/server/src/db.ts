import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UserSettingsDTO } from '@teachcub/shared';
import { hashPassword, newId, SecretBox, verifyPassword } from './crypto.js';

export const DEFAULT_TENANT_ID = 'tenant-default';

export const DEFAULT_USER_SETTINGS: UserSettingsDTO = {
  language: 'zh-CN',
  themeMode: 'light',
  fontFamily: '系统默认无衬线',
  fontSize: '标准 (14px)',
  sidebarScheduled: true,
  sidebarExperts: true,
  sidebarSkills: true,
  sidebarKb: true,
  showThinking: true,
  autoCollapseThinking: true,
  transcriptDensity: 'comfortable',
  contextDisplay: 'remaining',
  defaultMode: 'agent',
  defaultPermission: 'accept-edits',
  defaultModel: 'deepseek-flash',
  thinkingLevel: 'default',
  globalInstructions: '',
  memoryEnabled: true,
  keepAwake: false,
  preventScreenSleep: false,
  autoTitleModel: '',
  predictNextInput: false,
  enhancePromptModel: '',
  desktopCloseToTray: true
};

export interface AppDatabase {
  db: DatabaseSync;
  repoRoot: string;
  dataDir: string;
  uploadsDir: string;
  cacheDir: string;
  secretBox: SecretBox;
  defaultAgentPrompt: string;
  ensureUserDefaults(tenantId: string, userId: string): void;
  close(): void;
}

function loadDefaultAgentMd(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, 'assets', 'presets', 'AGENT.md'),
    path.resolve(process.cwd(), 'assets', 'presets', 'AGENT.md'),
    path.resolve(process.cwd(), '..', '..', 'assets', 'presets', 'AGENT.md')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf8').trim();
    }
  }
  return '';
}

export const INSTALL_MARKER_FILE = '.telo-initialized';

export function resolveStorageConfigPath(repoRoot: string): string {
  const desktopUserData = (process.env.TELO_DESKTOP_USER_DATA_DIR || '').trim();
  const baseDir = desktopUserData ? path.resolve(desktopUserData) : path.join(repoRoot, 'data');
  return path.join(baseDir, 'storage-path.json');
}

export interface StoragePathConfig {
  dataDir: string;
  initializedFromExisting?: boolean;
  updatedAt?: string;
}

export function readStoragePathConfig(repoRoot: string): StoragePathConfig | null {
  try {
    const cfgPath = resolveStorageConfigPath(repoRoot);
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      dataDir?: string;
      initializedFromExisting?: boolean;
      updatedAt?: string;
    };
    const candidate = (raw.dataDir || '').trim();
    if (!candidate) return null;
    return {
      dataDir: path.resolve(candidate),
      initializedFromExisting: Boolean(raw.initializedFromExisting),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined
    };
  } catch {
    return null;
  }
}

export function readConfiguredDataDir(repoRoot: string): string | null {
  return readStoragePathConfig(repoRoot)?.dataDir ?? null;
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrChildPath(target: string, parent: string): boolean {
  const normTarget = normalizePathForCompare(target);
  const normParent = normalizePathForCompare(parent);
  if (!normParent) return false;
  if (normTarget === normParent) return true;
  const sep = process.platform === 'win32' ? '\\' : '/';
  return normTarget.startsWith(normParent + sep);
}

function isStrictChildPath(target: string, parent: string): boolean {
  const normTarget = normalizePathForCompare(target);
  const normParent = normalizePathForCompare(parent);
  if (!normParent || normTarget === normParent) return false;
  const sep = process.platform === 'win32' ? '\\' : '/';
  return normTarget.startsWith(normParent + sep);
}

function isBlockedSystemDirectory(resolved: string): boolean {
  const parsed = path.parse(resolved);
  if (normalizePathForCompare(resolved) === normalizePathForCompare(parsed.root)) {
    return true;
  }
  if (process.platform === 'win32') {
    const sysDrive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '');
    const blockedWinRoots = [
      `${sysDrive}\\Windows`,
      `${sysDrive}\\Program Files`,
      `${sysDrive}\\Program Files (x86)`,
      `${sysDrive}\\ProgramData`,
      `${sysDrive}\\System Volume Information`,
      `${sysDrive}\\$Recycle.Bin`,
      `${sysDrive}\\Recovery`,
      `${sysDrive}\\PerfLogs`
    ];
    if (blockedWinRoots.some((b) => isSameOrChildPath(resolved, b))) {
      return true;
    }
    // Also reject any drive's Program Files / Windows / System Volume Information
    const parts = resolved.split(/[\\/]+/).filter(Boolean);
    const topSeg = (parts[1] || '').toLowerCase();
    if (
      topSeg === 'windows' ||
      topSeg === 'program files' ||
      topSeg === 'program files (x86)' ||
      topSeg === 'programdata' ||
      topSeg === 'system volume information' ||
      topSeg === '$recycle.bin'
    ) {
      return true;
    }
    return false;
  }

  const blockedPosixRoots = [
    '/etc',
    '/usr',
    '/bin',
    '/sbin',
    '/lib',
    '/lib64',
    '/var',
    '/proc',
    '/sys',
    '/dev',
    '/boot',
    '/root',
    '/run',
    '/System',
    '/Library',
    '/Applications'
  ];
  return blockedPosixRoots.some((b) => isSameOrChildPath(resolved, b));
}

function resolveCanonicalWithExistingAncestor(resolved: string): string {
  const missingParts: string[] = [];
  let probe = resolved;
  while (true) {
    if (fs.existsSync(probe)) {
      const realBase = fs.realpathSync(probe);
      return missingParts.length > 0 ? path.join(realBase, ...missingParts.reverse()) : realBase;
    }
    const parent = path.dirname(probe);
    if (parent === probe) {
      return resolved;
    }
    missingParts.push(path.basename(probe));
    probe = parent;
  }
}

function isAllowedStorageLocation(
  candidate: string,
  context: { repoRoot: string; dataDir?: string }
): boolean {
  if (isBlockedSystemDirectory(candidate)) return false;

  const extraRoots = (process.env.TELO_STORAGE_ALLOWED_ROOTS || '')
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => path.resolve(s));
  for (const root of extraRoots) {
    if (isSameOrChildPath(candidate, root)) return true;
  }

  const homeDir = os.homedir();
  if (homeDir && isStrictChildPath(candidate, homeDir)) {
    return true;
  }

  const desktopUserData = (process.env.TELO_DESKTOP_USER_DATA_DIR || '').trim();
  if (desktopUserData && isSameOrChildPath(candidate, path.resolve(desktopUserData))) {
    return true;
  }

  if (context.dataDir) {
    const resolvedCurrent = path.resolve(context.dataDir);
    if (isSameOrChildPath(candidate, resolvedCurrent)) return true;
    const parent = path.dirname(resolvedCurrent);
    if (
      parent &&
      normalizePathForCompare(parent) !== normalizePathForCompare(path.parse(parent).root) &&
      !isBlockedSystemDirectory(parent) &&
      isStrictChildPath(candidate, parent)
    ) {
      return true;
    }
  }

  if (context.repoRoot) {
    const repoData = path.join(path.resolve(context.repoRoot), 'data');
    if (isSameOrChildPath(candidate, repoData)) return true;
  }

  // On Windows, allow dedicated data folders on non-system drives (e.g. D:\TeloData), never drive root itself
  if (process.platform === 'win32') {
    const sysDrive = (process.env.SystemDrive || 'C:').toLowerCase().replace(/[\\/]+$/, '');
    const parsed = path.parse(candidate);
    const drive = parsed.root.toLowerCase().replace(/[\\/]+$/, '');
    if (drive && /^[a-z]:$/.test(drive) && drive !== sysDrive) {
      const rest = candidate.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
      if (rest.length >= 1) return true;
    }
  }

  return false;
}

export function validateStorageTargetDir(
  rawDir: string,
  context: { repoRoot: string; dataDir?: string }
): { ok: true; resolved: string } | { ok: false; error: string } {
  const trimmed = (rawDir || '').trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 320) {
    return { ok: false, error: '请输入有效的数据保存路径' };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: '数据保存路径必须为绝对路径' };
  }
  const resolved = path.resolve(trimmed);
  if (!isAllowedStorageLocation(resolved, context)) {
    return {
      ok: false,
      error: '该路径不在允许的数据存储目录范围内，请选择用户目录或非系统盘的独立子目录'
    };
  }
  let canonical: string;
  try {
    canonical = resolveCanonicalWithExistingAncestor(resolved);
  } catch {
    return { ok: false, error: '无法校验目标路径，请确认父目录存在且可访问' };
  }
  if (!isAllowedStorageLocation(canonical, context)) {
    return {
      ok: false,
      error: '目标路径或其符号链接指向系统受限目录，已拒绝保存'
    };
  }
  return { ok: true, resolved: canonical };
}

export function initDatabase(options?: { dataDir?: string; repoRoot?: string }): AppDatabase {
  const repoRoot = options?.repoRoot ?? path.resolve(process.cwd(), '..', '..');
  const explicitDataDir = options?.dataDir || process.env.TEACHCUB_DATA_DIR || '';
  const storageCfg = !explicitDataDir ? readStoragePathConfig(repoRoot) : null;
  let configuredDir: string | null = null;
  if (storageCfg?.dataDir) {
    const checked = validateStorageTargetDir(storageCfg.dataDir, { repoRoot });
    if (!checked.ok) {
      throw new Error(`已配置的存储路径未通过安全校验，服务已拒绝启动。请检查 storage-path.json 或改用环境变量 TEACHCUB_DATA_DIR。`);
    }
    configuredDir = checked.resolved;
  }
  const defaultDataDir = path.join(repoRoot, 'data');
  const dataDir = explicitDataDir ? path.resolve(explicitDataDir) : configuredDir ?? defaultDataDir;

  const redirectedFromExistingInstall = Boolean(
    process.env.TELO_EXISTING_INSTALL_REDIRECT === '1' ||
      (configuredDir &&
        normalizePathForCompare(configuredDir) !== normalizePathForCompare(defaultDataDir) &&
        (storageCfg?.initializedFromExisting ||
          fs.existsSync(path.join(defaultDataDir, 'teachcub.db')) ||
          fs.existsSync(path.join(defaultDataDir, INSTALL_MARKER_FILE))))
  );
  const existingTargetMarker = fs.existsSync(path.join(dataDir, INSTALL_MARKER_FILE));
  const targetDbPath = path.join(dataDir, 'teachcub.db');
  const allowEmptyInit = process.env.TELO_ALLOW_EMPTY_INIT === '1';

  if (redirectedFromExistingInstall && !fs.existsSync(targetDbPath) && !allowEmptyInit) {
    throw new Error(
      '检测到已有安装切换到空的数据目录，为防止默认管理员账号被重置，服务已拒绝启动。请先将原有数据目录中的 teachcub.db 与密钥文件迁移至新目录，或显式设置 TELO_ALLOW_EMPTY_INIT=1 确认全新初始化。'
    );
  }

  const uploadsDir = path.join(dataDir, 'uploads');
  const cacheDir = path.join(dataDir, 'cache');
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const dbPath = targetDbPath;
  const db = new DatabaseSync(dbPath);
  const secretBox = new SecretBox(dataDir);
  const defaultAgentPrompt = loadDefaultAgentMd(repoRoot);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA cache_size = -16000;');
  db.exec('PRAGMA temp_store = MEMORY;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sso_enabled INTEGER NOT NULL DEFAULT 0,
      sso_config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'teacher',
      auth_source TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, username)
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_providers (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key_enc TEXT NOT NULL DEFAULT '',
      models_json TEXT NOT NULL DEFAULT '[]',
      is_default INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '待配置',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_groups (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      collapsed INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      group_id TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_files (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      storage_rel_path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'text/plain',
      ext TEXT NOT NULL DEFAULT 'TXT',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, name)
    );

    CREATE TABLE IF NOT EXISTS chat_attachments (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      ext TEXT NOT NULL DEFAULT 'FILE',
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_rel_path TEXT NOT NULL,
      extracted_text TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_attachments_owner ON chat_attachments(tenant_id, user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'agent',
      permission TEXT NOT NULL DEFAULT 'ask',
      model TEXT NOT NULL DEFAULT 'deepseek-flash',
      thinking_level TEXT NOT NULL DEFAULT 'default',
      selected_kb_ids_json TEXT NOT NULL DEFAULT '[]',
      selected_expert_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      thinking TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      token_stats_json TEXT NOT NULL DEFAULT '{}',
      tool_events_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tool_approvals (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      args_preview TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS user_skills (
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, user_id, skill_id)
    );

    CREATE TABLE IF NOT EXISTS user_skill_sources (
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      dir_path TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      live_link INTEGER NOT NULL DEFAULT 0,
      is_custom INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, user_id, dir_path)
    );

    CREATE TABLE IF NOT EXISTS knowledge_bases (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL DEFAULT 'personal',
      external_kb_id TEXT,
      engine TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_files (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kb_id TEXT NOT NULL,
      name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      ext TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      uploader_name TEXT NOT NULL DEFAULT '',
      storage_rel_path TEXT NOT NULL,
      external_doc_id TEXT,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ready',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_chunks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      kb_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 1,
      content TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_chunk_embeddings (
      chunk_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      kb_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      vector_blob BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_kb_chunk_embeddings_kb
      ON kb_chunk_embeddings(tenant_id, kb_id);

    CREATE TABLE IF NOT EXISTS kb_engine_configs (
      tenant_id TEXT PRIMARY KEY,
      base_url TEXT NOT NULL,
      api_key_enc TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_memories (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'explicit',
      source_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS file_annotations (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mode TEXT NOT NULL,
      anchor_json TEXT NOT NULL DEFAULT '{}',
      comment TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS file_snapshots (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      before_content TEXT NOT NULL DEFAULT '',
      after_content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tenant_governance (
      tenant_id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL DEFAULT '{}',
      sso_secret_enc TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_access_grants (
      kb_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      access_mode TEXT NOT NULL DEFAULT 'all',
      allowed_user_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cron_expr TEXT NOT NULL,
      schedule_config_json TEXT NOT NULL DEFAULT '',
      schedule_label TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      project_id TEXT,
      expert_id TEXT,
      selected_kb_ids_json TEXT NOT NULL DEFAULT '[]',
      model TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'idle',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'running',
      output TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      session_id TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS im_bots (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'connected',
      credentials_enc TEXT NOT NULL DEFAULT '',
      webhook_token TEXT NOT NULL,
      project_id TEXT,
      expert_id TEXT,
      selected_kb_ids_json TEXT NOT NULL DEFAULT '[]',
      model TEXT NOT NULL DEFAULT '',
      access_mode TEXT NOT NULL DEFAULT 'owner_only',
      allowlist_json TEXT NOT NULL DEFAULT '[]',
      enable_chat INTEGER NOT NULL DEFAULT 1,
      notify_task_done INTEGER NOT NULL DEFAULT 1,
      notify_scheduled INTEGER NOT NULL DEFAULT 1,
      last_active_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS im_message_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'inbound',
      sender TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      reply TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ok',
      session_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS installed_plugins (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_enc TEXT NOT NULL DEFAULT '',
      installed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, user_id, plugin_id)
    );

    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      short_title TEXT NOT NULL DEFAULT '',
      avatar_style TEXT NOT NULL DEFAULT 'bot-blue',
      avatar_text TEXT NOT NULL DEFAULT 'T',
      avatar_config_json TEXT NOT NULL DEFAULT '',
      role_type TEXT NOT NULL DEFAULT 'specialist',
      duty TEXT NOT NULL DEFAULT '',
      background_notes TEXT NOT NULL DEFAULT '',
      workflow_hint TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      thinking_level TEXT NOT NULL DEFAULT 'default',
      credit_source TEXT NOT NULL DEFAULT 'auto',
      visibility TEXT NOT NULL DEFAULT 'all',
      default_project_id TEXT,
      allowed_delegate_ids_json TEXT NOT NULL DEFAULT '[]',
      skill_ids_json TEXT NOT NULL DEFAULT '[]',
      tool_mode TEXT NOT NULL DEFAULT 'all',
      tool_ids_json TEXT NOT NULL DEFAULT '[]',
      kb_ids_json TEXT NOT NULL DEFAULT '[]',
      validator_name TEXT,
      role_asset_slug TEXT,
      max_turns INTEGER NOT NULL DEFAULT 12,
      enabled INTEGER NOT NULL DEFAULT 1,
      installed INTEGER NOT NULL DEFAULT 0,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, slug)
    );

    CREATE TABLE IF NOT EXISTS chat_channels (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'dm',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      avatar_style TEXT NOT NULL DEFAULT 'bot-blue',
      avatar_text TEXT NOT NULL DEFAULT 'T',
      member_bot_ids_json TEXT NOT NULL DEFAULT '[]',
      project_id TEXT,
      kb_ids_json TEXT NOT NULL DEFAULT '[]',
      group_summary TEXT NOT NULL DEFAULT '',
      last_message_preview TEXT NOT NULL DEFAULT '',
      last_message_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channel_messages (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      parent_message_id TEXT,
      sender_type TEXT NOT NULL DEFAULT 'user',
      sender_name TEXT NOT NULL DEFAULT '',
      sender_bot_id TEXT,
      sender_avatar_style TEXT NOT NULL DEFAULT 'bot-blue',
      sender_avatar_text TEXT NOT NULL DEFAULT 'T',
      content TEXT NOT NULL DEFAULT '',
      thinking TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      tool_events_json TEXT NOT NULL DEFAULT '[]',
      delegate_traces_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      token_stats_json TEXT NOT NULL DEFAULT '{}',
      run_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      bot_id TEXT,
      bot_name TEXT NOT NULL DEFAULT 'Telo Bot',
      avatar_style TEXT NOT NULL DEFAULT 'bot-blue',
      source_type TEXT NOT NULL DEFAULT 'session',
      source_id TEXT NOT NULL DEFAULT '',
      source_title TEXT NOT NULL DEFAULT '',
      task_preview TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running',
      model TEXT NOT NULL DEFAULT '',
      steps_count INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      validator_report TEXT NOT NULL DEFAULT '',
      harness_events_json TEXT NOT NULL DEFAULT '[]',
      error_message TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS skill_run_telemetry (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      skill_slug TEXT NOT NULL,
      bot_slug TEXT NOT NULL DEFAULT '',
      trigger_mode TEXT NOT NULL DEFAULT 'auto',
      outcome TEXT NOT NULL DEFAULT 'done',
      rework_triggered INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_pages (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      origin TEXT NOT NULL DEFAULT 'ai',
      linked_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_sources (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'messages',
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL DEFAULT '',
      user_quote TEXT NOT NULL DEFAULT '',
      assistant_conclusion TEXT NOT NULL DEFAULT '',
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_conflicts (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      field_label TEXT NOT NULL DEFAULT '核心口径',
      old_value TEXT NOT NULL DEFAULT '',
      suggested_value TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'messages',
      source_id TEXT NOT NULL DEFAULT '',
      source_title TEXT NOT NULL DEFAULT '',
      user_quote TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS wiki_revisions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_model_configs (
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      slot TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      provider_name TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      api_key_enc TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, user_id, slot)
    );

    CREATE TABLE IF NOT EXISTS project_handoffs (
      project_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clarity_requests (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'messages',
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      questions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      answers_json TEXT NOT NULL DEFAULT '{}',
      custom_notes_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mcp_connectors (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      preset_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '通用工具',
      transport TEXT NOT NULL DEFAULT 'http',
      endpoint_url TEXT NOT NULL,
      auth_type TEXT NOT NULL DEFAULT 'none',
      auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
      secret_enc TEXT NOT NULL DEFAULT '',
      custom_headers_enc TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'idle',
      tools_json TEXT NOT NULL DEFAULT '[]',
      last_error TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_connectors_tenant_user
      ON mcp_connectors (tenant_id, user_id);

    CREATE TABLE IF NOT EXISTS bot_notes (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'rule',
      content TEXT NOT NULL,
      source_quote TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bot_notes_lookup
      ON bot_notes (tenant_id, user_id, bot_id, kind, updated_at DESC);
  `);

  // Safe additive column migrations for existing v0.1/v0.2 databases
  const addColumnSafe = (sql: string): boolean => {
    try {
      db.exec(sql);
      return true;
    } catch {
      // Column already exists
      return false;
    }
  };
  addColumnSafe('ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE users ADD COLUMN allowed_expert_ids_json TEXT');
  addColumnSafe("ALTER TABLE model_providers ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'api-key'");
  addColumnSafe("ALTER TABLE model_providers ADD COLUMN category TEXT NOT NULL DEFAULT 'llm'");
  addColumnSafe("ALTER TABLE model_providers ADD COLUMN preset_id TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE model_providers ADD COLUMN subscription_account TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE model_providers ADD COLUMN model_meta_json TEXT NOT NULL DEFAULT '{}'");
  addColumnSafe("ALTER TABLE project_files ADD COLUMN source_type TEXT NOT NULL DEFAULT 'upload'");
  addColumnSafe('ALTER TABLE project_files ADD COLUMN source_id TEXT');
  addColumnSafe("ALTER TABLE project_files ADD COLUMN source_title TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE project_files ADD COLUMN updater_name TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE channel_messages ADD COLUMN wiki_notices_json TEXT NOT NULL DEFAULT '[]'");
  addColumnSafe("ALTER TABLE chat_messages ADD COLUMN wiki_notices_json TEXT NOT NULL DEFAULT '[]'");
  addColumnSafe("ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'");
  addColumnSafe("ALTER TABLE bots ADD COLUMN avatar_config_json TEXT NOT NULL DEFAULT ''");
  const addedChannelPinned = addColumnSafe('ALTER TABLE chat_channels ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE chat_channels ADD COLUMN pinned_at TEXT');
  addColumnSafe('ALTER TABLE chat_channels ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0');
  addColumnSafe("ALTER TABLE channel_messages ADD COLUMN reply_to_json TEXT NOT NULL DEFAULT ''");
  addColumnSafe('ALTER TABLE channel_messages ADD COLUMN task_session_id TEXT');
  addColumnSafe('ALTER TABLE projects ADD COLUMN is_bot_workspace INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE projects ADD COLUMN owner_bot_id TEXT');
  addColumnSafe('ALTER TABLE projects ADD COLUMN local_path TEXT');
  addColumnSafe('ALTER TABLE projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE chat_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE chat_sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  addColumnSafe('ALTER TABLE wiki_pages ADD COLUMN bot_id TEXT');
  addColumnSafe("ALTER TABLE wiki_pages ADD COLUMN bot_name TEXT NOT NULL DEFAULT ''");
  addColumnSafe('ALTER TABLE bots ADD COLUMN deprecated INTEGER NOT NULL DEFAULT 0');
  addColumnSafe("ALTER TABLE bots ADD COLUMN required_premises TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE bots ADD COLUMN done_means TEXT NOT NULL DEFAULT ''");
  addColumnSafe('ALTER TABLE bots ADD COLUMN prompt_version INTEGER NOT NULL DEFAULT 0');
  addColumnSafe("ALTER TABLE bots ADD COLUMN capability_policy_json TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE bots ADD COLUMN mcp_policy_json TEXT NOT NULL DEFAULT ''");
  addColumnSafe("ALTER TABLE agent_runs ADD COLUMN result_summary TEXT NOT NULL DEFAULT ''");
  addColumnSafe('ALTER TABLE agent_runs ADD COLUMN channel_id TEXT');
  addColumnSafe('ALTER TABLE agent_runs ADD COLUMN task_session_id TEXT');
  addColumnSafe('ALTER TABLE agent_runs ADD COLUMN hidden_in_notes INTEGER NOT NULL DEFAULT 0');
  addColumnSafe("ALTER TABLE scheduled_tasks ADD COLUMN schedule_config_json TEXT NOT NULL DEFAULT ''");
  if (addedChannelPinned) {
    try {
      db.exec("UPDATE chat_channels SET pinned = 1, pinned_at = created_at WHERE kind = 'dm' AND name = 'Telo Bot'");
    } catch {
      // Ignore if table empty
    }
  }

  // v0.13.0: Composite indexes on hot query paths + SQLite FTS5 trigram index for kb_chunks
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_tenant_kb_file
      ON kb_chunks (tenant_id, kb_id, file_id, chunk_index);
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_file_tenant
      ON kb_chunks (file_id, tenant_id, chunk_index);
    CREATE INDEX IF NOT EXISTS idx_kb_files_tenant_kb_updated
      ON kb_files (tenant_id, kb_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_kb_chunk_embeddings_lookup
      ON kb_chunk_embeddings (tenant_id, kb_id, model, chunk_id);
    CREATE INDEX IF NOT EXISTS idx_channel_messages_channel_parent_created
      ON channel_messages (channel_id, parent_message_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_channel_messages_parent
      ON channel_messages (parent_message_id);
    CREATE INDEX IF NOT EXISTS idx_channel_messages_quota
      ON channel_messages (tenant_id, user_id, sender_type, created_at);
    CREATE INDEX IF NOT EXISTS idx_channel_messages_task_session
      ON channel_messages (tenant_id, user_id, task_session_id);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created
      ON chat_messages (session_id, user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_quota
      ON chat_messages (tenant_id, user_id, role, created_at);
    CREATE INDEX IF NOT EXISTS idx_chat_channels_user_sort
      ON chat_channels (tenant_id, user_id, pinned DESC, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated
      ON chat_sessions (tenant_id, user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_project_files_project_updated
      ON project_files (tenant_id, project_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_bot_lookup
      ON agent_runs (tenant_id, user_id, bot_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_skill_telemetry_tenant_slug
      ON skill_run_telemetry (tenant_id, skill_slug, created_at DESC);
  `);

  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        tenant_id UNINDEXED,
        kb_id UNINDEXED,
        file_name,
        content,
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS trg_kb_chunks_fts_ai AFTER INSERT ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts (chunk_id, tenant_id, kb_id, file_name, content)
        VALUES (new.id, new.tenant_id, new.kb_id, new.file_name, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_kb_chunks_fts_ad AFTER DELETE ON kb_chunks BEGIN
        DELETE FROM kb_chunks_fts WHERE chunk_id = old.id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_kb_chunks_fts_au AFTER UPDATE ON kb_chunks BEGIN
        DELETE FROM kb_chunks_fts WHERE chunk_id = old.id;
        INSERT INTO kb_chunks_fts (chunk_id, tenant_id, kb_id, file_name, content)
        VALUES (new.id, new.tenant_id, new.kb_id, new.file_name, new.content);
      END;
    `);
    const chunkCount = (db.prepare('SELECT COUNT(*) AS cnt FROM kb_chunks').get() as { cnt: number } | undefined)?.cnt ?? 0;
    const ftsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM kb_chunks_fts').get() as { cnt: number } | undefined)?.cnt ?? 0;
    if (chunkCount > 0 && ftsCount !== chunkCount) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('DELETE FROM kb_chunks_fts');
        db.exec(`
          INSERT INTO kb_chunks_fts (chunk_id, tenant_id, kb_id, file_name, content)
          SELECT id, tenant_id, kb_id, file_name, content FROM kb_chunks
        `);
        db.exec('COMMIT');
      } catch (ftsErr) {
        db.exec('ROLLBACK');
        throw ftsErr;
      }
    }
  } catch {
    // Non-fatal fallback if SQLite build lacks FTS5 trigram support
  }

  // One-time v0.7.5 defaults migration for upgraded databases:
  // move legacy hardcoded autoTitleModel/thinkingLevel defaults to provider-default / follow-default-model
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_flags (
      flag TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const migratedV075 = db.prepare("SELECT flag FROM schema_flags WHERE flag = 'v075_defaults'").get();
  if (!migratedV075) {
    try {
      const rows = db.prepare('SELECT user_id, settings_json FROM user_settings').all() as Array<{
        user_id: string;
        settings_json: string;
      }>;
      const nowIso = new Date().toISOString();
      for (const r of rows) {
        try {
          const parsed = JSON.parse(r.settings_json) as Record<string, unknown>;
          let changed = false;
          if (parsed.autoTitleModel === 'deepseek-flash') {
            parsed.autoTitleModel = '';
            changed = true;
          }
          if (parsed.enhancePromptModel === 'deepseek-flash') {
            parsed.enhancePromptModel = '';
            changed = true;
          }
          if (parsed.thinkingLevel === 'medium') {
            parsed.thinkingLevel = 'default';
            changed = true;
          }
          if (changed) {
            db.prepare('UPDATE user_settings SET settings_json = ?, updated_at = ? WHERE user_id = ?').run(
              JSON.stringify(parsed),
              nowIso,
              r.user_id
            );
          }
        } catch {
          // ignore malformed row
        }
      }
      db.prepare("INSERT OR IGNORE INTO schema_flags (flag, applied_at) VALUES ('v075_defaults', ?)").run(nowIso);
    } catch {
      // ignore migration failure
    }
  }
  const migratedV017AcceptEdits = db
    .prepare("SELECT flag FROM schema_flags WHERE flag = 'v017_default_accept_edits'")
    .get();
  if (!migratedV017AcceptEdits) {
    try {
      const rows = db.prepare('SELECT user_id, settings_json FROM user_settings').all() as Array<{
        user_id: string;
        settings_json: string;
      }>;
      const nowIso = new Date().toISOString();
      for (const r of rows) {
        try {
          const parsed = JSON.parse(r.settings_json) as Record<string, unknown>;
          let changed = false;
          if (!parsed.defaultPermission || parsed.defaultPermission === 'ask') {
            parsed.defaultPermission = 'accept-edits';
            changed = true;
          }
          if (parsed.desktopCloseToTray === undefined) {
            parsed.desktopCloseToTray = true;
            changed = true;
          }
          if (changed) {
            db.prepare('UPDATE user_settings SET settings_json = ?, updated_at = ? WHERE user_id = ?').run(
              JSON.stringify(parsed),
              nowIso,
              r.user_id
            );
          }
        } catch {
          // ignore malformed row
        }
      }
      db.prepare("INSERT OR IGNORE INTO schema_flags (flag, applied_at) VALUES ('v017_default_accept_edits', ?)").run(
        nowIso
      );
    } catch {
      // ignore migration failure
    }
  }
  const migratedBrandPrompt = db.prepare("SELECT flag FROM schema_flags WHERE flag = 'v080_telo_prompt_brand'").get();
  if (!migratedBrandPrompt) {
    try {
      const rows = db.prepare('SELECT user_id, settings_json FROM user_settings').all() as Array<{
        user_id: string;
        settings_json: string;
      }>;
      const nowIso = new Date().toISOString();
      for (const r of rows) {
        try {
          const parsed = JSON.parse(r.settings_json) as Record<string, unknown>;
          if (
            typeof parsed.globalInstructions === 'string' &&
            parsed.globalInstructions.includes('# TeachCub 教育伙伴 · 默认工作指令')
          ) {
            parsed.globalInstructions = parsed.globalInstructions.replace(
              '# TeachCub 教育伙伴 · 默认工作指令',
              '# Telo 高校 AI 工作伙伴 · 默认工作指令'
            );
            db.prepare('UPDATE user_settings SET settings_json = ?, updated_at = ? WHERE user_id = ?').run(
              JSON.stringify(parsed),
              nowIso,
              r.user_id
            );
          }
        } catch {
          // ignore
        }
      }
      db.prepare("INSERT OR IGNORE INTO schema_flags (flag, applied_at) VALUES ('v080_telo_prompt_brand', ?)").run(
        nowIso
      );
    } catch {
      // ignore
    }
  }

  const now = new Date().toISOString();

  // Seed default tenant
  const tenantExists = db.prepare('SELECT id FROM tenants WHERE id = ?').get(DEFAULT_TENANT_ID);
  if (!tenantExists) {
    db.prepare('INSERT INTO tenants (id, name, sso_enabled, created_at) VALUES (?, ?, 0, ?)').run(
      DEFAULT_TENANT_ID,
      '默认独立工作空间',
      now
    );
  }

  function ensureUserDefaults(tenantId: string, userId: string): void {
    const ts = new Date().toISOString();
    const existingSet = db.prepare('SELECT user_id FROM user_settings WHERE user_id = ?').get(userId);
    if (!existingSet) {
      const initSettings: UserSettingsDTO = {
        ...DEFAULT_USER_SETTINGS,
        globalInstructions: defaultAgentPrompt
      };
      db.prepare('INSERT INTO user_settings (user_id, tenant_id, settings_json, updated_at) VALUES (?, ?, ?, ?)').run(
        userId,
        tenantId,
        JSON.stringify(initSettings),
        ts
      );
    }

    const existingProv = db.prepare('SELECT id FROM model_providers WHERE tenant_id = ? AND user_id = ? LIMIT 1').get(tenantId, userId);
    if (!existingProv) {
      const envDeepSeekKey = process.env.DEEPSEEK_API_KEY || '';
      db.prepare(
        `INSERT INTO model_providers (id, tenant_id, user_id, name, base_url, api_key_enc, models_json, is_default, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId('prov'),
        tenantId,
        userId,
        'DeepSeek',
        'https://api.deepseek.com/v1',
        secretBox.encrypt(envDeepSeekKey),
        JSON.stringify(['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner']),
        1,
        envDeepSeekKey ? '已配置' : '待填密钥',
        ts
      );

      db.prepare(
        `INSERT INTO model_providers (id, tenant_id, user_id, name, base_url, api_key_enc, models_json, is_default, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId('prov'),
        tenantId,
        userId,
        '本地算力盒子 (OpenAI 兼容)',
        'http://127.0.0.1:8000/v1',
        '',
        JSON.stringify(['qwen-3.8-27b']),
        0,
        '就绪',
        ts
      );
    }
  }

  // Seed default admin ONLY on genuine fresh install (never silently re-seed on existing install redirected to empty dir)
  const anyUser = db.prepare('SELECT id FROM users LIMIT 1').get();
  const markerPath = path.join(dataDir, INSTALL_MARKER_FILE);
  if (!anyUser) {
    if ((redirectedFromExistingInstall || existingTargetMarker) && !allowEmptyInit) {
      db.close();
      throw new Error(
        '检测到已有安装指向空用户库，已禁止自动重建默认管理员账号（admin/admin123）。请恢复原数据库或显式设置 TELO_ALLOW_EMPTY_INIT=1 后重试。'
      );
    }
    const adminId = newId('usr');
    db.prepare(
      `INSERT INTO users (id, tenant_id, username, display_name, password_hash, role, auth_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(adminId, DEFAULT_TENANT_ID, 'admin', '系统管理员', hashPassword('admin123'), 'admin', 'local', now);
    ensureUserDefaults(DEFAULT_TENANT_ID, adminId);
  } else {
    const existingAdmin = db
      .prepare('SELECT id, password_hash FROM users WHERE tenant_id = ? AND username = ?')
      .get(DEFAULT_TENANT_ID, 'admin') as { id: string; password_hash: string } | undefined;
    if (existingAdmin && verifyPassword('TeachCub2026!', existingAdmin.password_hash)) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
        hashPassword('admin123'),
        existingAdmin.id
      );
    }
  }
  try {
    if (!fs.existsSync(markerPath)) {
      fs.writeFileSync(markerPath, JSON.stringify({ initializedAt: now }, null, 2), { encoding: 'utf8', mode: 0o600 });
    }
  } catch {
    // Non-fatal if filesystem does not support mode or marker write
  }

  return {
    db,
    repoRoot,
    dataDir,
    uploadsDir,
    cacheDir,
    secretBox,
    defaultAgentPrompt,
    ensureUserDefaults,
    close() {
      db.close();
    }
  };
}
