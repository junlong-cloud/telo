import dns from 'node:dns/promises';
import net from 'node:net';
import { Router } from 'express';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type {
  BotMcpPolicy,
  CreateMcpConnectorRequest,
  ImportMcpJsonRequest,
  ImportMcpJsonResponse,
  ImportMcpJsonSkippedItemDTO,
  McpConnectorAuthType,
  McpConnectorDTO,
  McpConnectorPresetDTO,
  McpConnectorToolDTO,
  TestMcpConnectorResponse,
  UpdateMcpConnectorRequest
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { maskApiKey, newId } from './crypto.js';

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_REQUEST_TIMEOUT_MS = 20_000;
const MCP_HEALTH_TTL_MS = 2 * 60 * 1000;
const MCP_HEALTH_PREFLIGHT_TIMEOUT_MS = 4_000;
const MCP_HEALTH_BASE_BACKOFF_MS = 30 * 1000;
const MCP_HEALTH_MAX_BACKOFF_MS = 10 * 60 * 1000;
const MAX_TOOL_RESULT_CHARS = 12_000;
const MAX_TOOLS_PER_CONNECTOR = 100;
const SESSION_CACHE_TTL_MS = 10 * 60 * 1000;

const BLOCKED_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'proxy-authorization'
]);

const VALID_AUTH_TYPES = new Set<McpConnectorAuthType>([
  'none',
  'bearer',
  'api_key_header',
  'custom_headers'
]);

export const MCP_CONNECTOR_PRESETS: McpConnectorPresetDTO[] = [
  {
    presetId: 'bocha-search',
    name: '博查联网搜索（Bocha）',
    summary: '面向中文互联网、高校政策与行业动态的高质量联网搜索与网页摘要检索。',
    category: '联网与搜索',
    defaultEndpointUrl: 'https://mcp.bochaai.com/sse',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    authHint: '在博查开放平台（open.bochaai.com）创建 API Key 后，粘贴到下方令牌输入框即可。',
    docsUrl: 'https://open.bochaai.com',
    requiresKey: true
  },
  {
    presetId: 'tavily-search',
    name: 'Tavily 深度搜索',
    summary: '专为智能体打造的全球联网检索与正文抽取连接器，适合外文调研与多源交叉核验。',
    category: '联网与搜索',
    defaultEndpointUrl: 'https://mcp.tavily.com/mcp/',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    authHint: '在 Tavily 控制台申请 tvly- 开头的 API Key，填入 Bearer 令牌（或附加在服务地址参数中）。',
    docsUrl: 'https://docs.tavily.com/documentation/mcp',
    requiresKey: true
  },
  {
    presetId: 'exa-search',
    name: 'Exa 语义搜索',
    summary: '基于语义理解的网页、论文与技术资料检索，擅长按研究主题精准发现一手来源。',
    category: '联网与搜索',
    defaultEndpointUrl: 'https://mcp.exa.ai/mcp',
    authType: 'api_key_header',
    authHeaderName: 'x-api-key',
    authHint: '在 Exa 控制台（dashboard.exa.ai）获取 API Key，默认通过 x-api-key 请求头鉴权。',
    docsUrl: 'https://docs.exa.ai/reference/exa-mcp',
    requiresKey: true
  },
  {
    presetId: 'arxiv-papers',
    name: 'ArXiv 学术论文检索',
    summary: '按关键词、作者、学科分类检索 ArXiv 预印本论文摘要与元数据，辅助文献综述与课题调研。',
    category: '学术与知识',
    defaultEndpointUrl: 'https://mcp.arxiv-server.org/mcp',
    authType: 'none',
    authHeaderName: 'Authorization',
    authHint: '无需密钥，可直接使用公共端点或替换为校内/团队自托管的 ArXiv MCP 服务地址。',
    docsUrl: 'https://arxiv.org/help/api',
    requiresKey: false
  },
  {
    presetId: 'semantic-scholar',
    name: 'Semantic Scholar 学术检索',
    summary: '检索全球学术论文、被引关系、作者画像与研究脉络，支持文献溯源与相关工作梳理。',
    category: '学术与知识',
    defaultEndpointUrl: 'https://mcp.semanticscholar.org/mcp',
    authType: 'api_key_header',
    authHeaderName: 'x-api-key',
    authHint: '免密钥可基础试用，建议填入 Semantic Scholar API Key（x-api-key）获得稳定检索配额。',
    docsUrl: 'https://www.semanticscholar.org/product/api',
    requiresKey: false
  },
  {
    presetId: 'feishu-workspace',
    name: '飞书文档与日程',
    summary: '读写授权的飞书云文档、多维表格与团队日程，把教研纪要与项目进度自动同步到飞书。',
    category: '办公与协同',
    defaultEndpointUrl: 'https://open.feishu.cn/mcp',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    authHint: '在飞书开放平台创建企业自建应用并开通文档/日历权限后，填入 Access Token 或网关令牌。',
    docsUrl: 'https://open.feishu.cn/document/home/index',
    requiresKey: true
  },
  {
    presetId: 'notion-workspace',
    name: 'Notion 知识空间',
    summary: '检索并整理授权的 Notion 页面与数据库条目，适合跨工具课题笔记与项目知识库同步。',
    category: '办公与协同',
    defaultEndpointUrl: 'https://mcp.notion.com/mcp',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    authHint: '在 Notion Integrations 创建内部集成令牌（ntn_ 或 secret_ 开头）并对目标页面授权。',
    docsUrl: 'https://developers.notion.com/docs/mcp',
    requiresKey: true
  },
  {
    presetId: 'amap-maps',
    name: '高德地图与出行（AMap）',
    summary: '提供地理编码、周边 POI、驾车/公交路线规划与天气查询，助力学术会议与校外调研出行。',
    category: '办公与协同',
    defaultEndpointUrl: 'https://mcp.amap.com/mcp',
    authType: 'api_key_header',
    authHeaderName: 'x-amap-key',
    authHint: '在高德开放平台申请 Web 服务 Key，填入请求头或拼接在地址参数 ?key=YOUR_KEY 中。',
    docsUrl: 'https://lbs.amap.com/api/mcp-server/gettingstarted',
    requiresKey: true
  },
  {
    presetId: 'mermaid-diagram',
    name: 'Mermaid 图表与流程图',
    summary: '将文字方案自动校验并渲染为架构图、教学流程图、甘特图与思维导图，方便插入课件与报告。',
    category: '绘图与工具',
    defaultEndpointUrl: 'https://mcp.mermaidchart.com/mcp',
    authType: 'none',
    authHeaderName: 'Authorization',
    authHint: '支持免密钥公开渲染或配置 Mermaid Chart Bearer 令牌，也可填写自建 Mermaid MCP 地址。',
    docsUrl: 'https://www.mermaidchart.com',
    requiresKey: false
  },
  {
    presetId: 'github-search',
    name: 'GitHub 开源检索',
    summary: '检索 GitHub 开源仓库、代码片段、Issue 与 Release 变更，辅助科研复现与实验工程调研。',
    category: '绘图与工具',
    defaultEndpointUrl: 'https://api.githubcopilot.com/mcp/',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    authHint: '在 GitHub Settings → Developer settings 生成 Personal Access Token（ghp_ / github_pat_）。',
    docsUrl: 'https://github.com/github/github-mcp-server',
    requiresKey: true
  }
];

