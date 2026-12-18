import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DiscoveredLocalSkillDTO,
  LocalSkillSourceDirDTO,
  LocalSkillsScanResponse,
  SkillDetailResponse,
  SkillDTO
} from '@teachcub/shared';
import {
  AlertCircle,
  Check,
  Code2,
  Eye,
  FileText,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { isDesktopApp, openNativePath, pickNativeFolder } from '../utils/desktop';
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

interface PendingUploadConflict {
  slug: string;
  existingLabel: string;
  isBuiltin: boolean;
  message: string;
}

interface PendingFolderConflict {
  folderPath: string;
  conflicts: Array<{ slug: string; label: string; isBuiltin: boolean; skillPath: string }>;
}

function statusMeta(status: DiscoveredLocalSkillDTO['status']): { text: string; cls: string } {
  switch (status) {
    case 'imported':
      return { text: '已导入', cls: 'is-imported' };
    case 'update_available':
      return { text: '外部有更新', cls: 'is-update' };
    case 'live_linked':
      return { text: '已实时联动', cls: 'is-linked' };
    case 'builtin_conflict':
      return { text: '与内置同名', cls: 'is-conflict' };
    default:
      return { text: '未导入', cls: 'is-new' };
  }
}

export const SettingsSkillsPanel: React.FC<SettingsSkillsPanelProps> = ({ onNotify, onChanged }) => {
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [userSkillsDir, setUserSkillsDir] = useState<string>('');
  const [localScanSupported, setLocalScanSupported] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<SkillCategoryKey>('all');
  const [search, setSearch] = useState('');
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState<SkillDTO | null>(null);

  // Detail modal for SKILL.md
  const [selectedSkill, setSelectedSkill] = useState<SkillDTO | null>(null);
  const [detail, setDetail] = useState<SkillDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');

  // Upload / Import modal
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadSlug, setUploadSlug] = useState('');
  const [uploadLabel, setUploadLabel] = useState('');
  const [uploadDragOver, setUploadDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadConflict, setUploadConflict] = useState<PendingUploadConflict | null>(null);
  const [folderConflict, setFolderConflict] = useState<PendingFolderConflict | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Local Computer Skill Scanner modal (Scheme A)
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanData, setScanData] = useState<LocalSkillsScanResponse | null>(null);
  const [scanSearch, setScanSearch] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<Record<string, boolean>>({});
  const [togglingDirPath, setTogglingDirPath] = useState<string | null>(null);
  const [importingLocal, setImportingLocal] = useState(false);
  const [customDirInput, setCustomDirInput] = useState('');
  const [addingCustomDir, setAddingCustomDir] = useState(false);
  const [scanImportConflicts, setScanImportConflicts] = useState<
    Array<{ slug: string; label: string; isBuiltin: boolean; skillPath: string }>
  >([]);

  const desktopEnv = isDesktopApp();

  const closeDetail = useCallback(() => {
    setSelectedSkill(null);
    setDetail(null);
    setDetailError(null);
    setLoadingDetail(false);
  }, []);

  const resetUploadModal = useCallback(() => {
    setUploadFile(null);
    setUploadSlug('');
    setUploadLabel('');
    setUploadError(null);
    setUploadConflict(null);
    setFolderConflict(null);
    setUploadDragOver(false);
  }, []);

  const closeUploadModal = useCallback(() => {
    setUploadModalOpen(false);
    resetUploadModal();
  }, [resetUploadModal]);

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSkills();
      setSkills(res.skills.filter((s) => s.kind === 'skill'));
      setUserSkillsDir(res.userSkillsDir || '');
      setLocalScanSupported(Boolean(res.localScanSupported));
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

  const loadLocalScan = useCallback(async (preserveConflicts = false) => {
    setScanLoading(true);
    setScanError(null);
    if (!preserveConflicts) setScanImportConflicts([]);
    try {
      const res = await api.scanLocalSkills();
      setScanData(res);
      setUserSkillsDir(res.userSkillsDir || '');
      setSelectedPaths({});
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : '扫描本机技能目录失败');
    } finally {
      setScanLoading(false);
    }
  }, []);

  const openScanModal = useCallback(() => {
    setScanModalOpen(true);
    setScanSearch('');
    setCustomDirInput('');
    void loadLocalScan();
  }, [loadLocalScan]);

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
    if (!selectedSkill && !uploadModalOpen && !scanModalOpen && !confirmDeleteSkill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (confirmDeleteSkill) setConfirmDeleteSkill(null);
      else if (selectedSkill) closeDetail();
      else if (uploadModalOpen) closeUploadModal();
      else if (scanModalOpen) setScanModalOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selectedSkill, uploadModalOpen, scanModalOpen, confirmDeleteSkill, closeDetail, closeUploadModal]);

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

  const handleDeleteSkill = async (skill: SkillDTO) => {
    setDeletingId(skill.id);
    try {
      const res = await api.deleteSkill(skill.id);
      setConfirmDeleteSkill(null);
      if (selectedSkill?.id === skill.id) closeDetail();
      await loadSkills();
      void onChanged?.();
      onNotify(
        res.restoredBuiltin
          ? `已移除自定义版本并恢复官方内置技能「${skill.label}」`
          : `已删除自定义技能「${skill.label}」`
      );
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除技能失败', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const submitUpload = async (overwrite: boolean) => {
    if (!uploadFile) {
      setUploadError('请先选择一个 .zip 技能包或 .md 技能文件');
      return;
    }
    setUploading(true);
    setUploadError(null);
    if (overwrite) setUploadConflict(null);
    try {
      const res = await api.uploadSkill(uploadFile, {
        slug: uploadSlug,
        label: uploadLabel,
        overwrite
      });
      await loadSkills();
      void onChanged?.();
      onNotify(
        res.overwritten
          ? `已覆盖更新技能「${res.skill.label}」并持久化保存`
          : `已导入技能「${res.skill.label}」，后续升级 Telo 不会丢失`
      );
      closeUploadModal();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'SKILL_EXISTS') {
        setUploadConflict({
          slug: String(err.details?.slug || ''),
          existingLabel: String(err.details?.existingLabel || ''),
          isBuiltin: Boolean(err.details?.isBuiltin),
          message: err.message
        });
      } else {
        setUploadError(err instanceof ApiError ? err.message : '上传导入技能失败');
      }
    } finally {
      setUploading(false);
    }
  };

  const handlePickLocalFolderImport = async (overwrite = false, presetFolderPath?: string) => {
    const folderPath = presetFolderPath || (await pickNativeFolder());
    if (!folderPath) return;
    setUploading(true);
    setUploadError(null);
    setFolderConflict(null);
    try {
      const res = await api.importLocalSkills({ folderPath, overwrite });
      if (res.imported.length > 0) {
        await loadSkills();
        void onChanged?.();
        const names = res.imported.map((s) => s.label).slice(0, 3).join('、');
        onNotify(`已导入 ${res.imported.length} 项技能（${names}${res.imported.length > 3 ? ' 等' : ''}）到持久化目录`);
      }
      if (res.conflicts.length > 0 && !overwrite) {
        setFolderConflict({ folderPath, conflicts: res.conflicts });
        return;
      }
      if (res.imported.length === 0 && res.skipped.length > 0) {
        setUploadError(res.skipped[0]?.reason || '未找到可导入的 SKILL.md');
        return;
      }
      closeUploadModal();
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : '导入本机技能文件夹失败');
    } finally {
      setUploading(false);
    }
  };

  const handleOpenUserSkillsDir = async () => {
    if (!userSkillsDir) return;
    const res = await openNativePath(userSkillsDir);
    if (!res.ok) {
      onNotify(res.error || '打开技能目录失败', 'error');
    }
  };

  const handleToggleLiveLinkDir = async (dir: LocalSkillSourceDirDTO) => {
    setTogglingDirPath(dir.dirPath);
    try {
      const next = await api.upsertLocalSkillDirectory({
        dirPath: dir.dirPath,
        label: dir.label,
        liveLink: !dir.liveLink
      });
      setScanData(next);
      await loadSkills();
      void onChanged?.();
      onNotify(
        !dir.liveLink
          ? `已开启「${dir.label}」实时联动（同名不覆盖内置与已导入技能）`
          : `已关闭「${dir.label}」实时联动`
      );
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '切换实时联动失败', 'error');
    } finally {
      setTogglingDirPath(null);
    }
  };

  const handleAddCustomScanDir = async (pickedPath?: string) => {
    const dirPath = (pickedPath ?? customDirInput).trim();
    if (!dirPath) return;
    setAddingCustomDir(true);
    setScanError(null);
    try {
      const next = await api.upsertLocalSkillDirectory({ dirPath, liveLink: false });
      setScanData(next);
      setCustomDirInput('');
      onNotify('已添加本机扫描目录');
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : '添加扫描目录失败');
    } finally {
      setAddingCustomDir(false);
    }
  };

  const handleRemoveCustomScanDir = async (dirPath: string) => {
    setTogglingDirPath(dirPath);
    try {
      const next = await api.removeLocalSkillDirectory(dirPath);
      setScanData(next);
      await loadSkills();
      void onChanged?.();
      onNotify('已移除自定义扫描目录');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '移除目录失败', 'error');
    } finally {
      setTogglingDirPath(null);
    }
  };

  const handleImportSelectedScanned = async (forceOverwritePaths?: string[]) => {
    if (!scanData) return;
    const chosen = forceOverwritePaths
      ? scanData.discovered.filter((d) => forceOverwritePaths.includes(d.skillPath))
      : scanData.discovered.filter((d) => selectedPaths[d.skillPath]);
    if (chosen.length === 0) return;

    setImportingLocal(true);
    setScanError(null);
    try {
      const res = await api.importLocalSkills({
        items: chosen.map((d) => ({
          skillPath: d.skillPath,
          slug: d.slug,
          sourceDirLabel: d.sourceDirLabel,
          overwrite: Boolean(forceOverwritePaths) || d.status === 'update_available'
        }))
      });
      if (res.imported.length > 0) {
        await loadSkills();
        void onChanged?.();
        onNotify(`已导入 ${res.imported.length} 项技能到 Telo 持久化目录`);
      }
      const hasConflicts = res.conflicts.length > 0 && !forceOverwritePaths;
      if (hasConflicts) {
        setScanImportConflicts(res.conflicts);
      } else {
        setScanImportConflicts([]);
      }
      await loadLocalScan(hasConflicts);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : '批量导入技能失败');
    } finally {
      setImportingLocal(false);
    }
  };

  const enabledCount = useMemo(() => skills.filter((s) => s.enabled).length, [skills]);
  const customCount = useMemo(
    () => skills.filter((s) => s.source === 'user' || s.source === 'linked').length,
    [skills]
  );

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

  const filteredScanned = useMemo(() => {
    if (!scanData) return [];
    const q = scanSearch.trim().toLowerCase();
    return scanData.discovered.filter((d) => {
      if (!q) return true;
      return (
        d.label.toLowerCase().includes(q) ||
        d.slug.toLowerCase().includes(q) ||
        d.desc.toLowerCase().includes(q) ||
        d.sourceDirLabel.toLowerCase().includes(q)
      );
    });
  }, [scanData, scanSearch]);

  const selectedScanCount = useMemo(
    () => Object.values(selectedPaths).filter(Boolean).length,
    [selectedPaths]
  );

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
            已启用的内置与自定义技能对全部助手生效（输入{' '}
            <code className="telo-inline-code">/skill:</code>{' '}
            可显式调用）。自定义技能保存在独立数据目录，升级 Telo 不会丢失。
          </div>
        </div>

        <div className="wb-skills-top-actions" style={{ flexWrap: 'wrap' }}>
          <div className="wb-search-wrap">
            <Search size={13} className="wb-search-ico" />
            <input
              className="wb-search-input"
              placeholder="搜索技能..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <span className="badge success">
            已启用 {enabledCount}/{skills.length}
          </span>
          <button
            type="button"
            className="btn xs primary"
            onClick={() => {
              resetUploadModal();
              setUploadModalOpen(true);
            }}
          >
            <Upload size={12} />
            导入技能
          </button>
          {localScanSupported && (
            <button type="button" className="btn xs" onClick={openScanModal}>
              <HardDrive size={12} />
              扫描本机技能
            </button>
          )}
          {desktopEnv && userSkillsDir && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => void handleOpenUserSkillsDir()}
              title={`打开持久化技能目录：${userSkillsDir}`}
              aria-label="打开持久化技能目录"
            >
              <FolderOpen size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadSkills()}
            disabled={loading}
            title="刷新技能列表"
            aria-label="刷新技能列表"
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
            {c.key === 'custom' && customCount > 0 ? ` (${customCount})` : ''}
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
          <div className="empty-panel-title">没有匹配的技能</div>
        </div>
      ) : (
        <div className="wb-skill-grid">
          {filteredSkills.map((item) => {
            const busy = Boolean(togglingIds[item.id]);
            const isUser = item.source === 'user';
            const isLinked = item.source === 'linked';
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
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                        {isUser && (
                          <span className="wb-skill-source-pill is-user">
                            {item.overridesBuiltin ? '自定义覆盖' : '自定义'}
                          </span>
                        )}
                        {isLinked && (
                          <span className="wb-skill-source-pill is-linked">外部联动</span>
                        )}
                        <span className="mono-tag">{item.version}</span>
                      </div>
                    </div>
                    <p className="wb-skill-card-desc" title={item.desc}>
                      {item.desc}
                    </p>
                  </div>
                </div>
                <div className="wb-skill-card-foot">
                  <div className="wb-skill-foot-left">
                    <button
                      type="button"
                      className="btn xs ghost"
                      onClick={() => void openSkillDetail(item)}
                    >
                      <FileText size={12} />
                      查看规程
                    </button>
                    {item.removable && (
                      <button
                        type="button"
                        className="btn xs ghost"
                        style={{ color: 'var(--ds-error)' }}
                        disabled={deletingId === item.id}
                        onClick={() => setConfirmDeleteSkill(item)}
                        title={item.overridesBuiltin ? '删除自定义覆盖并恢复官方内置版本' : '删除此自定义技能'}
                      >
                        {item.overridesBuiltin ? <RotateCcw size={12} /> : <Trash2 size={12} />}
                        {item.overridesBuiltin ? '恢复内置' : '删除'}
                      </button>
                    )}
                  </div>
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

      {/* Upload / Import Skill Modal */}
      {uploadModalOpen && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 155 }}
          onMouseDown={(e) => {
            e.stopPropagation();
            closeUploadModal();
          }}
        >
          <div
            className="role-sheet"
            role="dialog"
            aria-label="导入技能"
            style={{ maxWidth: 520 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="role-sheet-head">
              <div>
                <strong style={{ fontSize: 15.5 }}>导入技能到持久化目录</strong>
                <div style={{ fontSize: 12, color: 'var(--ds-text-muted)', marginTop: 3 }}>
                  导入后的技能独立保存在用户数据目录，以后升级 Telo 不会丢失。
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeUploadModal}
                aria-label="关闭导入技能弹窗"
              >
                <X size={16} />
              </button>
            </div>

            <div className="role-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <input
                ref={uploadInputRef}
                type="file"
                accept=".zip,.md,.markdown"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setUploadFile(f);
                  setUploadError(null);
                  setUploadConflict(null);
                  if (e.target) e.target.value = '';
                }}
              />

              <div
                className={`wb-skill-dropzone ${uploadDragOver ? 'is-dragover' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => uploadInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    uploadInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setUploadDragOver(true);
                }}
                onDragLeave={() => setUploadDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setUploadDragOver(false);
                  const f = e.dataTransfer.files?.[0] || null;
                  if (f) {
                    setUploadFile(f);
                    setUploadError(null);
                    setUploadConflict(null);
                  }
                }}
              >
                <Upload size={22} color="var(--brand)" />
                {uploadFile ? (
                  <>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-text-primary)' }}>
                      {uploadFile.name}
                    </div>
                    <div style={{ fontSize: 11.8, color: 'var(--ds-text-muted)' }}>
                      {(uploadFile.size / 1024).toFixed(1)} KB · 点击可重新选择
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: 13.5, fontWeight: 560, color: 'var(--ds-text-primary)' }}>
                      点击或拖入 .zip 技能包 / 单个 .md 技能文件
                    </div>
                    <div style={{ fontSize: 11.8, color: 'var(--ds-text-muted)' }}>
                      .zip 需包含 SKILL.md（自动保留 references/ 与 scripts/，上限 20 MB）
                    </div>
                  </>
                )}
              </div>

              {uploadFile && /\.md$|\.markdown$/i.test(uploadFile.name) && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label className="field-label" htmlFor="skill-upload-label">
                      显示名称（可选）
                    </label>
                    <input
                      id="skill-upload-label"
                      className="field-input"
                      placeholder="留空自动从文档提取"
                      value={uploadLabel}
                      onChange={(e) => setUploadLabel(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="skill-upload-slug">
                      调用标识 slug（可选）
                    </label>
                    <input
                      id="skill-upload-slug"
                      className="field-input"
                      placeholder="如 weekly-report"
                      value={uploadSlug}
                      onChange={(e) => setUploadSlug(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {uploadConflict && (
                <div className="wb-skill-conflict-box">
                  <span>
                    {uploadConflict.message}
                    {uploadConflict.isBuiltin ? '（覆盖后随时可点击「恢复内置」还原）' : ''}
                  </span>
                  <button
                    type="button"
                    className="btn xs primary"
                    disabled={uploading}
                    onClick={() => void submitUpload(true)}
                  >
                    覆盖更新
                  </button>
                </div>
              )}

              {folderConflict && (
                <div className="wb-skill-conflict-box">
                  <span>
                    发现 {folderConflict.conflicts.length} 个同名技能（
                    {folderConflict.conflicts.map((c) => c.label).slice(0, 2).join('、')}），是否覆盖导入？
                  </span>
                  <button
                    type="button"
                    className="btn xs primary"
                    disabled={uploading}
                    onClick={() => void handlePickLocalFolderImport(true, folderConflict.folderPath)}
                  >
                    全部覆盖
                  </button>
                </div>
              )}

              {uploadError && (
                <div className="stream-error-banner">
                  <span>{uploadError}</span>
                </div>
              )}

              {desktopEnv && localScanSupported && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--ds-bg-secondary)',
                    border: '0.5px solid var(--ds-border-default)'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 560, color: 'var(--ds-text-primary)' }}>
                      从本机文件夹直接导入
                    </div>
                    <div
                      style={{
                        fontSize: 11.2,
                        color: 'var(--ds-text-faint)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginTop: 2
                      }}
                      title={userSkillsDir}
                    >
                      持久化目录：{userSkillsDir || 'Telo 数据目录/skills'}
                    </div>
                  </div>
                  <div style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn xs"
                      disabled={uploading}
                      onClick={() => void handlePickLocalFolderImport(false)}
                    >
                      <FolderPlus size={12} />
                      选择文件夹
                    </button>
                    {userSkillsDir && (
                      <button
                        type="button"
                        className="btn xs ghost"
                        onClick={() => void handleOpenUserSkillsDir()}
                      >
                        <FolderOpen size={12} />
                        打开目录
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="dialog-foot">
              <button type="button" className="btn" onClick={closeUploadModal}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={!uploadFile || uploading}
                onClick={() => void submitUpload(false)}
              >
                {uploading ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local Computer Skill Scanner Modal (Scheme A) */}
      {scanModalOpen && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 155 }}
          onMouseDown={(e) => {
            e.stopPropagation();
            setScanModalOpen(false);
          }}
        >
          <div
            className="role-sheet"
            role="dialog"
            aria-label="扫描本机技能"
            style={{ maxWidth: 680 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="role-sheet-head">
              <div>
                <strong style={{ fontSize: 15.5 }}>扫描本机已安装的技能</strong>
                <div style={{ fontSize: 12, color: 'var(--ds-text-muted)', marginTop: 3 }}>
                  勾选需要用的技能导入到 Telo 持久化目录；也可按需对单个目录开启「实时联动」（不覆盖官方内置技能）。
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setScanModalOpen(false)}
                aria-label="关闭扫描本机技能弹窗"
              >
                <X size={16} />
              </button>
            </div>

            <div className="role-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {scanLoading && !scanData ? (
                <div className="empty-panel" style={{ padding: '32px 16px' }}>
                  <Loader2 size={18} className="spin" color="var(--brand)" />
                </div>
              ) : (
                <>
                  {/* Directories & Per-directory Live Link */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: 8
                      }}
                    >
                      <span className="sheet-section-title" style={{ marginBottom: 0 }}>
                        扫描目录与可选实时联动
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {desktopEnv && (
                          <button
                            type="button"
                            className="btn xs"
                            disabled={addingCustomDir}
                            onClick={async () => {
                              const picked = await pickNativeFolder();
                              if (picked) void handleAddCustomScanDir(picked);
                            }}
                          >
                            <FolderPlus size={12} />
                            选择目录添加
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={scanLoading}
                          onClick={() => void loadLocalScan()}
                          title="重新扫描"
                        >
                          <RefreshCw size={12} className={scanLoading ? 'spin' : ''} />
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {(scanData?.directories || []).map((dir) => (
                        <div key={dir.dirPath} className="wb-skill-dir-row">
                          <div className="wb-skill-dir-meta">
                            <div className="wb-skill-dir-title">
                              <span>{dir.label}</span>
                              <span className="mono-tag">
                                {dir.exists ? `${dir.skillCount} 项` : '未检测到'}
                              </span>
                            </div>
                            <div className="wb-skill-dir-path" title={dir.dirPath}>
                              {dir.dirPath}
                            </div>
                          </div>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                            <span style={{ fontSize: 11.5, color: 'var(--ds-text-muted)' }}>
                              实时联动
                            </span>
                            <button
                              type="button"
                              className={`switch ${dir.liveLink ? 'on' : ''}`}
                              role="switch"
                              aria-checked={dir.liveLink}
                              aria-label={`实时联动 ${dir.label}`}
                              disabled={togglingDirPath === dir.dirPath || (!dir.exists && !dir.liveLink)}
                              onClick={() => void handleToggleLiveLinkDir(dir)}
                            />
                            {!dir.isPreset && (
                              <button
                                type="button"
                                className="icon-btn"
                                title="移除自定义目录"
                                aria-label={`移除 ${dir.label}`}
                                disabled={togglingDirPath === dir.dirPath}
                                onClick={() => void handleRemoveCustomScanDir(dir.dirPath)}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}

                      {/* Manual custom directory path entry (works in both desktop and local web) */}
                      <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                        <input
                          className="field-input"
                          style={{ height: 32, fontSize: 12.2 }}
                          placeholder="手动添加其他本机技能目录路径（如 D:\MySkills）"
                          value={customDirInput}
                          onChange={(e) => setCustomDirInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && customDirInput.trim()) {
                              e.preventDefault();
                              void handleAddCustomScanDir();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn xs wb-skill-action-btn"
                          style={{ flexShrink: 0 }}
                          disabled={!customDirInput.trim() || addingCustomDir}
                          onClick={() => void handleAddCustomScanDir()}
                        >
                          添加目录
                        </button>
                      </div>
                    </div>
                  </div>

                  {scanError && (
                    <div className="stream-error-banner">
                      <span>{scanError}</span>
                    </div>
                  )}

                  {scanImportConflicts.length > 0 && (
                    <div className="wb-skill-conflict-box">
                      <span>
                        有 {scanImportConflicts.length} 项同名技能未覆盖（
                        {scanImportConflicts.map((c) => c.label).slice(0, 3).join('、')}），要覆盖更新吗？
                      </span>
                      <button
                        type="button"
                        className="btn xs primary"
                        disabled={importingLocal}
                        onClick={() =>
                          void handleImportSelectedScanned(scanImportConflicts.map((c) => c.skillPath))
                        }
                      >
                        覆盖导入
                      </button>
                    </div>
                  )}

                  {/* Discovered skills list */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: 8,
                        flexWrap: 'wrap'
                      }}
                    >
                      <span className="sheet-section-title" style={{ marginBottom: 0 }}>
                        发现的本机技能（{filteredScanned.length}）
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <div className="wb-search-wrap" style={{ width: 170 }}>
                          <Search size={12} className="wb-search-ico" />
                          <input
                            className="wb-search-input"
                            placeholder="筛选发现的技能..."
                            value={scanSearch}
                            onChange={(e) => setScanSearch(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn xs wb-skill-action-btn"
                          onClick={() => {
                            const next: Record<string, boolean> = {};
                            for (const item of filteredScanned) {
                              if (item.status === 'new' || item.status === 'update_available') {
                                next[item.skillPath] = true;
                              }
                            }
                            setSelectedPaths(next);
                          }}
                        >
                          <Check size={12} />
                          全选未导入/有更新
                        </button>
                      </div>
                    </div>

                    {filteredScanned.length === 0 ? (
                      <div
                        style={{
                          padding: '22px 14px',
                          borderRadius: 10,
                          background: 'var(--ds-bg-secondary)',
                          fontSize: 12.5,
                          color: 'var(--ds-text-muted)',
                          textAlign: 'center'
                        }}
                      >
                        当前目录下未发现包含 SKILL.md 的本机技能。你可以添加自定义技能目录，或直接点击「导入技能」上传 .zip / .md。
                      </div>
                    ) : (
                      <div className="wb-skill-scan-list">
                        {filteredScanned.map((item) => {
                          const checked = Boolean(selectedPaths[item.skillPath]);
                          const st = statusMeta(item.status);
                          return (
                            <label
                              key={item.skillPath}
                              className={`wb-skill-scan-item ${checked ? 'is-selected' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedPaths((prev) => ({
                                    ...prev,
                                    [item.skillPath]: e.target.checked
                                  }))
                                }
                                style={{ marginTop: 3 }}
                              />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    flexWrap: 'wrap'
                                  }}
                                >
                                  <strong style={{ fontSize: 13 }}>{item.label}</strong>
                                  <span className="mono-tag">/skill:{item.slug}</span>
                                  <span className={`wb-skill-scan-status ${st.cls}`}>{st.text}</span>
                                </div>
                                <div
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--ds-text-muted)',
                                    marginTop: 3,
                                    lineHeight: 1.45
                                  }}
                                >
                                  {item.desc}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11,
                                    color: 'var(--ds-text-faint)',
                                    marginTop: 3
                                  }}
                                >
                                  来源：{item.sourceDirLabel}
                                  {item.hasReferences ? ' · 含参考资料' : ''}
                                  {item.hasScripts ? ' · 含脚本' : ''}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setScanModalOpen(false)}>
                关闭
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={selectedScanCount === 0 || importingLocal}
                onClick={() => void handleImportSelectedScanned()}
              >
                {importingLocal ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
                导入所选到 Telo ({selectedScanCount})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete / Restore Custom Skill Confirmation Modal */}
      {confirmDeleteSkill && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 160 }}
          onMouseDown={(e) => {
            e.stopPropagation();
            setConfirmDeleteSkill(null);
          }}
        >
          <div
            className="role-sheet"
            role="dialog"
            aria-label="确认删除技能"
            style={{ maxWidth: 420 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="role-sheet-head">
              <strong style={{ fontSize: 15 }}>
                {confirmDeleteSkill.overridesBuiltin ? '恢复官方内置技能' : '删除自定义技能'}
              </strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setConfirmDeleteSkill(null)}
                aria-label="关闭确认弹窗"
              >
                <X size={15} />
              </button>
            </div>
            <div className="role-sheet-body" style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--ds-text-secondary)' }}>
              {confirmDeleteSkill.overridesBuiltin
                ? `确定要删除自定义覆盖版「${confirmDeleteSkill.label}」吗？删除后将立即恢复使用 Telo 官方内置版本。`
                : `确定要从持久化目录永久删除自定义技能「${confirmDeleteSkill.label}」（/skill:${confirmDeleteSkill.slug}）吗？外部工具原目录中的文件不会受影响。`}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setConfirmDeleteSkill(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                style={{ background: 'var(--ds-error)', borderColor: 'var(--ds-error)', color: '#fff' }}
                disabled={deletingId === confirmDeleteSkill.id}
                onClick={() => void handleDeleteSkill(confirmDeleteSkill)}
              >
                {confirmDeleteSkill.overridesBuiltin ? '确认恢复内置' : '确认删除'}
              </button>
            </div>
          </div>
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
                    {modalSkill.sourceLabel && (
                      <span
                        className={`wb-skill-source-pill ${
                          modalSkill.source === 'user'
                            ? 'is-user'
                            : modalSkill.source === 'linked'
                              ? 'is-linked'
                              : ''
                        }`}
                      >
                        {modalSkill.sourceLabel}
                      </span>
                    )}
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

              {modalSkill.sourcePath && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: 'var(--ds-text-faint)',
                    fontFamily: 'var(--font-mono)',
                    wordBreak: 'break-all'
                  }}
                >
                  路径：{modalSkill.sourcePath}
                </div>
              )}

              <div>
                <div className="skill-md-toolbar" style={{ marginBottom: 8 }}>
                  <span className="sheet-section-title" style={{ marginBottom: 0 }}>
                    完整作业规程
                    {detail?.references && detail.references.length > 0
                      ? `（附 ${detail.references.length} 份参考资料）`
                      : ''}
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
              {modalSkill.removable && (
                <button
                  type="button"
                  className="btn"
                  style={{ color: 'var(--ds-error)', marginRight: 'auto' }}
                  onClick={() => setConfirmDeleteSkill(modalSkill)}
                >
                  {modalSkill.overridesBuiltin ? <RotateCcw size={13} /> : <Trash2 size={13} />}
                  {modalSkill.overridesBuiltin ? '恢复官方内置' : '删除此技能'}
                </button>
              )}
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
