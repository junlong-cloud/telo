import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import type {
  BrowserInteractiveElementDTO,
  BrowserReadPageResponse,
  BrowserStateDTO,
  BrowserTabDTO
} from '@teachcub/shared';
import type { AuthedRequest } from './auth.js';

export interface AuthorizedExtTab {
  tabId: number;
  url: string;
  title: string;
  authorizedAt: string;
}

export interface BrowserExtStatusDTO {
  enabled: boolean;
  paired: boolean;
  connected: boolean;
  clientName: string | null;
  pairedAt: string | null;
  activeTabId: number | null;
  tabs: AuthorizedExtTab[];
  extensionDir: string;
  pendingCodeExpiresAt: string | null;
}

interface PersistedExtAuth {
  tokenHash: string;
  clientName: string;
  pairedAt: string;
}

interface PendingCommand {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const AUTH_FILENAME = 'browser-ext-auth.json';
const PAIR_CODE_TTL_MS = 5 * 60 * 1000;
const HEARTBEAT_MS = 20_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function isBrowserExtBridgeEnabled(): boolean {
  return (
    process.env.TELO_RUNTIME_TARGET === 'desktop' ||
    process.env.TELO_ALLOW_BROWSER_EXT === '1'
  );
}

function isLoopbackRemote(req: Request): boolean {
  const addr = String(req.socket?.remoteAddress || req.ip || '').trim();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function normalizePairCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function generateReadableCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]!;
  }
  return `${out.slice(0, 3)}-${out.slice(3)}`;
}

export function normalizeExtTargetUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('请输入要打开的网页地址');
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('网址格式不正确，请输入有效的 http:// 或 https:// 链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('浏览器扩展仅支持访问 http:// 或 https:// 网页');
  }
  return parsed.toString();
}

export class BrowserExtensionBridge {
  private readonly authFilePath: string;
  private readonly extensionDir: string;
  private auth: PersistedExtAuth | null = null;
  private pendingCode: { normalized: string; display: string; expiresAt: number } | null = null;
  private sseRes: Response | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly tabs = new Map<number, AuthorizedExtTab>();
  private activeTabId: number | null = null;
  private readonly pendingCalls = new Map<string, PendingCommand>();
  private lastSnapshot: {
    url: string;
    title: string;
    screenshotDataUrl: string | null;
    elements: BrowserInteractiveElementDTO[];
    content: string;
    updatedAt: string;
  } | null = null;

  constructor(opts: { dataDir: string; repoRoot: string }) {
    this.authFilePath = path.join(opts.dataDir, AUTH_FILENAME);
    this.extensionDir = path.join(opts.repoRoot, 'assets', 'browser-extension');
    this.loadAuth();
  }

