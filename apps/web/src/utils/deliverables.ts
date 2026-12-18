import type { ChannelAttachmentDTO, ProjectFileDTO, ToolEventDTO } from '@teachcub/shared';

const CLICKABLE_FILE_EXTS = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'pdf',
  'md',
  'markdown',
  'txt',
  'html',
  'htm',
  'csv',
  'json',
  'xml',
  'yml',
  'yaml',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'rtf',
  'py',
  'ts',
  'tsx',
  'js',
  'jsx',
  'css',
  'sql',
  'sh',
  'log'
]);

const CODE_IDENTIFIER_FALSE_POSITIVES = new Set([
  'console.log',
  'math.log',
  'logger.log',
  'debug.log',
  'window.md',
  'process.env',
  'res.json',
  'req.json',
  'response.json'
]);

const DOCUMENT_OR_DATA_EXTS = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'pdf',
  'md',
  'markdown',
  'txt',
  'html',
  'htm',
  'csv',
  'json',
  'xml',
  'yml',
  'yaml',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'rtf'
]);

const FILE_PRODUCING_TOOLS = new Set([
  'write_project_file',
  'edit_project_file',
  'rename_project_file',
  'export_office_document',
  'create_pptx_deck',
  'edit_pptx_deck',
  'run_project_script',
  'run_local_command'
]);

export function isTransientScratchName(name: string): boolean {
  const base = String(name || '').trim().replace(/^.*[\\/]/, '');
  if (!base) return true;
  return /^(?:_|zz-)/i.test(base);
}

