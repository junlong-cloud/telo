import dns from 'node:dns/promises';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { Router } from 'express';
import type {
  BrowserActionRequest,
  BrowserInteractiveElementDTO,
  BrowserReadPageResponse,
  BrowserStateDTO,
  BrowserTabDTO,
  WebSearchResultDTO
} from '@teachcub/shared';
import type { AuthedRequest } from './auth.js';
import type { AppDatabase } from './db.js';
import { readProjectFileBufferForUser } from './files.js';
import { normalizeExtTargetUrl, type BrowserExtensionBridge } from './browser-ext-bridge.js';

const VIEWPORT_WIDTH = 1024;
const VIEWPORT_HEIGHT = 720;
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;
const MAX_READ_CHARS = 8000;
const MAX_EXCERPT_CHARS = 800;
const MAX_ELEMENTS = 40;
const MAX_EXTERNAL_TABS = 5;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export interface BrowserEngineOptions {
  profilesDir?: string;
  extBridge?: BrowserExtensionBridge;
}

export class BrowserValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BrowserValidationError';
  }
}

export class BrowserUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'BrowserUnavailableError';
  }
}

interface PwLocator {
  first(): PwLocator;
  count?(): Promise<number>;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  or(other: PwLocator): PwLocator;
}

interface PwRoute {
  request(): { url(): string; isNavigationRequest(): boolean };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

interface PwPage {
  goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  setContent(html: string, options?: { waitUntil?: string; timeout?: number }): Promise<void>;
  goBack(options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  goForward(options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  reload(options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  bringToFront?(): Promise<void>;
  waitForLoadState(state?: string, options?: { timeout?: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options?: { type?: 'jpeg' | 'png'; quality?: number }): Promise<Buffer>;
  evaluate<T>(fn: (...args: any[]) => T, arg?: unknown): Promise<T>;
  url(): string;
  title(): Promise<string>;
  locator(selector: string): PwLocator;
  getByRole(role: string, options?: { name?: string | RegExp }): PwLocator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  mouse: {
    click(x: number, y: number): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  keyboard: {
    type(text: string, options?: { delay?: number }): Promise<void>;
    press(key: string): Promise<void>;
  };
  route(url: string, handler: (route: PwRoute) => Promise<void> | void): Promise<void>;
  on(event: string, listener: (...args: any[]) => void): void;
  mainFrame(): unknown;
  isClosed(): boolean;
  close(): Promise<void>;
}

interface PwContext {
  newPage(): Promise<PwPage>;
  pages?(): PwPage[];
  close(): Promise<void>;
}

interface PwBrowser {
  newContext(options?: Record<string, unknown>): Promise<PwContext>;
  isConnected(): boolean;
  close(): Promise<void>;
}

interface PwModule {
  chromium: {
    launch(options?: Record<string, unknown>): Promise<PwBrowser>;
    launchPersistentContext?(userDataDir: string, options?: Record<string, unknown>): Promise<PwContext>;
  };
}

interface BrowserTabState {
  id: string;
  page: PwPage;
  virtualUrl: string | null;
  virtualTitle: string | null;
  title: string;
  url: string;
  loading: boolean;
  history: string[];
  historyIndex: number;
  refMap: Map<string, BrowserInteractiveElementDTO>;
}

interface UserBrowserSession {
  userId: string;
  context: PwContext;
  persistentProfile: boolean;
  isPersistentContext: boolean;
  tabs: BrowserTabState[];
  activeTabId: string;
  tabSeq: number;
  lastUsedAt: number;
  lastState: BrowserStateDTO;
}

// ============================================================================
// SSRF & URL Safety Guards
// ============================================================================

const FORBIDDEN_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200',
  '0.0.0.0',
  '::',
  '::0'
]);

const FORBIDDEN_SCHEME_RE =
  /^(file|javascript|data|vbscript|blob|ftp|ftps|chrome|edge|about|view-source|ws|wss|gopher|dict|ldap|ldaps):/i;

function isLocalBrowserAllowed(): boolean {
  const val = String(process.env.TELO_ALLOW_LOCAL_BROWSER || '').trim().toLowerCase();
  return val === '1' || val === 'true' || val === 'yes';
}

function getAllowedLocalPorts(): Set<string> {
  const raw = String(process.env.TELO_LOCAL_PREVIEW_PORTS || '').trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
  );
}

function normalizeIpLiteral(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx >= 0) {
    host = host.slice(0, zoneIdx);
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice(7);
    if (net.isIPv4(mapped)) return mapped;
    // Handle hex-encoded IPv4-mapped IPv6 like ::ffff:7f00:1 or ::ffff:a9fe:a9fe
    const hexParts = mapped.split(':');
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]!) && /^[0-9a-f]{1,4}$/.test(hexParts[1]!)) {
      const hi = parseInt(hexParts[0]!, 16);
      const lo = parseInt(hexParts[1]!, 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return host;
}

function isForbiddenIp(rawIp: string, allowLoopback: boolean): boolean {
  const ip = normalizeIpLiteral(rawIp);
  const ipVer = net.isIP(ip);
  if (ipVer === 4) {
    const parts = ip.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts as [number, number, number, number];
    if (a === 127) return !allowLoopback; // Loopback 127.0.0.0/8
    if (a === 0) return true; // Unspecified 0.0.0.0/8
    if (a === 10) return true; // RFC1918 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Alibaba metadata 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local & cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
    if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (ipVer === 6) {
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return !allowLoopback;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true; // fe80::/10 link-local
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // fc00::/7 ULA (incl. fd00:ec2::254)
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true; // multicast
    return false;
  }
  return false;
}

export function validateBrowserUrlSync(rawUrl: string): URL {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new BrowserValidationError('请输入有效的网页地址（支持 http:// 或 https://）');
  }
  if (FORBIDDEN_SCHEME_RE.test(trimmed)) {
    throw new BrowserValidationError('出于安全限制，仅允许访问 http:// 或 https:// 协议的网页地址');
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    // Reject strings containing unknown schemes like foo:bar or whitespace
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) && !/^[a-zA-Z0-9.-]+:\d+(\/|$)/.test(candidate)) {
      throw new BrowserValidationError('出于安全限制，仅允许访问 http:// 或 https:// 协议的网页地址');
    }
    if (/\s/.test(candidate)) {
      throw new BrowserValidationError('网址格式不正确，请检查是否包含空格或非法字符');
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BrowserValidationError(`无效的网页地址：${trimmed}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrowserValidationError('出于安全限制，仅允许访问 http:// 或 https:// 协议的网页地址');
  }

  const host = normalizeIpLiteral(parsed.hostname);
  if (!host) {
    throw new BrowserValidationError('网址缺少有效的主机名');
  }

  if (FORBIDDEN_HOSTNAMES.has(host)) {
    throw new BrowserValidationError('出于网络安全策略，禁止访问云元数据接口或受限地址');
  }

  if (
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa')
  ) {
    throw new BrowserValidationError('出于网络安全策略，禁止访问局域网或内部域名地址');
  }

  const allowedPorts = getAllowedLocalPorts();
  const explicitPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const allowLoopback = isLocalBrowserAllowed() || (Boolean(parsed.port) && allowedPorts.has(explicitPort));

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (!allowLoopback) {
      throw new BrowserValidationError(
        '出于安全策略，默认禁止访问本机回环地址（如需本地预览测试，请设置环境变量 TELO_ALLOW_LOCAL_BROWSER=1）'
      );
    }
    return parsed;
  }

  if (net.isIP(host)) {
    if (isForbiddenIp(host, allowLoopback)) {
      throw new BrowserValidationError('出于网络安全策略，禁止访问内网 IP、本机敏感地址或云元数据接口');
    }
    return parsed;
  }

  return parsed;
}

export async function assertSafeBrowserUrl(rawUrl: string): Promise<URL> {
  const parsed = validateBrowserUrlSync(rawUrl);
  const host = normalizeIpLiteral(parsed.hostname);
  if (host === 'localhost' || host.endsWith('.localhost') || net.isIP(host)) {
    return parsed;
  }

  const allowedPorts = getAllowedLocalPorts();
  const explicitPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const allowLoopback = isLocalBrowserAllowed() || (Boolean(parsed.port) && allowedPorts.has(explicitPort));

  try {
    const records = await Promise.race([
      dns.lookup(host, { all: true }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800))
    ]);
    if (Array.isArray(records)) {
      for (const rec of records) {
        if (isForbiddenIp(rec.address, allowLoopback)) {
          throw new BrowserValidationError('目标域名解析指向受限内网或元数据地址，已自动拦截');
        }
      }
    }
  } catch (err) {
    if (err instanceof BrowserValidationError) throw err;
    // Ignore transient DNS lookup failure here; downstream fetch/Playwright will handle or report network error.
  }

  return parsed;
}

// ============================================================================
// Lazy Playwright Loader
// ============================================================================

let cachedPlaywrightPromise: Promise<PwModule> | null = null;

async function loadPlaywright(): Promise<PwModule> {
  if (!cachedPlaywrightPromise) {
    cachedPlaywrightPromise = (async () => {
      const req = createRequire(import.meta.url);
      const explicitEnv = String(process.env.PLAYWRIGHT_PATH || '').trim();
      const appDataPath = process.env.APPDATA
        ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'playwright')
        : '';
      const globalCandidates = [
        explicitEnv,
        appDataPath,
        '/usr/local/lib/node_modules/playwright',
        '/usr/lib/node_modules/playwright'
      ].filter(Boolean);

      // 1. Explicit env path first if configured
      if (explicitEnv) {
        try {
          const mod = req(explicitEnv) as Partial<PwModule>;
          if (typeof mod?.chromium?.launch === 'function') return mod as PwModule;
        } catch {
          // fall through to other candidates
        }
      }

      // 2. Standard module resolution (workspace/local node_modules)
      for (const pkgName of ['playwright', 'playwright-core']) {
        try {
          const mod = (await import(pkgName)) as Partial<PwModule> & { default?: Partial<PwModule> };
          const resolved = typeof mod?.chromium?.launch === 'function' ? mod : mod?.default;
          if (typeof resolved?.chromium?.launch === 'function') return resolved as PwModule;
        } catch {
          // continue
        }
      }

      // 3. Global npm installation paths
      for (const candidate of globalCandidates) {
        if (!fs.existsSync(candidate)) continue;
        try {
          const mod = req(candidate) as Partial<PwModule>;
          if (typeof mod?.chromium?.launch === 'function') return mod as PwModule;
        } catch {
          // continue
        }
      }

      throw new BrowserUnavailableError(
        '本机 Playwright 浏览器引擎暂不可用（未找到已安装的 playwright 或 Chromium 内核，请安装全局 playwright 或配置 PLAYWRIGHT_PATH 环境变量）'
      );
    })();

    // Don't permanently cache load failures so user installing playwright later can recover without restart
    cachedPlaywrightPromise.catch(() => {
      cachedPlaywrightPromise = null;
    });
  }
  return cachedPlaywrightPromise;
}

// ============================================================================
// HTML Cleaning & Lightweight Web Search / Fetch
// ============================================================================

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripHtmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]!.replace(/\s+/g, ' ').trim()) : '';

  const baseCleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const normalizeText = (raw: string): string =>
    decodeHtmlEntities(
      raw
        .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/\r\n/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  // Strip repetitive site chrome (<nav>/<footer>/<aside>) when substantive body remains to save tokens
  const withoutChrome = baseCleaned.replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const leanText = normalizeText(withoutChrome);
  const text = leanText.length >= 200 ? leanText : normalizeText(baseCleaned);

  return { title, text };
}

function decodeDuckDuckGoRedirectUrl(rawHref: string): string {
  try {
    const normalized = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
    const u = new URL(normalized, 'https://html.duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    return u.toString();
  } catch {
    return rawHref;
  }
}

function cleanHtmlFragment(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export function parseBaiduHtml(html: string, limit: number): WebSearchResultDTO[] {
  const results: WebSearchResultDTO[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/(?=<div[^>]*class="[^"]*\bresult\b[^"]*\bc-container\b[^"]*")/i).slice(1);
  for (const block of blocks) {
    if (results.length >= limit) break;
    const h3Match = block.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!h3Match) continue;
    const title = cleanHtmlFragment(h3Match[2] || '');
    if (!title) continue;

    // Prefer Baidu's `mu="..."` direct target URL over opaque /link?url= redirector
    const muMatch = block.match(/\bmu="([^"]+)"/i);
    const rawMu = muMatch ? decodeHtmlEntities(muMatch[1]!).trim() : '';
    const rawHref = decodeHtmlEntities(h3Match[1]!).trim();
    const isNoiseMu =
      !rawMu ||
      /^https?:\/\/[^/]*(?:recommend_list|nourl\.ubs)\.baidu\.com/i.test(rawMu);
    const candidateUrl = !isNoiseMu && /^https?:\/\//i.test(rawMu) ? rawMu : rawHref;
    if (!/^https?:\/\//i.test(candidateUrl)) continue;
    if (/^https?:\/\/[^/]*(?:recommend_list|nourl\.ubs)\.baidu\.com/i.test(candidateUrl)) continue;
    if (seen.has(candidateUrl)) continue;

    const snipMatch =
      block.match(
        /class="[^"]*(?:content-right_|c-abstract|summary-text|c-font-normal)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i
      ) || block.match(/<span[^>]*class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const snippet = snipMatch ? cleanHtmlFragment(snipMatch[1] || '').slice(0, 260) : '';

    seen.add(candidateUrl);
    results.push({ title, url: candidateUrl, snippet, source: 'baidu' });
  }
  return results;
}

export function parseSogouHtml(html: string, limit: number): WebSearchResultDTO[] {
  const results: WebSearchResultDTO[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/(?=<div[^>]*class="[^"]*\bvrwrap\b[^"]*")/i).slice(1);

  for (const block of blocks) {
    if (results.length >= limit) break;
    let title = '';
    let url = '';
    let snippet = '';

    // 1. Prefer Sogou's clean embedded JSON card payload (<script type="application/json">{url, title, content}</script>)
    const jsonMatch = block.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
    if (jsonMatch?.[1]) {
      try {
        const parsed = JSON.parse(jsonMatch[1]) as {
          url?: string;
          title?: string;
          content?: string;
          summary?: string;
          date?: string;
        };
        if (parsed && typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url)) {
          url = parsed.url.trim();
        }
        if (parsed && typeof parsed.title === 'string') {
          title = cleanHtmlFragment(parsed.title);
        }
        if (parsed && (typeof parsed.content === 'string' || typeof parsed.summary === 'string')) {
          const body = cleanHtmlFragment(parsed.content || parsed.summary || '');
          const datePrefix = parsed.date ? `${String(parsed.date).trim()} · ` : '';
          snippet = `${datePrefix}${body}`.slice(0, 260);
        }
      } catch {
        // fall through to HTML regex
      }
    }

    // 2. HTML fallback inside vrwrap
    if (!title || !url) {
      const h3Match = block.match(/<h3[^>]*class="[^"]*vr-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (h3Match) {
        if (!title) title = cleanHtmlFragment(h3Match[2] || '');
        if (!url) {
          const rawHref = decodeHtmlEntities(h3Match[1] || '').trim();
          const dataUrl = block.match(/data-url="([^"]+)"/i)?.[1] || '';
          const picked = /^https?:\/\//i.test(dataUrl)
            ? dataUrl
            : rawHref.startsWith('/link?')
              ? `https://www.sogou.com${rawHref}`
              : rawHref;
          if (/^https?:\/\//i.test(picked)) url = picked;
        }
      }
    }
    if (!snippet) {
      const snipMatch = block.match(
        /class="[^"]*(?:card_normal_result__summary|star-wiki|space-txt|text-layout|str_info)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p|span)>/i
      );
      if (snipMatch?.[1]) {
        snippet = cleanHtmlFragment(snipMatch[1]).slice(0, 260);
      }
    }

    if (!title || !url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    results.push({ title, url, snippet, source: 'sogou' });
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string, limit: number): WebSearchResultDTO[] {
  const results: WebSearchResultDTO[] = [];
  const seen = new Set<string>();
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
  const snippets: string[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = snippetRe.exec(html)) !== null) {
    const raw = sm[1] || sm[2] || '';
    snippets.push(cleanHtmlFragment(raw).slice(0, 260));
  }

  let lm: RegExpExecArray | null;
  let idx = 0;
  while ((lm = linkRe.exec(html)) !== null && results.length < limit) {
    const rawHref = decodeHtmlEntities(lm[1]!);
    const url = decodeDuckDuckGoRedirectUrl(rawHref);
    const title = cleanHtmlFragment(lm[2]!);
    const snippet = snippets[idx] || '';
    idx += 1;
    if (!/^https?:\/\//i.test(url) || !title || seen.has(url)) continue;
    seen.add(url);
    results.push({ title, url, snippet, source: 'duckduckgo' });
  }
  return results;
}