interface McpConnectorRow {
  id: string;
  tenant_id: string;
  user_id: string;
  preset_id: string;
  name: string;
  description: string;
  category: string;
  transport: string;
  endpoint_url: string;
  auth_type: string;
  auth_header_name: string;
  secret_enc: string;
  custom_headers_enc: string;
  enabled: number;
  status: string;
  tools_json: string;
  last_error: string;
  last_tested_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CachedMcpSession {
  sessionId: string;
  updatedAt: number;
}

const connectorSessionCache = new Map<string, CachedMcpSession>();

export interface McpConnectorHealthState {
  status: 'unknown' | 'healthy' | 'unhealthy';
  consecutiveFailures: number;
  lastCheckedAt: number;
  lastError: string;
  lastHttpStatus?: number;
  backoffUntil: number;
  authError: boolean;
}

const connectorHealthCache = new Map<string, McpConnectorHealthState>();

function isMcpAuthFailure(errMsg: string, httpStatus?: number): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true;
  return /\b(?:401|403)\b|unauthori[sz]ed|forbidden|auth(?:entication)?\s+(?:failed|expired|invalid)|invalid\s+(?:api[_ -]?key|token)/i.test(
    errMsg
  );
}

export function getMcpConnectorHealth(connectorId: string): McpConnectorHealthState | null {
  const cur = connectorHealthCache.get(connectorId);
  return cur ? { ...cur } : null;
}

export function resetMcpConnectorHealth(connectorId?: string): void {
  if (connectorId) {
    connectorHealthCache.delete(connectorId);
    connectorSessionCache.delete(connectorId);
  } else {
    connectorHealthCache.clear();
    connectorSessionCache.clear();
  }
}

export function recordMcpConnectorSuccess(connectorId: string, nowMs = Date.now()): McpConnectorHealthState {
  const next: McpConnectorHealthState = {
    status: 'healthy',
    consecutiveFailures: 0,
    lastCheckedAt: nowMs,
    lastError: '',
    backoffUntil: 0,
    authError: false
  };
  connectorHealthCache.set(connectorId, next);
  return next;
}

export function recordMcpConnectorFailure(
  connectorId: string,
  err: unknown,
  opts?: { nowMs?: number; baseBackoffMs?: number; maxBackoffMs?: number }
): McpConnectorHealthState {
  const nowMs = opts?.nowMs ?? Date.now();
  const baseBackoff = Math.max(1000, opts?.baseBackoffMs ?? MCP_HEALTH_BASE_BACKOFF_MS);
  const maxBackoff = Math.max(baseBackoff, opts?.maxBackoffMs ?? MCP_HEALTH_MAX_BACKOFF_MS);
  const prev = connectorHealthCache.get(connectorId);
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;
  const httpStatus = (err as { httpStatus?: number } | null)?.httpStatus;
  const msg = (err instanceof Error ? err.message : String(err || '连接器不可用')).slice(0, 300);
  const authError = isMcpAuthFailure(msg, httpStatus);
  const delayMs = Math.min(maxBackoff, baseBackoff * Math.pow(2, consecutiveFailures - 1));
  const next: McpConnectorHealthState = {
    status: 'unhealthy',
    consecutiveFailures,
    lastCheckedAt: nowMs,
    lastError: msg,
    ...(typeof httpStatus === 'number' ? { lastHttpStatus: httpStatus } : {}),
    backoffUntil: nowMs + delayMs,
    authError
  };
  connectorHealthCache.set(connectorId, next);
  connectorSessionCache.delete(connectorId);
  return next;
}

export async function preflightMcpConnectorHealth(
  row: McpConnectorRow,
  opts?: { nowMs?: number; ttlMs?: number; timeoutMs?: number; baseBackoffMs?: number }
): Promise<
  | { ok: true; cached: boolean }
  | { ok: false; skippedByBackoff: boolean; retryAfterSec: number; authError: boolean; message: string }
> {
  const nowMs = opts?.nowMs ?? Date.now();
  const ttlMs = opts?.ttlMs ?? MCP_HEALTH_TTL_MS;
  const timeoutMs = Math.max(500, opts?.timeoutMs ?? MCP_HEALTH_PREFLIGHT_TIMEOUT_MS);
  const cached = connectorHealthCache.get(row.id);

  if (cached && cached.status === 'unhealthy' && nowMs < cached.backoffUntil) {
    const retryAfterSec = Math.max(1, Math.ceil((cached.backoffUntil - nowMs) / 1000));
    const message = cached.authError
      ? `连接器「${row.name}」鉴权失效并处于故障退避中（约 ${retryAfterSec} 秒后重试，原因：${cached.lastError}）。请勿继续重试该连接器，改用其他方式完成任务或提示用户在「设置 → 连接器」更新令牌后重新测通。`
      : `连接器「${row.name}」当前不可用并处于故障退避中（约 ${retryAfterSec} 秒后自动恢复探测，原因：${cached.lastError}）。请勿重复调用该连接器，请改用备用方案或向用户说明。`;
    return {
      ok: false,
      skippedByBackoff: true,
      retryAfterSec,
      authError: cached.authError,
      message
    };
  }

  if (cached && cached.status === 'healthy' && nowMs - cached.lastCheckedAt < ttlMs) {
    return { ok: true, cached: true };
  }

  try {
    const safeUrl = await assertConnectorUrlSafeForRequest(row.endpoint_url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(safeUrl.toString(), {
        method: 'HEAD',
        headers: { 'User-Agent': 'Telo-MCP-Client/1.0' },
        redirect: 'manual',
        signal: controller.signal
      });
      void res.body?.cancel?.();
      if (res.status >= 500) {
        const err = Object.assign(new Error(`连接器预检返回 HTTP ${res.status}`), { httpStatus: res.status });
        const failed = recordMcpConnectorFailure(row.id, err, {
          nowMs,
          baseBackoffMs: opts?.baseBackoffMs
        });
        const retryAfterSec = Math.max(1, Math.ceil((failed.backoffUntil - nowMs) / 1000));
        return {
          ok: false,
          skippedByBackoff: false,
          retryAfterSec,
          authError: false,
          message: `连接器「${row.name}」健康探测失败（HTTP ${res.status}），已进入 ${retryAfterSec} 秒退避期。请改用其他方案或稍后再试。`
        };
      }
      // Any routed 2xx/3xx/4xx response proves endpoint reachability; real auth/protocol checks run in callMcpConnectorTool
      return { ok: true, cached: false };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const failed = recordMcpConnectorFailure(row.id, err, {
      nowMs,
      baseBackoffMs: opts?.baseBackoffMs
    });
    const retryAfterSec = Math.max(1, Math.ceil((failed.backoffUntil - nowMs) / 1000));
    return {
      ok: false,
      skippedByBackoff: false,
      retryAfterSec,
      authError: failed.authError,
      message: `连接器「${row.name}」无法连通（${failed.lastError}），已进入 ${retryAfterSec} 秒故障退避期。请勿重复调用该连接器，请改用其他方式继续。`
    };
  }
}

export function isLocalMcpAllowed(): boolean {
  return process.env.TELO_ALLOW_LOCAL_MCP === '1' || process.env.TELO_RUNTIME_TARGET === 'desktop';
}

function normalizeHost(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function isMetadataHostOrIp(host: string): boolean {
  const h = normalizeHost(host);
  if (
    h === '169.254.169.254' ||
    h.startsWith('169.254.') ||
    h === '100.100.100.200' ||
    h === 'metadata.google.internal' ||
    h === 'metadata.goog' ||
    h === 'metadata.azure.com' ||
    h.startsWith('fe80:') ||
    h.startsWith('::ffff:169.254.')
  ) {
    return true;
  }
  return false;
}

function isPrivateOrLoopbackHostOrIp(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === 'localhost.localdomain' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '0.0.0.0' ||
    h === '::' ||
    h === '::1' ||
    h === '0:0:0:0:0:0:0:1' ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
    h.startsWith('::ffff:127.') ||
    h.startsWith('::ffff:0.0.0.0') ||
    h.startsWith('::ffff:10.') ||
    h.startsWith('::ffff:192.168.') ||
    /^::ffff:172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    (h.includes(':') && (/^f[cd]/i.test(h) || h.startsWith('::ffff:0:')))
  ) {
    return true;
  }
  // Reject pure integer / hex obfuscated IPv4 literals just in case
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) {
    return true;
  }
  return false;
}

