import { Router } from 'express';
import type {
  BotAvatarStyle,
  BotDTO,
  ChannelAttachmentDTO,
  ChannelMemberBotPreview,
  ChannelMessageDTO,
  ChannelMessageQuoteDTO,
  ChatChannelDTO,
  CreateChannelRequest,
  DelegateTraceItemDTO,
  MessageDTO,
  ThinkingLevel,
  TokenStatsDTO,
  ToolEventDTO,
  UpdateChannelRequest,
  UserDTO,
  WikiNoticeDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { newId } from './crypto.js';
import {
  ensureBotDefaultWorkspaceForUser,
  ensureTenantDefaultBots,
  getBotByIdOrSlug,
  listBotsForUser
} from './bots.js';
import { getUserSettings } from './settings.js';
import { syncMessageAttachmentsToProject } from './files.js';
import { getTenantGovernance, getUserTodayMessageCount } from './admin.js';
import { buildRollingGroupSummary } from './harness.js';
import { autoExtractWikiAfterTurn, resolveMentionedWikiPages } from './library.js';
import type { PiRuntimeManager } from './pi-runtime.js';
import { BackgroundRunManager } from './run-manager.js';

interface ChannelRow {
  id: string;
  tenant_id: string;
  user_id: string;
  kind: string;
  name: string;
  description: string;
  avatar_style: string;
  avatar_text: string;
  member_bot_ids_json: string;
  project_id: string | null;
  kb_ids_json: string;
  group_summary: string;
  last_message_preview: string;
  last_message_at: string;
  pinned?: number;
  pinned_at?: string | null;
  unread_count?: number;
  created_at: string;
  updated_at: string;
}

interface ChannelMsgRow {
  id: string;
  tenant_id: string;
  user_id: string;
  channel_id: string;
  parent_message_id: string | null;
  sender_type: string;
  sender_name: string;
  sender_bot_id: string | null;
  sender_avatar_style: string;
  sender_avatar_text: string;
  content: string;
  thinking: string;
  model: string;
  duration_ms: number;
  tool_events_json: string;
  delegate_traces_json: string;
  attachments_json: string;
  token_stats_json: string;
  wiki_notices_json?: string;
  reply_to_json?: string;
  run_id: string | null;
  task_session_id?: string | null;
  created_at: string;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw || '') as T;
  } catch {
    return fallback;
  }
}

export function stripLeadingBotPrefix(text: string, botName: string): string {
  const cleanName = String(botName || '').trim();
  if (!cleanName) return text;
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^(?:(?:\\[${escaped}\\]|【${escaped}】)[：:\\s]*)+`), '').trimStart();
}

export function ensureUserDefaultChannels(appDb: AppDatabase, user: UserDTO): void {
  ensureTenantDefaultBots(appDb, user.tenantId);
  const teloBot = getBotByIdOrSlug(appDb, user.tenantId, 'telo-bot');
  if (!teloBot) return;

  const existing = appDb.db
    .prepare(
      `SELECT id, description FROM chat_channels
       WHERE tenant_id = ? AND user_id = ? AND kind = 'dm' AND member_bot_ids_json LIKE ?
       LIMIT 1`
    )
    .get(user.tenantId, user.id, `%${teloBot.id}%`) as { id: string; description: string } | undefined;

  if (existing) {
    if (!existing.description || existing.description.includes('空间协调者')) {
      appDb.db
        .prepare('UPDATE chat_channels SET description = ? WHERE id = ?')
        .run(teloBot.shortTitle || '空间总管', existing.id);
    }
    return;
  }

  const chanId = newId('chn');
  const now = new Date().toISOString();
  const welcome =
    '你好！我是 **Telo Bot**，这个空间的总管。\n\n你可以直接把教学、科研或办公任务发给我，我会按岗位职责派给最合适的专职助手完成并汇总交付；也可以直接让我帮你新建专职助手、拉群组建专家团、设置定时任务或记录长期偏好与口径。';

  appDb.db
    .prepare(
      `INSERT INTO chat_channels (
        id, tenant_id, user_id, kind, name, description, avatar_style, avatar_text,
        member_bot_ids_json, project_id, kb_ids_json, group_summary,
        last_message_preview, last_message_at, pinned, pinned_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'dm', ?, ?, ?, ?, ?, NULL, '[]', '', ?, ?, 1, ?, ?, ?)`
    )
    .run(
      chanId,
      user.tenantId,
      user.id,
      teloBot.name,
      teloBot.shortTitle || '空间总管：派活汇总、建助手、拉群、定日程与管记忆',
      teloBot.avatarStyle,
      teloBot.avatarText,
      JSON.stringify([teloBot.id]),
      '你好！我是 Telo Bot，这个空间的总管。',
      now,
      now,
      now,
      now
    );

  appDb.db
    .prepare(
      `INSERT INTO channel_messages (
        id, tenant_id, user_id, channel_id, parent_message_id,
        sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
        content, created_at
      ) VALUES (?, ?, ?, ?, NULL, 'bot', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newId('cmsg'),
      user.tenantId,
      user.id,
      chanId,
      teloBot.name,
      teloBot.id,
      teloBot.avatarStyle,
      teloBot.avatarText,
      welcome,
      now
    );
}

