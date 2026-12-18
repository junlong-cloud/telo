import { Router } from 'express';
import type {
  ChannelAttachmentDTO,
  CreateSessionRequest,
  EnhancePromptRequest,
  MessageDTO,
  PermissionPolicy,
  ResolveClarityRequest,
  RunMode,
  SessionDetailResponse,
  SessionDTO,
  ThinkingLevel,
  TokenStatsDTO,
  ToolApprovalDTO,
  ToolEventDTO,
  UpdateSessionRequest,
  WikiNoticeDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { newId } from './crypto.js';
import { getUserSettings } from './settings.js';
import { syncMessageAttachmentsToProject } from './files.js';
import type { PiRuntimeManager } from './pi-runtime.js';
import { BackgroundRunManager } from './run-manager.js';
import { getTenantGovernance, getUserTodayMessageCount } from './admin.js';
import { getBotByIdOrSlug, listBotsForUser } from './bots.js';
import { autoExtractWikiAfterTurn, resolveMentionedWikiPages } from './library.js';

interface SessionRow {
  id: string;
  tenant_id: string;
  user_id: string;
  project_id: string | null;
  project_name?: string | null;
  title: string;
  mode: string;
  permission: string;
  model: string;
  thinking_level: string;
  selected_kb_ids_json: string;
  selected_expert_id: string | null;
  pinned?: number;
  archived?: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  thinking: string;
  model: string;
  token_stats_json: string;
  tool_events_json: string;
  wiki_notices_json?: string;
  attachments_json?: string;
  created_at: string;
}

interface ApprovalRow {
  id: string;
  session_id: string;
  tool_name: string;
  summary: string;
  args_preview: string;
  status: string;
  created_at: string;
}

function mapSession(row: SessionRow): SessionDTO {
  let kbIds: string[] = [];
  try {
    kbIds = JSON.parse(row.selected_kb_ids_json) as string[];
  } catch {
    kbIds = [];
  }
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? null,
    title: row.title,
    mode: row.mode as RunMode,
    permission: row.permission as PermissionPolicy,
    model: row.model,
    thinkingLevel: row.thinking_level as ThinkingLevel,
    selectedKbIds: kbIds,
    selectedExpertId: row.selected_expert_id,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapMessage(row: MessageRow): MessageDTO {
  let tokenStats: TokenStatsDTO | undefined;
  let toolEvents: ToolEventDTO[] | undefined;
  try {
    const parsed = JSON.parse(row.token_stats_json) as TokenStatsDTO;
    if (parsed && Object.keys(parsed).length > 0) tokenStats = parsed;
  } catch {
    // ignore
  }
  try {
    const parsed = JSON.parse(row.tool_events_json) as ToolEventDTO[];
    if (Array.isArray(parsed) && parsed.length > 0) toolEvents = parsed;
  } catch {
    // ignore
  }
  let wikiNotices: WikiNoticeDTO[] | undefined;
  try {
    const parsed = JSON.parse(row.wiki_notices_json || '[]') as WikiNoticeDTO[];
    if (Array.isArray(parsed) && parsed.length > 0) wikiNotices = parsed;
  } catch {
    // ignore
  }
  let attachments: ChannelAttachmentDTO[] | undefined;
  try {
    const parsed = JSON.parse(row.attachments_json || '[]') as ChannelAttachmentDTO[];
    if (Array.isArray(parsed) && parsed.length > 0) attachments = parsed;
  } catch {
    // ignore
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role as MessageDTO['role'],
    content: row.content,
    thinking: row.thinking || undefined,
    model: row.model || undefined,
    tokenStats,
    toolEvents,
    wikiNotices,
    attachments,
    createdAt: row.created_at
  };
}

function extractSessionPreviewText(rawContent: string): string {
  const match = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/.exec(rawContent || '');
  if (!match) return (rawContent || '').trim();
  const rest = rawContent.slice(match[0].length).trim();
  if (rest) return rest;
  try {
    const items = JSON.parse(match[1] || '[]') as Array<{ name?: string }>;
    if (Array.isArray(items)) {
      const names = items
        .map((it) => (typeof it?.name === 'string' ? it.name.trim() : ''))
        .filter(Boolean);
      if (names.length > 0) return `[附件] ${names.join('、')}`;
    }
  } catch {
    // ignore malformed marker
  }
  return '';
}

function isDefaultSessionTitleForAutoName(
  row: Pick<SessionRow, 'title' | 'project_id' | 'project_name'>,
  rawContent: string,
  isFirstMessage: boolean
): boolean {
  const title = (row.title || '').trim();
  if (!title || title === '新建任务' || title === '新对话' || title === '未命名会话') {
    return true;
  }
  const projectName = (row.project_name || '').trim();
  if (projectName && (title === `${projectName} 对话` || title === `${projectName} 新对话`)) {
    return true;
  }
  if (!isFirstMessage) return false;
  const previewText = extractSessionPreviewText(rawContent);
  const optimisticFromPreview =
    previewText.length > 26 ? `${previewText.slice(0, 26)}…` : previewText;
  const optimisticFromRaw =
    rawContent.length > 26 ? `${rawContent.slice(0, 26)}…` : rawContent;
  return Boolean(
    (optimisticFromPreview && title === optimisticFromPreview) ||
      (optimisticFromRaw && title === optimisticFromRaw)
  );
}

function mapApproval(row: ApprovalRow): ToolApprovalDTO {
  return {
    id: row.id,
    sessionId: row.session_id,
    toolName: row.tool_name,
    summary: row.summary,
    argsPreview: row.args_preview,
    status: row.status as ToolApprovalDTO['status'],
    createdAt: row.created_at
  };
}

export function createSessionsRouter(
  appDb: AppDatabase,
  runtime: PiRuntimeManager,
  providedRunManager?: BackgroundRunManager
): Router {
  const router = Router();
  const runManager = providedRunManager ?? new BackgroundRunManager();

  function loadSessionRow(tenantId: string, userId: string, sessionId: string): SessionRow | undefined {
    return appDb.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM chat_sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.tenant_id = ? AND s.user_id = ?`
      )
      .get(sessionId, tenantId, userId) as SessionRow | undefined;
  }

  router.get('/sessions/active-runs', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({ runs: runManager.listActiveRunsForUser(user.tenantId, user.id, 'session') });
  });

  router.get('/sessions/:id/stream', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const headerSeq = Number(req.headers['last-event-id'] || 0);
    const querySeq = Number(req.query.afterSeq || 0);
    const afterSeq = Number.isFinite(querySeq) && querySeq > 0 ? querySeq : Number.isFinite(headerSeq) ? headerSeq : 0;
    runManager.attachToScopeStream(user.tenantId, user.id, 'session', row.id, res, afterSeq);
  });

  router.get('/sessions', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM chat_sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         WHERE s.tenant_id = ? AND s.user_id = ?
         ORDER BY COALESCE(s.pinned, 0) DESC, s.updated_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as SessionRow[];
    res.json({ sessions: rows.map(mapSession) });
  });

  router.post('/sessions', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as CreateSessionRequest;
    const settings = getUserSettings(appDb, user.id);

    const projectId = body.projectId ? String(body.projectId).trim() : null;
    if (projectId) {
      const owned = appDb.db
        .prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(projectId, user.tenantId, user.id);
      if (!owned) {
        res.status(400).json({ error: '指定的项目不存在或无权访问' });
        return;
      }
    }

    const id = newId('sess');
    const now = new Date().toISOString();
    const title = (body.title || '').trim() || '新建任务';
    const mode = body.mode || settings.defaultMode;
    const permission = body.permission || settings.defaultPermission;
    const model = body.model || settings.defaultModel;
    const thinkingLevel = body.thinkingLevel || settings.thinkingLevel;

    appDb.db
      .prepare(
        `INSERT INTO chat_sessions
         (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, user.tenantId, user.id, projectId, title, mode, permission, model, thinkingLevel, now, now);

    const created = loadSessionRow(user.tenantId, user.id, id)!;
    res.status(201).json({ session: mapSession(created) });
  });

  router.get('/sessions/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const msgRows = appDb.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(row.id, user.id) as unknown as MessageRow[];
    const apprRows = appDb.db
      .prepare("SELECT * FROM tool_approvals WHERE session_id = ? AND user_id = ? AND status = 'pending' ORDER BY created_at ASC")
      .all(row.id, user.id) as unknown as ApprovalRow[];

    const payload: SessionDetailResponse = {
      session: mapSession(row),
      messages: msgRows.map(mapMessage),
      pendingApprovals: apprRows.map(mapApproval)
    };
    res.json(payload);
  });

  router.patch('/sessions/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }

    const body = (req.body || {}) as UpdateSessionRequest;
    const title = body.title !== undefined ? body.title.trim() || row.title : row.title;
    const projectId = body.projectId !== undefined ? body.projectId : row.project_id;
    if (projectId) {
      const owned = appDb.db
        .prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(projectId, user.tenantId, user.id);
      if (!owned) {
        res.status(400).json({ error: '指定的项目不存在或无权访问' });
        return;
      }
    }
    const mode = body.mode ?? row.mode;
    const permission = body.permission ?? row.permission;
    const model = body.model ?? row.model;
    const thinkingLevel = body.thinkingLevel ?? row.thinking_level;
    const kbJson = body.selectedKbIds !== undefined ? JSON.stringify(body.selectedKbIds) : row.selected_kb_ids_json;
    const expertId = body.selectedExpertId !== undefined ? body.selectedExpertId : row.selected_expert_id;
    const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : Number(row.pinned ?? 0);
    const archived = body.archived !== undefined ? (body.archived ? 1 : 0) : Number(row.archived ?? 0);
    const metaOnlyToggle =
      body.title === undefined &&
      body.projectId === undefined &&
      body.mode === undefined &&
      body.permission === undefined &&
      body.model === undefined &&
      body.thinkingLevel === undefined &&
      body.selectedKbIds === undefined &&
      body.selectedExpertId === undefined &&
      (body.pinned !== undefined || body.archived !== undefined);
    const updatedAt = metaOnlyToggle ? row.updated_at : new Date().toISOString();

    appDb.db
      .prepare(
        `UPDATE chat_sessions
         SET title = ?, project_id = ?, mode = ?, permission = ?, model = ?, thinking_level = ?,
             selected_kb_ids_json = ?, selected_expert_id = ?, pinned = ?, archived = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        title,
        projectId,
        mode,
        permission,
        model,
        thinkingLevel,
        kbJson,
        expertId,
        pinned,
        archived,
        updatedAt,
        row.id
      );

    const updated = loadSessionRow(user.tenantId, user.id, row.id)!;
    res.json({ session: mapSession(updated) });
  });

  router.delete('/sessions/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    runtime.abortSession(row.id);
    appDb.db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(row.id);
    appDb.db.prepare('DELETE FROM tool_approvals WHERE session_id = ?').run(row.id);
    appDb.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  router.post('/sessions/:id/abort', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    runManager.abortScope(user.tenantId, user.id, 'session', row.id);
    runtime.abortSession(row.id);
    res.json({ ok: true });
  });

  router.post('/sessions/:id/steer', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const content = String((req.body as { content?: string })?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: '补充内容不能为空' });
      return;
    }
    const steered = runtime.steerSession(row.id, content);
    res.json({
      ok: true,
      queued: steered,
      mode: steered ? 'steered' : 'idle',
      message: steered ? '已并入当前执行轮次，助手将按你的补充继续推进' : '当前没有运行中的轮次，可直接发送消息'
    });
  });

  router.post('/sessions/:id/compact', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const allMsgs = appDb.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(row.id, user.id) as unknown as MessageRow[];

    if (allMsgs.length <= 4) {
      res.json({
        ok: true,
        compactedCount: 0,
        remainingCount: allMsgs.length,
        summaryPreview: '当前会话轮次较短，暂无需压缩上下文。'
      });
      return;
    }

    const toCompact = allMsgs.slice(0, allMsgs.length - 2);
    const keepRecent = allMsgs.slice(-2);
    const bullets = toCompact.map(m => {
      const prefix = m.role === 'user' ? '用户' : 'TeachCub';
      const line = m.content.replace(/\s+/g, ' ').trim().slice(0, 120);
      return `- ${prefix}：${line}${m.content.length > 120 ? '…' : ''}`;
    });
    const digest = `【上下文已压缩 · 合并前 ${toCompact.length} 条历史消息】\n\n${bullets.join('\n')}`;
    const digestId = newId('msg');
    const digestTs = toCompact[0]?.created_at || new Date().toISOString();

    for (const old of toCompact) {
      appDb.db.prepare('DELETE FROM chat_messages WHERE id = ?').run(old.id);
    }
    appDb.db
      .prepare(
        `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
         VALUES (?, ?, ?, ?, 'assistant', ?, ?)`
      )
      .run(digestId, user.tenantId, user.id, row.id, digest, digestTs);

    appDb.db
      .prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), row.id);

    res.json({
      ok: true,
      compactedCount: toCompact.length,
      remainingCount: keepRecent.length + 1,
      summaryPreview: digest.slice(0, 220)
    });
  });

  router.get('/sessions/:id/export', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const msgs = appDb.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(row.id, user.id) as unknown as MessageRow[];
    const lines = [
      `# ${row.title || 'TeachCub 对话记录'}`,
      '',
      `- 导出时间：${new Date().toISOString().replace('T', ' ').slice(0, 19)}`,
      `- 模型：${row.model}`,
      `- 消息条数：${msgs.length}`,
      '',
      '---',
      ''
    ];
    for (const m of msgs) {
      lines.push(`## ${m.role === 'user' ? '用户' : 'TeachCub'}（${m.created_at.replace('T', ' ').slice(0, 19)}）`);
      lines.push('');
      lines.push(m.content);
      lines.push('');
    }
    const safeFileName = (row.title || 'teachcub-chat').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 48);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeFileName)}.md`);
    res.send(lines.join('\n'));
  });

  router.post('/sessions/:id/messages', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = loadSessionRow(user.tenantId, user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: '未找到该会话' });
      return;
    }
    const reqBody = (req.body || {}) as { content?: string; regenerate?: boolean };
    const isRegenerate = Boolean(reqBody.regenerate);
    let content = String(reqBody.content || '').trim();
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
          res.status(429).json({ error: `今日对话次数已达管理员设置的上限（${gov.dailyMessageQuota} 条），请明日再试或联系管理员调整配额` });
          return;
        }
      }
    }

    // Load previous history BEFORE appending new user message (or strip trailing assistant reply on in-place regenerate)
    const prevRows = appDb.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(row.id, user.id) as unknown as MessageRow[];

    let history: MessageDTO[];
    let userMsg: MessageDTO;
    let nextTitle = row.title;
    let shouldAutoName = false;
    const removedIds: string[] = [];
    const now = new Date().toISOString();

    if (isRegenerate) {
      let lastUserIdx = -1;
      for (let i = prevRows.length - 1; i >= 0; i -= 1) {
        if (prevRows[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx === -1) {
        res.status(400).json({ error: '暂无可重新生成的上一条提问' });
        return;
      }
      const trailing = prevRows.slice(lastUserIdx + 1);
      for (const old of trailing) {
        appDb.db.prepare('DELETE FROM chat_messages WHERE id = ? AND session_id = ?').run(old.id, row.id);
        removedIds.push(old.id);
      }
      const targetUserRow = prevRows[lastUserIdx]!;
      content = targetUserRow.content;
      history = prevRows.slice(0, lastUserIdx).map(mapMessage);
      userMsg = mapMessage(targetUserRow);
    } else {
      history = prevRows.map(mapMessage);
      const isFirstMessage = history.length === 0;

      // Save user message
      const userMsgId = newId('msg');
      appDb.db
        .prepare(
          `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
           VALUES (?, ?, ?, ?, 'user', ?, ?)`
        )
        .run(userMsgId, user.tenantId, user.id, row.id, content, now);

      // Auto-name session if still default (uses Settings -> autoTitleModel; never overrides user-renamed titles)
      shouldAutoName = isDefaultSessionTitleForAutoName(row, content, isFirstMessage);
      appDb.db
        .prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?')
        .run(now, row.id);

      userMsg = {
        id: userMsgId,
        sessionId: row.id,
        role: 'user',
        content,
        createdAt: now
      };
    }

    runManager.startRun({
      tenantId: user.tenantId,
      userId: user.id,
      scopeType: 'session',
      scopeId: row.id,
      initialResponse: res,
      onBeforeQueue: (emit) => {
        if (isRegenerate) {
          emit('messages_replaced', { removedIds });
        } else {
          emit('user_message', userMsg);
        }
      },
      onAbort: () => {
        runtime.abortSession(row.id);
      },
      execute: async ({ emit }) => {
        const originalTitle = row.title;
        let runEnded = false;
        const titleTask = shouldAutoName
          ? runtime
              .generateShortTitle(user, content)
              .then((smartTitle) => {
                const fallbackTitle =
                  originalTitle === '新建任务'
                    ? extractSessionPreviewText(content).slice(0, 18) || originalTitle
                    : originalTitle;
                const resolvedTitle = (smartTitle || fallbackTitle || '').trim();
                if (!resolvedTitle || resolvedTitle === originalTitle) return;
                const latest = loadSessionRow(user.tenantId, user.id, row.id);
                if (!latest || latest.title !== originalTitle) return;
                const titledAt = new Date().toISOString();
                appDb.db
                  .prepare('UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?')
                  .run(resolvedTitle, titledAt, row.id);
                nextTitle = resolvedTitle;
                if (!runEnded) {
                  const refreshed = loadSessionRow(user.tenantId, user.id, row.id);
                  if (refreshed) {
                    emit('session_updated', { session: mapSession(refreshed) });
                  }
                }
              })
              .catch(() => {
                // Non-fatal: keep existing title when auto-naming fails
              })
          : Promise.resolve();

        try {

        let selectedKbIds: string[] = [];
        try {
          selectedKbIds = JSON.parse(row.selected_kb_ids_json) as string[];
        } catch {
          selectedKbIds = [];
        }

        // Support @Bot mention inside classic project Sessions!
        const installedBots = listBotsForUser(appDb, user).filter((b) => b.installed && b.enabled);
        const mentionedBot =
          installedBots
            .sort((a, b) => b.name.length - a.name.length)
            .find((b) => content.includes(`@${b.name}`) || content.toLowerCase().includes(`@${b.slug.toLowerCase()}`)) ||
          (row.selected_expert_id ? getBotByIdOrSlug(appDb, user.tenantId, row.selected_expert_id) : null);

        const mentionedWikis = resolveMentionedWikiPages(appDb, user, content);
        const wikiContextBlock =
          mentionedWikis.length > 0
            ? '## 用户本次 @ 引用的个人 Wiki 页面（已确认口径，请优先遵循）\n' +
              mentionedWikis.map((w) => `### Wiki：${w.title}\n${w.content.slice(0, 2200)}`).join('\n\n')
            : '';

        if (row.project_id) {
          const syncedSessionAtts = syncMessageAttachmentsToProject(appDb, user, content, row.project_id, {
            sourceTitle: `会话 · ${nextTitle}`
          });
          if (syncedSessionAtts.some((s) => s.changed)) {
            emit('project_files_changed', { projectId: row.project_id });
          }
        }

        const outcome = await runtime.runSessionTurn({
          user,
          sessionId: row.id,
          projectId: row.project_id,
          selectedExpertId: row.selected_expert_id,
          selectedKbIds,
          mode: row.mode as RunMode,
          permission: row.permission as PermissionPolicy,
          modelId: row.model,
          thinkingLevel: row.thinking_level as ThinkingLevel,
          history,
          userContent: content,
          emit,
          bot: mentionedBot,
          sourceType: 'session',
          sourceTitle: `会话 · ${nextTitle}`,
          extraContextBlock: wikiContextBlock
        });

        if (outcome.errorCode === 'missing_api_key') {
          return;
        }

        let wikiNotices: WikiNoticeDTO[] = [];
        const savedMemoryByTool = outcome.toolEvents.some(
          (t) => t.toolName === 'save_personal_memory' && t.status === 'done'
        );
        const runWikiSync = runtime.isMockModelForUser(user, row.model);
        const wikiParams = {
          appDb,
          user,
          sourceType: 'chat' as const,
          sourceId: row.id,
          sourceTitle: `会话 · ${nextTitle}`,
          userText: content,
          assistantReply: outcome.content,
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
            // non-fatal
          }
        }

        const asstId = newId('msg');
        const doneAt = new Date().toISOString();
        appDb.db
          .prepare(
            `INSERT INTO chat_messages
             (id, tenant_id, user_id, session_id, role, content, thinking, model, token_stats_json, tool_events_json, wiki_notices_json, attachments_json, created_at)
             VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            asstId,
            user.tenantId,
            user.id,
            row.id,
            outcome.content,
            outcome.thinking,
            outcome.model,
            JSON.stringify(outcome.tokenStats),
            JSON.stringify(outcome.toolEvents),
            JSON.stringify(wikiNotices),
            JSON.stringify(outcome.attachments || []),
            doneAt
          );
        appDb.db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(doneAt, row.id);

        const asstMsg: MessageDTO = {
          id: asstId,
          sessionId: row.id,
          role: 'assistant',
          content: outcome.content,
          thinking: outcome.thinking || undefined,
          model: outcome.model,
          tokenStats: Object.keys(outcome.tokenStats).length ? outcome.tokenStats : undefined,
          toolEvents: outcome.toolEvents.length ? outcome.toolEvents : undefined,
          wikiNotices: wikiNotices.length ? wikiNotices : undefined,
          attachments: outcome.attachments.length ? outcome.attachments : undefined,
          createdAt: doneAt
        };
        await titleTask;
        const updatedSession = mapSession(loadSessionRow(user.tenantId, user.id, row.id)!);
        emit('done', { message: asstMsg, session: updatedSession });

        if (!savedMemoryByTool && !runWikiSync) {
          void autoExtractWikiAfterTurn(wikiParams)
            .then((notice) => {
              if (!notice) return;
              try {
                appDb.db
                  .prepare('UPDATE chat_messages SET wiki_notices_json = ? WHERE id = ?')
                  .run(JSON.stringify([notice]), asstId);
              } catch {
                // DB may be closed during shutdown
              }
            })
            .catch(() => {
              // non-fatal
            });
        }
        } finally {
          runEnded = true;
        }
      }
    });
  });

  router.post('/approvals/:approvalId/resolve', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as { decision?: string; rememberForSession?: boolean };
    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision 必须为 approved 或 rejected' });
      return;
    }
    const approval = runtime.resolveApproval(user.tenantId, user.id, req.params.approvalId, decision, {
      rememberForSession: Boolean(body.rememberForSession)
    });
    if (!approval) {
      res.status(404).json({ error: '未找到该待确认请求' });
      return;
    }
    res.json({ approval });
  });

  router.post('/clarity/:clarityId/resolve', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as ResolveClarityRequest;
    const clarity = runtime.resolveClarity(user.tenantId, user.id, req.params.clarityId, body);
    if (!clarity) {
      res.status(404).json({ error: '未找到该澄清卡片或已过期' });
      return;
    }
    res.json({ clarity });
  });

  router.post('/prompt/enhance', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Partial<EnhancePromptRequest>;
    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: '请输入需要增强的提示词' });
      return;
    }
    const result = await runtime.enhancePrompt(user, text, body.selectedKbNames || []);
    res.json(result);
  });

  // v0.7.0: Predict Next User Input (Tab ghost completion after assistant reply)
  router.post('/prompt/predict-next', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as { userText?: string; assistantText?: string };
    const result = await runtime.predictNextUserInput(
      user,
      String(body.userText || ''),
      String(body.assistantText || '')
    );
    res.json(result);
  });

  // v0.7.1: Stateless `/btw` side-question (borrows context, never pollutes conversation history)
  router.post('/btw', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as {
      question?: string;
      channelId?: string;
      sessionId?: string;
      model?: string;
    };
    const question = String(body.question || '').trim();
    if (!question) {
      res.status(400).json({ error: '请在 /btw 后输入你想顺便问的问题' });
      return;
    }

    const contextMessages: Array<{ sender: string; content: string }> = [];
    if (body.channelId) {
      const ch = appDb.db
        .prepare('SELECT id FROM chat_channels WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(body.channelId, user.tenantId, user.id) as { id: string } | undefined;
      if (ch) {
        const rows = appDb.db
          .prepare(
            `SELECT sender_name, content FROM channel_messages
             WHERE channel_id = ? AND tenant_id = ? AND user_id = ? AND parent_message_id IS NULL
             ORDER BY created_at DESC LIMIT 6`
          )
          .all(ch.id, user.tenantId, user.id) as Array<{ sender_name: string; content: string }>;
        rows.reverse();
        for (const r of rows) {
          contextMessages.push({ sender: r.sender_name || '成员', content: r.content });
        }
      }
    } else if (body.sessionId) {
      const sess = loadSessionRow(user.tenantId, user.id, body.sessionId);
      if (sess) {
        const rows = appDb.db
          .prepare(
            `SELECT role, content FROM chat_messages
             WHERE session_id = ? AND tenant_id = ? AND user_id = ?
             ORDER BY created_at DESC LIMIT 6`
          )
          .all(sess.id, user.tenantId, user.id) as Array<{ role: string; content: string }>;
        rows.reverse();
        for (const r of rows) {
          contextMessages.push({ sender: r.role === 'user' ? '用户' : 'Telo', content: r.content });
        }
      }
    }

    const result = await runtime.answerBtwQuestion(user, {
      question,
      contextMessages,
      model: body.model
    });
    res.json(result);
  });

  return router;
}
