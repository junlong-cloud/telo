import type { ClarityRequestDTO } from '@teachcub/shared';

export interface ChatAttachmentItem {
  id: string;
  name: string;
  ext: string;
  mimeType?: string;
  sizeBytes?: number;
  isImage: boolean;
  /** Dedicated isolated chat_attachments ID (not in project_files / right-sidebar output files) */
  attachmentId?: string;
  /** Legacy project attachment reference */
  projectId?: string;
  fileId?: string;
  /** Local object URL / data URL / raw API URL for thumbnail & lightbox preview */
  previewUrl?: string;
  /** Client-only unstaged File object before sending (never serialized, zero server write until send) */
  rawFile?: File;
  /** Optional inline text excerpt when sent without upload */
  inlineText?: string;
}

const IMAGE_EXT_SET = new Set(['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'BMP', 'SVG']);

export function getAttachmentExt(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx < 0) return 'FILE';
  return fileName.slice(idx + 1).trim().toUpperCase() || 'FILE';
}

export function isAttachmentImage(fileName: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) return true;
  return IMAGE_EXT_SET.has(getAttachmentExt(fileName));
}

export function buildProjectRawUrl(projectId: string, fileId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/raw`;
}

export function buildChatAttachmentRawUrl(attachmentId: string): string {
  return `/api/attachments/${encodeURIComponent(attachmentId)}/raw`;
}

export function getAttachmentPreviewUrl(att: ChatAttachmentItem): string | undefined {
  if (att.previewUrl) return att.previewUrl;
  if (att.isImage && att.attachmentId) {
    return buildChatAttachmentRawUrl(att.attachmentId);
  }
  if (att.isImage && att.projectId && att.fileId) {
    return buildProjectRawUrl(att.projectId, att.fileId);
  }
  return undefined;
}

export function encodeAttachmentsIntoMessage(
  userText: string,
  attachments: ChatAttachmentItem[]
): string {
  const cleanText = userText.trim();
  if (!attachments || attachments.length === 0) return cleanText;
  const serialized = attachments.map((a) => ({
    id: a.id,
    name: a.name,
    ext: a.ext,
    mimeType: a.mimeType || undefined,
    sizeBytes: a.sizeBytes || undefined,
    isImage: Boolean(a.isImage),
    attachmentId: a.attachmentId || undefined,
    projectId: a.projectId || undefined,
    fileId: a.fileId || undefined,
    previewUrl:
      !a.attachmentId && !a.projectId && a.isImage && a.previewUrl?.startsWith('data:')
        ? a.previewUrl
        : undefined,
    inlineText: !a.attachmentId && !a.projectId && a.inlineText ? a.inlineText.slice(0, 3200) : undefined
  }));
  const marker = `<!--TELO_ATT:${JSON.stringify(serialized)}-->`;
  return cleanText ? `${marker}\n${cleanText}` : marker;
}

const ATT_PREFIX_RE = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/;

export function parseMessageAttachments(rawContent: string): {
  attachments: ChatAttachmentItem[];
  text: string;
} {
  if (!rawContent) return { attachments: [], text: '' };
  const match = ATT_PREFIX_RE.exec(rawContent);
  if (!match) return { attachments: [], text: rawContent };
  const rest = rawContent.slice(match[0].length);
  try {
    const parsed = JSON.parse(match[1] || '[]') as Partial<ChatAttachmentItem>[];
    if (!Array.isArray(parsed)) return { attachments: [], text: rest };
    const attachments: ChatAttachmentItem[] = parsed
      .filter((item) => item && typeof item.name === 'string' && item.name.trim())
      .map((item, idx) => {
        const name = String(item.name);
        const ext = item.ext ? String(item.ext).toUpperCase() : getAttachmentExt(name);
        const isImg =
          typeof item.isImage === 'boolean' ? item.isImage : isAttachmentImage(name, item.mimeType);
        const attachmentId = item.attachmentId ? String(item.attachmentId) : undefined;
        const projectId = item.projectId ? String(item.projectId) : undefined;
        const fileId = item.fileId ? String(item.fileId) : undefined;
        return {
          id: item.id ? String(item.id) : `att_${idx}`,
          name,
          ext,
          mimeType: item.mimeType ? String(item.mimeType) : undefined,
          sizeBytes: typeof item.sizeBytes === 'number' ? item.sizeBytes : undefined,
          isImage: isImg,
          attachmentId,
          projectId,
          fileId,
          previewUrl:
            item.previewUrl ||
            (isImg && attachmentId
              ? buildChatAttachmentRawUrl(attachmentId)
              : isImg && projectId && fileId
                ? buildProjectRawUrl(projectId, fileId)
                : undefined),
          inlineText: item.inlineText ? String(item.inlineText) : undefined
        };
      });
    return { attachments, text: rest };
  } catch {
    return { attachments: [], text: rest };
  }
}

export function stripAttachmentMarkerForPreview(rawContent: string): string {
  const { attachments, text } = parseMessageAttachments(rawContent);
  const trimmed = text.trim();
  if (trimmed) return trimmed;
  if (attachments.length > 0) {
    return `[附件] ${attachments.map((a) => a.name).join('、')}`;
  }
  return '';
}

export type StreamClaritySegment =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'clarity'; key: string; clarity: ClarityRequestDTO };

/**
 * Interleaves streaming assistant markdown text with ClarityRequestDTO cards
 * so each ClarityCard always renders directly BELOW the text that asked the
 * clarifying questions — and post-clarity continuation renders cleanly BELOW the card.
 */
export function splitContentByClarities(
  content: string,
  clarities: ClarityRequestDTO[]
): StreamClaritySegment[] {
  if (!clarities || clarities.length === 0) {
    return content ? [{ kind: 'text', key: 'txt-0', text: content }] : [];
  }

  const ordered = clarities.map((c, idx) => ({
    clarity: c,
    idx,
    offset:
      typeof c.anchorOffset === 'number' && Number.isFinite(c.anchorOffset)
        ? Math.max(0, Math.min(content.length, c.anchorOffset))
        : content.length
  }));
  ordered.sort((a, b) => a.offset - b.offset || a.idx - b.idx);

  const out: StreamClaritySegment[] = [];
  let cursor = 0;

  for (let i = 0; i < ordered.length; i++) {
    const { clarity, offset } = ordered[i]!;
    if (offset > cursor) {
      let chunk = content.slice(cursor, offset);
      if (i > 0) {
        chunk = chunk.replace(/^\s*>\s*\*\*(?:已确认口径|已跳过澄清)[\s\S]*?(?:\r?\n\r?\n|$)/, '');
      }
      if (chunk.trim()) {
        out.push({ kind: 'text', key: `txt-${i}`, text: chunk });
      }
    }
    out.push({ kind: 'clarity', key: `clr-${clarity.id}`, clarity });
    cursor = Math.max(cursor, offset);
  }

  if (cursor < content.length) {
    const tail = content
      .slice(cursor)
      .replace(/^\s*>\s*\*\*(?:已确认口径|已跳过澄清)[^\n]*(?:\r?\n\r?\n|\r?\n|$)/, '');
    if (tail.trim()) {
      out.push({ kind: 'text', key: 'txt-tail', text: tail });
    }
  }

  return out;
}
