import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type {
  ImBotDTO,
  ImPlatformBindRowDTO,
  ImQuickQrStartResponse,
  ImQuickQrStatusResponse,
  MessageDTO,
  UserDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';
import { getUserSettings } from './settings.js';
import { getBotByIdOrSlug } from './bots.js';
import type { PiRuntimeManager } from './pi-runtime.js';

const DEFAULT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
const ILINK_CHANNEL_VERSION = '1.0.3';
const QR_EXPIRE_MS = 5 * 60 * 1000;

export interface WeChatILinkCreds {
  botToken?: string;
  ilinkBotId?: string;
  ilinkUserId?: string;
  ilinkBaseUrl?: string;
  getUpdatesBuf?: string;
  appId?: string;
  appSecret?: string;
  webhookUrl?: string;
}

interface WeChatBotRow {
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
}

interface QrLoginSession {
  ticket: string;
  qrcode: string;
  qrUrl: string;
  botId: string;
  tenantId: string;
  userId: string;
  baseUrl: string;
  status: 'wait' | 'scaned' | 'confirmed' | 'expired' | 'error';
  message: string;
  expiresAtMs: number;
  abort: AbortController;
}

interface ActivePoller {
  botId: string;
  abort: AbortController;
}

interface ILinkMessageItem {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string };
}

interface ILinkInboundMsg {
  message_id?: string | number;
  msg_id?: string | number;
  seq?: string | number;
  from_user_id?: string;
  to_user_id?: string;
  message_type?: number;
  create_time_ms?: number;
  context_token?: string;
  item_list?: ILinkMessageItem[];
}

function getILinkBaseUrl(): string {
  return (process.env.TELO_ILINK_BASE_URL || DEFAULT_ILINK_BASE_URL).trim().replace(/\/+$/, '');
}

function randomWechatUinBase64(): string {
  const num = crypto.randomInt(1, 0xffffffff);
  return Buffer.from(String(num), 'utf8').toString('base64');
}

function parseCreds(appDb: AppDatabase, enc: string): WeChatILinkCreds {
  const plain = appDb.secretBox.decrypt(enc);
  if (!plain) return {};
  try {
    return JSON.parse(plain) as WeChatILinkCreds;
  } catch {
    return {};
  }
}

