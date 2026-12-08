import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  KbEngineStatusDTO,
  KbFileContentResponse,
  KbFileDTO,
  KnowledgeBaseDTO,
  UserDTO,
  WikiConflictDTO,
  WikiGraphDTO,
  WikiPageDetailResponse,
  WikiPageDTO
} from '@teachcub/shared';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  Database,
  Download,
  Eye,
  FilePlus,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { formatBytes, formatRelativeTime } from '../utils/format';
import { FileTypeIcon } from './FileTypeIcon';
import { InlineDocumentWorkspace } from './InlineDocumentWorkspace';
import { RichMarkdown } from './RichMarkdown';

type KbPageSection = 'kb' | 'wiki-graph' | 'wiki-list' | 'wiki-conflicts' | 'wiki-page';

interface LibraryPageProps {
  user: UserDTO;
  knowledgeBases: KnowledgeBaseDTO[];
  kbEngine: KbEngineStatusDTO | null;
  selectedKbIds: string[];
  wikiPages: WikiPageDTO[];
  pendingConflicts: WikiConflictDTO[];
  initialWikiPageId?: string | null;
  initialConflictId?: string | null;
  initialKbId?: string | null;
  initialReadDocName?: string | null;
  onConsumeInitialTarget?: () => void;
  onToggleSelectKb: (kbId: string) => void;
  onOpenCreateKb: () => void;
  onDeleteKb: (kb: KnowledgeBaseDTO) => void;
  onRefreshKbs: () => Promise<void>;
  onRefreshWiki: () => Promise<void>;
  onOpenKbModelSettings: () => void;
  onJumpToSource: (sourceType: 'messages' | 'chat', sourceId: string) => void;
  onInsertWikiToChat: (page: WikiPageDTO) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  user,
  knowledgeBases,
  kbEngine,
  selectedKbIds,
  wikiPages,
  pendingConflicts,
  initialWikiPageId,
  initialConflictId,
  initialKbId,
  initialReadDocName,
  onConsumeInitialTarget,
  onToggleSelectKb,
  onOpenCreateKb,
  onDeleteKb,
  onRefreshKbs,
  onRefreshWiki,
  onOpenKbModelSettings,
  onJumpToSource,
  onInsertWikiToChat,
  onNotify
}) => {
  const [section, setSection] = useState<KbPageSection>('kb');
  const [search, setSearch] = useState('');

  // KB folder & files state
  const [activeKbId, setActiveKbId] = useState<string | null>(
    () => initialKbId || knowledgeBases[0]?.id || null
  );
  const [activeKbFresh, setActiveKbFresh] = useState<KnowledgeBaseDTO | null>(null);
  const [kbFiles, setKbFiles] = useState<KbFileDTO[]>([]);
  const [loadingKbFiles, setLoadingKbFiles] = useState(false);
  const [uploadingKb, setUploadingKb] = useState(false);
  const [rebuildingKbId, setRebuildingKbId] = useState<string | null>(null);
  const [creatingNote, setCreatingNote] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const kbUploadRef = useRef<HTMLInputElement>(null);

  // Full-text KB document inline view (replaces modal!)
  const [readingDoc, setReadingDoc] = useState<KbFileContentResponse | null>(null);
  const [loadingDocRead, setLoadingDocRead] = useState(false);
  const [readingDocTitle, setReadingDocTitle] = useState('');
  const [readingDocKbId, setReadingDocKbId] = useState<string | null>(null);

  // Memory (Personal Wiki & Knowledge Graph) state
  const [wikiGraph, setWikiGraph] = useState<WikiGraphDTO>({ nodes: [], edges: [] });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [wikiTagFilter, setWikiTagFilter] = useState<string>('all');
  const [activeWikiId, setActiveWikiId] = useState<string | null>(null);
  const [wikiDetail, setWikiDetail] = useState<WikiPageDetailResponse | null>(null);
  const [loadingWikiDetail, setLoadingWikiDetail] = useState(false);
  const [editingWiki, setEditingWiki] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editTagsText, setEditTagsText] = useState('');
  const [savingWiki, setSavingWiki] = useState(false);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);

  // Create Wiki modal
  const [createWikiOpen, setCreateWikiOpen] = useState(false);
  const [newWikiTitle, setNewWikiTitle] = useState('');
  const [newWikiTags, setNewWikiTags] = useState('');
  const [newWikiContent, setNewWikiContent] = useState('');

  const loadGraph = useCallback(async () => {
    try {
      const res = await api.getWikiGraph();
      setWikiGraph(res.graph);
    } catch {
      // Non-blocking
    }
  }, []);

  const openWikiPage = useCallback(
    async (pageId: string) => {
      setActiveWikiId(pageId);
      setSection('wiki-page');
      setEditingWiki(false);
      setRevisionsOpen(false);
      setLoadingWikiDetail(true);
      try {
        const detail = await api.getWikiPage(pageId);
        setWikiDetail(detail);
        setEditTitle(detail.page.title);
        setEditContent(detail.page.content);
        setEditTagsText(detail.page.tags.join('、'));
      } catch (err) {
        onNotify(err instanceof ApiError ? err.message : '加载记忆页面失败', 'error');
      } finally {
        setLoadingWikiDetail(false);
      }
    },
    [onNotify]
  );

  const openKbDocReader = useCallback(
    async (kbId: string, file: KbFileDTO) => {
      setReadingDocKbId(kbId);
      setReadingDocTitle(file.name);
      setReadingDoc(null);
      setLoadingDocRead(true);
      try {
        const res = await api.getKbFileContent(kbId, file.id);
        setReadingDoc(res);
      } catch (err) {
        onNotify(err instanceof ApiError ? err.message : '读取知识库文档失败', 'error');
        setReadingDocTitle('');
        setReadingDocKbId(null);
      } finally {
        setLoadingDocRead(false);
      }
    },
    [onNotify]
  );

  const closeKbDocReader = useCallback(() => {
    setReadingDoc(null);
    setLoadingDocRead(false);
    setReadingDocTitle('');
    setReadingDocKbId(null);
  }, []);

  const handleSaveKbDoc = async (nextContent: string) => {
    if (!readingDoc || !readingDocKbId) return;
    try {
      const updated = await api.updateKbFileContent(readingDocKbId, readingDoc.file.id, nextContent);
      setReadingDoc(updated);
      setKbFiles((prev) => prev.map((f) => (f.id === updated.file.id ? updated.file : f)));
      await onRefreshKbs();
      onNotify(`已保存「${updated.file.name}」并同步重建 ${updated.file.chunkCount} 段索引`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存文档失败', 'error');
      throw err;
    }
  };

  const pendingReadTargetRef = useRef<{ kbId: string | null; docName: string } | null>(null);

  // Handle deep-link targets from chat / settings / search
  useEffect(() => {
    if (initialWikiPageId) {
      void openWikiPage(initialWikiPageId);
      onConsumeInitialTarget?.();
    } else if (initialConflictId) {
      setSection('wiki-conflicts');
      onConsumeInitialTarget?.();
    } else if (initialKbId) {
      if (initialReadDocName) {
        pendingReadTargetRef.current = { kbId: initialKbId, docName: initialReadDocName };
      }
      setActiveKbId(initialKbId);
      setSection('kb');
      onConsumeInitialTarget?.();
    } else if (initialReadDocName) {
      pendingReadTargetRef.current = { kbId: null, docName: initialReadDocName };
      setSection('kb');
      onConsumeInitialTarget?.();
    }
  }, [initialWikiPageId, initialConflictId, initialKbId, initialReadDocName, openWikiPage, onConsumeInitialTarget]);

  // Default active KB selection (never clobber an incoming deep-link `initialKbId`)
  useEffect(() => {
    if (initialKbId) return;
    if (!activeKbId && knowledgeBases.length > 0) {
      setActiveKbId(knowledgeBases[0].id);
    } else if (activeKbId && !knowledgeBases.some((k) => k.id === activeKbId)) {
      setActiveKbId(knowledgeBases[0]?.id || null);
    }
  }, [activeKbId, initialKbId, knowledgeBases]);

  const activeKbExists = Boolean(activeKbId && knowledgeBases.some((k) => k.id === activeKbId));
  const openKbDocReaderRef = useRef(openKbDocReader);
  openKbDocReaderRef.current = openKbDocReader;
  const consumeInitialTargetRef = useRef(onConsumeInitialTarget);
  consumeInitialTargetRef.current = onConsumeInitialTarget;

  // Reset search filter when switching KB folder so stale query never hides files in another KB
  useEffect(() => {
    setSearch('');
  }, [activeKbId]);

  // Reset local fresh snapshot whenever parent knowledgeBases prop refreshes
  useEffect(() => {
    setActiveKbFresh(null);
  }, [knowledgeBases]);

  // Load files of active KB folder (skip if KB was just deleted; never refetch on unrelated parent re-renders)
  useEffect(() => {
    if (section !== 'kb' || !activeKbId || !activeKbExists) return;
    let cancelled = false;
    setLoadingKbFiles(true);
    api
      .listKbFiles(activeKbId)
      .then((res) => {
        if (cancelled) return;
        setKbFiles(res.files || []);
        if (res.knowledgeBase) {
          setActiveKbFresh(res.knowledgeBase);
        }
        const pending = pendingReadTargetRef.current;
        const targetDocName =
          pending && (!pending.kbId || pending.kbId === activeKbId)
            ? pending.docName
            : !pending
              ? initialReadDocName
              : null;
        if (targetDocName) {
          const list = res.files || [];
          const found =
            list.find((f) => f.name === targetDocName) ||
            list.find((f) => f.name.includes(targetDocName) || targetDocName.includes(f.name));
          pendingReadTargetRef.current = null;
          if (found) {
            void openKbDocReaderRef.current(activeKbId, found);
          }
          consumeInitialTargetRef.current?.();
        }
      })
      .catch(() => {
        if (!cancelled) setKbFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingKbFiles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, activeKbId, activeKbExists, initialReadDocName]);

  // Refresh Wiki graph when opening memory views
  useEffect(() => {
    if (section === 'wiki-graph') {
      void loadGraph();
    }
  }, [section, loadGraph, wikiPages.length]);

  const baseActiveKb = knowledgeBases.find((k) => k.id === activeKbId) || knowledgeBases[0] || null;
  const activeKb =
    baseActiveKb && activeKbFresh?.id === baseActiveKb.id
      ? { ...baseActiveKb, ...activeKbFresh }
      : baseActiveKb;

  const filteredKbFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return kbFiles;
    return kbFiles.filter(
      (f) => f.name.toLowerCase().includes(q) || f.uploaderName.toLowerCase().includes(q)
    );
  }, [kbFiles, search]);

  const allWikiTags = useMemo(() => {
    const set = new Set<string>();
    for (const p of wikiPages) {
      for (const t of p.tags) set.add(t);
    }
    return Array.from(set);
  }, [wikiPages]);

  const filteredWikiPages = useMemo(() => {
    const q = search.trim().toLowerCase();
    return wikiPages.filter((p) => {
      if (wikiTagFilter !== 'all' && !p.tags.includes(wikiTagFilter)) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [wikiPages, wikiTagFilter, search]);

  const graphLayout = useMemo(() => {
    const n = wikiGraph.nodes.length;
    const W = 760;
    const H = n <= 2 ? 210 : n <= 5 ? 300 : 380;
    const cx = W / 2;
    const cy = H / 2;
    const pos = new Map<string, { x: number; y: number }>();
    if (n === 1) {
      pos.set(wikiGraph.nodes[0].id, { x: cx, y: cy });
    } else if (n === 2) {
      pos.set(wikiGraph.nodes[0].id, { x: cx - 150, y: cy });
      pos.set(wikiGraph.nodes[1].id, { x: cx + 150, y: cy });
    } else if (n > 2) {
      const rx = Math.min(250, 120 + n * 24);
      const ry = Math.min(130, 68 + n * 12);
      wikiGraph.nodes.forEach((node, idx) => {
        const angle = -Math.PI / 2 + (idx / n) * Math.PI * 2;
        pos.set(node.id, {
          x: Math.round(cx + Math.cos(angle) * rx),
          y: Math.round(cy + Math.sin(angle) * ry)
        });
      });
    }
    return { W, H, pos };
  }, [wikiGraph.nodes]);

  const handleUploadKbFiles = async (files: FileList | null) => {
    if (!activeKb || !files || files.length === 0) return;
    setUploadingKb(true);
    try {
      const uploadedFiles: KbFileDTO[] = [];
      for (const f of Array.from(files)) {
        const up = await api.uploadKbFile(activeKb.id, f);
        uploadedFiles.push(up.file);
      }
      const res = await api.listKbFiles(activeKb.id);
      setKbFiles(res.files);
      if (res.knowledgeBase) setActiveKbFresh(res.knowledgeBase);
      await onRefreshKbs();
      const totalChunks = uploadedFiles.reduce((sum, f) => sum + (f.chunkCount || 0), 0);
      const zeroFiles = uploadedFiles.filter((f) => (f.chunkCount || 0) === 0);
      if (zeroFiles.length > 0) {
        const hasLegacyPpt = zeroFiles.some((z) => z.ext.toLowerCase() === '.ppt');
        const extraTip = hasLegacyPpt
          ? '老版 .ppt 建议在 WPS/PowerPoint 中另存为 .pptx 或 .pdf 后重新上传'
          : '可能是纯图片扫描件、加密文档或空文件，扫描件可配置视觉模型后点「重建向量」';
        onNotify(
          `已上传 ${uploadedFiles.length} 个文件（共解析 ${totalChunks} 段），但「${zeroFiles[0]!.name}」等 ${zeroFiles.length} 个文件未提取出文字（${extraTip}）`,
          'error'
        );
      } else {
        onNotify(`已上传并解析 ${uploadedFiles.length} 个文件至「${activeKb.name}」（共 ${totalChunks} 段索引）`);
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '上传知识库文件失败', 'error');
    } finally {
      setUploadingKb(false);
    }
  };

  const autoRebuiltOfficialRef = useRef<Set<string>>(new Set());

  const handleRebuildKbVectors = async () => {
    if (!activeKb || rebuildingKbId) return;
    setRebuildingKbId(activeKb.id);
    try {
      const res = await api.rebuildKbVectors(activeKb.id);
      await onRefreshKbs();
      const filesRes = await api.listKbFiles(activeKb.id).catch(() => null);
      if (filesRes?.files) {
        setKbFiles(filesRes.files);
      }
      if (filesRes?.knowledgeBase) {
        setActiveKbFresh(filesRes.knowledgeBase);
      }
      const isOk =
        res.totalChunks === 0 ||
        res.embeddedChunks > 0 ||
        res.skippedChunks === res.totalChunks;
      onNotify(res.message, isOk ? 'info' : 'error');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '重建知识库向量失败', 'error');
    } finally {
      setRebuildingKbId(null);
    }
  };

  // Auto-warmup vectors once for the built-in Official Guide KB when user already has an Embedding model enabled
  useEffect(() => {
    if (
      !activeKb ||
      !activeKb.isOfficial ||
      !activeKb.vectorModel ||
      activeKb.hybridReady ||
      (activeKb.totalChunkCount ?? 0) === 0 ||
      rebuildingKbId
    ) {
      return;
    }
    const key = `${activeKb.id}::${activeKb.vectorModel}`;
    if (autoRebuiltOfficialRef.current.has(key)) return;
    autoRebuiltOfficialRef.current.add(key);
    setRebuildingKbId(activeKb.id);
    void api
      .rebuildKbVectors(activeKb.id)
      .then(async () => {
        await onRefreshKbs();
        const filesRes = await api.listKbFiles(activeKb.id).catch(() => null);
        if (filesRes?.knowledgeBase) {
          setActiveKbFresh(filesRes.knowledgeBase);
        }
      })
      .catch(() => {
        // Offline or transient embedding failure: stay quietly on keyword retrieval
      })
      .finally(() => {
        setRebuildingKbId(null);
      });
  }, [activeKb, rebuildingKbId, onRefreshKbs]);

  const handleCreateKbTextNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKb || !noteTitle.trim() || !noteBody.trim()) return;
    try {
      const name = noteTitle.trim().endsWith('.md') ? noteTitle.trim() : `${noteTitle.trim()}.md`;
      await api.createKbTextFile(activeKb.id, { name, content: noteBody.trim() });
      setNoteTitle('');
      setNoteBody('');
      setCreatingNote(false);
      const res = await api.listKbFiles(activeKb.id);
      setKbFiles(res.files);
      await onRefreshKbs();
      onNotify(`已写入知识条目「${name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '创建条目失败', 'error');
    }
  };

  const handleCreateWikiPage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWikiTitle.trim()) return;
    try {
      const tags = newWikiTags
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.createWikiPage({
        title: newWikiTitle.trim(),
        content: newWikiContent.trim() || `# ${newWikiTitle.trim()}\n\n在此记录你的长期背景、口径与关键事实。`,
        tags
      });
      setCreateWikiOpen(false);
      setNewWikiTitle('');
      setNewWikiTags('');
      setNewWikiContent('');
      await Promise.all([onRefreshWiki(), loadGraph()]);
      onNotify(`已新建个人记忆页「${res.page.title}」`);
      await openWikiPage(res.page.id);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '新建记忆页面失败', 'error');
    }
  };

  const handleSaveWikiPage = async () => {
    if (!wikiDetail) return;
    setSavingWiki(true);
    try {
      const tags = editTagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateWikiPage(wikiDetail.page.id, {
        title: editTitle.trim() || wikiDetail.page.title,
        content: editContent,
        tags,
        note: '手动编辑更新'
      });
      await Promise.all([onRefreshWiki(), openWikiPage(wikiDetail.page.id), loadGraph()]);
      setEditingWiki(false);
      onNotify('记忆页面已保存并留存版本快照');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存失败', 'error');
    } finally {
      setSavingWiki(false);
    }
  };

  const handleResolveConflict = async (
    cf: WikiConflictDTO,
    action: 'keep' | 'replace' | 'merge' | 'outdated'
  ) => {
    setResolvingConflictId(cf.id);
    try {
      await api.resolveWikiConflict(cf.id, { action });
      await Promise.all([onRefreshWiki(), loadGraph()]);
      if (section === 'wiki-page' && activeWikiId === cf.pageId) {
        await openWikiPage(cf.pageId);
      }
      const labels: Record<typeof action, string> = {
        keep: '已保留旧版口径',
        replace: '已替换为新版口径（旧版已存入版本历史）',
        merge: '已合并新旧版本',
        outdated: '已标记旧版为过时并采用新版'
      };
      onNotify(labels[action]);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '处理冲突失败', 'error');
    } finally {
      setResolvingConflictId(null);
    }
  };

  const canWriteActiveKb = Boolean(
    activeKb && (!activeKb.isOfficial || user.role === 'admin') && (activeKb.scope === 'personal' || user.role === 'admin')
  );
  const railTab: 'kb' | 'memory' = section === 'kb' ? 'kb' : 'memory';

  const switchRailTab = (next: 'kb' | 'memory') => {
    closeKbDocReader();
    setSearch('');
    if (next === 'kb') {
      setSection('kb');
    } else {
      if (section === 'kb') {
        setSection('wiki-graph');
        void loadGraph();
      }
    }
  };

  return (
    <div className="telo-split-view">
      {/* Left Secondary Rail: Teamily-style [知识库 | 记忆] Privacy Segmented Switch */}
      <aside className="telo-sub-rail">
        <div className="telo-sub-header">
          <div>
            <h2>{railTab === 'kb' ? '知识库' : '个人记忆'}</h2>
            <div className="telo-space-pill">
              <span className="telo-online-dot" />
              <span>{railTab === 'kb' ? `${user.displayName || user.username} 的 Telo` : '私有记忆 · 仅本人可见'}</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            title={railTab === 'kb' ? '刷新知识库' : '刷新个人记忆'}
            onClick={() => void Promise.all([onRefreshKbs(), onRefreshWiki(), loadGraph()])}
          >
            <RefreshCw size={15} />
          </button>
        </div>

        {/* Teamily-style Top Segmented Switch: keeps private Memory hidden until explicitly switched */}
        <div className="telo-lib-mode-switch" role="tablist" aria-label="知识库与记忆切换">
          <button
            type="button"
            role="tab"
            aria-selected={railTab === 'kb'}
            className={`telo-lib-mode-btn ${railTab === 'kb' ? 'active' : ''}`}
            onClick={() => switchRailTab('kb')}
          >
            知识库
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={railTab === 'memory'}
            className={`telo-lib-mode-btn ${railTab === 'memory' ? 'active' : ''}`}
            onClick={() => switchRailTab('memory')}
          >
            <span>记忆</span>
            {pendingConflicts.length > 0 && railTab === 'kb' && (
              <span className="telo-lib-mode-dot" title="记忆中有待确认冲突" aria-label="记忆中有待确认冲突" />
            )}
          </button>
        </div>

        {/* Full-width Teamily-style Primary Create CTA */}
        <button
          type="button"
          className="telo-lib-create-cta"
          onClick={() => {
            if (railTab === 'kb') {
              onOpenCreateKb();
            } else {
              setCreateWikiOpen(true);
            }
          }}
        >
          <Plus size={15} />
          <span>{railTab === 'kb' ? '新建知识库' : '新建记忆页'}</span>
        </button>

        <div className="telo-sub-search">
          <Search size={14} />
          <input
            placeholder={railTab === 'kb' ? '搜索当前知识库文档…' : '搜索个人记忆主题…'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="telo-sub-scroll">
          {railTab === 'kb' ? (
            /* TAB 1: PURE KNOWLEDGE BASES ONLY (zero private memory exposed!) */
            <div className="telo-lib-nav-group">
              {knowledgeBases.map((kb) => {
                const active = section === 'kb' && activeKb?.id === kb.id;
                return (
                  <button
                    key={kb.id}
                    type="button"
                    className={`telo-lib-nav-item ${active ? 'active' : ''}`}
                    onClick={() => {
                      closeKbDocReader();
                      setActiveKbId(kb.id);
                      setSection('kb');
                    }}
                  >
                    {kb.isOfficial ? (
                      <BookOpen size={14} color="var(--brand-text, #2563eb)" />
                    ) : (
                      <FolderOpen size={14} />
                    )}
                    <span className="telo-wiki-rail-title">{kb.name}</span>
                    {kb.isOfficial && <span className="telo-official-pill">官方</span>}
                    <small>{kb.fileCount}</small>
                  </button>
                );
              })}
            </div>
          ) : (
            /* TAB 2: PERSONAL MEMORY ONLY (Knowledge Graph, All Pages, Conflicts, Private Pages) */
            <>
              <div className="telo-lib-nav-group">
                <button
                  type="button"
                  className={`telo-lib-nav-item ${section === 'wiki-graph' ? 'active' : ''}`}
                  onClick={() => {
                    closeKbDocReader();
                    setSection('wiki-graph');
                    void loadGraph();
                  }}
                >
                  <Network size={14} />
                  <span>总览地图</span>
                  <small>{wikiPages.length}</small>
                </button>
                <button
                  type="button"
                  className={`telo-lib-nav-item ${section === 'wiki-list' ? 'active' : ''}`}
                  onClick={() => {
                    closeKbDocReader();
                    setSection('wiki-list');
                  }}
                >
                  <Sparkles size={14} />
                  <span>全部记忆</span>
                  <small>{wikiPages.length}</small>
                </button>
                <button
                  type="button"
                  className={`telo-lib-nav-item ${section === 'wiki-conflicts' ? 'active' : ''}`}
                  onClick={() => {
                    closeKbDocReader();
                    setSection('wiki-conflicts');
                  }}
                >
                  <AlertTriangle size={14} color={pendingConflicts.length > 0 ? '#d97706' : undefined} />
                  <span>冲突待确认</span>
                  {pendingConflicts.length > 0 && (
                    <span className="telo-conflict-badge">{pendingConflicts.length}</span>
                  )}
                </button>
              </div>

              {filteredWikiPages.length > 0 && (
                <>
                  <div className="telo-sub-section-title" style={{ marginTop: 14 }}>
                    <span>我的记忆页（{filteredWikiPages.length}）</span>
                  </div>
                  <div className="telo-wiki-rail-list">
                    {filteredWikiPages.slice(0, 16).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`telo-wiki-rail-page ${section === 'wiki-page' && activeWikiId === p.id ? 'active' : ''}`}
                        onClick={() => void openWikiPage(p.id)}
                      >
                        <span className="telo-wiki-rail-dot" />
                        <span className="telo-wiki-rail-title">{p.title}</span>
                        {p.pendingConflictCount > 0 && <span className="telo-conflict-dot" title="存在待确认冲突" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Main White Floating Canvas */}
      <div className="telo-sub-main">
        {/* ==================== MODULE 1: KNOWLEDGE BASE FOLDER OR INLINE DOC VIEW ==================== */}
        {section === 'kb' && (readingDoc || loadingDocRead) ? (
          <InlineDocumentWorkspace
            title={readingDoc?.file.name || readingDocTitle}
            ext={readingDoc?.file.ext}
            subtitle={
              readingDoc
                ? `${activeKb?.name || '知识库'} · ${readingDoc.file.uploaderName || '系统'} · ${formatBytes(readingDoc.file.sizeBytes)} · 已切分 ${readingDoc.file.chunkCount} 段索引`
                : '正在加载文档…'
            }
            content={readingDoc?.content || ''}
            loading={loadingDocRead}
            editable={Boolean(readingDoc?.isText && canWriteActiveKb)}
            readOnlyHint={activeKb?.isOfficial && user.role !== 'admin' ? '官方只读' : undefined}
            backLabel={`返回「${activeKb?.name || '文件列表'}」`}
            onBack={closeKbDocReader}
            onSave={handleSaveKbDoc}
            headerActions={
              (readingDoc?.file.name || readingDocTitle).includes('免费领取') ? (
                <button
                  type="button"
                  className="btn xs primary"
                  onClick={onOpenKbModelSettings}
                >
                  <Settings2 size={12} />
                  去设置填 API Key
                </button>
              ) : undefined
            }
          />
        ) : section === 'kb' && (
          <div className="telo-market-wrap">
            {!activeKb ? (
              <div className="telo-empty-card" style={{ marginTop: 24 }}>
                <p>还没有知识库，点此新建一个个人或共享知识库，上传制度、教案或论文资料。</p>
                <button type="button" className="btn sm primary" onClick={onOpenCreateKb}>
                  <Plus size={13} />
                  新建知识库
                </button>
              </div>
            ) : (
              <>
                <div className="telo-market-head">
                  <div className="telo-row-between">
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <h1>{activeKb.name}</h1>
                        {activeKb.isOfficial ? (
                          <span className="badge brand">官方内置</span>
                        ) : (
                          <span className="badge">{activeKb.scope === 'shared' ? '团队共享' : '个人库'}</span>
                        )}
                        {activeKb.fileCount > 0 && (activeKb.totalChunkCount ?? 0) === 0 ? (
                          <span
                            className="badge telo-kb-vector-badge pending"
                            title="文件已保存但尚未提取出可检索正文，可点击「重建向量」重新解析"
                          >
                            <AlertTriangle size={11} />
                            未解析出正文（0 段）
                          </span>
                        ) : activeKb.vectorModel ? (
                          <span
                            className={`badge telo-kb-vector-badge ${
                              activeKb.hybridReady || activeKb.fileCount === 0 ? 'ready' : 'pending'
                            }`}
                            title={`语义向量模型：${activeKb.vectorModel}`}
                          >
                            <Sparkles size={11} />
                            {activeKb.fileCount === 0
                              ? '已启用语义向量 · 待上传文档'
                              : activeKb.hybridReady
                                ? `已启用语义向量 ${activeKb.vectorChunkCount ?? 0}/${activeKb.totalChunkCount ?? 0} 段`
                                : `待建语义向量 ${activeKb.vectorChunkCount ?? 0}/${activeKb.totalChunkCount ?? 0} 段`}
                          </span>
                        ) : kbEngine?.mode === 'weknora' && !activeKb.isOfficial ? (
                          <span className="badge muted">深度语义检索</span>
                        ) : (
                          <span className="badge muted">内建关键词检索</span>
                        )}
                      </div>
                      <p className="telo-page-sub">
                        {activeKb.description || '上传教学大纲、管理制度与参考资料，对话中自动检出出处'}
                      </p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap', flexShrink: 0 }}>
                      <button
                        type="button"
                        className={`btn xs ${selectedKbIds.includes(activeKb.id) ? 'primary' : ''}`}
                        style={{ whiteSpace: 'nowrap' }}
                        onClick={() => onToggleSelectKb(activeKb.id)}
                      >
                        {selectedKbIds.includes(activeKb.id) ? <Check size={12} /> : <Database size={12} />}
                        {selectedKbIds.includes(activeKb.id) ? '对话中已选用' : '对话中选用'}
                      </button>
                      <button
                        type="button"
                        className="btn xs"
                        style={{ whiteSpace: 'nowrap' }}
                        onClick={onOpenKbModelSettings}
                      >
                        <Settings2 size={12} />
                        检索模型
                      </button>
                      {activeKb.vectorModel && (canWriteActiveKb || activeKb.isOfficial) && (
                        <button
                          type="button"
                          className="btn xs telo-kb-rebuild-btn"
                          style={{ whiteSpace: 'nowrap' }}
                          disabled={rebuildingKbId === activeKb.id}
                          title={`使用 ${activeKb.vectorModel} 补全或重建当前知识库语义向量`}
                          onClick={() => void handleRebuildKbVectors()}
                        >
                          {rebuildingKbId === activeKb.id ? (
                            <Loader2 size={12} className="spin" />
                          ) : (
                            <RefreshCw size={12} />
                          )}
                          {rebuildingKbId === activeKb.id ? '重建中…' : '重建向量'}
                        </button>
                      )}
                      {canWriteActiveKb && (
                        <>
                          <input
                            ref={kbUploadRef}
                            type="file"
                            multiple
                            accept=".md,.markdown,.txt,.pdf,.docx,.doc,.pptx,.ppt,.xlsx,.xls,.csv,.json,.html,.htm,.png,.jpg,.jpeg,.webp"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              void handleUploadKbFiles(e.target.files);
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            className="btn xs"
                            style={{ whiteSpace: 'nowrap' }}
                            onClick={() => setCreatingNote((v) => !v)}
                          >
                            <FilePlus size={12} />
                            写条目
                          </button>
                          <button
                            type="button"
                            className="btn xs primary"
                            style={{ whiteSpace: 'nowrap' }}
                            disabled={uploadingKb}
                            onClick={() => kbUploadRef.current?.click()}
                          >
                            {uploadingKb ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
                            {uploadingKb ? '解析建索引中…' : '上传资料'}
                          </button>
                        </>
                      )}
                      {!activeKb.isOfficial && canWriteActiveKb && (
                        <button
                          type="button"
                          className="icon-btn sm danger"
                          title="删除该知识库"
                          onClick={() => onDeleteKb(activeKb)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {creatingNote && (
                  <form className="telo-note-form" onSubmit={handleCreateKbTextNote}>
                    <input
                      className="field-input sm"
                      placeholder="条目标题（例如：2026本科毕业论文格式要求）"
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      required
                    />
                    <textarea
                      className="field-textarea"
                      rows={4}
                      placeholder="粘贴正文内容，提交后自动切块建索引…"
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                      required
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button type="button" className="btn xs" onClick={() => setCreatingNote(false)}>
                        取消
                      </button>
                      <button type="submit" className="btn xs primary">
                        保存并建索引
                      </button>
                    </div>
                  </form>
                )}

                {loadingKbFiles ? (
                  <div className="telo-loading-row">
                    <Loader2 size={15} className="spin" />
                    <span>正在加载知识文档…</span>
                  </div>
                ) : filteredKbFiles.length === 0 ? (
                  <div className="telo-empty-card">
                    当前知识库暂无匹配文件，点击右上角「上传资料」或「写条目」即可自动切块建索引。
                  </div>
                ) : (
                  <div className="telo-lib-table-wrap">
                    <table className="telo-lib-table">
                      <thead>
                        <tr>
                          <th style={{ width: '44%' }}>名称</th>
                          <th>类型</th>
                          <th>上传者</th>
                          <th>更新时间</th>
                          <th>大小</th>
                          <th style={{ textAlign: 'right' }}>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredKbFiles.map((f) => (
                          <tr key={f.id}>
                            <td>
                              <div className="telo-art-name-cell">
                                <FileTypeIcon name={f.name} ext={f.ext} size={30} />
                                <button
                                  type="button"
                                  className="telo-art-title-link"
                                  title={`点击阅读 ${f.name}`}
                                  onClick={() => void openKbDocReader(activeKb.id, f)}
                                >
                                  {f.name}
                                </button>
                              </div>
                            </td>
                            <td>
                              <span>{f.fileType}</span>
                              {f.chunkCount > 0 ? (
                                <span
                                  className="badge"
                                  style={{ marginLeft: 6, fontSize: 10.5, padding: '1px 6px' }}
                                >
                                  {f.chunkCount} 段
                                </span>
                              ) : (
                                <span
                                  className="badge telo-kb-vector-badge pending"
                                  style={{ marginLeft: 6, fontSize: 10.5, padding: '1px 6px' }}
                                  title={
                                    f.ext.toLowerCase() === '.ppt'
                                      ? '老版 .ppt 未提取出正文，建议在 WPS/PowerPoint 另存为 .pptx 或 .pdf 后重新上传'
                                      : '暂未解析出正文，请点击上方「重建向量」重试，扫描件需配置视觉模型'
                                  }
                                >
                                  {f.ext.toLowerCase() === '.ppt' ? '建议转 .pptx（0 段）' : '未解析（0 段）'}
                                </span>
                              )}
                            </td>
                            <td>{f.uploaderName || '系统'}</td>
                            <td>{formatRelativeTime(f.updatedAt)}</td>
                            <td>{formatBytes(f.sizeBytes)}</td>
                            <td>
                              <div className="telo-art-ops">
                                <button
                                  type="button"
                                  className="btn xs"
                                  onClick={() => void openKbDocReader(activeKb.id, f)}
                                >
                                  <Eye size={12} />
                                  阅读
                                </button>
                                {!activeKb.isOfficial && canWriteActiveKb && (
                                  <button
                                    type="button"
                                    className="icon-btn sm danger"
                                    title="删除文件"
                                    onClick={async () => {
                                      await api.deleteKbFile(activeKb.id, f.id);
                                      setKbFiles((prev) => prev.filter((x) => x.id !== f.id));
                                      await onRefreshKbs();
                                      onNotify(`已从知识库移除「${f.name}」`);
                                    }}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ==================== MODULE 2A: MEMORY KNOWLEDGE MAP ==================== */}
        {section === 'wiki-graph' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <div className="telo-row-between">
                <div>
                  <h1>个人记忆知识地图</h1>
                  <p className="telo-page-sub">
                    对话结束后自动提炼私有主题并建立关联；点击任意节点直达记忆页，仅你自己可见
                  </p>
                </div>
                {pendingConflicts.length > 0 && (
                  <button
                    type="button"
                    className="btn sm warning"
                    onClick={() => {
                      closeKbDocReader();
                      setSection('wiki-conflicts');
                    }}
                  >
                    <AlertTriangle size={13} />
                    处理 {pendingConflicts.length} 处冲突
                  </button>
                )}
              </div>
            </div>

            {wikiGraph.nodes.length === 0 ? (
              <div className="telo-empty-card">
                暂无个人记忆节点。在「消息」或「会话」里交代课程学分口径、评审要求或个人偏好后，AI 会在后台自动为你编排知识地图；也可以点左侧「新建记忆页」手动创建。
              </div>
            ) : (
              <div className="telo-graph-card">
                <svg
                  viewBox={`0 0 ${graphLayout.W} ${graphLayout.H}`}
                  className="telo-wiki-svg"
                  role="img"
                  aria-label="个人记忆知识关系图谱"
                >
                  <defs>
                    <pattern id="wiki-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                      <circle cx="2" cy="2" r="1" fill="var(--ds-border-strong)" />
                    </pattern>
                  </defs>
                  <rect width="100%" height="100%" fill="url(#wiki-dot-grid)" rx="12" />

                  {wikiGraph.edges.map((edge, idx) => {
                    const p1 = graphLayout.pos.get(edge.source);
                    const p2 = graphLayout.pos.get(edge.target);
                    if (!p1 || !p2) return null;
                    const highlighted = hoveredNodeId === edge.source || hoveredNodeId === edge.target;
                    const mx = (p1.x + p2.x) / 2;
                    const my = (p1.y + p2.y) / 2 - 14;
                    return (
                      <g key={idx}>
                        <path
                          d={`M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`}
                          fill="none"
                          stroke={highlighted ? '#2563eb' : '#cbd5e1'}
                          strokeWidth={highlighted ? 2.2 : 1.4}
                          strokeDasharray={edge.label.startsWith('#') ? '4 3' : undefined}
                        />
                        <text
                          x={mx}
                          y={my + 4}
                          textAnchor="middle"
                          fontSize="10.5"
                          fill={highlighted ? '#1d4ed8' : '#64748b'}
                          style={{
                            paintOrder: 'stroke',
                            stroke: '#ffffff',
                            strokeWidth: 5,
                            strokeLinejoin: 'round'
                          }}
                        >
                          {edge.label}
                        </text>
                      </g>
                    );
                  })}

                  {wikiGraph.nodes.map((node) => {
                    const pt = graphLayout.pos.get(node.id);
                    if (!pt) return null;
                    const active = hoveredNodeId === node.id;
                    const label = node.title.length > 18 ? `${node.title.slice(0, 18)}…` : node.title;
                    const pillW = Math.max(120, Math.min(280, label.length * 13 + 32));
                    return (
                      <g
                        key={node.id}
                        transform={`translate(${pt.x}, ${pt.y})`}
                        style={{ cursor: 'pointer' }}
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                        onClick={() => void openWikiPage(node.id)}
                      >
                        <rect
                          x={-pillW / 2}
                          y={-22}
                          width={pillW}
                          height={44}
                          rx={12}
                          fill={active ? 'var(--brand-soft)' : 'var(--ds-raised)'}
                          stroke={
                            node.pendingConflictCount > 0
                              ? '#f59e0b'
                              : active
                                ? 'var(--brand)'
                                : 'var(--ds-border-strong)'
                          }
                          strokeWidth={active || node.pendingConflictCount > 0 ? 2 : 1.2}
                        />
                        <text
                          x="0"
                          y="-2"
                          textAnchor="middle"
                          fontSize="12.5"
                          fontWeight="650"
                          fill="var(--ds-text-primary)"
                        >
                          {label}
                        </text>
                        <text x="0" y="13" textAnchor="middle" fontSize="10" fill="var(--ds-text-muted)">
                          {node.origin === 'ai' ? 'AI 沉淀' : '手动创建'} · {node.sourceCount} 条来源
                        </text>
                        {node.pendingConflictCount > 0 && (
                          <circle cx={pillW / 2 - 4} cy={-18} r="6" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.5" />
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="telo-graph-foot">
                  <span>共 {wikiGraph.nodes.length} 个主题节点 · {wikiGraph.edges.length} 条主题连线</span>
                  <span>在对话框键入 @记忆 可显式引用私有记忆页（群聊 @ 不会误露）</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== MODULE 2B: ALL MEMORY PAGES ==================== */}
        {section === 'wiki-list' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <div className="telo-row-between">
                <div>
                  <h1>全部记忆页</h1>
                  <p className="telo-page-sub">个人私有长期记忆库，按标签与主题快速检索，对话框中键入 @记忆 可按需引用</p>
                </div>
              </div>
              {allWikiTags.length > 0 && (
                <div className="telo-cat-bar">
                  <button
                    type="button"
                    className={`telo-pill-btn ${wikiTagFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setWikiTagFilter('all')}
                  >
                    全部标签
                  </button>
                  {allWikiTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`telo-pill-btn ${wikiTagFilter === t ? 'active' : ''}`}
                      onClick={() => setWikiTagFilter(t)}
                    >
                      #{t}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {filteredWikiPages.length === 0 ? (
              <div className="telo-empty-card">暂无匹配的个人记忆页面。</div>
            ) : (
              <div className="telo-wiki-grid">
                {filteredWikiPages.map((p) => (
                  <article key={p.id} className="telo-wiki-card" onClick={() => void openWikiPage(p.id)}>
                    <div className="telo-wiki-card-top">
                      <strong>{p.title}</strong>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {p.botName && (
                          <span className="badge info">{p.botName} · 岗位经验</span>
                        )}
                        {p.pendingConflictCount > 0 && (
                          <span className="badge warning">{p.pendingConflictCount} 冲突</span>
                        )}
                        <span className="badge muted">{p.origin === 'ai' ? 'AI 自动' : '手动'}</span>
                      </div>
                    </div>
                    <p className="telo-wiki-card-sum">{p.summary}</p>
                    <div className="telo-wiki-card-foot">
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        {p.tags.map((t) => (
                          <span key={t} className="telo-tag-pill">
                            #{t}
                          </span>
                        ))}
                      </div>
                      <small>{p.sourceCount} 来源 · {formatRelativeTime(p.updatedAt)}</small>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ==================== MODULE 2C: PENDING CONFLICTS ==================== */}
        {section === 'wiki-conflicts' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <h1>冲突待确认（{pendingConflicts.length}）</h1>
              <p className="telo-page-sub">
                当新对话出现与已有记忆口径矛盾的事实时，Telo 不会悄悄覆盖，而是把旧值与新建议并排摆给你拍板
              </p>
            </div>

            {pendingConflicts.length === 0 ? (
              <div className="telo-empty-card">当前没有待处理的信息冲突，所有个人记忆口径一致。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {pendingConflicts.map((cf) => {
                  const busy = resolvingConflictId === cf.id;
                  return (
                    <div key={cf.id} className="telo-conflict-card">
                      <div className="telo-conflict-card-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <AlertTriangle size={15} color="#d97706" />
                          <button
                            type="button"
                            className="telo-link-btn"
                            onClick={() => void openWikiPage(cf.pageId)}
                          >
                            {cf.pageTitle}
                          </button>
                          <span className="badge warning">{cf.fieldLabel}</span>
                        </div>
                        <small style={{ color: 'var(--ds-text-faint)' }}>
                          来自「{cf.sourceTitle}」· {formatRelativeTime(cf.createdAt)}
                        </small>
                      </div>

                      <div className="telo-conflict-diff">
                        <div className="telo-conflict-side old">
                          <span>已有确认口径</span>
                          <p>{cf.oldValue}</p>
                        </div>
                        <div className="telo-conflict-side new">
                          <span>新对话建议口径</span>
                          <p>{cf.suggestedValue}</p>
                        </div>
                      </div>

                      <div className="telo-conflict-actions">
                        <button
                          type="button"
                          className="btn xs"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'keep')}
                        >
                          保留旧版
                        </button>
                        <button
                          type="button"
                          className="btn xs primary"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'replace')}
                        >
                          替换为新版
                        </button>
                        <button
                          type="button"
                          className="btn xs"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'merge')}
                        >
                          合并两者
                        </button>
                        <button
                          type="button"
                          className="btn xs"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'outdated')}
                        >
                          标旧版过时
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ==================== MODULE 2D: SINGLE MEMORY PAGE DETAIL ==================== */}
        {section === 'wiki-page' && (
          <div className="telo-bot-config-wrap">
            {loadingWikiDetail || !wikiDetail ? (
              <div className="telo-loading-row">
                <Loader2 size={16} className="spin" /> 加载记忆页面…
              </div>
            ) : (
              <>
                <div className="telo-bot-config-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <h2 style={{ fontSize: 19 }}>{wikiDetail.page.title}</h2>
                    <span className="badge muted">{wikiDetail.page.origin === 'ai' ? 'AI 自动沉淀' : '手动创建'}</span>
                  </div>
                  <div className="telo-team-card-actions">
                    <button
                      type="button"
                      className="btn sm"
                      title="插入到对话框中作为上下文引用"
                      onClick={() => onInsertWikiToChat(wikiDetail.page)}
                    >
                      <Send size={13} /> @ 引用进对话
                    </button>
                    <button
                      type="button"
                      className={`btn sm ${revisionsOpen ? 'active' : ''}`}
                      onClick={() => setRevisionsOpen((v) => !v)}
                    >
                      <History size={13} /> 版本 ({wikiDetail.revisions.length})
                    </button>
                    <a
                      href={api.getWikiExportUrl(wikiDetail.page.id)}
                      download={`${wikiDetail.page.title}.md`}
                      className="btn sm"
                    >
                      <Download size={13} /> 导出
                    </a>
                    {editingWiki ? (
                      <button
                        type="button"
                        className="btn sm primary"
                        disabled={savingWiki}
                        onClick={() => void handleSaveWikiPage()}
                      >
                        {savingWiki ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                        保存
                      </button>
                    ) : (
                      <button type="button" className="btn sm" onClick={() => setEditingWiki(true)}>
                        <Pencil size={13} /> 编辑
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn sm danger"
                      onClick={async () => {
                        await api.deleteWikiPage(wikiDetail.page.id);
                        await Promise.all([onRefreshWiki(), loadGraph()]);
                        setSection('wiki-graph');
                        onNotify(`已删除记忆页「${wikiDetail.page.title}」`);
                      }}
                    >
                      <Trash2 size={13} /> 删除
                    </button>
                  </div>
                </div>

                {wikiDetail.conflicts
                  .filter((c) => c.status === 'pending')
                  .map((cf) => (
                    <div key={cf.id} className="telo-conflict-card">
                      <div className="telo-conflict-card-head">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                          <AlertTriangle size={14} color="#d97706" />
                          检测到口径冲突：{cf.fieldLabel}
                        </span>
                        <small style={{ color: 'var(--ds-text-faint)' }}>来自「{cf.sourceTitle}」</small>
                      </div>
                      <div className="telo-conflict-diff">
                        <div className="telo-conflict-side old">
                          <span>已有确认口径</span>
                          <p>{cf.oldValue}</p>
                        </div>
                        <div className="telo-conflict-side new">
                          <span>新对话建议口径</span>
                          <p>{cf.suggestedValue}</p>
                        </div>
                      </div>
                      <div className="telo-conflict-actions">
                        <button type="button" className="btn xs" onClick={() => void handleResolveConflict(cf, 'keep')}>
                          保留旧版
                        </button>
                        <button type="button" className="btn xs primary" onClick={() => void handleResolveConflict(cf, 'replace')}>
                          替换为新版
                        </button>
                        <button type="button" className="btn xs" onClick={() => void handleResolveConflict(cf, 'merge')}>
                          合并两者
                        </button>
                        <button type="button" className="btn xs" onClick={() => void handleResolveConflict(cf, 'outdated')}>
                          标旧版过时
                        </button>
                      </div>
                    </div>
                  ))}

                {revisionsOpen && (
                  <section className="telo-config-card">
                    <div className="telo-row-between">
                      <strong style={{ fontSize: 13.5 }}>
                        <GitBranch size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
                        版本历史（修改与冲突更新前自动留存快照）
                      </strong>
                      <button type="button" className="icon-btn sm" onClick={() => setRevisionsOpen(false)}>
                        <X size={14} />
                      </button>
                    </div>
                    {wikiDetail.revisions.length === 0 ? (
                      <div className="telo-muted-hint">暂无过往历史版本。</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {wikiDetail.revisions.map((rev) => (
                          <div key={rev.id} className="telo-rev-row">
                            <div>
                              <strong>{rev.note || '历史版本'}</strong>
                              <small>{formatRelativeTime(rev.createdAt)} · {rev.content.slice(0, 72)}…</small>
                            </div>
                            <button
                              type="button"
                              className="btn xs"
                              onClick={async () => {
                                await api.restoreWikiRevision(wikiDetail.page.id, rev.id);
                                await Promise.all([onRefreshWiki(), openWikiPage(wikiDetail.page.id)]);
                                onNotify('已恢复到所选历史版本');
                              }}
                            >
                              <RotateCcw size={11} /> 恢复此版本
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                <section className="telo-config-card">
                  {editingWiki ? (
                    <>
                      <div>
                        <label className="field-label">页面标题</label>
                        <input
                          className="field-input"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label">标签（用顿号或逗号分隔）</label>
                        <input
                          className="field-input"
                          value={editTagsText}
                          onChange={(e) => setEditTagsText(e.target.value)}
                          placeholder="例如：培养方案、学分学时"
                        />
                      </div>
                      <div>
                        <label className="field-label">正文内容（支持 Markdown 及 [[页面名]] 双向关联）</label>
                        <textarea
                          className="field-textarea"
                          rows={10}
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <Tag size={12} color="var(--ds-text-faint)" />
                        {wikiDetail.page.tags.length > 0 ? (
                          wikiDetail.page.tags.map((t) => (
                            <span key={t} className="telo-tag-pill">
                              #{t}
                            </span>
                          ))
                        ) : (
                          <span className="telo-muted-hint">未加标签</span>
                        )}
                      </div>
                      <RichMarkdown content={wikiDetail.page.content} />
                    </>
                  )}
                </section>

                <section className="telo-config-card">
                  <div className="telo-cfg-label">
                    来源对话追溯（{wikiDetail.sources.length} 条 · 原对话删除后仍保留原话证据快照）
                  </div>
                  {wikiDetail.sources.length === 0 ? (
                    <div className="telo-muted-hint">该页面为手动创建，暂无关联来源对话。</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {wikiDetail.sources.map((src) => (
                        <div key={src.id} className={`telo-source-snap ${src.sourceStatus === 'deleted' ? 'deleted' : ''}`}>
                          <div className="telo-source-snap-head">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <strong>{src.sourceTitle}</strong>
                              <span className={`badge xs ${src.sourceStatus === 'active' ? 'success' : 'muted'}`}>
                                {src.sourceStatus === 'active' ? '可回溯原对话' : '原对话已删除（保留原话快照）'}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <small style={{ color: 'var(--ds-text-faint)' }}>{formatRelativeTime(src.capturedAt)}</small>
                              {src.sourceStatus === 'active' && (
                                <button
                                  type="button"
                                  className="btn xs ghost"
                                  onClick={() => onJumpToSource(src.sourceType, src.sourceId)}
                                >
                                  <ArrowUpRight size={12} /> 跳回原对话
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon-btn sm danger"
                                title="移除此条来源快照"
                                onClick={async () => {
                                  await api.deleteWikiSource(wikiDetail.page.id, src.id);
                                  await openWikiPage(wikiDetail.page.id);
                                  onNotify('已移除该来源记录');
                                }}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                          <div className="telo-source-quote">“{src.userQuote}”</div>
                          {src.assistantConclusion && (
                            <div className="telo-source-concl">沉淀摘要：{src.assistantConclusion}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </div>

      {/* Manual Create Memory Page Modal */}
      {createWikiOpen && (
        <div className="modal-backdrop" style={{ zIndex: 115 }} onMouseDown={() => setCreateWikiOpen(false)}>
          <div
            className="dialog-card"
            style={{ width: 'min(520px, 92vw)' }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="telo-row-between" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>新建个人记忆页</h3>
              <button type="button" className="icon-btn" onClick={() => setCreateWikiOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateWikiPage} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className="field-label">主题标题</label>
                <input
                  className="field-input"
                  placeholder="例如：人工智能专业学分标准"
                  value={newWikiTitle}
                  onChange={(e) => setNewWikiTitle(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div>
                <label className="field-label">标签（选填，用逗号或顿号分隔）</label>
                <input
                  className="field-input"
                  placeholder="例如：培养方案、教务规范"
                  value={newWikiTags}
                  onChange={(e) => setNewWikiTags(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">记忆内容（支持 Markdown 及 [[页面名]] 双向关联）</label>
                <textarea
                  className="field-textarea"
                  rows={6}
                  placeholder="写下希望 AI 长期记住的口径、标准或个人偏好…"
                  value={newWikiContent}
                  onChange={(e) => setNewWikiContent(e.target.value)}
                />
              </div>
              <div className="dialog-actions">
                <button type="button" className="btn sm" onClick={() => setCreateWikiOpen(false)}>
                  取消
                </button>
                <button type="submit" className="btn primary sm">
                  创建记忆页
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
