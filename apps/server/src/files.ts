import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type {
  AnnotationMode,
  ChatAttachmentDTO,
  ChatAttachmentPreviewResponse,
  CreateFileAnnotationRequest,
  FileAnnotationAnchor,
  FileAnnotationDTO,
  FileSnapshotDTO,
  PptxDeckPreviewResponse,
  PptxDirectEditRequest,
  PptxDirectEditResponse,
  PreviewFileKind,
  ProjectDTO,
  ProjectFileContentResponse,
  ProjectFileDTO,
  ProjectFileLocalPathResponse,
  ProjectFilePreviewResponse,
  ProjectGroupDTO,
  ProjectLocalPathResponse,
  UserDTO,
  XlsxPatchRequest,
  XlsxPatchResponse
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { ensureBotDefaultWorkspaceForUser, getBotByIdOrSlug } from './bots.js';
import { newId } from './crypto.js';
import { extractTextForIndexing, extractTextForIndexingAsync } from './kb.js';
import {
  decodeTextBufferSmart,
  extractDocumentTextAsync,
  extractDocxStructuredPreview,
  extractSpreadsheetFullPreview,
  extractSpreadsheetPreview,
  RICH_BINARY_DOC_EXTS
} from './doc-extract.js';
import { editPptxBuffer, formatPptxOutlineText, parsePptxBuffer, type PptxEditOperation } from './pptx-studio.js';
import { patchXlsxCellsBuffer } from './office-engine.js';

interface GroupRow {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  collapsed: number;
  sort_order: number;
  created_at: string;
}

interface ProjectRow {
  id: string;
  tenant_id: string;
  user_id: string;
  group_id: string | null;
  name: string;
  description: string;
  is_bot_workspace?: number;
  owner_bot_id?: string | null;
  local_path?: string | null;
  pinned?: number;
  created_at: string;
  file_count?: number;
}

interface FileRow {
  id: string;
  tenant_id: string;
  user_id: string;
  project_id: string;
  name: string;
  storage_rel_path: string;
  mime_type: string;
  ext: string;
  size_bytes: number;
  updated_at: string;
}

const TEXT_EXTENSIONS = new Set([
  'MD',
  'TXT',
  'JSON',
  'CSV',
  'TS',
  'JS',
  'HTML',
  'HTM',
  'CSS',
  'YAML',
  'YML',
  'PY',
  'XML',
  'LOG'
]);

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw.trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  if (!base || base === '.' || base === '..') {
    throw new Error('文件名不合法，不能包含路径分隔符或特殊非法字符');
  }
  return base;
}

const LOCAL_STORAGE_PREFIX = 'local:';
const MAX_LOCAL_SYNC_FILES = 500;

export function isDesktopRuntime(): boolean {
  return process.env.TELO_RUNTIME_TARGET === 'desktop';
}

export function validateLocalFolderPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('请提供有效的本机目录路径');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('本机目录必须为绝对路径（如 D:\\课程备课）');
  }
  const resolved = path.resolve(trimmed);
  if (path.dirname(resolved) === resolved) {
    throw new Error('不允许直接挂载整个磁盘根目录，请选择具体业务文件夹');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`指定的本机目录不存在：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`指定路径不是文件夹：${resolved}`);
  }
  return resolved;
}

export function getProjectMountedLocalPath(
  appDb: AppDatabase,
  tenantId: string,
  projectId: string
): string | null {
  if (!isDesktopRuntime()) return null;
  const row = appDb.db
    .prepare('SELECT local_path FROM projects WHERE id = ? AND tenant_id = ?')
    .get(projectId, tenantId) as { local_path?: string | null } | undefined;
  const raw = (row?.local_path || '').trim();
  if (!raw || !path.isAbsolute(raw)) return null;
  const resolved = path.resolve(raw);
  if (path.dirname(resolved) === resolved) return null;
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveProjectFileAbsPath(
  appDb: AppDatabase,
  row: Pick<FileRow, 'tenant_id' | 'project_id' | 'name' | 'storage_rel_path'>
): string | null {
  if (row.storage_rel_path.startsWith(LOCAL_STORAGE_PREFIX)) {
    const mountedDir = getProjectMountedLocalPath(appDb, row.tenant_id, row.project_id);
    if (!mountedDir) return null;
    try {
      const safeName = sanitizeFileName(row.storage_rel_path.slice(LOCAL_STORAGE_PREFIX.length));
      const absPath = path.resolve(mountedDir, safeName);
      if (!absPath.startsWith(mountedDir + path.sep)) return null;
      return absPath;
    } catch {
      return null;
    }
  }
  const uploadsRoot = path.resolve(appDb.uploadsDir);
  const absPath = path.resolve(uploadsRoot, row.storage_rel_path);
  if (!absPath.startsWith(uploadsRoot + path.sep)) return null;
  return absPath;
}

export function getProjectWorkspaceDir(appDb: AppDatabase, tenantId: string, projectId: string): string {
  const mountedLocal = getProjectMountedLocalPath(appDb, tenantId, projectId);
  if (mountedLocal) {
    return mountedLocal;
  }
  const dir = path.resolve(appDb.uploadsDir, tenantId, projectId);
  const root = path.resolve(appDb.uploadsDir);
  if (!dir.startsWith(root + path.sep)) {
    throw new Error('越界访问项目目录被拦截');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveSafeProjectFilePath(
  appDb: AppDatabase,
  tenantId: string,
  projectId: string,
  fileName: string
): { safeName: string; absPath: string; relPath: string } {
  const safeName = sanitizeFileName(fileName);
  const mountedLocal = getProjectMountedLocalPath(appDb, tenantId, projectId);
  if (mountedLocal) {
    const absPath = path.resolve(mountedLocal, safeName);
    if (!absPath.startsWith(mountedLocal + path.sep)) {
      throw new Error('文件路径越出已挂载本机目录范围，已拦截');
    }
    return { safeName, absPath, relPath: `${LOCAL_STORAGE_PREFIX}${safeName}` };
  }
  const projectDir = getProjectWorkspaceDir(appDb, tenantId, projectId);
  const absPath = path.resolve(projectDir, safeName);
  if (!absPath.startsWith(projectDir + path.sep)) {
    throw new Error('文件路径越出当前项目目录范围，已拦截');
  }
  const relPath = path.relative(appDb.uploadsDir, absPath);
  return { safeName, absPath, relPath };
}

export function syncMountedLocalProjectFiles(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string
): number {
  const mountedDir = getProjectMountedLocalPath(appDb, tenantId, projectId);
  if (!mountedDir) return 0;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(mountedDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  const existingRows = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ?'
    )
    .all(tenantId, userId, projectId) as unknown as FileRow[];
  const byName = new Map(existingRows.map((r) => [r.name, r]));
  const seenDiskNames = new Set<string>();
  let synced = 0;

  for (const entry of entries) {
    if (seenDiskNames.size >= MAX_LOCAL_SYNC_FILES) break;
    if (!entry.isFile()) continue;
    const rawName = entry.name;
    if (!rawName || rawName.startsWith('.') || rawName.startsWith('~$')) continue;
    let safeName: string;
    try {
      safeName = sanitizeFileName(rawName);
    } catch {
      continue;
    }
    if (safeName !== rawName) continue;
    const fullPath = path.resolve(mountedDir, safeName);
    if (!fullPath.startsWith(mountedDir + path.sep)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    seenDiskNames.add(safeName);
    const relPath = `${LOCAL_STORAGE_PREFIX}${safeName}`;
    const ext = extOf(safeName);
    const mime = guessMime(ext);
    const mtimeIso = stat.mtime.toISOString();
    const existing = byName.get(safeName);
    if (existing) {
      if (
        existing.storage_rel_path !== relPath ||
        existing.size_bytes !== stat.size ||
        existing.updated_at !== mtimeIso
      ) {
        appDb.db
          .prepare(
            `UPDATE project_files
             SET storage_rel_path = ?, mime_type = ?, ext = ?, size_bytes = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(relPath, mime, ext, stat.size, mtimeIso, existing.id);
        synced += 1;
      }
    } else {
      appDb.db
        .prepare(
          `INSERT INTO project_files
           (id, tenant_id, user_id, project_id, name, storage_rel_path, mime_type, ext, size_bytes, source_type, source_id, source_title, updater_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'upload', NULL, '本机目录直连', '本机目录', ?)`
        )
        .run(newId('pfile'), tenantId, userId, projectId, safeName, relPath, mime, ext, stat.size, mtimeIso);
      synced += 1;
    }
  }

  for (const row of existingRows) {
    if (row.storage_rel_path.startsWith(LOCAL_STORAGE_PREFIX) && !seenDiskNames.has(row.name)) {
      appDb.db.prepare('DELETE FROM project_files WHERE id = ?').run(row.id);
    }
  }
  return synced;
}

function mapFileRow(row: FileRow): ProjectFileDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    mimeType: row.mime_type,
    ext: row.ext,
    sizeBytes: row.size_bytes,
    updatedAt: row.updated_at
  };
}

function extOf(name: string): string {
  const ext = path.extname(name).replace(/^\./, '').toUpperCase();
  return ext || 'TXT';
}

function guessMime(ext: string): string {
  switch (ext) {
    case 'MD':
      return 'text/markdown';
    case 'HTML':
    case 'HTM':
      return 'text/html';
    case 'JSON':
      return 'application/json';
    case 'CSV':
      return 'text/csv';
    case 'PDF':
      return 'application/pdf';
    case 'DOCX':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'XLSX':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'PPTX':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'PNG':
      return 'image/png';
    case 'JPG':
    case 'JPEG':
      return 'image/jpeg';
    default:
      return 'text/plain';
  }
}

