import { Router } from 'express';
import type { MemoriesResponse, MemoryItemDTO } from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { newId } from './crypto.js';
import { getUserSettings } from './settings.js';

interface MemoryRow {
  id: string;
  tenant_id: string;
  user_id: string;
  content: string;
  kind: string;
  source_session_id: string | null;
  created_at: string;
  updated_at: string;
}

function mapMemoryRow(row: MemoryRow): MemoryItemDTO {
  return {
    id: row.id,
    content: row.content,
    kind: row.kind === 'implicit' ? 'implicit' : 'explicit',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createMemoryForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  content: string,
  kind: 'explicit' | 'implicit',
  sourceSessionId: string | null = null
): MemoryItemDTO | null {
  const clean = content.trim().slice(0, 300);
  if (!clean) return null;

  // Deduplicate exact match
  const existing = appDb.db
    .prepare('SELECT * FROM user_memories WHERE tenant_id = ? AND user_id = ? AND content = ? AND kind = ? LIMIT 1')
    .get(tenantId, userId, clean, kind) as unknown as MemoryRow | undefined;
  if (existing) {
    return mapMemoryRow(existing);
  }

  const id = newId('mem');
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `INSERT INTO user_memories (id, tenant_id, user_id, content, kind, source_session_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, tenantId, userId, clean, kind, sourceSessionId, now, now);

  // Cap silent implicit memories at 30 most recent rows
  if (kind === 'implicit') {
    appDb.db
      .prepare(
        `DELETE FROM user_memories
         WHERE tenant_id = ? AND user_id = ? AND kind = 'implicit'
         AND id NOT IN (
           SELECT id FROM user_memories
           WHERE tenant_id = ? AND user_id = ? AND kind = 'implicit'
           ORDER BY updated_at DESC LIMIT 30
         )`
      )
      .run(tenantId, userId, tenantId, userId);
  }

  const created = appDb.db.prepare('SELECT * FROM user_memories WHERE id = ?').get(id) as unknown as MemoryRow;
  return mapMemoryRow(created);
}

const TRANSIENT_MEMORY_NOISE_RE =
  /\[测试\]|【测试】|测试一下|测试用|单元测试|压测|演练|假装你是|假设你是|角色扮演|扮演成|cosplay|示例\s*demo/i;

export function tokenizeMemoryQuery(raw: string): string[] {
  const clean = (raw || '').toLowerCase().trim();
  if (!clean) return [];
  const tokens = new Set<string>();
  // Alphanumeric words >= 2 chars
  const latin = clean.match(/[a-z0-9_.-]{2,}/g) || [];
  for (const w of latin) tokens.add(w);
  // CJK segments -> whole segment + sliding 2-gram & 3-gram for accurate Chinese topic matching
  const cjkSegs = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const seg of cjkSegs) {
    if (seg.length <= 6) tokens.add(seg);
    const maxLen = Math.min(seg.length, 24);
    for (let i = 0; i <= maxLen - 2; i += 1) {
      tokens.add(seg.slice(i, i + 2));
      if (i + 3 <= maxLen) tokens.add(seg.slice(i, i + 3));
    }
  }
  return Array.from(tokens).slice(0, 64);
}

export function scoreTextByMemoryTokens(text: string, tokens: string[]): number {
  if (!text || tokens.length === 0) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  let hits = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) {
      hits += 1;
      score += tok.length >= 3 ? 2.4 : 1.1;
    }
  }
  return hits > 0 ? score : 0;
}

export function loadMemoryPromptBlock(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  memoryEnabled: boolean,
  queryContext?: string
): string {
  if (!memoryEnabled) return '';

  const rows = appDb.db
    .prepare(
      `SELECT * FROM user_memories
       WHERE tenant_id = ? AND user_id = ?
       ORDER BY CASE WHEN kind = 'explicit' THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 100`
    )
    .all(tenantId, userId) as unknown as MemoryRow[];

  if (rows.length === 0) return '';

  const tokens = queryContext ? tokenizeMemoryQuery(queryContext) : [];
  const rankRows = (list: MemoryRow[], cap: number): MemoryRow[] => {
    if (tokens.length === 0 || list.length <= cap) return list.slice(0, cap);
    const scored = list.map((row, idx) => {
      const rel = scoreTextByMemoryTokens(row.content, tokens);
      // Small recency tie-breaker (list is already sorted newest-first)
      const recencyBonus = Math.max(0, 0.5 - idx * 0.01);
      return { row, score: rel + recencyBonus, rel };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, cap).map((s) => s.row);
  };

  const explicit = rankRows(
    rows.filter((r) => r.kind === 'explicit'),
    12
  );
  const implicit = rankRows(
    rows.filter((r) => r.kind === 'implicit'),
    6
  );

  const lines: string[] = ['## 用户个人长期记忆（仅用于个性化配合当前用户）'];
  if (explicit.length > 0) {
    lines.push('用户主动要求记住的内容：');
    explicit.forEach((m) => lines.push(`- ${m.content}`));
  }
  if (implicit.length > 0) {
    lines.push('与当前话题相关的背景偏好：');
    implicit.forEach((m) => lines.push(`- ${m.content}`));
  }
  return lines.join('\n');
}

export function extractMemoriesFromTurn(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  sessionId: string,
  userContent: string,
  memoryEnabled: boolean
): MemoryItemDTO[] {
  if (!memoryEnabled) return [];
  const text = userContent.trim();
  if (!text) return [];
  if (TRANSIENT_MEMORY_NOISE_RE.test(text)) return [];

  const saved: MemoryItemDTO[] = [];

  // 1. Explicit memory request ("请记住：..." / "帮我记住..." / "以后记住...")
  const explicitMatch = text.match(/(?:请)?(?:帮我|以后|长期)?记住[：:，,\s]+([^\n。！？!?]{3,160})/);
  if (explicitMatch && explicitMatch[1]) {
    const item = createMemoryForUser(appDb, tenantId, userId, explicitMatch[1].trim(), 'explicit', sessionId);
    if (item) saved.push(item);
    return saved;
  }

  // 2. Background implicit profile cues (never displayed in explicit UI list)
  const roleCue = text.match(/我是([^\n，。！？!?]{2,26}(?:老师|教授|副教授|讲师|主任|书记|辅导员|班主任|研究生|本科生|同学))/);
  if (roleCue && roleCue[0]) {
    const item = createMemoryForUser(appDb, tenantId, userId, roleCue[0].trim(), 'implicit', sessionId);
    if (item) saved.push(item);
  }
  const courseCue = text.match(/我(?:主讲|负责|教|带)(?:的课程是)?(《[^》]{1,30}》)/);
  if (courseCue && courseCue[0]) {
    const item = createMemoryForUser(appDb, tenantId, userId, courseCue[0].trim(), 'implicit', sessionId);
    if (item) saved.push(item);
  }

  return saved;
}

export function createMemoriesRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/memories', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const settings = getUserSettings(appDb, user.id);
    const explicitRows = appDb.db
      .prepare(
        `SELECT * FROM user_memories
         WHERE tenant_id = ? AND user_id = ? AND kind = 'explicit'
         ORDER BY updated_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as MemoryRow[];

    const implicitCountRow = appDb.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM user_memories
         WHERE tenant_id = ? AND user_id = ? AND kind = 'implicit'`
      )
      .get(user.tenantId, user.id) as unknown as { cnt: number };

    const payload: MemoriesResponse = {
      enabled: Boolean(settings.memoryEnabled),
      explicitMemories: explicitRows.map(mapMemoryRow),
      implicitCount: Number(implicitCountRow?.cnt ?? 0)
    };
    res.json(payload);
  });

  router.post('/memories', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const content = String((req.body as { content?: string })?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: '请输入需要记住的内容' });
      return;
    }
    const created = createMemoryForUser(appDb, user.tenantId, user.id, content, 'explicit', null);
    if (!created) {
      res.status(400).json({ error: '记忆内容无效' });
      return;
    }
    res.status(201).json({ memory: created });
  });

  router.delete('/memories', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const memInfo = appDb.db
      .prepare('DELETE FROM user_memories WHERE tenant_id = ? AND user_id = ?')
      .run(user.tenantId, user.id);
    // Also clear global auto-extracted personal memory entries (preserving bot-scoped specialist experience notes)
    const globalPages = appDb.db
      .prepare(
        `SELECT id FROM wiki_pages WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '')`
      )
      .all(user.tenantId, user.id) as Array<{ id: string }>;
    for (const pg of globalPages) {
      appDb.db.prepare('DELETE FROM wiki_sources WHERE page_id = ? AND tenant_id = ?').run(pg.id, user.tenantId);
      appDb.db.prepare('DELETE FROM wiki_conflicts WHERE page_id = ? AND tenant_id = ?').run(pg.id, user.tenantId);
      appDb.db.prepare('DELETE FROM wiki_revisions WHERE page_id = ? AND tenant_id = ?').run(pg.id, user.tenantId);
      appDb.db.prepare('DELETE FROM wiki_pages WHERE id = ? AND tenant_id = ?').run(pg.id, user.tenantId);
    }
    res.json({
      ok: true,
      clearedCount: Number(memInfo.changes || 0) + globalPages.length
    });
  });

  router.delete('/memories/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const info = appDb.db
      .prepare('DELETE FROM user_memories WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.id, user.tenantId, user.id);
    if (!info.changes) {
      res.status(404).json({ error: '未找到该记忆条目' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