function extractQueryTerms(query: string): { siteFilter: string | null; terms: string[] } {
  const siteMatch = query.match(/\bsite:([a-z0-9.-]+)/i);
  const siteFilter = siteMatch ? siteMatch[1]!.toLowerCase() : null;
  const stripped = query
    .replace(/\bsite:[a-z0-9.-]+/gi, ' ')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, ' ')
    .trim();

  const rawParts = stripped.split(/\s+/).filter(Boolean);
  const terms: string[] = [];
  const pushUnique = (t: string) => {
    const low = t.toLowerCase();
    if (low.length < 2) return;
    if (!terms.includes(low)) terms.push(low);
  };

  for (const part of rawParts) {
    if (/[\u4e00-\u9fa5]/.test(part)) {
      if (part.length <= 4) {
        pushUnique(part);
      } else {
        // Split longer Chinese compound phrases into overlapping 2-char anchors (e.g. 职业院校 / 培养方案 / 指导意见)
        pushUnique(part.slice(0, 2));
        pushUnique(part.slice(-2));
        if (part.length >= 6) {
          const mid = Math.floor(part.length / 2) - 1;
          pushUnique(part.slice(mid, mid + 2));
        }
      }
    } else if (part.length >= 3) {
      pushUnique(part);
    }
  }
  return { siteFilter, terms: terms.slice(0, 10) };
}