export function validateConnectorUrl(
  rawUrl: string
): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: '请填写连接器服务地址（HTTP / HTTPS）' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '服务地址格式无效，请以 https:// 或 http:// 开头' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 协议的远程 MCP 连接器地址' };
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) {
    return { ok: false, error: '服务地址缺少有效主机名' };
  }
  if (isMetadataHostOrIp(host)) {
    return {
      ok: false,
      error: `安全策略已拦截对云元数据/链路本地地址（${parsed.hostname}）的访问`
    };
  }
  if (!isLocalMcpAllowed() && isPrivateOrLoopbackHostOrIp(host)) {
    return {
      ok: false,
      error: `安全策略已拦截对本机或内网地址（${parsed.hostname}）的访问，请使用公开可访问的 HTTPS MCP 地址`
    };
  }
  return { ok: true, url: parsed };
}

async function assertConnectorUrlSafeForRequest(rawUrl: string): Promise<URL> {
  const validated = validateConnectorUrl(rawUrl);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const host = normalizeHost(validated.url.hostname);
  if (net.isIP(host) === 0) {
    try {
      const records = await dns.lookup(host, { all: true });
      const allowLocal = isLocalMcpAllowed();
      for (const rec of records) {
        if (isMetadataHostOrIp(rec.address)) {
          throw new Error(`安全策略已拦截：域名 ${host} 解析到受限元数据地址`);
        }
        if (!allowLocal && isPrivateOrLoopbackHostOrIp(rec.address)) {
          throw new Error(`安全策略已拦截：域名 ${host} 解析到内网或回环地址（${rec.address}）`);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('安全策略已拦截')) {
        throw err;
      }
      // DNS lookup errors (ENOTFOUND, etc.) will surface cleanly during fetch
    }
  }
  return validated.url;
}

function sanitizeCustomHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(input as Record<string, unknown>)) {
    const k = String(rawKey || '').trim();
    if (!k || k.length > 100 || !/^[A-Za-z0-9-]+$/.test(k)) continue;
    if (BLOCKED_CUSTOM_HEADERS.has(k.toLowerCase())) continue;
    const v = String(rawVal ?? '').trim();
    if (!v || v.length > 4096) continue;
    result[k] = v;
  }
  return result;
}

function decryptCustomHeaders(appDb: AppDatabase, enc: string): Record<string, string> {
  if (!enc) return {};
  try {
    const raw = appDb.secretBox.decrypt(enc);
    if (!raw) return {};
    return sanitizeCustomHeaders(JSON.parse(raw));
  } catch {
    return {};
  }
}

function parseToolsJson(raw: string): McpConnectorToolDTO[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: McpConnectorToolDTO[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const name = String((item as Record<string, unknown>).name || '').trim();
      if (!name) continue;
      const description = String((item as Record<string, unknown>).description || '').trim();
      const rawSchema = (item as Record<string, unknown>).inputSchema;
      const inputSchema =
        rawSchema && typeof rawSchema === 'object' && !Array.isArray(rawSchema)
          ? (rawSchema as Record<string, unknown>)
          : undefined;
      out.push({ name, description, ...(inputSchema ? { inputSchema } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

function rowToConnectorDto(appDb: AppDatabase, row: McpConnectorRow): McpConnectorDTO {
  const secretPlain = row.secret_enc ? appDb.secretBox.decrypt(row.secret_enc) : '';
  const customHeaders = decryptCustomHeaders(appDb, row.custom_headers_enc);
  const customHeaderKeys = Object.keys(customHeaders);
  const authType: McpConnectorAuthType = VALID_AUTH_TYPES.has(row.auth_type as McpConnectorAuthType)
    ? (row.auth_type as McpConnectorAuthType)
    : 'none';
  const status: McpConnectorDTO['status'] =
    row.status === 'connected' || row.status === 'error' ? row.status : 'idle';
  const transport: McpConnectorDTO['transport'] = row.transport === 'sse' ? 'sse' : 'http';

  const healthState = connectorHealthCache.get(row.id);

  return {
    id: row.id,
    presetId: row.preset_id || '',
    name: row.name,
    description: row.description || '',
    category: row.category || '通用工具',
    transport,
    endpointUrl: row.endpoint_url,
    authType,
    authHeaderName: row.auth_header_name || 'Authorization',
    hasSecret: secretPlain.length > 0,
    secretMasked: secretPlain ? maskApiKey(secretPlain) : '',
    hasCustomHeaders: customHeaderKeys.length > 0,
    customHeaderKeys,
    enabled: Boolean(row.enabled),
    status,
    tools: parseToolsJson(row.tools_json),
    lastError: row.last_error || '',
    lastTestedAt: row.last_tested_at ?? null,
    ...(healthState
      ? {
          health: {
            status: healthState.status,
            consecutiveFailures: healthState.consecutiveFailures,
            backoffUntil:
              healthState.backoffUntil > Date.now()
                ? new Date(healthState.backoffUntil).toISOString()
                : null,
            authError: healthState.authError,
            lastError: healthState.lastError
          }
        }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function buildConnectorRequestHeaders(
  appDb: AppDatabase,
  row: McpConnectorRow,
  sessionId?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    'User-Agent': 'Telo-MCP-Client/1.0'
  };

  const customHeaders = decryptCustomHeaders(appDb, row.custom_headers_enc);
  for (const [k, v] of Object.entries(customHeaders)) {
    headers[k] = v;
  }

  const secretPlain = row.secret_enc ? appDb.secretBox.decrypt(row.secret_enc).trim() : '';
  if (secretPlain) {
    if (row.auth_type === 'bearer') {
      headers.Authorization = /^Bearer\s+/i.test(secretPlain) ? secretPlain : `Bearer ${secretPlain}`;
    } else if (row.auth_type === 'api_key_header') {
      const headerName = (row.auth_header_name || 'X-API-Key').trim();
      if (/^[A-Za-z0-9-]+$/.test(headerName) && !BLOCKED_CUSTOM_HEADERS.has(headerName.toLowerCase())) {
        headers[headerName] = secretPlain;
      }
    }
  }

  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId;
  }
  return headers;
}

interface JsonRpcEnvelope {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function parseSseJsonRpcPayloads(rawText: string): JsonRpcEnvelope[] {
  const payloads: JsonRpcEnvelope[] = [];
  const normalized = rawText.replace(/\r\n/g, '\n');

  // Split by blank lines first (standard SSE event framing)
  const blocks = normalized.split(/\n\n+/);
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      if (trimmed.startsWith('data:')) {
        dataLines.push(trimmed.slice(5).trim());
      }
    }
    if (dataLines.length === 0) continue;

    // Try joined multi-line JSON payload first
    const joined = dataLines.join('\n').trim();
    if (joined && joined !== '[DONE]') {
      try {
        const parsed = JSON.parse(joined);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object') payloads.push(item as JsonRpcEnvelope);
          }
          continue;
        }
        if (parsed && typeof parsed === 'object') {
          payloads.push(parsed as JsonRpcEnvelope);
          continue;
        }
      } catch {
        // Fall through to try parsing each data line individually
      }
    }

    for (const dl of dataLines) {
      if (!dl || dl === '[DONE]') continue;
      try {
        const parsed = JSON.parse(dl);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payloads.push(parsed as JsonRpcEnvelope);
        }
      } catch {
        // Ignore non-JSON SSE control frames (e.g. endpoint URL)
      }
    }
  }

  return payloads;
}

function parseMcpRpcResponse(
  rawText: string,
  contentType: string,
  expectedId: number
): JsonRpcEnvelope {
  const text = rawText.trim();
  if (!text) {
    throw new Error('MCP 服务返回了空响应');
  }

  const isSse =
    contentType.toLowerCase().includes('text/event-stream') ||
    /^(?:event:|data:|:)/m.test(text);

  let candidates: JsonRpcEnvelope[] = [];
  if (isSse) {
    candidates = parseSseJsonRpcPayloads(text);
  } else {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((x) => x && typeof x === 'object') as JsonRpcEnvelope[];
      } else if (parsed && typeof parsed === 'object') {
        candidates = [parsed as JsonRpcEnvelope];
      }
    } catch {
      // Fallback: some servers return SSE frames without setting text/event-stream header
      candidates = parseSseJsonRpcPayloads(text);
    }
  }

  if (candidates.length === 0) {
    throw new Error(`无法解析 MCP 响应（${contentType || 'unknown'}）：${text.slice(0, 160)}`);
  }

  const exact = candidates.find(
    (c) => c.id === expectedId && (c.result !== undefined || c.error !== undefined)
  );
  if (exact) return exact;

  const withResultOrError = [...candidates]
    .reverse()
    .find((c) => c.result !== undefined || c.error !== undefined);
  return withResultOrError ?? candidates[candidates.length - 1]!;
}