  private loadAuth(): void {
    try {
      if (!fs.existsSync(this.authFilePath)) {
        this.auth = null;
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.authFilePath, 'utf8')) as Partial<PersistedExtAuth>;
      if (typeof raw.tokenHash === 'string' && raw.tokenHash.length === 64) {
        this.auth = {
          tokenHash: raw.tokenHash,
          clientName: typeof raw.clientName === 'string' && raw.clientName ? raw.clientName : 'Chrome / Edge 扩展',
          pairedAt: typeof raw.pairedAt === 'string' ? raw.pairedAt : new Date().toISOString()
        };
      }
    } catch {
      this.auth = null;
    }
  }

  private saveAuth(next: PersistedExtAuth | null): void {
    this.auth = next;
    try {
      if (!next) {
        if (fs.existsSync(this.authFilePath)) {
          fs.unlinkSync(this.authFilePath);
        }
        return;
      }
      fs.mkdirSync(path.dirname(this.authFilePath), { recursive: true });
      fs.writeFileSync(this.authFilePath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore fs permission edge cases
    }
  }

  getStatus(): BrowserExtStatusDTO {
    const now = Date.now();
    const pendingValid = this.pendingCode && this.pendingCode.expiresAt > now ? this.pendingCode : null;
    return {
      enabled: isBrowserExtBridgeEnabled(),
      paired: Boolean(this.auth),
      connected: Boolean(this.sseRes && !this.sseRes.writableEnded && !this.sseRes.destroyed),
      clientName: this.auth?.clientName ?? null,
      pairedAt: this.auth?.pairedAt ?? null,
      activeTabId: this.activeTabId,
      tabs: Array.from(this.tabs.values()),
      extensionDir: this.extensionDir,
      pendingCodeExpiresAt: pendingValid ? new Date(pendingValid.expiresAt).toISOString() : null
    };
  }

  createPairingCode(): { code: string; expiresAt: string } {
    const display = generateReadableCode();
    const expiresAt = Date.now() + PAIR_CODE_TTL_MS;
    this.pendingCode = {
      normalized: normalizePairCode(display),
      display,
      expiresAt
    };
    return { code: display, expiresAt: new Date(expiresAt).toISOString() };
  }

  exchangePairingCode(rawCode: string, clientName?: string): { ok: true; token: string } | { ok: false; error: string } {
    const now = Date.now();
    if (!this.pendingCode || this.pendingCode.expiresAt <= now) {
      this.pendingCode = null;
      return { ok: false, error: '配对码已过期或尚未生成，请在 Telo 设置中重新生成配对码' };
    }
    const inputNorm = normalizePairCode(rawCode);
    const expectedBuf = Buffer.from(this.pendingCode.normalized, 'utf8');
    const actualBuf = Buffer.from(inputNorm, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return { ok: false, error: '配对码不正确，请核对后重试' };
    }
    // Single-use pairing code consumed immediately
    this.pendingCode = null;
    const token = `telo_bext_${crypto.randomBytes(24).toString('hex')}`;
    const safeName = String(clientName || 'Chrome / Edge 扩展').trim().slice(0, 60) || 'Chrome / Edge 扩展';
    this.disconnectStream('repaired');
    this.saveAuth({
      tokenHash: hashToken(token),
      clientName: safeName,
      pairedAt: new Date().toISOString()
    });
    return { ok: true, token };
  }

  verifyBearerToken(authHeader: string | undefined): boolean {
    if (!this.auth || !authHeader) return false;
    const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!m || !m[1]) return false;
    const actual = Buffer.from(hashToken(m[1].trim()), 'hex');
    const expected = Buffer.from(this.auth.tokenHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  revokePairing(): void {
    this.pendingCode = null;
    this.disconnectStream('revoked');
    this.tabs.clear();
    this.activeTabId = null;
    this.lastSnapshot = null;
    this.saveAuth(null);
  }

  attachStream(res: Response): void {
    this.disconnectStream('replaced');
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    this.sseRes = res;
    try {
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, connectedAt: new Date().toISOString() })}\n\n`);
    } catch {
      this.disconnectStream('write_failed');
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      if (!this.sseRes || this.sseRes.writableEnded || this.sseRes.destroyed) {
        this.disconnectStream('closed');
        return;
      }
      try {
        this.sseRes.write(`: ping ${Date.now()}\n\n`);
      } catch {
        this.disconnectStream('ping_failed');
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();

    res.on('close', () => {
      if (this.sseRes === res) {
        this.disconnectStream('client_closed');
      }
    });
  }

  private disconnectStream(reason: string): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.sseRes) {
      const old = this.sseRes;
      this.sseRes = null;
      try {
        if (!old.writableEnded && !old.destroyed) {
          old.end();
        }
      } catch {
        // ignore
      }
    }
    for (const [reqId, pending] of this.pendingCalls.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`浏览器扩展连接已断开（${reason}）`));
      this.pendingCalls.delete(reqId);
    }
    if (reason === 'revoked' || reason === 'client_closed') {
      this.tabs.clear();
      this.activeTabId = null;
    }
  }

  updateAuthorizedTabs(rawTabs: unknown, preferredActiveTabId?: unknown): AuthorizedExtTab[] {
    const next = new Map<number, AuthorizedExtTab>();
    if (Array.isArray(rawTabs)) {
      for (const item of rawTabs) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const tabId = Number(r.tabId);
        if (!Number.isInteger(tabId) || tabId <= 0) continue;
        const url = typeof r.url === 'string' ? r.url.slice(0, 2048) : '';
        const title = typeof r.title === 'string' ? r.title.slice(0, 300) : url || `标签页 ${tabId}`;
        next.set(tabId, {
          tabId,
          url,
          title,
          authorizedAt:
            typeof r.authorizedAt === 'string'
              ? r.authorizedAt
              : this.tabs.get(tabId)?.authorizedAt || new Date().toISOString()
        });
      }
    }
    this.tabs.clear();
    for (const [k, v] of next.entries()) {
      this.tabs.set(k, v);
    }
    const pref = Number(preferredActiveTabId);
    if (Number.isInteger(pref) && this.tabs.has(pref)) {
      this.activeTabId = pref;
    } else if (this.activeTabId !== null && this.tabs.has(this.activeTabId)) {
      // keep existing active tab
    } else {
      const first = Array.from(this.tabs.keys())[0] ?? null;
      this.activeTabId = first;
    }
    return Array.from(this.tabs.values());
  }

  selectActiveTab(tabId: number): boolean {
    if (!this.tabs.has(tabId)) return false;
    this.activeTabId = tabId;
    return true;
  }

  hasAuthorizedTab(): boolean {
    return Boolean(
      isBrowserExtBridgeEnabled() &&
        this.sseRes &&
        !this.sseRes.writableEnded &&
        !this.sseRes.destroyed &&
        this.activeTabId !== null &&
        this.tabs.has(this.activeTabId)
    );
  }

  resolveCommandResult(payload: {
    requestId?: string;
    ok?: boolean;
    data?: Record<string, unknown>;
    error?: string;
  }): boolean {
    const reqId = String(payload.requestId || '').trim();
    const pending = this.pendingCalls.get(reqId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingCalls.delete(reqId);
    if (payload.ok) {
      pending.resolve(payload.data || {});
    } else {
      pending.reject(new Error(String(payload.error || '浏览器扩展执行失败')));
    }
    return true;
  }

  async dispatchCommand(
    op: 'read' | 'click' | 'type' | 'scroll' | 'navigate' | 'back' | 'forward' | 'reload' | 'screenshot',
    params: Record<string, unknown> = {},
    timeoutMs = 15_000
  ): Promise<Record<string, unknown>> {
    if (!this.hasAuthorizedTab() || !this.sseRes || this.activeTabId === null) {
      throw new Error('当前没有已授权的 Chrome / Edge 标签页，请先在浏览器扩展中点击「交给 Telo」');
    }
    const requestId = `bext_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const targetTabId = this.activeTabId;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(requestId);
        reject(new Error('浏览器扩展响应超时，请确认浏览器窗口未最小化且扩展已连接'));
      }, timeoutMs);
      this.pendingCalls.set(requestId, { resolve, reject, timer });
      try {
        this.sseRes!.write(
          `event: command\ndata: ${JSON.stringify({ requestId, tabId: targetTabId, op, params })}\n\n`
        );
      } catch (err) {
        clearTimeout(timer);
        this.pendingCalls.delete(requestId);
        reject(err instanceof Error ? err : new Error('向浏览器扩展发送指令失败'));
      }
    });
  }

  private normalizeElements(raw: unknown): BrowserInteractiveElementDTO[] {
    if (!Array.isArray(raw)) return [];
    const out: BrowserInteractiveElementDTO[] = [];
    for (const item of raw.slice(0, 60)) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const ref = typeof r.ref === 'string' ? r.ref : '';
      if (!ref) continue;
      out.push({
        index: out.length + 1,
        ref,
        tag: typeof r.tag === 'string' ? r.tag : 'element',
        role: typeof r.role === 'string' && r.role ? r.role : undefined,
        text: typeof r.text === 'string' ? r.text.slice(0, 120) : '',
        placeholder: typeof r.placeholder === 'string' ? r.placeholder.slice(0, 80) : undefined,
        href: typeof r.href === 'string' ? r.href.slice(0, 260) : undefined,
        selector: typeof r.selector === 'string' && r.selector ? r.selector : `[data-telo-ref="${ref}"]`,
        type: typeof r.inputType === 'string' ? r.inputType : typeof r.type === 'string' ? r.type : undefined
      });
    }
    return out;
  }

  buildStateFromExtPayload(data: Record<string, unknown>, actionHint: string): BrowserStateDTO {
    const activeTab = this.activeTabId !== null ? this.tabs.get(this.activeTabId) : null;
    const url = typeof data.url === 'string' && data.url ? data.url : activeTab?.url || '';
    const title = typeof data.title === 'string' && data.title ? data.title : activeTab?.title || url;
    const content = typeof data.content === 'string' ? data.content : '';
    const screenshotDataUrl =
      typeof data.screenshotDataUrl === 'string' && data.screenshotDataUrl.startsWith('data:image/')
        ? data.screenshotDataUrl
        : this.lastSnapshot?.screenshotDataUrl ?? null;
    const elements = this.normalizeElements(data.elements);
    const updatedAt = new Date().toISOString();

    if (activeTab) {
      activeTab.url = url;
      activeTab.title = title;
    }
    this.lastSnapshot = { url, title, screenshotDataUrl, elements, content, updatedAt };

    const tabsDto: BrowserTabDTO[] = Array.from(this.tabs.values()).map((t) => ({
      id: `ext-${t.tabId}`,
      url: t.url,
      title: `[浏览器扩展] ${t.title}`,
      active: t.tabId === this.activeTabId
    }));

    return {
      active: true,
      url,
      title: `[已登录浏览器] ${title}`,
      loading: false,
      canGoBack: true,
      canGoForward: true,
      viewportWidth: 1280,
      viewportHeight: 800,
      screenshotDataUrl,
      textExcerpt: content.slice(0, 800),
      tabs: tabsDto,
      activeTabId: this.activeTabId !== null ? `ext-${this.activeTabId}` : null,
      elements,
      needsHumanTakeover: false,
      humanTakeoverReason: null,
      persistentProfile: true,
      lastActionHint: `${actionHint}（来自你的 Chrome / Edge 已授权标签页）`,
      updatedAt,
      error: null
    };
  }

  buildReadResponseFromExtPayload(data: Record<string, unknown>): BrowserReadPageResponse {
    const activeTab = this.activeTabId !== null ? this.tabs.get(this.activeTabId) : null;
    const url = typeof data.url === 'string' && data.url ? data.url : activeTab?.url || '';
    const title = typeof data.title === 'string' && data.title ? data.title : activeTab?.title || url;
    const content = typeof data.content === 'string' ? data.content : '';
    const elements = this.normalizeElements(data.elements);
    const updatedAt = new Date().toISOString();
    if (activeTab) {
      activeTab.url = url;
      activeTab.title = title;
    }
    this.lastSnapshot = {
      url,
      title,
      screenshotDataUrl:
        typeof data.screenshotDataUrl === 'string' && data.screenshotDataUrl.startsWith('data:image/')
          ? data.screenshotDataUrl
          : this.lastSnapshot?.screenshotDataUrl ?? null,
      elements,
      content,
      updatedAt
    };
    return {
      active: true,
      url,
      title,
      content,
      elements,
      needsHumanTakeover: false,
      humanTakeoverReason: null,
      updatedAt
    };
  }

  getCachedState(): BrowserStateDTO {
    const activeTab = this.activeTabId !== null ? this.tabs.get(this.activeTabId) : null;
    return this.buildStateFromExtPayload(
      {
        url: this.lastSnapshot?.url || activeTab?.url || '',
        title: this.lastSnapshot?.title || activeTab?.title || '',
        content: this.lastSnapshot?.content || '',
        screenshotDataUrl: this.lastSnapshot?.screenshotDataUrl || null,
        elements: this.lastSnapshot?.elements || []
      },
      '已接管外部浏览器标签页'
    );
  }

  close(): void {
    this.disconnectStream('shutdown');
  }
}

