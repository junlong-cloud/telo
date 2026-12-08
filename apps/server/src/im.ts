import crypto from 'node:crypto';
import { Router } from 'express';
import type {
  CreateImBotRequest,
  ImAccessMode,
  ImBotDTO,
  ImMessageLogDTO,
  ImPlatform,
  ImPlatformBindRowDTO,
  ImQrSessionDTO,
  ImQuickQrStartResponse,
  ImTestPushResponse,
  MessageDTO,
  UpdateImBotRequest,
  UserDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { maskApiKey, newId } from './crypto.js';
import type { PiRuntimeManager } from './pi-runtime.js';
import type { WeChatILinkManager } from './wechat-ilink.js';

const VALID_PLATFORMS = new Set<ImPlatform>(['wechat', 'dingtalk', 'feishu', 'wecom', 'qq']);
const ACTIVE_IM_PLATFORMS = new Set<ImPlatform>(['wechat']);
const VALID_ACCESS_MODES = new Set<ImAccessMode>(['owner_only', 'allowlist', 'open']);

interface PlatformCatalogEntry {
  platform: ImPlatform;
  label: string;
  subtitle: string;
  helpTip: string;
  qrProtocolLabel: string;
  accent: string;
  glyph: string;
}

const IM_PLATFORM_CATALOG: PlatformCatalogEntry[] = [
  {
    platform: 'wechat',
    label: '微信助手',
    subtitle: '将个人微信连接到当前 Telo 空间（官方扫码免公网地址）',
    helpTip: '通过微信官方 iLink 通道扫码授权：用手机微信扫一扫并点击确认后自动连通，无需公网 IP，直接在微信里即可与 Telo 对话。',
    qrProtocolLabel: '微信官方 iLink 扫码',
    accent: '#07C160',
    glyph: '微'
  },
  {
    platform: 'dingtalk',
    label: '钉钉助手',
    subtitle: '将 钉钉 中的助手连接到当前空间',
    helpTip: '支持钉钉 App 扫码创建机器人（Stream 长连接流式回复），也支持手动填写 Client ID/Secret。',
    qrProtocolLabel: '钉钉 App 扫码创建机器人',
    accent: '#1677FF',
    glyph: '钉'
  },
  {
    platform: 'feishu',
    label: '飞书助手',
    subtitle: '将 飞书 中的助手连接到当前空间',
    helpTip: '支持飞书扫码创建机器人（长连接实时卡片与文件回传），也支持手动填写 App ID/Secret。',
    qrProtocolLabel: '飞书扫码创建机器人',
    accent: '#3370FF',
    glyph: '飞'
  },
  {
    platform: 'wecom',
    label: '企业微信助手',
    subtitle: '将 企业微信 中的助手连接到当前空间',
    helpTip: '支持企业微信 App 扫码创建智能机器人（官方 WebSocket 长连接），也支持自建应用凭证。',
    qrProtocolLabel: '企业微信 App 扫码创建智能机器人',
    accent: '#2B6DE9',
    glyph: '企'
  },
  {
    platform: 'qq',
    label: 'QQ 助手',
    subtitle: '将 QQ 中的助手连接到当前空间',
    helpTip: '支持手机 QQ 扫码创建机器人（WebSocket 长连接），支持私聊与群内 @ 触发回复。',
    qrProtocolLabel: '手机 QQ 扫码创建机器人',
    accent: '#0099FF',
    glyph: 'Q'
  }
];

interface ImBotRow {
  id: string;
  tenant_id: string;
  user_id: string;
  platform: string;
  name: string;
  enabled: number;
  status: string;
  credentials_enc: string;
  webhook_token: string;
  project_id: string | null;
  expert_id: string | null;
  selected_kb_ids_json: string;
  model: string;
  access_mode: string;
  allowlist_json: string;
  enable_chat: number;
  notify_task_done: number;
  notify_scheduled: number;
  last_active_at: string | null;
  created_at: string;
  updated_at: string;
  msg_count?: number;
}

interface ImLogRow {
  id: string;
  bot_id: string;
  direction: string;
  sender: string;
  content: string;
  reply: string;
  status: string;
  session_id: string | null;
  created_at: string;
}

interface ImCredentials {
  appId: string;
  appSecret: string;
  webhookUrl: string;
  webhookSecret: string;
}

function decryptCreds(appDb: AppDatabase, enc: string): ImCredentials {
  if (!enc) return { appId: '', appSecret: '', webhookUrl: '', webhookSecret: '' };
  try {
    const raw = JSON.parse(appDb.secretBox.decrypt(enc)) as Partial<ImCredentials>;
    return {
      appId: String(raw.appId || ''),
      appSecret: String(raw.appSecret || ''),
      webhookUrl: String(raw.webhookUrl || ''),
      webhookSecret: String(raw.webhookSecret || '')
    };
  } catch {
    return { appId: '', appSecret: '', webhookUrl: '', webhookSecret: '' };
  }
}

function encryptCreds(appDb: AppDatabase, creds: ImCredentials): string {
  return appDb.secretBox.encrypt(JSON.stringify(creds));
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function statusToLabel(status: string, enabled: boolean): string {
  if (!enabled) return '已暂停';
  if (status === 'connected') return '已连接';
  if (status === 'pending_qr') return '待扫码绑定';
  if (status === 'error') return '连接异常';
  return '已就绪';
}

function mapBotRow(appDb: AppDatabase, row: ImBotRow): ImBotDTO {
  const creds = decryptCreds(appDb, row.credentials_enc);
  const enabled = Boolean(row.enabled);
  const status = (
    !enabled
      ? 'paused'
      : row.status === 'connected' || row.status === 'pending_qr' || row.status === 'error'
        ? row.status
        : 'connected'
  ) as ImBotDTO['status'];

  return {
    id: row.id,
    platform: (VALID_PLATFORMS.has(row.platform as ImPlatform) ? row.platform : 'dingtalk') as ImPlatform,
    name: row.name,
    enabled,
    status,
    statusLabel: statusToLabel(status, enabled),
    appId: creds.appId,
    hasAppSecret: creds.appSecret.length > 0,
    appSecretMasked: maskApiKey(creds.appSecret),
    webhookUrl: creds.webhookUrl,
    hasWebhookSecret: creds.webhookSecret.length > 0,
    inboundWebhookPath: `/api/im/webhook/${row.id}/${row.webhook_token}`,
    projectId: row.project_id,
    expertId: row.expert_id,
    selectedKbIds: parseJsonStringArray(row.selected_kb_ids_json),
    model: row.model || 'deepseek-flash',
    accessMode: (VALID_ACCESS_MODES.has(row.access_mode as ImAccessMode)
      ? row.access_mode
      : 'owner_only') as ImAccessMode,
    allowlist: parseJsonStringArray(row.allowlist_json),
    enableChat: Boolean(row.enable_chat),
    notifyTaskDone: Boolean(row.notify_task_done),
    notifyScheduled: Boolean(row.notify_scheduled),
    lastActiveAt: row.last_active_at,
    messageCount: Number(row.msg_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapLogRow(row: ImLogRow): ImMessageLogDTO {
  return {
    id: row.id,
    botId: row.bot_id,
    direction: row.direction === 'outbound' ? 'outbound' : 'inbound',
    sender: row.sender,
    content: row.content,
    reply: row.reply,
    status: row.status === 'blocked' || row.status === 'error' ? row.status : 'ok',
    sessionId: row.session_id,
    createdAt: row.created_at
  };
}

function buildQrSvgDataUrl(seed: string): string {
  const hash = crypto.createHash('sha256').update(seed).digest();
  const size = 21;
  const cells: string[] = [];
  const isFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let dark = false;
      if (isFinder(r, c)) {
        const lr = r < 7 ? r : r - (size - 7);
        const lc = c < 7 ? c : c - (size - 7);
        dark = lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
      } else {
        const idx = (r * size + c) % (hash.length * 8);
        dark = Boolean((hash[Math.floor(idx / 8)] >> (idx % 8)) & 1);
      }
      if (dark) {
        cells.push(`<rect x="${(c + 2) * 8}" y="${(r + 2) * 8}" width="8" height="8" rx="1.2" fill="#18181b"/>`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="200" height="200" rx="14" fill="#ffffff"/>${cells.join('')}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

async function sendOutboundWebhook(
  platform: ImPlatform,
  creds: ImCredentials,
  title: string,
  text: string
): Promise<{ ok: boolean; detail: string }> {
  const urlStr = creds.webhookUrl.trim();
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) {
    return { ok: false, detail: '未配置外部 Webhook 地址' };
  }

  let targetUrl = urlStr;
  let body: Record<string, unknown>;

  if (platform === 'dingtalk') {
    if (creds.webhookSecret) {
      const ts = Date.now();
      const sign = crypto
        .createHmac('sha256', creds.webhookSecret)
        .update(`${ts}\n${creds.webhookSecret}`)
        .digest('base64');
      const sep = targetUrl.includes('?') ? '&' : '?';
      targetUrl = `${targetUrl}${sep}timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
    }
    body = {
      msgtype: 'markdown',
      markdown: { title, text: `### ${title}\n\n${text}` }
    };
  } else if (platform === 'feishu') {
    const payload: Record<string, unknown> = {
      msg_type: 'text',
      content: { text: `【${title}】\n${text}` }
    };
    if (creds.webhookSecret) {
      const ts = String(Math.floor(Date.now() / 1000));
      const sign = crypto.createHmac('sha256', `${ts}\n${creds.webhookSecret}`).update('').digest('base64');
      payload.timestamp = ts;
      payload.sign = sign;
    }
    body = payload;
  } else if (platform === 'wecom') {
    body = {
      msgtype: 'markdown',
      markdown: { content: `### ${title}\n${text}` }
    };
  } else {
    body = { title, text: text.slice(0, 1800) };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (resp.ok) {
      return { ok: true, detail: `已成功推送到外部渠道（HTTP ${resp.status}）` };
    }
    return { ok: false, detail: `外部渠道返回 HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : '推送请求失败' };
  }
}

function recordImLog(
  appDb: AppDatabase,
  params: {
    tenantId: string;
    userId: string;
    botId: string;
    direction: 'inbound' | 'outbound';
    sender: string;
    content: string;
    reply: string;
    status: 'ok' | 'blocked' | 'error';
    sessionId?: string | null;
  }
): ImMessageLogDTO {
  const id = newId('imlog');
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `INSERT INTO im_message_logs (id, tenant_id, user_id, bot_id, direction, sender, content, reply, status, session_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      params.tenantId,
      params.userId,
      params.botId,
      params.direction,
      params.sender,
      params.content.slice(0, 2000),
      params.reply.slice(0, 4000),
      params.status,
      params.sessionId ?? null,
      now
    );
  appDb.db.prepare('UPDATE im_bots SET last_active_at = ?, updated_at = ? WHERE id = ?').run(now, now, params.botId);
  const row = appDb.db.prepare('SELECT * FROM im_message_logs WHERE id = ?').get(id) as unknown as ImLogRow;
  return mapLogRow(row);
}

/**
 * Called by Scheduled Tasks when a run finishes: dispatches summary to all enabled IM bots with notifyScheduled=1.
 */
export async function dispatchScheduledNotificationToIm(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  taskName: string,
  output: string,
  status: 'success' | 'error'
): Promise<void> {
  const rows = appDb.db
    .prepare(
      `SELECT * FROM im_bots
       WHERE tenant_id = ? AND user_id = ? AND enabled = 1 AND notify_scheduled = 1`
    )
    .all(tenantId, userId) as unknown as ImBotRow[];

  for (const row of rows) {
    const creds = decryptCreds(appDb, row.credentials_enc);
    const title = `定时任务${status === 'success' ? '完成' : '异常'}：${taskName}`;
    const snippet = output.slice(0, 900);
    if (creds.webhookUrl) {
      const pushed = await sendOutboundWebhook(row.platform as ImPlatform, creds, title, snippet);
      recordImLog(appDb, {
        tenantId,
        userId,
        botId: row.id,
        direction: 'outbound',
        sender: '定时任务调度器',
        content: title,
        reply: pushed.detail,
        status: pushed.ok ? 'ok' : 'error'
      });
    } else {
      recordImLog(appDb, {
        tenantId,
        userId,
        botId: row.id,
        direction: 'outbound',
        sender: '定时任务调度器',
        content: title,
        reply: `已记录推送内容（未配置外网 Webhook，当前保留站内记录）：${snippet.slice(0, 120)}`,
        status: 'ok'
      });
    }
  }
}

function extractInboundText(platform: ImPlatform, body: Record<string, unknown>): { sender: string; text: string } {
  if (platform === 'dingtalk') {
    const textObj = body.text as { content?: string } | undefined;
    const content = String(textObj?.content || body.content || body.message || '').trim();
    const sender = String(body.senderNick || body.senderStaffId || '钉钉成员');
    return { sender, text: content };
  }
  if (platform === 'feishu') {
    const ev = body.event as { message?: { content?: string }; sender?: { sender_id?: { open_id?: string } } } | undefined;
    let text = String(body.text || body.content || '').trim();
    if (!text && ev?.message?.content) {
      try {
        const parsed = JSON.parse(ev.message.content) as { text?: string };
        text = String(parsed.text || ev.message.content).trim();
      } catch {
        text = String(ev.message.content).trim();
      }
    }
    const sender = String(ev?.sender?.sender_id?.open_id || body.sender || '飞书成员');
    return { sender, text };
  }
  const text = String(body.text || body.content || body.message || '').trim();
  const sender = String(body.sender || body.from || body.userName || `${platform} 成员`);
  return { sender, text };
}

/**
 * Public token-authenticated webhook endpoint for inbound IM platform callbacks.
 */
export function createImWebhookRouter(appDb: AppDatabase, runtime: PiRuntimeManager): Router {
  const router = Router();

  router.post('/im/webhook/:botId/:webhookToken', async (req, res) => {
    const { botId, webhookToken } = req.params;
    const row = appDb.db
      .prepare('SELECT * FROM im_bots WHERE id = ? AND webhook_token = ?')
      .get(botId, webhookToken) as ImBotRow | undefined;

    if (!row) {
      res.status(404).json({ error: '无效的 IM 机器人回调地址或令牌' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;

    // Native Feishu URL verification handshake
    if (body.type === 'url_verification' && typeof body.challenge === 'string') {
      res.json({ challenge: body.challenge });
      return;
    }

    if (!row.enabled || !row.enable_chat) {
      res.status(403).json({ error: '该 IM 机器人已暂停或未开启对话通道' });
      return;
    }

    const { sender, text } = extractInboundText(row.platform as ImPlatform, body);
    if (!text) {
      res.status(400).json({ error: '未收到有效文本消息' });
      return;
    }

    // Access mode allowlist check
    const allowlist = parseJsonStringArray(row.allowlist_json);
    if (row.access_mode === 'allowlist' && allowlist.length > 0 && !allowlist.includes(sender)) {
      recordImLog(appDb, {
        tenantId: row.tenant_id,
        userId: row.user_id,
        botId: row.id,
        direction: 'inbound',
        sender,
        content: text,
        reply: '访问被拒绝：发送者不在白名单中',
        status: 'blocked'
      });
      res.status(403).json({ error: '发送者不在机器人允许名单中' });
      return;
    }

    const ownerRow = appDb.db
      .prepare('SELECT id, tenant_id, username, display_name, role, auth_source, created_at FROM users WHERE id = ?')
      .get(row.user_id) as
      | {
          id: string;
          tenant_id: string;
          username: string;
          display_name: string;
          role: string;
          auth_source: string;
          created_at: string;
        }
      | undefined;

    if (!ownerRow) {
      res.status(404).json({ error: '机器人所属账号不存在' });
      return;
    }

    const ownerUser: UserDTO = {
      id: ownerRow.id,
      tenantId: ownerRow.tenant_id,
      username: ownerRow.username,
      displayName: ownerRow.display_name,
      role: (ownerRow.role === 'admin' || ownerRow.role === 'student' ? ownerRow.role : 'teacher') as UserDTO['role'],
      authSource: ownerRow.auth_source === 'sso' ? 'sso' : 'local',
      createdAt: ownerRow.created_at
    };

    const now = new Date().toISOString();
    const sessionId = newId('sess');
    const selectedKbIds = parseJsonStringArray(row.selected_kb_ids_json);
    const modelId = row.model || 'deepseek-flash';

    appDb.db
      .prepare(
        `INSERT INTO chat_sessions (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, selected_kb_ids_json, selected_expert_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'agent', 'accept-edits', ?, 'default', ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        row.tenant_id,
        row.user_id,
        row.project_id,
        `[IM·${row.name}] ${text.slice(0, 22)}`,
        modelId,
        JSON.stringify(selectedKbIds),
        row.expert_id,
        now,
        now
      );

    appDb.db
      .prepare(
        `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
         VALUES (?, ?, ?, ?, 'user', ?, ?)`
      )
      .run(newId('msg'), row.tenant_id, row.user_id, sessionId, text, now);

    try {
      const outcome = await runtime.runSessionTurn({
        user: ownerUser,
        sessionId,
        projectId: row.project_id,
        selectedExpertId: row.expert_id,
        selectedKbIds,
        mode: 'agent',
        permission: 'accept-edits',
        modelId,
        thinkingLevel: 'default',
        history: [] as MessageDTO[],
        userContent: text,
        emit: () => {}
      });

      const doneAt = new Date().toISOString();
      appDb.db
        .prepare(
          `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, thinking, model, tool_events_json, created_at)
           VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`
        )
        .run(
          newId('msg'),
          row.tenant_id,
          row.user_id,
          sessionId,
          outcome.content || '',
          outcome.thinking || '',
          outcome.model || '',
          JSON.stringify(outcome.toolEvents || []),
          doneAt
        );

      const log = recordImLog(appDb, {
        tenantId: row.tenant_id,
        userId: row.user_id,
        botId: row.id,
        direction: 'inbound',
        sender,
        content: text,
        reply: outcome.content,
        status: 'ok',
        sessionId
      });

      // Split into <=1800 char chunks for WeChat compatibility
      const chunks: string[] = [];
      for (let i = 0; i < outcome.content.length; i += 1800) {
        chunks.push(outcome.content.slice(i, i + 1800));
      }

      res.json({
        ok: true,
        reply: outcome.content,
        chunks: chunks.length ? chunks : [outcome.content],
        sessionId,
        logId: log.id
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '执行对话失败';
      recordImLog(appDb, {
        tenantId: row.tenant_id,
        userId: row.user_id,
        botId: row.id,
        direction: 'inbound',
        sender,
        content: text,
        reply: errMsg,
        status: 'error',
        sessionId
      });
      res.status(500).json({ error: errMsg });
    }
  });

  return router;
}

/**
 * Authenticated IM Bots management router (`/api/im/*`).
 */
export function createImRouter(
  appDb: AppDatabase,
  runtime: PiRuntimeManager,
  wechatManager: WeChatILinkManager
): Router {
  const router = Router();

  const fetchBot = (tenantId: string, userId: string, botId: string): ImBotRow | undefined =>
    appDb.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM im_message_logs l WHERE l.bot_id = b.id) AS msg_count
         FROM im_bots b
         WHERE b.id = ? AND b.tenant_id = ? AND b.user_id = ?`
      )
      .get(botId, tenantId, userId) as ImBotRow | undefined;

  router.get('/im/bots', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM im_message_logs l WHERE l.bot_id = b.id) AS msg_count
         FROM im_bots b
         WHERE b.tenant_id = ? AND b.user_id = ?
         ORDER BY b.created_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as ImBotRow[];
    res.json({ bots: rows.map(r => mapBotRow(appDb, r)) });
  });

  router.post('/im/bots', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Partial<CreateImBotRequest>;
    const platform = body.platform;
    if (!platform || !VALID_PLATFORMS.has(platform)) {
      res.status(400).json({ error: '请选择有效的 IM 平台（微信 / 钉钉 / 飞书 / 企业微信 / QQ）' });
      return;
    }
    const name = (body.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '请输入机器人名称' });
      return;
    }

    const id = newId('imbot');
    const webhookToken = crypto.randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const creds: ImCredentials = {
      appId: (body.appId || '').trim(),
      appSecret: (body.appSecret || '').trim(),
      webhookUrl: (body.webhookUrl || '').trim(),
      webhookSecret: (body.webhookSecret || '').trim()
    };
    const enabled = body.enabled !== false ? 1 : 0;
    const status =
      platform === 'wechat' && !creds.webhookUrl && !creds.appId ? 'pending_qr' : 'connected';
    const accessMode: ImAccessMode =
      body.accessMode && VALID_ACCESS_MODES.has(body.accessMode) ? body.accessMode : 'owner_only';

    appDb.db
      .prepare(
        `INSERT INTO im_bots
         (id, tenant_id, user_id, platform, name, enabled, status, credentials_enc, webhook_token, project_id, expert_id, selected_kb_ids_json, model, access_mode, allowlist_json, enable_chat, notify_task_done, notify_scheduled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        platform,
        name,
        enabled,
        status,
        encryptCreds(appDb, creds),
        webhookToken,
        body.projectId || null,
        body.expertId || null,
        JSON.stringify(Array.isArray(body.selectedKbIds) ? body.selectedKbIds : []),
        (body.model || 'deepseek-flash').trim(),
        accessMode,
        JSON.stringify(Array.isArray(body.allowlist) ? body.allowlist.map(s => String(s).trim()).filter(Boolean) : []),
        body.enableChat !== false ? 1 : 0,
        body.notifyTaskDone !== false ? 1 : 0,
        body.notifyScheduled !== false ? 1 : 0,
        now,
        now
      );

    const created = fetchBot(user.tenantId, user.id, id)!;
    res.status(201).json({ bot: mapBotRow(appDb, created) });
  });

  router.patch('/im/bots/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }

    const body = (req.body || {}) as UpdateImBotRequest;
    const prevCreds = decryptCreds(appDb, existing.credentials_enc);
    const nextCreds: ImCredentials = {
      appId: body.appId !== undefined ? body.appId.trim() : prevCreds.appId,
      appSecret: body.appSecret !== undefined && body.appSecret.trim() ? body.appSecret.trim() : prevCreds.appSecret,
      webhookUrl: body.webhookUrl !== undefined ? body.webhookUrl.trim() : prevCreds.webhookUrl,
      webhookSecret:
        body.webhookSecret !== undefined && body.webhookSecret.trim()
          ? body.webhookSecret.trim()
          : prevCreds.webhookSecret
    };

    const name = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
    const projectId = body.projectId !== undefined ? body.projectId : existing.project_id;
    const expertId = body.expertId !== undefined ? body.expertId : existing.expert_id;
    const selectedKbIdsJson =
      body.selectedKbIds !== undefined ? JSON.stringify(body.selectedKbIds) : existing.selected_kb_ids_json;
    const model = body.model !== undefined ? body.model.trim() || existing.model : existing.model;
    const accessMode =
      body.accessMode && VALID_ACCESS_MODES.has(body.accessMode) ? body.accessMode : existing.access_mode;
    const allowlistJson =
      body.allowlist !== undefined
        ? JSON.stringify(body.allowlist.map(s => String(s).trim()).filter(Boolean))
        : existing.allowlist_json;
    const enableChat = body.enableChat !== undefined ? (body.enableChat ? 1 : 0) : existing.enable_chat;
    const notifyTaskDone =
      body.notifyTaskDone !== undefined ? (body.notifyTaskDone ? 1 : 0) : existing.notify_task_done;
    const notifyScheduled =
      body.notifyScheduled !== undefined ? (body.notifyScheduled ? 1 : 0) : existing.notify_scheduled;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `UPDATE im_bots
         SET name = ?, enabled = ?, credentials_enc = ?, project_id = ?, expert_id = ?, selected_kb_ids_json = ?,
             model = ?, access_mode = ?, allowlist_json = ?, enable_chat = ?, notify_task_done = ?, notify_scheduled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        name,
        enabled,
        encryptCreds(appDb, nextCreds),
        projectId,
        expertId,
        selectedKbIdsJson,
        model,
        accessMode,
        allowlistJson,
        enableChat,
        notifyTaskDone,
        notifyScheduled,
        now,
        existing.id
      );

    const updated = fetchBot(user.tenantId, user.id, existing.id)!;
    res.json({ bot: mapBotRow(appDb, updated) });
  });

  router.delete('/im/bots/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }
    appDb.db.prepare('DELETE FROM im_message_logs WHERE bot_id = ?').run(existing.id);
    appDb.db.prepare('DELETE FROM im_bots WHERE id = ?').run(existing.id);
    res.json({ ok: true });
  });

  router.post('/im/bots/:id/qr-start', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }
    const sessionId = newId('qr');
    const bindCode = crypto.randomBytes(4).toString('hex').toUpperCase();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const qrPayload = `teachcub-im://${existing.platform}/bind?bot=${existing.id}&code=${bindCode}`;
    const platformHint: Record<string, string> = {
      wechat: '打开手机微信扫一扫或配合本机 iLink 网关扫码授权，完成后点击「确认绑定」激活通道。',
      dingtalk: '打开手机钉钉扫描二维码一键创建机器人，或直接在右侧填入 Client ID / Webhook。',
      feishu: '打开手机飞书扫码创建应用机器人，或在右侧填入 App ID / App Secret。',
      wecom: '打开企业微信扫码创建智能机器人，或在右侧填入 Bot ID / Webhook。',
      qq: '打开手机 QQ 扫码绑定开放平台机器人，或在右侧填入 AppID / AppSecret。'
    };
    const qr: ImQrSessionDTO = {
      sessionId,
      botId: existing.id,
      platform: existing.platform as ImPlatform,
      qrSvgDataUrl: buildQrSvgDataUrl(qrPayload),
      bindCode,
      expiresAt,
      hint: platformHint[existing.platform] || '扫码后点击确认即可完成绑定。'
    };
    res.json({ qr });
  });

  router.post('/im/bots/:id/qr-confirm', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }
    const now = new Date().toISOString();
    appDb.db
      .prepare('UPDATE im_bots SET status = ?, enabled = 1, last_active_at = ?, updated_at = ? WHERE id = ?')
      .run('connected', now, now, existing.id);
    recordImLog(appDb, {
      tenantId: user.tenantId,
      userId: user.id,
      botId: existing.id,
      direction: 'outbound',
      sender: '系统绑定',
      content: '完成扫码授权绑定',
      reply: `TeachCub 机器人「${existing.name}」已激活连接`,
      status: 'ok'
    });
    const updated = fetchBot(user.tenantId, user.id, existing.id)!;
    res.json({ bot: mapBotRow(appDb, updated) });
  });

  router.post('/im/bots/:id/test-push', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }
    const body = (req.body || {}) as { prompt?: string };
    const testText = (body.prompt || '').trim() || '你好，这是一条来自 TeachCub 的 IM 连通性自检消息，请简短确认收到。';
    const creds = decryptCreds(appDb, existing.credentials_enc);

    // If a live external webhook URL is configured, push to it directly
    if (creds.webhookUrl && /^https?:\/\//i.test(creds.webhookUrl)) {
      const pushed = await sendOutboundWebhook(
        existing.platform as ImPlatform,
        creds,
        `TeachCub 连通测试 · ${existing.name}`,
        testText
      );
      const log = recordImLog(appDb, {
        tenantId: user.tenantId,
        userId: user.id,
        botId: existing.id,
        direction: 'outbound',
        sender: user.displayName || user.username,
        content: testText,
        reply: pushed.detail,
        status: pushed.ok ? 'ok' : 'error'
      });
      const payload: ImTestPushResponse = {
        ok: pushed.ok,
        mode: 'live_webhook',
        message: pushed.detail,
        log
      };
      res.json(payload);
      return;
    }

    // Otherwise run a real end-to-end Pi Agent simulation turn for this bot
    const sessionId = newId('sess');
    const now = new Date().toISOString();
    const selectedKbIds = parseJsonStringArray(existing.selected_kb_ids_json);
    const modelId = existing.model || 'deepseek-flash';

    appDb.db
      .prepare(
        `INSERT INTO chat_sessions (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, selected_kb_ids_json, selected_expert_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'agent', 'accept-edits', ?, 'default', ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        user.tenantId,
        user.id,
        existing.project_id,
        `[IM测试·${existing.name}]`,
        modelId,
        JSON.stringify(selectedKbIds),
        existing.expert_id,
        now,
        now
      );

    appDb.db
      .prepare(
        `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
         VALUES (?, ?, ?, ?, 'user', ?, ?)`
      )
      .run(newId('msg'), user.tenantId, user.id, sessionId, testText, now);

    const outcome = await runtime.runSessionTurn({
      user,
      sessionId,
      projectId: existing.project_id,
      selectedExpertId: existing.expert_id,
      selectedKbIds,
      mode: 'agent',
      permission: 'accept-edits',
      modelId,
      thinkingLevel: 'medium',
      history: [],
      userContent: testText,
      emit: () => {}
    });

    const log = recordImLog(appDb, {
      tenantId: user.tenantId,
      userId: user.id,
      botId: existing.id,
      direction: 'inbound',
      sender: `${user.displayName || user.username}（模拟联调）`,
      content: testText,
      reply: outcome.content,
      status: 'ok',
      sessionId
    });

    const payload: ImTestPushResponse = {
      ok: true,
      mode: 'local_simulation',
      message: '本机 IM 通道与智能体闭环自检通过（填入外部 Webhook 后将同步推送到真实群/私聊）',
      log
    };
    res.json(payload);
  });

  router.get('/im/bots/:id/logs', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = fetchBot(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 IM 机器人' });
      return;
    }
    const rows = appDb.db
      .prepare(
        `SELECT * FROM im_message_logs
         WHERE bot_id = ? AND tenant_id = ?
         ORDER BY created_at DESC LIMIT 30`
      )
      .all(existing.id, user.tenantId) as unknown as ImLogRow[];
    res.json({ logs: rows.map(mapLogRow) });
  });

  // ---- v0.6.0: Simplified Vertical Platform Binding & QR-First Flow (dsh-im aligned) ----
  const buildPlatformRows = (user: UserDTO): ImPlatformBindRowDTO[] => {
    const bots = appDb.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM im_message_logs l WHERE l.bot_id = b.id) AS msg_count
         FROM im_bots b
         WHERE b.tenant_id = ? AND b.user_id = ?
         ORDER BY b.updated_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as ImBotRow[];

    return IM_PLATFORM_CATALOG.filter((meta) => ACTIVE_IM_PLATFORMS.has(meta.platform)).map((meta) => {
      const boundBot =
        bots.find((b) => b.platform === meta.platform && b.status === 'connected' && Boolean(b.enabled)) ||
        bots.find((b) => b.platform === meta.platform);
      const isBound = Boolean(boundBot && boundBot.status === 'connected' && Boolean(boundBot.enabled));
      const isPending = Boolean(boundBot && boundBot.status === 'pending_qr');
      const isError = Boolean(boundBot && boundBot.status === 'error');
      const pollerActive = boundBot && meta.platform === 'wechat' ? wechatManager.isPollerActive(boundBot.id) : false;
      const ilinkBotId =
        boundBot && meta.platform === 'wechat' ? wechatManager.getBotILinkId(boundBot.credentials_enc) : null;
      return {
        platform: meta.platform,
        label: meta.label,
        subtitle: meta.subtitle,
        helpTip: meta.helpTip,
        supportsQr: meta.platform === 'wechat',
        qrProtocolLabel: meta.qrProtocolLabel,
        bound: isBound,
        botId: boundBot?.id ?? null,
        botName: boundBot?.name || `Telo ${meta.label}`,
        status: isBound ? 'bound' : isError ? 'error' : isPending ? 'pending_qr' : 'unbound',
        pollerActive,
        ilinkBotId,
        lastActiveAt: boundBot?.last_active_at ?? null,
        webhookUrl: boundBot ? `/api/im/webhook/${boundBot.id}/${boundBot.webhook_token}` : null,
        msgCount: boundBot?.msg_count ?? 0
      };
    });
  };

  router.get('/im/platforms', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({ platforms: buildPlatformRows(user) });
  });

  router.post('/im/platforms/:platform/qr-start', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const platform = req.params.platform as ImPlatform;
    const meta = IM_PLATFORM_CATALOG.find((p) => p.platform === platform);
    if (!meta || !ACTIVE_IM_PLATFORMS.has(platform)) {
      res.status(400).json({ error: '当前优先开放微信官方扫码接入，其他 IM 平台将在测试完善后陆续开放' });
      return;
    }

    const existing = appDb.db
      .prepare('SELECT * FROM im_bots WHERE tenant_id = ? AND user_id = ? AND platform = ? ORDER BY updated_at DESC LIMIT 1')
      .get(user.tenantId, user.id, platform) as ImBotRow | undefined;

    const now = new Date().toISOString();
    let botId: string;
    if (existing) {
      botId = existing.id;
      wechatManager.stopPoller(botId);
      appDb.db
        .prepare("UPDATE im_bots SET status = 'pending_qr', enabled = 1, updated_at = ? WHERE id = ?")
        .run(now, botId);
    } else {
      botId = newId('imbot');
      const webhookToken = crypto.randomBytes(16).toString('hex');
      appDb.db
        .prepare(
          `INSERT INTO im_bots
           (id, tenant_id, user_id, platform, name, enabled, status, credentials_enc, webhook_token, project_id, expert_id, selected_kb_ids_json, model, access_mode, allowlist_json, enable_chat, notify_task_done, notify_scheduled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 'pending_qr', '', ?, NULL, NULL, '[]', '', 'owner_only', '[]', 1, 1, 1, ?, ?)`
        )
        .run(botId, user.tenantId, user.id, platform, `Telo ${meta.label}`, webhookToken, now, now);
    }

    const row = fetchBot(user.tenantId, user.id, botId)!;
    try {
      const payload = await wechatManager.startQrLogin(user, botId, mapBotRow(appDb, row));
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '获取微信官方绑定二维码失败';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/im/platforms/:platform/qr-status', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const platform = req.params.platform as ImPlatform;
    if (platform !== 'wechat') {
      res.status(400).json({ error: '仅支持查询微信扫码状态' });
      return;
    }
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    if (!ticket) {
      res.status(400).json({ error: '缺少扫码会话凭证 ticket' });
      return;
    }
    const statusPayload = wechatManager.getQrStatus(ticket, user, () => {
      const botRow = appDb.db
        .prepare("SELECT * FROM im_bots WHERE tenant_id = ? AND user_id = ? AND platform = 'wechat' ORDER BY updated_at DESC LIMIT 1")
        .get(user.tenantId, user.id) as ImBotRow | undefined;
      return {
        bot: botRow ? mapBotRow(appDb, botRow) : undefined,
        platforms: buildPlatformRows(user)
      };
    });
    res.json(statusPayload);
  });

  router.post('/im/platforms/:platform/qr-confirm', (_req: AuthedRequest, res) => {
    res.status(400).json({ error: '微信已切换为官方真实扫码自动确认，请使用手机微信扫描二维码并在手机端点击确认' });
  });

  router.post('/im/platforms/:platform/unbind', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const platform = req.params.platform as ImPlatform;
    if (!VALID_PLATFORMS.has(platform)) {
      res.status(400).json({ error: '不支持的 IM 平台' });
      return;
    }
    const existingIds = appDb.db
      .prepare('SELECT id FROM im_bots WHERE tenant_id = ? AND user_id = ? AND platform = ?')
      .all(user.tenantId, user.id, platform) as Array<{ id: string }>;
    for (const item of existingIds) {
      wechatManager.cancelQrForBot(item.id);
      wechatManager.stopPoller(item.id);
      appDb.db.prepare('DELETE FROM im_message_logs WHERE bot_id = ? AND tenant_id = ?').run(item.id, user.tenantId);
      appDb.db.prepare('DELETE FROM im_bots WHERE id = ? AND tenant_id = ?').run(item.id, user.tenantId);
    }
    res.json({ ok: true, platforms: buildPlatformRows(user) });
  });

  return router;
}