async function postMcpWithSsrfGuard(
  rawUrl: string,
  headers: Record<string, string>,
  bodyStr: string,
  timeoutMs: number
): Promise<Response> {
  let currentUrl = await assertConnectorUrlSafeForRequest(rawUrl);
  let currentHeaders = { ...headers };
  const deadline = Date.now() + Math.max(1000, timeoutMs);

  for (let hop = 0; hop < 4; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error('连接器请求超时');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const resp = await fetch(currentUrl.toString(), {
        method: 'POST',
        headers: currentHeaders,
        body: bodyStr,
        redirect: 'manual',
        signal: controller.signal
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) return resp;
        const nextUrl = new URL(loc, currentUrl);
        await assertConnectorUrlSafeForRequest(nextUrl.toString());
        if (nextUrl.origin !== currentUrl.origin) {
          // Strip sensitive auth headers across origins
          const sanitized: Record<string, string> = {
            'Content-Type': currentHeaders['Content-Type'] || 'application/json',
            Accept: currentHeaders.Accept || 'application/json, text/event-stream',
            'MCP-Protocol-Version': MCP_PROTOCOL_VERSION
          };
          if (currentHeaders['Mcp-Session-Id']) {
            sanitized['Mcp-Session-Id'] = currentHeaders['Mcp-Session-Id'];
          }
          currentHeaders = sanitized;
        }
        currentUrl = nextUrl;
        continue;
      }
      return resp;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒未响应）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('连接器重定向次数过多');
}

async function sendMcpJsonRpc(opts: {
  appDb: AppDatabase;
  row: McpConnectorRow;
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
  timeoutMs: number;
}): Promise<{ envelope: JsonRpcEnvelope; sessionId?: string; status: number }> {
  const headers = buildConnectorRequestHeaders(opts.appDb, opts.row, opts.sessionId);
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: opts.id,
    method: opts.method,
    params: opts.params
  });

  const resp = await postMcpWithSsrfGuard(opts.row.endpoint_url, headers, payload, opts.timeoutMs);
  const nextSessionId = resp.headers.get('mcp-session-id') || opts.sessionId;
  const contentType = resp.headers.get('content-type') || '';
  const text = await resp.text();

  if (!resp.ok) {
    let detail = text.trim().slice(0, 200);
    try {
      const errEnv = parseMcpRpcResponse(text, contentType, opts.id);
      if (errEnv.error?.message) {
        detail = errEnv.error.message;
      }
    } catch {
      // Keep raw HTTP snippet
    }
    const err = new Error(`MCP 服务返回 HTTP ${resp.status}${detail ? `：${detail}` : ''}`) as Error & {
      httpStatus?: number;
    };
    err.httpStatus = resp.status;
    throw err;
  }

  const envelope = parseMcpRpcResponse(text, contentType, opts.id);
  if (envelope.error) {
    const codeStr = envelope.error.code !== undefined ? ` (${envelope.error.code})` : '';
    throw new Error(`MCP 协议错误${codeStr}：${envelope.error.message || '未知错误'}`);
  }
  return { envelope, sessionId: nextSessionId, status: resp.status };
}

async function sendMcpInitializedNotification(
  appDb: AppDatabase,
  row: McpConnectorRow,
  sessionId?: string,
  timeoutMs = 2500
): Promise<void> {
  try {
    const headers = buildConnectorRequestHeaders(appDb, row, sessionId);
    const body = JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {}
    });
    await postMcpWithSsrfGuard(row.endpoint_url, headers, body, timeoutMs);
  } catch {
    // Non-fatal: some stateless MCP endpoints ignore or do not require notifications/initialized
  }
}

interface ProbeMcpResult {
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  sessionId?: string;
  tools: McpConnectorToolDTO[];
}

async function probeAndListMcpTools(
  appDb: AppDatabase,
  row: McpConnectorRow,
  timeoutMs = MCP_REQUEST_TIMEOUT_MS
): Promise<ProbeMcpResult> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1500, deadline - Date.now());

  const initRes = await sendMcpJsonRpc({
    appDb,
    row,
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      clientInfo: { name: 'Telo', version: '0.10.0' }
    },
    timeoutMs: remaining()
  });

  const initResult = (initRes.envelope.result && typeof initRes.envelope.result === 'object'
    ? initRes.envelope.result
    : {}) as {
    protocolVersion?: string;
    serverInfo?: { name?: string; version?: string };
  };
  const sessionId = initRes.sessionId;
  if (sessionId) {
    connectorSessionCache.set(row.id, { sessionId, updatedAt: Date.now() });
  }

  if (deadline - Date.now() > 3500) {
    await sendMcpInitializedNotification(appDb, row, sessionId, Math.min(2500, remaining()));
  }

  const tools: McpConnectorToolDTO[] = [];
  const seenToolNames = new Set<string>();
  let cursor: string | undefined;
  let reqId = 2;

  for (let page = 0; page < 5; page++) {
    const listRes = await sendMcpJsonRpc({
      appDb,
      row,
      id: reqId++,
      method: 'tools/list',
      params: cursor ? { cursor } : {},
      sessionId,
      timeoutMs: remaining()
    });
    const listResult = (listRes.envelope.result && typeof listRes.envelope.result === 'object'
      ? listRes.envelope.result
      : {}) as {
      tools?: Array<{
        name?: unknown;
        description?: unknown;
        inputSchema?: unknown;
      }>;
      nextCursor?: unknown;
    };

    const pageTools = Array.isArray(listResult.tools) ? listResult.tools : [];
    for (const t of pageTools) {
      if (!t || typeof t !== 'object') continue;
      const name = String(t.name || '').trim();
      if (!name || seenToolNames.has(name)) continue;
      seenToolNames.add(name);
      const description = String(t.description || '').trim();
      const inputSchema =
        t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
          ? (t.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} };
      tools.push({ name, description, inputSchema });
      if (tools.length >= MAX_TOOLS_PER_CONNECTOR) break;
    }

    const nextCursor =
      typeof listResult.nextCursor === 'string' && listResult.nextCursor.trim()
        ? listResult.nextCursor.trim()
        : undefined;
    if (!nextCursor || tools.length >= MAX_TOOLS_PER_CONNECTOR) break;
    cursor = nextCursor;
  }

  return {
    serverName: initResult.serverInfo?.name ? String(initResult.serverInfo.name) : undefined,
    serverVersion: initResult.serverInfo?.version ? String(initResult.serverInfo.version) : undefined,
    protocolVersion: initResult.protocolVersion ? String(initResult.protocolVersion) : undefined,
    sessionId,
    tools
  };
}

