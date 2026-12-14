import fs from 'node:fs';
import type { ProjectFileDTO } from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { listProjectFilesForUser, resolveProjectFileAbsPath, upsertProjectFileForUser } from './files.js';

export const PROJECT_CONTEXT_FILENAME = 'project-context.md';

export type ProjectContextSectionKey = 'premises' | 'numbers' | 'baselines' | 'decisions';

const SECTION_HEADINGS: Record<ProjectContextSectionKey, string> = {
  premises: '已确认口径',
  numbers: '核心数字与红线',
  baselines: '基线文件索引',
  decisions: '关键拍板记录'
};

const SECTION_ORDER: ProjectContextSectionKey[] = ['premises', 'numbers', 'baselines', 'decisions'];

function normalizeBullet(raw: string): string {
  return String(raw || '')
    .replace(/^[-*•\d.)、]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

function dedupeNorm(text: string): string {
  return text
    .toLowerCase()
    .replace(/[，。！？、；：""''（）()【】\[\]\s.,!?;:'"-]+/g, '')
    .trim();
}

function parseSections(rawMd: string): Record<ProjectContextSectionKey, string[]> {
  const result: Record<ProjectContextSectionKey, string[]> = {
    premises: [],
    numbers: [],
    baselines: [],
    decisions: []
  };
  let activeKey: ProjectContextSectionKey | null = null;
  for (const line of String(rawMd || '').split(/\r?\n/)) {
    const headingMatch = /^##\s+(.+?)\s*$/.exec(line.trim());
    if (headingMatch) {
      const h = headingMatch[1];
      activeKey =
        SECTION_ORDER.find((k) => h.includes(SECTION_HEADINGS[k])) ||
        (/口径|前提/.test(h)
          ? 'premises'
          : /数字|红线|指标/.test(h)
            ? 'numbers'
            : /基线|文件|模板|资料/.test(h)
              ? 'baselines'
              : /拍板|决策|结论/.test(h)
                ? 'decisions'
                : null);
      continue;
    }
    if (!activeKey) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed === '（暂无）' || trimmed.startsWith('>')) continue;
    const item = normalizeBullet(trimmed);
    if (item) result[activeKey].push(item);
  }
  return result;
}

function renderSections(sections: Record<ProjectContextSectionKey, string[]>): string {
  const blocks: string[] = [
    '# 项目共享口径卡',
    '> 所有进入本项目的助手共用本文件记录的已确认口径、核心数字、基线素材与关键拍板，避免跨助手重复追问或口径打架。'
  ];
  for (const key of SECTION_ORDER) {
    const items = sections[key];
    blocks.push(
      `## ${SECTION_HEADINGS[key]}\n` +
        (items.length > 0 ? items.map((x) => `- ${x}`).join('\n') : '（暂无）')
    );
  }
  return `${blocks.join('\n\n')}\n`;
}

export function readProjectContextCardRaw(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string | null
): string {
  if (!projectId) return '';
  try {
    const files = listProjectFilesForUser(appDb, tenantId, userId, projectId);
    const hit = files.find((f) => f.name.toLowerCase() === PROJECT_CONTEXT_FILENAME);
    if (!hit) return '';
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? LIMIT 1')
      .get(hit.id, projectId) as Record<string, unknown> | undefined;
    if (!row) return '';
    const absPath = resolveProjectFileAbsPath(appDb, row as any);
    if (!absPath || !fs.existsSync(absPath)) return '';
    return fs.readFileSync(absPath, 'utf8').trim();
  } catch {
    return '';
  }
}

export function buildProjectContextPromptBlock(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string | null
): string {
  const raw = readProjectContextCardRaw(appDb, tenantId, userId, projectId);
  if (!raw) return '';
  const body = raw.length > 3200 ? `${raw.slice(0, 3180)}\n…` : raw;
  return `## 本项目共享口径卡（${PROJECT_CONTEXT_FILENAME} · 全员共用此口径与关键数字，已有口径不重复追问）\n${body}`;
}

export function upsertProjectContextEntries(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  opts: {
    section: ProjectContextSectionKey;
    entries: string[];
    replace?: boolean;
    updaterName?: string;
    sourceType?: 'messages' | 'chat';
    sourceId?: string | null;
    sourceTitle?: string;
  }
): { file: ProjectFileDTO; content: string; addedCount: number } {
  const section: ProjectContextSectionKey = SECTION_ORDER.includes(opts.section) ? opts.section : 'premises';
  const existingRaw = readProjectContextCardRaw(appDb, tenantId, userId, projectId);
  const sections = parseSections(existingRaw);
  const incoming = (Array.isArray(opts.entries) ? opts.entries : [])
    .map(normalizeBullet)
    .filter((s) => s.length >= 2);

  let addedCount = 0;
  if (opts.replace) {
    sections[section] = [];
  }
  const current = sections[section];
  for (const item of incoming) {
    const key = dedupeNorm(item);
    if (!key) continue;
    const existIdx = current.findIndex((c) => {
      const ck = dedupeNorm(c);
      return ck === key || (ck.length >= 8 && key.length >= 8 && (ck.includes(key) || key.includes(ck)));
    });
    if (existIdx >= 0) {
      if (item.length >= current[existIdx].length) {
        current[existIdx] = item;
      }
    } else {
      current.push(item);
      addedCount += 1;
    }
  }
  if (current.length > 30) {
    sections[section] = current.slice(-30);
  }

  const content = renderSections(sections);
  const file = upsertProjectFileForUser(
    appDb,
    tenantId,
    userId,
    projectId,
    PROJECT_CONTEXT_FILENAME,
    Buffer.from(content, 'utf8'),
    'text/markdown',
    '更新项目共享口径卡',
    {
      sourceType: opts.sourceType || 'messages',
      sourceId: opts.sourceId || null,
      sourceTitle: opts.sourceTitle || '项目口径卡',
      updaterName: opts.updaterName || 'Telo'
    }
  );
  return { file, content, addedCount };
}
