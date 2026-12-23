import type { QueuedPromptItem } from '../components/PromptQueueBar';
import type { ChatAttachmentItem } from './attachments';

const STORAGE_KEY_PREFIX = 'telo.promptQueue.v1';
const MAX_ITEMS_PER_SCOPE = 10;
const MAX_AGE_MS = 48 * 60 * 60 * 1000;

export type PromptQueueScope = 'sessions' | 'channels';

function storageKey(userId: string, scope: PromptQueueScope): string {
  return `${STORAGE_KEY_PREFIX}:${userId}:${scope}`;
}

function sanitizeAttachment(raw: unknown): ChatAttachmentItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!id || !name) return null;
  const out: ChatAttachmentItem = {
    id,
    name,
    ext: typeof r.ext === 'string' && r.ext ? r.ext : 'FILE',
    isImage: Boolean(r.isImage),
    sizeBytes: typeof r.sizeBytes === 'number' && Number.isFinite(r.sizeBytes) ? r.sizeBytes : undefined
  };
  if (typeof r.mimeType === 'string') out.mimeType = r.mimeType;
  if (typeof r.attachmentId === 'string') out.attachmentId = r.attachmentId;
  if (typeof r.projectId === 'string') out.projectId = r.projectId;
  if (typeof r.fileId === 'string') out.fileId = r.fileId;
  if (typeof r.previewUrl === 'string' && !r.previewUrl.startsWith('blob:')) out.previewUrl = r.previewUrl;
  if (typeof r.inlineText === 'string') out.inlineText = r.inlineText;
  return out;
}

function sanitizeItem(raw: unknown, now: number): QueuedPromptItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const text = typeof r.text === 'string' ? r.text : '';
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : now;
  if (!id || now - createdAt > MAX_AGE_MS) return null;
  const attachments = Array.isArray(r.attachments)
    ? r.attachments.map(sanitizeAttachment).filter((x): x is ChatAttachmentItem => x !== null)
    : [];
  if (!text.trim() && attachments.length === 0) return null;
  let replyTo: QueuedPromptItem['replyTo'] = null;
  if (r.replyTo && typeof r.replyTo === 'object') {
    const rt = r.replyTo as Record<string, unknown>;
    if (typeof rt.id === 'string' && typeof rt.senderName === 'string') {
      replyTo = {
        id: rt.id,
        senderName: rt.senderName,
        excerpt: typeof rt.excerpt === 'string' ? rt.excerpt : ''
      };
    }
  }
  return { id, text, attachments, replyTo, createdAt };
}

export function loadPersistedPromptQueue(
  userId: string | null | undefined,
  scope: PromptQueueScope,
  storage?: Pick<Storage, 'getItem'>,
  now = Date.now()
): Record<string, QueuedPromptItem[]> {
  if (!userId) return {};
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return {};
  try {
    const raw = store.getItem(storageKey(userId, scope));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, QueuedPromptItem[]> = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !Array.isArray(list)) continue;
      const clean = list
        .map((item) => sanitizeItem(item, now))
        .filter((x): x is QueuedPromptItem => x !== null)
        .slice(0, MAX_ITEMS_PER_SCOPE);
      if (clean.length > 0) {
        result[key] = clean;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function savePersistedPromptQueue(
  userId: string | null | undefined,
  scope: PromptQueueScope,
  map: Record<string, QueuedPromptItem[]>,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>
): void {
  if (!userId) return;
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return;
  const key = storageKey(userId, scope);
  try {
    const nonEmpty: Record<string, QueuedPromptItem[]> = {};
    let count = 0;
    for (const [targetId, items] of Object.entries(map)) {
      if (!targetId || !Array.isArray(items) || items.length === 0) continue;
      nonEmpty[targetId] = items.slice(0, MAX_ITEMS_PER_SCOPE);
      count += nonEmpty[targetId]!.length;
    }
    if (count === 0) {
      store.removeItem(key);
    } else {
      store.setItem(key, JSON.stringify(nonEmpty));
    }
  } catch {
    // Ignore storage quota / private-mode errors
  }
}
