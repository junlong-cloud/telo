import React, { useCallback, useEffect, useState } from 'react';
import type {
  BotDTO,
  ExpertDTO,
  KnowledgeBaseDTO,
  ModelProviderDTO,
  ProjectDTO,
  ScheduleConfigDTO,
  ScheduledTaskDTO,
  ScheduledTaskRunDTO
} from '@teachcub/shared';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Loader2,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { formatRelativeTime } from '../utils/format';
import { ScheduleConfigPicker } from './ScheduleConfigPicker';

interface ScheduledTasksPageProps {
  bots: BotDTO[];
  experts: ExpertDTO[];
  projects: ProjectDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  providers: ModelProviderDTO[];
  defaultModel: string;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onBackToChat: () => void;
  onOpenSession: (sessionId: string) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const DEFAULT_SCHEDULE_CONFIG: ScheduleConfigDTO = {
  repeat: 'daily',
  time: '09:00',
  validFrom: null,
  validUntil: null
};

export const ScheduledTasksPage: React.FC<ScheduledTasksPageProps> = ({
  bots,
  experts,
  projects,
  knowledgeBases,
  providers,
  defaultModel,
  sidebarCollapsed,
  onExpandSidebar,
  onBackToChat,
  onOpenSession,
  onNotify
}) => {
  const [tasks, setTasks] = useState<ScheduledTaskDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [runsByTask, setRunsByTask] = useState<Record<string, ScheduledTaskRunDTO[]>>({});
  const [loadingRunsId, setLoadingRunsId] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<ScheduledTaskDTO | null>(null);
  const [name, setName] = useState('');
  const [scheduleConfig, setScheduleConfig] = useState<ScheduleConfigDTO>(DEFAULT_SCHEDULE_CONFIG);
  const [prompt, setPrompt] = useState('');
  const [expertId, setExpertId] = useState<string>('');
  const [projectId, setProjectId] = useState<string>('');
  const [model, setModel] = useState<string>(defaultModel || 'deepseek-flash');
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const allModels = Array.from(new Set(providers.flatMap((p) => p.models)));

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listScheduledTasks();
      setTasks(res.tasks);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载定时任务失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const loadRuns = useCallback(async (taskId: string) => {
    setLoadingRunsId(taskId);
    try {
      const res = await api.listScheduledTaskRuns(taskId);
      setRunsByTask((prev) => ({ ...prev, [taskId]: res.runs }));
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '读取运行记录失败', 'error');
    } finally {
      setLoadingRunsId(null);
    }
  }, [onNotify]);

  const openCreateModal = () => {
    setEditingTask(null);
    setName('');
    setScheduleConfig({ ...DEFAULT_SCHEDULE_CONFIG });
    setPrompt('');
    setExpertId('');
    setProjectId('');
    setModel(defaultModel || allModels[0] || 'deepseek-flash');
    setSelectedKbIds([]);
    setModalOpen(true);
  };

