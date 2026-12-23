import path from 'node:path';
import { Router } from 'express';
import type {
  ArtifactCategory,
  CreateWikiPageRequest,
  KbFreeModelGuideItemDTO,
  KbModelSlot,
  KbModelSlotConfigDTO,
  KbModelsConfigResponse,
  LibraryArtifactDTO,
  ProjectHandoffDTO,
  ResolveWikiConflictRequest,
  UpdateKbModelSlotRequest,
  UpdateWikiPageRequest,
  UserDTO,
  WikiConflictDTO,
  WikiConflictStatus,
  WikiGraphDTO,
  WikiGraphEdgeDTO,
  WikiNoticeDTO,
  WikiPageDetailResponse,
  WikiPageDTO,
  WikiRevisionDTO,
  WikiSourceSnapshotDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { maskApiKey, newId } from './crypto.js';
import { getUserSettings } from './settings.js';
import { scoreTextByMemoryTokens, tokenizeMemoryQuery } from './memories.js';
import { resolveProjectFileAbsPath } from './files.js';
import { autoEmbedOfficialGuideIfNeeded } from './kb.js';
import type { PiRuntimeManager } from './pi-runtime.js';

// ============================================================================
// Artifact Classification & Unified Library Index
// ============================================================================

export function classifyArtifactExt(extRaw: string): { category: ArtifactCategory; label: string } {
  const e = (extRaw || '').trim().toLowerCase().replace(/^\./, '');
  if (e === 'docx' || e === 'doc') return { category: 'doc', label: 'Word 文档' };
  if (e === 'pdf') return { category: 'doc', label: 'PDF 文档' };
  if (e === 'md' || e === 'markdown') return { category: 'doc', label: 'Markdown 文档' };
  if (e === 'txt' || e === 'rtf') return { category: 'doc', label: '纯文本文档' };
  if (e === 'xlsx' || e === 'xls' || e === 'csv' || e === 'tsv') {
    return { category: 'sheet', label: e === 'csv' || e === 'tsv' ? 'CSV 数据表' : 'Excel 表格' };
  }
  if (e === 'pptx' || e === 'ppt' || e === 'key') return { category: 'slide', label: 'PPT 演示' };
  if (
    ['html', 'htm', 'json', 'yaml', 'yml', 'xml', 'ts', 'tsx', 'js', 'jsx', 'py', 'css', 'sql', 'sh'].includes(e)
  ) {
    return {
      category: 'webcode',
      label: e === 'html' || e === 'htm' ? 'HTML 网页' : `${e.toUpperCase()} 代码/配置`
    };
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(e)) {
    return { category: 'image', label: '图片' };
  }
  return { category: 'other', label: e ? `${e.toUpperCase()} 文件` : '其他文件' };
}

interface ArtifactJoinRow {
  id: string;
  project_id: string;
  project_name: string;
  name: string;
  ext: string;
  size_bytes: number;
  updated_at: string;
  source_type: string;
  source_id: string | null;
  source_title: string;
  updater_name: string;
}

export function listLibraryArtifactsForUser(
  appDb: AppDatabase,
  user: UserDTO,
  filters?: { category?: string; sourceType?: string; projectId?: string; q?: string }
): LibraryArtifactDTO[] {
  const rows = appDb.db
    .prepare(
      `SELECT pf.id, pf.project_id, p.name AS project_name, pf.name, pf.ext, pf.size_bytes,
              pf.updated_at, pf.source_type, pf.source_id, pf.source_title, pf.updater_name
       FROM project_files pf
       JOIN projects p ON p.id = pf.project_id
       WHERE pf.tenant_id = ? AND pf.user_id = ?
       ORDER BY pf.updated_at DESC`
    )
    .all(user.tenantId, user.id) as unknown as ArtifactJoinRow[];

  const mapped: LibraryArtifactDTO[] = rows.map((r) => {
    const cls = classifyArtifactExt(r.ext);
    const srcType: LibraryArtifactDTO['sourceType'] =
      r.source_type === 'messages' || r.source_type === 'chat' ? r.source_type : 'upload';
    return {
      id: r.id,
      projectId: r.project_id,
      projectName: r.project_name,
      name: r.name,
      ext: r.ext,
      category: cls.category,
      categoryLabel: cls.label,
      sourceType: srcType,
      sourceId: r.source_id || null,
      sourceTitle: r.source_title || (srcType === 'upload' ? r.project_name : ''),
      updaterName: r.updater_name || user.displayName || user.username,
      sizeBytes: r.size_bytes,
      updatedAt: r.updated_at,
      previewUrl: `/api/projects/${encodeURIComponent(r.project_id)}/files/${encodeURIComponent(r.id)}/raw`,
      downloadUrl: `/api/projects/${encodeURIComponent(r.project_id)}/files/${encodeURIComponent(r.id)}/download`
    };
  });

  const q = (filters?.q || '').trim().toLowerCase();
  const cat = (filters?.category || 'all').trim();
  const src = (filters?.sourceType || 'all').trim();
  const pid = (filters?.projectId || '').trim();

  return mapped.filter((item) => {
    if (cat && cat !== 'all' && item.category !== cat) return false;
    if (src && src !== 'all' && src !== 'recent' && item.sourceType !== src) return false;
    if (pid && item.projectId !== pid) return false;
    if (q) {
      return (
        item.name.toLowerCase().includes(q) ||
        item.projectName.toLowerCase().includes(q) ||
        item.sourceTitle.toLowerCase().includes(q) ||
        item.updaterName.toLowerCase().includes(q)
      );
    }
    return true;
  });
}

// ============================================================================
// Personal Wiki, Source Snapshots, Conflict Management & Knowledge Graph
// ============================================================================

interface WikiPageRow {
  id: string;
  tenant_id: string;
  user_id: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  tags_json: string;
  origin: string;
  bot_id?: string | null;
  bot_name?: string;
  linked_ids_json: string;
  created_at: string;
  updated_at: string;
}

interface WikiSourceRow {
  id: string;
  page_id: string;
  source_type: string;
  source_id: string;
  source_title: string;
  user_quote: string;
  assistant_conclusion: string;
  captured_at: string;
}

interface WikiConflictRow {
  id: string;
  page_id: string;
  page_title?: string;
  field_label: string;
  old_value: string;
  suggested_value: string;
  source_type: string;
  source_id: string;
  source_title: string;
  user_quote: string;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

interface WikiRevisionRow {
  id: string;
  page_id: string;
  title: string;
  content: string;
  tags_json: string;
  note: string;
  created_at: string;
}

function parseStrArr(raw: string): string[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function makeWikiSlug(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 48) || `page-${Date.now().toString(36)}`;
}

function stripAttachmentMarkersForMemory(raw: string): string {
  return String(raw || '')
    .replace(/<!--TELO_ATT:[\s\S]*?-->\r?\n?/g, '')
    .replace(/<!--TELO_ATT:[\s\S]*$/g, '')
    .trim();
}

function isPlaceholderMemorySummary(summary: string): boolean {
  const s = (summary || '').trim();
  if (!s) return true;
  if (/^(?:核心事实与口径|最近沉淀备注|核心要点|摘要)$/u.test(s)) return true;
  if (s.includes('TELO_ATT')) return true;
  return false;
}

export function makeSummary(content: string): string {
  const lines = String(content || '')
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter(Boolean);

  const facts: string[] = [];
  for (const raw of lines) {
    if (/^#+\s*/.test(raw)) continue;
    const cleaned = stripAttachmentMarkersForMemory(
      raw
        .replace(/^[-*•]\s*/, '')
        .replace(/^来源「[^」]+」（\d{4}-\d{2}-\d{2}）[：:]\s*/, '')
        .replace(/[*`]+/g, '')
    ).trim();
    if (!cleaned || cleaned.length < 4) continue;
    if (/^(?:核心事实与口径|最近沉淀备注)$/u.test(cleaned)) continue;
    facts.push(cleaned);
    if (facts.length >= 2) break;
  }

  if (facts.length > 0) {
    return facts.join('；').slice(0, 140);
  }
  const fallback = stripAttachmentMarkersForMemory(
    String(content || '')
      .replace(/^#+\s*/gm, '')
      .replace(/^[-*•]\s*/gm, '')
      .replace(/\s+/g, ' ')
  );
  return fallback.slice(0, 140);
}

function mapWikiPageRow(appDb: AppDatabase, r: WikiPageRow): WikiPageDTO {
  const srcCount = (
    appDb.db.prepare('SELECT COUNT(*) AS c FROM wiki_sources WHERE page_id = ?').get(r.id) as { c: number }
  ).c;
  const conflictCount = (
    appDb.db
      .prepare("SELECT COUNT(*) AS c FROM wiki_conflicts WHERE page_id = ? AND status = 'pending'")
      .get(r.id) as { c: number }
  ).c;
  const revCount = (
    appDb.db.prepare('SELECT COUNT(*) AS c FROM wiki_revisions WHERE page_id = ?').get(r.id) as { c: number }
  ).c;

  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: isPlaceholderMemorySummary(r.summary) ? makeSummary(r.content) : r.summary,
    content: r.content,
    tags: parseStrArr(r.tags_json),
    origin: r.origin === 'manual' ? 'manual' : 'ai',
    botId: r.bot_id || null,
    botName: r.bot_name || null,
    sourceCount: srcCount,
    pendingConflictCount: conflictCount,
    revisionCount: revCount,
    linkedPageIds: parseStrArr(r.linked_ids_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapWikiSourceRow(appDb: AppDatabase, user: UserDTO, r: WikiSourceRow): WikiSourceSnapshotDTO {
  const sourceType: 'messages' | 'chat' = r.source_type === 'chat' ? 'chat' : 'messages';
  let exists = false;
  if (sourceType === 'messages') {
    const ch = appDb.db
      .prepare('SELECT id FROM chat_channels WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(r.source_id, user.tenantId, user.id);
    exists = Boolean(ch);
  } else {
    const sess = appDb.db
      .prepare('SELECT id FROM chat_sessions WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(r.source_id, user.tenantId, user.id);
    exists = Boolean(sess);
  }

  return {
    id: r.id,
    pageId: r.page_id,
    sourceType,
    sourceId: r.source_id,
    sourceTitle: r.source_title || (sourceType === 'messages' ? '消息对话' : '会话工作区'),
    sourceStatus: exists ? 'active' : 'deleted',
    userQuote: r.user_quote,
    assistantConclusion: r.assistant_conclusion,
    capturedAt: r.captured_at
  };
}

function mapWikiConflictRow(r: WikiConflictRow, pageTitle = ''): WikiConflictDTO {
  return {
    id: r.id,
    pageId: r.page_id,
    pageTitle: r.page_title || pageTitle,
    fieldLabel: r.field_label || '核心口径',
    oldValue: r.old_value,
    suggestedValue: r.suggested_value,
    sourceType: r.source_type === 'chat' ? 'chat' : 'messages',
    sourceId: r.source_id,
    sourceTitle: r.source_title,
    userQuote: r.user_quote,
    status: (r.status as WikiConflictStatus) || 'pending',
    createdAt: r.created_at,
    resolvedAt: r.resolved_at
  };
}

export function saveWikiRevision(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  page: { id: string; title: string; content: string; tags_json: string },
  note: string
): void {
  appDb.db
    .prepare(
      `INSERT INTO wiki_revisions (id, tenant_id, user_id, page_id, title, content, tags_json, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newId('wrev'),
      tenantId,
      userId,
      page.id,
      page.title,
      page.content,
      page.tags_json,
      note,
      new Date().toISOString()
    );
}

export function listWikiPagesForUser(
  appDb: AppDatabase,
  user: UserDTO,
  botIdFilter?: string | null
): WikiPageDTO[] {
  const rows = botIdFilter
    ? (appDb.db
        .prepare('SELECT * FROM wiki_pages WHERE tenant_id = ? AND user_id = ? AND bot_id = ? ORDER BY updated_at DESC')
        .all(user.tenantId, user.id, botIdFilter) as unknown as WikiPageRow[])
    : (appDb.db
        .prepare('SELECT * FROM wiki_pages WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC')
        .all(user.tenantId, user.id) as unknown as WikiPageRow[]);
  return rows.map((r) => mapWikiPageRow(appDb, r));
}

/**
 * Loads up to `limit` most recently updated personal memory pages (`wiki_pages`)
 * plus up to 4 job-specific experience notes belonging to `activeBotId`
 * as a concise prompt block for automatic system-prompt injection.
 * Strictly honors `memoryEnabled` and tenant/user isolation.
 */
export function loadRecentWikiMemorySummaryBlock(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  memoryEnabled: boolean,
  limit = 8,
  activeBotId?: string | null,
  queryContext?: string
): string {
  if (!memoryEnabled) return '';
  const cap = Math.max(1, Math.min(20, limit));
  const candidateRows = appDb.db
    .prepare(
      `SELECT id, title, summary, content, tags_json, linked_ids_json, bot_id, bot_name, updated_at
       FROM wiki_pages
       WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '')
       ORDER BY updated_at DESC
       LIMIT 80`
    )
    .all(tenantId, userId) as unknown as Array<{
    id: string;
    title: string;
    summary: string;
    content: string;
    tags_json: string;
    linked_ids_json?: string;
    bot_id?: string | null;
    bot_name?: string;
    updated_at: string;
  }>;

  // v0.14.0: Topic-relevance ranked recall with 1-hop linked-memory expansion (falls back cleanly to recency)
  const tokens = queryContext ? tokenizeMemoryQuery(queryContext) : [];
  let globalRows = candidateRows.slice(0, cap);
  if (tokens.length > 0 && candidateRows.length > 1) {
    const scored = candidateRows.map((r, idx) => {
      const tags = parseStrArr(r.tags_json).join(' ');
      const titleScore = scoreTextByMemoryTokens(r.title, tokens) * 3.5;
      const tagScore = scoreTextByMemoryTokens(tags, tokens) * 2.5;
      const summaryScore = scoreTextByMemoryTokens(r.summary || '', tokens) * 2.0;
      const bodyScore = scoreTextByMemoryTokens(r.content.slice(0, 1200), tokens) * 1.0;
      const rel = titleScore + tagScore + summaryScore + bodyScore;
      const recency = Math.max(0, 0.8 - idx * 0.01);
      return { row: r, rel, score: rel + recency };
    });
    scored.sort((a, b) => b.score - a.score);
    const picked: typeof candidateRows = [];
    const pickedIds = new Set<string>();
    const rowById = new Map(candidateRows.map((r) => [r.id, r]));

    // Pick top relevant hits first, then auto-pull 1-hop linked memories for high-relevance matches
    const topRelevant = scored.filter((s) => s.rel > 0).slice(0, cap);
    for (const s of topRelevant) {
      if (picked.length >= cap) break;
      if (!pickedIds.has(s.row.id)) {
        picked.push(s.row);
        pickedIds.add(s.row.id);
      }
      if (s.rel >= 3.0) {
        const linked = parseStrArr(s.row.linked_ids_json || '[]');
        for (const lid of linked) {
          if (picked.length >= cap) break;
          const neighbor = rowById.get(lid);
          if (neighbor && !pickedIds.has(neighbor.id)) {
            picked.push(neighbor);
            pickedIds.add(neighbor.id);
          }
        }
      }
    }
    // Fill remaining slots (up to min(cap, 4) when there were relevant hits, or full cap on generic greetings)
    const fillTarget = topRelevant.length > 0 ? Math.min(cap, Math.max(picked.length, 4)) : cap;
    for (const s of scored) {
      if (picked.length >= fillTarget) break;
      if (!pickedIds.has(s.row.id)) {
        picked.push(s.row);
        pickedIds.add(s.row.id);
      }
    }
    globalRows = picked;
  }

  const botRows = activeBotId
    ? (appDb.db
        .prepare(
          `SELECT id, title, summary, content, tags_json, bot_id, bot_name, updated_at
           FROM wiki_pages
           WHERE tenant_id = ? AND user_id = ? AND bot_id = ?
           ORDER BY updated_at DESC
           LIMIT 4`
        )
        .all(tenantId, userId, activeBotId) as unknown as Array<{
        id: string;
        title: string;
        summary: string;
        content: string;
        tags_json: string;
        bot_id?: string | null;
        bot_name?: string;
        updated_at: string;
      }>)
    : [];

  if (globalRows.length === 0 && botRows.length === 0) return '';

  const sections: string[] = [];
  if (globalRows.length > 0) {
    const lines = [
      '## 用户个人长期记忆页摘要（按当前话题相关性优先召回；如需完整内容可调用 search_personal_memory，用户要求忘掉或删除时调用 delete_personal_memory）'
    ];
    for (const r of globalRows) {
      const tags = parseStrArr(r.tags_json).slice(0, 4);
      const tagStr = tags.length > 0 ? ` [${tags.join(' / ')}]` : '';
      const rawSummary = isPlaceholderMemorySummary(r.summary) ? makeSummary(r.content) : r.summary;
      const plainSummary = stripMarkdownToPlain(rawSummary).slice(0, 140);
      lines.push(`- **${r.title}**${tagStr}：${plainSummary || '（已记录主题）'}`);
    }
    sections.push(lines.join('\n'));
  }

  if (botRows.length > 0) {
    const lines = [
      '## 本助手专属岗位经验笔记（跨会话/跨项目沉淀，优先遵循）'
    ];
    for (const r of botRows) {
      const tags = parseStrArr(r.tags_json).slice(0, 4);
      const tagStr = tags.length > 0 ? ` [${tags.join(' / ')}]` : '';
      const rawSummary = isPlaceholderMemorySummary(r.summary) ? makeSummary(r.content) : r.summary;
      const plainSummary = stripMarkdownToPlain(rawSummary).slice(0, 160);
      lines.push(`- **${r.title}**${tagStr}：${plainSummary || '（已记录经验）'}`);
    }
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
}

export function buildWikiGraphForUser(appDb: AppDatabase, user: UserDTO): WikiGraphDTO {
  const pages = listWikiPagesForUser(appDb, user);
  const nodes = pages.map((p) => ({
    id: p.id,
    title: p.title,
    tags: p.tags,
    origin: p.origin,
    sourceCount: p.sourceCount,
    pendingConflictCount: p.pendingConflictCount,
    updatedAt: p.updatedAt
  }));

  const edges: WikiGraphEdgeDTO[] = [];
  const seenEdge = new Set<string>();
  const addEdge = (a: string, b: string, label: string) => {
    if (a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seenEdge.has(key)) return;
    seenEdge.add(key);
    edges.push({ source: a, target: b, label });
  };

  for (let i = 0; i < pages.length; i++) {
    const a = pages[i]!;
    for (const lid of a.linkedPageIds) {
      if (pages.some((p) => p.id === lid)) {
        addEdge(a.id, lid, '主题关联');
      }
    }
    for (let j = i + 1; j < pages.length; j++) {
      const b = pages[j]!;
      // Direct content mention or [[title]] wikilink
      if (a.content.includes(`[[${b.title}]]`) || a.content.includes(b.title)) {
        addEdge(a.id, b.id, '正文引用');
        continue;
      }
      if (b.content.includes(`[[${a.title}]]`) || b.content.includes(a.title)) {
        addEdge(b.id, a.id, '正文引用');
        continue;
      }
      // Shared domain tag
      const shared = a.tags.find((t) => b.tags.includes(t));
      if (shared) {
        addEdge(a.id, b.id, `#${shared}`);
      }
    }
  }

  return { nodes, edges };
}

export function resolveMentionedWikiPages(
  appDb: AppDatabase,
  user: UserDTO,
  text: string
): WikiPageDTO[] {
  if (!text.includes('@')) return [];
  const pages = listWikiPagesForUser(appDb, user);
  if (pages.length === 0) return [];
  const matched: WikiPageDTO[] = [];
  const sorted = [...pages].sort((a, b) => b.title.length - a.title.length);
  for (const p of sorted) {
    if (text.includes(`@Wiki:${p.title}`) || text.includes(`@${p.title}`)) {
      if (!matched.some((m) => m.id === p.id)) {
        matched.push(p);
      }
    }
  }
  return matched;
}

export function stripMarkdownToPlain(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[-*_]{3,}\s*$/gm, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNonMemoryMetaPrompt(cleanUser: string): boolean {
  // Explicit user-identity / memory requests should always be considered
  if (/记住|记一下|以后按这个|我负责|我主讲|我的偏好是|我习惯|我是[^，。]{1,12}(?:老师|教授|辅导员|主任|院长)|我在[^，。]{1,12}(?:学院|大学|学校|处|系|办)/.test(cleanUser)) {
    return false;
  }
  // Skip capability queries, onboarding, test drills, and how-to meta-questions
  if (
    /^\[测试[^\]]*\]/.test(cleanUser) ||
    /(?:说明|介绍|列举|告诉我).{0,20}(?:你能|你可以|你可提供|可提供的支持|支持事项|功能清单|能力边界|可以做什么)/.test(cleanUser) ||
    /(?:你能|你会|你可以)(?:做|干|帮我做|提供)(?:什么|哪些)/.test(cleanUser) ||
    /^(?:怎么|如何|怎样)(?:绑定|使用|配置|登录|接入|设置|开启|关闭)/.test(cleanUser) ||
    /什么是\s*Telo/i.test(cleanUser)
  ) {
    return true;
  }
  return false;
}

/**
 * Automatic background personal memory extraction after substantive turns in Messages / Sessions.
 * - Honors `settings.memoryEnabled`.
 * - Skips greetings, capability inquiries, how-to questions, and generic meta-prompts.
 * - Prefers real LLM judgment & structured distillation when a live model is configured;
 *   uses a strict factual-anchor heuristic offline/in mock tests.
 * - Detects factual contradictions and opens a pending conflict instead of silently overwriting!
 */
export async function autoExtractWikiAfterTurn(params: {
  appDb: AppDatabase;
  user: UserDTO;
  sourceType: 'messages' | 'chat';
  sourceId: string;
  sourceTitle: string;
  userText: string;
  assistantReply: string;
  runtime?: PiRuntimeManager;
}): Promise<WikiNoticeDTO | null> {
  const { appDb, user, sourceType, sourceId, sourceTitle, userText, assistantReply, runtime } = params;
  const userSettings = getUserSettings(appDb, user.id);
  if (userSettings.memoryEnabled === false) return null;

  const cleanUser = stripAttachmentMarkersForMemory(userText).replace(/\s+/g, ' ').trim();
  const plainReply = stripMarkdownToPlain(assistantReply);
  if (cleanUser.length < 12) return null;

  // Skip pure greetings or simple acknowledgments
  if (/^(你好|您好|hi|hello|谢谢|好的|收到|明白|ok|在吗)[！!。.？?]*$/i.test(cleanUser)) {
    return null;
  }

  // Skip capability queries, onboarding, tests, roleplay & one-off demos
  if (
    isNonMemoryMetaPrompt(cleanUser) ||
    /\[测试\]|【测试】|测试一下|测试用|单元测试|压测|演练|假装你是|假设你是|角色扮演|扮演成|演示数据/i.test(cleanUser)
  ) {
    return null;
  }

  const now = new Date().toISOString();
  const allRows = appDb.db
    .prepare('SELECT * FROM wiki_pages WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC')
    .all(user.tenantId, user.id) as unknown as WikiPageRow[];

  // 1. Try real LLM memory gate & structured distiller when a live model is configured
  const llmInsight = runtime
    ? await runtime.extractMemoryInsight(user, {
        userText: cleanUser,
        assistantReply: plainReply,
        existingPages: allRows.slice(0, 16).map((r) => ({
          id: r.id,
          title: r.title,
          summary: isPlaceholderMemorySummary(r.summary) ? makeSummary(r.content) : r.summary,
          preview: stripMarkdownToPlain(stripAttachmentMarkersForMemory(r.content)).slice(0, 180)
        }))
      })
    : null;

  if (llmInsight && llmInsight.shouldSave === false) {
    return null;
  }

  let derivedTitle = '';
  let uniqueTags: string[] = [];
  let distilledFacts: string[] = [];
  let cleanNote = '';
  let targetRow: WikiPageRow | undefined;
  let llmConflict: { fieldLabel: string; oldValue: string; suggestedValue: string } | null = null;

  if (llmInsight && llmInsight.shouldSave && llmInsight.title && llmInsight.facts && llmInsight.facts.length > 0) {
    derivedTitle = llmInsight.title;
    uniqueTags = Array.from(new Set(llmInsight.tags && llmInsight.tags.length > 0 ? llmInsight.tags : ['个人背景']));
    distilledFacts = llmInsight.facts.map((f) => stripMarkdownToPlain(f)).filter((f) => f.length >= 4);
    cleanNote = stripMarkdownToPlain(llmInsight.note || distilledFacts[0] || '').slice(0, 140);
    if (llmInsight.matchPageId) {
      targetRow = allRows.find((r) => r.id === llmInsight.matchPageId);
    }
    if (!targetRow) {
      targetRow = allRows.find((r) => r.title === derivedTitle);
    }
    llmConflict = llmInsight.conflict || null;
  } else {
    // 2. Strict deterministic offline fallback (only fires on explicit personal facts / decisions / confirmed metrics!)
    // Skip one-off skill / script / tool operational commands so temporary workflow instructions never pollute long-term memory.
    if (
      /(?:使用\s+[a-z0-9_-]+\s+技能|read_skill_reference|run_project_script|export_office_document|不要调用|不要再分段|render_[a-z0-9_]+\.(?:cjs|mjs|js|py))/i.test(
        cleanUser
      )
    ) {
      return null;
    }
    const hasExplicitRememberIntent = /(?:记住|记一下|我的偏好|我习惯|我负责|我主讲|我是[^，。]{1,12}(?:老师|教授|辅导员|主任|院长))/.test(
      cleanUser
    );
    // When a real live LLM is configured and returned null (transient failure/timeout), do NOT dump raw truncated prompt text
    // unless the user explicitly asked to remember a personal preference/role.
    if (runtime && !runtime.isMockModelForUser(user, userSettings.defaultModel || '') && !hasExplicitRememberIntent) {
      return null;
    }
    const strictFactAnchor =
      /(?:记住|记一下|我的偏好|我习惯|我负责|我主讲|我是[^，。]{1,12}(?:老师|教授|辅导员|主任|院长)|定稿|拍板|正式实施|改为|调整为|变更为|更新为|(?:总)?(?:学分|学时|课时|占比|比重|人数|页数)[^\d]{0,8}\d+|(?:截止|提交)[^\d]{0,8}\d{1,4}[-年/.]\d{1,2})/.test(
        cleanUser
      );
    if (!strictFactAnchor) return null;

    const bookMatch = /《([^》]{2,24})》/.exec(cleanUser);
    const bracketMatch = /「([^」]{2,18})」/.exec(cleanUser);
    const tags: string[] = [];

    if (/人培|培养方案|学分|学时|毕业要求/.test(cleanUser)) {
      tags.push('培养方案');
      derivedTitle = bookMatch
        ? bookMatch[1]!.includes('培养方案')
          ? bookMatch[1]!
          : `${bookMatch[1]}培养方案口径`
        : '专业培养方案口径';
    } else if (/教案|课程|主讲|课时|教学设计|课件/.test(cleanUser)) {
      tags.push('课程教学');
      derivedTitle = bookMatch ? `《${bookMatch[1]}》课程背景` : bracketMatch ? `${bracketMatch[1]}教学口径` : '日常教学与课程背景';
    } else if (/科研|课题|申报|论文|实验|引文/.test(cleanUser)) {
      tags.push('科研课题');
      derivedTitle = bookMatch ? `《${bookMatch[1]}》科研记录` : '科研项目与评审规范';
    } else if (/评审|规范|检查|制度|报销|截止/.test(cleanUser)) {
      tags.push('制度规范');
      derivedTitle = bracketMatch ? `${bracketMatch[1]}规范` : '校内制度与评审要点';
    } else {
      tags.push('个人背景');
      derivedTitle = bookMatch
        ? `《${bookMatch[1]}》笔记`
        : bracketMatch
          ? `${bracketMatch[1]}备忘`
          : '个人工作偏好与背景';
    }
    if (/学分|学时|占比/.test(cleanUser)) tags.push('学分学时');
    if (/截止|日期|时间/.test(cleanUser)) tags.push('时间节点');

    uniqueTags = Array.from(new Set(tags));
    const factSentence = cleanUser
      .replace(/^@[\u4e00-\u9fa5A-Za-z0-9_:-]+\s*/g, '')
      .replace(/^(?:请)?(?:帮我|给我)?(?:记住|记一下|更新一下)[：:，,\s]*/u, '')
      .replace(/[，,]?(?:请)?(?:帮我)?(?:记住这条规范|记住这条|记住)[。！!]*$/u, '')
      .trim()
      .slice(0, 180);
    if (factSentence.length < 6) return null;
    distilledFacts = [factSentence];
    cleanNote = plainReply.length > 110 ? `${plainReply.slice(0, 109)}…` : plainReply;

    targetRow = allRows.find((r) => r.title === derivedTitle);
    if (!targetRow && bookMatch) {
      targetRow = allRows.find((r) => r.title.includes(bookMatch[1]!) || r.content.includes(bookMatch[1]!));
    }
  }

  if (distilledFacts.length === 0) return null;
  const primaryFact = distilledFacts[0]!;
  const conclusionSnippet = cleanNote || (plainReply.length > 140 ? `${plainReply.slice(0, 139)}…` : plainReply);

  // Helper to attach source snapshot
  const addSourceSnapshot = (pageId: string) => {
    appDb.db
      .prepare(
        `INSERT INTO wiki_sources (id, tenant_id, user_id, page_id, source_type, source_id, source_title, user_quote, assistant_conclusion, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId('wsrc'),
        user.tenantId,
        user.id,
        pageId,
        sourceType,
        sourceId,
        sourceTitle,
        cleanUser.slice(0, 320),
        conclusionSnippet,
        now
      );
  };

  // Case 1: New Memory page
  if (!targetRow) {
    const pageId = newId('wiki');
    const factBullets = distilledFacts.map((f) => `- ${f}`).join('\n');
    const noteSection = cleanNote ? `\n\n## 最近沉淀备注\n\n- 来源「${sourceTitle}」（${now.slice(0, 10)}）：${cleanNote}` : '';
    const content = `## 核心事实与口径\n\n${factBullets}${noteSection}`;
    // Auto-link to any existing page sharing a tag
    const linkedIds = allRows
      .filter((r) => parseStrArr(r.tags_json).some((t) => uniqueTags.includes(t)))
      .map((r) => r.id)
      .slice(0, 5);

    appDb.db
      .prepare(
        `INSERT INTO wiki_pages (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, linked_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?)`
      )
      .run(
        pageId,
        user.tenantId,
        user.id,
        makeWikiSlug(derivedTitle),
        derivedTitle,
        primaryFact.slice(0, 100),
        content,
        JSON.stringify(uniqueTags),
        JSON.stringify(linkedIds),
        now,
        now
      );
    addSourceSnapshot(pageId);

    return {
      kind: 'created',
      pageId,
      pageTitle: derivedTitle,
      summary: `已自动沉淀新记忆「${derivedTitle}」`
    };
  }

  // Case 2: Existing Memory page — check for factual contradiction before updating!
  const existingLines = targetRow.content
    .split('\n')
    .map((l) => l.replace(/^[-*]\s*/, '').trim())
    .filter((l) => l.length >= 6 && !l.startsWith('#'));

  let conflictDetected: { fieldLabel: string; oldValue: string; suggestedValue: string } | null = llmConflict;

  if (!conflictDetected) {
    const metricPatterns: Array<{ label: string; re: RegExp }> = [
      { label: '总学分要求', re: /(?:总)?学分[^\d]{0,8}(\d+(?:\.\d+)?)/ },
      { label: '实践/实验占比', re: /(?:实践|实验)[^\d]{0,8}(\d+(?:\.\d+)?%)/ },
      { label: '总学时/课时', re: /(?:总)?(?:学时|课时)[^\d]{0,8}(\d+(?:\.\d+)?)/ },
      { label: '截止时间', re: /(?:截止|提交)[^\d]{0,8}(\d{1,4}[-年/.]\d{1,2}(?:[-月/.]\d{1,2}日?)?)/ },
      { label: '字数/页数口径', re: /(?:页数|字数|不超过|不少于)[^\d]{0,6}(\d+(?:\.\d+)?)/ }
    ];

    for (const mp of metricPatterns) {
      const newM = mp.re.exec(primaryFact);
      if (!newM) continue;
      for (const oldLine of existingLines) {
        const oldM = mp.re.exec(oldLine);
        if (oldM && oldM[1] !== newM[1]) {
          conflictDetected = {
            fieldLabel: mp.label,
            oldValue: oldLine.slice(0, 160),
            suggestedValue: primaryFact.slice(0, 160)
          };
          break;
        }
      }
      if (conflictDetected) break;
    }

    if (!conflictDetected && /改为|调整为|变更为|更新为|不再/.test(primaryFact) && existingLines.length > 0) {
      const oldAnchor = existingLines[0]!;
      if (oldAnchor !== primaryFact) {
        conflictDetected = {
          fieldLabel: '口径变更',
          oldValue: oldAnchor.slice(0, 160),
          suggestedValue: primaryFact.slice(0, 160)
        };
      }
    }
  }

  addSourceSnapshot(targetRow.id);

  if (conflictDetected) {
    const conflictId = newId('wcf');
    appDb.db
      .prepare(
        `INSERT INTO wiki_conflicts (
          id, tenant_id, user_id, page_id, field_label, old_value, suggested_value,
          source_type, source_id, source_title, user_quote, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`
      )
      .run(
        conflictId,
        user.tenantId,
        user.id,
        targetRow.id,
        conflictDetected.fieldLabel,
        conflictDetected.oldValue,
        conflictDetected.suggestedValue,
        sourceType,
        sourceId,
        sourceTitle,
        cleanUser.slice(0, 320),
        now
      );

    return {
      kind: 'conflict',
      pageId: targetRow.id,
      pageTitle: targetRow.title,
      conflictId,
      summary: `检测到与记忆「${targetRow.title}」的「${conflictDetected.fieldLabel}」存在冲突，等待你确认`
    };
  }

  // Incremental non-conflicting update (skip exact duplicate lines)
  const freshFacts = distilledFacts.filter((f) => !targetRow!.content.includes(f));
  if (freshFacts.length === 0) {
    return null;
  }

  saveWikiRevision(appDb, user.tenantId, user.id, targetRow, `自动更新前快照（来自 ${sourceTitle}）`);
  const mergedTags = Array.from(new Set([...parseStrArr(targetRow.tags_json), ...uniqueTags]));
  const appendedLines = freshFacts.map((f) => `- ${f}（${now.slice(0, 10)}）`).join('\n');
  const nextContent = `${targetRow.content.trim()}\n${appendedLines}`;
  const nextSummary = makeSummary(nextContent) || targetRow.summary;
  appDb.db
    .prepare('UPDATE wiki_pages SET content = ?, summary = ?, tags_json = ?, updated_at = ? WHERE id = ?')
    .run(nextContent, nextSummary, JSON.stringify(mergedTags), now, targetRow.id);

  return {
    kind: 'updated',
    pageId: targetRow.id,
    pageTitle: targetRow.title,
    summary: `已后台更新记忆「${targetRow.title}」`
  };
}

// ============================================================================
// KB 3-Model Config (Embedding / Rerank / VLM) + Free Application Guide
// ============================================================================

export const FREE_KB_MODEL_RECOMMENDATIONS: KbFreeModelGuideItemDTO[] = [
  {
    slot: 'embedding',
    title: '向量检索模型（Embedding）',
    provider: '硅基流动 SiliconFlow（免费额度）',
    model: 'BAAI/bge-m3',
    baseUrl: 'https://api.siliconflow.cn/v1',
    signupUrl: 'https://cloud.siliconflow.cn/account/ak',
    freeTierNote: '注册即赠免费额度，BAAI/bge-m3 支持中英双语长文本高精度向量化，免费可用。'
  },
  {
    slot: 'rerank',
    title: '检索重排模型（Rerank）',
    provider: '硅基流动 SiliconFlow（免费额度）',
    model: 'BAAI/bge-reranker-v2-m3',
    baseUrl: 'https://api.siliconflow.cn/v1',
    signupUrl: 'https://cloud.siliconflow.cn/account/ak',
    freeTierNote: '对初筛文档片段二次精排，显著提高校内制度与论文引用的首条命中率，支持免费档。'
  },
  {
    slot: 'vlm',
    title: '视觉解析模型（VLM）',
    provider: '硅基流动 SiliconFlow / 智谱开放平台',
    model: 'Qwen/Qwen2.5-VL-7B-Instruct',
    baseUrl: 'https://api.siliconflow.cn/v1',
    signupUrl: 'https://cloud.siliconflow.cn/account/ak',
    freeTierNote: '用于解析扫描版 PDF、课件截图与复杂统计图表，新账号免费额度可直接体验。'
  }
];

export const FREE_KB_MODEL_GUIDE_MD = `# 免费配置资料库语义检索与视觉解析模型指南

> 即使**暂不配置任何模型 API Key**，Telo 内置的本地文档切块、关键词检索以及个人 Wiki 与知识图谱依然开箱可用。
> 当你需要对**扫描版 PDF、图表课件**做图文解析，或在大体量知识库中开启**高精度语义向量检索与重排**时，只需按下方 3 步免费申请并填入即可。

## 推荐免费方案：硅基流动（SiliconFlow）一站式免费模型

同一个 API Key 即可同时驱动 **向量模型（Embedding）+ 重排模型（Rerank）+ 视觉解析模型（VLM）** 三类能力：

1. **打开申请页并登录**：前往 [硅基流动 API 密钥控制台](https://cloud.siliconflow.cn/account/ak)（支持手机号注册登录，新用户自带免费体验额度）。
2. **新建 API Key**：点击页面右上角「新建 API 密钥」，填写备注（例如 \`Telo 资料库\`），复制生成的 \`sk-...\` 密钥。
3. **回填到 Telo 设置**：打开左下角 **「设置 → 资料库检索模型」**，在下方三个槽位一键点「填入免费推荐」，粘贴你的 API Key 并点「保存与检测」即可生效：

| 槽位 | 推荐模型名称 | 接口地址（Base URL） | 作用说明 |
| :--- | :--- | :--- | :--- |
| **向量模型（Embedding）** | \`BAAI/bge-m3\` | \`https://api.siliconflow.cn/v1\` | 将 PDF/Word/Markdown 转为语义向量，支持“同义不同词”精准召回 |
| **重排模型（Rerank）** | \`BAAI/bge-reranker-v2-m3\` | \`https://api.siliconflow.cn/v1\` | 对召回片段按相关度二次精排，减少答非所问 |
| **视觉解析模型（VLM）** | \`Qwen/Qwen2.5-VL-7B-Instruct\` | \`https://api.siliconflow.cn/v1\` | 识别扫描 PDF、课堂板书照片与论文图表 |

## 本机 / 校内算力盒子零费用方案（无需外网）

如果你的电脑或学校机房运行了 **Ollama** 或校内算力盒子，也可将接口地址填为 \`http://127.0.0.1:11434/v1\`（密钥留空），分别选择 \`bge-m3\` / \`qwen2.5vl\` 实现完全离线免费检索。
`;

interface KbModelConfigRow {
  slot: string;
  enabled: number;
  provider_name: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  updated_at: string;
}

const VALID_SLOTS: KbModelSlot[] = ['embedding', 'rerank', 'vlm'];

export function getKbModelsConfigForUser(appDb: AppDatabase, user: UserDTO): KbModelsConfigResponse {
  const rows = appDb.db
    .prepare('SELECT * FROM kb_model_configs WHERE tenant_id = ? AND user_id = ?')
    .all(user.tenantId, user.id) as unknown as KbModelConfigRow[];
  const bySlot = new Map(rows.map((r) => [r.slot, r]));

  const slots = {} as Record<KbModelSlot, KbModelSlotConfigDTO>;
  for (const slot of VALID_SLOTS) {
    const r = bySlot.get(slot);
    const rawKey = r?.api_key_enc ? safeDecrypt(appDb, r.api_key_enc) : '';
    const rec = FREE_KB_MODEL_RECOMMENDATIONS.find((x) => x.slot === slot)!;
    slots[slot] = {
      slot,
      enabled: Boolean(r?.enabled),
      providerName: r?.provider_name || rec.provider,
      baseUrl: r?.base_url || rec.baseUrl,
      model: r?.model || rec.model,
      hasApiKey: rawKey.length > 0,
      apiKeyMasked: rawKey ? maskApiKey(rawKey) : '',
      updatedAt: r?.updated_at || ''
    };
  }

  return {
    slots,
    freeRecommendations: FREE_KB_MODEL_RECOMMENDATIONS,
    guideMarkdown: FREE_KB_MODEL_GUIDE_MD
  };
}

function safeDecrypt(appDb: AppDatabase, enc: string): string {
  try {
    return appDb.secretBox.decrypt(enc);
  } catch {
    return '';
  }
}

async function syncModelToExternalEngineIfConfigured(
  appDb: AppDatabase,
  tenantId: string,
  slot: KbModelSlot,
  cfg: { baseUrl: string; model: string; apiKey: string; providerName: string }
): Promise<string | null> {
  const eng = appDb.db
    .prepare('SELECT base_url, api_key_enc FROM kb_engine_configs WHERE tenant_id = ?')
    .get(tenantId) as { base_url: string; api_key_enc: string } | undefined;
  if (!eng?.base_url || !eng?.api_key_enc) return null;
  const engKey = safeDecrypt(appDb, eng.api_key_enc);
  if (!engKey) return null;

  const typeMap: Record<KbModelSlot, string> = {
    embedding: 'Embedding',
    rerank: 'Rerank',
    vlm: 'VLLM'
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(`${eng.base_url.replace(/\/+$/, '')}/api/v1/models`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': engKey
      },
      body: JSON.stringify({
        name: cfg.model,
        type: typeMap[slot],
        source: /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(cfg.baseUrl) ? 'local' : 'remote',
        description: `Telo ${cfg.providerName}`,
        parameters: {
          base_url: cfg.baseUrl,
          api_key: cfg.apiKey
        }
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (resp.ok) return '已同步下发至底层文档解析引擎';
  } catch {
    // Non-fatal: local config is persisted regardless of external engine reachability
  }
  return null;
}

// ============================================================================
// Express Router
// ============================================================================

export function createLibraryRouter(appDb: AppDatabase): Router {
  const router = Router();

  // ---- Artifacts Unified Index ----
  router.get('/library/artifacts', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const artifacts = listLibraryArtifactsForUser(appDb, user, {
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      sourceType: typeof req.query.sourceType === 'string' ? req.query.sourceType : undefined,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined
    });
    res.json({ artifacts });
  });

  router.post('/library/artifacts/:fileId/reveal', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare(
        `SELECT pf.id, pf.project_id, pf.name, pf.storage_rel_path, pf.source_type, pf.source_id, p.name AS project_name
         FROM project_files pf
         JOIN projects p ON p.id = pf.project_id
         WHERE pf.id = ? AND pf.tenant_id = ? AND pf.user_id = ?`
      )
      .get(req.params.fileId, user.tenantId, user.id) as
      | {
          id: string;
          project_id: string;
          name: string;
          storage_rel_path: string;
          source_type: string;
          source_id: string | null;
          project_name: string;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: '未找到该产物文件' });
      return;
    }

    const absPath =
      resolveProjectFileAbsPath(appDb, {
        tenant_id: user.tenantId,
        project_id: row.project_id,
        name: row.name,
        storage_rel_path: row.storage_rel_path
      }) || path.resolve(appDb.uploadsDir, row.storage_rel_path);
    const folderPath = path.dirname(absPath);
    res.json({
      ok: true,
      mode: process.env.TELO_RUNTIME_TARGET === 'desktop' ? 'desktop' : 'web',
      projectId: row.project_id,
      projectName: row.project_name,
      fileName: row.name,
      sourceType: row.source_type,
      sourceId: row.source_id,
      absPath,
      folderPath
    });
  });

  // ---- Project Handoff (per-project working handoff separate from Personal Wiki) ----
  router.get('/projects/:projectId/handoff', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = appDb.db
      .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.projectId, user.tenantId, user.id) as { id: string; name: string } | undefined;
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const row = appDb.db
      .prepare('SELECT content, updated_at FROM project_handoffs WHERE project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(proj.id, user.tenantId, user.id) as { content: string; updated_at: string } | undefined;

    const handoff: ProjectHandoffDTO = {
      projectId: proj.id,
      projectName: proj.name,
      content:
        row?.content ??
        `# ${proj.name} · 项目交接（Handoff）\n\n## 当前进度\n- 尚未登记阶段进度\n\n## 已确认决定\n- （待补充）\n\n## 下一步与阻塞\n- （待补充）\n`,
      updatedAt: row?.updated_at || new Date().toISOString()
    };
    res.json({ handoff });
  });

  router.put('/projects/:projectId/handoff', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = appDb.db
      .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.projectId, user.tenantId, user.id) as { id: string; name: string } | undefined;
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const content = String((req.body as { content?: string })?.content || '').slice(0, 20000);
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO project_handoffs (project_id, tenant_id, user_id, content, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
      )
      .run(proj.id, user.tenantId, user.id, content, now);
    res.json({
      handoff: {
        projectId: proj.id,
        projectName: proj.name,
        content,
        updatedAt: now
      } satisfies ProjectHandoffDTO
    });
  });

  // ---- Personal Wiki & Knowledge Graph & Conflicts & Revisions ----
  router.get('/wiki/pages', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const botIdFilter = typeof req.query.botId === 'string' && req.query.botId.trim() ? req.query.botId.trim() : null;
    const pages = listWikiPagesForUser(appDb, user, botIdFilter);
    const pendingConflicts = (
      appDb.db
        .prepare(
          `SELECT wc.*, wp.title AS page_title
           FROM wiki_conflicts wc
           JOIN wiki_pages wp ON wp.id = wc.page_id
           WHERE wc.tenant_id = ? AND wc.user_id = ? AND wc.status = 'pending'
           ORDER BY wc.created_at DESC`
        )
        .all(user.tenantId, user.id) as unknown as WikiConflictRow[]
    ).map((r) => mapWikiConflictRow(r));
    res.json({ pages, pendingConflicts });
  });

  router.get('/wiki/graph', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({ graph: buildWikiGraphForUser(appDb, user) });
  });

  router.get('/wiki/conflicts', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        `SELECT wc.*, wp.title AS page_title
         FROM wiki_conflicts wc
         JOIN wiki_pages wp ON wp.id = wc.page_id
         WHERE wc.tenant_id = ? AND wc.user_id = ?
         ORDER BY CASE WHEN wc.status = 'pending' THEN 0 ELSE 1 END, wc.created_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as WikiConflictRow[];
    res.json({ conflicts: rows.map((r) => mapWikiConflictRow(r)) });
  });

  router.get('/wiki/pages/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as unknown as WikiPageRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该个人 Wiki 页面' });
      return;
    }
    const sources = (
      appDb.db
        .prepare('SELECT * FROM wiki_sources WHERE page_id = ? AND user_id = ? ORDER BY captured_at DESC')
        .all(row.id, user.id) as unknown as WikiSourceRow[]
    ).map((s) => mapWikiSourceRow(appDb, user, s));

    const conflicts = (
      appDb.db
        .prepare('SELECT * FROM wiki_conflicts WHERE page_id = ? AND user_id = ? ORDER BY created_at DESC')
        .all(row.id, user.id) as unknown as WikiConflictRow[]
    ).map((c) => mapWikiConflictRow(c, row.title));

    const revisions: WikiRevisionDTO[] = (
      appDb.db
        .prepare('SELECT * FROM wiki_revisions WHERE page_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 30')
        .all(row.id, user.id) as unknown as WikiRevisionRow[]
    ).map((rev) => ({
      id: rev.id,
      pageId: rev.page_id,
      title: rev.title,
      content: rev.content,
      tags: parseStrArr(rev.tags_json),
      note: rev.note,
      createdAt: rev.created_at
    }));

    const detail: WikiPageDetailResponse = {
      page: mapWikiPageRow(appDb, row),
      sources,
      conflicts,
      revisions
    };
    res.json(detail);
  });

  router.post('/wiki/pages', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as CreateWikiPageRequest;
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    if (!title) {
      res.status(400).json({ error: '请填写 Wiki 页面标题' });
      return;
    }
    const id = newId('wiki');
    const now = new Date().toISOString();
    const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    const summary = String(body.summary || '').trim() || makeSummary(content || title);
    const botId = body.botId ? String(body.botId).trim() : null;
    let botName = body.botName ? String(body.botName).trim() : '';
    if (botId && !botName) {
      const bRow = appDb.db
        .prepare('SELECT name FROM bots WHERE id = ? AND tenant_id = ?')
        .get(botId, user.tenantId) as { name: string } | undefined;
      botName = bRow?.name || '';
    }

    appDb.db
      .prepare(
        `INSERT INTO wiki_pages (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, bot_id, bot_name, linked_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, '[]', ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        makeWikiSlug(title),
        title.slice(0, 80),
        summary,
        content,
        JSON.stringify(tags),
        botId,
        botName,
        now,
        now
      );

    const created = appDb.db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(id) as unknown as WikiPageRow;
    res.status(201).json({ page: mapWikiPageRow(appDb, created) });
  });

  router.patch('/wiki/pages/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as unknown as WikiPageRow | undefined;
    if (!existing) {
      res.status(404).json({ error: '未找到该 Wiki 页面' });
      return;
    }
    const body = (req.body || {}) as UpdateWikiPageRequest;
    const nextTitle = body.title !== undefined ? String(body.title).trim().slice(0, 80) || existing.title : existing.title;
    const nextContent = body.content !== undefined ? String(body.content) : existing.content;
    const nextTags =
      body.tags !== undefined
        ? JSON.stringify(Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : [])
        : existing.tags_json;
    const nextSummary = body.summary !== undefined ? String(body.summary).trim() : makeSummary(nextContent);
    const now = new Date().toISOString();

    if (nextContent !== existing.content || nextTitle !== existing.title) {
      saveWikiRevision(appDb, user.tenantId, user.id, existing, body.note || '手动编辑前快照');
    }

    appDb.db
      .prepare('UPDATE wiki_pages SET title = ?, summary = ?, content = ?, tags_json = ?, updated_at = ? WHERE id = ?')
      .run(nextTitle, nextSummary, nextContent, nextTags, now, existing.id);

    const updated = appDb.db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(existing.id) as unknown as WikiPageRow;
    res.json({ page: mapWikiPageRow(appDb, updated) });
  });

  router.delete('/wiki/pages/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT id FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该 Wiki 页面' });
      return;
    }
    appDb.db.prepare('DELETE FROM wiki_sources WHERE page_id = ? AND user_id = ?').run(req.params.id, user.id);
    appDb.db.prepare('DELETE FROM wiki_conflicts WHERE page_id = ? AND user_id = ?').run(req.params.id, user.id);
    appDb.db.prepare('DELETE FROM wiki_revisions WHERE page_id = ? AND user_id = ?').run(req.params.id, user.id);
    appDb.db.prepare('DELETE FROM wiki_pages WHERE id = ? AND user_id = ?').run(req.params.id, user.id);
    res.json({ ok: true });
  });

  router.delete('/wiki/pages/:id/sources/:sourceId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    appDb.db
      .prepare('DELETE FROM wiki_sources WHERE id = ? AND page_id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.sourceId, req.params.id, user.tenantId, user.id);
    res.json({ ok: true });
  });

  router.post('/wiki/pages/:id/revisions/:revId/restore', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const page = appDb.db
      .prepare('SELECT * FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as unknown as WikiPageRow | undefined;
    const rev = appDb.db
      .prepare('SELECT * FROM wiki_revisions WHERE id = ? AND page_id = ? AND user_id = ?')
      .get(req.params.revId, req.params.id, user.id) as unknown as WikiRevisionRow | undefined;
    if (!page || !rev) {
      res.status(404).json({ error: '未找到目标页面或历史版本' });
      return;
    }
    saveWikiRevision(appDb, user.tenantId, user.id, page, '恢复历史版本前自动备份');
    const now = new Date().toISOString();
    appDb.db
      .prepare('UPDATE wiki_pages SET title = ?, summary = ?, content = ?, tags_json = ?, updated_at = ? WHERE id = ?')
      .run(rev.title, makeSummary(rev.content), rev.content, rev.tags_json, now, page.id);
    const updated = appDb.db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(page.id) as unknown as WikiPageRow;
    res.json({ page: mapWikiPageRow(appDb, updated) });
  });

  router.get('/wiki/pages/:id/export', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as unknown as WikiPageRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该 Wiki 页面' });
      return;
    }
    const sources = appDb.db
      .prepare('SELECT * FROM wiki_sources WHERE page_id = ? AND user_id = ? ORDER BY captured_at DESC')
      .all(row.id, user.id) as unknown as WikiSourceRow[];
    const tags = parseStrArr(row.tags_json);
    const md = [
      `# ${row.title}`,
      '',
      `> 标签：${tags.length ? tags.map((t) => `#${t}`).join(' ') : '未分类'} ｜ 更新时间：${row.updated_at.slice(0, 16).replace('T', ' ')}`,
      '',
      row.content,
      '',
      sources.length > 0 ? '## 来源对话摘录' : '',
      ...sources.map((s) => `- **${s.source_title}**（${s.captured_at.slice(0, 10)}）：${s.user_quote}`)
    ]
      .filter((x) => x !== undefined)
      .join('\n');

    const safeFile = `${row.title.replace(/[<>:"/\\|?*]/g, '_')}.md`;
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeFile)}`);
    res.send(md);
  });

  router.post('/wiki/conflicts/:id/resolve', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const conflict = appDb.db
      .prepare('SELECT * FROM wiki_conflicts WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as unknown as WikiConflictRow | undefined;
    if (!conflict) {
      res.status(404).json({ error: '未找到该冲突记录' });
      return;
    }
    const page = appDb.db
      .prepare('SELECT * FROM wiki_pages WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(conflict.page_id, user.tenantId, user.id) as unknown as WikiPageRow | undefined;
    if (!page) {
      res.status(404).json({ error: '关联 Wiki 页面不存在' });
      return;
    }

    const body = (req.body || {}) as ResolveWikiConflictRequest;
    const action = body.action;
    if (!['keep', 'replace', 'merge', 'outdated'].includes(action)) {
      res.status(400).json({ error: '无效的冲突处理动作' });
      return;
    }

    const now = new Date().toISOString();
    let nextContent = page.content;
    let nextStatus: WikiConflictStatus = 'kept';

    if (action === 'keep') {
      nextStatus = 'kept';
    } else {
      saveWikiRevision(appDb, user.tenantId, user.id, page, `冲突处理前快照（${conflict.field_label}）`);
      if (action === 'replace') {
        nextStatus = 'replaced';
        if (conflict.old_value && nextContent.includes(conflict.old_value)) {
          nextContent = nextContent.replace(conflict.old_value, conflict.suggested_value);
        } else {
          nextContent = `${nextContent.trim()}\n- [已替换口径] ${conflict.suggested_value}`;
        }
      } else if (action === 'merge') {
        nextStatus = 'merged';
        const custom = String(body.mergedContent || '').trim();
        nextContent = custom
          ? custom
          : `${nextContent.trim()}\n- [合并补充 · ${now.slice(0, 10)}] ${conflict.suggested_value}`;
      } else if (action === 'outdated') {
        nextStatus = 'outdated';
        if (conflict.old_value && nextContent.includes(conflict.old_value)) {
          nextContent = nextContent.replace(
            conflict.old_value,
            `~~${conflict.old_value}~~（已标记过时）\n- ${conflict.suggested_value}（最新确认 · ${now.slice(0, 10)}）`
          );
        } else {
          nextContent = `${nextContent.trim()}\n- ~~${conflict.old_value}~~（已过时）\n- ${conflict.suggested_value}（最新确认）`;
        }
      }

      appDb.db
        .prepare('UPDATE wiki_pages SET content = ?, summary = ?, updated_at = ? WHERE id = ?')
        .run(nextContent, makeSummary(nextContent), now, page.id);
    }

    appDb.db
      .prepare('UPDATE wiki_conflicts SET status = ?, resolved_at = ? WHERE id = ?')
      .run(nextStatus, now, conflict.id);

    const updatedPage = appDb.db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(page.id) as unknown as WikiPageRow;
    const updatedConflict = appDb.db
      .prepare('SELECT * FROM wiki_conflicts WHERE id = ?')
      .get(conflict.id) as unknown as WikiConflictRow;

    res.json({
      page: mapWikiPageRow(appDb, updatedPage),
      conflict: mapWikiConflictRow(updatedConflict, updatedPage.title)
    });
  });

  // ---- KB 3-Model Config (Embedding / Rerank / VLM) ----
  router.get('/knowledge-bases/models', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json(getKbModelsConfigForUser(appDb, user));
  });

  router.patch('/knowledge-bases/models', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as UpdateKbModelSlotRequest;
    const slot = body.slot;
    if (!VALID_SLOTS.includes(slot)) {
      res.status(400).json({ error: '模型槽位必须为 embedding / rerank / vlm' });
      return;
    }

    const existing = appDb.db
      .prepare('SELECT * FROM kb_model_configs WHERE tenant_id = ? AND user_id = ? AND slot = ?')
      .get(user.tenantId, user.id, slot) as unknown as KbModelConfigRow | undefined;

    const rec = FREE_KB_MODEL_RECOMMENDATIONS.find((x) => x.slot === slot)!;
    const providerName = body.providerName !== undefined ? String(body.providerName).trim() : existing?.provider_name || rec.provider;
    const baseUrl = body.baseUrl !== undefined ? String(body.baseUrl).trim().replace(/\/+$/, '') : existing?.base_url || rec.baseUrl;
    const model = body.model !== undefined ? String(body.model).trim() : existing?.model || rec.model;
    const nextKeyRaw =
      body.apiKey !== undefined
        ? body.apiKey.trim()
        : existing?.api_key_enc
          ? safeDecrypt(appDb, existing.api_key_enc)
          : '';
    const apiKeyEnc = nextKeyRaw ? appDb.secretBox.encrypt(nextKeyRaw) : '';
    const isLocalOrLanBox =
      /^https?:\/\/(127\.0\.0\.1|localhost|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|[^/]+\.local|host\.docker\.internal)(?::\d+)?(?:\/|$)/i.test(
        baseUrl
      );
    const enabled =
      body.enabled !== undefined
        ? body.enabled
          ? 1
          : 0
        : nextKeyRaw || isLocalOrLanBox
          ? 1
          : 0;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO kb_model_configs (tenant_id, user_id, slot, enabled, provider_name, base_url, model, api_key_enc, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id, slot)
         DO UPDATE SET enabled = excluded.enabled, provider_name = excluded.provider_name, base_url = excluded.base_url,
                       model = excluded.model, api_key_enc = excluded.api_key_enc, updated_at = excluded.updated_at`
      )
      .run(user.tenantId, user.id, slot, enabled, providerName, baseUrl, model, apiKeyEnc, now);

    let syncNote: string | null = null;
    if (enabled && baseUrl && model) {
      if (user.role === 'admin') {
        syncNote = await syncModelToExternalEngineIfConfigured(appDb, user.tenantId, slot, {
          baseUrl,
          model,
          apiKey: nextKeyRaw,
          providerName
        });
      }
      if (slot === 'embedding') {
        void autoEmbedOfficialGuideIfNeeded(appDb, user);
      }
    }

    const config = getKbModelsConfigForUser(appDb, user);
    res.json({ ...config, syncNote });
  });

  router.post('/knowledge-bases/models/:slot/test', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const slot = req.params.slot as KbModelSlot;
    if (!VALID_SLOTS.includes(slot)) {
      res.status(400).json({ error: '无效的模型槽位' });
      return;
    }
    const row = appDb.db
      .prepare('SELECT * FROM kb_model_configs WHERE tenant_id = ? AND user_id = ? AND slot = ?')
      .get(user.tenantId, user.id, slot) as unknown as KbModelConfigRow | undefined;
    const baseUrl = (row?.base_url || '').trim();
    const model = (row?.model || '').trim();
    const apiKey = row?.api_key_enc ? safeDecrypt(appDb, row.api_key_enc) : '';

    if (!baseUrl || !model) {
      res.json({ ok: false, latencyMs: 0, message: '请先填写接口地址与模型名称并保存' });
      return;
    }
    const isLocal =
      /^https?:\/\/(127\.0\.0\.1|localhost|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|[^/]+\.local|host\.docker\.internal)(?::\d+)?(?:\/|$)/i.test(
        baseUrl
      ) || baseUrl.startsWith('mock://');
    if (!apiKey && !isLocal) {
      res.json({ ok: false, latencyMs: 0, message: '尚未填写 API Key，可点击免费指南申请后回填' });
      return;
    }
    if (baseUrl.startsWith('mock://')) {
      res.json({ ok: true, latencyMs: 12, message: `演示模型「${model}」检测通过` });
      return;
    }

    const t0 = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const testUrl = `${baseUrl.replace(/\/+$/, '')}/models`;
      const resp = await fetch(testUrl, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: controller.signal
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      if (resp.ok) {
        res.json({ ok: true, latencyMs, message: `连接成功（${latencyMs}ms），模型「${model}」已就绪` });
      } else {
        res.json({ ok: false, latencyMs, message: `服务端返回 HTTP ${resp.status}，请核对 API Key 或接口地址` });
      }
    } catch (err) {
      res.json({
        ok: false,
        latencyMs: Date.now() - t0,
        message: `无法连接接口：${err instanceof Error ? err.message : '网络超时'}`
      });
    }
  });

  return router;
}