export function listProjectFilesForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string
): ProjectFileDTO[] {
  syncMountedLocalProjectFiles(appDb, tenantId, userId, projectId);
  const rows = appDb.db
    .prepare(
      `SELECT * FROM project_files
       WHERE tenant_id = ? AND user_id = ? AND project_id = ?
       ORDER BY updated_at DESC, name ASC`
    )
    .all(tenantId, userId, projectId) as unknown as FileRow[];
  return rows.map(mapFileRow);
}

export function readProjectTextFileForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileName: string
): { file: ProjectFileDTO; content: string } | null {
  syncMountedLocalProjectFiles(appDb, tenantId, userId, projectId);
  const safeName = sanitizeFileName(fileName);
  const row = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND name = ?'
    )
    .get(tenantId, userId, projectId, safeName) as unknown as FileRow | undefined;
  if (!row) return null;
  const absPath = resolveProjectFileAbsPath(appDb, row);
  if (!absPath || !fs.existsSync(absPath)) return null;
  const content = decodeTextBufferSmart(fs.readFileSync(absPath));
  return { file: mapFileRow(row), content };
}

/**
 * Full-format readable project file loader for AI tools (`read_project_file`):
 * decodes UTF-8/GBK text files and extracts readable Markdown/table text from PDF, Word, Excel, and PPT.
 */
export async function readProjectFileReadableTextForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileName: string
): Promise<{ file: ProjectFileDTO; content: string } | null> {
  syncMountedLocalProjectFiles(appDb, tenantId, userId, projectId);
  const safeName = sanitizeFileName(fileName);
  const row = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND name = ?'
    )
    .get(tenantId, userId, projectId, safeName) as unknown as FileRow | undefined;
  if (!row) return null;
  const absPath = resolveProjectFileAbsPath(appDb, row);
  if (!absPath || !fs.existsSync(absPath)) return null;
  const buf = fs.readFileSync(absPath);
  const ext = path.extname(row.name).toLowerCase();
  const content = RICH_BINARY_DOC_EXTS.has(ext)
    ? await extractDocumentTextAsync(row.name, buf)
    : decodeTextBufferSmart(buf);
  return { file: mapFileRow(row), content };
}

export function readProjectFileBufferForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileId: string
): { file: ProjectFileDTO; buffer: Buffer; absPath: string } | null {
  const row = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE id = ? AND tenant_id = ? AND user_id = ? AND project_id = ?'
    )
    .get(fileId, tenantId, userId, projectId) as unknown as FileRow | undefined;
  if (!row) return null;
  const absPath = resolveProjectFileAbsPath(appDb, row);
  if (!absPath || !fs.existsSync(absPath)) return null;
  return { file: mapFileRow(row), buffer: fs.readFileSync(absPath), absPath };
}

export function readProjectFileBufferByNameForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileName: string
): { file: ProjectFileDTO; buffer: Buffer; absPath: string } | null {
  syncMountedLocalProjectFiles(appDb, tenantId, userId, projectId);
  const safeName = sanitizeFileName(fileName);
  const row = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND name = ?'
    )
    .get(tenantId, userId, projectId, safeName) as unknown as FileRow | undefined;
  if (!row) return null;
  const absPath = resolveProjectFileAbsPath(appDb, row);
  if (!absPath || !fs.existsSync(absPath)) return null;
  return { file: mapFileRow(row), buffer: fs.readFileSync(absPath), absPath };
}

export function resolveExistingProjectFilePathForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileName: string
): string | null {
  syncMountedLocalProjectFiles(appDb, tenantId, userId, projectId);
  const safeName = sanitizeFileName(fileName);
  const row = appDb.db
    .prepare(
      'SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND name = ?'
    )
    .get(tenantId, userId, projectId, safeName) as unknown as FileRow | undefined;
  if (!row) return null;
  const absPath = resolveProjectFileAbsPath(appDb, row);
  if (!absPath || !fs.existsSync(absPath)) return null;
  return absPath;
}

export interface ProjectFileSourceMeta {
  sourceType?: 'messages' | 'chat' | 'upload';
  sourceId?: string | null;
  sourceTitle?: string;
  updaterName?: string;
}