function formatMcpCallResult(result: unknown): { text: string; isError: boolean } {
  if (result === null || result === undefined) {
    return { text: '（工具执行完成，无返回文本）', isError: false };
  }
  if (typeof result === 'string') {
    return { text: truncateToolOutput(result), isError: false };
  }
  if (typeof result !== 'object') {
    return { text: truncateToolOutput(String(result)), isError: false };
  }

  const obj = result as {
    content?: unknown;
    isError?: unknown;
    structuredContent?: unknown;
  };
  const isError = Boolean(obj.isError);

  if (Array.isArray(obj.content)) {
    const chunks: string[] = [];
    for (const block of obj.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'text' && typeof b.text === 'string') {
        chunks.push(b.text);
      } else if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
        const resObj = b.resource as Record<string, unknown>;
        if (typeof resObj.text === 'string') {
          chunks.push(resObj.text);
        } else if (typeof resObj.uri === 'string') {
          chunks.push(`[资源：${resObj.uri}]`);
        }
      } else if (b.type === 'image') {
        chunks.push(`[图片内容：${String(b.mimeType || 'image')}]`);
      } else if (b.type === 'audio') {
        chunks.push(`[音频内容：${String(b.mimeType || 'audio')}]`);
      } else {
        chunks.push(JSON.stringify(b));
      }
    }
    if (chunks.length > 0) {
      return { text: truncateToolOutput(chunks.join('\n\n')), isError };
    }
  }

  if (obj.structuredContent !== undefined) {
    return { text: truncateToolOutput(JSON.stringify(obj.structuredContent, null, 2)), isError };
  }

  return { text: truncateToolOutput(JSON.stringify(result, null, 2)), isError };
}

function truncateToolOutput(raw: string): string {
  const s = raw.trim();
  if (s.length <= MAX_TOOL_RESULT_CHARS) return s || '（工具未返回内容）';
  return `${s.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n...(连接器返回内容过长，已安全截断至 ${MAX_TOOL_RESULT_CHARS} 字)`;
}

export async function callMcpConnectorTool(
  appDb: AppDatabase,
  row: McpConnectorRow,
  remoteToolName: string,
  argsObj: Record<string, unknown>,
  timeoutMs = MCP_REQUEST_TIMEOUT_MS
): Promise<{ text: string; isError: boolean }> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1500, deadline - Date.now());

  const cached = connectorSessionCache.get(row.id);
  let sessionId =
    cached && Date.now() - cached.updatedAt < SESSION_CACHE_TTL_MS ? cached.sessionId : undefined;

  const ensureInitialized = async (): Promise<string | undefined> => {
    const initRes = await sendMcpJsonRpc({
      appDb,
      row,
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        clientInfo: { name: 'Telo', version: '0.10.0' }
      },
      timeoutMs: remaining()
    });
    const sid = initRes.sessionId;
    if (sid) {
      connectorSessionCache.set(row.id, { sessionId: sid, updatedAt: Date.now() });
    }
    return sid;
  };

  if (!sessionId) {
    sessionId = await ensureInitialized();
  }

  try {
    const callRes = await sendMcpJsonRpc({
      appDb,
      row,
      id: 2,
      method: 'tools/call',
      params: {
        name: remoteToolName,
        arguments: argsObj || {}
      },
      sessionId,
      timeoutMs: remaining()
    });
    return formatMcpCallResult(callRes.envelope.result);
  } catch (err) {
    const httpStatus = (err as { httpStatus?: number })?.httpStatus;
    if (sessionId && (httpStatus === 400 || httpStatus === 404 || httpStatus === 410) && deadline - Date.now() > 3000) {
      connectorSessionCache.delete(row.id);
      const freshSessionId = await ensureInitialized();
      const retryRes = await sendMcpJsonRpc({
        appDb,
        row,
        id: 3,
        method: 'tools/call',
        params: {
          name: remoteToolName,
          arguments: argsObj || {}
        },
        sessionId: freshSessionId,
        timeoutMs: remaining()
      });
      return formatMcpCallResult(retryRes.envelope.result);
    }
    throw err;
  }
}

export async function testMcpConnectorForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  connectorId: string
): Promise<TestMcpConnectorResponse | null> {
  const row = appDb.db
    .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
    .get(connectorId, tenantId, userId) as McpConnectorRow | undefined;
  if (!row) return null;

  const t0 = Date.now();
  const now = new Date().toISOString();
  try {
    const probe = await probeAndListMcpTools(appDb, row, MCP_REQUEST_TIMEOUT_MS);
    recordMcpConnectorSuccess(row.id);
    const latencyMs = Date.now() - t0;
    appDb.db
      .prepare(
        `UPDATE mcp_connectors
         SET status = 'connected', tools_json = ?, last_error = '', last_tested_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND user_id = ?`
      )
      .run(JSON.stringify(probe.tools), now, now, row.id, tenantId, userId);

    const updated = appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(row.id, tenantId, userId) as unknown as McpConnectorRow;
    const dto = rowToConnectorDto(appDb, updated);
    return {
      ok: true,
      latencyMs,
      serverName: probe.serverName,
      serverVersion: probe.serverVersion,
      protocolVersion: probe.protocolVersion,
      tools: probe.tools,
      message: `连接成功（${latencyMs}ms），已发现 ${probe.tools.length} 项可用工具`,
      connector: dto
    };
  } catch (err) {
    recordMcpConnectorFailure(row.id, err);
    const latencyMs = Date.now() - t0;
    const errMsg = err instanceof Error ? err.message : '连接测通失败';
    appDb.db
      .prepare(
        `UPDATE mcp_connectors
         SET status = 'error', last_error = ?, last_tested_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND user_id = ?`
      )
      .run(errMsg.slice(0, 500), now, now, row.id, tenantId, userId);

    const updated = appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(row.id, tenantId, userId) as unknown as McpConnectorRow;
    const dto = rowToConnectorDto(appDb, updated);
    return {
      ok: false,
      latencyMs,
      tools: dto.tools,
      message: errMsg,
      connector: dto
    };
  }
}

function sanitizeToolSchema(raw?: Record<string, unknown>): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  const copy: Record<string, unknown> = { ...raw };
  if (copy.type !== 'object') {
    copy.type = 'object';
  }
  if (!copy.properties || typeof copy.properties !== 'object' || Array.isArray(copy.properties)) {
    copy.properties = {};
  }
  return copy;
}