  const openEditModal = (t: ScheduledTaskDTO) => {
    setEditingTask(t);
    setName(t.name);
    setScheduleConfig(t.scheduleConfig ? { ...t.scheduleConfig } : { ...DEFAULT_SCHEDULE_CONFIG });
    setPrompt(t.prompt);
    setExpertId(t.expertId || '');
    setProjectId(t.projectId || '');
    setModel(t.model || defaultModel || 'deepseek-flash');
    setSelectedKbIds(t.selectedKbIds || []);
    setModalOpen(true);
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        scheduleConfig,
        prompt: prompt.trim(),
        expertId: expertId || null,
        projectId: projectId || null,
        selectedKbIds,
        model: model || defaultModel || 'deepseek-flash'
      };
      if (editingTask) {
        const { task } = await api.updateScheduledTask(editingTask.id, payload);
        setTasks((prev) => prev.map((x) => (x.id === task.id ? task : x)));
        onNotify(`已更新定时任务「${task.name}」`);
      } else {
        const { task } = await api.createScheduledTask(payload);
        setTasks((prev) => [task, ...prev]);
        onNotify(`已创建定时任务「${task.name}」`);
      }
      setModalOpen(false);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存定时任务失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (t: ScheduledTaskDTO) => {
    try {
      const { task } = await api.updateScheduledTask(t.id, { enabled: !t.enabled });
      setTasks((prev) => prev.map((x) => (x.id === task.id ? task : x)));
      onNotify(task.enabled ? `已启用「${task.name}」` : `已暂停「${task.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '切换任务状态失败', 'error');
    }
  };

  const handleRunNow = async (t: ScheduledTaskDTO) => {
    if (runningIds[t.id]) return;
    setRunningIds((prev) => ({ ...prev, [t.id]: true }));
    try {
      const { run, task } = await api.runScheduledTaskNow(t.id);
      setTasks((prev) => prev.map((x) => (x.id === task.id ? task : x)));
      setExpandedTaskId(t.id);
      await loadRuns(t.id);
      onNotify(
        run.status === 'success'
          ? `定时任务「${task.name}」执行完成（耗时 ${run.durationMs}ms）`
          : `任务执行出错：${run.errorMessage || '请检查模型配置'}`,
        run.status === 'success' ? 'info' : 'error'
      );
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '立即运行失败', 'error');
    } finally {
      setRunningIds((prev) => {
        const next = { ...prev };
        delete next[t.id];
        return next;
      });
    }
  };

  const handleDeleteTask = async (t: ScheduledTaskDTO) => {
    try {
      await api.deleteScheduledTask(t.id);
      setTasks((prev) => prev.filter((x) => x.id !== t.id));
      onNotify(`已删除定时任务「${t.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除定时任务失败', 'error');
    }
  };

  const toggleExpandRuns = (taskId: string) => {
    if (expandedTaskId === taskId) {
      setExpandedTaskId(null);
    } else {
      setExpandedTaskId(taskId);
      void loadRuns(taskId);
    }
  };

  const enabledBots = bots.filter((b) => b.enabled !== false);
  const expertMap = new Map<string, string>([
    ...experts.map((e) => [e.id, e.name] as const),
    ...bots.map((b) => [b.id, b.name] as const),
    ...bots.map((b) => [b.slug, b.name] as const)
  ]);

  return (
    <main className="main-pane">
      <header className="conversation-topbar">
        <div className="topbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开侧边栏 (Ctrl+B)"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}
          <div className="topbar-breadcrumb">
            <Clock size={15} style={{ color: 'var(--brand)', flexShrink: 0 }} />
            <span className="crumb-title" style={{ cursor: 'default' }}>
              定时任务
            </span>
            <span className="badge">{tasks.length} 条任务</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadTasks()}
            disabled={loading}
            title="刷新定时任务"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <button type="button" className="btn primary sm" onClick={openCreateModal}>
            <Plus size={14} />
            新建定时任务
          </button>
          <button type="button" className="btn sm" onClick={onBackToChat}>
            <ArrowLeft size={14} />
            返回对话
          </button>
        </div>
      </header>

      <div className="route-scroll">
        <div className="page-frame wide">
          {loading && tasks.length === 0 ? (
            <div className="empty-panel">
              <Loader2 size={22} className="spin" color="var(--brand)" />
              <p className="empty-panel-desc">正在加载定时任务...</p>
            </div>
          ) : error ? (
            <div className="empty-panel">
              <AlertCircle size={22} color="var(--ds-error)" />
              <div className="empty-panel-title">加载失败</div>
              <p className="empty-panel-desc">{error}</p>
              <button type="button" className="btn primary sm" onClick={() => void loadTasks()}>
                重试
              </button>
            </div>
          ) : tasks.length === 0 ? (
            <div className="empty-panel">
              <span className="empty-panel-icon">
                <Clock size={22} />
              </span>
              <div className="empty-panel-title">还没有定时任务</div>
              <p className="empty-panel-desc">
                适合用于每周教研简报汇总、课程进度检查、或定期按知识库生成提醒；创建后可自动按周期运行，也可随时点「立即试跑」。
              </p>
              <button
                type="button"
                className="btn primary sm"
                style={{ marginTop: 6 }}
                onClick={openCreateModal}
              >
                <Plus size={14} />
                新建第一条定时任务
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {tasks.map((t) => {
                const isRunning = Boolean(runningIds[t.id]) || t.lastStatus === 'running';
                const expanded = expandedTaskId === t.id;
                const runs = runsByTask[t.id] || [];
                return (
                  <div key={t.id} className="settings-card">
                    <div className="sched-card-top">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 14.8 }}>{t.name}</strong>
                          <span className="badge brand">
                            <Clock size={11} />
                            {t.scheduleLabel}
                          </span>
                          {t.lastStatus === 'success' && (
                            <span className="badge success">
                              <CheckCircle2 size={11} />
                              上次成功
                            </span>
                          )}
                          {t.lastStatus === 'error' && <span className="badge error">上次失败</span>}
                          {!t.enabled && <span className="badge">已暂停</span>}
                        </div>
                        <p className="sched-card-prompt">{t.prompt}</p>
                        <div className="sched-card-meta">
                          <span>下次预计：{t.nextRunHint}</span>
                          {t.lastRunAt && <span>上次执行：{formatRelativeTime(t.lastRunAt)}</span>}
                          {t.expertId && <span>角色：{expertMap.get(t.expertId) || t.expertId}</span>}
                          {t.projectName && <span>项目：{t.projectName}</span>}
                          <span>模型：{t.model}</span>
                        </div>
                      </div>

                      <div className="sched-card-actions">
                        <button
                          type="button"
                          className="btn sm primary"
                          disabled={isRunning}
                          onClick={() => void handleRunNow(t)}
                        >
                          {isRunning ? <Loader2 size={13} className="spin" /> : <Play size={13} />}
                          {isRunning ? '执行中...' : '立即试跑'}
                        </button>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => toggleExpandRuns(t.id)}
                        >
                          <History size={13} />
                          运行记录
                        </button>
                        <button
                          type="button"
                          className={`switch ${t.enabled ? 'on' : ''}`}
                          role="switch"
                          aria-checked={t.enabled}
                          aria-label={`${t.enabled ? '暂停' : '启用'} ${t.name}`}
                          onClick={() => void handleToggleEnabled(t)}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          title="编辑任务"
                          onClick={() => openEditModal(t)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="删除任务"
                          onClick={() => void handleDeleteTask(t)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="sched-runs-box">
                        <div className="sched-runs-head">
                          <span>最近运行记录</span>
                          {loadingRunsId === t.id && <Loader2 size={13} className="spin" />}
                        </div>
                        {runs.length === 0 ? (
                          <div style={{ fontSize: 12.2, color: 'var(--ds-text-faint)', padding: '8px 0' }}>
                            暂无运行记录，点击上方「立即试跑」即可查看结果。
                          </div>
                        ) : (
                          runs.map((r) => (
                            <div key={r.id} className="sched-run-row">
                              <div className="sched-run-head">
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                                  <span
                                    className={`badge ${
                                      r.status === 'success'
                                        ? 'success'
                                        : r.status === 'error'
                                          ? 'error'
                                          : 'brand'
                                    }`}
                                  >
                                    {r.status === 'success'
                                      ? '成功'
                                      : r.status === 'error'
                                        ? '失败'
                                        : '运行中'}
                                  </span>
                                  <span className="mono-tag">
                                    {r.triggerType === 'manual' ? '手动试跑' : '定时触发'}
                                  </span>
                                  <span style={{ fontSize: 11.8, color: 'var(--ds-text-faint)' }}>
                                    {r.startedAt.replace('T', ' ').slice(0, 19)} · {r.durationMs}ms
                                  </span>
                                </div>
                                {r.sessionId && (
                                  <button
                                    type="button"
                                    className="btn xs"
                                    onClick={() => onOpenSession(r.sessionId!)}
                                  >
                                    <ExternalLink size={11} />
                                    打开完整会话
                                  </button>
                                )}
                              </div>
                              <div className="sched-run-output">
                                {r.errorMessage || r.output || '（无输出内容）'}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Scheduled Task Modal */}
      {modalOpen && (
        <div className="modal-backdrop" onMouseDown={() => setModalOpen(false)}>
          <form
            className="dialog-box"
            style={{ width: 'min(94vw, 620px)', maxWidth: 620 }}
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={handleSaveTask}
          >
            <div className="dialog-head">
              <h3>{editingTask ? '编辑定时任务' : '新建定时任务'}</h3>
              <button type="button" className="icon-btn" onClick={() => setModalOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="dialog-body" style={{ maxHeight: '74vh', overflowY: 'auto', overflowX: 'hidden' }}>
              <div>
                <label className="field-label" htmlFor="st-name">
                  任务名称
                </label>
                <input
                  id="st-name"
                  className="field-input"
                  placeholder="例如：每周教研室工作简报汇总"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                  required
                />
              </div>

              <div>
                <label className="field-label">执行周期与时间</label>
                <ScheduleConfigPicker value={scheduleConfig} onChange={setScheduleConfig} />
              </div>

              <div>
                <label className="field-label" htmlFor="st-prompt">
                  定时执行指令
                </label>
                <textarea
                  id="st-prompt"
                  className="field-textarea"
                  style={{ minHeight: 84 }}
                  placeholder="描述每次触发时希望 Telo 完成的具体任务..."
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  required
                />
              </div>

              <div className="form-grid-2">
                <div>
                  <label className="field-label" htmlFor="st-expert">
                    绑定执行助手（选填）
                  </label>
                  <select
                    id="st-expert"
                    className="field-select"
                    value={expertId}
                    onChange={(e) => setExpertId(e.target.value)}
                  >
                    <option value="">默认（Telo Bot 总管）</option>
                    {enabledBots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {b.shortTitle ? ` · ${b.shortTitle}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="st-model">
                    执行模型
                  </label>
                  <select
                    id="st-model"
                    className="field-select"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                  >
                    {allModels.length === 0 ? (
                      <option value={defaultModel || 'deepseek-flash'}>
                        {defaultModel || 'deepseek-flash'}
                      </option>
                    ) : (
                      allModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {projects.length > 0 && (
                <div>
                  <label className="field-label" htmlFor="st-proj">
                    关联项目目录（选填）
                  </label>
                  <select
                    id="st-proj"
                    className="field-select"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                  >
                    <option value="">不关联特定项目</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {knowledgeBases.length > 0 && (
                <div>
                  <label className="field-label">引用知识库（可多选）</label>
                  <div className="admin-member-chips">
                    {knowledgeBases.map((kb) => {
                      const checked = selectedKbIds.includes(kb.id);
                      return (
                        <label
                          key={kb.id}
                          className={`admin-member-chip ${checked ? 'selected' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedKbIds((prev) =>
                                checked ? prev.filter((x) => x !== kb.id) : [...prev, kb.id]
                              )
                            }
                          />
                          <span>{kb.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={saving || !name.trim() || !prompt.trim()}
              >
                {saving && <Loader2 size={13} className="spin" />}
                {editingTask ? '保存修改' : '创建任务'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
