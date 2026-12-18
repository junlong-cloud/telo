import type { Request, Response, NextFunction } from 'express';
import { Router } from 'express';
import type { AuthMeResponse, LoginRequest, RegisterRequest, UserDTO, UserRole } from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { DEFAULT_TENANT_ID } from './db.js';
import { generateSessionToken, hashPassword, hashToken, newId, verifyPassword } from './crypto.js';

export const SESSION_COOKIE_NAME = 'teachcub_session';
export const MANUAL_LOGOUT_COOKIE_NAME = 'telo_manual_logout';
const SESSION_TTL_DAYS = 14;

function isLoopbackRequest(req: Request): boolean {
  const remoteAddr = String(req.socket?.remoteAddress || req.ip || '').trim().toLowerCase();
  const host = String(req.hostname || '').trim().toLowerCase();
  const loopbackAddr =
    remoteAddr === '127.0.0.1' ||
    remoteAddr === '::1' ||
    remoteAddr === '::ffff:127.0.0.1' ||
    remoteAddr === '';
  const loopbackHost = !host || host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return loopbackAddr && loopbackHost;
}

function isDesktopLocalAutoLoginEnabled(): boolean {
  return (
    process.env.TELO_RUNTIME_TARGET === 'desktop' &&
    process.env.TELO_DISABLE_DESKTOP_AUTOLOGIN !== '1'
  );
}

function resolveLocalDesktopDefaultUser(appDb: AppDatabase): UserDTO | null {
  const row = appDb.db
    .prepare(
      `SELECT * FROM users
       WHERE tenant_id = ? AND COALESCE(disabled, 0) = 0
       ORDER BY CASE WHEN username = 'admin' THEN 0 WHEN role = 'admin' THEN 1 ELSE 2 END, created_at ASC
       LIMIT 1`
    )
    .get(DEFAULT_TENANT_ID) as UserRow | undefined;
  return row ? mapUserRow(row) : null;
}

export interface AuthedRequest extends Request {
  authUser?: UserDTO;
}

/**
 * AuthProvider 抽象：默认内置本地账号密码登录，后续进校部署可平滑挂接 CAS / OAuth / OIDC 适配器。
 */
export interface AuthProvider {
  readonly id: string;
  authenticate(input: { tenantId: string; username: string; password: string }): UserDTO | null;
}

interface UserRow {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: string;
  auth_source: string;
  created_at: string;
}

function mapUserRow(row: UserRow): UserDTO {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role as UserRole,
    authSource: row.auth_source as 'local' | 'sso',
    createdAt: row.created_at
  };
}

export class LocalPasswordAuthProvider implements AuthProvider {
  readonly id = 'local';
  constructor(private readonly appDb: AppDatabase) {}

  authenticate(input: { tenantId: string; username: string; password: string }): UserDTO | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM users WHERE tenant_id = ? AND username = ?')
      .get(input.tenantId, input.username) as UserRow | undefined;
    if (!row) return null;
    if (!verifyPassword(input.password, row.password_hash)) return null;
    return mapUserRow(row);
  }
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE_NAME];
  return cookieToken ? cookieToken.trim() : null;
}

export function createAuthMiddleware(appDb: AppDatabase) {
  function resolveUser(req: Request): UserDTO | null {
    const token = extractToken(req);
    if (!token) return null;
    const tokenHash = hashToken(token);
    const now = new Date().toISOString();
    const row = appDb.db
      .prepare(
        `SELECT u.* FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND COALESCE(u.disabled, 0) = 0`
      )
      .get(tokenHash, now) as UserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: '请先登录 TeachCub 账号', code: 'UNAUTHORIZED' });
      return;
    }
    req.authUser = user;
    next();
  }

  return { resolveUser, requireAuth };
}