export function normalizeFileRefName(raw: string): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, ''));
    } catch {
      s = s.replace(/^file:\/\/\/?/i, '');
    }
  }
  s = s.replace(/^[`"'《「『【\[(\s]+|[`"'》」』】\])\s]+$/g, '').trim();
  s = s.replace(/^[./\\]+/, '');
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : s;
}

/**
 * Checks whether an inline code span or relative link text represents a real file reference
 * (e.g. `2026级新能源汽车技术专业人才培养方案.md`, `courses.json`, `2025级…（基准稿）.md`, `./report.docx`)
 * while rejecting code expressions / object properties like `meta.grade`, `console.log`, `merge_plan`.
 */
export function extractInlineFileRef(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 160 || /[\r\n]/.test(trimmed)) return null;
  if (/^(?:https?|mailto|tel|javascript|data):/i.test(trimmed)) return null;
  if (/[=<>|;`{}*?$]/.test(trimmed)) return null;

  let cleaned = trimmed;
  if (/^file:\/\//i.test(cleaned)) {
    try {
      cleaned = decodeURIComponent(cleaned.replace(/^file:\/\/\/?/i, ''));
    } catch {
      cleaned = cleaned.replace(/^file:\/\/\/?/i, '');
    }
  }
  cleaned = cleaned.replace(/^[./\\]+/, '').trim();
  if (!cleaned) return null;

  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === cleaned.length - 1) return null;
  const ext = cleaned.slice(dotIdx + 1).toLowerCase();
  if (!CLICKABLE_FILE_EXTS.has(ext)) return null;

  const base = cleaned.split(/[\\/]/).pop() || cleaned;
  const stem = base.slice(0, base.lastIndexOf('.')).trim();
  if (!stem) return null;

  const lowerBase = base.toLowerCase();
  if (CODE_IDENTIFIER_FALSE_POSITIVES.has(lowerBase)) {
    return null;
  }

  // Reject code-like call/expression forms for script/code extensions (e.g. `foo(bar).js`, `a + b.py`)
  if (!DOCUMENT_OR_DATA_EXTS.has(ext)) {
    if (/\s|[()（）]/.test(base)) return null;
    if (ext === 'log' && /^[a-z][a-z0-9_]*\.log$/i.test(base) && !/[-_]/.test(stem)) {
      return null;
    }
  }

  // Reject bare `.json`/`.xml`/etc. with leading dot only or weird trailing punctuation
  if (/^[.\s]+$/.test(stem)) return null;

  return base;
}

/**
 * Matches a clicked filename reference against project files:
 * 1) exact name  2) case-insensitive  3) ellipsis pattern (`2025级…（基准稿）.md`)  4) unique same-ext contains match
 */
export function findMatchingProjectFile(
  files: ProjectFileDTO[],
  rawFileName: string
): ProjectFileDTO | undefined {
  if (!files || files.length === 0) return undefined;
  const target = normalizeFileRefName(rawFileName);
  if (!target) return undefined;
  const lower = target.toLowerCase();

  // 1. Exact
  const exact = files.find((f) => f.name === target);
  if (exact) return exact;

  // 2. Case-insensitive
  const ci = files.find((f) => f.name.toLowerCase() === lower);
  if (ci) return ci;

  // 3. Ellipsis / abbreviated display name (e.g. `2025级…（基准稿）.md` or `2025级...（基准稿）.md`)
  if (target.includes('…') || target.includes('...')) {
    const escaped = target
      .replace(/\.{3,}|…+/g, '__TELO_ELLIPSIS__')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/__TELO_ELLIPSIS__/g, '.*');
    try {
      const re = new RegExp(`^${escaped}$`, 'i');
      const ellipsisHit = files.find((f) => re.test(f.name));
      if (ellipsisHit) return ellipsisHit;
    } catch {
      // ignore invalid regex
    }
  }

  // 4. Unique same-extension contains match (for shortened references >= 4 stem chars)
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = lower.slice(dotIdx + 1);
    const stem = lower.slice(0, dotIdx).replace(/\.{2,}|…+/g, '').trim();
    if (stem.length >= 4) {
      const candidates = files.filter((f) => {
        const fn = f.name.toLowerCase();
        return fn.endsWith(`.${ext}`) && fn.includes(stem);
      });
      if (candidates.length === 1) return candidates[0];
    }
  }

  return undefined;
}

export function extractDeliverableNamesFromToolEvents(toolEvents?: ToolEventDTO[]): string[] {
  if (!toolEvents || toolEvents.length === 0) return [];
  const names: string[] = [];

  const pushName = (raw: string) => {
    const clean = normalizeFileRefName(raw);
    if (!clean || isTransientScratchName(clean)) return;
    const idx = names.findIndex((n) => n === clean);
    if (idx >= 0) {
      names.splice(idx, 1);
    }
    names.push(clean);
  };

  for (const ev of toolEvents) {
    if (ev.status !== 'done' || !FILE_PRODUCING_TOOLS.has(ev.toolName)) continue;
    const preview = String(ev.resultPreview || '');
    if (!preview) continue;

    if (ev.toolName === 'rename_project_file') {
      const m = preview.match(/已安全重命名：「([^」]+)」→「([^」]+)」/);
      if (m && m[2]) {
        const oldIdx = names.findIndex((n) => n === normalizeFileRefName(m[1] || ''));
        if (oldIdx >= 0) names.splice(oldIdx, 1);
        pushName(m[2]);
      }
      continue;
    }

    if (ev.toolName === 'run_project_script' || ev.toolName === 'run_local_command') {
      const syncBlockIdx = preview.indexOf('【已自动同步到项目的文件】');
      if (syncBlockIdx >= 0) {
        const tail = preview.slice(syncBlockIdx);
        const lineRe = /^-\s+(.+?)（[A-Za-z0-9]+，\d+\s*字节）/gm;
        let m: RegExpExecArray | null;
        while ((m = lineRe.exec(tail)) !== null) {
          if (m[1]) pushName(m[1]);
        }
      }
      continue;
    }

    const singleMatch =
      preview.match(/已写入项目文件「([^」]+)」/) ||
      preview.match(/已导出专业成品文件「([^」]+)」/) ||
      preview.match(/已制作可编辑演示文稿「([^」]+)」/) ||
      preview.match(/已完成「([^」]+)」/);
    if (singleMatch && singleMatch[1]) {
      pushName(singleMatch[1]);
    }
  }

  return names;
}

/**
 * Resolves the final list of deliverable attachments for an assistant message:
 * - Uses persisted `attachments` first
 * - Falls back to deterministic extraction from `toolEvents` for pre-upgrade historical messages
 * - Enriches missing fileId / projectId / ext / sizeBytes from `projectFiles`
 */
export function resolveMessageDeliverables(opts: {
  attachments?: ChannelAttachmentDTO[];
  toolEvents?: ToolEventDTO[];
  fallbackProjectId?: string | null;
  projectFiles?: ProjectFileDTO[];
}): ChannelAttachmentDTO[] {
  const { attachments, toolEvents, fallbackProjectId, projectFiles = [] } = opts;

  let baseList: ChannelAttachmentDTO[] = [];
  if (attachments && attachments.length > 0) {
    baseList = attachments.filter((a) => a && a.name && !isTransientScratchName(a.name));
  } else if (fallbackProjectId && toolEvents && toolEvents.length > 0) {
    const inferred = extractDeliverableNamesFromToolEvents(toolEvents);
    baseList = inferred.map((name) => {
      const dot = name.lastIndexOf('.');
      const ext = dot > 0 ? name.slice(dot + 1).toUpperCase() : 'FILE';
      return {
        projectId: fallbackProjectId,
        name,
        ext
      };
    });
  }

  if (baseList.length === 0) return [];

  const dedup = new Map<string, ChannelAttachmentDTO>();
  for (const item of baseList) {
    const pid = item.projectId || fallbackProjectId || undefined;
    const matched =
      projectFiles.length > 0
        ? (item.fileId ? projectFiles.find((f) => f.id === item.fileId) : undefined) ||
          findMatchingProjectFile(projectFiles, item.name)
        : undefined;
    const resolved: ChannelAttachmentDTO = {
      fileId: item.fileId || matched?.id,
      projectId: pid || matched?.projectId,
      name: matched?.name || item.name,
      ext: (item.ext || matched?.ext || '').toUpperCase() || 'FILE',
      sizeBytes: typeof item.sizeBytes === 'number' ? item.sizeBytes : matched?.sizeBytes
    };
    const key = resolved.fileId || resolved.name.toLowerCase();
    dedup.set(key, resolved);
  }

  return Array.from(dedup.values());
}

export function formatDeliverableSize(sizeBytes?: number): string {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return '';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}
