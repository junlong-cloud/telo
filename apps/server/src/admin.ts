import { Router, type NextFunction, type Response } from 'express';
import type {
  AdminCreateUserRequest,
  AdminOverviewResponse,
  AdminSharedKbDTO,
  AdminUpdateUserRequest,
  AdminUserDTO,
  CampusSsoProtocol,
  TenantGovernanceDTO,
  TenantSsoConfigDTO,
  UserRole
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { hashPassword, maskApiKey, newId } from './crypto.js';
import { listSkillsForUser } from './catalog.js';
import { getSkillHealthSummary } from './harness.js';

interface GovernanceRow {
  tenant_id: string;
  config_json: string;
  sso_secret_enc: string;
  updated_at: string;
}

interface RawUserRow {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  role: string;
  auth_source: string;
  disabled?: number;
  allowed_expert_ids_json?: string | null;
  created_at: string;
}

interface SharedKbRow {
  id: string;
  name: string;
  description: string;
  updated_at: string;
  file_count?: number;
  access_mode?: string | null;
  allowed_user_ids_json?: string | null;
}

const DEFAULT_SSO: TenantSsoConfigDTO = {
  enabled: false,
  protocol: 'cas',
  providerName: '高校统一身份认证中心',
  issuerUrl: '',
  clientId: '',
  hasClientSecret: false,
  clientSecretMasked: '',
  callbackUrl: 'http://127.0.0.1:3100/api/auth/sso/callback'
};

const DEFAULT_GOVERNANCE: TenantGovernanceDTO = {
  defaultModel: 'deepseek-flash',
  dailyMessageQuota: 0, // 0 = unlimited
  allowUserCustomProviders: true,
  disabledExpertIds: [],
  disabledSkillIds: [],
  sso: DEFAULT_SSO
};

export function getTenantGovernance(appDb: AppDatabase, tenantId: string): TenantGovernanceDTO {
  const row = appDb.db
    .prepare('SELECT * FROM tenant_governance WHERE tenant_id = ?')
    .get(tenantId) as unknown as GovernanceRow | undefined;

  if (!row) {
    return {
      ...DEFAULT_GOVERNANCE,
      disabledExpertIds: [],
      disabledSkillIds: [],
      sso: { ...DEFAULT_SSO }
    };
  }

  let parsed: Partial<TenantGovernanceDTO> = {};
  try {
    parsed = JSON.parse(row.config_json) as Partial<TenantGovernanceDTO>;
  } catch {
    parsed = {};
  }

  const secretPlain = row.sso_secret_enc ? appDb.secretBox.decrypt(row.sso_secret_enc) : '';
  const ssoRaw = (parsed.sso || {}) as Partial<TenantSsoConfigDTO>;
  const validProtocols = new Set<CampusSsoProtocol>(['cas', 'oauth2', 'oidc', 'dingtalk']);
  const protocol: CampusSsoProtocol =
    ssoRaw.protocol && validProtocols.has(ssoRaw.protocol) ? ssoRaw.protocol : 'cas';

  return {
    defaultModel: parsed.defaultModel || DEFAULT_GOVERNANCE.defaultModel,
    dailyMessageQuota: Number(parsed.dailyMessageQuota ?? 0),
    allowUserCustomProviders:
      parsed.allowUserCustomProviders !== undefined ? Boolean(parsed.allowUserCustomProviders) : true,
    disabledExpertIds: Array.isArray(parsed.disabledExpertIds) ? parsed.disabledExpertIds.map(String) : [],
    disabledSkillIds: Array.isArray(parsed.disabledSkillIds) ? parsed.disabledSkillIds.map(String) : [],
    sso: {
      enabled: Boolean(ssoRaw.enabled),
      protocol,
      providerName: ssoRaw.providerName || DEFAULT_SSO.providerName,
      issuerUrl: ssoRaw.issuerUrl || '',
      clientId: ssoRaw.clientId || '',
      hasClientSecret: secretPlain.length > 0,
      clientSecretMasked: maskApiKey(secretPlain),
      callbackUrl: ssoRaw.callbackUrl || DEFAULT_SSO.callbackUrl
    }
  };
}

export function getUserPolicyRow(
  appDb: AppDatabase,
  userId: string
): { disabled: boolean; allowedExpertIds: string[] | null } {
  const row = appDb.db
    .prepare('SELECT disabled, allowed_expert_ids_json FROM users WHERE id = ?')
    .get(userId) as unknown as { disabled?: number; allowed_expert_ids_json?: string | null } | undefined;

  if (!row) return { disabled: false, allowedExpertIds: null };
  let allowedExpertIds: string[] | null = null;
  if (row.allowed_expert_ids_json) {
    try {
      const arr = JSON.parse(row.allowed_expert_ids_json);
      if (Array.isArray(arr)) allowedExpertIds = arr.map(String);
    } catch {
      allowedExpertIds = null;
    }
  }
  return {
    disabled: Boolean(row.disabled),
    allowedExpertIds
  };
}

export function getUserTodayMessageCount(appDb: AppDatabase, tenantId: string, userId: string): number {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const sinceIso = `${todayPrefix}T00:00:00.000Z`;
  // Count direct session user messages (excluding auto-linked task sessions spawned from channel messages so we never double-count)
  const sessionRow = appDb.db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM chat_messages
       WHERE tenant_id = ? AND user_id = ? AND role = 'user' AND created_at >= ?
         AND session_id NOT IN (
           SELECT task_session_id FROM channel_messages
           WHERE tenant_id = ? AND user_id = ? AND task_session_id IS NOT NULL
         )`
    )
    .get(tenantId, userId, sinceIso, tenantId, userId) as unknown as { cnt: number };
  // Also count user turns sent in the default 「消息」 channels
  const channelRow = appDb.db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM channel_messages
       WHERE tenant_id = ? AND user_id = ? AND sender_type = 'user' AND created_at >= ?`
    )
    .get(tenantId, userId, sinceIso) as unknown as { cnt: number };
  return Number(sessionRow?.cnt ?? 0) + Number(channelRow?.cnt ?? 0);
}

