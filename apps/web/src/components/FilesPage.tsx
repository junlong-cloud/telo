import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ArtifactCategory,
  KnowledgeBaseDTO,
  LibraryArtifactDTO,
  ProjectDTO,
  ProjectFilePreviewResponse,
  UserDTO
} from '@teachcub/shared';
import {
  Clock,
  Database,
  Download,
  ExternalLink,
  Eye,
  Folder,
  FolderOpen,
  Layers,
  Loader2,
  MessageCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Upload
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { isDesktopApp, openNativePath, showNativeItemInFolder } from '../utils/desktop';
import { formatBytes, formatRelativeTime } from '../utils/format';
import { FileTypeIcon, isImageExt } from './FileTypeIcon';
import { InlineDocumentWorkspace } from './InlineDocumentWorkspace';
import { PptxPreviewPane } from './PptxPreviewPane';
import { UnifiedFilePreview } from './UnifiedFilePreview';

type FilesViewMode = 'recent' | 'all' | 'messages' | 'chat' | 'upload' | 'project';

interface FilesPageProps {
  user: UserDTO;
  projects: ProjectDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  onRefreshKbs: () => Promise<void>;
  onOpenCreateKb: () => void;
  onJumpToSource: (sourceType: 'messages' | 'chat', sourceId: string) => void;
  onOpenProjectLocation: (projectId: string, fileName?: string) => void;
  onAddArtifactToChat: (artifact: LibraryArtifactDTO, customPrompt?: string) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const DELIVERY_CATEGORIES: Array<{ id: 'all' | ArtifactCategory; label: string; hint: string }> = [
  { id: 'all', label: '全部', hint: '全部交付文件与上传材料' },
  { id: 'doc', label: '文档', hint: 'Word / PDF / Markdown / 文本' },
  { id: 'sheet', label: '表格', hint: 'Excel / CSV 数据表' },
  { id: 'slide', label: '演示', hint: 'PPT 汇报课件' },
  { id: 'webcode', label: '网页与代码', hint: 'HTML 网页 / JSON / 脚本代码' },
  { id: 'image', label: '图片', hint: '海报 / 插图 / 截图' },
  { id: 'other', label: '其他', hint: '压缩包、日历与其他格式' }
];

export const FilesPage: React.FC<FilesPageProps> = ({
  user,
  projects,
  knowledgeBases,
  onRefreshKbs,
  onOpenCreateKb,
  onJumpToSource,
  onOpenProjectLocation,
  onAddArtifactToChat,
  onNotify
}) => {
  const [viewMode, setViewMode] = useState<FilesViewMode>('recent');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ArtifactCategory>('all');
  const [search, setSearch] = useState('');

  const [artifacts, setArtifacts] = useState<LibraryArtifactDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [depositArtId, setDepositArtId] = useState<string | null>(null);

  // Inline file detail view (replaces modal!)
  const [previewArtifact, setPreviewArtifact] = useState<LibraryArtifactDTO | null>(null);
  const [previewData, setPreviewData] = useState<ProjectFilePreviewResponse | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewEditable, setPreviewEditable] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const desktopMode = isDesktopApp();

  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listLibraryArtifacts();
      setArtifacts(res.artifacts || []);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '加载文件列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts]);

  const countsBySource = useMemo(() => {
    let messages = 0;
    let chat = 0;
    let upload = 0;
    const byProject = new Map<string, number>();
    for (const a of artifacts) {
      if (a.sourceType === 'messages') messages += 1;
      else if (a.sourceType === 'chat') chat += 1;
      else upload += 1;
      byProject.set(a.projectId, (byProject.get(a.projectId) || 0) + 1);
    }
    return { messages, chat, upload, byProject };
  }, [artifacts]);

  // First filter by left-rail view & search, so category counts reflect current view accurately
  const scopedArtifacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (viewMode === 'messages' && a.sourceType !== 'messages') return false;
      if (viewMode === 'chat' && a.sourceType !== 'chat') return false;
      if (viewMode === 'upload' && a.sourceType !== 'upload') return false;
      if (viewMode === 'project' && activeProjectId && a.projectId !== activeProjectId) return false;
      if (q) {
        return (
          a.name.toLowerCase().includes(q) ||
          a.projectName.toLowerCase().includes(q) ||
          a.sourceTitle.toLowerCase().includes(q) ||
          a.updaterName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [artifacts, viewMode, activeProjectId, search]);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = { all: scopedArtifacts.length };
    for (const a of scopedArtifacts) {
      map[a.category] = (map[a.category] || 0) + 1;
    }
    return map;
  }, [scopedArtifacts]);

  const visibleArtifacts = useMemo(() => {
    const list =
      categoryFilter === 'all'
        ? scopedArtifacts
        : scopedArtifacts.filter((a) => a.category === categoryFilter);
    return viewMode === 'recent' ? list.slice(0, 30) : list;
  }, [scopedArtifacts, categoryFilter, viewMode]);

  const activeProjectName =
    viewMode === 'project' && activeProjectId
      ? projects.find((p) => p.id === activeProjectId)?.name || '所选项目'
      : '';

  const pageHeading = useMemo(() => {
    if (viewMode === 'recent') return { title: '最近文件', sub: '按最新更新时间汇总你在消息与会话中交付及上传的文件' };
    if (viewMode === 'all') return { title: '全部文件', sub: '跨项目与对话的完整文件总库，支持一键预览、定位、继续对话或存入知识库' };
    if (viewMode === 'messages') return { title: '消息产出', sub: '由 Telo Bot 及各专职助手在消息私信/工作群中直接交付的成品' };
    if (viewMode === 'chat') return { title: '会话产出', sub: '在经典项目会话工作区中协作起草与导出的文件' };
    if (viewMode === 'upload') return { title: '我上传的文件', sub: '你主动上传至各项目目录的参考稿件、表格与素材' };
    return { title: `项目：${activeProjectName}`, sub: '该项目目录下的全部交付成品与工作素材' };
  }, [viewMode, activeProjectName]);

  const handlePreview = async (art: LibraryArtifactDTO) => {
    setPreviewArtifact(art);
    setPreviewData(null);
    setPreviewText(null);
    const cleanExt = art.ext.replace(/^\./, '').toLowerCase();
    const canEdit = ['md', 'markdown', 'txt', 'json', 'html', 'htm', 'csv', 'yaml', 'yml', 'ts', 'js', 'py', 'css'].includes(cleanExt);
    setPreviewEditable(canEdit);
    if (isImageExt(cleanExt) || cleanExt === 'pptx') return;
    setLoadingPreview(true);
    try {
      const res = await api.getProjectFilePreview(art.projectId, art.id);
      setPreviewData(res);
      if (res.kind === 'markdown' || res.kind === 'text' || res.kind === 'docx') {
        setPreviewText(res.content || '');
        if (res.kind === 'docx') setPreviewEditable(false);
      } else if (res.kind === 'pdf') {
        setPreviewEditable(false);
        setPreviewText(res.content || '');
      } else if (res.kind === 'table' && res.table?.headers) {
        if (cleanExt === 'csv') {
          setPreviewText(res.content || '');
        } else {
          setPreviewEditable(false);
          const hdr = `| ${res.table.headers.join(' | ')} |\n| ${res.table.headers.map(() => '---').join(' | ')} |`;
          const rows = (res.table.rows || []).map((r: string[]) => `| ${r.join(' | ')} |`).join('\n');
          setPreviewText(`${hdr}\n${rows}`);
        }
      } else {
        setPreviewEditable(false);
        setPreviewText('该格式暂不支持内嵌文本预览，可点击右上角「打开 / 下载」使用本地应用查看。');
      }
    } catch {
      setPreviewEditable(false);
      setPreviewText('无法读取文件预览，可直接下载查看原文件。');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleSaveArtifact = async (nextContent: string) => {
    if (!previewArtifact) return;
    try {
      await api.createProjectFile(previewArtifact.projectId, {
        name: previewArtifact.name,
        content: nextContent
      });
      setPreviewText(nextContent);
      await loadArtifacts();
      onNotify(`已保存「${previewArtifact.name}」（自动保留改前历史快照）`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存文件失败', 'error');
      throw err;
    }
  };

  const handleOpenNativeArtifact = async (art: LibraryArtifactDTO) => {
    if (!desktopMode) return;
    try {
      const loc = await api.getProjectFileLocalPath(art.projectId, art.id);
      if (!loc.exists) {
        onNotify('未在磁盘找到原文件', 'error');
        return;
      }
      const res = await openNativePath(loc.absPath);
      if (!res.ok) {
        onNotify(res.error || '本机打开文件失败', 'error');
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '本机打开文件失败', 'error');
    }
  };

  const handleReveal = async (art: LibraryArtifactDTO) => {
    try {
      const res = await api.revealLibraryArtifact(art.id);
      if (desktopMode && res.mode === 'desktop' && (res.absPath || res.folderPath)) {
        const revealed = await showNativeItemInFolder(res.absPath || res.folderPath);
        if (revealed) {
          onNotify(`已在资源管理器定位：${res.fileName}`);
          return;
        }
      }
      if (res.sourceType === 'messages' && res.sourceId) {
        onJumpToSource('messages', res.sourceId);
        onNotify(`已定位至来源消息「${art.sourceTitle || res.projectName}」`);
      } else {
        onOpenProjectLocation(res.projectId, res.fileName);
        onNotify(
          res.mode === 'desktop'
            ? `已打开项目目录：${res.folderPath}`
            : `已定位至项目「${res.projectName}」文件区`
        );
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '定位文件位置失败', 'error');
    }
  };

  const handleDepositToKb = async (art: LibraryArtifactDTO, kbId: string) => {
    setDepositArtId(null);
    try {
      await api.depositProjectFileToKb(kbId, { projectId: art.projectId, fileId: art.id });
      await onRefreshKbs();
      const kbName = knowledgeBases.find((k) => k.id === kbId)?.name || '知识库';
      onNotify(`已将「${art.name}」存入知识库「${kbName}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '存入知识库失败', 'error');
    }
  };

  const writableKbs = knowledgeBases.filter((k) => !k.isOfficial);

  return (
    <div className="telo-split-view">
      {/* Left Secondary Rail: View / Source / Projects */}
      <aside className="telo-sub-rail">
        <div className="telo-sub-header">
          <div>
            <h2>文件</h2>
            <div className="telo-space-pill">
              <span className="telo-online-dot" />
              <span>{user.displayName || user.username} 的 Telo</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="刷新文件列表"
            onClick={() => void loadArtifacts()}
          >
            <RefreshCw size={15} />
          </button>
        </div>

        <div className="telo-sub-search">
          <Search size={14} />
          <input
            placeholder="搜索文件名、项目或更新人…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="telo-sub-scroll">
          <div className="telo-sub-section-title">常用视图</div>
          <div className="telo-lib-nav-group">
            <button
              type="button"
              className={`telo-lib-nav-item ${viewMode === 'recent' ? 'active' : ''}`}
              onClick={() => {
                setPreviewArtifact(null);
                setViewMode('recent');
                setActiveProjectId(null);
              }}
            >
              <Clock size={14} />
              <span>最近</span>
              <small>{Math.min(artifacts.length, 30)}</small>
            </button>
            <button
              type="button"
              className={`telo-lib-nav-item ${viewMode === 'all' ? 'active' : ''}`}
              onClick={() => {
                setPreviewArtifact(null);
                setViewMode('all');
                setActiveProjectId(null);
              }}
            >
              <Layers size={14} />
              <span>全部文件</span>
              <small>{artifacts.length}</small>
            </button>
          </div>

          <div className="telo-sub-section-title" style={{ marginTop: 14 }}>
            按来源
          </div>
          <div className="telo-lib-nav-group">
            <button
              type="button"
              className={`telo-lib-nav-item ${viewMode === 'messages' ? 'active' : ''}`}
              onClick={() => {
                setPreviewArtifact(null);
                setViewMode('messages');
                setActiveProjectId(null);
              }}
            >
              <MessageCircle size={14} />
              <span>消息产出</span>
              <small>{countsBySource.messages}</small>
            </button>
            <button
              type="button"
              className={`telo-lib-nav-item ${viewMode === 'chat' ? 'active' : ''}`}
              onClick={() => {
                setPreviewArtifact(null);
                setViewMode('chat');
                setActiveProjectId(null);
              }}
            >
              <MessageSquare size={14} />
              <span>会话产出</span>
              <small>{countsBySource.chat}</small>
            </button>
            <button
              type="button"
              className={`telo-lib-nav-item ${viewMode === 'upload' ? 'active' : ''}`}
              onClick={() => {
                setPreviewArtifact(null);
                setViewMode('upload');
                setActiveProjectId(null);
              }}
            >
              <Upload size={14} />
              <span>我上传的</span>
              <small>{countsBySource.upload}</small>
            </button>
          </div>

          {projects.length > 0 && (
            <>
              <div className="telo-sub-section-title" style={{ marginTop: 14 }}>
                按项目
              </div>
              <div className="telo-lib-nav-group">
                {projects.map((p) => {
                  const cnt = countsBySource.byProject.get(p.id) || 0;
                  const active = viewMode === 'project' && activeProjectId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`telo-lib-nav-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        setPreviewArtifact(null);
                        setViewMode('project');
                        setActiveProjectId(p.id);
                      }}
                    >
                      <Folder size={14} />
                      <span className="telo-wiki-rail-title">{p.name}</span>
                      <small>{cnt}</small>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main White Floating Canvas: Inline File Workspace OR File List */}
      <div className="telo-sub-main">
        {previewArtifact ? (
          previewArtifact.ext.replace(/^\./, '').toLowerCase() === 'pptx' ? (
            <PptxPreviewPane
              projectId={previewArtifact.projectId}
              fileId={previewArtifact.id}
              fileName={previewArtifact.name}
              downloadUrl={previewArtifact.downloadUrl}
              editable
              backLabel="返回文件列表"
              onBack={() => {
                setPreviewArtifact(null);
                setPreviewData(null);
              }}
              onDeckEdited={() => void loadArtifacts()}
              onRequestEditSlide={({ fileName, slideIndex, slideTitle }) => {
                const prompt = `请局部修改项目演示文稿「${fileName}」（所属项目：${previewArtifact.projectName}）第 ${slideIndex} 页（标题：${slideTitle}），保持其他页面不变，修改意见：`;
                onAddArtifactToChat(previewArtifact, prompt);
              }}
              headerActions={
                <>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => onAddArtifactToChat(previewArtifact)}
                  >
                    <Send size={12} />
                    带入对话
                  </button>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => void handleReveal(previewArtifact)}
                  >
                    <FolderOpen size={12} />
                    定位位置
                  </button>
                </>
              }
            />
          ) : previewData &&
            (previewData.kind === 'pdf' ||
              Boolean(previewData.spreadsheet) ||
              Boolean(previewData.docxPreview)) ? (
            <div className="ufp-page-shell">
              <div className="ufp-page-head">
                <div className="ufp-page-head-left">
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => {
                      setPreviewArtifact(null);
                      setPreviewData(null);
                    }}
                  >
                    ← 返回文件列表
                  </button>
                  <div className="ufp-page-title-block">
                    <span className="ufp-page-title">{previewArtifact.name}</span>
                    <span className="ufp-page-sub">
                      {previewArtifact.categoryLabel} · {previewArtifact.projectName} · {formatBytes(previewArtifact.sizeBytes)}
                    </span>
                  </div>
                </div>
                <div className="ufp-page-head-actions">
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => onAddArtifactToChat(previewArtifact)}
                  >
                    <Send size={12} />
                    带入对话
                  </button>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => void handleReveal(previewArtifact)}
                  >
                    <FolderOpen size={12} />
                    定位位置
                  </button>
                  {desktopMode && (
                    <button
                      type="button"
                      className="btn xs primary"
                      onClick={() => void handleOpenNativeArtifact(previewArtifact)}
                    >
                      <ExternalLink size={12} />
                      本机打开
                    </button>
                  )}
                  <a
                    className={desktopMode ? 'btn xs' : 'btn xs primary'}
                    href={previewArtifact.downloadUrl}
                    download={previewArtifact.name}
                  >
                    <Download size={12} />
                    {desktopMode ? '另存下载' : '打开 / 下载'}
                  </a>
                </div>
              </div>
              <UnifiedFilePreview
                preview={previewData}
                projectId={previewArtifact.projectId}
                fileId={previewArtifact.id}
                fileName={previewArtifact.name}
                hideDownload
                onOpenNative={desktopMode ? () => void handleOpenNativeArtifact(previewArtifact) : undefined}
                onPreviewMutated={(nextSheet) => {
                  if (nextSheet) {
                    setPreviewData((prev) => (prev ? { ...prev, spreadsheet: nextSheet } : prev));
                  }
                  void loadArtifacts();
                }}
                onReloadSheet={async (sheetIdx, offset) => {
                  const next = await api.getProjectFilePreview(previewArtifact.projectId, previewArtifact.id, {
                    sheet: sheetIdx,
                    offset,
                    limit: 100
                  });
                  setPreviewData(next);
                }}
                onRequestPatchDocx={({ fileName, blockIndex, sectionTitle, excerpt, instruction }) => {
                  const secHint = sectionTitle ? `（章节「${sectionTitle}」）` : '';
                  const prompt = `请调用 patch_docx_section 局部修改项目文档「${fileName}」的第 ${blockIndex} 块${secHint}（原句参考：「${excerpt}」），保持其他章节与表格原样，修改要求：${instruction}`;
                  onAddArtifactToChat(previewArtifact, prompt);
                }}
                onToast={(msg, isErr) => onNotify(msg, isErr ? 'error' : 'info')}
              />
            </div>
          ) : (
          <InlineDocumentWorkspace
            title={previewArtifact.name}
            ext={previewArtifact.ext}
            subtitle={`${previewArtifact.categoryLabel} · ${previewArtifact.projectName} · ${formatBytes(previewArtifact.sizeBytes)}`}
            content={previewText || ''}
            isImage={isImageExt(previewArtifact.ext.replace(/^\./, ''))}
            imageUrl={previewArtifact.previewUrl}
            loading={loadingPreview}
            editable={previewEditable}
            backLabel="返回文件列表"
            onBack={() => setPreviewArtifact(null)}
            onSave={handleSaveArtifact}
            headerActions={
              <>
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => onAddArtifactToChat(previewArtifact)}
                >
                  <Send size={12} />
                  带入对话
                </button>
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => void handleReveal(previewArtifact)}
                >
                  <FolderOpen size={12} />
                  定位位置
                </button>
                {desktopMode && (
                  <button
                    type="button"
                    className="btn xs primary"
                    onClick={() => void handleOpenNativeArtifact(previewArtifact)}
                  >
                    <ExternalLink size={12} />
                    本机打开
                  </button>
                )}
                <a
                  className={desktopMode ? 'btn xs' : 'btn xs primary'}
                  href={previewArtifact.downloadUrl}
                  download={previewArtifact.name}
                >
                  <Download size={12} />
                  {desktopMode ? '另存下载' : '打开 / 下载'}
                </a>
              </>
            }
          />
          )
        ) : (
        <div className="telo-market-wrap">
          <div className="telo-market-head">
            <div className="telo-row-between">
              <div>
                <h1>{pageHeading.title}</h1>
                <p className="telo-page-sub">{pageHeading.sub}</p>
              </div>
              <button type="button" className="btn sm" onClick={() => void loadArtifacts()}>
                <RefreshCw size={13} />
                刷新
              </button>
            </div>

            {/* 6 Delivery Categories Bar */}
            <div className="telo-cat-bar" role="tablist" aria-label="按交付类型筛选">
              {DELIVERY_CATEGORIES.map((c) => {
                const count = categoryCounts[c.id] || 0;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={categoryFilter === c.id}
                    title={c.hint}
                    className={`telo-pill-btn ${categoryFilter === c.id ? 'active' : ''}`}
                    onClick={() => setCategoryFilter(c.id)}
                  >
                    <span>{c.label}</span>
                    {count > 0 && <span className="telo-cat-count">{count}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          {loading ? (
            <div className="telo-loading-row">
              <Loader2 size={16} className="spin" />
              <span>正在汇总交付文件…</span>
            </div>
          ) : visibleArtifacts.length === 0 ? (
            <div className="telo-empty-card telo-empty-rich">
              <div className="telo-empty-ico-box">
                <FolderOpen size={22} />
              </div>
              <div className="telo-empty-title">当前筛选下还没有文件</div>
              <p className="telo-empty-sub">
                在「消息」让助手生成 Word / Excel / 演示稿，或在「会话」项目工作区上传参考资料后，所有交付件都会自动按类型汇聚在这里。
              </p>
            </div>
          ) : (
            <div className="telo-lib-table-wrap">
              <table className="telo-lib-table">
                <thead>
                  <tr>
                    <th style={{ width: '38%' }}>名称</th>
                    <th>类型</th>
                    <th>更新人</th>
                    <th>更新时间</th>
                    <th>大小</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleArtifacts.map((art) => (
                    <tr key={art.id}>
                      <td>
                        <div className="telo-art-name-cell">
                          <FileTypeIcon
                            name={art.name}
                            ext={art.ext}
                            size={34}
                            previewUrl={art.previewUrl}
                          />
                          <div className="telo-art-name-body">
                            <button
                              type="button"
                              className="telo-art-title-link"
                              onClick={() => void handlePreview(art)}
                              title={art.name}
                            >
                              {art.name}
                            </button>
                            <div className="telo-art-sub">
                              {art.projectName} ·{' '}
                              {art.sourceType === 'messages'
                                ? `消息：${(art.sourceTitle || '对话交付').replace(/^(?:消息|会话)\s*[·:：]\s*/, '')}`
                                : art.sourceType === 'chat'
                                  ? `会话：${(art.sourceTitle || '项目会话').replace(/^(?:会话|消息)\s*[·:：]\s*/, '')}`
                                  : '项目上传'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>{art.categoryLabel}</td>
                      <td>{art.updaterName}</td>
                      <td>{formatRelativeTime(art.updatedAt)}</td>
                      <td>{formatBytes(art.sizeBytes)}</td>
                      <td>
                        <div className="telo-art-ops">
                          <button
                            type="button"
                            className="icon-btn sm"
                            title="预览文件"
                            aria-label={`预览 ${art.name}`}
                            onClick={() => void handlePreview(art)}
                          >
                            <Eye size={14} />
                          </button>
                          {desktopMode && (
                            <button
                              type="button"
                              className="icon-btn sm"
                              title="使用本机应用打开（WPS / Office）"
                              aria-label={`本机打开 ${art.name}`}
                              onClick={() => void handleOpenNativeArtifact(art)}
                            >
                              <ExternalLink size={14} />
                            </button>
                          )}
                          <a
                            className="icon-btn sm"
                            href={art.downloadUrl}
                            download={art.name}
                            title="打开 / 下载文件"
                            aria-label={`下载 ${art.name}`}
                          >
                            <Download size={14} />
                          </a>
                          <button
                            type="button"
                            className="icon-btn sm"
                            title="定位所在项目或来源对话"
                            aria-label={`定位 ${art.name}`}
                            onClick={() => void handleReveal(art)}
                          >
                            <FolderOpen size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn sm"
                            title="添加到对话框继续处理"
                            aria-label={`带入对话 ${art.name}`}
                            onClick={() => onAddArtifactToChat(art)}
                          >
                            <Send size={13} />
                          </button>
                          <div style={{ position: 'relative' }}>
                            <button
                              type="button"
                              className="icon-btn sm"
                              title="存入知识库"
                              aria-label={`存入知识库 ${art.name}`}
                              onClick={() =>
                                setDepositArtId((cur) => (cur === art.id ? null : art.id))
                              }
                            >
                              <Database size={13} />
                            </button>
                            {depositArtId === art.id && (
                              <div className="telo-inline-popover">
                                <div className="telo-pop-head">存入目标知识库</div>
                                {writableKbs.length === 0 ? (
                                  <button
                                    type="button"
                                    className="telo-pop-item"
                                    onClick={() => {
                                      setDepositArtId(null);
                                      onOpenCreateKb();
                                    }}
                                  >
                                    <Plus size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                                    暂无个人库，先新建一个
                                  </button>
                                ) : (
                                  <>
                                    {writableKbs.map((kb) => (
                                      <button
                                        key={kb.id}
                                        type="button"
                                        className="telo-pop-item"
                                        onClick={() => void handleDepositToKb(art, kb.id)}
                                      >
                                        {kb.name}
                                      </button>
                                    ))}
                                    <button
                                      type="button"
                                      className="telo-pop-item"
                                      style={{ color: 'var(--brand)', borderTop: '1px solid rgba(26,28,31,0.06)', marginTop: 4 }}
                                      onClick={() => {
                                        setDepositArtId(null);
                                        onOpenCreateKb();
                                      }}
                                    >
                                      + 新建知识库…
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
};
