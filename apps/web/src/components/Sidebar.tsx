import React, { useEffect, useRef, useState } from 'react';
import type {
  ProjectDTO,
  ProjectGroupDTO,
  SessionDTO,
  UserDTO,
  UserSettingsDTO
} from '@teachcub/shared';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  SquarePen,
  Trash2
} from 'lucide-react';
import { formatRelativeTime } from '../utils/format';
import type { NavRoute } from './NavRail';

export type { NavRoute };

interface SidebarProps {
  user: UserDTO;
  settings: UserSettingsDTO;
  route: NavRoute;
  sessions: SessionDTO[];
  activeSessionId: string | null;
  runningSessionId?: string | null;
  attentionSessionId?: string | null;
  groups: ProjectGroupDTO[];
  projects: ProjectDTO[];
  activeProjectId: string | null;
  onCollapse: () => void;
  onNavigate: (route: NavRoute) => void;
  onNewTask: () => void;
  onSelectSession: (session: SessionDTO) => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onTogglePinSession: (session: SessionDTO) => void;
  onToggleArchiveSession: (session: SessionDTO) => void;
  onMoveSessionToProject: (session: SessionDTO, projectId: string | null) => void;
  onOpenSessionFolder: (session: SessionDTO) => void;
  onDeleteSession: (session: SessionDTO) => void;
  onToggleGroup: (group: ProjectGroupDTO) => void;
  onRenameGroup: (groupId: string, name: string) => Promise<void>;
  onDeleteGroup: (group: ProjectGroupDTO) => void;
  onOpenCreateGroup: () => void;
  onOpenCreateProject: (defaultGroupId?: string | null) => void;
  onSelectProject: (project: ProjectDTO) => void;
  onNewSessionInProject: (project: ProjectDTO) => void;
  onTogglePinProject: (project: ProjectDTO) => void;
  onOpenProjectFolder: (project: ProjectDTO) => void;
  onEditProject: (project: ProjectDTO) => void;
  onDeleteProject: (project: ProjectDTO) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

type SessionRowScope = 'recent' | 'archived' | 'project';

type ContextMenuState =
  | { kind: 'session'; session: SessionDTO; scope: SessionRowScope; x: number; y: number }
  | { kind: 'project'; project: ProjectDTO; x: number; y: number }
  | null;

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  route,
  sessions,
  activeSessionId,
  runningSessionId = null,
  attentionSessionId = null,
  groups,
  projects,
  activeProjectId,
  onCollapse,
  onNewTask,
  onSelectSession,
  onRenameSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onMoveSessionToProject,
  onOpenSessionFolder,
  onDeleteSession,
  onToggleGroup,
  onRenameGroup,
  onDeleteGroup,
  onOpenCreateGroup,
  onOpenCreateProject,
  onSelectProject,
  onNewSessionInProject,
  onTogglePinProject,
  onOpenProjectFolder,
  onEditProject,
  onDeleteProject
}) => {
  const [editingSessionTarget, setEditingSessionTarget] = useState<{
    id: string;
    scope: SessionRowScope;
    originalTitle: string;
  } | null>(null);
  const [editingSessionTitle, setEditingSessionTitle] = useState('');
  const renameSessionInputRef = useRef<HTMLInputElement>(null);
  const renameSessionCommittedRef = useRef(false);
  const [editingGroupTarget, setEditingGroupTarget] = useState<{
    id: string;
    originalName: string;
  } | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const renameGroupInputRef = useRef<HTMLInputElement>(null);
  const renameGroupCommittedRef = useRef(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<ContextMenuState>(null);
  const [moveSubmenuOpen, setMoveSubmenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuCloseTimerRef = useRef<number | null>(null);

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('telo_left_sidebar_w'));
      if (Number.isFinite(saved) && saved >= 200 && saved <= 460) return saved;
    } catch {
      // ignore
    }
    return 256;
  });
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const sidebarDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!sidebarDragRef.current) return;
      const next = Math.min(460, Math.max(200, sidebarDragRef.current.startWidth + (e.clientX - sidebarDragRef.current.startX)));
      setSidebarWidth(next);
    };
    const onUp = () => {
      if (!sidebarDragRef.current) return;
      sidebarDragRef.current = null;
      setResizingSidebar(false);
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
      localStorage.setItem('telo_left_sidebar_w', String(sidebarWidth));
    } catch {
      // ignore
    }
  }, [sidebarWidth]);

  const clearSubmenuCloseTimer = () => {
    if (submenuCloseTimerRef.current !== null) {
      window.clearTimeout(submenuCloseTimerRef.current);
      submenuCloseTimerRef.current = null;
    }
  };

  const openMoveSubmenu = () => {
    clearSubmenuCloseTimer();
    setMoveSubmenuOpen(true);
  };

  const closeMoveSubmenuNow = () => {
    clearSubmenuCloseTimer();
    setMoveSubmenuOpen(false);
  };

  const scheduleCloseMoveSubmenu = () => {
    clearSubmenuCloseTimer();
    submenuCloseTimerRef.current = window.setTimeout(() => {
      submenuCloseTimerRef.current = null;
      setMoveSubmenuOpen(false);
    }, 140);
  };

  useEffect(() => {
    if (!menu) {
      clearSubmenuCloseTimer();
      setMoveSubmenuOpen(false);
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      clearSubmenuCloseTimer();
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [menu]);

  useEffect(() => {
    if (!editingSessionTarget) return;
    const raf = window.requestAnimationFrame(() => {
      const input = renameSessionInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editingSessionTarget?.id, editingSessionTarget?.scope]);

  useEffect(() => {
    if (!editingGroupTarget) return;
    const raf = window.requestAnimationFrame(() => {
      const input = renameGroupInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editingGroupTarget?.id]);

  const openMenuAt = (next: NonNullable<ContextMenuState>) => {
    const menuWidth = 186;
    const menuHeight = next.kind === 'session' ? 270 : 220;
    const x = Math.min(window.innerWidth - menuWidth - 12, Math.max(8, next.x));
    const y = Math.min(window.innerHeight - menuHeight - 12, Math.max(8, next.y));
    closeMoveSubmenuNow();
    setMenu({ ...next, x, y });
  };

  const startRenameSession = (s: SessionDTO, scope: SessionRowScope) => {
    renameSessionCommittedRef.current = false;
    setEditingSessionTarget({ id: s.id, scope, originalTitle: s.title });
    setEditingSessionTitle(s.title);
  };

  const cancelRenameSession = () => {
    renameSessionCommittedRef.current = true;
    setEditingSessionTarget(null);
  };

  const commitRenameSession = async () => {
    if (renameSessionCommittedRef.current) return;
    const target = editingSessionTarget;
    if (!target) return;
    renameSessionCommittedRef.current = true;
    const trimmed = editingSessionTitle.trim();
    setEditingSessionTarget(null);
    if (!trimmed || trimmed === target.originalTitle.trim()) return;
    await onRenameSession(target.id, trimmed);
  };

  const startRenameGroup = (g: ProjectGroupDTO) => {
    renameGroupCommittedRef.current = false;
    setEditingGroupTarget({ id: g.id, originalName: g.name });
    setEditingGroupName(g.name);
  };

  const cancelRenameGroup = () => {
    renameGroupCommittedRef.current = true;
    setEditingGroupTarget(null);
  };

  const commitRenameGroup = async () => {
    if (renameGroupCommittedRef.current) return;
    const target = editingGroupTarget;
    if (!target) return;
    renameGroupCommittedRef.current = true;
    const trimmed = editingGroupName.trim();
    setEditingGroupTarget(null);
    if (!trimmed || trimmed === target.originalName.trim()) return;
    await onRenameGroup(target.id, trimmed);
  };

  const activeSessions = sessions.filter((s) => !s.archived);
  const archivedSessions = sessions.filter((s) => Boolean(s.archived));

  const groupIds = new Set(groups.map((g) => g.id));
  const manualProjects = projects.filter((p) => !p.isBotWorkspace || p.id === activeProjectId);
  const ungroupedProjects = manualProjects.filter((p) => !p.groupId || !groupIds.has(p.groupId));

  const renderSessionRow = (s: SessionDTO, scope: SessionRowScope) => {
    const inProject = scope === 'project';
    const isActive = route === 'chat' && activeSessionId === s.id;
    const isEditing = editingSessionTarget?.id === s.id && editingSessionTarget.scope === scope;
    const rowKey = inProject ? `proj-${s.projectId}-${s.id}` : s.id;

    if (isEditing) {
      return (
        <div key={rowKey} className={`thread-item-wrap active ${inProject ? 'in-project' : ''}`}>
          <input
            ref={renameSessionInputRef}
            className="sidebar-inline-input"
            value={editingSessionTitle}
            onChange={(e) => setEditingSessionTitle(e.target.value)}
            onBlur={() => void commitRenameSession()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void commitRenameSession();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelRenameSession();
              }
            }}
          />
        </div>
      );
    }

    const isRunning = runningSessionId === s.id;
    const needsAttention = !isRunning && attentionSessionId === s.id;

    return (
      <div
        key={rowKey}
        className={`thread-item-wrap ${isActive ? 'active' : ''} ${s.pinned ? 'is-pinned' : ''} ${inProject ? 'in-project' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt({ kind: 'session', session: s, scope, x: e.clientX, y: e.clientY });
        }}
      >
        <button
          type="button"
          className="thread-item"
          onClick={() => onSelectSession(s)}
          title={s.projectName ? `${s.projectName} · ${s.title}` : s.title}
        >
          <span className="thread-item-title-row">
            {isRunning ? (
              <span className="session-status-dot running" title="执行中" aria-label="执行中" />
            ) : needsAttention ? (
              <span className="session-status-dot attention" title="待你处理" aria-label="待你处理" />
            ) : null}
            {s.pinned && <Pin size={11} className="sidebar-pin-mark" aria-label="已置顶" />}
            <span className="thread-item-title">{s.title || '未命名会话'}</span>
          </span>
          <span className="thread-item-tag">
            {!inProject && s.projectName && s.title !== s.projectName && !s.title.startsWith(s.projectName)
              ? s.projectName
              : formatRelativeTime(s.updatedAt)}
          </span>
        </button>
        <div className="thread-hover-actions">
          <button
            type="button"
            className="thread-mini-btn"
            title="更多操作（置顶 / 重命名 / 移动到项目 / 打开文件夹 / 归档 / 删除）"
            aria-label={`更多操作 ${s.title || '未命名会话'}`}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openMenuAt({ kind: 'session', session: s, scope, x: rect.right + 4, y: rect.top });
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </div>
    );
  };

  const renderProjectRow = (p: ProjectDTO) => {
    const isActive = route === 'chat' && activeProjectId === p.id;
    const projectSessions = activeSessions.filter((s) => s.projectId === p.id);
    const isExpanded = !collapsedProjects[p.id];
    const hasRunningChild = projectSessions.some((s) => s.id === runningSessionId);
    const hasAttentionChild = !hasRunningChild && projectSessions.some((s) => s.id === attentionSessionId);
    return (
      <div key={p.id} className="project-tree-node">
        <div
          className={`project-row-wrap ${isActive ? 'active' : ''} ${p.pinned ? 'is-pinned' : ''}`}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenuAt({ kind: 'project', project: p, x: e.clientX, y: e.clientY });
          }}
        >
          <button
            type="button"
            className="project-row"
            onClick={() => {
              if (projectSessions.length > 0 && isActive) {
                setCollapsedProjects((prev) => ({ ...prev, [p.id]: !prev[p.id] }));
              } else {
                if (collapsedProjects[p.id]) {
                  setCollapsedProjects((prev) => ({ ...prev, [p.id]: false }));
                }
                onSelectProject(p);
              }
            }}
            title={p.localPath ? `${p.name}\n本机目录：${p.localPath}` : p.description || p.name}
          >
            <span className="project-row-left">
              {isActive || (projectSessions.length > 0 && isExpanded) ? (
                <FolderOpen size={14} />
              ) : (
                <Folder size={14} />
              )}
              <span className="project-row-name">{p.name}</span>
              {p.pinned && <Pin size={10} className="sidebar-pin-mark" aria-label="已置顶" />}
              {!isExpanded && hasRunningChild && (
                <span className="session-status-dot running" title="项目内有运行中会话" />
              )}
              {!isExpanded && hasAttentionChild && (
                <span className="session-status-dot attention" title="项目内有待处理会话" />
              )}
            </span>
            <span className="project-file-count">{p.fileCount}</span>
          </button>
          <div className="project-row-actions">
            <button
              type="button"
              className="thread-mini-btn"
              title="在此项目新建对话"
              aria-label={`在 ${p.name} 新建对话`}
              onClick={(e) => {
                e.stopPropagation();
                setCollapsedProjects((prev) => ({ ...prev, [p.id]: false }));
                onNewSessionInProject(p);
              }}
            >
              <MessageSquarePlus size={13} />
            </button>
            <button
              type="button"
              className="thread-mini-btn"
              title="更多操作（置顶 / 打开文件夹 / 编辑 / 删除）"
              aria-label={`项目更多操作 ${p.name}`}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                openMenuAt({ kind: 'project', project: p, x: rect.right + 4, y: rect.top });
              }}
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        </div>
        {projectSessions.length > 0 && isExpanded && (
          <div className="project-sessions-list" aria-label={`${p.name} 下的对话`}>
            {projectSessions.map((s) => renderSessionRow(s, 'project'))}
          </div>
        )}
      </div>
    );
  };

  const submenuLeft =
    menu && menu.x + 186 + 206 > window.innerWidth ? Math.max(8, menu.x - 204) : (menu?.x ?? 0) + 184;

  return (
    <aside
      className={`sidebar ${resizingSidebar ? 'resizing' : ''}`}
      style={{ width: sidebarWidth, flexBasis: sidebarWidth }}
      aria-label="会话与工作区侧边栏"
    >
      <div className="telo-sub-header">
        <div>
          <h2>会话</h2>
          <div className="telo-space-pill">
            <span className="telo-online-dot" />
            <span>{user.displayName || user.username} 的 Telo</span>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          title="折叠会话栏 (Ctrl+B)"
          aria-label="折叠侧边栏"
          onClick={onCollapse}
        >
          <PanelLeftClose size={16} />
        </button>
      </div>

      <nav className="sidebar-primary-nav" aria-label="会话快捷操作">
        <button
          type="button"
          className={`sidebar-primary-item ${route === 'chat' && !activeSessionId ? 'active' : ''}`}
          onClick={onNewTask}
        >
          <span className="sidebar-primary-item-left">
            <SquarePen size={15} />
            <span>新建任务</span>
          </span>
        </button>
      </nav>

      <div className="sidebar-body">
        {/* Recent Sessions */}
        <section className="sidebar-section">
          <div className="sidebar-section-head">
            <span className="sidebar-section-label">最近会话</span>
          </div>

          {activeSessions.length === 0 ? (
            <div className="sidebar-empty-hint">暂无会话，点击上方「新建任务」开始</div>
          ) : (
            activeSessions.map((s) => renderSessionRow(s, 'recent'))
          )}

          {archivedSessions.length > 0 && (
            <div className="sidebar-archived-wrap">
              <button
                type="button"
                className="sidebar-archived-toggle"
                onClick={() => setArchivedOpen((v) => !v)}
              >
                {archivedOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <Archive size={12} />
                <span>已归档 ({archivedSessions.length})</span>
              </button>
              {archivedOpen && (
                <div className="sidebar-archived-list">
                  {archivedSessions.map((s) => renderSessionRow(s, 'archived'))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Projects & Custom Groups */}
        <section className="sidebar-section">
          <div className="sidebar-section-head">
            <span className="sidebar-section-label">项目</span>
            <div className="sidebar-head-actions">
              <button
                type="button"
                className="sidebar-mini-action"
                onClick={onOpenCreateGroup}
                title="新建自定义项目分组"
              >
                <Plus size={11} />
                分组
              </button>
              <button
                type="button"
                className="sidebar-mini-action"
                onClick={() => onOpenCreateProject(null)}
                title="新建项目目录"
              >
                <FolderPlus size={11} />
                新建项目
              </button>
            </div>
          </div>

          {groups.length === 0 && manualProjects.length === 0 && (
            <div className="sidebar-empty-hint">暂无项目，可按课程或课题新建目录</div>
          )}

          {groups.map((g) => {
            const groupProjects = manualProjects.filter((p) => p.groupId === g.id);
            const isEditingGroup = editingGroupTarget?.id === g.id;

            return (
              <div key={g.id} className={`proj-group ${g.collapsed ? 'collapsed' : ''}`}>
                <div className="proj-group-header">
                  {isEditingGroup ? (
                    <input
                      ref={renameGroupInputRef}
                      className="sidebar-inline-input"
                      value={editingGroupName}
                      onChange={(e) => setEditingGroupName(e.target.value)}
                      onBlur={() => void commitRenameGroup()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void commitRenameGroup();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelRenameGroup();
                        }
                      }}
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        className="proj-group-toggle"
                        onClick={() => onToggleGroup(g)}
                      >
                        <span className="proj-group-chev">
                          <ChevronDown size={13} />
                        </span>
                        <span className="proj-group-name">{g.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--ds-text-faint)' }}>
                          ({groupProjects.length})
                        </span>
                      </button>
                      <div className="proj-group-actions">
                        <button
                          type="button"
                          className="thread-mini-btn"
                          title="在此分组新建项目"
                          onClick={() => onOpenCreateProject(g.id)}
                        >
                          <Plus size={12} />
                        </button>
                        <button
                          type="button"
                          className="thread-mini-btn"
                          title="重命名分组"
                          onClick={() => startRenameGroup(g)}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          className="thread-mini-btn danger"
                          title="删除分组"
                          onClick={() => onDeleteGroup(g)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {!g.collapsed && (
                  <div className="proj-group-items">
                    {groupProjects.length === 0 ? (
                      <div className="sidebar-empty-hint" style={{ padding: '4px 10px' }}>
                        空分组
                      </div>
                    ) : (
                      groupProjects.map(renderProjectRow)
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {ungroupedProjects.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {groups.length > 0 && (
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--ds-text-faint)',
                    padding: '4px 10px 2px'
                  }}
                >
                  未分组项目
                </div>
              )}
              {ungroupedProjects.map(renderProjectRow)}
            </div>
          )}
        </section>
      </div>

      {/* Floating Context Menu for Sessions & Projects */}
      {menu && (
        <div
          ref={menuRef}
          className="sb-ctx-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
        >
          {menu.kind === 'session' ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onMouseEnter={closeMoveSubmenuNow}
                onClick={() => {
                  onTogglePinSession(menu.session);
                  setMenu(null);
                }}
              >
                {menu.session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                <span>{menu.session.pinned ? '取消置顶' : '置顶'}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onMouseEnter={closeMoveSubmenuNow}
                onClick={() => {
                  startRenameSession(menu.session, menu.scope);
                  setMenu(null);
                }}
              >
                <Pencil size={14} />
                <span>重命名</span>
              </button>
              <div
                className="sb-ctx-sub-trigger-wrap"
                onMouseEnter={openMoveSubmenu}
                onMouseLeave={scheduleCloseMoveSubmenu}
              >
                <button
                  type="button"
                  role="menuitem"
                  className={`sb-ctx-item has-sub ${moveSubmenuOpen ? 'active' : ''}`}
                  onClick={() => (moveSubmenuOpen ? closeMoveSubmenuNow() : openMoveSubmenu())}
                >
                  <FolderInput size={14} />
                  <span>移动到项目</span>
                  <ChevronRight size={13} className="sb-ctx-sub-arrow" />
                </button>
                {moveSubmenuOpen && (
                  <div
                    className="sb-ctx-menu sb-ctx-submenu"
                    role="menu"
                    onMouseEnter={openMoveSubmenu}
                    onMouseLeave={scheduleCloseMoveSubmenu}
                    style={{
                      left: submenuLeft,
                      top: Math.min(window.innerHeight - 280, Math.max(8, menu.y + 40))
                    }}
                  >
                    {manualProjects.map((proj) => {
                      const isCurrent = menu.session.projectId === proj.id;
                      return (
                        <button
                          key={proj.id}
                          type="button"
                          role="menuitem"
                          className={`sb-ctx-item ${isCurrent ? 'selected' : ''}`}
                          onClick={() => {
                            onMoveSessionToProject(menu.session, proj.id);
                            setMenu(null);
                          }}
                        >
                          <Folder size={13} />
                          <span className="sb-ctx-truncate">{proj.name}</span>
                        </button>
                      );
                    })}
                    {menu.session.projectId && (
                      <button
                        type="button"
                        role="menuitem"
                        className="sb-ctx-item"
                        onClick={() => {
                          onMoveSessionToProject(menu.session, null);
                          setMenu(null);
                        }}
                      >
                        <FolderOpen size={13} />
                        <span>设为独立对话</span>
                      </button>
                    )}
                    <div className="sb-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="sb-ctx-item"
                      onClick={() => {
                        setMenu(null);
                        onOpenCreateProject(null);
                      }}
                    >
                      <FolderPlus size={13} />
                      <span>新建项目</span>
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onMouseEnter={closeMoveSubmenuNow}
                onClick={() => {
                  onOpenSessionFolder(menu.session);
                  setMenu(null);
                }}
              >
                <FolderOpen size={14} />
                <span>打开文件夹</span>
              </button>
              <div className="sb-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onMouseEnter={closeMoveSubmenuNow}
                onClick={() => {
                  onToggleArchiveSession(menu.session);
                  setMenu(null);
                }}
              >
                {menu.session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                <span>{menu.session.archived ? '取消归档' : '归档'}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item danger"
                onMouseEnter={closeMoveSubmenuNow}
                onClick={() => {
                  onDeleteSession(menu.session);
                  setMenu(null);
                }}
              >
                <Trash2 size={14} />
                <span>删除任务</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onClick={() => {
                  onNewSessionInProject(menu.project);
                  setMenu(null);
                }}
              >
                <MessageSquarePlus size={14} />
                <span>新建对话</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onClick={() => {
                  onTogglePinProject(menu.project);
                  setMenu(null);
                }}
              >
                {menu.project.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                <span>{menu.project.pinned ? '取消置顶' : '置顶'}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onClick={() => {
                  onOpenProjectFolder(menu.project);
                  setMenu(null);
                }}
              >
                <FolderOpen size={14} />
                <span>打开文件夹</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                onClick={() => {
                  onEditProject(menu.project);
                  setMenu(null);
                }}
              >
                <Pencil size={14} />
                <span>编辑项目</span>
              </button>
              <div className="sb-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item danger"
                onClick={() => {
                  onDeleteProject(menu.project);
                  setMenu(null);
                }}
              >
                <Trash2 size={14} />
                <span>删除项目</span>
              </button>
            </>
          )}
        </div>
      )}
      <div
        className="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整左侧边栏宽度"
        title="拖拽调整宽度，双击恢复默认"
        onMouseDown={(e) => {
          e.preventDefault();
          sidebarDragRef.current = { startX: e.clientX, startWidth: sidebarWidth };
          setResizingSidebar(true);
          document.body.classList.add('is-col-resizing');
          document.body.style.cursor = 'col-resize';
          document.body.style.userSelect = 'none';
        }}
        onDoubleClick={() => setSidebarWidth(256)}
      />
    </aside>
  );
};