/**
 * Relevance guard that catches silent search-engine degradation / query truncation
 * (e.g., returning generic province encyclopedia / map / tourism links for a policy query).
 */
export function evaluateSearchRelevance(
  query: string,
  results: WebSearchResultDTO[]
): { relevant: boolean; score: number } {
  if (results.length === 0) return { relevant: false, score: 0 };
  const { siteFilter, terms } = extractQueryTerms(query);
  if (siteFilter) {
    const siteHits = results.filter((r) => r.url.toLowerCase().includes(siteFilter)).length;
    if (siteHits === 0) return { relevant: false, score: 0 };
  }
  if (terms.length === 0) return { relevant: true, score: 1 };

  const distinctMatched = new Set<string>();
  let bestSingleItemHits = 0;
  let totalItemScore = 0;
  for (const item of results.slice(0, 6)) {
    const haystack = `${item.title} ${item.snippet} ${item.url}`.toLowerCase();
    let itemHits = 0;
    for (const term of terms) {
      if (haystack.includes(term)) {
        itemHits += 1;
        distinctMatched.add(term);
      }
    }
    if (itemHits > bestSingleItemHits) bestSingleItemHits = itemHits;
    totalItemScore += itemHits;
  }

  const minDistinctRequired = terms.length >= 3 ? 2 : 1;
  const minSingleRequired = terms.length >= 3 ? 2 : 1;
  const relevant = distinctMatched.size >= minDistinctRequired && bestSingleItemHits >= minSingleRequired;
  return { relevant, score: distinctMatched.size * 10 + bestSingleItemHits * 5 + totalItemScore };
}

export type WebSearchProvider = 'free' | 'bocha' | 'tavily';

export function decodeResponseBuffer(buf: ArrayBuffer | Uint8Array, contentType = ''): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const ctMatch = contentType.match(/charset\s*=\s*["']?([a-z0-9._-]+)/i);
  let charset = (ctMatch?.[1] || '').toLowerCase();

  if (!charset) {
    const headLatin = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
    const metaMatch =
      headLatin.match(/<meta[^>]+charset\s*=\s*["']?([a-z0-9._-]+)/i) ||
      headLatin.match(/content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9._-]+)/i);
    if (metaMatch?.[1]) {
      charset = metaMatch[1].toLowerCase();
    }
  }

  if (charset === 'gb2312' || charset === 'gbk' || charset === 'gb18030' || charset === 'x-gbk') {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      // fall through to utf-8
    }
  }

  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const badUtf8Count = (utf8Text.match(/\uFFFD/g) || []).length;
  if (badUtf8Count >= 6) {
    try {
      const gbkText = new TextDecoder('gb18030').decode(bytes);
      const badGbkCount = (gbkText.match(/\uFFFD/g) || []).length;
      if (badGbkCount < badUtf8Count) return gbkText;
    } catch {
      // ignore if gb18030 decoder unavailable
    }
  }
  return utf8Text;
}

export interface WebSearchOptions {
  provider?: WebSearchProvider;
  apiKey?: string;
  bochaEndpoint?: string;
  tavilyEndpoint?: string;
}

export interface WebSearchResponse {
  query: string;
  results: WebSearchResultDTO[];
  engine: 'bocha' | 'tavily' | 'baidu' | 'sogou' | 'duckduckgo' | 'none';
  fallbackUsed?: boolean;
  note?: string;
}

// ============================================================================
// BrowserEngineManager
// ============================================================================

function buildInactiveState(
  error: string | null = null,
  extra?: Partial<Pick<BrowserStateDTO, 'persistentProfile' | 'lastActionHint'>>
): BrowserStateDTO {
  return {
    active: false,
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    viewportWidth: VIEWPORT_WIDTH,
    viewportHeight: VIEWPORT_HEIGHT,
    screenshotDataUrl: null,
    textExcerpt: '',
    elements: [],
    tabs: [],
    activeTabId: null,
    persistentProfile: extra?.persistentProfile ?? false,
    needsHumanTakeover: false,
    humanTakeoverReason: null,
    lastActionHint: extra?.lastActionHint ?? null,
    updatedAt: new Date().toISOString(),
    error
  };
}