export function canUserAccessSharedKb(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  userRole: UserRole,
  kbId: string
): boolean {
  if (userRole === 'admin') return true;
  const grant = appDb.db
    .prepare('SELECT access_mode, allowed_user_ids_json FROM kb_access_grants WHERE kb_id = ? AND tenant_id = ?')
    .get(kbId, tenantId) as unknown as { access_mode: string; allowed_user_ids_json: string } | undefined;
  if (!grant || grant.access_mode !== 'restricted') return true;
  try {
    const allowed = JSON.parse(grant.allowed_user_ids_json) as string[];
    return Array.isArray(allowed) && allowed.includes(userId);
  } catch {
    return false;
  }
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ error: '该操作需要系统管理员权限' });
    return;
  }
  next();
}

function mapAdminUser(appDb: AppDatabase, row: RawUserRow): AdminUserDTO {
  let allowedExpertIds: string[] | null = null;
  if (row.allowed_expert_ids_json) {
    try {
      const parsed = JSON.parse(row.allowed_expert_ids_json);
      if (Array.isArray(parsed)) allowedExpertIds = parsed.map(String);
    } catch {
      allowedExpertIds = null;
    }
  }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    username: row.username,
    displayName: row.display_name,
    role: (row.role === 'admin' || row.role === 'student' ? row.role : 'teacher') as UserRole,
    authSource: row.auth_source === 'sso' ? 'sso' : 'local',
    disabled: Boolean(row.disabled),
    allowedExpertIds,
    dailyMessageCount: getUserTodayMessageCount(appDb, row.tenant_id, row.id),
    createdAt: row.created_at
  };
}

function listSharedKbsForAdmin(appDb: AppDatabase, tenantId: string): AdminSharedKbDTO[] {
  const rows = appDb.db
    .prepare(
      `SELECT kb.id, kb.name, kb.description, kb.updated_at,
              (SELECT COUNT(*) FROM kb_files f WHERE f.kb_id = kb.id) AS file_count,
              g.access_mode, g.allowed_user_ids_json
       FROM knowledge_bases kb
       LEFT JOIN kb_access_grants g ON g.kb_id = kb.id
       WHERE kb.tenant_id = ? AND kb.scope = 'shared'
       ORDER BY kb.updated_at DESC`
    )
    .all(tenantId) as unknown as SharedKbRow[];

  return rows.map(r => {
    let allowedUserIds: string[] = [];
    if (r.allowed_user_ids_json) {
      try {
        const parsed = JSON.parse(r.allowed_user_ids_json);
        if (Array.isArray(parsed)) allowedUserIds = parsed.map(String);
      } catch {
        allowedUserIds = [];
      }
    }
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      fileCount: Number(r.file_count ?? 0),
      accessMode: r.access_mode === 'restricted' ? 'restricted' : 'all',
      allowedUserIds,
      updatedAt: r.updated_at
    };
  });
}