function issueSession(appDb: AppDatabase, res: Response, user: UserDTO): string {
  const token = generateSessionToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  appDb.db
    .prepare(
      `INSERT INTO auth_sessions (id, tenant_id, user_id, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(newId('asess'), user.tenantId, user.id, hashToken(token), expires.toISOString(), now.toISOString());

  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  });
  return token;
}

export function createAuthRouter(appDb: AppDatabase): Router {
  const router = Router();
  const localAuth = new LocalPasswordAuthProvider(appDb);
  const { resolveUser } = createAuthMiddleware(appDb);

  router.get('/me', (req, res) => {
    let user = resolveUser(req);
    let autoLoggedIn = false;
    const desktopLocalEligible = isDesktopLocalAutoLoginEnabled() && isLoopbackRequest(req);
    const cookies = (req.cookies as Record<string, string> | undefined) || {};
    const manualLogout = cookies[MANUAL_LOGOUT_COOKIE_NAME] === '1';
    const skipAutoLogin = String(req.query.skipAutoLogin || '') === '1';

    if (!user && desktopLocalEligible && !manualLogout && !skipAutoLogin) {
      const localUser = resolveLocalDesktopDefaultUser(appDb);
      if (localUser) {
        appDb.ensureUserDefaults(localUser.tenantId, localUser.id);
        issueSession(appDb, res, localUser);
        user = localUser;
        autoLoggedIn = true;
      }
    }

    const tenantId = user?.tenantId ?? DEFAULT_TENANT_ID;
    const tenant = appDb.db
      .prepare('SELECT sso_enabled FROM tenants WHERE id = ?')
      .get(tenantId) as { sso_enabled: number } | undefined;
    const gov = appDb.db
      .prepare('SELECT config_json FROM tenant_governance WHERE tenant_id = ?')
      .get(tenantId) as { config_json: string } | undefined;
    let campusSsoName = '';
    if (gov?.config_json) {
      try {
        const parsed = JSON.parse(gov.config_json) as { sso?: { providerName?: string } };
        campusSsoName = (parsed.sso?.providerName || '').trim();
      } catch {
        campusSsoName = '';
      }
    }

    const payload: AuthMeResponse = {
      user,
      ...(autoLoggedIn ? { autoLoggedIn: true } : {}),
      authModes: {
        local: true,
        campusSsoEnabled: Boolean(tenant?.sso_enabled),
        ...(campusSsoName ? { campusSsoName } : {}),
        ...(desktopLocalEligible ? { desktopLocalAutoLogin: true } : {})
      }
    };
    res.json(payload);
  });

  router.post('/desktop-local-login', (req, res) => {
    if (!isDesktopLocalAutoLoginEnabled() || !isLoopbackRequest(req)) {
      res.status(403).json({ error: '当前运行模式不支持本机免密直进，请使用账号密码登录' });
      return;
    }
    const localUser = resolveLocalDesktopDefaultUser(appDb);
    if (!localUser) {
      res.status(404).json({ error: '未找到可用的本机默认账号，请先注册或登录' });
      return;
    }
    appDb.ensureUserDefaults(localUser.tenantId, localUser.id);
    issueSession(appDb, res, localUser);
    if ((req.cookies as Record<string, string> | undefined)?.[MANUAL_LOGOUT_COOKIE_NAME]) {
      res.clearCookie(MANUAL_LOGOUT_COOKIE_NAME, { path: '/' });
    }
    res.json({ user: localUser, autoLoggedIn: true });
  });

  router.post('/register', (req, res) => {
    const body = (req.body || {}) as Partial<RegisterRequest>;
    const username = (body.username || '').trim();
    const password = body.password || '';
    const displayName = (body.displayName || '').trim() || username;

    if (!username || username.length < 2 || username.length > 32) {
      res.status(400).json({ error: '用户名长度需在 2 至 32 位之间' });
      return;
    }
    if (!/^[a-zA-Z0-9_\u4e00-\u9fa5-]+$/.test(username)) {
      res.status(400).json({ error: '用户名仅支持中英文、数字、下划线和连字符' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: '密码至少需要 6 位字符' });
      return;
    }

    const exists = appDb.db
      .prepare('SELECT id FROM users WHERE tenant_id = ? AND username = ?')
      .get(DEFAULT_TENANT_ID, username);
    if (exists) {
      res.status(409).json({ error: '该用户名已被注册，请更换或直接登录' });
      return;
    }

    const now = new Date().toISOString();
    const userId = newId('usr');
    appDb.db
      .prepare(
        `INSERT INTO users (id, tenant_id, username, display_name, password_hash, role, auth_source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(userId, DEFAULT_TENANT_ID, username, displayName, hashPassword(password), 'teacher', 'local', now);

    appDb.ensureUserDefaults(DEFAULT_TENANT_ID, userId);

    const user: UserDTO = {
      id: userId,
      tenantId: DEFAULT_TENANT_ID,
      username,
      displayName,
      role: 'teacher',
      authSource: 'local',
      createdAt: now
    };
    issueSession(appDb, res, user);
    if ((req.cookies as Record<string, string> | undefined)?.[MANUAL_LOGOUT_COOKIE_NAME]) {
      res.clearCookie(MANUAL_LOGOUT_COOKIE_NAME, { path: '/' });
    }
    res.status(201).json({ user });
  });

  router.post('/login', (req, res) => {
    const body = (req.body || {}) as Partial<LoginRequest>;
    const username = (body.username || '').trim();
    const password = body.password || '';
    if (!username || !password) {
      res.status(400).json({ error: '请输入用户名和密码' });
      return;
    }

    const user = localAuth.authenticate({ tenantId: DEFAULT_TENANT_ID, username, password });
    if (!user) {
      res.status(401).json({ error: '用户名或密码不正确' });
      return;
    }

    const statusRow = appDb.db
      .prepare('SELECT disabled FROM users WHERE id = ?')
      .get(user.id) as { disabled?: number } | undefined;
    if (statusRow?.disabled) {
      res.status(403).json({ error: '该账号已被管理员停用，请联系管理员' });
      return;
    }

    appDb.ensureUserDefaults(user.tenantId, user.id);
    issueSession(appDb, res, user);
    if ((req.cookies as Record<string, string> | undefined)?.[MANUAL_LOGOUT_COOKIE_NAME]) {
      res.clearCookie(MANUAL_LOGOUT_COOKIE_NAME, { path: '/' });
    }
    res.json({ user });
  });

  router.post('/logout', (req, res) => {
    const token = extractToken(req);
    if (token) {
      appDb.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashToken(token));
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.cookie(MANUAL_LOGOUT_COOKIE_NAME, '1', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 24 * 60 * 60 * 1000
    });
    res.json({ ok: true });
  });

  return router;
}
