import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SkillDetailResponse, SkillDTO, SkillKind } from '@teachcub/shared';
import {
  AlertCircle,
  ArrowLeft,
  Code2,
  Eye,
  FileText,
  Loader2,
  PanelLeftOpen,
  Puzzle,
  RefreshCw,
  Terminal,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { renderMarkdown } from '../utils/markdown';

interface SkillsPageProps {
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onBackToChat: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

function getKindShortCode(kind: SkillKind): string {
  if (kind === 'skill') return 'SK';
  if (kind === 'mcp') return 'MC';
  return 'PL';
}

function getKindLabel(kind: SkillKind): string {
  if (kind === 'skill') return '通用技能';
  if (kind === 'mcp') return 'MCP 服务';
  return '扩展插件';
}

export const SkillsPage: React.FC<SkillsPageProps> = ({
  sidebarCollapsed,
  onExpandSidebar,
  onBackToChat,
  onNotify
}) => {
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | SkillKind>('all');
  const [search, setSearch] = useState('');
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});

  // Detail modal state
  const [selectedSkill, setSelectedSkill] = useState<SkillDTO | null>(null);
  const [detail, setDetail] = useState<SkillDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSkills();
      setSkills(res.skills);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载技能与插件列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  const openSkillDetail = useCallback(async (skill: SkillDTO) => {
    setSelectedSkill(skill);
    setDetail(null);
    setDetailError(null);
    setViewMode('rendered');
    setLoadingDetail(true);
    try {
      const res = await api.getSkill(skill.id);
      setDetail(res);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '读取技能规范文档失败');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const closeSkillDetail = useCallback(() => {
    setSelectedSkill(null);
    setDetail(null);
    setDetailError(null);
    setLoadingDetail(false);
  }, []);

  useEffect(() => {
    if (!selectedSkill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSkillDetail();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedSkill, closeSkillDetail]);

  const handleToggleSkill = async (skill: SkillDTO) => {
    if (togglingIds[skill.id]) return;
    const nextEnabled = !skill.enabled;
    setTogglingIds((prev) => ({ ...prev, [skill.id]: true }));
    setSkills((prev) =>
      prev.map((item) => (item.id === skill.id ? { ...item, enabled: nextEnabled } : item))
    );
    if (selectedSkill?.id === skill.id) {
      setSelectedSkill((cur) => (cur ? { ...cur, enabled: nextEnabled } : cur));
    }
    if (detail?.skill.id === skill.id) {
      setDetail((cur) => (cur ? { ...cur, skill: { ...cur.skill, enabled: nextEnabled } } : cur));
    }

    try {
      const { skill: updated } = await api.toggleSkill(skill.id, nextEnabled);
      setSkills((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (selectedSkill?.id === updated.id) setSelectedSkill(updated);
      if (detail?.skill.id === updated.id) {
        setDetail((cur) => (cur ? { ...cur, skill: updated } : cur));
      }
      onNotify(`已${updated.enabled ? '启用' : '停用'}「${updated.label}」`);
    } catch (err) {
      // Rollback optimistic toggle
      setSkills((prev) =>
        prev.map((item) => (item.id === skill.id ? { ...item, enabled: skill.enabled } : item))
      );
      if (selectedSkill?.id === skill.id) {
        setSelectedSkill((cur) => (cur ? { ...cur, enabled: skill.enabled } : cur));
      }
      if (detail?.skill.id === skill.id) {
        setDetail((cur) =>
          cur ? { ...cur, skill: { ...cur.skill, enabled: skill.enabled } } : cur
        );
      }
      onNotify(err instanceof ApiError ? err.message : '更新技能启用状态失败', 'error');
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[skill.id];
        return next;
      });
    }
  };

  const counts = useMemo(() => {
    const skill = skills.filter((x) => x.kind === 'skill').length;
    const plugin = skills.filter((x) => x.kind === 'plugin').length;
    const mcp = skills.filter((x) => x.kind === 'mcp').length;
    const enabled = skills.filter((x) => x.enabled).length;
    return { skill, plugin, mcp, enabled };
  }, [skills]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q) ||
        item.tag.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q)
      );
    });
  }, [skills, kindFilter, search]);

  const detailHtml = useMemo(() => {
    if (!detail?.skillMd) return '';
    return renderMarkdown(detail.skillMd);
  }, [detail?.skillMd]);

  const activeDetailSkill = selectedSkill ? (detail?.skill ?? selectedSkill) : null;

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
              技能·插件
            </span>
            <span className="badge success">
              已启用 {counts.enabled} / {skills.length}
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadSkills()}
            disabled={loading}
            title="刷新技能与插件列表"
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
                <Puzzle size={17} />
              </span>
              <div>
                <h1 className="page-title">技能·插件</h1>
                <p className="page-subtitle">
                  管理底层 SKILL.md 通用技能包、工作台扩展插件与 MCP 工具连接器，由智能体和专家按需自动调度。
                </p>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="tile-badge">
                通用技能 {counts.skill} · 插件 {counts.plugin} · MCP {counts.mcp}
              </span>
            </div>
          </div>

          <div className="page-toolbar">
            <div className="seg-control">
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'all' ? 'active' : ''}`}
                onClick={() => setKindFilter('all')}
              >
                全部 ({skills.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'skill' ? 'active' : ''}`}
                onClick={() => setKindFilter('skill')}
              >
                通用技能 ({counts.skill})
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'plugin' ? 'active' : ''}`}
                onClick={() => setKindFilter('plugin')}
              >
                插件 ({counts.plugin})
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'mcp' ? 'active' : ''}`}
                onClick={() => setKindFilter('mcp')}
              >
                MCP ({counts.mcp})
              </button>
            </div>

            <input
              type="search"
              className="inset-search"
              placeholder="按标识名、技能或连接器搜索…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {error ? (
            <div className="empty-panel">
              <div className="empty-panel-icon">
                <AlertCircle size={20} />
              </div>
              <h2 className="empty-panel-title">加载技能与插件失败</h2>
              <p className="empty-panel-desc">{error}</p>
              <button type="button" className="btn primary sm" onClick={() => void loadSkills()}>
                重新加载
              </button>
            </div>
          ) : loading && skills.length === 0 ? (
            <div className="empty-panel">
              <Loader2 size={22} className="spin" color="var(--brand)" />
              <h2 className="empty-panel-title">正在读取技能与插件清单...</h2>
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-panel">
              <div className="empty-panel-icon">
                <Puzzle size={20} />
              </div>
              <h2 className="empty-panel-title">没有找到匹配的技能或插件</h2>
              <p className="empty-panel-desc">请调整搜索关键词或切换分类页签。</p>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setKindFilter('all');
                  setSearch('');
                }}
              >
                重置筛选
              </button>
            </div>
          ) : (
            <div className="plugin-index-list">
              {filtered.map((item) => {
                const busy = Boolean(togglingIds[item.id]);
                return (
                  <div key={item.id} className={`plugin-row ${item.enabled ? '' : 'is-disabled'}`}>
                    <div
                      className="plugin-row-left"
                      role="button"
                      tabIndex={0}
                      onClick={() => void openSkillDetail(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void openSkillDetail(item);
                        }
                      }}
                      title="点击查看技能规范详情"
                    >
                      <span className={`plugin-mono-icon kind-${item.kind}`}>
                        {getKindShortCode(item.kind)}
                      </span>
                      <div className="plugin-row-info">
                        <div className="plugin-row-title-line">
                          <span className="plugin-row-name">{item.label}</span>
                          <span className="mono-tag">{item.name}</span>
                          <span className="mono-tag">
                            {item.tag} · {item.version}
                          </span>
                          {item.hasScripts && (
                            <span className="mono-tag script-tag">
                              <Terminal size={10} />
                              含脚本
                            </span>
                          )}
                        </div>
                        <div className="plugin-row-desc" title={item.desc}>
                          {item.desc}
                        </div>
                      </div>
                    </div>

                    <div className="plugin-row-right">
                      <button
                        type="button"
                        className="btn xs ghost"
                        onClick={() => void openSkillDetail(item)}
                      >
                        <FileText size={12} />
                        规范
                      </button>
                      <span
                        className="plugin-status-label"
                        style={{
                          color: item.enabled ? 'var(--ds-success)' : 'var(--ds-text-faint)'
                        }}
                      >
                        {item.enabled ? '已启用' : '已停用'}
                      </span>
                      <button
                        type="button"
                        className={`switch ${item.enabled ? 'on' : ''}`}
                        role="switch"
                        aria-checked={item.enabled}
                        aria-label={`${item.enabled ? '停用' : '启用'} ${item.label}`}
                        disabled={busy}
                        onClick={() => void handleToggleSkill(item)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* SKILL.md Detail Modal */}
      {activeDetailSkill && (
        <div className="modal-backdrop" onMouseDown={closeSkillDetail}>
          <div
            className="role-sheet"
            role="dialog"
            aria-label={`${activeDetailSkill.label} 详情`}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="role-sheet-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
                <span
                  className={`plugin-mono-icon kind-${activeDetailSkill.kind}`}
                  style={{ width: 40, height: 40, fontSize: 13, borderRadius: 10 }}
                >
                  {getKindShortCode(activeDetailSkill.kind)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15.5 }}>{activeDetailSkill.label}</strong>
                    <span className="mono-tag">{activeDetailSkill.name}</span>
                    <span className="tile-badge">{getKindLabel(activeDetailSkill.kind)}</span>
                    <span className="mono-tag">
                      {activeDetailSkill.tag} · {activeDetailSkill.version}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: 'var(--ds-text-muted)',
                      marginTop: 5,
                      lineHeight: 1.5
                    }}
                  >
                    {activeDetailSkill.desc}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeSkillDetail}
                aria-label="关闭详情"
              >
                <X size={16} />
              </button>
            </div>

            <div className="role-sheet-body">
              <div className="skill-detail-status-row">
                <div>
                  <div style={{ fontSize: 13, fontWeight: 560 }}>当前启用状态</div>
                  <div style={{ fontSize: 11.8, color: 'var(--ds-text-muted)' }}>
                    {activeDetailSkill.enabled
                      ? '已启用，智能体在对话执行中可按需调用此能力'
                      : '已停用，当前账号的新对话不会加载此能力'}
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch ${activeDetailSkill.enabled ? 'on' : ''}`}
                  role="switch"
                  aria-checked={activeDetailSkill.enabled}
                  disabled={Boolean(togglingIds[activeDetailSkill.id])}
                  onClick={() => void handleToggleSkill(activeDetailSkill)}
                />
              </div>

              <div>
                <div className="skill-md-toolbar" style={{ marginBottom: 8 }}>
                  <span className="sheet-section-title" style={{ marginBottom: 0 }}>
                    SKILL.md 规范全文
                  </span>
                  {detail?.skillMd && (
                    <div className="seg-control" style={{ padding: 2 }}>
                      <button
                        type="button"
                        className={`seg-btn ${viewMode === 'rendered' ? 'active' : ''}`}
                        style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                        onClick={() => setViewMode('rendered')}
                      >
                        <Eye size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                        排版
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${viewMode === 'source' ? 'active' : ''}`}
                        style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                        onClick={() => setViewMode('source')}
                      >
                        <Code2 size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                        原文
                      </button>
                    </div>
                  )}
                </div>

                {loadingDetail ? (
                  <div
                    className="empty-panel"
                    style={{ padding: '28px 16px', borderRadius: 10 }}
                  >
                    <Loader2 size={18} className="spin" color="var(--brand)" />
                    <span style={{ fontSize: 12.4, color: 'var(--ds-text-muted)' }}>
                      正在读取 SKILL.md 规范...
                    </span>
                  </div>
                ) : detailError ? (
                  <div className="stream-error-banner">
                    <span>{detailError}</span>
                    <button
                      type="button"
                      className="btn xs"
                      onClick={() => void openSkillDetail(activeDetailSkill)}
                    >
                      重试
                    </button>
                  </div>
                ) : detail?.skillMd ? (
                  <div className="fm-preview-paper" style={{ maxHeight: 380 }}>
                    {viewMode === 'rendered' ? (
                      <div
                        className="md-body"
                        style={{ fontSize: 13 }}
                        dangerouslySetInnerHTML={{ __html: detailHtml }}
                      />
                    ) : (
                      <pre className="fm-source-pre">{detail.skillMd}</pre>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '18px 14px',
                      borderRadius: 10,
                      background: 'var(--ds-bg-secondary)',
                      fontSize: 12.5,
                      color: 'var(--ds-text-muted)',
                      textAlign: 'center'
                    }}
                  >
                    该扩展项由工作台运行时内置提供，无独立 SKILL.md 文档。
                  </div>
                )}
              </div>
            </div>

            <div className="dialog-foot">
              <button type="button" className="btn primary" onClick={closeSkillDetail}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