function saveCreds(appDb: AppDatabase, botId: string, creds: WeChatILinkCreds): void {
  const now = new Date().toISOString();
  appDb.db
    .prepare('UPDATE im_bots SET credentials_enc = ?, updated_at = ? WHERE id = ?')
    .run(appDb.secretBox.encrypt(JSON.stringify(creds)), now, botId);
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function extractInboundText(msg: ILinkInboundMsg): string {
  const items = Array.isArray(msg.item_list) ? msg.item_list : [];
  const parts: string[] = [];
  for (const item of items) {
    if (item.type === 1 && item.text_item?.text) {
      parts.push(item.text_item.text.trim());
    } else if (item.type === 3 && item.voice_item?.text) {
      parts.push(item.voice_item.text.trim());
    }
  }
  return parts.filter(Boolean).join('\n').trim();
}

function cleanWeChatReplyText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitWeChatChunks(text: string, maxLen = 1800): string[] {
  const clean = cleanWeChatReplyText(text);
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt < maxLen * 0.5) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export class WeChatILinkManager {
  private readonly qrSessions = new Map<string, QrLoginSession>();
  private readonly pollers = new Map<string, ActivePoller>();
  private readonly seenMsgIds = new Set<string>();
  private readonly userSessionMap = new Map<string, string>();
  private closed = false;

  constructor(
    private readonly appDb: AppDatabase,
    private readonly runtime: PiRuntimeManager
  ) {}

  isPollerActive(botId: string): boolean {
    return this.pollers.has(botId);
  }

  getBotILinkId(credsEnc: string): string | null {
    const creds = parseCreds(this.appDb, credsEnc);
    return creds.ilinkBotId || null;
  }

  private recordLog(params: {
    tenantId: string;
    userId: string;
    botId: string;
    direction: 'inbound' | 'outbound';
    sender: string;
    content: string;
    reply: string;
    status: 'ok' | 'error' | 'blocked';
    sessionId?: string | null;
  }): void {
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO im_message_logs (id, tenant_id, user_id, bot_id, direction, sender, content, reply, status, session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId('imlog'),
        params.tenantId,
        params.userId,
        params.botId,
        params.direction,
        params.sender,
        params.content,
        params.reply,
        params.status,
        params.sessionId ?? null,
        now
      );
    this.appDb.db.prepare('UPDATE im_bots SET last_active_at = ?, updated_at = ? WHERE id = ?').run(now, now, params.botId);
  }

  private rememberMsgId(key: string): boolean {
    if (this.seenMsgIds.has(key)) return false;
    this.seenMsgIds.add(key);
    if (this.seenMsgIds.size > 600) {
      const first = this.seenMsgIds.values().next().value;
      if (first) this.seenMsgIds.delete(first);
    }
    return true;
  }

  /**
   * Resume long-polling for all previously bound WeChat iLink bots on server startup.
   */
  resumeAllConnectedBots(): void {
    if (this.closed) return;
    const rows = this.appDb.db
      .prepare("SELECT * FROM im_bots WHERE platform = 'wechat' AND status = 'connected' AND enabled = 1")
      .all() as unknown as WeChatBotRow[];
    for (const row of rows) {
      const creds = parseCreds(this.appDb, row.credentials_enc);
      if (creds.botToken) {
        this.startPoller(row.id);
      }
    }
  }

  /**
   * Request a genuine WeChat iLink QR code from Tencent's iLink Bot API, render it
   * as an ISO-18004 scannable SVG, and start background status polling.
   */
  async startQrLogin(
    user: UserDTO,
    botId: string,
    botDto: ImBotDTO
  ): Promise<ImQuickQrStartResponse> {
    const baseUrl = getILinkBaseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    let qrcode = '';
    let qrContent = '';
    try {
      const resp = await fetch(`${baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3`, {
        method: 'GET',
        headers: {
          'iLink-App-ClientVersion': '1'
        },
        signal: controller.signal
      });
      if (!resp.ok) {
        throw new Error(`微信官方接口返回 HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as {
        ret?: number;
        errcode?: number;
        errmsg?: string;
        qrcode?: string;
        qrcode_img_content?: string;
      };
      qrcode = String(data.qrcode || '').trim();
      qrContent = String(data.qrcode_img_content || '').trim();
      if (!qrcode || !qrContent) {
        throw new Error(data.errmsg || '微信官方接口未返回有效二维码内容');
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : '网络连接异常';
      throw new Error(`获取微信官方绑定二维码失败（${detail}），请检查本机网络后重试`);
    } finally {
      clearTimeout(timer);
    }

    const qrSvg = await QRCode.toString(qrContent, {
      type: 'svg',
      margin: 2,
      width: 224,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#111827',
        light: '#ffffff'
      }
    });

    // Cancel any previous pending QR login loop for the same bot
    for (const [k, existing] of this.qrSessions.entries()) {
      if (existing.botId === botId) {
        existing.abort.abort();
        this.qrSessions.delete(k);
      }
    }

    const ticket = `ilink_${crypto.randomBytes(10).toString('hex')}`;
    const expiresAtMs = Date.now() + QR_EXPIRE_MS;
    const session: QrLoginSession = {
      ticket,
      qrcode,
      qrUrl: qrContent,
      botId,
      tenantId: user.tenantId,
      userId: user.id,
      baseUrl,
      status: 'wait',
      message: '请打开手机微信「扫一扫」，扫描上方二维码后在手机确认',
      expiresAtMs,
      abort: new AbortController()
    };
    this.qrSessions.set(ticket, session);

    // Start background long-poll to Tencent's get_qrcode_status endpoint
    void this.pollQrStatusLoop(session);

    return {
      bot: botDto,
      ticket,
      platform: 'wechat',
      platformLabel: '微信助手',
      qrSvg,
      qrLink: qrContent,
      protocolNote: '请打开手机微信「扫一扫」，扫码并在手机上点击确认，页面会自动完成绑定',
      liveUpstream: true,
      expiresAt: new Date(expiresAtMs).toISOString()
    };
  }

  private async pollQrStatusLoop(session: QrLoginSession): Promise<void> {
    let consecutiveErrors = 0;
    while (!this.closed && !session.abort.signal.aborted) {
      if (Date.now() >= session.expiresAtMs) {
        session.status = 'expired';
        session.message = '二维码已过期，请点击「刷新二维码」重新扫码';
        return;
      }

      const reqAbort = new AbortController();
      const onOuterAbort = () => reqAbort.abort();
      session.abort.signal.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => reqAbort.abort(), 38000);

      try {
        const resp = await fetch(
          `${session.baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(session.qrcode)}`,
          {
            method: 'GET',
            headers: {
              'iLink-App-ClientVersion': '1'
            },
            signal: reqAbort.signal
          }
        );
        clearTimeout(timer);
        session.abort.signal.removeEventListener('abort', onOuterAbort);

        if (!resp.ok) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 4) {
            session.status = 'error';
            session.message = `微信扫码状态查询失败（HTTP ${resp.status}），请刷新二维码重试`;
            return;
          }
          await this.sleep(1500, session.abort.signal);
          continue;
        }

        consecutiveErrors = 0;
        const data = (await resp.json().catch(() => ({}))) as {
          status?: string;
          bot_token?: string;
          ilink_bot_id?: string;
          ilink_user_id?: string;
          baseurl?: string;
        };

        const st = String(data.status || 'wait').toLowerCase();
        if (st === 'scaned' || st === 'scanned') {
          session.status = 'scaned';
          session.message = '已扫码！请在手机微信上点击「确认」完成绑定…';
          continue;
        }
        if (st === 'expired') {
          session.status = 'expired';
          session.message = '二维码已过期，请点击「刷新二维码」重新扫码';
          return;
        }
        if (st === 'confirmed' && data.bot_token) {
          const botRow = this.appDb.db
            .prepare('SELECT * FROM im_bots WHERE id = ?')
            .get(session.botId) as WeChatBotRow | undefined;
          if (!botRow) {
            session.status = 'error';
            session.message = '微信助手记录不存在，请重试';
            return;
          }
          const existingCreds = parseCreds(this.appDb, botRow.credentials_enc);
          const nextCreds: WeChatILinkCreds = {
            ...existingCreds,
            botToken: String(data.bot_token).trim(),
            ilinkBotId: String(data.ilink_bot_id || '').trim() || existingCreds.ilinkBotId,
            ilinkUserId: String(data.ilink_user_id || '').trim() || existingCreds.ilinkUserId,
            ilinkBaseUrl: String(data.baseurl || session.baseUrl).trim().replace(/\/+$/, ''),
            getUpdatesBuf: ''
          };
          const now = new Date().toISOString();
          this.appDb.db
            .prepare(
              `UPDATE im_bots
               SET status = 'connected', enabled = 1, credentials_enc = ?, last_active_at = ?, updated_at = ?
               WHERE id = ?`
            )
            .run(this.appDb.secretBox.encrypt(JSON.stringify(nextCreds)), now, now, session.botId);

          this.recordLog({
            tenantId: session.tenantId,
            userId: session.userId,
            botId: session.botId,
            direction: 'outbound',
            sender: '系统',
            content: '微信官方扫码授权确认',
            reply: `已连接微信 iLink 通道（${nextCreds.ilinkBotId || '微信助手'}），实时监听已开启`,
            status: 'ok'
          });

          session.status = 'confirmed';
          session.message = '微信已成功绑定，实时消息通道已开启！';
          this.startPoller(session.botId);
          return;
        }
        // status === 'wait': brief pause if upstream returned immediately
        await this.sleep(800, session.abort.signal);
      } catch (err) {
        clearTimeout(timer);
        session.abort.signal.removeEventListener('abort', onOuterAbort);
        if (session.abort.signal.aborted || this.closed) return;
        // Normal long-poll 38s timeout -> immediately continue polling
        if (err instanceof DOMException && err.name === 'AbortError') {
          continue;
        }
        consecutiveErrors += 1;
        if (consecutiveErrors >= 4) {
          session.status = 'error';
          session.message = '无法连接微信扫码服务，请检查网络后刷新二维码';
          return;
        }
        await this.sleep(1500, session.abort.signal);
      }
    }
  }

  getQrStatus(
    ticket: string,
    user: UserDTO,
    buildPayload: () => { bot?: ImBotDTO; platforms: ImPlatformBindRowDTO[] }
  ): ImQuickQrStatusResponse {
    const session = this.qrSessions.get(ticket);
    if (!session || session.userId !== user.id || session.tenantId !== user.tenantId) {
      return {
        ticket,
        status: 'expired',
        message: '二维码会话已失效，请重新点击绑定'
      };
    }
    if (session.status === 'wait' && Date.now() >= session.expiresAtMs) {
      session.status = 'expired';
      session.message = '二维码已过期，请点击「刷新二维码」重新扫码';
      session.abort.abort();
    }
    if (session.status === 'confirmed') {
      const extra = buildPayload();
      return {
        ticket,
        status: 'confirmed',
        message: session.message,
        bot: extra.bot,
        platforms: extra.platforms
      };
    }
    return {
      ticket,
      status: session.status,
      message: session.message
    };
  }

  cancelQrForBot(botId: string): void {
    for (const [k, s] of this.qrSessions.entries()) {
      if (s.botId === botId) {
        s.abort.abort();
        this.qrSessions.delete(k);
      }
    }
  }

  startPoller(botId: string): void {
    if (this.closed) return;
    this.stopPoller(botId);
    const abort = new AbortController();
    this.pollers.set(botId, { botId, abort });
    void this.runPollerLoop(botId, abort);
  }

  stopPoller(botId: string): void {
    const existing = this.pollers.get(botId);
    if (existing) {
      existing.abort.abort();
      this.pollers.delete(botId);
    }
  }

  private async runPollerLoop(botId: string, abort: AbortController): Promise<void> {
    let backoffMs = 1000;
    while (!this.closed && !abort.signal.aborted) {
      const botRow = this.appDb.db
        .prepare('SELECT * FROM im_bots WHERE id = ?')
        .get(botId) as WeChatBotRow | undefined;
      if (!botRow || !botRow.enabled || botRow.status !== 'connected') {
        this.pollers.delete(botId);
        return;
      }

      const creds = parseCreds(this.appDb, botRow.credentials_enc);
      if (!creds.botToken) {
        this.pollers.delete(botId);
        return;
      }
      const apiBase = (creds.ilinkBaseUrl || getILinkBaseUrl()).replace(/\/+$/, '');
      const cursor = creds.getUpdatesBuf || '';

      const reqAbort = new AbortController();
      const onOuterAbort = () => reqAbort.abort();
      abort.signal.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => reqAbort.abort(), 42000);

      try {
        const resp = await fetch(`${apiBase}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            AuthorizationType: 'ilink_bot_token',
            Authorization: `Bearer ${creds.botToken}`,
            'X-WECHAT-UIN': randomWechatUinBase64(),
            'iLink-App-ClientVersion': '1'
          },
          body: JSON.stringify({
            get_updates_buf: cursor,
            base_info: { channel_version: ILINK_CHANNEL_VERSION }
          }),
          signal: reqAbort.signal
        });
        clearTimeout(timer);
        abort.signal.removeEventListener('abort', onOuterAbort);

        if (!resp.ok) {
          if (resp.status === 401 || resp.status === 403) {
            this.markBotExpired(botRow, `微信凭证已失效（HTTP ${resp.status}），请重新扫码绑定`);
            this.pollers.delete(botId);
            return;
          }
          await this.sleep(backoffMs, abort.signal);
          backoffMs = Math.min(backoffMs * 2, 15000);
          continue;
        }

        backoffMs = 1000;
        const data = (await resp.json().catch(() => ({}))) as {
          ret?: number;
          errcode?: number;
          errmsg?: string;
          get_updates_buf?: string;
          msgs?: ILinkInboundMsg[];
        };

        if (data.ret === -14 || data.errcode === -14) {
          this.markBotExpired(botRow, '微信扫码授权已过期，请在设置中重新扫码绑定');
          this.pollers.delete(botId);
          return;
        }

        if (typeof data.get_updates_buf === 'string' && data.get_updates_buf !== cursor) {
          saveCreds(this.appDb, botId, { ...creds, getUpdatesBuf: data.get_updates_buf });
        }

        const msgs = Array.isArray(data.msgs) ? data.msgs : [];
        for (const msg of msgs) {
          if (abort.signal.aborted || this.closed) return;
          // Only handle inbound user messages (message_type === 1)
          if (msg.message_type !== undefined && msg.message_type !== 1) continue;
          const text = extractInboundText(msg);
          const fromUserId = String(msg.from_user_id || '').trim();
          if (!text || !fromUserId) continue;

          const dedupeKey = `${botId}:${msg.message_id || msg.msg_id || msg.seq || `${fromUserId}:${msg.create_time_ms || ''}:${text.slice(0, 40)}`}`;
          if (!this.rememberMsgId(dedupeKey)) continue;

          await this.handleInboundWeChatMessage(botRow, creds, apiBase, fromUserId, text, msg.context_token || '');
        }
      } catch (err) {
        clearTimeout(timer);
        abort.signal.removeEventListener('abort', onOuterAbort);
        if (abort.signal.aborted || this.closed) {
          this.pollers.delete(botId);
          return;
        }
        // Long-poll timeout is normal -> immediately reconnect
        if (err instanceof DOMException && err.name === 'AbortError') {
          continue;
        }
        await this.sleep(backoffMs, abort.signal);
        backoffMs = Math.min(backoffMs * 2, 15000);
      }
    }
    this.pollers.delete(botId);
  }

  private markBotExpired(botRow: WeChatBotRow, reason: string): void {
    const now = new Date().toISOString();
    this.appDb.db
      .prepare("UPDATE im_bots SET status = 'error', updated_at = ? WHERE id = ?")
      .run(now, botRow.id);
    this.recordLog({
      tenantId: botRow.tenant_id,
      userId: botRow.user_id,
      botId: botRow.id,
      direction: 'outbound',
      sender: '系统',
      content: '微信通道心跳检测',
      reply: reason,
      status: 'error'
    });
  }

  private async handleInboundWeChatMessage(
    botRow: WeChatBotRow,
    creds: WeChatILinkCreds,
    apiBase: string,
    fromUserId: string,
    text: string,
    contextToken: string
  ): Promise<void> {
    if (!botRow.enable_chat) return;

    // Access control check
    const allowlist = parseJsonStringArray(botRow.allowlist_json);
    if (
      botRow.access_mode === 'owner_only' &&
      creds.ilinkUserId &&
      fromUserId !== creds.ilinkUserId
    ) {
      this.recordLog({
        tenantId: botRow.tenant_id,
        userId: botRow.user_id,
        botId: botRow.id,
        direction: 'inbound',
        sender: fromUserId,
        content: text,
        reply: '访问被拒绝：当前模式仅允许扫码绑定的微信本人对话',
        status: 'blocked'
      });
      return;
    }
    if (botRow.access_mode === 'allowlist' && allowlist.length > 0 && !allowlist.includes(fromUserId)) {
      this.recordLog({
        tenantId: botRow.tenant_id,
        userId: botRow.user_id,
        botId: botRow.id,
        direction: 'inbound',
        sender: fromUserId,
        content: text,
        reply: '访问被拒绝：发送者不在白名单中',
        status: 'blocked'
      });
      return;
    }

    const ownerRow = this.appDb.db
      .prepare('SELECT id, tenant_id, username, display_name, role, auth_source, created_at FROM users WHERE id = ?')
      .get(botRow.user_id) as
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
    if (!ownerRow) return;

    const ownerUser: UserDTO = {
      id: ownerRow.id,
      tenantId: ownerRow.tenant_id,
      username: ownerRow.username,
      displayName: ownerRow.display_name,
      role: (ownerRow.role === 'admin' || ownerRow.role === 'student' ? ownerRow.role : 'teacher') as UserDTO['role'],
      authSource: ownerRow.auth_source === 'sso' ? 'sso' : 'local',
      createdAt: ownerRow.created_at
    };

    const settings = getUserSettings(this.appDb, ownerUser.id);
    const modelId = (botRow.model || '').trim() || settings.defaultModel || '';
    const selectedKbIds = parseJsonStringArray(botRow.selected_kb_ids_json);
    const now = new Date().toISOString();

    // Reuse a persistent chat session per (botId + WeChat user) so context continues naturally
    const sessKey = `${botRow.id}:${fromUserId}`;
    let sessionId = this.userSessionMap.get(sessKey);
    if (sessionId) {
      const exists = this.appDb.db
        .prepare('SELECT id FROM chat_sessions WHERE id = ?')
        .get(sessionId);
      if (!exists) sessionId = undefined;
    }
    if (!sessionId) {
      sessionId = newId('sess');
      this.appDb.db
        .prepare(
          `INSERT INTO chat_sessions (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, selected_kb_ids_json, selected_expert_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'agent', 'accept-edits', ?, 'default', ?, ?, ?, ?)`
        )
        .run(
          sessionId,
          botRow.tenant_id,
          botRow.user_id,
          botRow.project_id,
          `[微信] ${text.slice(0, 18)}`,
          modelId || 'deepseek-flash',
          JSON.stringify(selectedKbIds),
          botRow.expert_id,
          now,
          now
        );
      this.userSessionMap.set(sessKey, sessionId);
    }

    // Load recent 8 messages for multi-turn continuity
    const prevRows = this.appDb.db
      .prepare(
        `SELECT id, session_id, role, content, thinking, model, created_at
         FROM chat_messages
         WHERE session_id = ?
         ORDER BY created_at DESC
         LIMIT 8`
      )
      .all(sessionId) as Array<{
      id: string;
      session_id: string;
      role: string;
      content: string;
      thinking: string;
      model: string;
      created_at: string;
    }>;
    const history: MessageDTO[] = prevRows.reverse().map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      role: (r.role === 'assistant' ? 'assistant' : 'user') as MessageDTO['role'],
      content: r.content,
      thinking: r.thinking || undefined,
      model: r.model || undefined,
      createdAt: r.created_at
    }));

    this.appDb.db
      .prepare(
        `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
         VALUES (?, ?, ?, ?, 'user', ?, ?)`
      )
      .run(newId('msg'), botRow.tenant_id, botRow.user_id, sessionId, text, now);

    try {
      // Attach bound Bot or default to Telo Bot (space coordinator) so WeChat users can delegate to all specialists
      const wechatBot =
        (botRow.expert_id ? getBotByIdOrSlug(this.appDb, ownerUser.tenantId, botRow.expert_id) : null) ||
        getBotByIdOrSlug(this.appDb, ownerUser.tenantId, 'telo-bot');
      const outcome = await this.runtime.runSessionTurn({
        user: ownerUser,
        sessionId,
        projectId: botRow.project_id,
        selectedExpertId: wechatBot ? null : botRow.expert_id,
        bot: wechatBot,
        selectedKbIds,
        mode: 'agent',
        permission: 'accept-edits',
        modelId,
        thinkingLevel: settings.thinkingLevel || 'default',
        history,
        userContent: text,
        extraContextBlock:
          '【微信通道说明】当前用户通过微信私信联系你（仅支持文本回复，无法直接点击澄清卡片或预览本地文件）。' +
          '需要专业分工时照常调用 `delegate_to_bot` 派活给对应专职助手；若生成了 Word/Excel/PPT 等成品文件，请在微信回复中简明汇报核心结论，并提示用户「完整文件已同步存入 Telo 文件库，回电脑端即可直接打开或下载」。',
        emit: () => {},
        sourceType: 'im',
        sourceTitle: `微信 · ${botRow.name}`
      });

      const replyText = (outcome.content || '').trim() || '收到消息，当前暂未生成有效回复，请稍后重试。';
      const doneAt = new Date().toISOString();
      this.appDb.db
        .prepare(
          `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, thinking, model, tool_events_json, created_at)
           VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`
        )
        .run(
          newId('msg'),
          botRow.tenant_id,
          botRow.user_id,
          sessionId,
          replyText,
          outcome.thinking || '',
          outcome.model || '',
          JSON.stringify(outcome.toolEvents || []),
          doneAt
        );
      this.appDb.db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(doneAt, sessionId);

      // Send reply back to WeChat user via official iLink sendmessage API
      await this.sendWeChatText(apiBase, creds.botToken!, fromUserId, replyText, contextToken);

      this.recordLog({
        tenantId: botRow.tenant_id,
        userId: botRow.user_id,
        botId: botRow.id,
        direction: 'inbound',
        sender: fromUserId,
        content: text,
        reply: replyText,
        status: 'ok',
        sessionId
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '微信回复处理失败';
      this.recordLog({
        tenantId: botRow.tenant_id,
        userId: botRow.user_id,
        botId: botRow.id,
        direction: 'inbound',
        sender: fromUserId,
        content: text,
        reply: errMsg,
        status: 'error',
        sessionId
      });
      // Notify WeChat user cleanly instead of leaving silent failure
      try {
        await this.sendWeChatText(
          apiBase,
          creds.botToken!,
          fromUserId,
          `抱歉，刚才处理消息时遇到了一点问题：${errMsg.slice(0, 120)}`,
          contextToken
        );
      } catch {
        // ignore secondary send error
      }
    }
  }

  async sendWeChatText(
    apiBase: string,
    botToken: string,
    toUserId: string,
    text: string,
    contextToken: string
  ): Promise<void> {
    const chunks = splitWeChatChunks(text, 1800);
    for (const chunk of chunks) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const resp = await fetch(`${apiBase.replace(/\/+$/, '')}/ilink/bot/sendmessage`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            AuthorizationType: 'ilink_bot_token',
            Authorization: `Bearer ${botToken}`,
            'X-WECHAT-UIN': randomWechatUinBase64(),
            'iLink-App-ClientVersion': '1'
          },
          body: JSON.stringify({
            msg: {
              from_user_id: '',
              to_user_id: toUserId,
              client_id: `telo_${crypto.randomUUID()}`,
              message_type: 2,
              message_state: 2,
              context_token: contextToken,
              item_list: [
                {
                  type: 1,
                  text_item: { text: chunk }
                }
              ]
            },
            base_info: { channel_version: ILINK_CHANNEL_VERSION }
          }),
          signal: controller.signal
        });
        if (!resp.ok) {
          throw new Error(`sendmessage HTTP ${resp.status}`);
        }
        const respData = (await resp.json().catch(() => ({}))) as {
          ret?: number;
          errcode?: number;
          errmsg?: string;
        };
        if (
          (typeof respData.ret === 'number' && respData.ret !== 0) ||
          (typeof respData.errcode === 'number' && respData.errcode !== 0)
        ) {
          throw new Error(
            `微信发送接口返回异常 (${respData.errcode ?? respData.ret}): ${respData.errmsg || '未知错误'}`
          );
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const t = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true }
      );
    });
  }

  stopAll(): void {
    this.closed = true;
    for (const s of this.qrSessions.values()) {
      s.abort.abort();
    }
    this.qrSessions.clear();
    for (const p of this.pollers.values()) {
      p.abort.abort();
    }
    this.pollers.clear();
  }
}