export function upsertProjectFileForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  fileName: string,
  buffer: Buffer,
  mimeType?: string,
  snapshotReason?: string,
  sourceMeta?: ProjectFileSourceMeta
): ProjectFileDTO {
  const { safeName, absPath, relPath } = resolveSafeProjectFilePath(appDb, tenantId, projectId, fileName);
  const ext = extOf(safeName);
  const mime = mimeType || guessMime(ext);
  const now = new Date().toISOString();

  const existing = appDb.db
    .prepare('SELECT * FROM project_files WHERE project_id = ? AND name = ?')
    .get(projectId, safeName) as unknown as FileRow | undefined;

  // Auto-save pre-edit snapshot when modifying an existing text/table or binary Office (.pptx/.docx/.xlsx) file
  let beforeText: string | null = null;
  let beforeBinary: Buffer | null = null;
  if (existing && (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/'))) {
    const prevAbs = resolveProjectFileAbsPath(appDb, existing);
    if (prevAbs && fs.existsSync(prevAbs)) {
      beforeText = fs.readFileSync(prevAbs, 'utf8');
    }
  } else if (existing && (ext === 'PPTX' || ext === 'DOCX' || ext === 'XLSX')) {
    const prevAbs = resolveProjectFileAbsPath(appDb, existing);
    if (prevAbs && fs.existsSync(prevAbs)) {
      beforeBinary = fs.readFileSync(prevAbs);
    }
  }

  fs.writeFileSync(absPath, buffer);

  if (existing) {
    appDb.db
      .prepare(
        `UPDATE project_files
         SET storage_rel_path = ?, mime_type = ?, ext = ?, size_bytes = ?,
             source_type = CASE WHEN ? != '' THEN ? ELSE source_type END,
             source_id = COALESCE(?, source_id),
             source_title = CASE WHEN ? != '' THEN ? ELSE source_title END,
             updater_name = CASE WHEN ? != '' THEN ? ELSE updater_name END,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        relPath,
        mime,
        ext,
        buffer.byteLength,
        sourceMeta?.sourceType || '',
        sourceMeta?.sourceType || '',
        sourceMeta?.sourceId ?? null,
        sourceMeta?.sourceTitle || '',
        sourceMeta?.sourceTitle || '',
        sourceMeta?.updaterName || '',
        sourceMeta?.updaterName || '',
        now,
        existing.id
      );

    if (beforeText !== null) {
      const afterText = buffer.toString('utf8');
      if (beforeText !== afterText) {
        appDb.db
          .prepare(
            `INSERT INTO file_snapshots (id, tenant_id, user_id, project_id, file_id, file_name, reason, before_content, after_content, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            newId('snap'),
            tenantId,
            userId,
            projectId,
            existing.id,
            safeName,
            snapshotReason || '文件修订快照',
            beforeText,
            afterText,
            now
          );
      }
    } else if (beforeBinary !== null && !beforeBinary.equals(buffer)) {
      const snapId = newId('snap');
      const snapDir = path.resolve(appDb.uploadsDir, '_snapshots');
      fs.mkdirSync(snapDir, { recursive: true });
      fs.writeFileSync(path.join(snapDir, `${snapId}.bin`), beforeBinary);
      let beforeSummary = `[${ext} 二进制版本 · ${beforeBinary.byteLength} 字节]`;
      let afterSummary = `[${ext} 二进制版本 · ${buffer.byteLength} 字节]`;
      if (ext === 'PPTX') {
        try {
          beforeSummary = formatPptxOutlineText(parsePptxBuffer(beforeBinary));
        } catch {
          // keep fallback summary
        }
        try {
          afterSummary = formatPptxOutlineText(parsePptxBuffer(buffer));
        } catch {
          // keep fallback summary
        }
      } else {
        try {
          const prevText = extractTextForIndexing(safeName, beforeBinary).trim();
          if (prevText) beforeSummary = prevText.slice(0, 6000);
        } catch {
          // keep fallback summary
        }
        try {
          const nextText = extractTextForIndexing(safeName, buffer).trim();
          if (nextText) afterSummary = nextText.slice(0, 6000);
        } catch {
          // keep fallback summary
        }
      }
      appDb.db
        .prepare(
          `INSERT INTO file_snapshots (id, tenant_id, user_id, project_id, file_id, file_name, reason, before_content, after_content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          snapId,
          tenantId,
          userId,
          projectId,
          existing.id,
          safeName,
          snapshotReason || `${ext} 修订快照`,
          beforeSummary,
          afterSummary,
          now
        );
    }

    const updated = appDb.db.prepare('SELECT * FROM project_files WHERE id = ?').get(existing.id) as unknown as FileRow;
    return mapFileRow(updated);
  }

  const id = newId('pfile');
  appDb.db
    .prepare(
      `INSERT INTO project_files (id, tenant_id, user_id, project_id, name, storage_rel_path, mime_type, ext, size_bytes, source_type, source_id, source_title, updater_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      tenantId,
      userId,
      projectId,
      safeName,
      relPath,
      mime,
      ext,
      buffer.byteLength,
      sourceMeta?.sourceType || 'upload',
      sourceMeta?.sourceId ?? null,
      sourceMeta?.sourceTitle || '',
      sourceMeta?.updaterName || '',
      now
    );

  const created = appDb.db.prepare('SELECT * FROM project_files WHERE id = ?').get(id) as unknown as FileRow;
  return mapFileRow(created);
}

export function resolveUploadTargetProject(
  appDb: AppDatabase,
  user: UserDTO,
  hints: { projectId?: string; channelId?: string; sessionId?: string; botId?: string }
): { projectId: string; projectName: string; sourceTitle: string } | null {
  if (hints.projectId) {
    const p = appDb.db
      .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(hints.projectId, user.tenantId, user.id) as { id: string; name: string } | undefined;
    if (p) return { projectId: p.id, projectName: p.name, sourceTitle: `项目 · ${p.name}` };
  }

  if (hints.sessionId) {
    const s = appDb.db
      .prepare('SELECT title, project_id FROM chat_sessions WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(hints.sessionId, user.tenantId, user.id) as { title: string; project_id: string | null } | undefined;
    if (s?.project_id) {
      const p = appDb.db
        .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(s.project_id, user.tenantId, user.id) as { id: string; name: string } | undefined;
      if (p) return { projectId: p.id, projectName: p.name, sourceTitle: `会话 · ${s.title}` };
    }
  }

  if (hints.channelId) {
    const ch = appDb.db
      .prepare('SELECT id, kind, name, project_id, member_bot_ids_json FROM chat_channels WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(hints.channelId, user.tenantId, user.id) as
      | { id: string; kind: string; name: string; project_id: string | null; member_bot_ids_json: string }
      | undefined;
    if (ch) {
      const sourceTitle = ch.kind === 'group' ? `群聊 · ${ch.name}` : `私信 · ${ch.name}`;
      if (ch.project_id) {
        const p = appDb.db
          .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
          .get(ch.project_id, user.tenantId, user.id) as { id: string; name: string } | undefined;
        if (p) return { projectId: p.id, projectName: p.name, sourceTitle };
      }
      let memberIds: string[] = [];
      try {
        memberIds = JSON.parse(ch.member_bot_ids_json || '[]') as string[];
      } catch {
        memberIds = [];
      }
      const targetBotId = hints.botId || memberIds[0] || 'telo-bot';
      const targetBot =
        getBotByIdOrSlug(appDb, user.tenantId, targetBotId) ||
        getBotByIdOrSlug(appDb, user.tenantId, 'telo-bot');
      if (targetBot) {
        const ws = ensureBotDefaultWorkspaceForUser(appDb, user, targetBot);
        return { projectId: ws.projectId, projectName: ws.projectName, sourceTitle };
      }
    }
  }

  if (hints.botId) {
    const bot = getBotByIdOrSlug(appDb, user.tenantId, hints.botId);
    if (bot) {
      const ws = ensureBotDefaultWorkspaceForUser(appDb, user, bot);
      return { projectId: ws.projectId, projectName: ws.projectName, sourceTitle: `私信 · ${bot.name}` };
    }
  }

  return null;
}

export function syncChatAttachmentToProject(
  appDb: AppDatabase,
  user: UserDTO,
  attachmentId: string,
  projectId: string,
  opts?: { sourceTitle?: string }
): { file: ProjectFileDTO; changed: boolean } | null {
  const proj = appDb.db
    .prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
    .get(projectId, user.tenantId, user.id) as { id: string } | undefined;
  if (!proj) return null;

  const att = appDb.db
    .prepare('SELECT * FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?')
    .get(attachmentId, user.tenantId, user.id) as
    | {
        id: string;
        name: string;
        mime_type: string;
        size_bytes: number;
        storage_rel_path: string;
      }
    | undefined;
  if (!att) return null;

  const absAtt = path.resolve(appDb.uploadsDir, att.storage_rel_path);
  if (!fs.existsSync(absAtt)) return null;
  const buf = fs.readFileSync(absAtt);
  const safeName = sanitizeFileName(att.name);

  const existing = appDb.db
    .prepare('SELECT * FROM project_files WHERE project_id = ? AND name = ?')
    .get(projectId, safeName) as unknown as FileRow | undefined;
  if (existing && Number(existing.size_bytes) === buf.byteLength) {
    const prevAbs = resolveProjectFileAbsPath(appDb, existing);
    if (prevAbs && fs.existsSync(prevAbs)) {
      try {
        if (fs.readFileSync(prevAbs).equals(buf)) {
          return { file: mapFileRow(existing), changed: false };
        }
      } catch {
        // fall through to upsert
      }
    }
  }

  const file = upsertProjectFileForUser(
    appDb,
    user.tenantId,
    user.id,
    projectId,
    safeName,
    buf,
    att.mime_type || undefined,
    '对话拖入附件同步',
    {
      sourceType: 'upload',
      sourceId: att.id,
      sourceTitle: opts?.sourceTitle || '对话拖入附件',
      updaterName: user.displayName || user.username
    }
  );
  return { file, changed: true };
}

export function syncMessageAttachmentsToProject(
  appDb: AppDatabase,
  user: UserDTO,
  rawContent: string,
  projectId: string | null | undefined,
  opts?: { sourceTitle?: string }
): Array<{ attachmentId: string; file: ProjectFileDTO; changed: boolean }> {
  if (!projectId || !rawContent) return [];
  const match = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/.exec(rawContent);
  if (!match) return [];
  const results: Array<{ attachmentId: string; file: ProjectFileDTO; changed: boolean }> = [];
  try {
    const items = JSON.parse(match[1] || '[]') as Array<{ attachmentId?: string }>;
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    for (const item of items) {
      const attId = typeof item.attachmentId === 'string' ? item.attachmentId.trim() : '';
      if (!attId || seen.has(attId)) continue;
      seen.add(attId);
      const synced = syncChatAttachmentToProject(appDb, user, attId, projectId, opts);
      if (synced) {
        results.push({ attachmentId: attId, ...synced });
      }
    }
  } catch {
    // ignore malformed marker
  }
  return results;
}

export function renameProjectFileForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId: string,
  oldName: string,
  newName: string
): ProjectFileDTO {
  const safeOld = sanitizeFileName(oldName);
  const safeNew = sanitizeFileName(newName);
  const existing = appDb.db
    .prepare('SELECT * FROM project_files WHERE tenant_id = ? AND user_id = ? AND project_id = ? AND name = ?')
    .get(tenantId, userId, projectId, safeOld) as unknown as FileRow | undefined;
  if (!existing) {
    throw new Error(`未找到原文件：${safeOld}`);
  }
  const conflict = appDb.db
    .prepare('SELECT id FROM project_files WHERE project_id = ? AND name = ? AND id != ?')
    .get(projectId, safeNew, existing.id);
  if (conflict) {
    throw new Error(`目标文件名已存在：${safeNew}`);
  }
  const oldAbs = resolveProjectFileAbsPath(appDb, existing);
  const { absPath: newAbs, relPath: newRel } = resolveSafeProjectFilePath(appDb, tenantId, projectId, safeNew);
  if (oldAbs && fs.existsSync(oldAbs)) {
    fs.renameSync(oldAbs, newAbs);
  }
  const ext = extOf(safeNew);
  const mime = guessMime(ext);
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `UPDATE project_files
       SET name = ?, storage_rel_path = ?, ext = ?, mime_type = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(safeNew, newRel, ext, mime, now, existing.id);
  const updated = appDb.db.prepare('SELECT * FROM project_files WHERE id = ?').get(existing.id) as unknown as FileRow;
  return mapFileRow(updated);
}

const IMAGE_EXTENSIONS = new Set(['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG']);
const TABLE_EXTENSIONS = new Set(['CSV', 'XLSX', 'XLS']);

function parseCsvTable(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };
  const parsed = lines.slice(0, 200).map(parseLine);
  return { headers: parsed[0] || [], rows: parsed.slice(1) };
}

function extractXlsxTable(buffer: Buffer): { headers: string[]; rows: string[][] } {
  return extractSpreadsheetPreview(buffer, 200);
}

interface AnnotationRow {
  id: string;
  project_id: string;
  file_id: string;
  file_name: string;
  mode: string;
  anchor_json: string;
  comment: string;
  status: string;
  created_at: string;
}

interface SnapshotRow {
  id: string;
  project_id: string;
  file_id: string;
  file_name: string;
  reason: string;
  before_content: string;
  after_content: string;
  created_at: string;
}

function mapAnnotationRow(row: AnnotationRow): FileAnnotationDTO {
  let anchor: FileAnnotationAnchor = {};
  try {
    anchor = JSON.parse(row.anchor_json) as FileAnnotationAnchor;
  } catch {
    anchor = {};
  }
  return {
    id: row.id,
    projectId: row.project_id,
    fileId: row.file_id,
    fileName: row.file_name,
    mode: (['text', 'box', 'brush', 'cell'].includes(row.mode) ? row.mode : 'text') as AnnotationMode,
    anchor,
    comment: row.comment,
    status: row.status === 'resolved' ? 'resolved' : 'open',
    createdAt: row.created_at
  };
}

function mapSnapshotRow(row: SnapshotRow): FileSnapshotDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    fileId: row.file_id,
    fileName: row.file_name,
    reason: row.reason,
    beforeContent: row.before_content,
    afterContent: row.after_content,
    createdAt: row.created_at
  };
}

function buildTeloAnnotateBridgeScript(): string {
  return `<script data-telo-bridge="1">
/* TeloAnnotateBridge */
(function () {
  if (window.__TeloAnnotateBridge) return;
  window.__TeloAnnotateBridge = true;

  var enabled = false;
  var hoverTarget = null;
  var dragStart = null;
  var isDragging = false;
  var suppressClickUntil = 0;
  var currentPins = [];
  var origin = window.location.origin || '*';

  var styleEl = null;
  var overlayRoot = null;
  var hoverBox = null;
  var hoverPill = null;
  var dragBox = null;
  var pinLayer = null;

  function ensureOverlay() {
    if (!overlayRoot) {
      overlayRoot = document.createElement('div');
      overlayRoot.setAttribute('data-telo-bridge', '1');
      overlayRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;margin:0;padding:0;border:0;';

      hoverBox = document.createElement('div');
      hoverBox.setAttribute('data-telo-bridge', '1');
      hoverBox.style.cssText = 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #f2c238;background:rgba(242,194,56,0.14);border-radius:4px;box-shadow:0 0 0 1px rgba(140,97,6,0.28);transition:left 45ms linear,top 45ms linear,width 45ms linear,height 45ms linear;';

      hoverPill = document.createElement('div');
      hoverPill.setAttribute('data-telo-bridge', '1');
      hoverPill.style.cssText = 'position:fixed;display:none;pointer-events:none;padding:2px 7px;border-radius:999px;background:#1c1917;color:#f5c742;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.28);letter-spacing:0.01em;max-width:260px;overflow:hidden;text-overflow:ellipsis;';

      dragBox = document.createElement('div');
      dragBox.setAttribute('data-telo-bridge', '1');
      dragBox.style.cssText = 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px dashed #e6a817;background:rgba(242,194,56,0.18);border-radius:6px;box-shadow:0 0 0 1px rgba(140,97,6,0.22);';

      overlayRoot.appendChild(hoverBox);
      overlayRoot.appendChild(hoverPill);
      overlayRoot.appendChild(dragBox);
      (document.body || document.documentElement).appendChild(overlayRoot);
    }
    if (!pinLayer) {
      pinLayer = document.createElement('div');
      pinLayer.setAttribute('data-telo-bridge', '1');
      pinLayer.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483641;margin:0;padding:0;border:0;';
      document.documentElement.appendChild(pinLayer);
    }
  }

  function isBridgeNode(node) {
    var cur = node;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute && cur.getAttribute('data-telo-bridge') === '1') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function cssEscapeIdent(str) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(str);
    return String(str).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\\\' + ch; });
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return 'body';
    var tag = String(el.tagName || 'div').toLowerCase();
    if (el.id && /^[a-zA-Z][\\w-]*$/.test(el.id)) {
      return '#' + cssEscapeIdent(el.id);
    }
    var testId = el.getAttribute && el.getAttribute('data-testid');
    if (testId) {
      return '[data-testid="' + String(testId).replace(/"/g, '\\\\"') + '"]';
    }
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      var curTag = String(cur.tagName || '').toLowerCase();
      if (curTag === 'html' || curTag === 'body') {
        parts.unshift(curTag);
        break;
      }
      if (cur.id && /^[a-zA-Z][\\w-]*$/.test(cur.id)) {
        parts.unshift('#' + cssEscapeIdent(cur.id));
        break;
      }
      var clsList = typeof cur.className === 'string'
        ? cur.className.trim().split(/\\s+/).filter(function (c) { return c && /^[a-zA-Z_-][\\w-]*$/.test(c); }).slice(0, 2)
        : [];
      var seg = curTag;
      if (clsList.length > 0) {
        seg += '.' + clsList.map(cssEscapeIdent).join('.');
      }
      var nth = 1;
      var sameCount = 1;
      var sib = cur.previousElementSibling;
      while (sib) {
        if (String(sib.tagName || '').toLowerCase() === curTag) {
          nth += 1;
          sameCount += 1;
        }
        sib = sib.previousElementSibling;
      }
      var nextSib = cur.nextElementSibling;
      while (nextSib) {
        if (String(nextSib.tagName || '').toLowerCase() === curTag) sameCount += 1;
        nextSib = nextSib.nextElementSibling;
      }
      if (sameCount > 1) seg += ':nth-of-type(' + nth + ')';
      parts.unshift(seg);
      cur = cur.parentElement;
      depth += 1;
    }
    return parts.join(' > ') || tag;
  }

  function extractElementText(el) {
    if (!el || el.nodeType !== 1) return '';
    var raw = el.innerText || el.value || (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('title'))) || '';
    return String(raw).replace(/\\s+/g, ' ').trim().slice(0, 120);
  }

  function extractRegionText(x, y, width, height) {
    var x2 = x + width;
    var y2 = y + height;
    var parts = [];
    var seen = {};
    var nodes = document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,a,button,li,td,th,span,label,input,textarea');
    for (var i = 0; i < nodes.length && parts.length < 8; i++) {
      var n = nodes[i];
      if (isBridgeNode(n)) continue;
      var r = n.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (r.right < x || r.left > x2 || r.bottom < y || r.top > y2) continue;
      var t = extractElementText(n);
      if (t && !seen[t]) {
        seen[t] = true;
        parts.push(t);
      }
    }
    return parts.join(' / ').slice(0, 140);
  }

  function hideHover() {
    if (hoverBox) hoverBox.style.display = 'none';
    if (hoverPill) hoverPill.style.display = 'none';
    hoverTarget = null;
  }

  function updateHover(el) {
    if (!el || el.nodeType !== 1 || isBridgeNode(el) || el === document.documentElement) {
      hideHover();
      return;
    }
    ensureOverlay();
    hoverTarget = el;
    var r = el.getBoundingClientRect();
    if (r.width < 2 && r.height < 2) {
      hideHover();
      return;
    }
    hoverBox.style.display = 'block';
    hoverBox.style.left = Math.round(r.left) + 'px';
    hoverBox.style.top = Math.round(r.top) + 'px';
    hoverBox.style.width = Math.max(4, Math.round(r.width)) + 'px';
    hoverBox.style.height = Math.max(4, Math.round(r.height)) + 'px';

    var tag = String(el.tagName || '').toLowerCase();
    var idPart = el.id ? '#' + el.id : '';
    var clsPart = !idPart && typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/)[0]
      : '';
    hoverPill.textContent = tag + idPart + clsPart + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    hoverPill.style.display = 'block';
    var pillTop = r.top > 26 ? r.top - 24 : Math.min(window.innerHeight - 24, r.top + 4);
    var pillLeft = Math.max(4, Math.min(window.innerWidth - 180, r.left));
    hoverPill.style.top = Math.round(pillTop) + 'px';
    hoverPill.style.left = Math.round(pillLeft) + 'px';
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (enabled) {
      ensureOverlay();
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.setAttribute('data-telo-bridge', '1');
        styleEl.textContent = 'html, body, body * { cursor: crosshair !important; }';
        (document.head || document.documentElement).appendChild(styleEl);
      }
    } else {
      hideHover();
      if (dragBox) dragBox.style.display = 'none';
      dragStart = null;
      isDragging = false;
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
        styleEl = null;
      }
    }
  }

  function renderPins(pins) {
    currentPins = Array.isArray(pins) ? pins : [];
    if (currentPins.length === 0) {
      if (pinLayer) pinLayer.innerHTML = '';
      return;
    }
    ensureOverlay();
    pinLayer.innerHTML = '';
    var sx = window.scrollX || document.documentElement.scrollLeft || 0;
    var sy = window.scrollY || document.documentElement.scrollTop || 0;
    for (var i = 0; i < currentPins.length; i++) {
      var p = currentPins[i];
      if (!p) continue;
      var px = null;
      var py = null;
      var bw = 0;
      var bh = 0;
      if (p.mode === 'element' && p.selector) {
        try {
          var target = document.querySelector(p.selector);
          if (target) {
            var tr = target.getBoundingClientRect();
            px = tr.left + sx;
            py = tr.top + sy;
            bw = tr.width;
            bh = tr.height;
          }
        } catch (err) {
          // fallback to saved rect
        }
      }
      if (px === null && p.rect && typeof p.rect.pageX === 'number' && typeof p.rect.pageY === 'number') {
        px = p.rect.pageX;
        py = p.rect.pageY;
        bw = p.rect.width || 0;
        bh = p.rect.height || 0;
      }
      if (px === null) continue;

      if (bw > 4 && bh > 4) {
        var outline = document.createElement('div');
        outline.setAttribute('data-telo-bridge', '1');
        outline.style.cssText = 'position:absolute;box-sizing:border-box;pointer-events:none;' +
          'left:' + Math.round(px) + 'px;top:' + Math.round(py) + 'px;' +
          'width:' + Math.round(bw) + 'px;height:' + Math.round(bh) + 'px;' +
          'border:' + (p.mode === 'region' ? '2px dashed #e6a817' : '1.5px solid #f2c238') + ';' +
          'background:rgba(242,194,56,0.08);border-radius:4px;';
        pinLayer.appendChild(outline);
      }

      var dot = document.createElement('div');
      dot.setAttribute('data-telo-bridge', '1');
      dot.setAttribute('data-telo-pin-index', String(p.index || i + 1));
      var badgeX = p.mode === 'element' && bw > 20 ? px + bw - 11 : px - 10;
      var badgeY = py - 10;
      dot.style.cssText = 'position:absolute;pointer-events:none;width:22px;height:22px;border-radius:999px;' +
        'display:flex;align-items:center;justify-content:center;' +
        'background:#f2c238;color:#1c1917;border:2px solid #ffffff;' +
        'font:700 11px/1 system-ui,-apple-system,sans-serif;' +
        'box-shadow:0 2px 8px rgba(28,25,23,0.32);' +
        'left:' + Math.max(2, Math.round(badgeX)) + 'px;top:' + Math.max(2, Math.round(badgeY)) + 'px;';
      dot.textContent = String(p.index || i + 1);
      pinLayer.appendChild(dot);
    }
  }

  document.addEventListener('mousemove', function (e) {
    if (!enabled) return;
    if (dragStart) {
      var dx = Math.abs(e.clientX - dragStart.x);
      var dy = Math.abs(e.clientY - dragStart.y);
      if (dx >= 10 || dy >= 10) {
        isDragging = true;
        hideHover();
        ensureOverlay();
        var left = Math.min(dragStart.x, e.clientX);
        var top = Math.min(dragStart.y, e.clientY);
        dragBox.style.display = 'block';
        dragBox.style.left = Math.round(left) + 'px';
        dragBox.style.top = Math.round(top) + 'px';
        dragBox.style.width = Math.round(dx) + 'px';
        dragBox.style.height = Math.round(dy) + 'px';
      }
      return;
    }
    var target = e.target;
    if (target && target.nodeType === 3) target = target.parentElement;
    if (target !== hoverTarget) updateHover(target);
  }, true);

  document.addEventListener('mouseleave', function () {
    if (enabled && !dragStart) hideHover();
  }, true);

  document.addEventListener('mousedown', function (e) {
    if (!enabled || e.button !== 0) return;
    var target = e.target;
    if (target && target.nodeType === 3) target = target.parentElement;
    if (isBridgeNode(target)) return;
    e.preventDefault();
    e.stopPropagation();
    dragStart = { x: e.clientX, y: e.clientY, target: target };
    isDragging = false;
  }, true);

  document.addEventListener('mouseup', function (e) {
    if (!enabled || !dragStart) return;
    var start = dragStart;
    var wasDragging = isDragging;
    dragStart = null;
    isDragging = false;
    if (dragBox) dragBox.style.display = 'none';
    e.preventDefault();
    e.stopPropagation();
    suppressClickUntil = Date.now() + 300;

    var sx = window.scrollX || document.documentElement.scrollLeft || 0;
    var sy = window.scrollY || document.documentElement.scrollTop || 0;
    var vw = window.innerWidth || 1;
    var vh = window.innerHeight || 1;

    if (wasDragging) {
      var x = Math.min(start.x, e.clientX);
      var y = Math.min(start.y, e.clientY);
      var w = Math.abs(e.clientX - start.x);
      var h = Math.abs(e.clientY - start.y);
      if (w >= 10 && h >= 10) {
        var regionText = extractRegionText(x, y, w, h);
        window.parent.postMessage({
          type: 'telo:region-picked',
          rect: {
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(w),
            height: Math.round(h),
            pageX: Math.round(x + sx),
            pageY: Math.round(y + sy),
            viewportWidth: vw,
            viewportHeight: vh
          },
          elementText: regionText
        }, origin);
      }
      return;
    }

    var el = start.target;
    if (!el || el.nodeType !== 1 || isBridgeNode(el)) return;
    var r = el.getBoundingClientRect();
    window.parent.postMessage({
      type: 'telo:element-picked',
      selector: buildSelector(el),
      tagName: String(el.tagName || '').toLowerCase(),
      elementText: extractElementText(el),
      rect: {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
        pageX: Math.round(r.left + sx),
        pageY: Math.round(r.top + sy),
        viewportWidth: vw,
        viewportHeight: vh
      }
    }, origin);
  }, true);

  document.addEventListener('click', function (e) {
    if (!enabled && Date.now() > suppressClickUntil) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
  }, true);

  document.addEventListener('keydown', function (e) {
    if (enabled && e.key === 'Escape') {
      dragStart = null;
      isDragging = false;
      if (dragBox) dragBox.style.display = 'none';
      window.parent.postMessage({ type: 'telo:annotate-escape' }, origin);
    }
  }, true);

  window.addEventListener('resize', function () {
    if (currentPins.length > 0) renderPins(currentPins);
  });

  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    var msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'telo:set-annotate') {
      setEnabled(Boolean(msg.enabled));
    } else if (msg.type === 'telo:render-pins') {
      renderPins(msg.pins);
    }
  });

  try {
    window.parent.postMessage({ type: 'telo:bridge-ready', title: document.title || '' }, origin);
  } catch (err) {
    // ignore standalone open
  }
})();
</script>`;
}

export function injectTeloAnnotateBridge(html: string): string {
  if (html.includes('/* TeloAnnotateBridge */')) return html;
  const script = buildTeloAnnotateBridgeScript();
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, () => `${script}\n</body>`);
  }
  if (/<\/html>/i.test(html)) {
    return html.replace(/<\/html>/i, () => `${script}\n</html>`);
  }
  return `${html}\n${script}`;
}

export function createProjectsRouter(appDb: AppDatabase): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 }
  });

  function assertOwnedProject(tenantId: string, userId: string, projectId: string): ProjectRow | null {
    const row = appDb.db
      .prepare('SELECT * FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(projectId, tenantId, userId) as ProjectRow | undefined;
    return row ?? null;
  }

  router.get('/projects', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const groupRows = appDb.db
      .prepare(
        'SELECT * FROM project_groups WHERE tenant_id = ? AND user_id = ? ORDER BY sort_order ASC, created_at ASC'
      )
      .all(user.tenantId, user.id) as unknown as GroupRow[];

    const projectRows = appDb.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM project_files f WHERE f.project_id = p.id) AS file_count
         FROM projects p
         WHERE p.tenant_id = ? AND p.user_id = ?
         ORDER BY COALESCE(p.pinned, 0) DESC, p.created_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as ProjectRow[];

    const groups: ProjectGroupDTO[] = groupRows.map(g => ({
      id: g.id,
      name: g.name,
      collapsed: Boolean(g.collapsed),
      sortOrder: g.sort_order,
      createdAt: g.created_at
    }));

    const projects: ProjectDTO[] = projectRows.map(p => ({
      id: p.id,
      groupId: p.group_id,
      name: p.name,
      description: p.description,
      fileCount: Number(p.file_count ?? 0),
      isBotWorkspace: Boolean(p.is_bot_workspace),
      ownerBotId: p.owner_bot_id || null,
      localPath: p.local_path || null,
      pinned: Boolean(p.pinned),
      createdAt: p.created_at
    }));

    res.json({ groups, projects });
  });

  router.post('/project-groups', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const name = String((req.body as { name?: string })?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '请输入项目分组名称' });
      return;
    }
    const id = newId('pgrp');
    const now = new Date().toISOString();
    const countRow = appDb.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_groups WHERE tenant_id = ? AND user_id = ?')
      .get(user.tenantId, user.id) as { cnt: number };

    appDb.db
      .prepare(
        `INSERT INTO project_groups (id, tenant_id, user_id, name, collapsed, sort_order, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .run(id, user.tenantId, user.id, name, Number(countRow?.cnt ?? 0), now);

    const group: ProjectGroupDTO = {
      id,
      name,
      collapsed: false,
      sortOrder: Number(countRow?.cnt ?? 0),
      createdAt: now
    };
    res.status(201).json({ group });
  });

  router.patch('/project-groups/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM project_groups WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as GroupRow | undefined;
    if (!existing) {
      res.status(404).json({ error: '未找到该项目分组' });
      return;
    }
    const body = (req.body || {}) as { name?: string; collapsed?: boolean };
    const name = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    const collapsed = body.collapsed !== undefined ? (body.collapsed ? 1 : 0) : existing.collapsed;

    appDb.db
      .prepare('UPDATE project_groups SET name = ?, collapsed = ? WHERE id = ?')
      .run(name, collapsed, existing.id);

    res.json({
      group: {
        id: existing.id,
        name,
        collapsed: Boolean(collapsed),
        sortOrder: existing.sort_order,
        createdAt: existing.created_at
      } satisfies ProjectGroupDTO
    });
  });

  router.delete('/project-groups/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    appDb.db
      .prepare('UPDATE projects SET group_id = NULL WHERE group_id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.id, user.tenantId, user.id);
    appDb.db
      .prepare('DELETE FROM project_groups WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.id, user.tenantId, user.id);
    res.json({ ok: true });
  });

  router.post('/projects', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as {
      name?: string;
      groupId?: string | null;
      description?: string;
      localPath?: string | null;
    };
    const name = (body.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '请输入项目名称' });
      return;
    }
    const groupId = body.groupId ? String(body.groupId).trim() : null;
    if (groupId) {
      const grp = appDb.db
        .prepare('SELECT id FROM project_groups WHERE id = ? AND tenant_id = ? AND user_id = ?')
        .get(groupId, user.tenantId, user.id);
      if (!grp) {
        res.status(400).json({ error: '指定的项目分组不存在' });
        return;
      }
    }

    let resolvedLocalPath: string | null = null;
    if (typeof body.localPath === 'string' && body.localPath.trim()) {
      if (!isDesktopRuntime()) {
        res.status(400).json({ error: '本机文件夹直连仅在 Telo 桌面端可用' });
        return;
      }
      try {
        resolvedLocalPath = validateLocalFolderPath(body.localPath);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '本机目录无效' });
        return;
      }
    }

    const id = newId('proj');
    const now = new Date().toISOString();
    const description = (body.description || '').trim();

    appDb.db
      .prepare(
        `INSERT INTO projects (id, tenant_id, user_id, group_id, name, description, local_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, user.tenantId, user.id, groupId, name, description, resolvedLocalPath, now);

    getProjectWorkspaceDir(appDb, user.tenantId, id);
    if (resolvedLocalPath) {
      syncMountedLocalProjectFiles(appDb, user.tenantId, user.id, id);
    }
    const countRow = appDb.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_files WHERE project_id = ?')
      .get(id) as { cnt: number };

    const project: ProjectDTO = {
      id,
      groupId,
      name,
      description,
      fileCount: Number(countRow?.cnt ?? 0),
      localPath: resolvedLocalPath,
      createdAt: now
    };
    res.status(201).json({ project });
  });

  router.patch('/projects/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.id);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const body = (req.body || {}) as {
      name?: string;
      description?: string;
      groupId?: string | null;
      localPath?: string | null;
      pinned?: boolean;
    };

    const nextName = body.name !== undefined ? body.name.trim() || proj.name : proj.name;
    const nextDesc = body.description !== undefined ? body.description.trim() : proj.description;
    const nextPinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : Number(proj.pinned ?? 0);
    let nextGroupId = proj.group_id;
    if (body.groupId !== undefined) {
      const g = body.groupId ? String(body.groupId).trim() : null;
      if (g) {
        const grp = appDb.db
          .prepare('SELECT id FROM project_groups WHERE id = ? AND tenant_id = ? AND user_id = ?')
          .get(g, user.tenantId, user.id);
        if (!grp) {
          res.status(400).json({ error: '指定的项目分组不存在' });
          return;
        }
      }
      nextGroupId = g;
    }

    let nextLocalPath: string | null = proj.local_path || null;
    if (body.localPath !== undefined) {
      if (body.localPath === null || String(body.localPath).trim() === '') {
        nextLocalPath = null;
      } else {
        if (!isDesktopRuntime()) {
          res.status(400).json({ error: '本机文件夹直连仅在 Telo 桌面端可用' });
          return;
        }
        try {
          nextLocalPath = validateLocalFolderPath(String(body.localPath));
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : '本机目录无效' });
          return;
        }
      }
    }

    appDb.db
      .prepare('UPDATE projects SET name = ?, description = ?, group_id = ?, local_path = ?, pinned = ? WHERE id = ?')
      .run(nextName, nextDesc, nextGroupId, nextLocalPath, nextPinned, proj.id);

    if (nextLocalPath) {
      syncMountedLocalProjectFiles(appDb, user.tenantId, user.id, proj.id);
    }

    const countRow = appDb.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_files WHERE project_id = ?')
      .get(proj.id) as { cnt: number };

    const updated: ProjectDTO = {
      id: proj.id,
      groupId: nextGroupId,
      name: nextName,
      description: nextDesc,
      fileCount: Number(countRow?.cnt ?? 0),
      isBotWorkspace: Boolean(proj.is_bot_workspace),
      ownerBotId: proj.owner_bot_id || null,
      localPath: nextLocalPath,
      pinned: Boolean(nextPinned),
      createdAt: proj.created_at
    };
    res.json({ project: updated });
  });

  router.get('/projects/:id/local-path', (req: AuthedRequest, res) => {
    if (!isDesktopRuntime()) {
      res.status(400).json({ error: '本机文件夹打开仅在 Telo 桌面端可用' });
      return;
    }
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.id);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const mounted = getProjectMountedLocalPath(appDb, user.tenantId, proj.id);
    const folderPath = mounted || getProjectWorkspaceDir(appDb, user.tenantId, proj.id);
    const payload: ProjectLocalPathResponse = {
      projectId: proj.id,
      name: proj.name,
      folderPath,
      mountedLocal: Boolean(mounted),
      exists: fs.existsSync(folderPath)
    };
    res.json(payload);
  });

  router.delete('/projects/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.id);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    appDb.db.prepare('DELETE FROM project_files WHERE project_id = ?').run(proj.id);
    appDb.db
      .prepare('UPDATE chat_sessions SET project_id = NULL WHERE project_id = ? AND user_id = ?')
      .run(proj.id, user.id);
    appDb.db.prepare('DELETE FROM projects WHERE id = ?').run(proj.id);

    // Only remove Telo's managed uploads directory; NEVER delete a user-mounted local disk folder
    const dir = path.resolve(appDb.uploadsDir, user.tenantId, proj.id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  });

  router.get('/projects/:projectId/files', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.projectId);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    res.json({ files: listProjectFilesForUser(appDb, user.tenantId, user.id, proj.id) });
  });

  router.post('/projects/:projectId/files', upload.single('file'), (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.projectId);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }

    try {
      if (req.file) {
        // Handle UTF-8 filenames properly on multipart upload
        let originalName = req.file.originalname;
        try {
          const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
          if (!decoded.includes('\ufffd')) originalName = decoded;
        } catch {
          // keep original
        }
        const file = upsertProjectFileForUser(
          appDb,
          user.tenantId,
          user.id,
          proj.id,
          originalName,
          req.file.buffer,
          req.file.mimetype
        );
        res.status(201).json({ file });
        return;
      }

      const body = (req.body || {}) as { name?: string; content?: string };
      const name = (body.name || '').trim();
      if (!name) {
        res.status(400).json({ error: '请提供文件名称或选择要上传的文件' });
        return;
      }
      const content = typeof body.content === 'string' ? body.content : '';
      const file = upsertProjectFileForUser(
        appDb,
        user.tenantId,
        user.id,
        proj.id,
        name,
        Buffer.from(content, 'utf8')
      );
      res.status(201).json({ file });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存文件失败' });
    }
  });

  router.get('/projects/:projectId/files/:fileId/local-path', (req: AuthedRequest, res) => {
    if (!isDesktopRuntime()) {
      res.status(400).json({ error: '本机路径定位仅在 Telo 桌面端可用' });
      return;
    }
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath) {
      res.status(404).json({ error: '文件实体路径不可用' });
      return;
    }
    const payload: ProjectFileLocalPathResponse = {
      fileId: row.id,
      projectId: row.project_id,
      name: row.name,
      absPath,
      folderPath: path.dirname(absPath),
      exists: fs.existsSync(absPath),
      mountedLocal: row.storage_rel_path.startsWith(LOCAL_STORAGE_PREFIX)
    };
    res.json(payload);
  });

  router.get('/projects/:projectId/files/:fileId/content', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在，可能已被移走' });
      return;
    }

    const isText = TEXT_EXTENSIONS.has(row.ext) || row.mime_type.startsWith('text/');
    const content = isText ? fs.readFileSync(absPath, 'utf8') : '';
    const payload: ProjectFileContentResponse = {
      file: mapFileRow(row),
      content,
      isText
    };
    res.json(payload);
  });

  router.get('/projects/:projectId/files/:fileId/download', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    res.download(absPath, row.name);
  });

  router.delete('/projects/:projectId/files/:fileId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    appDb.db.prepare('DELETE FROM project_files WHERE id = ?').run(row.id);
    appDb.db.prepare('DELETE FROM file_annotations WHERE file_id = ?').run(row.id);
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (absPath && fs.existsSync(absPath)) {
      fs.rmSync(absPath, { force: true });
    }
    res.json({ ok: true });
  });

  // v0.3.0 Multimodal Preview (MD/TXT/DOCX/PDF/Image/CSV/XLSX)
  router.get('/projects/:projectId/files/:fileId/preview', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    const ext = row.ext.toUpperCase();
    const rawUrl = `/api/projects/${encodeURIComponent(row.project_id)}/files/${encodeURIComponent(row.id)}/raw`;
    const buf = fs.readFileSync(absPath);

    let kind: PreviewFileKind = 'binary';
    let content = '';
    let isText = false;
    let table: { headers: string[]; rows: string[][] } | undefined;
    let spreadsheet: ProjectFilePreviewResponse['spreadsheet'];
    let docxPreview: ProjectFilePreviewResponse['docxPreview'];

    const reqSheet = typeof req.query.sheet === 'string' && req.query.sheet.trim() ? req.query.sheet.trim() : undefined;
    const reqOffset = Number.isFinite(Number(req.query.offset)) ? Math.max(0, Number(req.query.offset)) : 0;
    const reqLimit = Number.isFinite(Number(req.query.limit)) && Number(req.query.limit) > 0
      ? Math.min(300, Math.max(10, Number(req.query.limit)))
      : 100;

    if (IMAGE_EXTENSIONS.has(ext) || row.mime_type.startsWith('image/')) {
      kind = 'image';
    } else if (TABLE_EXTENSIONS.has(ext)) {
      kind = 'table';
      if (ext === 'CSV') {
        content = decodeTextBufferSmart(buf);
        isText = true;
        table = parseCsvTable(content);
      } else {
        spreadsheet =
          extractSpreadsheetFullPreview(buf, {
            sheet: reqSheet,
            offset: reqOffset,
            limit: reqLimit,
            editable: ext === 'XLSX'
          }) || undefined;
        if (spreadsheet && spreadsheet.sheet.rows.length > 0) {
          const firstRow = spreadsheet.sheet.rows[0]!;
          table = {
            headers: firstRow.cells.map((c) => c.value),
            rows: spreadsheet.sheet.rows.slice(1).map((r) => r.cells.map((c) => c.value))
          };
        } else {
          table = extractXlsxTable(buf);
        }
      }
    } else if (ext === 'DOCX' || ext === 'DOC') {
      kind = 'docx';
      content = await extractTextForIndexingAsync(row.name, buf);
      isText = content.length > 0;
      if (ext === 'DOCX') {
        docxPreview = extractDocxStructuredPreview(buf) || undefined;
      }
    } else if (ext === 'PDF') {
      kind = 'pdf';
      content = await extractTextForIndexingAsync(row.name, buf);
      isText = content.length > 0;
    } else if (ext === 'PPT') {
      content = await extractTextForIndexingAsync(row.name, buf);
      kind = content.length > 0 ? 'text' : 'binary';
      isText = content.length > 0;
    } else if (ext === 'PPTX') {
      kind = 'pptx';
      isText = false;
    } else if (ext === 'MD' || ext === 'MARKDOWN') {
      kind = 'markdown';
      content = decodeTextBufferSmart(buf);
      isText = true;
    } else if (TEXT_EXTENSIONS.has(ext) || row.mime_type.startsWith('text/')) {
      kind = 'text';
      content = decodeTextBufferSmart(buf);
      isText = true;
    }

    const payload: ProjectFilePreviewResponse = {
      file: mapFileRow(row),
      kind,
      content,
      isText,
      rawUrl,
      table,
      ...(spreadsheet ? { spreadsheet } : {}),
      ...(docxPreview ? { docxPreview } : {})
    };
    res.json(payload);
  });

  // Zero-LLM lossless Excel single/multi-cell direct edit (preserves styles, formulas, all sheets & auto-saves binary snapshot)
  router.post('/projects/:projectId/files/:fileId/xlsx-patch', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该表格文件' });
      return;
    }
    if (row.ext.toUpperCase() !== 'XLSX') {
      res.status(400).json({ error: '仅支持对 .xlsx 电子表格执行无损单元格直改' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    const body = (req.body || {}) as Partial<XlsxPatchRequest>;
    if (!Array.isArray(body.edits) || body.edits.length === 0) {
      res.status(400).json({ error: '请至少提供一项单元格修改内容' });
      return;
    }
    try {
      const prevBuf = fs.readFileSync(absPath);
      const patched = await patchXlsxCellsBuffer(prevBuf, body.edits);
      const saved = upsertProjectFileForUser(
        appDb,
        user.tenantId,
        user.id,
        row.project_id,
        row.name,
        patched.buffer,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body.reason || `站内修改表格（${patched.applied.map((a) => `${a.sheet}!${a.cell}`).slice(0, 4).join('、')}）`,
        {
          sourceType: 'upload',
          sourceTitle: '站内表格微调',
          updaterName: user.displayName || user.username
        }
      );
      const activeSheetHint = body.edits[0]?.sheet;
      const spreadsheet = extractSpreadsheetFullPreview(patched.buffer, {
        sheet: activeSheetHint,
        offset: 0,
        limit: 100,
        editable: true
      });
      const payload: XlsxPatchResponse = {
        file: saved,
        applied: patched.applied,
        spreadsheet
      };
      res.json(payload);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '修改单元格失败' });
    }
  });

  // Zero-LLM instant PPTX edit (rename text, delete/reorder slides, switch theme with automatic binary snapshot)
  router.post('/projects/:projectId/files/:fileId/pptx-edit', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该演示文稿文件' });
      return;
    }
    if (row.ext.toUpperCase() !== 'PPTX') {
      res.status(400).json({ error: '仅支持对 .pptx 演示文稿执行站内精修' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    const body = (req.body || {}) as Partial<PptxDirectEditRequest>;
    const operations = Array.isArray(body.operations) ? (body.operations as PptxEditOperation[]) : [];
    if (operations.length === 0) {
      res.status(400).json({ error: '请至少提供一项 PPT 修改指令' });
      return;
    }
    try {
      const prevBuf = fs.readFileSync(absPath);
      const nextBuf = editPptxBuffer(prevBuf, operations);
      const saved = upsertProjectFileForUser(
        appDb,
        user.tenantId,
        user.id,
        row.project_id,
        row.name,
        nextBuf,
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        body.reason || '站内 PPT 瞬时精修',
        {
          sourceType: 'upload',
          sourceTitle: '站内 PPT 精修',
          updaterName: user.displayName || user.username
        }
      );
      const parsed = parsePptxBuffer(nextBuf);
      const deck: PptxDeckPreviewResponse = {
        file: saved,
        title: parsed.title,
        theme: parsed.theme,
        palette: parsed.palette,
        slideCount: parsed.slideCount,
        widthEmu: parsed.widthEmu,
        heightEmu: parsed.heightEmu,
        isTeloNative: parsed.isTeloNative,
        slides: parsed.slides,
        downloadUrl: `/api/projects/${encodeURIComponent(row.project_id)}/files/${encodeURIComponent(saved.id)}/download`
      };
      const payload: PptxDirectEditResponse = { file: saved, deck };
      res.json(payload);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '站内修改 PPT 失败' });
    }
  });

  // v0.9.0 PPTX Structured Slide-by-Slide Preview API
  router.get('/projects/:projectId/files/:fileId/pptx-slides', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该演示文稿文件' });
      return;
    }
    if (row.ext.toUpperCase() !== 'PPTX') {
      res.status(400).json({ error: '仅支持解析 .pptx 格式的演示文稿' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    try {
      const buf = fs.readFileSync(absPath);
      const parsed = parsePptxBuffer(buf);
      const payload: PptxDeckPreviewResponse = {
        file: mapFileRow(row),
        title: parsed.title,
        theme: parsed.theme,
        palette: parsed.palette,
        slideCount: parsed.slideCount,
        widthEmu: parsed.widthEmu,
        heightEmu: parsed.heightEmu,
        isTeloNative: parsed.isTeloNative,
        slides: parsed.slides,
        downloadUrl: `/api/projects/${encodeURIComponent(row.project_id)}/files/${encodeURIComponent(row.id)}/download`
      };
      res.json(payload);
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? `解析 .pptx 失败：${err.message}` : '无法解析该 .pptx 文件'
      });
    }
  });

  // v0.9.0 Native live HTML preview with dormant TeloAnnotateBridge injection
  router.get('/projects/:projectId/files/:fileId/raw-preview', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.projectId);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目或无访问权限' });
      return;
    }
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const extLower = String(row.ext || path.extname(row.name).replace(/^\./, '')).toLowerCase();
    const nameExtLower = path.extname(row.name).toLowerCase();
    if (
      (extLower !== 'html' && extLower !== 'htm') ||
      (nameExtLower && nameExtLower !== '.html' && nameExtLower !== '.htm')
    ) {
      res.status(400).json({ error: '仅支持实时网页预览 .html 或 .htm 文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    const rawHtml = fs.readFileSync(absPath, 'utf8');
    const injectedHtml = injectTeloAnnotateBridge(rawHtml);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(injectedHtml);
  });

  // Inline raw file stream (for images / media preview inside authenticated session)
  router.get('/projects/:projectId/files/:fileId/raw', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该文件' });
      return;
    }
    const absPath = resolveProjectFileAbsPath(appDb, row);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: '文件实体不存在' });
      return;
    }
    const ext = row.ext.toUpperCase();
    const mime =
      ext === 'PDF'
        ? 'application/pdf'
        : ext === 'SVG'
          ? 'image/svg+xml'
          : ext === 'WEBP'
            ? 'image/webp'
            : ext === 'GIF'
              ? 'image/gif'
              : row.mime_type || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    const disp = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disp}; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    res.sendFile(absPath);
  });

  // v0.3.0 File Annotations Sidecar
  router.get('/projects/:projectId/annotations', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.projectId);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const rows = appDb.db
      .prepare('SELECT * FROM file_annotations WHERE project_id = ? AND tenant_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(proj.id, user.tenantId, user.id) as unknown as AnnotationRow[];
    res.json({ annotations: rows.map(mapAnnotationRow) });
  });

  router.post('/projects/:projectId/files/:fileId/annotations', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const fileRow = appDb.db
      .prepare('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.fileId, req.params.projectId, user.tenantId, user.id) as unknown as FileRow | undefined;
    if (!fileRow) {
      res.status(404).json({ error: '未找到该项目文件' });
      return;
    }
    const body = (req.body || {}) as Partial<CreateFileAnnotationRequest>;
    const comment = String(body.comment || '').trim();
    if (!comment) {
      res.status(400).json({ error: '请输入评论意见' });
      return;
    }
    const mode: AnnotationMode = ['text', 'box', 'brush', 'cell'].includes(String(body.mode))
      ? (body.mode as AnnotationMode)
      : 'text';
    const id = newId('ann');
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO file_annotations (id, tenant_id, user_id, project_id, file_id, file_name, mode, anchor_json, comment, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(id, user.tenantId, user.id, fileRow.project_id, fileRow.id, fileRow.name, mode, JSON.stringify(body.anchor || {}), comment, now);

    const created = appDb.db.prepare('SELECT * FROM file_annotations WHERE id = ?').get(id) as unknown as AnnotationRow;
    res.status(201).json({ annotation: mapAnnotationRow(created) });
  });

  router.patch('/projects/:projectId/annotations/:annotationId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM file_annotations WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.annotationId, req.params.projectId, user.tenantId, user.id) as unknown as AnnotationRow | undefined;
    if (!existing) {
      res.status(404).json({ error: '未找到该条评论' });
      return;
    }
    const body = (req.body || {}) as { status?: 'open' | 'resolved'; comment?: string };
    const status = body.status === 'resolved' || body.status === 'open' ? body.status : existing.status;
    const comment = body.comment !== undefined ? body.comment.trim() || existing.comment : existing.comment;
    appDb.db
      .prepare('UPDATE file_annotations SET status = ?, comment = ? WHERE id = ?')
      .run(status, comment, existing.id);
    const updated = appDb.db.prepare('SELECT * FROM file_annotations WHERE id = ?').get(existing.id) as unknown as AnnotationRow;
    res.json({ annotation: mapAnnotationRow(updated) });
  });

  router.delete('/projects/:projectId/annotations/:annotationId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const info = appDb.db
      .prepare('DELETE FROM file_annotations WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.annotationId, req.params.projectId, user.tenantId, user.id);
    if (!info.changes) {
      res.status(404).json({ error: '未找到该条评论' });
      return;
    }
    res.json({ ok: true });
  });

  // v0.3.0 File Revision Snapshots & 1-Click Rollback ("审阅" tab)
  router.get('/projects/:projectId/snapshots', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const proj = assertOwnedProject(user.tenantId, user.id, req.params.projectId);
    if (!proj) {
      res.status(404).json({ error: '未找到该项目' });
      return;
    }
    const rows = appDb.db
      .prepare('SELECT * FROM file_snapshots WHERE project_id = ? AND tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(proj.id, user.tenantId, user.id) as unknown as SnapshotRow[];
    res.json({ snapshots: rows.map(mapSnapshotRow) });
  });

  router.post('/projects/:projectId/snapshots/:snapshotId/rollback', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const snap = appDb.db
      .prepare('SELECT * FROM file_snapshots WHERE id = ? AND project_id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.snapshotId, req.params.projectId, user.tenantId, user.id) as unknown as SnapshotRow | undefined;
    if (!snap) {
      res.status(404).json({ error: '未找到该历史快照' });
      return;
    }
    const binBackupPath = path.resolve(appDb.uploadsDir, '_snapshots', `${snap.id}.bin`);
    const restoreBuf = fs.existsSync(binBackupPath)
      ? fs.readFileSync(binBackupPath)
      : Buffer.from(snap.before_content, 'utf8');
    const restored = upsertProjectFileForUser(
      appDb,
      user.tenantId,
      user.id,
      snap.project_id,
      snap.file_name,
      restoreBuf,
      undefined,
      `回退至改前版本（${snap.created_at.slice(11, 19)}）`
    );
    res.json({ file: restored, snapshot: mapSnapshotRow(snap) });
  });

  // ============================================================================
  // v0.11.2: Isolated Chat / Message Attachments (Context-Only, Not in Project Files)
  // ============================================================================
  interface ChatAttachmentRow {
    id: string;
    tenant_id: string;
    user_id: string;
    name: string;
    ext: string;
    mime_type: string;
    size_bytes: number;
    storage_rel_path: string;
    extracted_text: string;
    created_at: string;
  }

  function mapChatAttachmentRow(row: ChatAttachmentRow): ChatAttachmentDTO {
    const ext = (row.ext || 'FILE').toUpperCase();
    return {
      id: row.id,
      name: row.name,
      ext,
      mimeType: row.mime_type || 'application/octet-stream',
      sizeBytes: Number(row.size_bytes || 0),
      isImage: IMAGE_EXTENSIONS.has(ext) || String(row.mime_type || '').startsWith('image/'),
      rawUrl: `/api/attachments/${encodeURIComponent(row.id)}/raw`,
      textLength: (row.extracted_text || '').length,
      createdAt: row.created_at
    };
  }

  router.post('/attachments/upload', upload.single('file'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!req.file) {
      res.status(400).json({ error: '请选择要发送的附件文件' });
      return;
    }
    try {
      let originalName = req.file.originalname || 'attachment';
      try {
        const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
        if (!decoded.includes('\ufffd')) originalName = decoded;
      } catch {
        // keep original
      }
      const safeName = sanitizeFileName(originalName);
      const ext = (path.extname(safeName).replace(/^\./, '').toUpperCase() || 'FILE').slice(0, 16);
      const id = newId('att');
      const relPath = path.posix.join('_chat_attachments', user.tenantId, user.id, `${id}_${safeName}`);
      const absPath = path.resolve(appDb.uploadsDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, req.file.buffer);

      let extractedText = '';
      const isImg = IMAGE_EXTENSIONS.has(ext) || String(req.file.mimetype || '').startsWith('image/');
      if (!isImg) {
        try {
          if (ext === 'PPTX') {
            extractedText = formatPptxOutlineText(parsePptxBuffer(req.file.buffer)).slice(0, 60000);
          } else {
            extractedText = (await extractTextForIndexingAsync(safeName, req.file.buffer)).slice(0, 60000);
          }
        } catch {
          extractedText = '';
        }
      }

      const now = new Date().toISOString();
      const mimeType = req.file.mimetype || 'application/octet-stream';
      appDb.db
        .prepare(
          `INSERT INTO chat_attachments
           (id, tenant_id, user_id, name, ext, mime_type, size_bytes, storage_rel_path, extracted_text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          user.tenantId,
          user.id,
          safeName,
          ext,
          mimeType,
          req.file.buffer.length,
          relPath,
          extractedText,
          now
        );

      const row: ChatAttachmentRow = {
        id,
        tenant_id: user.tenantId,
        user_id: user.id,
        name: safeName,
        ext,
        mime_type: mimeType,
        size_bytes: req.file.buffer.length,
        storage_rel_path: relPath,
        extracted_text: extractedText,
        created_at: now
      };

      const bodyObj = (req.body || {}) as Record<string, unknown>;
      const queryObj = (req.query || {}) as Record<string, unknown>;
      const reqProjectId = String(bodyObj.projectId || queryObj.projectId || '').trim();
      const reqChannelId = String(bodyObj.channelId || queryObj.channelId || '').trim();
      const reqSessionId = String(bodyObj.sessionId || queryObj.sessionId || '').trim();
      const reqBotId = String(bodyObj.botId || queryObj.botId || '').trim();

      const targetProj = resolveUploadTargetProject(appDb, user, {
        projectId: reqProjectId || undefined,
        channelId: reqChannelId || undefined,
        sessionId: reqSessionId || undefined,
        botId: reqBotId || undefined
      });
      const dto = mapChatAttachmentRow(row);
      if (targetProj) {
        const synced = syncChatAttachmentToProject(appDb, user, id, targetProj.projectId, {
          sourceTitle: targetProj.sourceTitle
        });
        if (synced) {
          dto.syncedProjectId = targetProj.projectId;
          dto.syncedProjectName = targetProj.projectName;
          dto.syncedFileId = synced.file.id;
          dto.syncedFileName = synced.file.name;
        }
      }
      res.status(201).json({ attachment: dto });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '上传对话附件失败' });
    }
  });

  router.get('/attachments/:attachmentId/raw', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.attachmentId, user.tenantId, user.id) as unknown as ChatAttachmentRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该附件' });
      return;
    }
    const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: '附件文件不存在' });
      return;
    }
    res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
    const disp = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disp}; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    res.sendFile(absPath);
  });

  router.get('/attachments/:attachmentId/preview', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.attachmentId, user.tenantId, user.id) as unknown as ChatAttachmentRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该附件' });
      return;
    }
    const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: '附件文件不存在' });
      return;
    }
    const ext = row.ext.toUpperCase();
    const rawUrl = `/api/attachments/${encodeURIComponent(row.id)}/raw`;
    const buf = fs.readFileSync(absPath);

    let kind: PreviewFileKind = 'binary';
    let content = '';
    let isText = false;
    let table: { headers: string[]; rows: string[][] } | undefined;
    let spreadsheet: ChatAttachmentPreviewResponse['spreadsheet'];
    let docxPreview: ChatAttachmentPreviewResponse['docxPreview'];
    let pptxDeck: PptxDeckPreviewResponse | undefined;

    const reqSheet = typeof req.query.sheet === 'string' && req.query.sheet.trim() ? req.query.sheet.trim() : undefined;
    const reqOffset = Number.isFinite(Number(req.query.offset)) ? Math.max(0, Number(req.query.offset)) : 0;
    const reqLimit = Number.isFinite(Number(req.query.limit)) && Number(req.query.limit) > 0
      ? Math.min(300, Math.max(10, Number(req.query.limit)))
      : 100;

    if (IMAGE_EXTENSIONS.has(ext) || row.mime_type.startsWith('image/')) {
      kind = 'image';
    } else if (TABLE_EXTENSIONS.has(ext)) {
      kind = 'table';
      if (ext === 'CSV') {
        content = decodeTextBufferSmart(buf);
        isText = true;
        table = parseCsvTable(content);
      } else {
        spreadsheet =
          extractSpreadsheetFullPreview(buf, {
            sheet: reqSheet,
            offset: reqOffset,
            limit: reqLimit,
            editable: false
          }) || undefined;
        if (spreadsheet && spreadsheet.sheet.rows.length > 0) {
          const firstRow = spreadsheet.sheet.rows[0]!;
          table = {
            headers: firstRow.cells.map((c) => c.value),
            rows: spreadsheet.sheet.rows.slice(1).map((r) => r.cells.map((c) => c.value))
          };
        } else {
          table = extractXlsxTable(buf);
        }
      }
    } else if (ext === 'DOCX' || ext === 'DOC') {
      kind = 'docx';
      content = row.extracted_text || (await extractTextForIndexingAsync(row.name, buf));
      isText = content.length > 0;
      if (ext === 'DOCX') {
        docxPreview = extractDocxStructuredPreview(buf) || undefined;
      }
    } else if (ext === 'PDF') {
      kind = 'pdf';
      content = row.extracted_text || (await extractTextForIndexingAsync(row.name, buf));
      isText = content.length > 0;
    } else if (ext === 'PPT') {
      content = row.extracted_text || (await extractTextForIndexingAsync(row.name, buf));
      kind = content.length > 0 ? 'text' : 'binary';
      isText = content.length > 0;
    } else if (ext === 'PPTX') {
      kind = 'pptx';
      try {
        const parsed = parsePptxBuffer(buf);
        pptxDeck = {
          file: {
            id: row.id,
            projectId: '',
            name: row.name,
            ext: row.ext,
            mimeType: row.mime_type,
            sizeBytes: row.size_bytes,
            updatedAt: row.created_at
          },
          title: parsed.title,
          theme: parsed.theme,
          palette: parsed.palette,
          slideCount: parsed.slideCount,
          widthEmu: parsed.widthEmu,
          heightEmu: parsed.heightEmu,
          isTeloNative: parsed.isTeloNative,
          slides: parsed.slides,
          downloadUrl: `${rawUrl}?download=1`
        };
      } catch {
        content = row.extracted_text || '';
        isText = content.length > 0;
      }
    } else if (ext === 'MD' || ext === 'MARKDOWN') {
      kind = 'markdown';
      content = decodeTextBufferSmart(buf);
      isText = true;
    } else if (TEXT_EXTENSIONS.has(ext) || row.mime_type.startsWith('text/')) {
      kind = 'text';
      content = decodeTextBufferSmart(buf);
      isText = true;
    } else if (row.extracted_text) {
      kind = 'text';
      content = row.extracted_text;
      isText = true;
    }

    const payload: ChatAttachmentPreviewResponse = {
      attachment: mapChatAttachmentRow(row),
      kind,
      content,
      isText,
      rawUrl,
      table,
      ...(spreadsheet ? { spreadsheet } : {}),
      ...(docxPreview ? { docxPreview } : {}),
      pptxDeck
    };
    res.json(payload);
  });

  return router;
}
