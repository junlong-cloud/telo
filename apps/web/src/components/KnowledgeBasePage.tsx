import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  KbEngineStatusDTO,
  KbFileDTO,
  KbScope,
  KbSearchHitDTO,
  KnowledgeBaseDTO
} from '@teachcub/shared';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  Database,
  FilePlus,
  FileText,
  Loader2,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  sanitizeEngineDisplayText
} from '../utils/format';

interface KnowledgeBasePageProps {
  knowledgeBases: KnowledgeBaseDTO[];
  engine: KbEngineStatusDTO | null;
  loading: boolean;
  error: string | null;
  selectedKbIds: string[];
  sidebarCollapsed: boolean;
  focusKbId?: string | null;
  onFocusKbConsumed?: () => void;
  onExpandSidebar: () => void;
  onBackToChat: () => void;
  onRefreshKbs: () => Promise<void>;
  onOpenCreateKb: () => void;
  onToggleUseInChat: (kb: KnowledgeBaseDTO) => Promise<void> | void;
  onDeleteKb: (kb: KnowledgeBaseDTO) => void;
  onOpenEngineSettings: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

export const KnowledgeBasePage: React.FC<KnowledgeBasePageProps> = ({
  knowledgeBases,
  engine,
  loading,
  error,
  selectedKbIds,
  sidebarCollapsed,
  focusKbId,
  onFocusKbConsumed,
  onExpandSidebar,
  onBackToChat,
  onRefreshKbs,
  onOpenCreateKb,
  onToggleUseInChat,
  onDeleteKb,
  onOpenEngineSettings,
  onNotify
}) => {
  const [scopeTab, setScopeTab] = useState<'all' | KbScope>('all');
  const [search, setSearch] = useState('');
  const [activeKbId, setActiveKbId] = useState<string | null>(null);

  // Detail state
  const [detailKb, setDetailKb] = useState<KnowledgeBaseDTO | null>(null);
  const [files, setFiles] = useState<KbFileDTO[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [confirmDeleteFileId, setConfirmDeleteFileId] = useState<string | null>(null);

  // Upload / Create text modal
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadTab, setUploadTab] = useState<'file' | 'text'>('file');
  const [textFileName, setTextFileName] = useState('');
  const [textFileContent, setTextFileContent] = useState('');
  const [savingText, setSavingText] = useState(false);
  const [modalDragOver, setModalDragOver] = useState(false);

  // Edit KB info modal
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editScope, setEditScope] = useState<KbScope>('personal');
  const [editDesc, setEditDesc] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Retrieval preview bar inside detail
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [retrieveQuery, setRetrieveQuery] = useState('');
  const [retrieving, setRetrieving] = useState(false);
  const [hits, setHits] = useState<KbSearchHitDTO[] | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (focusKbId) {
      setActiveKbId(focusKbId);
      onFocusKbConsumed?.();
    }
  }, [focusKbId, onFocusKbConsumed]);

  // If the active KB was deleted externally, return to list
  useEffect(() => {
    if (activeKbId && knowledgeBases.length > 0) {
      const exists = knowledgeBases.some((k) => k.id === activeKbId);
      if (!exists) {
        setActiveKbId(null);
        setDetailKb(null);
        setFiles([]);
      }
    }
  }, [activeKbId, knowledgeBases]);

  const loadKbDetail = useCallback(async (kbId: string) => {
    setLoadingFiles(true);
    setFilesError(null);
    try {
      const res = await api.listKbFiles(kbId);
      setDetailKb(res.knowledgeBase);
      setFiles(res.files);
    } catch (err) {
      setFilesError(err instanceof ApiError ? err.message : '加载知识库文件列表失败');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    if (activeKbId) {
      setConfirmDeleteFileId(null);
      setShowSearchBar(false);
      setRetrieveQuery('');
      setHits(null);
      void loadKbDetail(activeKbId);
    } else {
      setDetailKb(null);
      setFiles([]);
      setFilesError(null);
    }
  }, [activeKbId, loadKbDetail]);

  const activeKb = useMemo(() => {
    if (!activeKbId) return null;
    return knowledgeBases.find((k) => k.id === activeKbId) ?? detailKb;
  }, [activeKbId, knowledgeBases, detailKb]);

  const handleUploadLocalFiles = async (fileList: FileList | File[]) => {
    if (!activeKbId) return;
    const items = Array.from(fileList);
    if (items.length === 0) return;

    setUploading(true);
    let okCount = 0;
    let lastError = '';
    try {
      for (const file of items) {
        try {
          await api.uploadKbFile(activeKbId, file);
          okCount += 1;
        } catch (err) {
          lastError = err instanceof ApiError ? err.message : `上传「${file.name}」失败`;
        }
      }
      await Promise.all([loadKbDetail(activeKbId), onRefreshKbs()]);
      if (okCount > 0) {
        onNotify(
          items.length === 1
            ? `已上传「${items[0].name}」并完成索引`
            : `成功上传 ${okCount}/${items.length} 个文件`
        );
        setUploadModalOpen(false);
      }
      if (lastError) {
        onNotify(lastError, 'error');
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateTextEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKbId) return;
    const name = textFileName.trim();
    const content = textFileContent.trim();
    if (!name || !content) return;

    setSavingText(true);
    try {
      const { file } = await api.createKbTextFile(activeKbId, { name, content });
      setTextFileName('');
      setTextFileContent('');
      setUploadModalOpen(false);
      await Promise.all([loadKbDetail(activeKbId), onRefreshKbs()]);
      onNotify(`已新建知识库条目「${file.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '创建文本条目失败', 'error');
    } finally {
      setSavingText(false);
    }
  };

  const handleDeleteFile = async (file: KbFileDTO) => {
    if (!activeKbId) return;
    setDeletingFileId(file.id);
    try {
      await api.deleteKbFile(activeKbId, file.id);
      setConfirmDeleteFileId(null);
      await Promise.all([loadKbDetail(activeKbId), onRefreshKbs()]);
      onNotify(`已移除文件「${file.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '移除文件失败', 'error');
    } finally {
      setDeletingFileId(null);
    }
  };

  const handleOpenEditKb = () => {
    if (!activeKb) return;
    setEditName(activeKb.name);
    setEditScope(activeKb.scope);
    setEditDesc(activeKb.description || '');
    setEditModalOpen(true);
  };

  const handleSaveEditKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKb) return;
    const trimmed = editName.trim();
    if (!trimmed) return;
    setSavingEdit(true);
    try {
      const { knowledgeBase } = await api.updateKnowledgeBase(activeKb.id, {
        name: trimmed,
        scope: editScope,
        description: editDesc.trim()
      });
      setDetailKb(knowledgeBase);
      await onRefreshKbs();
      setEditModalOpen(false);
      onNotify('知识库信息已更新');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '更新知识库失败', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRetrieveTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeKbId || !retrieveQuery.trim()) return;
    setRetrieving(true);
    try {
      const res = await api.searchKnowledgeBases({
        kbIds: [activeKbId],
        query: retrieveQuery.trim(),
        topK: 5
      });
      setHits(res.hits);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '检索知识库失败', 'error');
    } finally {
      setRetrieving(false);
    }
  };

  const scopeCounts = useMemo(() => {
    const personal = knowledgeBases.filter((k) => k.scope === 'personal').length;
    const shared = knowledgeBases.filter((k) => k.scope === 'shared').length;
    return { personal, shared };
  }, [knowledgeBases]);

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return knowledgeBases.filter((k) => {
      if (scopeTab !== 'all' && k.scope !== scopeTab) return false;
      if (!q) return true;
      return (
        k.name.toLowerCase().includes(q) || (k.description || '').toLowerCase().includes(q)
      );
    });
  }, [knowledgeBases, scopeTab, search]);

  const engineOnline = Boolean(engine?.externalReachable);
  const engineCaption = engine
    ? sanitizeEngineDisplayText(engine.statusText) ||
      (engineOnline
        ? `外部文档解析引擎已连接（${engine.baseUrl}）`
        : '当前使用内置本地检索索引，可配置本地文档解析引擎获得多格式深度解析能力')
    : '正在读取知识库检索服务状态...';

  // =========================================================================
  // DETAIL VIEW (Standard 5-Column File Table + Upload / Drag & Drop)
  // =========================================================================
  if (activeKbId && activeKb) {
    const mounted = selectedKbIds.includes(activeKb.id);

    return (
      <main className="main-pane">
        <header className="conversation-topbar">
          <div className="topbar-left">
            {sidebarCollapsed && (
              <button
                type="button"
                className="icon-btn"
                title="展开侧边栏 (Ctrl+B)"
                aria-label="展开侧边栏"
                onClick={onExpandSidebar}
              >
                <PanelLeftOpen size={16} />
              </button>
            )}
            <div className="topbar-breadcrumb">
              <button
                type="button"
                className="crumb-scope"
                onClick={() => setActiveKbId(null)}
              >
                <BookOpen size={14} />
                <span>知识库</span>
              </button>
              <span className="crumb-sep">/</span>
              <span className="crumb-title" style={{ cursor: 'default' }}>
                {activeKb.name}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void loadKbDetail(activeKb.id)}
              disabled={loadingFiles}
              title="刷新文件列表"
            >
              <RefreshCw size={14} className={loadingFiles ? 'spin' : ''} />
            </button>
            <button type="button" className="btn sm" onClick={onBackToChat}>
              <ArrowLeft size={14} />
              返回对话
            </button>
          </div>
        </header>

        <div
          className={`route-scroll kb-drop-surface ${dragOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) {
              void handleUploadLocalFiles(e.dataTransfer.files);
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
                void handleUploadLocalFiles(e.target.files);
              }
            }}
          />

          <div className="page-frame wide">
            <div className="page-header">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
                <button
                  type="button"
                  className="btn sm"
                  style={{ marginTop: 3 }}
                  onClick={() => setActiveKbId(null)}
                >
                  <ArrowLeft size={13} />
                  <span>返回</span>
                </button>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h1 className="page-title">{activeKb.name}</h1>
                    <span className="tile-badge">
                      {activeKb.scope === 'shared' ? '共享知识库' : '个人知识库'}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 24, height: 24 }}
                      title="编辑知识库名称与说明"
                      onClick={handleOpenEditKb}
                    >
                      <Pencil size={13} />
                    </button>
                  </div>
                  <p className="page-subtitle">
                    {activeKb.description || '支持拖拽上传本地文件，或在右侧文件管理器直接存入。'} ·
                    共 {files.length} 个文件
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn sm ${showSearchBar ? 'active' : ''}`}
                  onClick={() => setShowSearchBar((v) => !v)}
                  title="测试当前知识库的语义或关键词召回片段"
                >
                  <Search size={13} />
                  检索试查
                </button>

                <button
                  type="button"
                  className={`btn sm ${mounted ? 'kb-mounted-btn' : ''}`}
                  onClick={() => void onToggleUseInChat(activeKb)}
                >
                  {mounted && <Check size={13} />}
                  <span>{mounted ? '已在对话中勾选' : '带入对话选用'}</span>
                </button>

                <button
                  type="button"
                  className="btn primary sm"
                  disabled={uploading}
                  onClick={() => {
                    setUploadTab('file');
                    setUploadModalOpen(true);
                  }}
                >
                  {uploading ? <Loader2 size={13} className="spin" /> : <Plus size={13} />}
                  上传文件
                </button>
              </div>
            </div>

            {/* Optional inline retrieval test box */}
            {showSearchBar && (
              <div className="kb-search-panel">
                <form className="kb-search-form" onSubmit={handleRetrieveTest}>
                  <Search size={15} color="var(--ds-text-muted)" />
                  <input
                    className="field-input"
                    placeholder="输入关键词或问题，测试本知识库的文档切片命中效果…"
                    value={retrieveQuery}
                    onChange={(e) => setRetrieveQuery(e.target.value)}
                    disabled={retrieving}
                  />
                  <button
                    type="submit"
                    className="btn primary sm"
                    disabled={retrieving || !retrieveQuery.trim()}
                  >
                    {retrieving && <Loader2 size={12} className="spin" />}
                    检索
                  </button>
                </form>

                {hits !== null && (
                  <div className="kb-hits-list">
                    {hits.length === 0 ? (
                      <div style={{ fontSize: 12.2, color: 'var(--ds-text-muted)', padding: 6 }}>
                        未检索到与「{retrieveQuery}」相关的文档片段。
                      </div>
                    ) : (
                      hits.map((hit, idx) => (
                        <div key={`${hit.fileId}-${hit.chunkIndex}-${idx}`} className="kb-hit-item">
                          <div className="kb-hit-head">
                            <span style={{ fontWeight: 560, color: 'var(--ds-text-primary)' }}>
                              {hit.fileName}
                            </span>
                            <span className="mono-tag">
                              片段 #{hit.chunkIndex + 1} · 相关度 {(hit.score * 100).toFixed(0)}%
                            </span>
                          </div>
                          <div className="kb-hit-snippet">{hit.snippet}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {filesError ? (
              <div className="empty-panel">
                <div className="empty-panel-icon">
                  <AlertCircle size={20} />
                </div>
                <h2 className="empty-panel-title">加载知识库文件失败</h2>
                <p className="empty-panel-desc">{filesError}</p>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => void loadKbDetail(activeKb.id)}
                >
                  重新加载
                </button>
              </div>
            ) : loadingFiles && files.length === 0 ? (
              <div className="empty-panel">
                <Loader2 size={20} className="spin" color="var(--brand)" />
                <p className="empty-panel-desc">正在加载知识库文件列表...</p>
              </div>
            ) : files.length > 0 ? (
              <div className="kb-table-wrap">
                <table className="kb-table">
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>类型</th>
                      <th>更新时间</th>
                      <th>上传者</th>
                      <th>大小</th>
                      <th style={{ width: 92, textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((f) => {
                      const isConfirming = confirmDeleteFileId === f.id;
                      const isDeleting = deletingFileId === f.id;
                      return (
                        <tr key={f.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span
                                style={{
                                  color: 'var(--ds-text-muted)',
                                  display: 'inline-flex',
                                  flexShrink: 0
                                }}
                              >
                                <FileText size={15} />
                              </span>
                              <span
                                title={
                                  f.chunkCount > 0
                                    ? `${f.name}（已切分 ${f.chunkCount} 个检索片段）`
                                    : f.name
                                }
                              >
                                {f.name}
                              </span>
                              {f.status === 'indexing' && (
                                <span className="badge brand">索引中</span>
                              )}
                              {f.status === 'error' && (
                                <span className="badge error">解析异常</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <span className="mono-tag">
                              {(f.fileType || f.ext || '文档').replace(/^\./, '').toUpperCase()}
                            </span>
                          </td>
                          <td
                            style={{ color: 'var(--ds-text-muted)' }}
                            title={formatDateTime(f.updatedAt)}
                          >
                            {formatRelativeTime(f.updatedAt) || formatDateTime(f.updatedAt)}
                          </td>
                          <td style={{ color: 'var(--ds-text-secondary)' }}>
                            {f.uploaderName || '当前用户'}
                          </td>
                          <td
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 12,
                              color: 'var(--ds-text-muted)'
                            }}
                          >
                            {formatBytes(f.sizeBytes)}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {isConfirming ? (
                              <div
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4
                                }}
                              >
                                <button
                                  type="button"
                                  className="btn xs danger"
                                  disabled={isDeleting}
                                  onClick={() => void handleDeleteFile(f)}
                                >
                                  {isDeleting && <Loader2 size={11} className="spin" />}
                                  删除
                                </button>
                                <button
                                  type="button"
                                  className="btn xs"
                                  disabled={isDeleting}
                                  onClick={() => setConfirmDeleteFileId(null)}
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="icon-btn danger"
                                style={{ width: 26, height: 26 }}
                                title="移除文件"
                                aria-label={`移除 ${f.name}`}
                                onClick={() => setConfirmDeleteFileId(f.id)}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-panel">
                <div className="empty-panel-icon">
                  <FileText size={20} />
                </div>
                <h2 className="empty-panel-title">当前知识库暂无文件</h2>
                <p className="empty-panel-desc">
                  点击右上角「+ 上传文件」导入本地文档或新建文本条目，也可以直接将文件拖拽到此页面，或在右侧项目文件管理器中点击「存入知识库」。
                </p>
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() => {
                      setUploadTab('file');
                      setUploadModalOpen(true);
                    }}
                  >
                    <Upload size={13} />
                    上传本地文件
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setUploadTab('text');
                      setUploadModalOpen(true);
                    }}
                  >
                    <FilePlus size={13} />
                    新建文本条目
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Upload / Quick Text Entry Modal */}
        {uploadModalOpen && (
          <div
            className="modal-backdrop"
            onMouseDown={() => !uploading && !savingText && setUploadModalOpen(false)}
          >
            <div className="dialog-box" style={{ width: 'min(100%, 520px)' }} onMouseDown={(e) => e.stopPropagation()}>
              <div className="dialog-head">
                <h3>向「{activeKb.name}」添加资料</h3>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={uploading || savingText}
                  onClick={() => setUploadModalOpen(false)}
                  aria-label="关闭"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="dialog-body">
                <div className="seg-control" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                  <button
                    type="button"
                    className={`seg-btn ${uploadTab === 'file' ? 'active' : ''}`}
                    onClick={() => setUploadTab('file')}
                  >
                    本地文件上传
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${uploadTab === 'text' ? 'active' : ''}`}
                    onClick={() => setUploadTab('text')}
                  >
                    快速新建文本条目
                  </button>
                </div>

                {uploadTab === 'file' ? (
                  <div
                    className={`kb-upload-dropzone ${modalDragOver ? 'drag-over' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setModalDragOver(true);
                    }}
                    onDragLeave={() => setModalDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setModalDragOver(false);
                      if (e.dataTransfer.files?.length) {
                        void handleUploadLocalFiles(e.dataTransfer.files);
                      }
                    }}
                    onClick={() => !uploading && fileInputRef.current?.click()}
                  >
                    {uploading ? (
                      <>
                        <Loader2 size={24} className="spin" color="var(--brand)" />
                        <div className="kb-drop-title">正在上传并切片建立索引...</div>
                      </>
                    ) : (
                      <>
                        <div className="empty-panel-icon" style={{ marginBottom: 0 }}>
                          <Upload size={19} />
                        </div>
                        <div className="kb-drop-title">点击选择文件，或将文件拖拽至此处</div>
                        <div className="kb-drop-sub">
                          支持 Markdown、TXT、PDF、Word、Excel、CSV 等常见教学与办公文档，可一次多选上传
                        </div>
                        <span className="btn primary sm" style={{ marginTop: 4 }}>
                          选择本地文件
                        </span>
                      </>
                    )}
                  </div>
                ) : (
                  <form
                    id="kb-text-form"
                    style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                    onSubmit={handleCreateTextEntry}
                  >
                    <div>
                      <label className="field-label" htmlFor="kb-text-name">
                        条目名称
                      </label>
                      <input
                        id="kb-text-name"
                        className="field-input"
                        placeholder="例如：本科生学籍管理补充规定.md"
                        value={textFileName}
                        onChange={(e) => setTextFileName(e.target.value)}
                        autoFocus
                        disabled={savingText}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="kb-text-content">
                        正文内容
                      </label>
                      <textarea
                        id="kb-text-content"
                        className="field-textarea"
                        style={{ minHeight: 160 }}
                        placeholder="粘贴制度条文、课程大纲要点或科研规范文本，保存后将自动切分入库供检索引用…"
                        value={textFileContent}
                        onChange={(e) => setTextFileContent(e.target.value)}
                        disabled={savingText}
                      />
                    </div>
                  </form>
                )}
              </div>

              <div className="dialog-foot">
                <button
                  type="button"
                  className="btn"
                  disabled={uploading || savingText}
                  onClick={() => setUploadModalOpen(false)}
                >
                  取消
                </button>
                {uploadTab === 'text' && (
                  <button
                    type="submit"
                    form="kb-text-form"
                    className="btn primary"
                    disabled={savingText || !textFileName.trim() || !textFileContent.trim()}
                  >
                    {savingText && <Loader2 size={13} className="spin" />}
                    保存并入库
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Edit KB Metadata Modal */}
        {editModalOpen && (
          <div
            className="modal-backdrop"
            onMouseDown={() => !savingEdit && setEditModalOpen(false)}
          >
            <form
              className="dialog-box"
              onMouseDown={(e) => e.stopPropagation()}
              onSubmit={handleSaveEditKb}
            >
              <div className="dialog-head">
                <h3>编辑知识库信息</h3>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={savingEdit}
                  onClick={() => setEditModalOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="dialog-body">
                <div>
                  <label className="field-label" htmlFor="edit-kb-name">
                    知识库名称
                  </label>
                  <input
                    id="edit-kb-name"
                    className="field-input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    autoFocus
                    disabled={savingEdit}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="edit-kb-scope">
                    可见范围
                  </label>
                  <select
                    id="edit-kb-scope"
                    className="field-select"
                    value={editScope}
                    onChange={(e) => setEditScope(e.target.value as KbScope)}
                    disabled={savingEdit}
                  >
                    <option value="personal">个人知识库</option>
                    <option value="shared">共享知识库</option>
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="edit-kb-desc">
                    简介说明
                  </label>
                  <textarea
                    id="edit-kb-desc"
                    className="field-textarea"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    disabled={savingEdit}
                  />
                </div>
              </div>
              <div className="dialog-foot">
                <button
                  type="button"
                  className="btn"
                  disabled={savingEdit}
                  onClick={() => setEditModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={savingEdit || !editName.trim()}
                >
                  {savingEdit && <Loader2 size={13} className="spin" />}
                  保存修改
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
    );
  }

  // =========================================================================
  // LIST VIEW
  // =========================================================================
  return (
    <main className="main-pane">
      <header className="conversation-topbar">
        <div className="topbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开侧边栏 (Ctrl+B)"
              aria-label="展开侧边栏"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}
          <div className="topbar-breadcrumb">
            <span className="crumb-title" style={{ cursor: 'default' }}>
              知识库
            </span>
            <span className="badge">{knowledgeBases.length} 个知识库</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void onRefreshKbs()}
            disabled={loading}
            title="刷新知识库列表"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <button type="button" className="btn sm" onClick={onBackToChat}>
            <ArrowLeft size={14} />
            返回对话
          </button>
        </div>
      </header>

      <div className="route-scroll">
        <div className="page-frame wide">
          <div className="page-header">
            <div className="page-title-block">
              <span className="page-title-icon">
                <BookOpen size={17} />
              </span>
              <div>
                <h1 className="page-title">知识库</h1>
                <p className="page-subtitle">
                  统一管理个人与校本共享知识库；创建并导入资料后，可在对话输入框的「知识库」菜单中直接勾选引用。
                </p>
              </div>
            </div>
            <button type="button" className="btn primary" onClick={onOpenCreateKb}>
              <Plus size={14} />
              新建知识库
            </button>
          </div>

          {/* Concise Retrieval Service Status Bar */}
          <div className="kb-engine-bar">
            <div className="kb-engine-bar-left">
              <span className={`kb-engine-dot ${engineOnline ? 'online' : 'local'}`} />
              <Database size={14} color="var(--ds-text-muted)" style={{ flexShrink: 0 }} />
              <span className="kb-engine-label">
                {engineOnline ? '知识库检索服务已连接' : '知识库检索服务 · 内置本地检索'}
              </span>
              <span className="kb-engine-desc" title={engineCaption}>
                {engineCaption}
              </span>
            </div>
            <button type="button" className="btn xs" onClick={onOpenEngineSettings}>
              <Settings size={12} />
              服务配置
            </button>
          </div>

          <div className="page-toolbar">
            <div className="seg-control">
              <button
                type="button"
                className={`seg-btn ${scopeTab === 'all' ? 'active' : ''}`}
                onClick={() => setScopeTab('all')}
              >
                全部知识库 ({knowledgeBases.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${scopeTab === 'personal' ? 'active' : ''}`}
                onClick={() => setScopeTab('personal')}
              >
                个人知识库 ({scopeCounts.personal})
              </button>
              <button
                type="button"
                className={`seg-btn ${scopeTab === 'shared' ? 'active' : ''}`}
                onClick={() => setScopeTab('shared')}
              >
                共享知识库 ({scopeCounts.shared})
              </button>
            </div>

            <input
              type="search"
              className="inset-search"
              placeholder="搜索知识库名称或说明…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {error ? (
            <div className="empty-panel">
              <div className="empty-panel-icon">
                <AlertCircle size={20} />
              </div>
              <h2 className="empty-panel-title">加载知识库列表失败</h2>
              <p className="empty-panel-desc">{error}</p>
              <button type="button" className="btn primary sm" onClick={() => void onRefreshKbs()}>
                重新加载
              </button>
            </div>
          ) : loading && knowledgeBases.length === 0 ? (
            <div className="empty-panel">
              <Loader2 size={22} className="spin" color="var(--brand)" />
              <h2 className="empty-panel-title">正在加载知识库...</h2>
            </div>
          ) : filteredList.length > 0 ? (
            <div className="kb-shelf-grid">
              {filteredList.map((kb) => {
                const mounted = selectedKbIds.includes(kb.id);
                return (
                  <article key={kb.id} className={`tile-card kb-card ${mounted ? 'is-mounted' : ''}`}>
                    <div className="tile-card-head">
                      <button
                        type="button"
                        className="tile-card-title kb-card-title-btn"
                        onClick={() => setActiveKbId(kb.id)}
                        title={kb.name}
                      >
                        {kb.name}
                      </button>
                      <span className="tile-badge">
                        {kb.scope === 'shared' ? '共享' : '个人'}
                      </span>
                    </div>

                    <div className="tile-card-desc">
                      {kb.description || '暂无简介说明'}
                    </div>

                    <div className="kb-card-meta">
                      <span>{kb.fileCount} 个文件</span>
                      <span>·</span>
                      <span>更新于 {formatRelativeTime(kb.updatedAt) || '刚刚'}</span>
                    </div>

                    <div className="kb-card-actions">
                      <button
                        type="button"
                        className="icon-btn danger"
                        style={{ width: 26, height: 26 }}
                        title="删除知识库"
                        aria-label={`删除知识库 ${kb.name}`}
                        onClick={() => onDeleteKb(kb)}
                      >
                        <Trash2 size={13} />
                      </button>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => setActiveKbId(kb.id)}
                        >
                          进入管理
                        </button>
                        <button
                          type="button"
                          className={`btn sm ${mounted ? 'kb-mounted-btn' : ''}`}
                          onClick={() => void onToggleUseInChat(kb)}
                        >
                          {mounted && <Check size={12} />}
                          {mounted ? '已带入对话' : '带入对话'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="empty-panel">
              <div className="empty-panel-icon">
                <BookOpen size={20} />
              </div>
              <h2 className="empty-panel-title">
                {knowledgeBases.length === 0 ? '暂无知识库' : '没有找到匹配的知识库'}
              </h2>
              <p className="empty-panel-desc">
                {knowledgeBases.length === 0
                  ? '新建知识库并导入制度、模板或课程资料后，即可在对话框下方的「知识库」选择器中按需勾选引用。'
                  : '尝试更换关键词或切换个人/共享筛选范围。'}
              </p>
              {knowledgeBases.length === 0 ? (
                <button
                  type="button"
                  className="btn primary sm"
                  style={{ marginTop: 6 }}
                  onClick={onOpenCreateKb}
                >
                  <Plus size={13} />
                  新建知识库
                </button>
              ) : (
                <button
                  type="button"
                  className="btn sm"
                  style={{ marginTop: 6 }}
                  onClick={() => {
                    setScopeTab('all');
                    setSearch('');
                  }}
                >
                  重置筛选
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
};
