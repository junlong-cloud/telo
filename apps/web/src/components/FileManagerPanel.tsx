import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnnotationMode,
  BrowserStateDTO,
  ChatAttachmentPreviewResponse,
  FileAnnotationAnchor,
  FileAnnotationDTO,
  FileSnapshotDTO,
  KbCitationResolveResponse,
  KnowledgeBaseDTO,
  ProjectDTO,
  ProjectFileDTO,
  ProjectFilePreviewResponse,
  WebPageAnnotationItemDTO
} from '@teachcub/shared';
import {
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileCode,
  FileImage,
  FilePlus,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  History,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Paperclip,
  Pencil,
  PenTool,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { isDesktopApp, openNativePath, showNativeItemInFolder } from '../utils/desktop';
import { findMatchingProjectFile } from '../utils/deliverables';
import { formatBytes, formatRelativeTime, isImageFile, isMarkdownFile } from '../utils/format';
import { renderMarkdown } from '../utils/markdown';
import { FileTypeIcon } from './FileTypeIcon';
import { InlineDocumentWorkspace } from './InlineDocumentWorkspace';
import { KbCitationPane } from './KbCitationPane';
import { PptxPreviewPane } from './PptxPreviewPane';
import { UnifiedFilePreview } from './UnifiedFilePreview';
import { SidebarBrowserPane } from './SidebarBrowserPane';

interface FileManagerPanelProps {
  open: boolean;
  project: ProjectDTO | null;
  projects: ProjectDTO[];
  files: ProjectFileDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  loadingFiles: boolean;
  refreshTick: number;
  requestedTab?: 'files' | 'browser' | 'citation' | 'attachment';
  tabRequestTick?: number;
  requestedFile?: { projectId: string; fileId?: string; fileName?: string; tick: number } | null;
  attachmentPreview?: {
    id: string;
    name: string;
    ext: string;
    attachmentId?: string;
    localText?: string;
    tick: number;
  } | null;
  onClearAttachmentPreview?: () => void;
  browserState?: BrowserStateDTO | null;
  onBrowserStateChange?: (state: BrowserStateDTO) => void;
  onSummarizeBrowserPage?: (info: { url: string; title: string }) => void;
  citationView?: KbCitationResolveResponse | null;
  citationHitChunks?: number[];
  onSelectCitationChunk?: (chunkIndex: number) => void;
  loadingCitation?: boolean;
  onClearCitation?: () => void;
  onOpenCitationInKb?: (kbId: string, fileName: string) => void;
  onSubmitBrowserAnnotations?: (promptText: string, items: WebPageAnnotationItemDTO[]) => void;
  onClose: () => void;
  onRefreshFiles: () => Promise<void>;
  onSelectProject: (project: ProjectDTO) => void;
  onOpenCreateProject: () => void;
  onDeleteFile: (file: ProjectFileDTO) => void;
  onDepositToKb: (kbId: string, file: ProjectFileDTO) => Promise<void>;
  onDepositToNewKb: (file: ProjectFileDTO) => void;
  onSendAnnotationsToChat: (promptText: string, annotationIds: string[]) => void;
  onSuggestPrompt?: (promptText: string) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

function getFileIcon(file: ProjectFileDTO) {
  const previewUrl = isImageFile(file.mimeType, file.ext)
    ? `/api/projects/${encodeURIComponent(file.projectId)}/files/${encodeURIComponent(file.id)}/raw`
    : undefined;
  return <FileTypeIcon name={file.name} ext={file.ext} size={28} previewUrl={previewUrl} />;
}

interface PendingDraftAnnotation {
  mode: AnnotationMode;
  anchor: FileAnnotationAnchor;
  label: string;
}

function formatAnchorSummary(ann: FileAnnotationDTO): string {
  if (ann.mode === 'text' && ann.anchor.quote) {
    return `划词：「${ann.anchor.quote.slice(0, 48)}${ann.anchor.quote.length > 48 ? '…' : ''}」`;
  }
  if (ann.mode === 'cell') {
    return `单元格：${ann.anchor.cellLabel || `第${(ann.anchor.rowStart ?? 0) + 1}行`}`;
  }
  if (ann.mode === 'box' && ann.anchor.x !== undefined && ann.anchor.y !== undefined) {
    return `图片框选 (${Math.round(ann.anchor.x * 100)}%, ${Math.round(ann.anchor.y * 100)}%)`;
  }
  if (ann.mode === 'brush') {
    return '图片涂抹标注';
  }
  return '文档批注';
}

function computeSimpleDiff(before: string, after: string): Array<{ type: 'same' | 'del' | 'add'; text: string }> {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  const out: Array<{ type: 'same' | 'del' | 'add'; text: string }> = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max && out.length < 160; i++) {
    const la = a[i];
    const lb = b[i];
    if (la === lb && la !== undefined) {
      out.push({ type: 'same', text: la });
    } else {
      if (la !== undefined) out.push({ type: 'del', text: la });
      if (lb !== undefined) out.push({ type: 'add', text: lb });
    }
  }
  return out;
}

export const FileManagerPanel: React.FC<FileManagerPanelProps> = ({
  open,
  project,
  projects,
  files,
  knowledgeBases,
  loadingFiles,
  refreshTick,
  requestedTab,
  tabRequestTick = 0,
  requestedFile = null,
  attachmentPreview = null,
  onClearAttachmentPreview,
  browserState = null,
  onBrowserStateChange,
  onSummarizeBrowserPage,
  citationView = null,
  citationHitChunks = [],
  onSelectCitationChunk,
  loadingCitation = false,
  onClearCitation,
  onOpenCitationInKb,
  onSubmitBrowserAnnotations,
  onClose,
  onRefreshFiles,
  onSelectProject,
  onOpenCreateProject,
  onDeleteFile,
  onDepositToKb,
  onDepositToNewKb,
  onSendAnnotationsToChat,
  onSuggestPrompt,
  onNotify
}) => {
  const [width, setWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('telo_right_panel_w'));
      if (Number.isFinite(saved) && saved >= 300 && saved <= 820) return saved;
    } catch {
      // ignore
    }
    return 400;
  });
  const [resizingPanel, setResizingPanel] = useState(false);
  const [maximized, setMaximized] = useState(false);

  // Multi-tab state: 'files' | 'browser' | 'review' | 'handoff' | <fileId>
  const [activeTab, setActiveTab] = useState<string>('files');
  const [browserMounted, setBrowserMounted] = useState(false);
  const [attPreviewData, setAttPreviewData] = useState<ChatAttachmentPreviewResponse | null>(null);
  const [loadingAttPreview, setLoadingAttPreview] = useState(false);
  const [attPreviewError, setAttPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (!attachmentPreview) {
      setAttPreviewData(null);
      setAttPreviewError(null);
      setLoadingAttPreview(false);
      return;
    }
    setActiveTab('attachment');
    if (attachmentPreview.attachmentId) {
      let cancelled = false;
      setLoadingAttPreview(true);
      setAttPreviewError(null);
      setAttPreviewData(null);
      void api
        .getChatAttachmentPreview(attachmentPreview.attachmentId)
        .then((res) => {
          if (!cancelled) setAttPreviewData(res);
        })
        .catch((err) => {
          if (!cancelled) {
            setAttPreviewError(err instanceof Error ? err.message : '加载附件预览失败');
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingAttPreview(false);
        });
      return () => {
        cancelled = true;
      };
    }
    setLoadingAttPreview(false);
    setAttPreviewError(null);
    setAttPreviewData(null);
  }, [attachmentPreview]);
  const [requestedHtmlFile, setRequestedHtmlFile] = useState<{
    projectId: string;
    fileId: string;
    tick: number;
  } | null>(null);

  useEffect(() => {
    if (activeTab === 'browser') {
      setBrowserMounted(true);
    }
  }, [activeTab]);

  const lastHandledRequestedFileTickRef = useRef<number>(0);

  useEffect(() => {
    if (!tabRequestTick || !requestedTab) return;
    if (
      requestedTab === 'files' &&
      requestedFile &&
      requestedFile.tick > lastHandledRequestedFileTickRef.current &&
      project &&
      project.id === requestedFile.projectId
    ) {
      return;
    }
    setActiveTab(requestedTab);
    if (requestedTab === 'browser' || requestedTab === 'citation') {
      setWidth((w) => (w < 460 ? 480 : w));
    }
  }, [tabRequestTick, requestedTab, requestedFile, project]);

  const [openFileIds, setOpenFileIds] = useState<string[]>([]);
  const [previewCache, setPreviewCache] = useState<Record<string, ProjectFilePreviewResponse>>({});
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mdMode, setMdMode] = useState<'preview' | 'edit'>('preview');
  const [copiedPreview, setCopiedPreview] = useState(false);

  // Annotations & Snapshots
  const [annotations, setAnnotations] = useState<FileAnnotationDTO[]>([]);
  const [snapshots, setSnapshots] = useState<FileSnapshotDTO[]>([]);
  const [handoffText, setHandoffText] = useState('');
  const [handoffUpdatedAt, setHandoffUpdatedAt] = useState('');
  const [savingHandoff, setSavingHandoff] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<PendingDraftAnnotation | null>(null);
  const [draftComment, setDraftComment] = useState('');
  const [savingComment, setSavingComment] = useState(false);

  // Image annotation tool ('none' | 'box' | 'brush')
  const [imgTool, setImgTool] = useState<'none' | 'box' | 'brush'>('none');
  const [drawingBox, setDrawingBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [drawingBrush, setDrawingBrush] = useState<Array<{ x: number; y: number }>>([]);
  const imgBoxRef = useRef<HTMLDivElement>(null);

  // Deposit dropdown state
  const [depositMenuKey, setDepositMenuKey] = useState<string | null>(null);
  const [depositingKey, setDepositingKey] = useState<string | null>(null);
  const depositWrapRef = useRef<HTMLDivElement>(null);

  // Create new text file inline form
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [savingNewFile, setSavingNewFile] = useState(false);

  // Upload state
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const desktopMode = isDesktopApp();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);

  // Auto-scroll active tab into view when switching or opening a new file tab
  useEffect(() => {
    const activeEl = tabStripRef.current?.querySelector('.work-tab-btn.active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    }
  }, [activeTab, openFileIds.length]);

  const loadAnnotationsAndSnapshots = useCallback(async (projectId: string) => {
    try {
      const [annRes, snapRes] = await Promise.all([
        api.listProjectAnnotations(projectId),
        api.listProjectSnapshots(projectId)
      ]);
      setAnnotations(annRes.annotations);
      setSnapshots(snapRes.snapshots);
    } catch {
      // ignore transient errors
    }
  }, []);

  // Reset file tabs when switching project (keep 'browser', 'citation' & 'attachment' tabs intact)
  useEffect(() => {
    setActiveTab((cur) => (cur === 'browser' || cur === 'citation' || cur === 'attachment' ? cur : 'files'));
    setOpenFileIds([]);
    setPreviewCache({});
    setPreviewError(null);
    setCreatingFile(false);
    setDepositMenuKey(null);
    setPendingDraft(null);
    setImgTool('none');
    if (project) {
      void loadAnnotationsAndSnapshots(project.id);
      void api
        .getProjectHandoff(project.id)
        .then((res) => {
          setHandoffText(res.handoff.content);
          setHandoffUpdatedAt(res.handoff.updatedAt);
        })
        .catch(() => {});
    } else {
      setAnnotations([]);
      setSnapshots([]);
      setHandoffText('');
      setHandoffUpdatedAt('');
    }
  }, [project?.id, loadAnnotationsAndSnapshots]);

  // Prune deleted open tabs
  useEffect(() => {
    const fileIdSet = new Set(files.map((f) => f.id));
    setOpenFileIds((prev) => prev.filter((id) => fileIdSet.has(id)));
    if (
      activeTab !== 'files' &&
      activeTab !== 'browser' &&
      activeTab !== 'citation' &&
      activeTab !== 'attachment' &&
      activeTab !== 'review' &&
      activeTab !== 'handoff' &&
      !fileIdSet.has(activeTab)
    ) {
      setActiveTab('files');
    }
  }, [files, activeTab]);

  // Open requested file AFTER project-switch reset & prune effects so switching project + opening file never races
  useEffect(() => {
    if (!requestedFile || requestedFile.tick <= lastHandledRequestedFileTickRef.current) return;
    if (!project || project.id !== requestedFile.projectId) return;
    const matched =
      (requestedFile.fileId ? files.find((f) => f.id === requestedFile.fileId) : undefined) ||
      (requestedFile.fileName ? findMatchingProjectFile(files, requestedFile.fileName) : undefined);
    if (!matched) return;
    lastHandledRequestedFileTickRef.current = requestedFile.tick;
    const ext = (matched.ext || '').toLowerCase().replace(/^\./, '');
    if (ext === 'html' || ext === 'htm' || /\.html?$/i.test(matched.name)) {
      setActiveTab('browser');
      setWidth((w) => (w < 500 ? 520 : w));
      setRequestedHtmlFile({ projectId: project.id, fileId: matched.id, tick: Date.now() });
    } else {
      setOpenFileIds((prev) => (prev.includes(matched.id) ? prev : [...prev, matched.id]));
      setActiveTab(matched.id);
      setMdMode('preview');
      setPendingDraft(null);
      setImgTool('none');
      setWidth((w) => (w < 460 ? 480 : w));
      setLoadingPreviewId(matched.id);
      setPreviewError(null);
      void api
        .getProjectFilePreview(project.id, matched.id)
        .then((res) => {
          setPreviewCache((prev) => ({ ...prev, [matched.id]: res }));
        })
        .catch((err) => {
          setPreviewError(err instanceof ApiError ? err.message : '加载文件预览失败');
        })
        .finally(() => {
          setLoadingPreviewId((cur) => (cur === matched.id ? null : cur));
        });
    }
  }, [requestedFile, project, files]);

  // Close deposit popover on outside click
  useEffect(() => {
    if (!depositMenuKey) return;
    const onDown = (e: MouseEvent) => {
      if (depositWrapRef.current && !depositWrapRef.current.contains(e.target as Node)) {
        setDepositMenuKey(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [depositMenuKey]);

  const loadFilePreview = useCallback(async (projectId: string, fileId: string) => {
    setLoadingPreviewId(fileId);
    setPreviewError(null);
    try {
      const res = await api.getProjectFilePreview(projectId, fileId);
      setPreviewCache((prev) => ({ ...prev, [fileId]: res }));
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : '加载文件预览失败');
    } finally {
      setLoadingPreviewId(null);
    }
  }, []);

  // Auto-refresh active preview & snapshots when AI mutates files
  useEffect(() => {
    if (!project || refreshTick === 0) return;
    void loadAnnotationsAndSnapshots(project.id);
    if (
      activeTab !== 'files' &&
      activeTab !== 'review' &&
      activeTab !== 'browser' &&
      activeTab !== 'handoff'
    ) {
      void loadFilePreview(project.id, activeTab);
    }
  }, [refreshTick, project, activeTab, loadAnnotationsAndSnapshots, loadFilePreview]);

  // Resize handle drag
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - e.clientX;
      const maxAllowed = Math.min(860, Math.max(480, Math.round(window.innerWidth * 0.65)));
      const next = Math.min(maxAllowed, Math.max(300, dragRef.current.startWidth + delta));
      setMaximized(false);
      setWidth(next);
    };
    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setResizingPanel(false);
      document.body.classList.remove('is-col-resizing');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('telo_right_panel_w', String(width));
    } catch {
      // ignore
    }
  }, [width]);

  const currentFile = useMemo(
    () => (activeTab !== 'files' && activeTab !== 'review' ? files.find((f) => f.id === activeTab) || null : null),
    [files, activeTab]
  );

  const currentPreview = currentFile ? previewCache[currentFile.id] || null : null;

  const renderedMarkdownHtml = useMemo(() => {
    if (!currentPreview || !currentPreview.content) return '';
    if (currentPreview.kind === 'markdown') return renderMarkdown(currentPreview.content);
    return '';
  }, [currentPreview]);

  const openAnnotations = useMemo(
    () => annotations.filter((a) => a.status === 'open'),
    [annotations]
  );

  const currentFileAnnotations = useMemo(
    () => (currentFile ? annotations.filter((a) => a.fileId === currentFile.id) : []),
    [annotations, currentFile]
  );

  if (!open) return null;

  const isHtmlProjectFile = (file: ProjectFileDTO) => {
    const ext = (file.ext || '').toLowerCase().replace(/^\./, '');
    return ext === 'html' || ext === 'htm' || /\.html?$/i.test(file.name);
  };

  const handleOpenFileSource = (file: ProjectFileDTO) => {
    if (!project) return;
    setOpenFileIds((prev) => (prev.includes(file.id) ? prev : [...prev, file.id]));
    setActiveTab(file.id);
    setMdMode('preview');
    setPendingDraft(null);
    setImgTool('none');
    if (file.ext.toUpperCase() === 'PPTX') {
      setWidth((w) => (w < 460 ? 480 : w));
    }
    void loadFilePreview(project.id, file.id);
  };

  const handleOpenFile = (file: ProjectFileDTO) => {
    if (!project) return;
    if (isHtmlProjectFile(file)) {
      setActiveTab('browser');
      setWidth((w) => (w < 500 ? 520 : w));
      setRequestedHtmlFile({ projectId: project.id, fileId: file.id, tick: Date.now() });
      return;
    }
    handleOpenFileSource(file);
  };

  const handleCloseFileTab = (fileId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setOpenFileIds((prev) => {
      const next = prev.filter((id) => id !== fileId);
      if (activeTab === fileId) {
        setActiveTab(next.length > 0 ? next[next.length - 1] : 'files');
      }
      return next;
    });
  };

  const handleCreateFileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project) return;
    const name = newFileName.trim();
    if (!name) return;
    setSavingNewFile(true);
    try {
      const { file } = await api.createProjectFile(project.id, {
        name,
        content: newFileContent
      });
      setCreatingFile(false);
      setNewFileName('');
      setNewFileContent('');
      await onRefreshFiles();
      onNotify(`已新建文件「${file.name}」`);
      handleOpenFile(file);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '新建文件失败', 'error');
    } finally {
      setSavingNewFile(false);
    }
  };

  const handleOpenFileNatively = async (file: ProjectFileDTO, revealOnly = false) => {
    if (!project || !desktopMode) return;
    try {
      const loc = await api.getProjectFileLocalPath(project.id, file.id);
      if (!loc.exists) {
        onNotify('该文件在磁盘上不存在，请先刷新文件列表', 'error');
        return;
      }
      if (revealOnly) {
        const ok = await showNativeItemInFolder(loc.absPath);
        if (!ok) onNotify('打开所在文件夹失败', 'error');
        return;
      }
      const res = await openNativePath(loc.absPath);
      if (!res.ok) {
        onNotify(res.error || '调用本机应用打开失败', 'error');
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '获取本机文件路径失败', 'error');
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!project) return;
    const items = Array.from(fileList);
    if (items.length === 0) return;
    setUploading(true);
    let successCount = 0;
    let lastError = '';
    try {
      for (const f of items) {
        try {
          await api.uploadProjectFile(project.id, f);
          successCount += 1;
        } catch (err) {
          lastError = err instanceof ApiError ? err.message : `上传「${f.name}」失败`;
        }
      }
      if (successCount > 0) {
        await onRefreshFiles();
        onNotify(
          successCount === 1
            ? `已上传「${items[0].name}」`
            : `成功上传 ${successCount}/${items.length} 个文件`
        );
      }
      if (lastError) onNotify(lastError, 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || !currentFile || !pendingDraft || !draftComment.trim()) return;
    setSavingComment(true);
    try {
      const { annotation } = await api.createFileAnnotation(project.id, currentFile.id, {
        mode: pendingDraft.mode,
        anchor: pendingDraft.anchor,
        comment: draftComment.trim()
      });
      setAnnotations((prev) => [...prev, annotation]);
      setPendingDraft(null);
      setDraftComment('');
      onNotify('已添加文件评论');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存评论失败', 'error');
    } finally {
      setSavingComment(false);
    }
  };

  const handleToggleResolveAnnotation = async (ann: FileAnnotationDTO) => {
    if (!project) return;
    const nextStatus = ann.status === 'open' ? 'resolved' : 'open';
    try {
      const { annotation } = await api.updateFileAnnotation(project.id, ann.id, { status: nextStatus });
      setAnnotations((prev) => prev.map((a) => (a.id === annotation.id ? annotation : a)));
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '更新评论状态失败', 'error');
    }
  };

  const handleDeleteAnnotation = async (ann: FileAnnotationDTO) => {
    if (!project) return;
    try {
      await api.deleteFileAnnotation(project.id, ann.id);
      setAnnotations((prev) => prev.filter((a) => a.id !== ann.id));
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除评论失败', 'error');
    }
  };

  const handleSendCommentsBatch = () => {
    if (openAnnotations.length === 0) return;
    const grouped = new Map<string, FileAnnotationDTO[]>();
    for (const a of openAnnotations) {
      const list = grouped.get(a.fileName) || [];
      list.push(a);
      grouped.set(a.fileName, list);
    }
    const lines: string[] = ['请根据以下评论修改当前项目中的对应文件，并在改稿完成后简要列出改动点：'];
    for (const [fname, list] of grouped.entries()) {
      lines.push(`\n【文件：${fname}】`);
      list.forEach((a, idx) => {
        lines.push(`${idx + 1}. ${formatAnchorSummary(a)} → 修改要求：${a.comment}`);
      });
    }
    onSendAnnotationsToChat(
      lines.join('\n'),
      openAnnotations.map((a) => a.id)
    );
  };

  const handleRollbackSnapshot = async (snap: FileSnapshotDTO) => {
    if (!project || rollingBackId) return;
    setRollingBackId(snap.id);
    try {
      await api.rollbackProjectSnapshot(project.id, snap.id);
      await onRefreshFiles();
      await loadAnnotationsAndSnapshots(project.id);
      if (openFileIds.includes(snap.fileId)) {
        await loadFilePreview(project.id, snap.fileId);
      }
      onNotify(`已将「${snap.fileName}」回退至改前版本`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '回退版本失败', 'error');
    } finally {
      setRollingBackId(null);
    }
  };

  // Text selection capture inside document preview
  const handleDocumentMouseUp = () => {
    const sel = window.getSelection();
    const quote = sel ? sel.toString().trim() : '';
    if (quote.length >= 2) {
      setPendingDraft({
        mode: 'text',
        anchor: { quote: quote.slice(0, 240) },
        label: `选中文字：「${quote.slice(0, 36)}${quote.length > 36 ? '…' : ''}」`
      });
    }
  };

  // Image box / brush coordinate helpers
  const getNormalizedPoint = (e: React.MouseEvent): { x: number; y: number } | null => {
    const rect = imgBoxRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
  };

  const handleImageMouseDown = (e: React.MouseEvent) => {
    if (imgTool === 'none') return;
    e.preventDefault();
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    if (imgTool === 'box') {
      setDrawingBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
    } else if (imgTool === 'brush') {
      setDrawingBrush([pt]);
    }
  };

  const handleImageMouseMove = (e: React.MouseEvent) => {
    if (imgTool === 'box' && drawingBox) {
      const pt = getNormalizedPoint(e);
      if (pt) setDrawingBox({ ...drawingBox, x1: pt.x, y1: pt.y });
    } else if (imgTool === 'brush' && drawingBrush.length > 0) {
      const pt = getNormalizedPoint(e);
      if (pt) setDrawingBrush((prev) => (prev.length < 180 ? [...prev, pt] : prev));
    }
  };

  const handleImageMouseUp = () => {
    if (imgTool === 'box' && drawingBox) {
      const x = Math.min(drawingBox.x0, drawingBox.x1);
      const y = Math.min(drawingBox.y0, drawingBox.y1);
      const w = Math.abs(drawingBox.x1 - drawingBox.x0);
      const h = Math.abs(drawingBox.y1 - drawingBox.y0);
      setDrawingBox(null);
      if (w >= 0.02 && h >= 0.02) {
        setPendingDraft({
          mode: 'box',
          anchor: { x, y, w, h },
          label: `图片框选区域 (${Math.round(x * 100)}%, ${Math.round(y * 100)}%)`
        });
      }
    } else if (imgTool === 'brush' && drawingBrush.length >= 2) {
      const pts = drawingBrush;
      setDrawingBrush([]);
      setPendingDraft({
        mode: 'brush',
        anchor: { points: pts },
        label: `图片涂抹标注（${pts.length} 点轨迹）`
      });
    }
  };

  const handleCopyContent = async () => {
    if (!currentPreview?.content) return;
    try {
      await navigator.clipboard.writeText(currentPreview.content);
      setCopiedPreview(true);
      setTimeout(() => setCopiedPreview(false), 1600);
      onNotify('已复制文件内容');
    } catch {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  const handlePickKbForDeposit = async (kb: KnowledgeBaseDTO, file: ProjectFileDTO) => {
    const busyKey = `${kb.id}-${file.id}`;
    if (depositingKey === busyKey) return;
    setDepositingKey(busyKey);
    try {
      await onDepositToKb(kb.id, file);
      setDepositMenuKey(null);
    } finally {
      setDepositingKey(null);
    }
  };

  const renderDepositDropdown = (file: ProjectFileDTO, menuId: string) => {
    if (depositMenuKey !== menuId) return null;
    return (
      <div className="fm-deposit-menu" role="menu" aria-label="选择目标知识库">
        <div className="menu-head">存入到知识库</div>
        {knowledgeBases.length === 0 ? (
          <div style={{ padding: '6px 10px', fontSize: 11.8, color: 'var(--ds-text-muted)' }}>
            暂无已有知识库，可直接新建并存入。
          </div>
        ) : (
          <div style={{ maxHeight: 196, overflowY: 'auto' }}>
            {knowledgeBases.map((kb) => {
              const busy = depositingKey === `${kb.id}-${file.id}`;
              return (
                <button
                  key={kb.id}
                  type="button"
                  className="menu-item"
                  disabled={busy}
                  onClick={() => void handlePickKbForDeposit(kb, file)}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    {busy ? (
                      <Loader2 size={12} className="spin" color="var(--brand)" />
                    ) : (
                      <BookOpen size={12} color="var(--ds-text-muted)" />
                    )}
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {kb.name}
                    </span>
                  </span>
                  <span style={{ fontSize: 10.6, color: 'var(--ds-text-faint)', flexShrink: 0 }}>
                    {kb.scope === 'shared' ? '共享' : '个人'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="menu-sep" />
        <button
          type="button"
          className="menu-item"
          style={{ color: 'var(--brand)', fontWeight: 540 }}
          onClick={() => {
            setDepositMenuKey(null);
            onDepositToNewKb(file);
          }}
        >
          <Plus size={13} />
          <span>新建知识库并存入</span>
        </button>
      </div>
    );
  };

  const effectiveWidth = maximized ? Math.min(780, Math.round(window.innerWidth * 0.52)) : width;

  return (
    <aside
      className={`work-panel ${resizingPanel ? 'resizing' : ''}`}
      style={{ width: effectiveWidth, flexBasis: effectiveWidth }}
      aria-label="项目文件管理器与多模态审阅"
    >
      <div
        className="work-panel-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整右侧边栏宽度"
        onMouseDown={(e) => {
          e.preventDefault();
          dragRef.current = { startX: e.clientX, startWidth: effectiveWidth };
          setResizingPanel(true);
          document.body.classList.add('is-col-resizing');
          document.body.style.cursor = 'col-resize';
          document.body.style.userSelect = 'none';
        }}
        onDoubleClick={() => {
          setMaximized(false);
          setWidth(400);
        }}
        title="拖拽调整宽度，双击恢复默认"
      />

      {/* Multi-Tab Header Bar */}
      <div className="work-panel-head">
        <div className="work-tabs-strip" ref={tabStripRef}>
          <button
            type="button"
            className={`work-tab-btn ${activeTab === 'files' ? 'active' : ''}`}
            onClick={() => setActiveTab('files')}
          >
            <FolderOpen size={13} />
            <span>文件</span>
            {project && <span className="work-tab-count">{files.length}</span>}
          </button>

          <button
            type="button"
            className={`work-tab-btn ${activeTab === 'browser' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('browser');
              setWidth((w) => (w < 460 ? 480 : w));
            }}
            title="右侧内嵌实时浏览器（与 AI 联网检索和操作实时联动）"
          >
            <Globe size={13} />
            <span>浏览器</span>
            {browserState?.active && <span className="sb-tab-live-dot" />}
          </button>

          {attachmentPreview && (
            <div
              className={`work-tab-btn file-tab ${activeTab === 'attachment' ? 'active' : ''}`}
              onClick={() => setActiveTab('attachment')}
              title={`对话附件预览：${attachmentPreview.name}`}
            >
              <Paperclip size={12} />
              <span className="file-tab-name">{attachmentPreview.name}</span>
              <button
                type="button"
                className="file-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearAttachmentPreview?.();
                  if (activeTab === 'attachment') setActiveTab('files');
                }}
                aria-label="关闭对话附件预览标签"
              >
                <X size={11} />
              </button>
            </div>
          )}

          {(loadingCitation || citationView) && (
            <div
              className={`work-tab-btn file-tab ${activeTab === 'citation' ? 'active' : ''}`}
              onClick={() => setActiveTab('citation')}
              title={citationView?.fileName ? `知识库原文：${citationView.fileName}` : '知识库原文溯源'}
            >
              <BookOpen size={13} />
              <span className="file-tab-name">原文</span>
              <button
                type="button"
                className="file-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearCitation?.();
                  if (activeTab === 'citation') setActiveTab('files');
                }}
                aria-label="关闭知识库原文标签"
              >
                <X size={11} />
              </button>
            </div>
          )}

          {project && (
            <button
              type="button"
              className={`work-tab-btn ${activeTab === 'review' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('review');
                void loadAnnotationsAndSnapshots(project.id);
              }}
              title="查看 AI 改稿前后对比与版本回退"
            >
              <History size={13} />
              <span>审阅</span>
              {snapshots.length > 0 && <span className="work-tab-count">{snapshots.length}</span>}
            </button>
          )}

          {project && (
            <button
              type="button"
              className={`work-tab-btn ${activeTab === 'handoff' ? 'active' : ''}`}
              onClick={() => setActiveTab('handoff')}
              title="本项目阶段进度、已定决定与下一步交接单"
            >
              <FileText size={13} />
              <span>交接</span>
            </button>
          )}

          {openFileIds.map((fid) => {
            const f = files.find((item) => item.id === fid);
            if (!f) return null;
            const fileOpenCount = annotations.filter((a) => a.fileId === fid && a.status === 'open').length;
            return (
              <div
                key={fid}
                className={`work-tab-btn file-tab ${activeTab === fid ? 'active' : ''}`}
                onClick={() => {
                  setActiveTab(fid);
                  if (project && !previewCache[fid]) {
                    void loadFilePreview(project.id, fid);
                  }
                }}
                title={f.name}
              >
                <span className="file-tab-name">{f.name}</span>
                {fileOpenCount > 0 && <span className="work-tab-dot">{fileOpenCount}</span>}
                <button
                  type="button"
                  className="file-tab-close"
                  onClick={(e) => handleCloseFileTab(fid, e)}
                  aria-label={`关闭标签 ${f.name}`}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="work-panel-controls">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => setMaximized((m) => !m)}
            title={maximized ? '还原宽度' : '加宽预览面板'}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={onClose}
            title="收起右侧面板 (Ctrl+\)"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Cross-File Comments Action Strip (when project has open comments) */}
      {activeTab !== 'browser' && activeTab !== 'citation' && project && openAnnotations.length > 0 && (
        <div className="fm-batch-bar">
          <span className="fm-batch-label">
            <MessageSquarePlus size={13} />
            待处理评论 {openAnnotations.length} 条
          </span>
          <button
            type="button"
            className="btn xs primary"
            onClick={handleSendCommentsBatch}
            title="将所有未解决评论按文件汇总打包发送给 AI 改稿"
          >
            <Send size={11} />
            打包发给 Telo 改稿
          </button>
        </div>
      )}

      {/* Body */}
      <div className={`work-panel-body ${activeTab === 'browser' || activeTab === 'citation' ? 'is-browser-mode' : ''}`}>
        {browserMounted && (
          <div
            className="sb-keepalive-host"
            style={{ display: activeTab === 'browser' ? 'flex' : 'none' }}
          >
            <SidebarBrowserPane
              project={project}
              projectFiles={files}
              externalState={browserState}
              requestedHtmlFile={requestedHtmlFile}
              onStateChange={onBrowserStateChange}
              onSummarizePage={onSummarizeBrowserPage}
              onSubmitAnnotations={onSubmitBrowserAnnotations}
              onNotify={onNotify}
            />
          </div>
        )}
        {activeTab === 'browser' ? null : activeTab === 'attachment' && attachmentPreview ? (
          <div className="fm-preview-wrap" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, height: '100%', overflow: 'hidden' }}>
            <div className="fm-preview-subbar">
              <div className="fm-subbar-left">
                <FileTypeIcon name={attachmentPreview.name} ext={attachmentPreview.ext} size={18} />
                <span className="fm-subbar-name" title={attachmentPreview.name}>
                  {attachmentPreview.name}
                </span>
                <span className="badge muted">对话附件</span>
              </div>
              {attachmentPreview.attachmentId && (
                <a
                  href={api.getChatAttachmentRawUrl(attachmentPreview.attachmentId, true)}
                  download={attachmentPreview.name}
                  className="btn xs"
                  title="下载此附件"
                >
                  <Download size={12} />
                  下载
                </a>
              )}
            </div>
            {loadingAttPreview ? (
              <div className="work-tab-empty">
                <Loader2 size={18} className="spin" color="var(--brand)" />
                <p className="work-tab-empty-body">正在加载附件预览...</p>
              </div>
            ) : attPreviewError ? (
              <div className="work-tab-empty">
                <p className="work-tab-empty-body">{attPreviewError}</p>
              </div>
            ) : attPreviewData ? (
              attPreviewData.kind === 'image' ? (
                <div className="fm-preview-paper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <img src={attPreviewData.rawUrl} alt={attachmentPreview.name} className="fm-image-preview" />
                </div>
              ) : attPreviewData.kind === 'markdown' ? (
                <div
                  className="fm-preview-paper markdown-body"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(attPreviewData.content || '') }}
                />
              ) : attPreviewData.kind === 'table' && attPreviewData.table ? (
                <div className="fm-preview-paper" style={{ padding: 0, overflow: 'auto' }}>
                  <table className="telo-lib-table" style={{ width: '100%' }}>
                    <thead>
                      <tr>
                        {attPreviewData.table.headers.map((h, idx) => (
                          <th key={idx}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {attPreviewData.table.rows.slice(0, 120).map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : attPreviewData.kind === 'pptx' && attPreviewData.pptxDeck ? (
                <div className="fm-preview-paper">
                  <div style={{ fontWeight: 600, marginBottom: 10 }}>
                    {attPreviewData.pptxDeck.title}（共 {attPreviewData.pptxDeck.slideCount} 页）
                  </div>
                  {attPreviewData.pptxDeck.slides.map((sl) => (
                    <div key={sl.index} style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid var(--ds-border-subtle)' }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        第 {sl.index} 页 · {sl.title || '未命名页面'}
                      </div>
                      {sl.bullets && sl.bullets.length > 0 && (
                        <ul style={{ margin: '6px 0 0 18px', fontSize: 12.5 }}>
                          {sl.bullets.map((b, bi) => (
                            <li key={bi}>{b}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              ) : attPreviewData.isText && attPreviewData.content ? (
                <div className="fm-preview-paper">
                  <pre className="fm-source-pre">{attPreviewData.content}</pre>
                </div>
              ) : (
                <div className="work-tab-empty">
                  <FileIcon size={22} />
                  <h4 className="work-tab-empty-title">{attachmentPreview.name}</h4>
                  <p className="work-tab-empty-body">
                    此格式暂不支持在线文本预览，已随对话上下文提供给 AI，可点击右上角下载查看原文件。
                  </p>
                </div>
              )
            ) : attachmentPreview.localText !== undefined ? (
              attachmentPreview.ext === 'MD' || attachmentPreview.ext === 'MARKDOWN' ? (
                <div
                  className="fm-preview-paper markdown-body"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(attachmentPreview.localText) }}
                />
              ) : (
                <div className="fm-preview-paper">
                  <pre className="fm-source-pre">{attachmentPreview.localText}</pre>
                </div>
              )
            ) : (
              <div className="work-tab-empty">
                <FileIcon size={22} />
                <h4 className="work-tab-empty-title">{attachmentPreview.name}</h4>
                <p className="work-tab-empty-body">发送消息后将在服务端解析正文，AI 可直接读取全文并支持在此预览。</p>
              </div>
            )}
          </div>
        ) : activeTab === 'citation' ? (
          <KbCitationPane
            loading={loadingCitation}
            citation={citationView}
            hitChunks={citationHitChunks}
            onSelectChunk={onSelectCitationChunk}
            onOpenInKb={(kbId, fileName) => onOpenCitationInKb?.(kbId, fileName)}
            onClose={() => {
              onClearCitation?.();
              setActiveTab('files');
            }}
            onNotify={onNotify}
          />
        ) : !project ? (
          <div className="work-tab-empty">
            <div className="work-tab-empty-icon">
              <FolderOpen size={20} />
            </div>
            <h4 className="work-tab-empty-title">当前未绑定项目目录</h4>
            <p className="work-tab-empty-body">
              选择一个已有项目或在左侧新建项目，即可集中预览文档/图片/表格、划词或框选评论并一键交 AI 改稿。
            </p>
            {projects.length > 0 && (
              <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
                {projects.slice(0, 5).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="btn sm"
                    style={{ justifyContent: 'space-between', width: '100%' }}
                    onClick={() => onSelectProject(p)}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <FolderOpen size={13} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </span>
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--ds-text-faint)' }}>
                      {p.fileCount} 个文件
                    </span>
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="btn primary sm"
              style={{ marginTop: 6 }}
              onClick={onOpenCreateProject}
            >
              <FolderPlus size={13} />
              新建项目目录
            </button>
          </div>
        ) : activeTab === 'handoff' ? (
          <div className="fm-handoff-wrap">
            <div
              className="fm-review-head"
              style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
            >
              <div>
                <strong>项目交接单（Handoff）</strong>
                {handoffUpdatedAt && (
                  <div style={{ fontSize: 11, color: 'var(--ds-text-faint)' }}>
                    更新于 {formatRelativeTime(handoffUpdatedAt)}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn xs primary"
                disabled={savingHandoff}
                onClick={async () => {
                  if (!project) return;
                  setSavingHandoff(true);
                  try {
                    const res = await api.saveProjectHandoff(project.id, handoffText);
                    setHandoffUpdatedAt(res.handoff.updatedAt);
                    onNotify('已保存项目交接单');
                  } catch (err) {
                    onNotify(err instanceof ApiError ? err.message : '保存交接单失败', 'error');
                  } finally {
                    setSavingHandoff(false);
                  }
                }}
              >
                {savingHandoff ? <Loader2 size={11} className="spin" /> : <Check size={11} />}
                保存
              </button>
            </div>
            <textarea
              className="field-textarea fm-handoff-editor"
              value={handoffText}
              onChange={(e) => setHandoffText(e.target.value)}
              placeholder="记录本项目的阶段进度、已拍板决定、待办与卡点（跨项目长期知识请查看知识库 → 记忆）"
            />
          </div>
        ) : activeTab === 'review' ? (
          /* REVIEW TAB: Auto pre-edit snapshots diff & 1-click rollback */
          <div className="fm-review-wrap">
            <div className="fm-review-head">
              <strong>文件修订审阅与回退</strong>
            </div>
            {snapshots.length === 0 ? (
              <div className="work-tab-empty" style={{ padding: '28px 14px' }}>
                <History size={20} color="var(--ds-text-faint)" />
                <h4 className="work-tab-empty-title">暂无改稿快照</h4>
                <p className="work-tab-empty-body">
                  当你添加评论交给 Telo 改稿或更新已有文件时，改前版本会自动记录在这里供对比和一键回退。
                </p>
              </div>
            ) : (
              snapshots.map((snap) => {
                const diffLines = computeSimpleDiff(snap.beforeContent, snap.afterContent);
                return (
                  <div key={snap.id} className="fm-snap-card">
                    <div className="fm-snap-head">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.8, fontWeight: 600 }}>{snap.fileName}</div>
                        <div style={{ fontSize: 11.2, color: 'var(--ds-text-faint)' }}>
                          {snap.reason} · {formatRelativeTime(snap.createdAt)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn xs"
                        disabled={rollingBackId === snap.id}
                        onClick={() => void handleRollbackSnapshot(snap)}
                      >
                        {rollingBackId === snap.id ? (
                          <Loader2 size={11} className="spin" />
                        ) : (
                          <RotateCcw size={11} />
                        )}
                        回退到此版本
                      </button>
                    </div>
                    <div className="fm-diff-box">
                      {diffLines.map((line, i) => (
                        <div key={i} className={`fm-diff-line ${line.type}`}>
                          <span className="fm-diff-sign">
                            {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                          </span>
                          <span>{line.text || ' '}</span>
                        </div>
                      ))}
                    </div>
                    {diffLines.length > 8 && (
                      <div className="fm-diff-foot">共 {diffLines.length} 行对照 · 可在上方区域上下滚动查看完整改动</div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        ) : currentFile ? (
          /* MULTIMODAL FILE PREVIEW TAB */
          <div className="fm-preview-wrap" ref={depositWrapRef}>
            <div className="fm-subbar">
              <div className="fm-subbar-left">
                <div className="fm-subbar-name" title={currentFile.name}>
                  {currentFile.name}
                </div>
              </div>

              <div className="fm-subbar-actions">
                {(currentPreview?.kind === 'markdown' || currentPreview?.kind === 'text') && (
                  <div className="seg-control" style={{ padding: 2 }}>
                    <button
                      type="button"
                      className={`seg-btn ${mdMode === 'preview' ? 'active' : ''}`}
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      title="阅读与划词批注"
                      onClick={() => setMdMode('preview')}
                    >
                      <Eye size={11} />
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${mdMode === 'edit' ? 'active' : ''}`}
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      title="在线编辑 Markdown"
                      onClick={() => setMdMode('edit')}
                    >
                      <Pencil size={11} />
                    </button>
                  </div>
                )}

                {currentPreview?.kind === 'image' && (
                  <div className="seg-control" style={{ padding: 2 }}>
                    <button
                      type="button"
                      className={`seg-btn ${imgTool === 'box' ? 'active' : ''}`}
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      title="拖拽框选图片区域评论"
                      onClick={() => setImgTool((t) => (t === 'box' ? 'none' : 'box'))}
                    >
                      <Square size={11} />
                      <span>框选</span>
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${imgTool === 'brush' ? 'active' : ''}`}
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      title="自由涂抹圈出图片区域评论"
                      onClick={() => setImgTool((t) => (t === 'brush' ? 'none' : 'brush'))}
                    >
                      <PenTool size={11} />
                      <span>涂抹</span>
                    </button>
                  </div>
                )}

                <div className="fm-deposit-anchor">
                  <button
                    type="button"
                    className={`btn xs ${depositMenuKey === 'preview' ? 'active' : ''}`}
                    title="将当前文件存入知识库"
                    onClick={() =>
                      setDepositMenuKey((cur) => (cur === 'preview' ? null : 'preview'))
                    }
                  >
                    <BookOpen size={11} />
                    <span>存入知识库</span>
                    <ChevronDown size={10} />
                  </button>
                  {renderDepositDropdown(currentFile, 'preview')}
                </div>

                {currentPreview?.isText && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 24, height: 24 }}
                    onClick={() => void handleCopyContent()}
                    title="复制文本内容"
                  >
                    {copiedPreview ? <Check size={12} color="var(--ds-success)" /> : <Copy size={12} />}
                  </button>
                )}

                {desktopMode && (
                  <>
                    <button
                      type="button"
                      className="btn xs"
                      onClick={() => void handleOpenFileNatively(currentFile, false)}
                      title="使用本机 WPS / Office 或系统默认应用打开"
                    >
                      <ExternalLink size={11} />
                      <span>本机打开</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 24, height: 24 }}
                      onClick={() => void handleOpenFileNatively(currentFile, true)}
                      title="在资源管理器中定位文件"
                    >
                      <FolderOpen size={12} />
                    </button>
                  </>
                )}

                <a
                  href={api.getProjectFileDownloadUrl(project.id, currentFile.id)}
                  download={currentFile.name}
                  className="icon-btn"
                  style={{ width: 24, height: 24 }}
                  title="下载原文件"
                >
                  <Download size={12} />
                </a>
                <button
                  type="button"
                  className="icon-btn danger"
                  style={{ width: 24, height: 24 }}
                  onClick={() => onDeleteFile(currentFile)}
                  title="删除文件"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            {currentFile.ext.toUpperCase() === 'PPTX' || currentPreview?.kind === 'pptx' ? (
              /* v0.9.0 16:9 NATIVE PPTX SLIDE-BY-SLIDE PREVIEW */
              <PptxPreviewPane
                projectId={project.id}
                fileId={currentFile.id}
                fileName={currentFile.name}
                downloadUrl={api.getProjectFileDownloadUrl(project.id, currentFile.id)}
                refreshTick={refreshTick}
                compact
                editable
                onDeckEdited={() => {
                  void onRefreshFiles();
                  void loadAnnotationsAndSnapshots(project.id);
                }}
                onRequestEditSlide={({ fileName, slideIndex, slideTitle }) => {
                  const editHint = `请局部修改项目演示文稿「${fileName}」第 ${slideIndex} 页（标题：${slideTitle}），保持其他页面不变，修改意见：`;
                  if (onSuggestPrompt) {
                    onSuggestPrompt(editHint);
                  } else {
                    setPendingDraft({
                      mode: 'text',
                      anchor: { quote: `第 ${slideIndex} 页：${slideTitle}` },
                      label: `PPT 第 ${slideIndex} 页：${slideTitle}`
                    });
                  }
                }}
              />
            ) : loadingPreviewId === currentFile.id ? (
              <div className="work-tab-empty">
                <Loader2 size={18} className="spin" color="var(--brand)" />
                <p className="work-tab-empty-body">正在加载文件内容...</p>
              </div>
            ) : previewError ? (
              <div className="work-tab-empty">
                <p className="work-tab-empty-body" style={{ color: 'var(--ds-error)' }}>
                  {previewError}
                </p>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => void loadFilePreview(project.id, currentFile.id)}
                >
                  重新加载
                </button>
              </div>
            ) : currentPreview?.kind === 'image' ? (
              /* IMAGE PREVIEW + BOX/BRUSH ANNOTATION CANVAS */
              <div className="fm-multimodal-stage">
                <div className="fm-stage-tip">
                  {imgTool === 'box'
                    ? '在图片上按住拖拽框选需要修改的区域'
                    : imgTool === 'brush'
                      ? '在图片上自由涂抹圈出需要修改的位置'
                      : '点击上方「框选」或「涂抹」可在图片上标注修改意见'}
                </div>
                <div
                  ref={imgBoxRef}
                  className={`fm-image-canvas ${imgTool !== 'none' ? 'annotating' : ''}`}
                  onMouseDown={handleImageMouseDown}
                  onMouseMove={handleImageMouseMove}
                  onMouseUp={handleImageMouseUp}
                >
                  <img src={currentPreview.rawUrl} alt={currentFile.name} draggable={false} />
                  {/* Live Box Preview */}
                  {drawingBox && (
                    <div
                      className="fm-box-overlay draft"
                      style={{
                        left: `${Math.min(drawingBox.x0, drawingBox.x1) * 100}%`,
                        top: `${Math.min(drawingBox.y0, drawingBox.y1) * 100}%`,
                        width: `${Math.abs(drawingBox.x1 - drawingBox.x0) * 100}%`,
                        height: `${Math.abs(drawingBox.y1 - drawingBox.y0) * 100}%`
                      }}
                    />
                  )}
                  {/* Saved Box Annotations */}
                  {currentFileAnnotations.map((ann, idx) =>
                    ann.mode === 'box' &&
                    ann.anchor.x !== undefined &&
                    ann.anchor.y !== undefined &&
                    ann.anchor.w !== undefined &&
                    ann.anchor.h !== undefined ? (
                      <div
                        key={ann.id}
                        className={`fm-box-overlay ${ann.status}`}
                        style={{
                          left: `${ann.anchor.x * 100}%`,
                          top: `${ann.anchor.y * 100}%`,
                          width: `${ann.anchor.w * 100}%`,
                          height: `${ann.anchor.h * 100}%`
                        }}
                        title={ann.comment}
                      >
                        <span className="fm-pin-num">{idx + 1}</span>
                      </div>
                    ) : null
                  )}
                  {/* Brush SVG Overlay */}
                  <svg className="fm-brush-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                    {drawingBrush.length >= 2 && (
                      <polyline
                        fill="none"
                        stroke="#2563eb"
                        strokeWidth="1.2"
                        strokeLinecap="round"
                        points={drawingBrush.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                      />
                    )}
                    {currentFileAnnotations.map((ann) =>
                      ann.mode === 'brush' && ann.anchor.points && ann.anchor.points.length >= 2 ? (
                        <polyline
                          key={ann.id}
                          fill="none"
                          stroke={ann.status === 'resolved' ? '#10b981' : '#ef4444'}
                          strokeWidth="1.2"
                          strokeLinecap="round"
                          points={ann.anchor.points.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                        />
                      ) : null
                    )}
                  </svg>
                </div>
              </div>
            ) : currentPreview?.kind === 'pdf' ||
              (currentPreview?.kind === 'table' && Boolean(currentPreview.spreadsheet)) ||
              (currentPreview?.kind === 'docx' && Boolean(currentPreview.docxPreview)) ? (
              <UnifiedFilePreview
                preview={currentPreview}
                projectId={project.id}
                fileId={currentFile.id}
                fileName={currentFile.name}
                compact
                refreshTick={refreshTick}
                onOpenNative={desktopMode ? () => void handleOpenFileNatively(currentFile) : undefined}
                onPreviewMutated={(nextSheet) => {
                  if (nextSheet) {
                    setPreviewCache((prev) => ({
                      ...prev,
                      [currentFile.id]: { ...currentPreview, spreadsheet: nextSheet }
                    }));
                  }
                  void onRefreshFiles();
                  void loadAnnotationsAndSnapshots(project.id);
                }}
                onReloadSheet={async (sheetIdx, offset) => {
                  const next = await api.getProjectFilePreview(project.id, currentFile.id, {
                    sheet: sheetIdx,
                    offset,
                    limit: 100
                  });
                  setPreviewCache((prev) => ({ ...prev, [currentFile.id]: next }));
                }}
                onRequestPatchDocx={({ fileName, blockIndex, sectionTitle, excerpt, instruction }) => {
                  const secHint = sectionTitle ? `（章节「${sectionTitle}」）` : '';
                  const prompt = `请调用 patch_docx_section 局部修改项目文档「${fileName}」的第 ${blockIndex} 块${secHint}（原句参考：「${excerpt}」），保持其他章节与表格原样，修改要求：${instruction}`;
                  if (onSuggestPrompt) {
                    onSuggestPrompt(prompt);
                  } else {
                    setPendingDraft({
                      mode: 'text',
                      anchor: { quote: excerpt || sectionTitle || fileName },
                      label: `Word 第 ${blockIndex + 1} 块：${sectionTitle || fileName}`
                    });
                    setDraftComment(instruction);
                  }
                }}
                onToast={(msg, isErr) => onNotify(msg, isErr ? 'error' : 'info')}
              />
            ) : currentPreview?.kind === 'table' && currentPreview.table ? (
              /* TABLE PREVIEW (CSV / XLSX) + CELL COMMENTING */
              <div className="fm-multimodal-stage">
                <div className="fm-stage-tip">
                  点击任意单元格即可添加修订评论（共 {currentPreview.table.rows.length} 行数据）
                </div>
                <div className="fm-table-scroll">
                  <table className="fm-data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 32 }}>#</th>
                        {currentPreview.table.headers.map((h, ci) => (
                          <th key={ci}>{h || `列${ci + 1}`}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {currentPreview.table.rows.map((row, ri) => (
                        <tr key={ri}>
                          <td className="fm-row-num">{ri + 1}</td>
                          {currentPreview.table!.headers.map((h, ci) => {
                            const hasComment = currentFileAnnotations.some(
                              (a) =>
                                a.mode === 'cell' &&
                                a.anchor.rowStart === ri &&
                                a.anchor.colStart === ci &&
                                a.status === 'open'
                            );
                            const isSelectedCell =
                              pendingDraft?.mode === 'cell' &&
                              pendingDraft.anchor.rowStart === ri &&
                              pendingDraft.anchor.colStart === ci;
                            return (
                              <td
                                key={ci}
                                className={`fm-data-cell ${hasComment ? 'has-ann' : ''} ${isSelectedCell ? 'selected' : ''}`}
                                onClick={() =>
                                  setPendingDraft({
                                    mode: 'cell',
                                    anchor: {
                                      rowStart: ri,
                                      rowEnd: ri,
                                      colStart: ci,
                                      colEnd: ci,
                                      cellLabel: `第${ri + 1}行 · ${h || `列${ci + 1}`}（${row[ci] ?? ''}）`
                                    },
                                    label: `单元格：第${ri + 1}行 · ${h || `列${ci + 1}`}`
                                  })
                                }
                              >
                                {row[ci] ?? ''}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : currentPreview?.isText ? (
              mdMode === 'edit' && (currentPreview.kind === 'markdown' || currentPreview.kind === 'text') ? (
                <InlineDocumentWorkspace
                  title={currentFile.name}
                  ext={currentFile.ext}
                  content={currentPreview.content || ''}
                  editable
                  compact
                  hideHeader
                  initialMode="edit"
                  onSave={async (nextContent) => {
                    await api.createProjectFile(project.id, {
                      name: currentFile.name,
                      content: nextContent
                    });
                    setPreviewCache((prev) => ({
                      ...prev,
                      [currentFile.id]: { ...currentPreview, content: nextContent }
                    }));
                    await onRefreshFiles();
                    onNotify(`已保存「${currentFile.name}」（自动生成改前快照）`);
                  }}
                />
              ) : (
              /* DOCUMENT PREVIEW (MD / TXT / DOCX) + TEXT SELECTION COMMENT */
              <div className="fm-multimodal-stage">
                <div className="fm-stage-tip" style={{ justifyContent: 'space-between' }}>
                  <span>鼠标划选任意文字可弹出评论框</span>
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() =>
                      setPendingDraft({
                        mode: 'text',
                        anchor: { quote: currentPreview.content.slice(0, 48).replace(/\n/g, ' ') },
                        label: `整篇文档评论：${currentFile.name}`
                      })
                    }
                  >
                    <MessageSquarePlus size={11} />
                    添加评论
                  </button>
                </div>
                <div className="fm-preview-paper" onMouseUp={handleDocumentMouseUp}>
                  {currentPreview.kind === 'markdown' ? (
                    <div
                      className="md-body"
                      style={{ fontSize: 13 }}
                      dangerouslySetInnerHTML={{ __html: renderedMarkdownHtml }}
                    />
                  ) : (
                    <pre className="fm-source-pre">{currentPreview.content || '（空文件）'}</pre>
                  )}
                </div>
              </div>
              )
            ) : (
              <div className="work-tab-empty">
                <div className="work-tab-empty-icon">{getFileIcon(currentFile)}</div>
                <h4 className="work-tab-empty-title">{currentFile.name}</h4>
                <p className="work-tab-empty-body">
                  {currentFile.ext} · {formatBytes(currentFile.sizeBytes)}。暂不支持该格式直接在线渲染，可下载或存入知识库解析。
                </p>
                <a
                  href={api.getProjectFileDownloadUrl(project.id, currentFile.id)}
                  download={currentFile.name}
                  className="btn primary sm"
                >
                  <Download size={13} />
                  下载文件
                </a>
              </div>
            )}

            {/* Pending Draft Comment Composer */}
            {pendingDraft && (
              <form className="fm-comment-composer" onSubmit={handleSaveComment}>
                <div className="fm-comment-composer-head">
                  <span className="fm-comment-anchor-pill" title={pendingDraft.label}>
                    {pendingDraft.label}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() => setPendingDraft(null)}
                  >
                    <X size={12} />
                  </button>
                </div>
                <textarea
                  className="field-textarea"
                  style={{ minHeight: 54, fontSize: 12.4 }}
                  placeholder="写下你的修改意见，保存后可一键打包发给 Telo 改稿..."
                  value={draftComment}
                  onChange={(e) => setDraftComment(e.target.value)}
                  autoFocus
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => setPendingDraft(null)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn xs primary"
                    disabled={savingComment || !draftComment.trim()}
                  >
                    {savingComment && <Loader2 size={11} className="spin" />}
                    保存评论
                  </button>
                </div>
              </form>
            )}

            {/* Saved Comments List for Active File */}
            {currentFileAnnotations.length > 0 && (
              <div className="fm-comments-list">
                <div className="fm-comments-title">本文件评论（{currentFileAnnotations.length}）</div>
                {currentFileAnnotations.map((ann, idx) => (
                  <div key={ann.id} className={`fm-comment-item ${ann.status}`}>
                    <div className="fm-comment-item-top">
                      <span className="fm-comment-idx">{idx + 1}</span>
                      <span className="fm-comment-loc">{formatAnchorSummary(ann)}</span>
                      <div style={{ display: 'inline-flex', gap: 3 }}>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 20, height: 20 }}
                          title={ann.status === 'open' ? '标记为已处理' : '重新打开'}
                          onClick={() => void handleToggleResolveAnnotation(ann)}
                        >
                          <Check size={11} color={ann.status === 'resolved' ? 'var(--ds-success)' : undefined} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          style={{ width: 20, height: 20 }}
                          title="删除评论"
                          onClick={() => void handleDeleteAnnotation(ann)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    <div className="fm-comment-body">{ann.comment}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* FILES LIST TAB */
          <div
            ref={depositWrapRef}
            className={`fm-list-wrap ${dragOver ? 'drag-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleUploadFiles(e.target.files);
                }
              }}
            />

            <div className="fm-project-bar">
              <div className="fm-project-label" title={project.name}>
                <FolderOpen size={14} color="var(--brand)" style={{ flexShrink: 0 }} />
                <span>{project.name}</span>
              </div>
              <div className="fm-project-actions">
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => setCreatingFile((v) => !v)}
                  title="新建文本、Markdown 或 CSV 文件"
                >
                  <FilePlus size={12} />
                  新建文件
                </button>
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  title="上传文档、图片或表格到项目目录"
                >
                  {uploading ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
                  上传
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 24, height: 24 }}
                  onClick={() => void onRefreshFiles()}
                  disabled={loadingFiles}
                  title="刷新文件列表"
                >
                  <RefreshCw size={13} className={loadingFiles ? 'spin' : ''} />
                </button>
              </div>
            </div>

            {project.localPath && (
              <div className="fm-local-mount-bar" title={project.localPath}>
                <FolderOpen size={12} className="fm-local-mount-ico" />
                <span className="fm-local-mount-path">本机直连：{project.localPath}</span>
                {desktopMode && (
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => void openNativePath(project.localPath!)}
                  >
                    打开目录
                  </button>
                )}
              </div>
            )}

            {creatingFile && (
              <form className="provider-form-card" onSubmit={handleCreateFileSubmit}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12.6, fontWeight: 600 }}>新建项目文件</span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 22, height: 22 }}
                    onClick={() => setCreatingFile(false)}
                  >
                    <X size={13} />
                  </button>
                </div>
                <div>
                  <label className="field-label" htmlFor="fm-new-name">
                    文件名
                  </label>
                  <input
                    id="fm-new-name"
                    className="field-input"
                    placeholder="例如：教学大纲.md 或 课程表.csv"
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    autoFocus
                    disabled={savingNewFile}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="fm-new-content">
                    初始内容
                  </label>
                  <textarea
                    id="fm-new-content"
                    className="field-textarea"
                    placeholder="输入 Markdown、文本或 CSV 内容（可留空）"
                    value={newFileContent}
                    onChange={(e) => setNewFileContent(e.target.value)}
                    disabled={savingNewFile}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => setCreatingFile(false)}
                    disabled={savingNewFile}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn xs primary"
                    disabled={savingNewFile || !newFileName.trim()}
                  >
                    {savingNewFile && <Loader2 size={11} className="spin" />}
                    创建文件
                  </button>
                </div>
              </form>
            )}

            {loadingFiles && files.length === 0 ? (
              <div className="work-tab-empty">
                <Loader2 size={18} className="spin" color="var(--brand)" />
                <p className="work-tab-empty-body">正在加载项目文件...</p>
              </div>
            ) : files.length === 0 ? (
              <div className="work-tab-empty" style={{ padding: '26px 14px' }}>
                <div className="work-tab-empty-icon">
                  <Upload size={18} />
                </div>
                <h4 className="work-tab-empty-title">项目目录还是空的</h4>
                <p className="work-tab-empty-body">
                  支持新建或上传文档、图片与表格，点击文件即可在多标签中预览与评论。
                </p>
              </div>
            ) : (
              <div className="fm-file-list">
                {files.map((file) => {
                  const rowMenuId = `row-${file.id}`;
                  const openCount = annotations.filter(
                    (a) => a.fileId === file.id && a.status === 'open'
                  ).length;
                  return (
                    <div
                      key={file.id}
                      className={`fm-file-item ${openFileIds.includes(file.id) ? 'selected' : ''}`}
                      onClick={() => handleOpenFile(file)}
                    >
                      <span className="fm-file-ico">{getFileIcon(file)}</span>
                      <div className="fm-file-meta">
                        <span className="fm-file-name" title={file.name}>
                          {file.name}
                          {openCount > 0 && (
                            <span className="work-tab-dot" style={{ marginLeft: 6 }}>
                              {openCount}
                            </span>
                          )}
                        </span>
                        <span className="fm-file-sub">
                          {file.ext} · {formatBytes(file.sizeBytes)} · {formatRelativeTime(file.updatedAt)}
                        </span>
                      </div>
                      <div
                        className="fm-file-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isHtmlProjectFile(file) && (
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 24, height: 24 }}
                            title="查看 HTML 源码"
                            onClick={() => handleOpenFileSource(file)}
                          >
                            <Code2 size={12} />
                          </button>
                        )}
                        <div className="fm-deposit-anchor">
                          <button
                            type="button"
                            className={`icon-btn ${depositMenuKey === rowMenuId ? 'active' : ''}`}
                            style={{ width: 24, height: 24 }}
                            title="存入知识库"
                            onClick={() =>
                              setDepositMenuKey((cur) => (cur === rowMenuId ? null : rowMenuId))
                            }
                          >
                            <BookOpen size={12} />
                          </button>
                          {renderDepositDropdown(file, rowMenuId)}
                        </div>
                        {desktopMode && (
                          <>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 24, height: 24 }}
                              title="使用本机应用打开（WPS / Office）"
                              onClick={() => void handleOpenFileNatively(file, false)}
                            >
                              <ExternalLink size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 24, height: 24 }}
                              title="在资源管理器中显示"
                              onClick={() => void handleOpenFileNatively(file, true)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          </>
                        )}
                        <a
                          href={api.getProjectFileDownloadUrl(project.id, file.id)}
                          download={file.name}
                          className="icon-btn"
                          style={{ width: 24, height: 24 }}
                          title="下载文件"
                        >
                          <Download size={12} />
                        </a>
                        <button
                          type="button"
                          className="icon-btn danger"
                          style={{ width: 24, height: 24 }}
                          onClick={() => onDeleteFile(file)}
                          title="删除文件"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