function mapChannelRow(
  appDb: AppDatabase,
  user: UserDTO,
  row: ChannelRow,
  preloaded?: { botMap?: Map<string, BotDTO>; projectNameMap?: Map<string, string> }
): ChatChannelDTO {
  const botIds = parseJson<string[]>(row.member_bot_ids_json, []);
  const kbIds = parseJson<string[]>(row.kb_ids_json, []);
  const botMap =
    preloaded?.botMap ?? new Map(listBotsForUser(appDb, user).map((b) => [b.id, b]));

  const memberBots: ChannelMemberBotPreview[] = botIds
    .map((id) => botMap.get(id))
    .filter((b): b is BotDTO => Boolean(b))
    .map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      shortTitle: b.shortTitle,
      avatarStyle: b.avatarStyle,
      avatarText: b.avatarText,
      avatarConfig: b.avatarConfig,
      roleType: b.roleType
    }));

  let projectName: string | null = null;
  if (row.project_id) {
    if (preloaded?.projectNameMap) {
      projectName = preloaded.projectNameMap.get(row.project_id) ?? null;
    } else {
      const pRow = appDb.db
        .prepare('SELECT name FROM projects WHERE id = ? AND tenant_id = ?')
        .get(row.project_id, user.tenantId) as { name: string } | undefined;
      projectName = pRow?.name ?? null;
    }
  }

  return {
    id: row.id,
    kind: row.kind === 'group' ? 'group' : 'dm',
    name: row.name,
    description: row.description,
    avatarStyle: (row.avatar_style as BotAvatarStyle) || 'bot-blue',
    avatarText: row.avatar_text || row.name.slice(0, 1) || 'T',
    memberBotIds: botIds,
    memberBots,
    projectId: row.project_id,
    projectName,
    kbIds,
    groupSummary: row.group_summary || '',
    lastMessagePreview: row.last_message_preview || '',
    lastMessageAt: row.last_message_at,
    unreadCount: Math.max(0, Number(row.unread_count || 0)),
    pinned: Boolean(row.pinned),
    pinnedAt: row.pinned_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapChannelMsgRowSafe(
  appDb: AppDatabase,
  row: ChannelMsgRow,
  replyCountOverride?: number
): ChannelMessageDTO {
  const replyCount =
    replyCountOverride !== undefined
      ? replyCountOverride
      : (
          appDb.db
            .prepare('SELECT COUNT(*) AS cnt FROM channel_messages WHERE parent_message_id = ?')
            .get(row.id) as { cnt: number } | undefined
        )?.cnt || 0;
  return {
    id: row.id,
    channelId: row.channel_id,
    parentMessageId: row.parent_message_id,
    replyCount,
    senderType: (row.sender_type as ChannelMessageDTO['senderType']) || 'user',
    senderName: row.sender_name,
    senderBotId: row.sender_bot_id,
    senderAvatarStyle: (row.sender_avatar_style as BotAvatarStyle) || 'bot-blue',
    senderAvatarText: row.sender_avatar_text || row.sender_name.slice(0, 1) || 'T',
    content: row.content,
    thinking: row.thinking || undefined,
    model: row.model || undefined,
    durationMs: row.duration_ms || undefined,
    toolEvents: parseJson<ToolEventDTO[]>(row.tool_events_json, []),
    delegateTraces: parseJson<DelegateTraceItemDTO[]>(row.delegate_traces_json, []),
    attachments: parseJson<ChannelAttachmentDTO[]>(row.attachments_json, []),
    tokenStats: parseJson<TokenStatsDTO>(row.token_stats_json, {}),
    wikiNotices: parseJson<WikiNoticeDTO[]>(row.wiki_notices_json || '[]', []),
    replyTo: row.reply_to_json ? parseJson<ChannelMessageQuoteDTO | null>(row.reply_to_json, null) : null,
    runId: row.run_id,
    taskSessionId: row.task_session_id || null,
    createdAt: row.created_at
  };
}

function resolveMentionedBots(
  content: string,
  explicitMentionIds: string[],
  channelBots: BotDTO[],
  allInstalledBots: BotDTO[]
): BotDTO[] {
  const chosen: BotDTO[] = [];
  const addUnique = (b: BotDTO | undefined) => {
    if (b && !chosen.some((x) => x.id === b.id)) chosen.push(b);
  };

  for (const id of explicitMentionIds) {
    addUnique(channelBots.find((b) => b.id === id) || allInstalledBots.find((b) => b.id === id));
  }

  // Match @BotName or @slug in text (check longest names first to avoid partial clash)
  const pool = [...channelBots, ...allInstalledBots.filter((b) => !channelBots.some((c) => c.id === b.id))].sort(
    (a, b) => b.name.length - a.name.length
  );
  for (const b of pool) {
    if (content.includes(`@${b.name}`) || content.toLowerCase().includes(`@${b.slug.toLowerCase()}`)) {
      addUnique(b);
    }
  }
  return chosen;
}

export function postScheduledReportToTeloDm(
  appDb: AppDatabase,
  user: UserDTO,
  opts: {
    taskName: string;
    status: 'success' | 'error';
    summaryText: string;
    sessionId: string;
    durationMs: number;
  }
): { channelId: string; messageId: string } | null {
  ensureUserDefaultChannels(appDb, user);
  const teloBot = getBotByIdOrSlug(appDb, user.tenantId, 'telo-bot');
  if (!teloBot) return null;

  const dmRow = appDb.db
    .prepare(
      `SELECT id FROM chat_channels
       WHERE tenant_id = ? AND user_id = ? AND kind = 'dm' AND member_bot_ids_json LIKE ?
       LIMIT 1`
    )
    .get(user.tenantId, user.id, `%${teloBot.id}%`) as { id: string } | undefined;
  if (!dmRow) return null;

  const now = new Date().toISOString();
  const msgId = newId('cmsg');
  const secStr = opts.durationMs > 0 ? `${(opts.durationMs / 1000).toFixed(1)}s` : '<1s';
  const cleanSummary = String(opts.summaryText || '').trim().slice(0, 1200);
  const reportContent =
    opts.status === 'success'
      ? `**定时任务已完成**：${opts.taskName}（耗时 ${secStr}）\n\n${cleanSummary || '本次定时任务已执行完成，可点击下方「查看任务会话」查看完整过程。'}`
      : `**定时任务执行异常**：${opts.taskName}（耗时 ${secStr}）\n\n原因：${cleanSummary || '执行过程中出现未知错误，请检查模型配置或定时任务提示词。'}`;

  appDb.db
    .prepare(
      `INSERT INTO channel_messages (
        id, tenant_id, user_id, channel_id, parent_message_id,
        sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
        content, duration_ms, task_session_id, created_at
      ) VALUES (?, ?, ?, ?, NULL, 'bot', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      msgId,
      user.tenantId,
      user.id,
      dmRow.id,
      teloBot.name,
      teloBot.id,
      teloBot.avatarStyle,
      teloBot.avatarText,
      reportContent,
      opts.durationMs || 0,
      opts.sessionId,
      now
    );

  const previewLine = `[定时汇报] ${opts.taskName}：${opts.status === 'success' ? '已完成' : '执行异常'}`.slice(0, 56);
  appDb.db
    .prepare(
      `UPDATE chat_channels
       SET last_message_preview = ?, last_message_at = ?, unread_count = COALESCE(unread_count, 0) + 1, updated_at = ?
       WHERE id = ?`
    )
    .run(previewLine, now, now, dmRow.id);

  return { channelId: dmRow.id, messageId: msgId };
}

export function createChannelsRouter(
  appDb: AppDatabase,
  runtime: PiRuntimeManager,
  providedRunManager?: BackgroundRunManager
): Router {
  const router = Router();
  const runManager = providedRunManager ?? new BackgroundRunManager();
  // Track all active runKeys per channel so concurrent sends never collide and /abort stops every active run
  const activeChannelRunKeys = new Map<string, Set<string>>();

  const loadChannelRow = (tenantId: string, userId: string, channelId: string): ChannelRow | undefined =>
    appDb.db
      .prepare('SELECT * FROM chat_channels WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(channelId, tenantId, userId) as unknown as ChannelRow | undefined;

  router.get('/channels/active-runs', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({ runs: runManager.listActiveRunsForUser(user.tenantId, user.id, 'channel') });
  });

  router.get('/channels/:id/stream', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const headerSeq = Number(req.headers['last-event-id'] || 0);
    const querySeq = Number(req.query.afterSeq || 0);
    const afterSeq = Number.isFinite(querySeq) && querySeq > 0 ? querySeq : Number.isFinite(headerSeq) ? headerSeq : 0;
    runManager.attachToScopeStream(user.tenantId, user.id, 'channel', row.id, res, afterSeq);
  });

  router.get('/channels', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    ensureUserDefaultChannels(appDb, user);
    const rows = appDb.db
      .prepare(
        `SELECT * FROM chat_channels
         WHERE tenant_id = ? AND user_id = ?
         ORDER BY pinned DESC, COALESCE(pinned_at, '') DESC, last_message_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as ChannelRow[];

    const botMap = new Map(listBotsForUser(appDb, user).map((b) => [b.id, b]));
    const projectIds = Array.from(new Set(rows.map((r) => r.project_id).filter((id): id is string => Boolean(id))));
    const projectNameMap = new Map<string, string>();
    if (projectIds.length > 0) {
      const ph = projectIds.map(() => '?').join(',');
      const pRows = appDb.db
        .prepare(`SELECT id, name FROM projects WHERE tenant_id = ? AND id IN (${ph})`)
        .all(user.tenantId, ...projectIds) as Array<{ id: string; name: string }>;
      for (const p of pRows) projectNameMap.set(p.id, p.name);
    }

    const channels = rows.map((r) => mapChannelRow(appDb, user, r, { botMap, projectNameMap }));
    channels.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        const pinCmp = (b.pinnedAt || '').localeCompare(a.pinnedAt || '');
        if (pinCmp !== 0) return pinCmp;
      }
      return b.lastMessageAt.localeCompare(a.lastMessageAt);
    });
    res.json({ channels });
  });

  router.post('/channels/dm/:botId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    ensureTenantDefaultBots(appDb, user.tenantId);
    const bot = getBotByIdOrSlug(appDb, user.tenantId, req.params.botId);
    if (!bot) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const existing = appDb.db
      .prepare(
        `SELECT * FROM chat_channels
         WHERE tenant_id = ? AND user_id = ? AND kind = 'dm' AND member_bot_ids_json = ?
         LIMIT 1`
      )
      .get(user.tenantId, user.id, JSON.stringify([bot.id])) as unknown as ChannelRow | undefined;

    if (existing) {
      res.json({ channel: mapChannelRow(appDb, user, existing) });
      return;
    }

    const id = newId('chn');
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO chat_channels (
          id, tenant_id, user_id, kind, name, description, avatar_style, avatar_text,
          member_bot_ids_json, project_id, kb_ids_json, group_summary,
          last_message_preview, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'dm', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        bot.name,
        bot.shortTitle || bot.duty.slice(0, 42),
        bot.avatarStyle,
        bot.avatarText,
        JSON.stringify([bot.id]),
        bot.defaultProjectId ?? null,
        JSON.stringify(bot.kbIds || []),
        `已开始与 ${bot.name} 对话`,
        now,
        now,
        now
      );

    const created = loadChannelRow(user.tenantId, user.id, id)!;
    res.status(201).json({ channel: mapChannelRow(appDb, user, created) });
  });

  router.post('/channels', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    ensureTenantDefaultBots(appDb, user.tenantId);
    const body = (req.body || {}) as CreateChannelRequest;
    const name = String(body.name || '').trim();
    const rawIds = Array.isArray(body.memberBotIds) ? body.memberBotIds.filter(Boolean) : [];
    if (!name) {
      res.status(400).json({ error: '请填写群聊名称' });
      return;
    }
    if (rawIds.length === 0) {
      res.status(400).json({ error: '请至少选择 1 位助手加入群聊' });
      return;
    }

    const allBots = listBotsForUser(appDb, user);
    const validBots = rawIds
      .map((id) => allBots.find((b) => b.id === id || b.slug === id))
      .filter((b): b is BotDTO => Boolean(b));
    if (validBots.length === 0) {
      res.status(400).json({ error: '所选助手不存在' });
      return;
    }

    const uniqueIds = Array.from(new Set(validBots.map((b) => b.id)));
    const primary = validBots[0]!;
    const id = newId('chn');
    const now = new Date().toISOString();
    const memberNames = validBots.map((b) => b.name).join('、');

    const groupStyle: BotAvatarStyle =
      primary.roleType === 'coordinator' || primary.avatarStyle === 'bot-blue' ? 'grad-sky' : primary.avatarStyle;

    appDb.db
      .prepare(
        `INSERT INTO chat_channels (
          id, tenant_id, user_id, kind, name, description, avatar_style, avatar_text,
          member_bot_ids_json, project_id, kb_ids_json, group_summary,
          last_message_preview, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        body.kind === 'dm' ? 'dm' : 'group',
        name.slice(0, 40),
        String(body.description || `${validBots.length} 位助手协作群：${memberNames}`).slice(0, 120),
        groupStyle,
        name.slice(0, 1),
        JSON.stringify(uniqueIds),
        body.projectId ?? null,
        JSON.stringify(Array.isArray(body.kbIds) ? body.kbIds : []),
        `已拉入 ${memberNames}，输入 @ 可指定成员干活`,
        now,
        now,
        now
      );

    appDb.db
      .prepare(
        `INSERT INTO channel_messages (
          id, tenant_id, user_id, channel_id, parent_message_id,
          sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
          content, created_at
        ) VALUES (?, ?, ?, ?, NULL, 'system', '系统', NULL, 'bot-blue', '群', ?, ?)`
      )
      .run(
        newId('cmsg'),
        user.tenantId,
        user.id,
        id,
        `工作群「${name}」已建立，成员：${memberNames}。在输入框键入 @ 可精准指派某位或多位助手，直接发送则由群协调者统筹安排。`,
        now
      );

    const created = loadChannelRow(user.tenantId, user.id, id)!;
    res.status(201).json({ channel: mapChannelRow(appDb, user, created) });
  });

  router.patch('/channels/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const body = (req.body || {}) as UpdateChannelRequest;
    const now = new Date().toISOString();
    const nextName = body.name !== undefined ? String(body.name).trim().slice(0, 40) || existing.name : existing.name;
    const nextDesc = body.description !== undefined ? String(body.description).slice(0, 120) : existing.description;
    const nextMembers =
      body.memberBotIds !== undefined
        ? JSON.stringify(Array.from(new Set(body.memberBotIds)))
        : existing.member_bot_ids_json;
    const nextProject = body.projectId !== undefined ? body.projectId : existing.project_id;
    const nextKbs = body.kbIds !== undefined ? JSON.stringify(body.kbIds) : existing.kb_ids_json;
    const nextSummary = body.groupSummary !== undefined ? String(body.groupSummary).slice(0, 1200) : existing.group_summary;
    const nextPinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned ? 1 : 0;
    const nextPinnedAt =
      body.pinned !== undefined
        ? body.pinned
          ? now
          : null
        : existing.pinned_at ?? null;
    const nextUnread =
      body.unreadCount !== undefined
        ? Math.max(0, Math.floor(Number(body.unreadCount) || 0))
        : Math.max(0, Number(existing.unread_count || 0));

    appDb.db
      .prepare(
        `UPDATE chat_channels
         SET name = ?, description = ?, member_bot_ids_json = ?, project_id = ?,
             kb_ids_json = ?, group_summary = ?, pinned = ?, pinned_at = ?, unread_count = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND user_id = ?`
      )
      .run(
        nextName,
        nextDesc,
        nextMembers,
        nextProject,
        nextKbs,
        nextSummary,
        nextPinned,
        nextPinnedAt,
        nextUnread,
        now,
        existing.id,
        user.tenantId,
        user.id
      );

    const updated = loadChannelRow(user.tenantId, user.id, existing.id)!;
    res.json({ channel: mapChannelRow(appDb, user, updated) });
  });

  router.delete('/channels/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const teloBot = getBotByIdOrSlug(appDb, user.tenantId, 'telo-bot');
    if (existing.kind === 'dm' && teloBot && existing.member_bot_ids_json === JSON.stringify([teloBot.id])) {
      res.status(400).json({ error: 'Telo Bot 主对话不能删除' });
      return;
    }
    appDb.db.prepare('DELETE FROM channel_messages WHERE channel_id = ?').run(existing.id);
    appDb.db.prepare('DELETE FROM chat_channels WHERE id = ?').run(existing.id);
    res.json({ ok: true });
  });

  router.get('/channels/:id/messages', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const parentMessageId =
      typeof req.query.parentMessageId === 'string' && req.query.parentMessageId.trim()
        ? req.query.parentMessageId.trim()
        : null;

    let msgRows: ChannelMsgRow[];
    if (parentMessageId) {
      msgRows = appDb.db
        .prepare(
          `SELECT * FROM channel_messages
           WHERE channel_id = ? AND (id = ? OR parent_message_id = ?)
           ORDER BY created_at ASC`
        )
        .all(row.id, parentMessageId, parentMessageId) as unknown as ChannelMsgRow[];
    } else {
      msgRows = appDb.db
        .prepare(
          `SELECT * FROM channel_messages
           WHERE channel_id = ? AND parent_message_id IS NULL
           ORDER BY created_at ASC`
        )
        .all(row.id) as unknown as ChannelMsgRow[];
    }

    const replyCountRows = appDb.db
      .prepare(
        `SELECT parent_message_id, COUNT(*) AS cnt
         FROM channel_messages
         WHERE channel_id = ? AND parent_message_id IS NOT NULL
         GROUP BY parent_message_id`
      )
      .all(row.id) as Array<{ parent_message_id: string; cnt: number }>;
    const replyCountMap = new Map(replyCountRows.map((r) => [r.parent_message_id, Number(r.cnt || 0)]));

    res.json({
      channel: mapChannelRow(appDb, user, row),
      messages: msgRows.map((m) => mapChannelMsgRowSafe(appDb, m, replyCountMap.get(m.id) ?? 0))
    });
  });

  router.post('/channels/:id/steer', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const content = String((req.body as { content?: string })?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: '补充内容不能为空' });
      return;
    }
    const activeSet = activeChannelRunKeys.get(row.id);
    const activeList = activeSet ? Array.from(activeSet) : [];
    const runKey = activeList.length > 0 ? activeList[activeList.length - 1]! : `chn:${row.id}`;
    const steered = runtime.steerSession(runKey, content);
    res.json({
      ok: true,
      queued: steered,
      mode: steered ? 'steered' : 'idle',
      message: steered ? '已引导，助手将按补充方向继续推进' : '当前没有运行中的轮次，请直接发送新消息'
    });
  });

  router.post('/channels/:id/abort', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    runManager.abortScope(user.tenantId, user.id, 'channel', row.id);
    const activeSet = activeChannelRunKeys.get(row.id);
    if (activeSet && activeSet.size > 0) {
      for (const rk of activeSet) {
        runtime.abortSession(rk);
      }
    } else {
      runtime.abortSession(`chn:${row.id}`);
    }
    res.json({ ok: true });
  });

  router.post('/channels/:id/messages', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadChannelRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该消息对话' });
      return;
    }
    const body = (req.body || {}) as {
      content?: string;
      parentMessageId?: string | null;
      replyToMessageId?: string | null;
      mentionBotIds?: string[];
      permission?: 'ask' | 'accept-edits' | 'auto';
      regenerate?: boolean;
    };
    const isRegenerate = Boolean(body.regenerate);
    let content = String(body.content || '').trim();
    if (!isRegenerate && !content) {
      res.status(400).json({ error: '消息内容不能为空' });
      return;
    }

    // Enforce tenant daily message quota for non-admin users when configured (> 0)
    if (user.role !== 'admin') {
      const gov = getTenantGovernance(appDb, user.tenantId);
      if (gov.dailyMessageQuota > 0) {
        const usedToday = getUserTodayMessageCount(appDb, user.tenantId, user.id);
        if (usedToday >= gov.dailyMessageQuota) {
          res.status(429).json({
            error: `今日对话次数已达管理员设置的上限（${gov.dailyMessageQuota} 条），请明日再试或联系管理员调整配额`
          });
          return;
        }
      }
    }
    const parentMessageId = body.parentMessageId ? String(body.parentMessageId).trim() : null;
    const replyToMessageId = body.replyToMessageId ? String(body.replyToMessageId).trim() : null;
    const mentionBotIds = Array.isArray(body.mentionBotIds) ? body.mentionBotIds.map(String) : [];

    // Resolve optional WeChat-style quoted reply snapshot
    let replyToSnapshot: ChannelMessageQuoteDTO | null = null;
    if (!isRegenerate && replyToMessageId) {
      const refRow = appDb.db
        .prepare(
          `SELECT id, sender_name, content FROM channel_messages
           WHERE id = ? AND channel_id = ? AND tenant_id = ? AND user_id = ?`
        )
        .get(replyToMessageId, row.id, user.tenantId, user.id) as
        | { id: string; sender_name: string; content: string }
        | undefined;
      if (refRow) {
        const cleanExcerpt = refRow.content.replace(/[#>*`\s]+/g, ' ').trim();
        replyToSnapshot = {
          id: refRow.id,
          senderName: refRow.sender_name || '消息',
          excerpt: cleanExcerpt.length > 140 ? `${cleanExcerpt.slice(0, 139)}…` : cleanExcerpt
        };
      }
    }

    // Load history BEFORE saving current user message (or strip trailing bot replies on in-place regenerate)
    let histRows = (
      parentMessageId
        ? appDb.db
            .prepare(
              `SELECT * FROM channel_messages
               WHERE channel_id = ? AND (id = ? OR parent_message_id = ?)
               ORDER BY created_at ASC`
            )
            .all(row.id, parentMessageId, parentMessageId)
        : appDb.db
            .prepare(
              `SELECT * FROM channel_messages
               WHERE channel_id = ? AND parent_message_id IS NULL
               ORDER BY created_at DESC LIMIT 60`
            )
            .all(row.id)
    ) as unknown as ChannelMsgRow[];

    if (!parentMessageId) histRows.reverse();

    const now = new Date().toISOString();
    const removedIds: string[] = [];
    const regenTargetBotIds: string[] = [];
    let userMsgId: string;
    let savedUserMsg: ReturnType<typeof mapChannelMsgRowSafe>;

    if (isRegenerate) {
      let lastUserIdx = -1;
      for (let i = histRows.length - 1; i >= 0; i -= 1) {
        if (histRows[i]?.sender_type === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx === -1) {
        res.status(400).json({ error: '暂无可重新生成的上一条提问' });
        return;
      }
      const trailingBots = histRows.slice(lastUserIdx + 1);
      for (const old of trailingBots) {
        if (old.sender_type === 'bot') {
          if (old.sender_bot_id && !regenTargetBotIds.includes(old.sender_bot_id)) {
            regenTargetBotIds.push(old.sender_bot_id);
          }
          appDb.db.prepare('DELETE FROM channel_messages WHERE id = ? AND channel_id = ?').run(old.id, row.id);
          removedIds.push(old.id);
        }
      }
      const targetUserRow = histRows[lastUserIdx]!;
      userMsgId = `${targetUserRow.id}_regen_${Date.now()}`;
      content = targetUserRow.content;
      if (targetUserRow.reply_to_json) {
        try {
          replyToSnapshot = JSON.parse(targetUserRow.reply_to_json) as ChannelMessageQuoteDTO;
        } catch {
          replyToSnapshot = null;
        }
      }
      savedUserMsg = mapChannelMsgRowSafe(appDb, targetUserRow);
      histRows = histRows.slice(0, lastUserIdx);
    } else {
      // Save user message
      userMsgId = newId('cmsg');
      const userDisplay = user.displayName || user.username;
      appDb.db
        .prepare(
          `INSERT INTO channel_messages (
            id, tenant_id, user_id, channel_id, parent_message_id,
            sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
            content, reply_to_json, created_at
          ) VALUES (?, ?, ?, ?, ?, 'user', ?, NULL, 'bot-blue', ?, ?, ?, ?)`
        )
        .run(
          userMsgId,
          user.tenantId,
          user.id,
          row.id,
          parentMessageId,
          userDisplay,
          userDisplay.slice(0, 1),
          content,
          replyToSnapshot ? JSON.stringify(replyToSnapshot) : '',
          now
        );

      savedUserMsg = mapChannelMsgRowSafe(
        appDb,
        appDb.db.prepare('SELECT * FROM channel_messages WHERE id = ?').get(userMsgId) as unknown as ChannelMsgRow
      );
    }

    const memberIdsForHistory = parseJson<string[]>(row.member_bot_ids_json, []);
    const history: MessageDTO[] = histRows
      .filter((m) => m.sender_type === 'user' || m.sender_type === 'bot')
      .map((m) => {
        if (m.sender_type === 'user') {
          return {
            id: m.id,
            sessionId: row.id,
            role: 'user' as const,
            content: m.content,
            model: m.model || undefined,
            createdAt: m.created_at
          };
        }
        // When Telo Bot dispatched a task into a specialist's DM, treat that dispatch as a user-side prompt
        // in subsequent direct DM turns so assistant/user role alternation stays valid across all LLM providers.
        if (
          row.kind === 'dm' &&
          m.sender_bot_id &&
          !memberIdsForHistory.includes(m.sender_bot_id) &&
          m.content.startsWith('【任务派发')
        ) {
          return {
            id: m.id,
            sessionId: row.id,
            role: 'user' as const,
            content: `[${m.sender_name}] ${m.content}`,
            model: m.model || undefined,
            createdAt: m.created_at
          };
        }
        const cleaned = stripLeadingBotPrefix(m.content, m.sender_name);
        const toolEvents = parseJson<ToolEventDTO[]>(m.tool_events_json, []);
        return {
          id: m.id,
          sessionId: row.id,
          role: 'assistant' as const,
          // In DM channels never inject redundant `[Telo Bot]` prefixes that cause LLMs to echo them;
          // in multi-bot group chats add at most a single speaker tag after stripping duplicates.
          content: row.kind === 'group' ? `[${m.sender_name}] ${cleaned}` : cleaned,
          model: m.model || undefined,
          toolEvents: toolEvents.length > 0 ? toolEvents : undefined,
          createdAt: m.created_at
        };
      });

    // Determine target Bot(s) cleanly (zero Bot fighting!)
    const allBots = listBotsForUser(appDb, user);
    const installedBots = allBots.filter((b) => b.installed && b.enabled);
    const memberIds = parseJson<string[]>(row.member_bot_ids_json, []);
    const channelBots = memberIds
      .map((id) => allBots.find((b) => b.id === id))
      .filter((b): b is BotDTO => Boolean(b));

    let targets =
      isRegenerate && regenTargetBotIds.length > 0
        ? regenTargetBotIds
            .map((bid) => allBots.find((b) => b.id === bid))
            .filter((b): b is BotDTO => Boolean(b))
        : resolveMentionedBots(content, mentionBotIds, channelBots, installedBots);
    if (targets.length === 0) {
      targets = resolveMentionedBots(content, mentionBotIds, channelBots, installedBots);
    }
    if (targets.length === 0) {
      if (parentMessageId) {
        // Thread follow-up sticks to the Bot that participated in this thread!
        const lastBotInThread = [...histRows].reverse().find((m) => m.sender_type === 'bot' && m.sender_bot_id);
        const found = lastBotInThread?.sender_bot_id
          ? allBots.find((b) => b.id === lastBotInThread.sender_bot_id)
          : undefined;
        if (found) targets = [found];
      }
      if (targets.length === 0) {
        const coordinator =
          channelBots.find((b) => b.roleType === 'coordinator') ||
          channelBots[0] ||
          getBotByIdOrSlug(appDb, user.tenantId, 'telo-bot');
        if (coordinator) targets = [coordinator];
      }
    }

    const settings = getUserSettings(appDb, user.id);
    const channelKbIds = parseJson<string[]>(row.kb_ids_json, []);
    const runKey = `chn:${row.id}:${userMsgId}`;

    runManager.startRun({
      tenantId: user.tenantId,
      userId: user.id,
      scopeType: 'channel',
      scopeId: row.id,
      initialResponse: res,
      onBeforeQueue: (emit) => {
        if (isRegenerate) {
          emit('messages_replaced', { removedIds });
        } else {
          emit('user_message', savedUserMsg);
        }
      },
      onAbort: () => {
        runtime.abortSession(runKey);
      },
      execute: async ({ emit, isAborted }) => {
        const botReplies: ChannelMessageDTO[] = [];
        let rollingSummary = row.group_summary || '';
        let runSet = activeChannelRunKeys.get(row.id);
        if (!runSet) {
          runSet = new Set<string>();
          activeChannelRunKeys.set(row.id, runSet);
        }
        runSet.add(runKey);

        try {
          for (const targetBot of targets) {
            if (isAborted()) break;
            emit('bot_start', {
              botId: targetBot.id,
              botName: targetBot.name,
              avatarStyle: targetBot.avatarStyle,
              avatarText: targetBot.avatarText
            });

            // v0.10.0: Ensure every Bot has a dedicated default workspace when no manual project is bound
            let effectiveProjectId = row.project_id || targetBot.defaultProjectId || null;
            if (!effectiveProjectId) {
              const ws = ensureBotDefaultWorkspaceForUser(appDb, user, targetBot);
              effectiveProjectId = ws.projectId;
            }
            const syncedChatAttachments = syncMessageAttachmentsToProject(
              appDb,
              user,
              content,
              effectiveProjectId,
              { sourceTitle: row.kind === 'group' ? `群聊 · ${row.name}` : `私信 · ${targetBot.name}` }
            );
            if (syncedChatAttachments.some((s) => s.changed)) {
              emit('project_files_changed', { projectId: effectiveProjectId });
            }

            const groupContextParts: string[] = [];
            if (row.kind === 'group') {
              groupContextParts.push(
                `## 当前工作群「${row.name}」成员\n${channelBots.map((b) => `- ${b.name}（${b.shortTitle}）`).join('\n')}`
              );
              if (rollingSummary.trim()) {
                groupContextParts.push(`## 群工作共享摘要（已沉淀背景与近期结论）\n${rollingSummary.trim()}`);
              }
            }
            if (parentMessageId) {
              groupContextParts.push('## 话题追问模式\n你正在该条消息的独立话题中继续推进，请紧扣前文直接交付，不重复客套。');
            }
            if (replyToSnapshot) {
              groupContextParts.push(
                `## 用户引用回复的原消息\n用户正在针对「${replyToSnapshot.senderName}」此前发送的内容直接回复：\n> ${replyToSnapshot.excerpt}\n请紧扣该条引用内容作答，无需复述客套。`
              );
            }
            const mentionedWikis = resolveMentionedWikiPages(appDb, user, content);
            if (mentionedWikis.length > 0) {
              groupContextParts.push(
                '## 用户本次 @ 引用的个人 Wiki 页面（已确认口径，请优先遵循）\n' +
                  mentionedWikis.map((w) => `### Wiki：${w.title}\n${w.content.slice(0, 2200)}`).join('\n\n')
              );
            }

            const effectivePermission =
              body.permission === 'ask' || body.permission === 'accept-edits' || body.permission === 'auto'
                ? body.permission
                : settings.defaultPermission || 'accept-edits';
            const resolvedModelId = targetBot.model || settings.defaultModel || 'deepseek-flash';
            const outcome = await runtime.runSessionTurn({
              user,
              sessionId: runKey,
              projectId: effectiveProjectId,
              selectedExpertId: null,
              selectedKbIds: Array.from(new Set([...channelKbIds, ...targetBot.kbIds])),
              mode: settings.defaultMode || 'agent',
              permission: effectivePermission,
              modelId: resolvedModelId,
              thinkingLevel:
                targetBot.thinkingLevel !== 'default'
                  ? (targetBot.thinkingLevel as ThinkingLevel)
                  : (settings.thinkingLevel as ThinkingLevel) || 'default',
              history,
              userContent: content,
              emit,
              bot: targetBot,
              sourceType: 'channel',
              sourceTitle: row.kind === 'group' ? `群聊 · ${row.name}` : `私信 · ${targetBot.name}`,
              extraContextBlock: groupContextParts.join('\n\n')
            });

            if (outcome.errorCode === 'missing_api_key') {
              return;
            }

            const cleanBotContent = stripLeadingBotPrefix(outcome.content, targetBot.name) || outcome.content;

            // Speedup #1: Keep sub-1ms deterministic mock extraction inline for unit tests,
            // and offload live LLM personal-memory extraction asynchronously after bot_done
            // so real users never wait an extra 5–15s before receiving the completed reply.
            let wikiNotices: WikiNoticeDTO[] = [];
            const savedMemoryByTool = outcome.toolEvents.some(
              (t) => t.toolName === 'save_personal_memory' && t.status === 'done'
            );
            const runWikiSync = runtime.isMockModelForUser(user, resolvedModelId);
            const wikiParams = {
              appDb,
              user,
              sourceType: 'messages' as const,
              sourceId: row.id,
              sourceTitle: row.kind === 'group' ? `群聊 · ${row.name}` : `私信 · ${targetBot.name}`,
              userText: content,
              assistantReply: cleanBotContent,
              runtime
            };
            if (!savedMemoryByTool && runWikiSync) {
              try {
                const notice = await autoExtractWikiAfterTurn(wikiParams);
                if (notice) {
                  wikiNotices = [notice];
                  emit('wiki_notice', { notices: wikiNotices });
                }
              } catch {
                // Non-fatal background Wiki extraction
              }
            }

            const msgId = newId('cmsg');
            const doneAt = new Date().toISOString();

            // v0.10.0: Link substantive tool/delegate/deliverable runs to an independent task session
            // so the user can inspect full execution traces & deliverables in 「会话」 without cluttering 「消息」
            let linkedTaskSessionId: string | null = null;
            let linkedTaskAssistantMsgId: string | null = null;
            if (
              outcome.toolEvents.length > 0 ||
              outcome.delegateTraces.length > 0 ||
              outcome.attachments.length > 0
            ) {
              linkedTaskSessionId = newId('sess');
              linkedTaskAssistantMsgId = newId('msg');
              const taskTitle = `[任务 · ${targetBot.name}] ${content.replace(/\s+/g, ' ').slice(0, 26)}`;
              appDb.db
                .prepare(
                  `INSERT INTO chat_sessions
                   (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, selected_kb_ids_json, selected_expert_id, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, 'agent', 'accept-edits', ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  linkedTaskSessionId,
                  user.tenantId,
                  user.id,
                  effectiveProjectId,
                  taskTitle,
                  outcome.model || settings.defaultModel || 'deepseek-flash',
                  settings.thinkingLevel || 'default',
                  JSON.stringify(Array.from(new Set([...channelKbIds, ...targetBot.kbIds]))),
                  targetBot.roleAssetSlug ? targetBot.slug : null,
                  now,
                  doneAt
                );
              appDb.db
                .prepare(
                  `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
                   VALUES (?, ?, ?, ?, 'user', ?, ?)`
                )
                .run(newId('msg'), user.tenantId, user.id, linkedTaskSessionId, content, now);
              appDb.db
                .prepare(
                  `INSERT INTO chat_messages
                   (id, tenant_id, user_id, session_id, role, content, thinking, model, token_stats_json, tool_events_json, wiki_notices_json, attachments_json, created_at)
                   VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  linkedTaskAssistantMsgId,
                  user.tenantId,
                  user.id,
                  linkedTaskSessionId,
                  cleanBotContent || '',
                  outcome.thinking || '',
                  outcome.model || '',
                  JSON.stringify(outcome.tokenStats),
                  JSON.stringify(outcome.toolEvents),
                  JSON.stringify(wikiNotices),
                  JSON.stringify(outcome.attachments || []),
                  doneAt
                );
            }

            appDb.db
              .prepare(
                `INSERT INTO channel_messages (
                  id, tenant_id, user_id, channel_id, parent_message_id,
                  sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
                  content, thinking, model, duration_ms, tool_events_json,
                  delegate_traces_json, attachments_json, token_stats_json, wiki_notices_json, run_id, task_session_id, created_at
                ) VALUES (?, ?, ?, ?, ?, 'bot', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                msgId,
                user.tenantId,
                user.id,
                row.id,
                parentMessageId,
                targetBot.name,
                targetBot.id,
                targetBot.avatarStyle,
                targetBot.avatarText,
                cleanBotContent,
                outcome.thinking,
                outcome.model,
                outcome.durationMs,
                JSON.stringify(outcome.toolEvents),
                JSON.stringify(outcome.delegateTraces),
                JSON.stringify(outcome.attachments),
                JSON.stringify(outcome.tokenStats),
                JSON.stringify(wikiNotices),
                outcome.runId,
                linkedTaskSessionId,
                doneAt
              );

            const savedBotMsg = mapChannelMsgRowSafe(
              appDb,
              appDb.db.prepare('SELECT * FROM channel_messages WHERE id = ?').get(msgId) as unknown as ChannelMsgRow
            );
            botReplies.push(savedBotMsg);

            // Append into in-turn history so if multiple Bots were @mentioned, Bot #2 sees Bot #1's work!
            history.push({
              id: msgId,
              sessionId: row.id,
              role: 'assistant',
              content: row.kind === 'group' ? `[${targetBot.name}] ${cleanBotContent}` : cleanBotContent,
              model: outcome.model,
              toolEvents: outcome.toolEvents.length > 0 ? outcome.toolEvents : undefined,
              createdAt: doneAt
            });

            if (row.kind === 'group') {
              rollingSummary = buildRollingGroupSummary(
                rollingSummary,
                content,
                targetBot.name,
                cleanBotContent,
                outcome.attachments.map((a) => a.name)
              );
            }

            const previewLine = `${targetBot.name}：${cleanBotContent.replace(/[#>*`\s]+/g, ' ').trim().slice(0, 48)}`;
            appDb.db
              .prepare(
                `UPDATE chat_channels
                 SET last_message_preview = ?, last_message_at = ?, group_summary = ?, updated_at = ?
                 WHERE id = ?`
              )
              .run(previewLine, doneAt, rollingSummary, doneAt, row.id);

            emit('bot_done', savedBotMsg);

            if (!savedMemoryByTool && !runWikiSync) {
              const targetMsgId = msgId;
              const targetLinkedAsstId = linkedTaskAssistantMsgId;
              void autoExtractWikiAfterTurn(wikiParams)
                .then((notice) => {
                  if (!notice) return;
                  const noticesJson = JSON.stringify([notice]);
                  try {
                    appDb.db
                      .prepare('UPDATE channel_messages SET wiki_notices_json = ? WHERE id = ?')
                      .run(noticesJson, targetMsgId);
                    if (targetLinkedAsstId) {
                      appDb.db
                        .prepare('UPDATE chat_messages SET wiki_notices_json = ? WHERE id = ?')
                        .run(noticesJson, targetLinkedAsstId);
                    }
                  } catch {
                    // DB may be closed during shutdown
                  }
                })
                .catch(() => {
                  // Non-fatal background Wiki extraction
                });
            }
          }

          const refreshed = loadChannelRow(user.tenantId, user.id, row.id)!;
          emit('done', {
            messages: botReplies,
            channel: mapChannelRow(appDb, user, refreshed)
          });
        } finally {
          const currentSet = activeChannelRunKeys.get(row.id);
          if (currentSet) {
            currentSet.delete(runKey);
            if (currentSet.size === 0) activeChannelRunKeys.delete(row.id);
          }
        }
      }
    });
  });

  return router;
}