function normalizeConnectorToolName(
  connectorId: string,
  rawToolName: string,
  usedNames: Set<string>
): string {
  const shortId =
    connectorId
      .replace(/^mcp_/, '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase()
      .slice(0, 6) || 'conn';
  const safeSlug =
    rawToolName
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 44) || 'tool';
  let candidate = `mcp_${shortId}_${safeSlug}`;
  let idx = 2;
  while (usedNames.has(candidate)) {
    const suffix = `_${idx++}`;
    candidate = `mcp_${shortId}_${safeSlug.slice(0, 44 - suffix.length)}${suffix}`;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * Build real Pi AgentTool instances for all enabled MCP connectors belonging to this user.
 * All bots and sessions inherit these tools automatically without manual per-bot ticking.
 */
export function buildConnectorToolsForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  mcpPolicy?: BotMcpPolicy
): AgentTool<any>[] {
  if (mcpPolicy?.mode === 'none') {
    return [];
  }
  const selectedIds =
    mcpPolicy?.mode === 'selected' ? new Set(mcpPolicy.connectorIds.map((x) => String(x))) : null;
  const rows = appDb.db
    .prepare(
      `SELECT * FROM mcp_connectors
       WHERE tenant_id = ? AND user_id = ? AND enabled = 1
       ORDER BY created_at ASC`
    )
    .all(tenantId, userId) as unknown as McpConnectorRow[];

  const usedNames = new Set<string>();
  const agentTools: AgentTool<any>[] = [];

  for (const row of rows) {
    if (selectedIds && !selectedIds.has(row.id)) continue;
    const tools = parseToolsJson(row.tools_json);
    if (tools.length === 0) continue;

    for (const t of tools) {
      const normalizedName = normalizeConnectorToolName(row.id, t.name, usedNames);
      const connectorId = row.id;
      const connectorName = row.name;
      const remoteToolName = t.name;

      const healthHint = (() => {
        const hs = connectorHealthCache.get(connectorId);
        if (hs && hs.status === 'unhealthy' && Date.now() < hs.backoffUntil) {
          return '（当前连接异常退避中）';
        }
        return '';
      })();

      agentTools.push({
        name: normalizedName,
        label: `${connectorName} · ${remoteToolName}`,
        description: `[连接器：${connectorName}${healthHint}] ${t.description || `调用外部连接器「${connectorName}」的 ${remoteToolName} 工具`}`,
        parameters: sanitizeToolSchema(t.inputSchema) as any,
        execute: async (_toolCallId, params: Record<string, unknown>) => {
          const freshRow = appDb.db
            .prepare(
              'SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ? AND enabled = 1'
            )
            .get(connectorId, tenantId, userId) as McpConnectorRow | undefined;
          if (!freshRow) {
            return {
              content: [{ type: 'text', text: `连接器「${connectorName}」已停用或已移除，无法执行工具调用。` }],
              details: { connectorId, connectorName, remoteTool: remoteToolName },
              isError: true
            };
          }
          const preflight = await preflightMcpConnectorHealth(freshRow);
          if (!preflight.ok) {
            return {
              content: [{ type: 'text', text: preflight.message }],
              details: {
                connectorId,
                connectorName,
                remoteTool: remoteToolName,
                skippedByBackoff: preflight.skippedByBackoff,
                retryAfterSec: preflight.retryAfterSec,
                authError: preflight.authError
              },
              isError: true
            };
          }
          try {
            const out = await callMcpConnectorTool(
              appDb,
              freshRow,
              remoteToolName,
              params && typeof params === 'object' ? params : {},
              MCP_REQUEST_TIMEOUT_MS
            );
            recordMcpConnectorSuccess(connectorId);
            return {
              content: [{ type: 'text', text: out.text }],
              details: {
                connectorId,
                connectorName,
                remoteTool: remoteToolName
              },
              ...(out.isError ? { isError: true } : {})
            };
          } catch (err) {
            const failed = recordMcpConnectorFailure(connectorId, err);
            const retryAfterSec = Math.max(1, Math.ceil((failed.backoffUntil - Date.now()) / 1000));
            const msg = err instanceof Error ? err.message : '连接器调用失败';
            const hint = failed.authError
              ? `（鉴权异常，已退避 ${retryAfterSec} 秒；请提示用户在「设置 → 连接器」更新令牌）`
              : `（已进入 ${retryAfterSec} 秒故障退避期，请勿重复尝试该连接器）`;
            return {
              content: [{ type: 'text', text: `调用连接器「${connectorName} · ${remoteToolName}」失败：${msg}${hint}` }],
              details: {
                connectorId,
                connectorName,
                remoteTool: remoteToolName,
                consecutiveFailures: failed.consecutiveFailures,
                retryAfterSec,
                authError: failed.authError
              },
              isError: true
            };
          }
        }
      });
    }
  }

  return agentTools;
}

interface ParsedImportEntry {
  name: string;
  url?: string;
  transport?: 'http' | 'sse';
  headers?: Record<string, string>;
  description?: string;
  isStdio?: boolean;
}

function parseImportJsonEntries(rawJson: unknown): ParsedImportEntry[] {
  let parsed: unknown = rawJson;
  if (typeof rawJson === 'string') {
    const trimmed = rawJson.trim();
    if (!trimmed) {
      throw new Error('请粘贴标准 MCP JSON 配置内容');
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('JSON 格式解析失败，请检查引号、逗号和括号是否完整');
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('MCP 配置必须为 JSON 对象或数组');
  }

  const entries: ParsedImportEntry[] = [];

  const extractOne = (fallbackName: string, obj: Record<string, unknown>) => {
    const name = String(obj.name || fallbackName || '未命名连接器').trim().slice(0, 80);
    const rawUrl = String(obj.url || obj.serverUrl || obj.endpoint || obj.endpointUrl || '').trim();
    const rawHeaders = sanitizeCustomHeaders(obj.headers);
    const hasCommand =
      (typeof obj.command === 'string' && obj.command.trim().length > 0) ||
      (Array.isArray(obj.args) && obj.args.length > 0);
    const rawType = String(obj.type || obj.transport || '').toLowerCase();
    const transport: 'http' | 'sse' =
      rawType === 'sse' || /\/sse(?:\?|$)/i.test(rawUrl) ? 'sse' : 'http';
    const description = typeof obj.description === 'string' ? obj.description.trim().slice(0, 240) : '';

    if (!rawUrl && hasCommand) {
      entries.push({ name, isStdio: true });
      return;
    }
    if (rawUrl) {
      entries.push({
        name,
        url: rawUrl,
        transport,
        headers: rawHeaders,
        description
      });
      return;
    }
    entries.push({ name, isStdio: false });
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        extractOne(`连接器 ${idx + 1}`, item as Record<string, unknown>);
      }
    });
    return entries;
  }

  const root = parsed as Record<string, unknown>;
  const serverMapCandidate =
    (root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : null) ||
    (root.servers && typeof root.servers === 'object' && !Array.isArray(root.servers)
      ? (root.servers as Record<string, unknown>)
      : null);

  if (serverMapCandidate) {
    for (const [serverKey, serverVal] of Object.entries(serverMapCandidate)) {
      if (serverVal && typeof serverVal === 'object' && !Array.isArray(serverVal)) {
        extractOne(serverKey, serverVal as Record<string, unknown>);
      }
    }
    return entries;
  }

  // Single connector object { url: "...", headers: {...} }
  if (root.url || root.serverUrl || root.endpoint || root.endpointUrl || root.command) {
    extractOne(String(root.name || '自定义 MCP 连接器'), root);
    return entries;
  }

  // Map of { "<name>": { url: "..." } } without outer mcpServers wrapper
  for (const [k, v] of Object.entries(root)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      if (obj.url || obj.serverUrl || obj.endpoint || obj.endpointUrl || obj.command) {
        extractOne(k, obj);
      }
    }
  }

  return entries;
}