export function createAdminRouter(appDb: AppDatabase): Router {
  const router = Router();
  router.use('/admin', requireAdmin);

  router.get('/admin/overview', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const tenantId = admin.tenantId;

    const userRows = appDb.db
      .prepare('SELECT * FROM users WHERE tenant_id = ? ORDER BY created_at ASC')
      .all(tenantId) as unknown as RawUserRow[];
    const users = userRows.map(r => mapAdminUser(appDb, r));

    const totalSessions = Number(
      (
        appDb.db.prepare('SELECT COUNT(*) AS cnt FROM chat_sessions WHERE tenant_id = ?').get(tenantId) as {
          cnt: number;
        }
      )?.cnt ?? 0
    );
    const totalProjects = Number(
      (
        appDb.db.prepare('SELECT COUNT(*) AS cnt FROM projects WHERE tenant_id = ?').get(tenantId) as {
          cnt: number;
        }
      )?.cnt ?? 0
    );
    const totalKbs = Number(
      (
        appDb.db.prepare('SELECT COUNT(*) AS cnt FROM knowledge_bases WHERE tenant_id = ?').get(tenantId) as {
          cnt: number;
        }
      )?.cnt ?? 0
    );
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const todayMessages = Number(
      (
        appDb.db
          .prepare("SELECT COUNT(*) AS cnt FROM chat_messages WHERE tenant_id = ? AND role = 'user' AND created_at >= ?")
          .get(tenantId, `${todayPrefix}T00:00:00.000Z`) as { cnt: number }
      )?.cnt ?? 0
    );

    const payload: AdminOverviewResponse = {
      stats: {
        totalUsers: users.length,
        activeUsers: users.filter(u => !u.disabled).length,
        totalSessions,
        totalProjects,
        totalKbs,
        todayMessages
      },
      users,
      governance: getTenantGovernance(appDb, tenantId),
      sharedKbs: listSharedKbsForAdmin(appDb, tenantId)
    };

    res.json(payload);
  });

  router.post('/admin/users', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const body = (req.body || {}) as Partial<AdminCreateUserRequest>;
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const displayName = String(body.displayName || '').trim() || username;
    const role: UserRole =
      body.role === 'admin' || body.role === 'student' || body.role === 'teacher' ? body.role : 'teacher';

    if (username.length < 3 || username.length > 32) {
      res.status(400).json({ error: '用户名长度需在 3–32 位之间' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: '初始密码长度至少为 6 位' });
      return;
    }

    const exists = appDb.db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (exists) {
      res.status(409).json({ error: '该用户名已存在' });
      return;
    }

    const id = newId('usr');
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO users (id, tenant_id, username, display_name, password_hash, role, auth_source, disabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'local', 0, ?)`
      )
      .run(id, admin.tenantId, username, displayName, hashPassword(password), role, now);
    appDb.ensureUserDefaults(admin.tenantId, id);

    const created = appDb.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as RawUserRow;
    res.status(201).json({ user: mapAdminUser(appDb, created) });
  });

  router.patch('/admin/users/:id', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const target = appDb.db
      .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
      .get(req.params.id, admin.tenantId) as unknown as RawUserRow | undefined;
    if (!target) {
      res.status(404).json({ error: '未找到该用户' });
      return;
    }

    const body = (req.body || {}) as AdminUpdateUserRequest;
    if (target.id === admin.id) {
      if (body.disabled === true) {
        res.status(400).json({ error: '不能停用当前正在使用的管理员账号' });
        return;
      }
      if (body.role && body.role !== 'admin') {
        res.status(400).json({ error: '不能降级当前正在使用的管理员角色' });
        return;
      }
    }

    const displayName = body.displayName !== undefined ? body.displayName.trim() || target.display_name : target.display_name;
    const role: UserRole =
      body.role === 'admin' || body.role === 'teacher' || body.role === 'student'
        ? body.role
        : (target.role as UserRole);
    const disabled = body.disabled !== undefined ? (body.disabled ? 1 : 0) : Number(target.disabled ?? 0);
    const allowedExpertsJson =
      body.allowedExpertIds !== undefined
        ? body.allowedExpertIds === null
          ? null
          : JSON.stringify(body.allowedExpertIds.map(String))
        : (target.allowed_expert_ids_json ?? null);

    if (body.newPassword && body.newPassword.length >= 6) {
      appDb.db
        .prepare(
          `UPDATE users SET display_name = ?, role = ?, disabled = ?, allowed_expert_ids_json = ?, password_hash = ?
           WHERE id = ?`
        )
        .run(displayName, role, disabled, allowedExpertsJson, hashPassword(body.newPassword), target.id);
    } else {
      appDb.db
        .prepare(
          `UPDATE users SET display_name = ?, role = ?, disabled = ?, allowed_expert_ids_json = ?
           WHERE id = ?`
        )
        .run(displayName, role, disabled, allowedExpertsJson, target.id);
    }

    if (disabled) {
      appDb.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(target.id);
    }

    const updated = appDb.db.prepare('SELECT * FROM users WHERE id = ?').get(target.id) as unknown as RawUserRow;
    res.json({ user: mapAdminUser(appDb, updated) });
  });

  router.delete('/admin/users/:id', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    if (req.params.id === admin.id) {
      res.status(400).json({ error: '不能删除当前正在使用的管理员账号' });
      return;
    }
    const info = appDb.db
      .prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?')
      .run(req.params.id, admin.tenantId);
    if (!info.changes) {
      res.status(404).json({ error: '未找到该用户' });
      return;
    }
    appDb.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  router.patch('/admin/governance', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const current = getTenantGovernance(appDb, admin.tenantId);
    const body = (req.body || {}) as Partial<TenantGovernanceDTO> & { ssoClientSecret?: string };

    const nextSso: TenantSsoConfigDTO = {
      ...current.sso,
      ...(body.sso || {})
    };
    const nextConfig: TenantGovernanceDTO = {
      defaultModel: body.defaultModel !== undefined ? String(body.defaultModel).trim() || current.defaultModel : current.defaultModel,
      dailyMessageQuota:
        body.dailyMessageQuota !== undefined ? Math.max(0, Math.floor(Number(body.dailyMessageQuota) || 0)) : current.dailyMessageQuota,
      allowUserCustomProviders:
        body.allowUserCustomProviders !== undefined ? Boolean(body.allowUserCustomProviders) : current.allowUserCustomProviders,
      disabledExpertIds:
        body.disabledExpertIds !== undefined ? body.disabledExpertIds.map(String) : current.disabledExpertIds,
      disabledSkillIds:
        body.disabledSkillIds !== undefined ? body.disabledSkillIds.map(String) : current.disabledSkillIds,
      sso: {
        ...nextSso,
        hasClientSecret: current.sso.hasClientSecret,
        clientSecretMasked: current.sso.clientSecretMasked
      }
    };

    const existingRow = appDb.db
      .prepare('SELECT sso_secret_enc FROM tenant_governance WHERE tenant_id = ?')
      .get(admin.tenantId) as unknown as { sso_secret_enc?: string } | undefined;
    const ssoSecretEnc =
      body.ssoClientSecret !== undefined
        ? appDb.secretBox.encrypt(String(body.ssoClientSecret).trim())
        : existingRow?.sso_secret_enc || '';

    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO tenant_governance (tenant_id, config_json, sso_secret_enc, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET config_json = excluded.config_json, sso_secret_enc = excluded.sso_secret_enc, updated_at = excluded.updated_at`
      )
      .run(admin.tenantId, JSON.stringify(nextConfig), ssoSecretEnc, now);

    // Sync tenant sso_enabled flag
    appDb.db
      .prepare('UPDATE tenants SET sso_enabled = ? WHERE id = ?')
      .run(nextConfig.sso.enabled ? 1 : 0, admin.tenantId);

    res.json({ governance: getTenantGovernance(appDb, admin.tenantId) });
  });

  router.patch('/admin/shared-kbs/:id/access', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const kb = appDb.db
      .prepare("SELECT id FROM knowledge_bases WHERE id = ? AND tenant_id = ? AND scope = 'shared'")
      .get(req.params.id, admin.tenantId);
    if (!kb) {
      res.status(404).json({ error: '未找到该共享知识库' });
      return;
    }
    const body = (req.body || {}) as { accessMode?: 'all' | 'restricted'; allowedUserIds?: string[] };
    const accessMode = body.accessMode === 'restricted' ? 'restricted' : 'all';
    const allowedUserIds = Array.isArray(body.allowedUserIds) ? body.allowedUserIds.map(String) : [];
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO kb_access_grants (kb_id, tenant_id, access_mode, allowed_user_ids_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(kb_id) DO UPDATE SET access_mode = excluded.access_mode, allowed_user_ids_json = excluded.allowed_user_ids_json, updated_at = excluded.updated_at`
      )
      .run(req.params.id, admin.tenantId, accessMode, JSON.stringify(allowedUserIds), now);

    const updated = listSharedKbsForAdmin(appDb, admin.tenantId).find(k => k.id === req.params.id)!;
    res.json({ sharedKb: updated });
  });

  router.get('/admin/skills/health', (req: AuthedRequest, res) => {
    const admin = req.authUser!;
    const rawDays = Number(req.query.days ?? 30);
    const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(365, Math.round(rawDays))) : 30;
    const catalogSkills = listSkillsForUser(appDb, admin.tenantId, admin.id)
      .filter((s) => s.kind === 'skill')
      .map((s) => ({ slug: s.slug, label: s.label, domainLabel: s.domainLabel || '' }));
    const report = getSkillHealthSummary(appDb, admin.tenantId, { days, catalogSkills });
    res.json(report);
  });

  return router;
}