/**
 * Loopback-only public endpoints consumed by the Chrome / Edge MV3 extension.
 * Protected by single-use pairing code -> long-lived SHA-256 Bearer token.
 */
export function createBrowserExtPublicRouter(bridge: BrowserExtensionBridge): Router {
  const router = Router();

  router.use((req, res, next) => {
    const origin = String(req.headers.origin || '');
    if (
      origin.startsWith('chrome-extension://') ||
      origin.startsWith('moz-extension://') ||
      origin.startsWith('http://127.0.0.1') ||
      origin.startsWith('http://localhost')
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    if (!isBrowserExtBridgeEnabled()) {
      res.status(403).json({ error: '仅 Telo 桌面端本机模式开放浏览器扩展桥接' });
      return;
    }
    if (!isLoopbackRemote(req)) {
      res.status(403).json({ error: '浏览器扩展桥接仅允许本机回环地址访问' });
      return;
    }
    next();
  });

  router.get('/ping', (_req, res) => {
    const st = bridge.getStatus();
    res.json({
      ok: true,
      brand: 'Telo',
      extBridge: true,
      enabled: st.enabled,
      paired: st.paired,
      connected: st.connected
    });
  });

  router.post('/pair', (req, res) => {
    const body = (req.body || {}) as { code?: string; clientName?: string };
    const result = bridge.exchangePairingCode(body.code || '', body.clientName);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, token: result.token });
  });

  router.get('/stream', (req, res) => {
    if (!bridge.verifyBearerToken(req.headers.authorization)) {
      res.status(401).json({ error: '浏览器扩展未配对或令牌已失效，请重新配对' });
      return;
    }
    bridge.attachStream(res);
  });

  router.post('/tabs', (req, res) => {
    if (!bridge.verifyBearerToken(req.headers.authorization)) {
      res.status(401).json({ error: '浏览器扩展未配对或令牌已失效' });
      return;
    }
    const body = (req.body || {}) as { tabs?: unknown; activeTabId?: unknown };
    const tabs = bridge.updateAuthorizedTabs(body.tabs, body.activeTabId);
    res.json({ ok: true, tabs, activeTabId: bridge.getStatus().activeTabId });
  });

  router.post('/result', (req, res) => {
    if (!bridge.verifyBearerToken(req.headers.authorization)) {
      res.status(401).json({ error: '浏览器扩展未配对或令牌已失效' });
      return;
    }
    const body = (req.body || {}) as {
      requestId?: string;
      ok?: boolean;
      data?: Record<string, unknown>;
      error?: string;
    };
    const matched = bridge.resolveCommandResult(body);
    res.json({ ok: true, matched });
  });

  return router;
}