export class BrowserEngineManager {
  private browser: PwBrowser | null = null;
  private browserLaunchPromise: Promise<PwBrowser> | null = null;
  private readonly sessions = new Map<string, UserBrowserSession>();
  private readonly userLocks = new Map<string, Promise<unknown>>();
  private readonly profilesDir: string | null;
  private readonly extBridge: BrowserExtensionBridge | null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options?: BrowserEngineOptions) {
    this.profilesDir = options?.profilesDir ? path.resolve(options.profilesDir) : null;
    this.extBridge = options?.extBridge ?? null;
    if (this.profilesDir) {
      fs.mkdirSync(this.profilesDir, { recursive: true });
    }
    this.sweepTimer = setInterval(() => {
      void this.reclaimIdleSessions();
    }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  getUserProfileDir(userId: string): string | null {
    if (!this.profilesDir) return null;
    const safeId = String(userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '_') || 'user';
    const root = path.resolve(this.profilesDir);
    const dir = path.resolve(root, safeId);
    if (!dir.startsWith(root + path.sep)) {
      throw new BrowserValidationError('非法的用户浏览器配置目录');
    }
    return dir;
  }

  private maybeCloseSharedBrowser(): Promise<void> {
    const hasSharedUser = Array.from(this.sessions.values()).some((s) => !s.isPersistentContext);
    if (!hasSharedUser && this.browser) {
      const b = this.browser;
      this.browser = null;
      return b.close().catch(() => {});
    }
    return Promise.resolve();
  }

  private withUserLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.userLocks.get(userId) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.then(
      () => {
        if (this.userLocks.get(userId) === tail) {
          this.userLocks.delete(userId);
        }
      },
      () => {
        if (this.userLocks.get(userId) === tail) {
          this.userLocks.delete(userId);
        }
      }
    );
    this.userLocks.set(userId, tail);
    return next;
  }

  private async ensureBrowser(): Promise<PwBrowser> {
    if (this.disposed) {
      throw new BrowserUnavailableError('浏览器引擎已随服务关闭');
    }
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (!this.browserLaunchPromise) {
      this.browserLaunchPromise = (async () => {
        const pw = await loadPlaywright();
        try {
          const browser = await pw.chromium.launch({
            headless: true,
            args: [
              '--disable-blink-features=AutomationControlled',
              '--disable-dev-shm-usage',
              '--no-first-run',
              '--no-default-browser-check'
            ]
          });
          this.browser = browser;
          return browser;
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new BrowserUnavailableError(`本机 Chromium 浏览器启动失败：${detail.slice(0, 180)}`);
        }
      })();
      this.browserLaunchPromise.finally(() => {
        this.browserLaunchPromise = null;
      });
    }
    return this.browserLaunchPromise;
  }

  private async attachRouteGuard(page: PwPage): Promise<void> {
    await page.route('**/*', async (route) => {
      const req = route.request();
      const reqUrl = req.url();
      // Allow safe inline subresources and blank document
      if (reqUrl === 'about:blank') {
        await route.continue();
        return;
      }
      if (!req.isNavigationRequest() && (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:'))) {
        await route.continue();
        return;
      }
      try {
        validateBrowserUrlSync(reqUrl);
        await route.continue();
      } catch {
        await route.abort('blockedbyclient');
      }
    });
  }

  private async attachTab(session: UserBrowserSession, page: PwPage): Promise<BrowserTabState> {
    await this.attachRouteGuard(page);
    session.tabSeq += 1;
    const tab: BrowserTabState = {
      id: `tab-${session.tabSeq}`,
      page,
      virtualUrl: null,
      virtualTitle: null,
      title: '新标签页',
      url: '',
      loading: false,
      history: [],
      historyIndex: -1,
      refMap: new Map()
    };

    page.on('framenavigated', (frame: unknown) => {
      if (frame !== page.mainFrame()) return;
      const landed = page.url();
      if (!landed || landed === 'about:blank') return;
      tab.virtualUrl = null;
      tab.virtualTitle = null;
      tab.url = landed;
      const cur = tab.history[tab.historyIndex];
      if (cur !== landed) {
        tab.history = tab.history.slice(0, tab.historyIndex + 1);
        tab.history.push(landed);
        tab.historyIndex = tab.history.length - 1;
      }
    });

    session.tabs.push(tab);
    return tab;
  }

  private getActiveTab(session: UserBrowserSession): BrowserTabState | null {
    session.tabs = session.tabs.filter((t) => !t.page.isClosed());
    if (session.tabs.length === 0) return null;
    const found = session.tabs.find((t) => t.id === session.activeTabId);
    if (found) return found;
    session.activeTabId = session.tabs[0]!.id;
    return session.tabs[0]!;
  }

  private buildTabsDto(session: UserBrowserSession): BrowserTabDTO[] {
    return session.tabs
      .filter((t) => !t.page.isClosed())
      .map((t) => ({
        id: t.id,
        title: t.title || t.virtualTitle || t.url || '新标签页',
        url: t.virtualUrl || (t.url === 'about:blank' ? '' : t.url) || '',
        active: t.id === session.activeTabId,
        loading: t.loading
      }));
  }

  private async ensureSession(userId: string): Promise<{ session: UserBrowserSession; created: boolean }> {
    const existing = this.sessions.get(userId);
    if (existing) {
      const activeTab = this.getActiveTab(existing);
      if (activeTab) {
        existing.lastUsedAt = Date.now();
        return { session: existing, created: false };
      }
      this.sessions.delete(userId);
      await existing.context.close().catch(() => {});
      await this.maybeCloseSharedBrowser();
    }

    let context: PwContext | null = null;
    let persistentProfile = false;
    let isPersistentContext = false;

    const profileDir = this.getUserProfileDir(userId);
    if (profileDir) {
      const pw = await loadPlaywright();
      if (typeof pw.chromium.launchPersistentContext === 'function') {
        try {
          fs.mkdirSync(profileDir, { recursive: true });
          context = await pw.chromium.launchPersistentContext(profileDir, {
            headless: true,
            viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
            userAgent: BROWSER_USER_AGENT,
            locale: 'zh-CN',
            ignoreHTTPSErrors: true,
            args: [
              '--disable-blink-features=AutomationControlled',
              '--disable-dev-shm-usage',
              '--no-first-run',
              '--no-default-browser-check'
            ]
          });
          persistentProfile = true;
          isPersistentContext = true;
        } catch {
          // Safe fallback when user profile dir has an active Chromium lock conflict
          context = null;
          persistentProfile = false;
          isPersistentContext = false;
        }
      }
    }

    if (!context) {
      const browser = await this.ensureBrowser();
      context = await browser.newContext({
        viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
        userAgent: BROWSER_USER_AGENT,
        locale: 'zh-CN',
        ignoreHTTPSErrors: true
      });
    }

    const existingPages = typeof context.pages === 'function' ? context.pages().filter((p) => !p.isClosed()) : [];
    const initialPage = existingPages[0] ?? (await context.newPage());

    const session: UserBrowserSession = {
      userId,
      context,
      persistentProfile,
      isPersistentContext,
      tabs: [],
      activeTabId: '',
      tabSeq: 0,
      lastUsedAt: Date.now(),
      lastState: buildInactiveState(null, { persistentProfile })
    };

    const firstTab = await this.attachTab(session, initialPage);
    session.activeTabId = firstTab.id;

    this.sessions.set(userId, session);
    return { session, created: true };
  }

  private async verifyLandedUrlSafe(tab: BrowserTabState): Promise<void> {
    const landed = tab.page.url();
    if (!landed || landed === 'about:blank') return;
    try {
      await assertSafeBrowserUrl(landed);
    } catch (err) {
      await tab.page.goto('about:blank').catch(() => {});
      throw err;
    }
  }

  private async extractPageSnapshot(
    session: UserBrowserSession,
    tab: BrowserTabState,
    includeScreenshot: boolean
  ): Promise<{
    url: string;
    title: string;
    fullText: string;
    elements: BrowserInteractiveElementDTO[];
    screenshotDataUrl: string | null;
    needsHumanTakeover: boolean;
    humanTakeoverReason: string | null;
  }> {
    session.lastUsedAt = Date.now();
    const { page } = tab;

    const extracted = await page.evaluate(
      ({ maxElements, maxChars }: { maxElements: number; maxChars: number }) => {
        const doc = (globalThis as any).document;
        const win = (globalThis as any).window;
        const title = String(doc?.title || '').trim();
        const rawText = String(doc?.body?.innerText || '')
          .replace(/\r\n/g, '\n')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, maxChars);

        const prevTagged: any[] = Array.from(doc?.querySelectorAll?.('[data-telo-ref]') || []);
        for (const oldEl of prevTagged) {
          oldEl.removeAttribute?.('data-telo-ref');
        }

        const nodes: any[] = Array.from(
          doc?.querySelectorAll?.(
            'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="textbox"], [onclick]'
          ) || []
        );
        const elements: BrowserInteractiveElementDTO[] = [];
        let hasPasswordInput = false;
        let hasCaptchaInput = false;

        for (const el of nodes) {
          const style = win?.getComputedStyle?.(el);
          if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
            continue;
          }
          const rect = el.getBoundingClientRect?.();
          if (!rect || rect.width < 4 || rect.height < 4) continue;

          const tag = String(el.tagName || '').toLowerCase();
          const type = el.getAttribute?.('type') || undefined;
          const placeholder = el.getAttribute?.('placeholder') || undefined;
          const nameAttr = el.getAttribute?.('name') || '';
          const idAttr = String(el.id || '');
          const ariaAttr = el.getAttribute?.('aria-label') || '';

          if (tag === 'input' && String(type || '').toLowerCase() === 'password') {
            hasPasswordInput = true;
          }
          if (
            tag === 'input' &&
            /(captcha|vcode|verify.?code|验证码|校验码)/i.test(`${nameAttr} ${idAttr} ${placeholder || ''} ${ariaAttr}`)
          ) {
            hasCaptchaInput = true;
          }

          if (elements.length >= maxElements) continue;

          const role = el.getAttribute?.('role') || undefined;
          const href = tag === 'a' ? el.getAttribute?.('href') || undefined : undefined;
          const labelText = String(
            el.innerText ||
              el.value ||
              ariaAttr ||
              el.getAttribute?.('title') ||
              placeholder ||
              ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80);

          if (!labelText && tag !== 'input' && tag !== 'textarea' && tag !== 'select') continue;

          let selector = tag || '*';
          if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
            selector = `#${el.id}`;
          } else {
            const testId = el.getAttribute?.('data-testid');
            if (testId) {
              selector = `[data-testid="${String(testId).replace(/"/g, '\\"')}"]`;
            } else if (nameAttr && (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button')) {
              selector = `${tag}[name="${String(nameAttr).replace(/"/g, '\\"')}"]`;
            } else {
              const parts: string[] = [];
              let cur: any = el;
              let depth = 0;
              while (cur && cur.nodeType === 1 && depth < 4) {
                const curTag = String(cur.tagName || '').toLowerCase();
                if (cur.id && /^[a-zA-Z][\w-]*$/.test(cur.id)) {
                  parts.unshift(`#${cur.id}`);
                  break;
                }
                let nth = 1;
                let sib = cur.previousElementSibling;
                while (sib) {
                  if (String(sib.tagName || '').toLowerCase() === curTag) nth += 1;
                  sib = sib.previousElementSibling;
                }
                parts.unshift(`${curTag}:nth-of-type(${nth})`);
                cur = cur.parentElement;
                depth += 1;
              }
              if (parts.length > 0) selector = parts.join(' > ');
            }
          }

          const nextIndex = elements.length + 1;
          const ref = `e${nextIndex}`;
          el.setAttribute?.('data-telo-ref', ref);

          elements.push({
            index: nextIndex,
            ref,
            tag,
            role,
            text: labelText || placeholder || `[${tag}]`,
            placeholder,
            href,
            type,
            selector
          });
        }

        let hasCaptchaWidget = hasCaptchaInput;
        if (!hasCaptchaWidget) {
          const widgetNodes: any[] = Array.from(
            doc?.querySelectorAll?.(
              'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="captcha"], .g-recaptcha, .h-captcha, .cf-turnstile, [class*="geetest" i], [id*="captcha" i], [class*="captcha" i], [class*="nc_wrapper" i]'
            ) || []
          );
          for (const wn of widgetNodes) {
            const ws = win?.getComputedStyle?.(wn);
            if (ws && (ws.display === 'none' || ws.visibility === 'hidden')) continue;
            const wr = wn.getBoundingClientRect?.();
            if (wr && wr.width >= 12 && wr.height >= 12) {
              hasCaptchaWidget = true;
              break;
            }
          }
        }

        const sampleText = `${title}\n${rawText.slice(0, 2400)}`;
        const hasChallengeText =
          /(请完成安全验证|安全验证|人机验证|滑块验证|拖动滑块|行为验证|图形验证码|短信验证码|输入验证码|扫码登录|verify you are human|are you a robot|i am not a robot|checking your browser|security verification|just a moment\.\.\.)/i.test(
            sampleText
          );

        return {
          title,
          fullText: rawText,
          elements,
          hasPasswordInput,
          hasCaptchaWidget,
          hasChallengeText
        };
      },
      { maxElements: MAX_ELEMENTS, maxChars: MAX_READ_CHARS }
    );

    tab.refMap.clear();
    for (const el of extracted.elements) {
      tab.refMap.set(el.ref, el);
    }

    let screenshotDataUrl: string | null = null;
    if (includeScreenshot) {
      const buf = await page.screenshot({ type: 'jpeg', quality: 72 });
      screenshotDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
    }

    const actualUrl = page.url();
    const url =
      tab.virtualUrl && actualUrl === 'about:blank'
        ? tab.virtualUrl
        : actualUrl === 'about:blank'
          ? ''
          : actualUrl;
    const title = extracted.title || tab.virtualTitle || url || '新标签页';
    tab.url = url;
    tab.title = title;

    let needsHumanTakeover = false;
    let humanTakeoverReason: string | null = null;
    if (extracted.hasCaptchaWidget || extracted.hasChallengeText) {
      needsHumanTakeover = true;
      humanTakeoverReason =
        '检测到页面出现验证码或安全人机校验，请亲自在右侧浏览器画面中完成验证后再继续（系统不会绕过验证）。';
    } else if (extracted.hasPasswordInput) {
      needsHumanTakeover = true;
      humanTakeoverReason =
        '检测到当前页面包含账号密码登录框，请亲自在右侧浏览器画面中完成登录（登录态将保存在您的独立隔离目录中）。';
    }

    return {
      url,
      title,
      fullText: extracted.fullText,
      elements: extracted.elements,
      screenshotDataUrl,
      needsHumanTakeover,
      humanTakeoverReason
    };
  }

  private async captureState(
    session: UserBrowserSession,
    lastActionHint: string | null = null
  ): Promise<BrowserStateDTO> {
    const tab = this.getActiveTab(session);
    if (!tab) {
      const inactive = buildInactiveState(null, {
        persistentProfile: session.persistentProfile,
        lastActionHint
      });
      session.lastState = inactive;
      return inactive;
    }
    const snap = await this.extractPageSnapshot(session, tab, true);
    const state: BrowserStateDTO = {
      active: true,
      url: snap.url,
      title: snap.title,
      loading: false,
      canGoBack: tab.historyIndex > 0,
      canGoForward: tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1,
      viewportWidth: VIEWPORT_WIDTH,
      viewportHeight: VIEWPORT_HEIGHT,
      screenshotDataUrl: snap.screenshotDataUrl,
      textExcerpt: snap.fullText.slice(0, MAX_EXCERPT_CHARS),
      elements: snap.elements,
      tabs: this.buildTabsDto(session),
      activeTabId: tab.id,
      persistentProfile: session.persistentProfile,
      needsHumanTakeover: snap.needsHumanTakeover,
      humanTakeoverReason: snap.humanTakeoverReason,
      lastActionHint,
      updatedAt: new Date().toISOString(),
      error: null
    };
    session.lastState = state;
    return state;
  }

  async open(userId: string, rawUrl: string): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const targetUrl = normalizeExtTargetUrl(rawUrl);
      const data = await this.extBridge.dispatchCommand('navigate', { url: targetUrl }, 20_000);
      return this.extBridge.buildStateFromExtPayload(data, `已跳转至 ${targetUrl}`);
    }
    const safeUrl = await assertSafeBrowserUrl(rawUrl);
    return this.withUserLock(userId, async () => {
      const { session } = await this.ensureSession(userId);
      const tab = this.getActiveTab(session)!;
      tab.virtualUrl = null;
      tab.virtualTitle = null;
      tab.loading = true;
      try {
        await tab.page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 25000 });
        await tab.page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {});
        await this.verifyLandedUrlSafe(tab);
        tab.loading = false;
        return await this.captureState(session, `已打开 ${safeUrl.hostname || safeUrl.toString()}`);
      } catch (err) {
        tab.loading = false;
        if (err instanceof BrowserValidationError || err instanceof BrowserUnavailableError) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`打开网页失败：${msg.slice(0, 180)}`);
      }
    });
  }

  async newTab(userId: string, rawUrl?: string): Promise<BrowserStateDTO> {
    const safeUrl = rawUrl && rawUrl.trim() ? await assertSafeBrowserUrl(rawUrl) : null;
    return this.withUserLock(userId, async () => {
      const existing = this.sessions.get(userId);
      let session: UserBrowserSession;
      let tab: BrowserTabState;
      if (existing && this.getActiveTab(existing)) {
        session = existing;
        if (session.tabs.length >= MAX_EXTERNAL_TABS) {
          throw new BrowserValidationError(`最多支持同时打开 ${MAX_EXTERNAL_TABS} 个外部网页标签页，请先关闭不需要的标签页`);
        }
        const page = await session.context.newPage();
        tab = await this.attachTab(session, page);
        session.activeTabId = tab.id;
      } else {
        const ensured = await this.ensureSession(userId);
        session = ensured.session;
        tab = this.getActiveTab(session)!;
      }

      await tab.page.bringToFront?.().catch(() => {});

      if (safeUrl) {
        tab.loading = true;
        try {
          await tab.page.goto(safeUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 25000 });
          await tab.page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {});
          await this.verifyLandedUrlSafe(tab);
          tab.loading = false;
        } catch (err) {
          tab.loading = false;
          if (err instanceof BrowserValidationError || err instanceof BrowserUnavailableError) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`新标签页打开网页失败：${msg.slice(0, 180)}`);
        }
      }

      return await this.captureState(
        session,
        safeUrl ? `已在新标签页打开 ${safeUrl.hostname || safeUrl.toString()}` : '已新建标签页'
      );
    });
  }

  async switchTab(userId: string, tabId: string): Promise<BrowserStateDTO> {
    const id = String(tabId || '').trim();
    if (!id) {
      throw new BrowserValidationError('请提供要切换的目标标签页 tabId');
    }
    if (this.extBridge?.hasAuthorizedTab() && id.startsWith('ext-')) {
      const numericId = Number(id.slice(4));
      if (!Number.isInteger(numericId) || !this.extBridge.selectActiveTab(numericId)) {
        throw new BrowserValidationError(`未找到编号为 ${id} 的已授权浏览器标签页`);
      }
      const data = await this.extBridge.dispatchCommand('read', { withScreenshot: true });
      return this.extBridge.buildStateFromExtPayload(data, '已切换授权标签页');
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      if (!session || !this.getActiveTab(session)) {
        throw new BrowserValidationError('当前尚未打开浏览器标签页');
      }
      const target = session.tabs.find((t) => t.id === id && !t.page.isClosed());
      if (!target) {
        throw new BrowserValidationError(`未找到目标标签页：${id}`);
      }
      session.activeTabId = target.id;
      await target.page.bringToFront?.().catch(() => {});
      return await this.captureState(session, `已切换至标签页「${target.title || '新标签页'}」`);
    });
  }

  async closeTab(userId: string, tabId?: string): Promise<BrowserStateDTO> {
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      if (!session || !this.getActiveTab(session)) {
        return buildInactiveState(null, { persistentProfile: Boolean(this.profilesDir) });
      }
      const targetId = String(tabId || '').trim() || session.activeTabId;
      const idx = session.tabs.findIndex((t) => t.id === targetId);
      if (idx < 0) {
        throw new BrowserValidationError(`未找到要关闭的标签页：${targetId}`);
      }
      const [removed] = session.tabs.splice(idx, 1);
      if (removed && !removed.page.isClosed()) {
        await removed.page.close().catch(() => {});
      }
      session.tabs = session.tabs.filter((t) => !t.page.isClosed());

      if (session.tabs.length === 0) {
        this.sessions.delete(userId);
        await session.context.close().catch(() => {});
        await this.maybeCloseSharedBrowser();
        return buildInactiveState(null, {
          persistentProfile: session.persistentProfile,
          lastActionHint: '已关闭全部浏览器标签页'
        });
      }

      if (session.activeTabId === targetId || !session.tabs.some((t) => t.id === session.activeTabId)) {
        const nextIdx = Math.max(0, Math.min(idx - 1, session.tabs.length - 1));
        session.activeTabId = session.tabs[nextIdx]!.id;
      }
      const active = this.getActiveTab(session);
      await active?.page.bringToFront?.().catch(() => {});
      return await this.captureState(session, '已关闭标签页');
    });
  }

  async clearProfile(userId: string): Promise<BrowserStateDTO> {
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      if (session) {
        this.sessions.delete(userId);
        await session.context.close().catch(() => {});
        await this.maybeCloseSharedBrowser();
      }
      const profileDir = this.getUserProfileDir(userId);
      if (profileDir && fs.existsSync(profileDir)) {
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            fs.rmSync(profileDir, { recursive: true, force: true });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }
        if (lastErr && fs.existsSync(profileDir)) {
          throw new Error(`清理浏览器登录态目录失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
        }
      }
      return buildInactiveState(null, {
        persistentProfile: Boolean(this.profilesDir),
        lastActionHint: '已清除当前账号的浏览器登录态与缓存数据'
      });
    });
  }

  async openHtmlPreview(
    userId: string,
    opts: { title: string; html: string; virtualUrl: string }
  ): Promise<BrowserStateDTO> {
    return this.withUserLock(userId, async () => {
      const { session } = await this.ensureSession(userId);
      const tab = this.getActiveTab(session)!;
      tab.virtualUrl = opts.virtualUrl;
      tab.virtualTitle = opts.title;
      await tab.page.setContent(opts.html, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await tab.page.waitForTimeout(180);
      return await this.captureState(session, `已预览 ${opts.title}`);
    });
  }

  async back(userId: string): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('back', {});
      return this.extBridge.buildStateFromExtPayload(data, '已返回上一页');
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        return buildInactiveState('当前尚未打开网页');
      }
      if (tab.historyIndex > 0) {
        tab.historyIndex -= 1;
      }
      await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
      await tab.page.waitForLoadState('networkidle', { timeout: 1200 }).catch(() => {});
      await this.verifyLandedUrlSafe(tab);
      return await this.captureState(session, '已返回上一页');
    });
  }

  async forward(userId: string): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('forward', {});
      return this.extBridge.buildStateFromExtPayload(data, '已前进至下一页');
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        return buildInactiveState('当前尚未打开网页');
      }
      if (tab.historyIndex < tab.history.length - 1) {
        tab.historyIndex += 1;
      }
      await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
      await tab.page.waitForLoadState('networkidle', { timeout: 1200 }).catch(() => {});
      await this.verifyLandedUrlSafe(tab);
      return await this.captureState(session, '已前进至下一页');
    });
  }

  async reload(userId: string): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('reload', {});
      return this.extBridge.buildStateFromExtPayload(data, '已刷新当前页面');
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        return buildInactiveState('当前尚未打开网页');
      }
      if (!tab.virtualUrl && tab.page.url() && tab.page.url() !== 'about:blank') {
        await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
        await tab.page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
        await this.verifyLandedUrlSafe(tab);
      }
      return await this.captureState(session, '已刷新当前页面');
    });
  }

  async click(
    userId: string,
    opts: { ref?: string; x?: number; y?: number; normalized?: boolean; selector?: string; text?: string }
  ): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('click', {
        ref: opts.ref,
        selector: opts.selector,
        text: opts.text
      });
      return this.extBridge.buildStateFromExtPayload(
        data,
        opts.ref ? `已点击 [${opts.ref}]` : opts.text ? `已点击「${opts.text}」` : '已完成点击'
      );
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        throw new BrowserValidationError('当前尚未打开浏览器页面，请先访问一个网址');
      }
      const { page } = tab;
      let actionHint = '已完成页面点击';

      if (opts.ref && opts.ref.trim()) {
        const refKey = opts.ref.trim().toLowerCase();
        const cached = tab.refMap.get(refKey);
        if (!cached) {
          throw new BrowserValidationError(
            `未找到编号为 ${opts.ref.trim()} 的交互元素，请先读取最新页面元素编号后再点击`
          );
        }
        const refLoc = page.locator(`[data-telo-ref="${refKey}"]`);
        const refCount = typeof refLoc.count === 'function' ? await refLoc.count().catch(() => 0) : 0;
        if (refCount > 0) {
          await refLoc.first().click({ timeout: 8000 });
        } else {
          await page.locator(cached.selector).first().click({ timeout: 8000 });
        }
        actionHint = `已点击 [${cached.ref}] <${cached.tag}> ${cached.text}`;
      } else if (opts.selector && opts.selector.trim()) {
        await page.locator(opts.selector.trim()).first().click({ timeout: 8000 });
        actionHint = `已点击元素 ${opts.selector.trim()}`;
      } else if (opts.text && opts.text.trim()) {
        const needle = opts.text.trim();
        await page
          .getByRole('button', { name: needle })
          .or(page.getByRole('link', { name: needle }))
          .or(page.getByText(needle, { exact: false }))
          .first()
          .click({ timeout: 8000 });
        actionHint = `已点击「${needle}」`;
      } else if (typeof opts.x === 'number' && typeof opts.y === 'number') {
        const isNormalized =
          opts.normalized === true || (opts.normalized !== false && opts.x >= 0 && opts.x <= 1 && opts.y >= 0 && opts.y <= 1);
        const px = Math.max(0, Math.min(VIEWPORT_WIDTH - 1, Math.round(isNormalized ? opts.x * VIEWPORT_WIDTH : opts.x)));
        const py = Math.max(0, Math.min(VIEWPORT_HEIGHT - 1, Math.round(isNormalized ? opts.y * VIEWPORT_HEIGHT : opts.y)));
        await page.mouse.click(px, py);
        actionHint = `已点击画面位置 (${px}, ${py})`;
      } else {
        throw new BrowserValidationError('click 操作需要提供元素编号 ref、坐标 (x, y)、CSS selector 或目标文字 text');
      }

      await page.waitForLoadState('domcontentloaded', { timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(220);
      await this.verifyLandedUrlSafe(tab);
      return await this.captureState(session, actionHint);
    });
  }

  async type(
    userId: string,
    opts: { ref?: string; text: string; selector?: string; pressEnter?: boolean }
  ): Promise<BrowserStateDTO> {
    if (typeof opts.text !== 'string') {
      throw new BrowserValidationError('type 操作需要提供文本内容');
    }
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('type', {
        ref: opts.ref,
        text: opts.text,
        selector: opts.selector,
        pressEnter: Boolean(opts.pressEnter)
      });
      return this.extBridge.buildStateFromExtPayload(
        data,
        `已输入内容${opts.pressEnter ? '并回车提交' : ''}`
      );
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        throw new BrowserValidationError('当前尚未打开浏览器页面，请先访问一个网址');
      }
      const { page } = tab;
      let actionHint = `已输入内容${opts.pressEnter ? '并回车提交' : ''}`;

      if (opts.ref && opts.ref.trim()) {
        const refKey = opts.ref.trim().toLowerCase();
        const cached = tab.refMap.get(refKey);
        if (!cached) {
          throw new BrowserValidationError(
            `未找到编号为 ${opts.ref.trim()} 的输入框元素，请先读取最新页面元素编号后再输入`
          );
        }
        const refLoc = page.locator(`[data-telo-ref="${refKey}"]`);
        const refCount = typeof refLoc.count === 'function' ? await refLoc.count().catch(() => 0) : 0;
        const loc = refCount > 0 ? refLoc.first() : page.locator(cached.selector).first();
        await loc.click({ timeout: 6000 });
        try {
          await loc.fill(opts.text, { timeout: 6000 });
        } catch {
          await page.keyboard.type(opts.text, { delay: 12 });
        }
        actionHint = `已在 [${cached.ref}] <${cached.tag}> 输入内容${opts.pressEnter ? '并回车提交' : ''}`;
      } else if (opts.selector && opts.selector.trim()) {
        const loc = page.locator(opts.selector.trim()).first();
        await loc.click({ timeout: 6000 });
        try {
          await loc.fill(opts.text, { timeout: 6000 });
        } catch {
          await page.keyboard.type(opts.text, { delay: 12 });
        }
        actionHint = `已在 ${opts.selector.trim()} 输入内容${opts.pressEnter ? '并回车提交' : ''}`;
      } else {
        const hasEditableFocus = await page.evaluate(() => {
          const doc = (globalThis as any).document;
          const active = doc?.activeElement;
          if (!active) return false;
          const tag = String(active.tagName || '').toLowerCase();
          return tag === 'input' || tag === 'textarea' || Boolean(active.isContentEditable);
        });
        if (!hasEditableFocus) {
          await page
            .locator('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea')
            .first()
            .click({ timeout: 2500 })
            .catch(() => {});
        }
        await page.keyboard.type(opts.text, { delay: 12 });
      }

      if (opts.pressEnter) {
        await page.keyboard.press('Enter');
        await page.waitForLoadState('domcontentloaded', { timeout: 4000 }).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
      } else {
        await page.waitForTimeout(160);
      }

      await this.verifyLandedUrlSafe(tab);
      return await this.captureState(session, actionHint);
    });
  }

  async scroll(userId: string, opts: { deltaY: number }): Promise<BrowserStateDTO> {
    const deltaY = Number.isFinite(opts.deltaY) ? Math.max(-2400, Math.min(2400, opts.deltaY)) : 420;
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('scroll', { deltaY });
      return this.extBridge.buildStateFromExtPayload(
        data,
        deltaY > 0 ? '已向下滚动页面' : '已向上滚动页面'
      );
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        throw new BrowserValidationError('当前尚未打开浏览器页面，请先访问一个网址');
      }
      await tab.page.mouse.wheel(0, deltaY);
      await tab.page.waitForTimeout(180);
      return await this.captureState(session, deltaY > 0 ? '已向下滚动页面' : '已向上滚动页面');
    });
  }

  async readPage(userId: string): Promise<BrowserReadPageResponse> {
    if (this.extBridge?.hasAuthorizedTab()) {
      const data = await this.extBridge.dispatchCommand('read', { withScreenshot: true });
      return this.extBridge.buildReadResponseFromExtPayload(data);
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        return {
          active: false,
          url: '',
          title: '',
          content: '',
          elements: [],
          needsHumanTakeover: false,
          humanTakeoverReason: null,
          updatedAt: new Date().toISOString()
        };
      }
      const snap = await this.extractPageSnapshot(session, tab, false);
      return {
        active: true,
        url: snap.url,
        title: snap.title,
        content: snap.fullText,
        elements: snap.elements,
        needsHumanTakeover: snap.needsHumanTakeover,
        humanTakeoverReason: snap.humanTakeoverReason,
        updatedAt: new Date().toISOString()
      };
    });
  }

  async getState(userId: string): Promise<BrowserStateDTO> {
    if (this.extBridge?.hasAuthorizedTab()) {
      return this.extBridge.getCachedState();
    }
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      const tab = session ? this.getActiveTab(session) : null;
      if (!session || !tab) {
        return buildInactiveState(null, { persistentProfile: Boolean(this.profilesDir) });
      }
      session.lastUsedAt = Date.now();
      return session.lastState;
    });
  }

  async closeSession(userId: string): Promise<BrowserStateDTO> {
    return this.withUserLock(userId, async () => {
      const session = this.sessions.get(userId);
      if (session) {
        this.sessions.delete(userId);
        await session.context.close().catch(() => {});
      }
      await this.maybeCloseSharedBrowser();
      return buildInactiveState(null, { persistentProfile: Boolean(this.profilesDir) });
    });
  }

  private async reclaimIdleSessions(): Promise<void> {
    const now = Date.now();
    const expiredIds: string[] = [];
    for (const [uid, sess] of this.sessions.entries()) {
      if (now - sess.lastUsedAt > IDLE_TIMEOUT_MS) {
        expiredIds.push(uid);
      }
    }
    for (const uid of expiredIds) {
      await this.closeSession(uid).catch(() => {});
    }
  }

  async closeAll(): Promise<void> {
    this.disposed = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    const sessions = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(sessions.map((s) => s.context.close().catch(() => {})));
    if (this.browser) {
      const b = this.browser;
      this.browser = null;
      await b.close().catch(() => {});
    }
  }

  // ==========================================================================
  // Standalone Lightweight Web Search & Webpage Fetch
  // ==========================================================================

  async webSearch(
    rawQuery: string,
    limit = 6,
    options?: WebSearchOptions
  ): Promise<WebSearchResponse> {
    const query = String(rawQuery || '').trim();
    if (!query) {
      throw new BrowserValidationError('请输入检索关键词');
    }
    const maxCount = Math.max(1, Math.min(12, Math.floor(limit || 6)));
    const provider: WebSearchProvider = options?.provider || 'free';
    const apiKey = String(options?.apiKey || '').trim();
    let officialFallbackNote = '';

    // 1. Optional Official Search API (Bocha / Tavily) — fast, clean JSON, never degraded by anti-bot HTML
    if (provider === 'bocha' && apiKey) {
      try {
        const endpoint = options?.bochaEndpoint || 'https://api.bochaai.com/v1/web-search';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ query, count: maxCount, summary: true }),
          signal: AbortSignal.timeout(10000)
        });
        if (!resp.ok) {
          throw new Error(`博查接口返回 HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as any;
        const rawItems: any[] =
          json?.data?.webPages?.value || json?.webPages?.value || json?.results || [];
        const items: WebSearchResultDTO[] = [];
        const seen = new Set<string>();
        for (const it of rawItems) {
          if (items.length >= maxCount) break;
          const url = String(it?.url || '').trim();
          const title = String(it?.name || it?.title || '').trim();
          const snippet = String(it?.summary || it?.snippet || it?.content || '').trim().slice(0, 320);
          if (!/^https?:\/\//i.test(url) || !title || seen.has(url)) continue;
          seen.add(url);
          items.push({ title, url, snippet, source: 'bocha' });
        }
        if (items.length > 0) {
          return { query, results: items, engine: 'bocha' };
        }
        officialFallbackNote = '博查官方接口未返回匹配条目，已自动回退到免费内置多引擎。';
      } catch (err) {
        officialFallbackNote = `博查官方接口暂不可用（${err instanceof Error ? err.message : String(err)}），已自动回退到免费内置多引擎。`;
      }
    } else if (provider === 'tavily' && apiKey) {
      try {
        const endpoint = options?.tavilyEndpoint || 'https://api.tavily.com/search';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: apiKey,
            query,
            max_results: maxCount,
            search_depth: 'basic',
            include_answer: false
          }),
          signal: AbortSignal.timeout(10000)
        });
        if (!resp.ok) {
          throw new Error(`Tavily 接口返回 HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as any;
        const rawItems: any[] = Array.isArray(json?.results) ? json.results : [];
        const items: WebSearchResultDTO[] = [];
        const seen = new Set<string>();
        for (const it of rawItems) {
          if (items.length >= maxCount) break;
          const url = String(it?.url || '').trim();
          const title = String(it?.title || '').trim();
          const snippet = String(it?.content || it?.snippet || '').trim().slice(0, 320);
          if (!/^https?:\/\//i.test(url) || !title || seen.has(url)) continue;
          seen.add(url);
          items.push({ title, url, snippet, source: 'tavily' });
        }
        if (items.length > 0) {
          return { query, results: items, engine: 'tavily' };
        }
        officialFallbackNote = 'Tavily 官方接口未返回匹配条目，已自动回退到免费内置多引擎。';
      } catch (err) {
        officialFallbackNote = `Tavily 官方接口暂不可用（${err instanceof Error ? err.message : String(err)}），已自动回退到免费内置多引擎。`;
      }
    }

    // 2. Free Built-In Smart Multi-Engine with Relevance Guard (Zero-Config Out-of-the-Box)
    //    - `site:` queries -> Sogou first (handles site: directly), then DuckDuckGo, then Baidu
    //    - Chinese queries -> Baidu -> Sogou -> DuckDuckGo (drops degraded cn.bing.com honeypot!)
    //    - English queries -> DuckDuckGo -> Sogou -> Baidu
    const headers = {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    };

    const hasSiteOp = /\bsite:[a-z0-9.-]+/i.test(query);
    const hasChinese = /[\u4e00-\u9fa5]/.test(query);
    const engineOrder: Array<'baidu' | 'sogou' | 'duckduckgo'> = hasSiteOp
      ? ['sogou', 'duckduckgo', 'baidu']
      : hasChinese
        ? ['baidu', 'sogou', 'duckduckgo']
        : ['duckduckgo', 'sogou', 'baidu'];

    let bestFallback: { engine: 'baidu' | 'sogou' | 'duckduckgo'; items: WebSearchResultDTO[]; score: number } | null =
      null;

    for (const eng of engineOrder) {
      try {
        let items: WebSearchResultDTO[] = [];
        if (eng === 'baidu') {
          const resp = await fetch(
            `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${maxCount + 4}`,
            { headers, signal: AbortSignal.timeout(8000) }
          );
          if (resp.ok) {
            items = parseBaiduHtml(
              decodeResponseBuffer(await resp.arrayBuffer(), resp.headers.get('content-type') || ''),
              maxCount
            );
          }
        } else if (eng === 'sogou') {
          const resp = await fetch(`https://www.sogou.com/web?query=${encodeURIComponent(query)}`, {
            headers,
            signal: AbortSignal.timeout(8000)
          });
          if (resp.ok) {
            items = parseSogouHtml(
              decodeResponseBuffer(await resp.arrayBuffer(), resp.headers.get('content-type') || ''),
              maxCount
            );
          }
        } else {
          const resp = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
            headers,
            signal: AbortSignal.timeout(8000)
          });
          if (resp.ok) {
            items = parseDuckDuckGoHtml(
              decodeResponseBuffer(await resp.arrayBuffer(), resp.headers.get('content-type') || ''),
              maxCount
            );
          }
        }

        if (items.length === 0) continue;
        const evalRes = evaluateSearchRelevance(query, items);
        if (evalRes.relevant) {
          return {
            query,
            results: items,
            engine: eng,
            ...(officialFallbackNote ? { fallbackUsed: true, note: officialFallbackNote } : {})
          };
        }
        if (!bestFallback || evalRes.score > bestFallback.score) {
          bestFallback = { engine: eng, items, score: evalRes.score };
        }
      } catch {
        // try next engine cleanly
      }
    }

    if (bestFallback && bestFallback.score > 0) {
      return {
        query,
        results: bestFallback.items,
        engine: bestFallback.engine,
        ...(officialFallbackNote ? { fallbackUsed: true, note: officialFallbackNote } : {})
      };
    }

    return {
      query,
      results: [],
      engine: 'none',
      ...(officialFallbackNote ? { fallbackUsed: true } : {}),
      note:
        officialFallbackNote ||
        '当前网络环境未能从公开搜索引擎获取到高度相关的结果，建议精简关键词重搜、在「设置 → 连接器」接入博查/Tavily 搜索连接器，或直接用 fetch_webpage 访问已知官网地址。'
    };
  }

  async fetchWebpage(
    rawUrl: string,
    _userId?: string
  ): Promise<{ url: string; title: string; content: string; renderedByBrowser: boolean }> {
    const safeUrl = await assertSafeBrowserUrl(rawUrl);

    let title = '';
    let text = '';
    let finalUrl = safeUrl.toString();
    let isHtml = true;

    try {
      const resp = await fetch(safeUrl.toString(), {
        redirect: 'follow',
        signal: AbortSignal.timeout(12000),
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        }
      });

      if (resp.url) {
        await assertSafeBrowserUrl(resp.url);
        finalUrl = resp.url;
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      const rawBody = decodeResponseBuffer(await resp.arrayBuffer(), contentType);
      isHtml = !contentType || contentType.includes('html') || contentType.includes('xml');
      if (isHtml) {
        const parsed = stripHtmlToText(rawBody);
        title = parsed.title;
        text = parsed.text;
      } else {
        text = rawBody.trim();
      }
    } catch (err) {
      if (err instanceof BrowserValidationError) throw err;
      // If lightweight fetch fails (e.g. anti-bot or TLS quirks), attempt Playwright fallback below
      text = '';
    }

    // If SPA dynamic rendering leaves very short text (< 120 chars), render via Playwright in an isolated ephemeral context
    if (isHtml && text.length < 120 && !this.disposed) {
      let tempContext: PwContext | null = null;
      try {
        const browser = await this.ensureBrowser();
        tempContext = await browser.newContext({
          viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
          userAgent: BROWSER_USER_AGENT,
          locale: 'zh-CN',
          ignoreHTTPSErrors: true
        });
        const page = await tempContext.newPage();
        await this.attachRouteGuard(page);
        await page.goto(finalUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
        const landed = page.url();
        if (landed && landed !== 'about:blank') {
          await assertSafeBrowserUrl(landed);
          finalUrl = landed;
        }
        const rendered = await page.evaluate((maxChars: number) => {
          const doc = (globalThis as any).document;
          return {
            title: String(doc?.title || '').trim(),
            text: String(doc?.body?.innerText || '')
              .replace(/\r\n/g, '\n')
              .replace(/[ \t]+/g, ' ')
              .replace(/\n{3,}/g, '\n\n')
              .trim()
              .slice(0, maxChars)
          };
        }, MAX_READ_CHARS);
        if (rendered.text.length > text.length) {
          title = rendered.title || title;
          text = rendered.text;
          return { url: finalUrl, title: title || finalUrl, content: text.slice(0, MAX_READ_CHARS), renderedByBrowser: true };
        }
      } catch (err) {
        if (err instanceof BrowserValidationError) throw err;
        // Keep HTTP fallback text if Playwright is unavailable
      } finally {
        if (tempContext) {
          await tempContext.close().catch(() => {});
        }
        await this.maybeCloseSharedBrowser();
      }
    }

    return {
      url: finalUrl,
      title: title || finalUrl,
      content: text.slice(0, MAX_READ_CHARS),
      renderedByBrowser: false
    };
  }
}