function inferAuthFromHeaders(headers: Record<string, string>): {
  authType: McpConnectorAuthType;
  authHeaderName: string;
  secret: string;
  customHeaders: Record<string, string>;
} {
  const keys = Object.keys(headers);
  if (keys.length === 0) {
    return { authType: 'none', authHeaderName: 'Authorization', secret: '', customHeaders: {} };
  }
  if (keys.length === 1) {
    const key = keys[0]!;
    const val = headers[key]!;
    if (key.toLowerCase() === 'authorization' && /^Bearer\s+/i.test(val)) {
      return {
        authType: 'bearer',
        authHeaderName: 'Authorization',
        secret: val.replace(/^Bearer\s+/i, '').trim(),
        customHeaders: {}
      };
    }
    return {
      authType: 'api_key_header',
      authHeaderName: key,
      secret: val,
      customHeaders: {}
    };
  }
  return {
    authType: 'custom_headers',
    authHeaderName: 'Authorization',
    secret: '',
    customHeaders: headers
  };
}

export function resolveConfiguredSearchConnector(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): { provider: 'free' | 'bocha' | 'tavily'; apiKey: string; connectorName?: string } {
  const rows = appDb.db
    .prepare(
      `SELECT * FROM mcp_connectors
       WHERE tenant_id = ? AND user_id = ? AND enabled = 1
       ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, updated_at DESC`
    )
    .all(tenantId, userId) as unknown as McpConnectorRow[];

  const extractApiKey = (row: McpConnectorRow): string => {
    if (row.secret_enc) {
      try {
        const plain = appDb.secretBox.decrypt(row.secret_enc).trim();
        if (plain) return plain.replace(/^Bearer\s+/i, '').trim();
      } catch {
        // ignore decrypt error
      }
    }
    const customHeaders = decryptCustomHeaders(appDb, row.custom_headers_enc);
    for (const [k, v] of Object.entries(customHeaders)) {
      if (/^(?:authorization|x-api-key|api-key)$/i.test(k) && v.trim()) {
        return v.trim().replace(/^Bearer\s+/i, '').trim();
      }
    }
    try {
      const parsed = new URL(row.endpoint_url);
      for (const param of ['tavilyApiKey', 'api_key', 'apiKey', 'token', 'key']) {
        const qVal = parsed.searchParams.get(param)?.trim();
        if (qVal) return qVal;
      }
    } catch {
      // ignore invalid url
    }
    return '';
  };

  for (const row of rows) {
    const preset = String(row.preset_id || '').toLowerCase();
    const url = String(row.endpoint_url || '').toLowerCase();
    const name = String(row.name || '').toLowerCase();

    const isBocha = preset === 'bocha-search' || url.includes('bochaai.com') || /\bbocha\b|博查/.test(name);
    if (isBocha) {
      const key = extractApiKey(row);
      if (key) return { provider: 'bocha', apiKey: key, connectorName: row.name };
    }
    const isTavily = preset === 'tavily-search' || url.includes('tavily.com') || /\btavily\b/.test(name);
    if (isTavily) {
      const key = extractApiKey(row);
      if (key) return { provider: 'tavily', apiKey: key, connectorName: row.name };
    }
  }

  return { provider: 'free', apiKey: '' };
}

export function listConnectorsForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): McpConnectorDTO[] {
  const rows = appDb.db
    .prepare(
      `SELECT * FROM mcp_connectors
       WHERE tenant_id = ? AND user_id = ?
       ORDER BY created_at DESC`
    )
    .all(tenantId, userId) as unknown as McpConnectorRow[];
  return rows.map((r) => rowToConnectorDto(appDb, r));
}

