import React, { useEffect, useMemo, useState } from 'react';
import type {
  ExpertDTO,
  KnowledgeBaseDTO,
  ProjectDTO,
  ProjectGroupDTO,
  SessionDTO
} from '@teachcub/shared';
import {
  BookOpen,
  Folder,
  FolderPlus,
  MessageSquare,
  Search,
  Settings,
  SquarePen,
  Users,
  X
} from 'lucide-react';
import { formatRelativeTime } from '../utils/format';

interface SearchModalProps {
  open: boolean;
  sessions: SessionDTO[];
  projects: ProjectDTO[];
  groups: ProjectGroupDTO[];
  experts: ExpertDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  onClose: () => void;
  onSelectSession: (session: SessionDTO) => void;
  onSelectProject: (project: ProjectDTO) => void;
  onUseExpert: (expert: ExpertDTO) => void;
  onOpenKb: (kb: KnowledgeBaseDTO) => void;
  onNewTask: () => void;
  onOpenCreateProject: () => void;
  onOpenSettings: () => void;
}

type SearchItem =
  | { kind: 'session'; id: string; title: string; meta: string; session: SessionDTO }
  | { kind: 'project'; id: string; title: string; meta: string; project: ProjectDTO }
  | { kind: 'expert'; id: string; title: string; meta: string; expert: ExpertDTO }
  | { kind: 'kb'; id: string; title: string; meta: string; kb: KnowledgeBaseDTO }
  | { kind: 'action'; id: string; title: string; meta: string; run: () => void };

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  sessions,
  projects,
  groups,
  experts,
  knowledgeBases,
  onClose,
  onSelectSession,
  onSelectProject,
  onUseExpert,
  onOpenKb,
  onNewTask,
  onOpenCreateProject,
  onOpenSettings
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const groupNameMap = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  const results = useMemo<{
    sessionItems: SearchItem[];
    projectItems: SearchItem[];
    expertItems: SearchItem[];
    kbItems: SearchItem[];
    actionItems: SearchItem[];
    flat: SearchItem[];
  }>(() => {
    const q = query.trim().toLowerCase();

    const sessionItems: SearchItem[] = sessions
      .filter((s) => {
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          (s.projectName || '').toLowerCase().includes(q) ||
          s.model.toLowerCase().includes(q)
        );
      })
      .slice(0, 6)
      .map((s) => ({
        kind: 'session',
        id: `session-${s.id}`,
        title: s.title || '未命名会话',
        meta: s.projectName
          ? `${s.projectName} · ${formatRelativeTime(s.updatedAt)}`
          : formatRelativeTime(s.updatedAt),
        session: s
      }));

    const projectItems: SearchItem[] = projects
      .filter((p) => {
        if (!q) return true;
        const gName = p.groupId ? groupNameMap.get(p.groupId) || '' : '';
        return (
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          gName.toLowerCase().includes(q)
        );
      })
      .slice(0, 6)
      .map((p) => {
        const gName = p.groupId ? groupNameMap.get(p.groupId) : null;
        return {
          kind: 'project',
          id: `project-${p.id}`,
          title: p.name,
          meta: gName ? `${gName} · ${p.fileCount} 文件` : `${p.fileCount} 文件`,
          project: p
        };
      });

    const expertItems: SearchItem[] = experts
      .filter((e) => {
        if (!q) return false;
        return (
          e.name.toLowerCase().includes(q) ||
          e.domain.toLowerCase().includes(q) ||
          e.summary.toLowerCase().includes(q)
        );
      })
      .slice(0, 5)
      .map((e) => ({
        kind: 'expert',
        id: `expert-${e.id}`,
        title: e.name,
        meta: `${e.domain} · 使用角色`,
        expert: e
      }));

    const kbItems: SearchItem[] = knowledgeBases
      .filter((k) => {
        if (!q) return false;
        return (
          k.name.toLowerCase().includes(q) ||
          (k.description || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 5)
      .map((k) => ({
        kind: 'kb',
        id: `kb-${k.id}`,
        title: k.name,
        meta: `${k.scope === 'shared' ? '共享' : '个人'} · ${k.fileCount} 文件`,
        kb: k
      }));

    const baseActions: SearchItem[] = [
      { kind: 'action', id: 'act-new-chat', title: '新建独立对话', meta: '快捷操作', run: onNewTask },
      {
        kind: 'action',
        id: 'act-new-proj',
        title: '新建项目目录',
        meta: '快捷操作',
        run: onOpenCreateProject
      },
      {
        kind: 'action',
        id: 'act-settings',
        title: '打开工作台设置',
        meta: '快捷操作',
        run: onOpenSettings
      }
    ];
    const actionItems = q
      ? baseActions.filter((a) => a.title.toLowerCase().includes(q))
      : baseActions;

    return {
      sessionItems,
      projectItems,
      expertItems,
      kbItems,
      actionItems,
      flat: [...sessionItems, ...projectItems, ...expertItems, ...kbItems, ...actionItems]
    };
  }, [
    query,
    sessions,
    projects,
    experts,
    knowledgeBases,
    groupNameMap,
    onNewTask,
    onOpenCreateProject,
    onOpenSettings
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.flat.length]);

  const executeItem = (item: SearchItem) => {
    onClose();
    if (item.kind === 'session') {
      onSelectSession(item.session);
    } else if (item.kind === 'project') {
      onSelectProject(item.project);
    } else if (item.kind === 'expert') {
      onUseExpert(item.expert);
    } else if (item.kind === 'kb') {
      onOpenKb(item.kb);
    } else {
      item.run();
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown' && results.flat.length > 0) {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % results.flat.length);
      } else if (e.key === 'ArrowUp' && results.flat.length > 0) {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + results.flat.length) % results.flat.length);
      } else if (e.key === 'Enter' && results.flat.length > 0) {
        e.preventDefault();
        const target = results.flat[activeIndex] ?? results.flat[0];
        if (target) executeItem(target);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, results.flat, activeIndex, onClose]);

  if (!open) return null;

  let runningIdx = 0;

  const renderItem = (item: SearchItem) => {
    const idx = runningIdx++;
    const icon =
      item.kind === 'session' ? (
        <MessageSquare size={14} color="var(--ds-text-muted)" />
      ) : item.kind === 'project' ? (
        <Folder size={14} color="var(--brand)" />
      ) : item.kind === 'expert' ? (
        <Users size={14} color="var(--brand)" />
      ) : item.kind === 'kb' ? (
        <BookOpen size={14} color="var(--ds-success)" />
      ) : item.id === 'act-new-chat' ? (
        <SquarePen size={14} color="var(--ds-text-muted)" />
      ) : item.id === 'act-new-proj' ? (
        <FolderPlus size={14} color="var(--ds-text-muted)" />
      ) : (
        <Settings size={14} color="var(--ds-text-muted)" />
      );

    return (
      <button
        key={item.id}
        type="button"
        className={`search-result-item ${idx === activeIndex ? 'active' : ''}`}
        onMouseEnter={() => setActiveIndex(idx)}
        onClick={() => executeItem(item)}
      >
        <span className="search-result-left">
          {icon}
          <span className="search-result-title">{item.title}</span>
        </span>
        <span className="search-result-meta">{item.meta}</span>
      </button>
    );
  };

  return (
    <div className="modal-backdrop top-aligned" onMouseDown={onClose}>
      <div className="search-box" onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-input-row">
          <Search size={16} color="var(--ds-text-muted)" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索会话、项目、专家·助手或知识库..."
            autoFocus
          />
          <span className="kbd-pill">Esc</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭搜索">
            <X size={15} />
          </button>
        </div>

        <div className="search-results">
          {results.flat.length === 0 ? (
            <div style={{ padding: '26px 12px', textAlign: 'center', fontSize: 13, color: 'var(--ds-text-muted)' }}>
              未找到与「{query}」匹配的会话或项目
            </div>
          ) : (
            <>
              {results.sessionItems.length > 0 && (
                <>
                  <div className="search-group-label">最近会话</div>
                  {results.sessionItems.map(renderItem)}
                </>
              )}
              {results.projectItems.length > 0 && (
                <>
                  <div className="search-group-label">项目</div>
                  {results.projectItems.map(renderItem)}
                </>
              )}
              {results.expertItems.length > 0 && (
                <>
                  <div className="search-group-label">专家·助手</div>
                  {results.expertItems.map(renderItem)}
                </>
              )}
              {results.kbItems.length > 0 && (
                <>
                  <div className="search-group-label">知识库</div>
                  {results.kbItems.map(renderItem)}
                </>
              )}
              {results.actionItems.length > 0 && (
                <>
                  <div className="search-group-label">快捷操作</div>
                  {results.actionItems.map(renderItem)}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
