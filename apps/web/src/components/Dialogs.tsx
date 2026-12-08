import React, { useEffect, useState } from 'react';
import type { CreateKbRequest, KbScope, ProjectDTO, ProjectGroupDTO } from '@teachcub/shared';
import { FolderOpen, Loader2, X } from 'lucide-react';
import { isDesktopApp, pickNativeFolder } from '../utils/desktop';

interface CreateGroupDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}

export const CreateGroupDialog: React.FC<CreateGroupDialogProps> = ({
  open,
  onClose,
  onSubmit
}) => {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setName('');
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await onSubmit(trimmed);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="dialog-box"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-head">
          <h3>新建项目分组</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <div>
            <label className="field-label" htmlFor="new-group-name">
              分组名称
            </label>
            <input
              id="new-group-name"
              className="field-input"
              placeholder="例如：2026 春季课程、科研课题组"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              disabled={saving}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving && <Loader2 size={13} className="spin" />}
            创建分组
          </button>
        </div>
      </form>
    </div>
  );
};

interface CreateProjectDialogProps {
  open: boolean;
  groups: ProjectGroupDTO[];
  defaultGroupId: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    name: string;
    groupId: string | null;
    description: string;
    localPath?: string | null;
  }) => Promise<void>;
}

export const CreateProjectDialog: React.FC<CreateProjectDialogProps> = ({
  open,
  groups,
  defaultGroupId,
  onClose,
  onSubmit
}) => {
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState<string>(defaultGroupId ?? '');
  const [description, setDescription] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [saving, setSaving] = useState(false);
  const desktopMode = isDesktopApp();

  useEffect(() => {
    if (open) {
      setName('');
      setGroupId(defaultGroupId ?? '');
      setDescription('');
      setLocalPath('');
    }
  }, [open, defaultGroupId]);

  if (!open) return null;

  const handlePickLocalFolder = async () => {
    const picked = await pickNativeFolder(localPath || undefined);
    if (picked) {
      setLocalPath(picked);
      if (!name.trim()) {
        const parts = picked.replace(/[\\/]+$/, '').split(/[\\/]/);
        const leaf = parts[parts.length - 1];
        if (leaf) setName(leaf);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await onSubmit({
        name: trimmed,
        groupId: groupId || null,
        description: description.trim(),
        localPath: desktopMode && localPath.trim() ? localPath.trim() : null
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="dialog-box"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-head">
          <h3>新建项目</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <div>
            <label className="field-label" htmlFor="new-proj-name">
              项目名称
            </label>
            <input
              id="new-proj-name"
              className="field-input"
              placeholder="例如：《机器学习导论》备课、国自然申报书"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              disabled={saving}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="new-proj-group">
              所属分组（选填）
            </label>
            <select
              id="new-proj-group"
              className="field-select"
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              disabled={saving}
            >
              <option value="">不放入分组</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="field-label" htmlFor="new-proj-desc">
              项目简介（选填）
            </label>
            <textarea
              id="new-proj-desc"
              className="field-textarea"
              placeholder="简要说明项目目标或资料用途"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={saving}
            />
          </div>

          {desktopMode && (
            <div>
              <label className="field-label" htmlFor="new-proj-local-path">
                关联本机文件夹（选填，桌面端直连）
              </label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  id="new-proj-local-path"
                  className="field-input"
                  value={localPath}
                  onChange={(e) => setLocalPath(e.target.value)}
                  placeholder="留空使用内置目录，或点击选择电脑已有课程文件夹"
                  disabled={saving}
                />
                <button
                  type="button"
                  className="btn sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => void handlePickLocalFolder()}
                  disabled={saving}
                >
                  <FolderOpen size={13} />
                  选择
                </button>
                {localPath && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="清除本机目录绑定"
                    onClick={() => setLocalPath('')}
                    disabled={saving}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ds-text-muted)', marginTop: 4, lineHeight: 1.45 }}>
                绑定后，AI 可直接读写该目录中的文件，删除项目时不会删除本机原文件夹。
              </div>
            </div>
          )}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving && <Loader2 size={13} className="spin" />}
            创建并打开
          </button>
        </div>
      </form>
    </div>
  );
};

interface EditProjectDialogProps {
  project: ProjectDTO | null;
  groups: ProjectGroupDTO[];
  onClose: () => void;
  onSubmit: (
    projectId: string,
    payload: { name: string; groupId: string | null; description: string; localPath?: string | null }
  ) => Promise<void>;
}

export const EditProjectDialog: React.FC<EditProjectDialogProps> = ({
  project,
  groups,
  onClose,
  onSubmit
}) => {
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState('');
  const [description, setDescription] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [saving, setSaving] = useState(false);
  const desktopMode = isDesktopApp();

  useEffect(() => {
    if (project) {
      setName(project.name);
      setGroupId(project.groupId ?? '');
      setDescription(project.description || '');
      setLocalPath(project.localPath || '');
    }
  }, [project]);

  if (!project) return null;

  const handlePickLocalFolder = async () => {
    const picked = await pickNativeFolder(localPath || undefined);
    if (picked) setLocalPath(picked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await onSubmit(project.id, {
        name: trimmed,
        groupId: groupId || null,
        description: description.trim(),
        ...(desktopMode ? { localPath: localPath.trim() || null } : {})
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="dialog-box"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-head">
          <h3>编辑项目</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <div>
            <label className="field-label" htmlFor="edit-proj-name">
              项目名称
            </label>
            <input
              id="edit-proj-name"
              className="field-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              disabled={saving}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="edit-proj-group">
              所属分组（选填）
            </label>
            <select
              id="edit-proj-group"
              className="field-select"
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              disabled={saving}
            >
              <option value="">不放入分组</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="field-label" htmlFor="edit-proj-desc">
              项目简介（选填）
            </label>
            <textarea
              id="edit-proj-desc"
              className="field-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={saving}
            />
          </div>

          {desktopMode && (
            <div>
              <label className="field-label" htmlFor="edit-proj-local-path">
                关联本机文件夹（选填，桌面端直连）
              </label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  id="edit-proj-local-path"
                  className="field-input"
                  value={localPath}
                  onChange={(e) => setLocalPath(e.target.value)}
                  placeholder="留空使用内置目录，或点击选择电脑文件夹"
                  disabled={saving}
                />
                <button
                  type="button"
                  className="btn sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => void handlePickLocalFolder()}
                  disabled={saving}
                >
                  <FolderOpen size={13} />
                  选择
                </button>
                {localPath && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="解除本机目录绑定"
                    onClick={() => setLocalPath('')}
                    disabled={saving}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving && <Loader2 size={13} className="spin" />}
            保存修改
          </button>
        </div>
      </form>
    </div>
  );
};

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel = '确认',
  danger = false,
  onCancel,
  onConfirm
}) => {
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onCancel();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="dialog-box" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0, fontSize: 13.2, color: 'var(--ds-text-secondary)', lineHeight: 1.6 }}>
            {description}
          </p>
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger' : 'primary'}`}
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {busy && <Loader2 size={13} className="spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ToastState {
  id: number;
  message: string;
  type?: 'info' | 'error';
}

interface CreateKbDialogProps {
  open: boolean;
  title?: string;
  submitLabel?: string;
  subtitle?: string;
  onClose: () => void;
  onSubmit: (payload: CreateKbRequest) => Promise<void>;
}

export const CreateKbDialog: React.FC<CreateKbDialogProps> = ({
  open,
  title = '新建知识库',
  submitLabel = '创建知识库',
  subtitle,
  onClose,
  onSubmit
}) => {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<KbScope>('personal');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setScope('personal');
      setDescription('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await onSubmit({
        name: trimmed,
        scope,
        description: description.trim() || undefined
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={() => !saving && onClose()}>
      <form
        className="dialog-box"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-head">
          <h3>{title}</h3>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>
        <div className="dialog-body">
          {subtitle && (
            <div style={{ fontSize: 12.4, color: 'var(--ds-text-muted)', lineHeight: 1.5 }}>
              {subtitle}
            </div>
          )}
          <div>
            <label className="field-label" htmlFor="new-kb-name">
              知识库名称
            </label>
            <input
              id="new-kb-name"
              className="field-input"
              placeholder="例如：教务规章制度库、计算机专业培养方案资料"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              disabled={saving}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="new-kb-scope">
              可见范围
            </label>
            <select
              id="new-kb-scope"
              className="field-select"
              value={scope}
              onChange={(e) => setScope(e.target.value as KbScope)}
              disabled={saving}
            >
              <option value="personal">个人知识库（仅自己可见与检索）</option>
              <option value="shared">共享知识库（院系与团队协作共享）</option>
            </select>
          </div>

          <div>
            <label className="field-label" htmlFor="new-kb-desc">
              简介说明（选填）
            </label>
            <textarea
              id="new-kb-desc"
              className="field-textarea"
              placeholder="简要说明该知识库收录的制度文件、课程讲义或课题资料范围"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={saving}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving && <Loader2 size={13} className="spin" />}
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
};

export const Toast: React.FC<{ toast: ToastState | null }> = ({ toast }) => {
  if (!toast) return null;
  return (
    <div className="toast-root" role="status" aria-live="polite">
      <div className={`toast-pill ${toast.type === 'error' ? 'error' : ''}`}>{toast.message}</div>
    </div>
  );
};