export function createConnectorsRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/connectors', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const connectors = listConnectorsForUser(appDb, user.tenantId, user.id);
    res.json({
      presets: MCP_CONNECTOR_PRESETS,
      connectors
    });
  });

  router.post('/connectors', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as CreateMcpConnectorRequest;
    const preset = body.presetId
      ? MCP_CONNECTOR_PRESETS.find((p) => p.presetId === body.presetId)
      : undefined;

    const name = String(body.name || preset?.name || '').trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: '请填写连接器名称' });
      return;
    }

    const endpointRaw = String(body.endpointUrl || preset?.defaultEndpointUrl || '').trim();
    const urlCheck = validateConnectorUrl(endpointRaw);
    if (!urlCheck.ok) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }

    const description = String(body.description ?? preset?.summary ?? '').trim().slice(0, 300);
    const category = String(body.category || preset?.category || '通用工具').trim().slice(0, 40);
    const transport: 'http' | 'sse' =
      body.transport === 'sse' || (!body.transport && /\/sse(?:\?|$)/i.test(endpointRaw)) ? 'sse' : 'http';
    const rawAuthType = (body.authType ?? preset?.authType ?? 'none') as McpConnectorAuthType;
    const authType: McpConnectorAuthType = VALID_AUTH_TYPES.has(rawAuthType) ? rawAuthType : 'none';
    const authHeaderName =
      String(body.authHeaderName || preset?.authHeaderName || 'Authorization').trim().slice(0, 80) ||
      'Authorization';

    const secretPlain = String(body.secret || '').trim();
    const secretEnc = secretPlain ? appDb.secretBox.encrypt(secretPlain) : '';
    const customHeaders = sanitizeCustomHeaders(body.customHeaders);
    const customHeadersEnc =
      Object.keys(customHeaders).length > 0 ? appDb.secretBox.encrypt(JSON.stringify(customHeaders)) : '';

    const enabled = body.enabled !== false ? 1 : 0;
    const id = newId('mcp');
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO mcp_connectors (
          id, tenant_id, user_id, preset_id, name, description, category, transport,
          endpoint_url, auth_type, auth_header_name, secret_enc, custom_headers_enc,
          enabled, status, tools_json, last_error, last_tested_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', '[]', '', NULL, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        preset?.presetId || String(body.presetId || '').trim(),
        name,
        description,
        category,
        transport,
        urlCheck.url.toString(),
        authType,
        authHeaderName,
        secretEnc,
        customHeadersEnc,
        enabled,
        now,
        now
      );

    if (body.autoTest) {
      const testRes = await testMcpConnectorForUser(appDb, user.tenantId, user.id, id);
      if (testRes) {
        res.status(201).json({ connector: testRes.connector, test: testRes });
        return;
      }
    }

    const row = appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(id, user.tenantId, user.id) as unknown as McpConnectorRow;
    res.status(201).json({ connector: rowToConnectorDto(appDb, row) });
  });

  router.post('/connectors/import-json', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as ImportMcpJsonRequest;

    let entries: ParsedImportEntry[];
    try {
      entries = parseImportJsonEntries(body.json);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'JSON 解析失败' });
      return;
    }

    if (entries.length === 0) {
      res.status(400).json({
        error: '未在 JSON 中识别到可导入的 MCP 连接器配置（支持 { "mcpServers": { ... } } 或单个连接器对象）'
      });
      return;
    }

    const imported: McpConnectorDTO[] = [];
    const skipped: ImportMcpJsonSkippedItemDTO[] = [];
    let ssrfBlockedCount = 0;

    for (const entry of entries) {
      if (entry.isStdio) {
        skipped.push({
          name: entry.name,
          reason:
            '该项为本地命令行（stdio）连接器，当前网页端仅支持远程 HTTP / SSE 协议；请在 Telo 桌面端中使用，或改用对应的远程 MCP 地址。'
        });
        continue;
      }
      if (!entry.url) {
        skipped.push({
          name: entry.name,
          reason: '缺少有效的 url 连接器地址字段，已跳过。'
        });
        continue;
      }

      const urlCheck = validateConnectorUrl(entry.url);
      if (!urlCheck.ok) {
        ssrfBlockedCount++;
        skipped.push({
          name: entry.name,
          reason: urlCheck.error
        });
        continue;
      }

      const inferred = inferAuthFromHeaders(entry.headers || {});
      const secretEnc = inferred.secret ? appDb.secretBox.encrypt(inferred.secret) : '';
      const customHeadersEnc =
        Object.keys(inferred.customHeaders).length > 0
          ? appDb.secretBox.encrypt(JSON.stringify(inferred.customHeaders))
          : '';
      const id = newId('mcp');
      const now = new Date().toISOString();

      appDb.db
        .prepare(
          `INSERT INTO mcp_connectors (
            id, tenant_id, user_id, preset_id, name, description, category, transport,
            endpoint_url, auth_type, auth_header_name, secret_enc, custom_headers_enc,
            enabled, status, tools_json, last_error, last_tested_at, created_at, updated_at
          ) VALUES (?, ?, ?, '', ?, ?, '通用工具', ?, ?, ?, ?, ?, ?, 1, 'idle', '[]', '', NULL, ?, ?)`
        )
        .run(
          id,
          user.tenantId,
          user.id,
          entry.name,
          entry.description || '',
          entry.transport || 'http',
          urlCheck.url.toString(),
          inferred.authType,
          inferred.authHeaderName,
          secretEnc,
          customHeadersEnc,
          now,
          now
        );

      if (body.autoTest) {
        const tested = await testMcpConnectorForUser(appDb, user.tenantId, user.id, id);
        if (tested) {
          imported.push(tested.connector);
          continue;
        }
      }

      const row = appDb.db
        .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(id, user.tenantId, user.id) as unknown as McpConnectorRow;
      imported.push(rowToConnectorDto(appDb, row));
    }

    // If nothing was imported and every failure was an SSRF violation, return 400 explicitly
    if (imported.length === 0 && ssrfBlockedCount > 0 && ssrfBlockedCount === skipped.length) {
      res.status(400).json({
        error: skipped[0]!.reason,
        imported,
        skipped
      });
      return;
    }

    let message = '';
    if (imported.length > 0 && skipped.length === 0) {
      message = `已成功导入 ${imported.length} 个 MCP 连接器`;
    } else if (imported.length > 0 && skipped.length > 0) {
      message = `已导入 ${imported.length} 个远程 MCP 连接器，另有 ${skipped.length} 项未导入（详见说明）`;
    } else {
      message =
        skipped.length > 0
          ? `未导入远程连接器：${skipped[0]!.reason}`
          : '未识别到可导入的远程 HTTP / SSE 连接器';
    }

    const resp: ImportMcpJsonResponse = { imported, skipped, message };
    res.status(imported.length > 0 ? 201 : 200).json(resp);
  });

  router.patch('/connectors/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as McpConnectorRow | undefined;
    if (!existing) {
      res.status(404).json({ error: '未找到该连接器' });
      return;
    }

    const body = (req.body || {}) as UpdateMcpConnectorRequest;
    const nextName =
      body.name !== undefined ? String(body.name).trim().slice(0, 80) : existing.name;
    if (!nextName) {
      res.status(400).json({ error: '连接器名称不能为空' });
      return;
    }

    let nextUrl = existing.endpoint_url;
    let connectionChanged = false;
    if (body.endpointUrl !== undefined) {
      const check = validateConnectorUrl(body.endpointUrl);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      nextUrl = check.url.toString();
      if (nextUrl !== existing.endpoint_url) connectionChanged = true;
    }

    const nextDesc =
      body.description !== undefined
        ? String(body.description).trim().slice(0, 300)
        : existing.description;
    const nextCategory =
      body.category !== undefined
        ? String(body.category).trim().slice(0, 40) || '通用工具'
        : existing.category;
    const nextTransport =
      body.transport !== undefined
        ? body.transport === 'sse'
          ? 'sse'
          : 'http'
        : existing.transport;
    const nextAuthType =
      body.authType !== undefined && VALID_AUTH_TYPES.has(body.authType)
        ? body.authType
        : existing.auth_type;
    const nextAuthHeaderName =
      body.authHeaderName !== undefined
        ? String(body.authHeaderName).trim().slice(0, 80) || 'Authorization'
        : existing.auth_header_name;

    let nextSecretEnc = existing.secret_enc;
    if (body.clearSecret) {
      nextSecretEnc = '';
      connectionChanged = true;
    } else if (typeof body.secret === 'string' && body.secret.trim().length > 0) {
      nextSecretEnc = appDb.secretBox.encrypt(body.secret.trim());
      connectionChanged = true;
    }

    let nextCustomHeadersEnc = existing.custom_headers_enc;
    if (body.customHeaders !== undefined) {
      const sanitized = sanitizeCustomHeaders(body.customHeaders);
      nextCustomHeadersEnc =
        Object.keys(sanitized).length > 0 ? appDb.secretBox.encrypt(JSON.stringify(sanitized)) : '';
      connectionChanged = true;
    }

    if (nextAuthType !== existing.auth_type || nextAuthHeaderName !== existing.auth_header_name) {
      connectionChanged = true;
    }

    const nextEnabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `UPDATE mcp_connectors
         SET name = ?, description = ?, category = ?, transport = ?, endpoint_url = ?,
             auth_type = ?, auth_header_name = ?, secret_enc = ?, custom_headers_enc = ?,
             enabled = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND user_id = ?`
      )
      .run(
        nextName,
        nextDesc,
        nextCategory,
        nextTransport,
        nextUrl,
        nextAuthType,
        nextAuthHeaderName,
        nextSecretEnc,
        nextCustomHeadersEnc,
        nextEnabled,
        now,
        existing.id,
        user.tenantId,
        user.id
      );

    if (connectionChanged || body.enabled !== undefined) {
      resetMcpConnectorHealth(existing.id);
    }

    const updated = appDb.db
      .prepare('SELECT * FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(existing.id, user.tenantId, user.id) as unknown as McpConnectorRow;
    res.json({ connector: rowToConnectorDto(appDb, updated) });
  });

  router.delete('/connectors/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const result = appDb.db
      .prepare('DELETE FROM mcp_connectors WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.id, user.tenantId, user.id);
    if (result.changes === 0) {
      res.status(404).json({ error: '未找到该连接器' });
      return;
    }
    resetMcpConnectorHealth(req.params.id);
    res.json({ ok: true });
  });

  router.post('/connectors/:id/test', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tested = await testMcpConnectorForUser(appDb, user.tenantId, user.id, req.params.id);
    if (!tested) {
      res.status(404).json({ error: '未找到该连接器' });
      return;
    }
    res.json(tested);
  });

  return router;
}
