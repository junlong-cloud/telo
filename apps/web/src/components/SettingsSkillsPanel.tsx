import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SkillDetailResponse, SkillDTO } from '@teachcub/shared';
import {
  AlertCircle,
  Code2,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { renderMarkdown } from '../utils/markdown';
import {
  getSkillCategory,
  SKILL_CATEGORIES,
  SkillLogo,
  type SkillCategoryKey
} from './ExpertAvatar';

interface SettingsSkillsPanelProps {
  onNotify: (msg: string, type?: 'info' | 'error') => void;
  onChanged?: () => void | Promise<void>;
}

export const SettingsSkillsPanel: React.FC<SettingsSkillsPanelProps> = ({ onNotify, onChanged }) => {
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<SkillCategoryKey>('all');
  const [search, setSearch] = useState('');
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});

  // Detail modal for SKILL.md
  const [selectedSkill, setSelectedSkill] = useState<SkillDTO | null>(null);
  const [detail, setDetail] = useState<SkillDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');

  const closeDetail = useCallback(() => {
    setSelectedSkill(null);
    setDetail(null);
    setDetailError(null);
    setLoadingDetail(false);
  }, []);

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSkills();
      setSkills(res.skills.filter((s) => s.kind === 'skill'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : '无法连接到 Telo 本地服务（请确认服务正在运行后点击重试）'
      );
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
      setDetailError(err instanceof ApiError ? err.message : '读取技能规程失败');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedSkill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeDetail();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selectedSkill, closeDetail]);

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
      onNotify(`已${updated.enabled ? '启用' : '停用'}技能「${updated.label}」`);
      void onChanged?.();
    } catch (err) {
      setSkills((prev) =>
        prev.map((item) => (item.id === skill.id ? { ...item, enabled: skill.enabled } : item))
      );
      onNotify(err instanceof ApiError ? err.message : '更新启用状态失败', 'error');
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[skill.id];
        return next;
      });
    }
  };

  const enabledCount = useMemo(() => skills.filter((s) => s.enabled).length, [skills]);

  const availableCategories = useMemo(() => {
    const present = new Set(skills.map((s) => getSkillCategory(s)));
    return SKILL_CATEGORIES.filter((c) => c.key === 'all' || present.has(c.key));
  }, [skills]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((item) => {
      if (category !== 'all' && getSkillCategory(item) !== category) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q)
      );
    });
  }, [skills, category, search]);

  const detailHtml = useMemo(
    () => (detail?.skillMd ? renderMarkdown(detail.skillMd) : ''),
    [detail?.skillMd]
  );
  const modalSkill = selectedSkill ? (detail?.skill ?? selectedSkill) : null;

  return (
    <div className="wb-skills-panel">
      {/* Top Toolbar */}
      <div className="wb-skills-toprow">
        <div className="wb-skills-lead">
          <div className="wb-skills-lead-hint">
            已启用的内置通用与领域技能默认对全部助手生效，在对话中输入{' '}
            <code className="telo-inline-code">/skill:</code> 也可显式调用。
          </div>
        </div>

        <div className="wb-skills-top-actions">
          <div className="wb-search-wrap">
            <Search size={13} className="wb-search-ico" />
            <input
              className="wb-search-input"
              placeholder="搜索内置技能..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <span className="badge success">
            已启用 {enabledCount}/{skills.length}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadSkills()}
            disabled={loading}
            title="刷新技能列表"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* Category Filter Pills */}
      <div className="wb-cat-pills" role="group" aria-label="技能分组">
        {availableCategories.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`wb-cat-pill ${category === c.key ? 'active' : ''}`}
            onClick={() => setCategory(c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Skills Grid */}
      {loading && skills.length === 0 ? (
        <div className="empty-panel" style={{ padding: '42px 20px' }}>
          <Loader2 size={20} className="spin" color="var(--brand)" />
        </div>
      ) : error ? (
        <div className="empty-panel" style={{ padding: '36px 20px' }}>
          <AlertCircle size={20} color="var(--ds-error)" />
          <div className="empty-panel-title">加载技能失败</div>
          <p className="empty-panel-desc">{error}</p>
          <button type="button" className="btn sm primary" onClick={() => void loadSkills()}>
            重试
          </button>
        </div>
      ) : filteredSkills.length === 0 ? (
        <div className="empty-panel" style={{ padding: '36px 20px' }}>
          <div className="empty-panel-title">没有匹配的内置技能</div>
        </div>
      ) : (
        <div className="wb-skill-grid">
          {filteredSkills.map((item) => {
            const busy = Boolean(togglingIds[item.id]);
            return (
              <article
                key={item.id}
                className={`wb-skill-card ${item.enabled ? '' : 'is-disabled'}`}
              >
                <div
                  className="wb-skill-card-top"
                  style={{ cursor: 'pointer' }}
                  onClick={() => void openSkillDetail(item)}
                >
                  <SkillLogo skill={item} size={42} />
                  <div className="wb-skill-card-meta">
                    <div className="wb-skill-card-title-row">
                      <span className="wb-skill-card-title" title={item.label}>
                        {item.label}
                      </span>
                      <span className="mono-tag">{item.version}</span>
                    </div>
                    <p className="wb-skill-card-desc" title={item.desc}>
                      {item.desc}
                    </p>
                  </div>
                </div>
                <div className="wb-skill-card-foot">
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => void openSkillDetail(item)}
                  >
                    <FileText size={12} />
                    查看规程
                  </button>
                  <div className="wb-skill-toggle-wrap">
                    <span
                      style={{
                        fontSize: 11.5,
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
              </article>
            );
          })}
        </div>
      )}

      {/* SKILL.md Full Spec Modal */}
      {modalSkill && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 150 }}
          onMouseDown={(e) => {
            e.stopPropagation();
            closeDetail();
          }}
        >
          <div
            className="role-sheet"
            role="dialog"
            aria-label={`${modalSkill.label} 技能规程`}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="role-sheet-head">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
                <SkillLogo skill={modalSkill} size={42} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15.5 }}>{modalSkill.label}</strong>
                    <span className="mono-tag">/skill:{modalSkill.slug}</span>
                    <span className="mono-tag">{modalSkill.version}</span>
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: 'var(--ds-text-muted)',
                      marginTop: 4,
                      lineHeight: 1.5
                    }}
                  >
                    {modalSkill.desc}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeDetail}
                aria-label="关闭技能规程"
              >
                <X size={16} />
              </button>
            </div>

            <div className="role-sheet-body">
              <div className="skill-detail-status-row">
                <div style={{ fontSize: 13, fontWeight: 560 }}>全局默认启用（所有助手自动继承）</div>
                <button
                  type="button"
                  className={`switch ${modalSkill.enabled ? 'on' : ''}`}
                  role="switch"
                  aria-checked={modalSkill.enabled}
                  disabled={Boolean(togglingIds[modalSkill.id])}
                  onClick={() => void handleToggleSkill(modalSkill)}
                />
              </div>

              <div>
                <div className="skill-md-toolbar" style={{ marginBottom: 8 }}>
                  <span className="sheet-section-title" style={{ marginBottom: 0 }}>
                    完整作业规程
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
                  <div className="empty-panel" style={{ padding: '28px 16px', borderRadius: 10 }}>
                    <Loader2 size={18} className="spin" color="var(--brand)" />
                  </div>
                ) : detailError ? (
                  <div className="stream-error-banner">
                    <span>{detailError}</span>
                    <button
                      type="button"
                      className="btn xs"
                      onClick={() => void openSkillDetail(modalSkill)}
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
                    暂无可展示的规程正文。
                  </div>
                )}
              </div>
            </div>

            <div className="dialog-foot">
              <button type="button" className="btn primary" onClick={closeDetail}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