/**
 * Authenticated Telo UI endpoints for viewing extension status, generating pairing codes,
 * switching active authorized tab, and revoking pairing.
 */
export function createBrowserExtAdminRouter(bridge: BrowserExtensionBridge): Router {
  const router = Router();

  const ensureDesktopOnly = (_req: AuthedRequest, res: Response, next: () => void) => {
    if (!isBrowserExtBridgeEnabled()) {
      res.status(403).json({ error: '浏览器扩展桥接仅在 Telo 桌面端本机模式下可用' });
      return;
    }
    next();
  };

  router.get('/browser/extension/status', ensureDesktopOnly, (_req: AuthedRequest, res) => {
    res.json({ extension: bridge.getStatus() });
  });

  router.post('/browser/extension/pair-code', ensureDesktopOnly, (_req: AuthedRequest, res) => {
    const pair = bridge.createPairingCode();
    res.json({ ...pair, extension: bridge.getStatus() });
  });

  router.post('/browser/extension/select-tab', ensureDesktopOnly, (req: AuthedRequest, res) => {
    const tabId = Number((req.body as { tabId?: unknown } | undefined)?.tabId);
    if (!Number.isInteger(tabId) || !bridge.selectActiveTab(tabId)) {
      res.status(404).json({ error: '未找到对应的已授权标签页' });
      return;
    }
    res.json({ ok: true, extension: bridge.getStatus() });
  });

  router.post('/browser/extension/revoke', ensureDesktopOnly, (_req: AuthedRequest, res) => {
    bridge.revokePairing();
    res.json({ ok: true, extension: bridge.getStatus() });
  });

  return router;
}