// ============================================================================
// Protected Express Router (/api/browser/*)
// ============================================================================

export function createBrowserRouter(manager: BrowserEngineManager, appDb?: AppDatabase): Router {
  const router = Router();

  const handleError = (res: any, err: unknown) => {
    if (err instanceof BrowserValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof BrowserUnavailableError) {
      res.status(503).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : '浏览器操作失败，请稍后重试';
    res.status(500).json({ error: message });
  };

  router.get('/browser/state', async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const state = await manager.getState(user.id);
      res.json({ state });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/browser/open', async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const body = (req.body || {}) as { url?: string; projectId?: string; fileId?: string };

      if (body.projectId && body.fileId && appDb) {
        const found = readProjectFileBufferForUser(appDb, user.tenantId, user.id, body.projectId, body.fileId);
        if (!found) {
          res.status(404).json({ error: '未找到对应的项目 HTML 文件' });
          return;
        }
        const ext = String(found.file.ext || path.extname(found.file.name)).toLowerCase();
        if (!ext.includes('htm')) {
          res.status(400).json({ error: '仅支持在右侧浏览器一键预览 .html / .htm 网页产物文件' });
          return;
        }
        const html = found.buffer.toString('utf8');
        const state = await manager.openHtmlPreview(user.id, {
          title: found.file.name,
          html,
          virtualUrl: `telo://project/${found.file.name}`
        });
        res.json({ state });
        return;
      }

      if (!body.url || typeof body.url !== 'string') {
        throw new BrowserValidationError('请提供要打开的网页地址 url');
      }
      const state = await manager.open(user.id, body.url);
      res.json({ state });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/browser/action', async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const body = (req.body || {}) as BrowserActionRequest;
      let state: BrowserStateDTO;
      switch (body.action) {
        case 'back':
          state = await manager.back(user.id);
          break;
        case 'forward':
          state = await manager.forward(user.id);
          break;
        case 'reload':
          state = await manager.reload(user.id);
          break;
        case 'click':
          state = await manager.click(user.id, {
            ref: body.ref,
            x: body.x,
            y: body.y,
            normalized: body.normalized,
            selector: body.selector,
            text: body.text
          });
          break;
        case 'type':
          state = await manager.type(user.id, {
            ref: body.ref,
            text: body.text ?? '',
            selector: body.selector,
            pressEnter: body.pressEnter
          });
          break;
        case 'scroll':
          state = await manager.scroll(user.id, {
            deltaY: typeof body.deltaY === 'number' ? body.deltaY : 420
          });
          break;
        case 'new_tab':
          state = await manager.newTab(user.id, body.url);
          break;
        case 'switch_tab':
          state = await manager.switchTab(user.id, body.tabId || '');
          break;
        case 'close_tab':
          state = await manager.closeTab(user.id, body.tabId);
          break;
        case 'clear_profile':
          state = await manager.clearProfile(user.id);
          break;
        case 'close':
          state = await manager.closeSession(user.id);
          break;
        default:
          throw new BrowserValidationError(`不支持的浏览器操作类型：${String((body as any).action || '')}`);
      }
      res.json({ state });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/browser/read', async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const data = await manager.readPage(user.id);
      res.json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
