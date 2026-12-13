import React, { useEffect, useMemo, useState } from 'react';
import type {
  BotDTO,
  ChatChannelDTO,
  ExpertDTO,
  KnowledgeBaseDTO,
  ProjectDTO,
  ProjectGroupDTO,
  ScheduledTaskDTO,
  SessionDTO,
  WikiPageDTO
} from '@teachcub/shared';
import {
  BookOpen,
  Bot,
  Clock,
  FileText,
  Folder,
  FolderPlus,
  MessageCircle,
  MessageSquare,
  Search,
  Settings,
  SquarePen,
  Users,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { formatRelativeTime } from '../utils/format';

interface SearchModalProps {
  open: boolean;
  channels?: ChatChannelDTO[];
  bots?: BotDTO[];
  sessions: SessionDTO[];
  projects: ProjectDTO[];
  groups: ProjectGroupDTO[];
  experts: ExpertDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  wikiPages?: WikiPageDTO[];
  onClose: () => void;
  onSelectChannel?: (channel: ChatChannelDTO) => void;
  onOpenBotDm?: (bot: BotDTO) => void;
  onSelectSession: (session: SessionDTO) => void;
  onSelectProject: (project: ProjectDTO) => void;
  onUseExpert: (expert: ExpertDTO) => void;
  onOpenKb: (kb: KnowledgeBaseDTO) => void;
  onOpenWikiPage?: (page: WikiPageDTO) => void;
  onOpenScheduledTasks?: () => void;
  onNewTask: () => void;
  onOpenCreateProject: () => void;
  onOpenSettings: () => void;
}

type SearchItem =
  | { kind: 'channel'; id: string; title: string; meta: string; channel: ChatChannelDTO }
  | { kind: 'bot'; id: string; title: string; meta: string; bot: BotDTO }
  | { kind: 'session'; id: string; title: string; meta: string; session: SessionDTO }
  | { kind: 'project'; id: string; title: string; meta: string; project: ProjectDTO }
  | { kind: 'wiki'; id: string; title: string; meta: string; page: WikiPageDTO }
  | { kind: 'scheduled'; id: string; title: string; meta: string; task: ScheduledTaskDTO }
  | { kind: 'expert'; id: string; title: string; meta: string; expert: ExpertDTO }
  | { kind: 'kb'; id: string; title: string; meta: string; kb: KnowledgeBaseDTO }
  | { kind: 'action'; id: string; title: string; meta: string; run: () => void };

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  channels = [],
  bots = [],
  sessions,
  projects,
  groups,
  experts,
  knowledgeBases,
  wikiPages = [],
  onClose,
  onSelectChannel,
  onOpenBotDm,
  onSelectSession,
  onSelectProject,
  onUseExpert,
  onOpenKb,
  onOpenWikiPage,
  onOpenScheduledTasks,
  onNewTask,
  onOpenCreateProject,
  onOpenSettings
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTaskDTO[]>([]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      void api
        .listScheduledTasks()
        .then((res) => setScheduledTasks(res.tasks || []))
        .catch(() => {});
    }
  }, [open]);

  const groupNameMap = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  const results = useMemo<{
    channelItems: SearchItem[];
    botItems: SearchItem[];
    sessionItems: SearchItem[];
    projectItems: SearchItem[];
    wikiItems: SearchItem[];
    scheduledItems: SearchItem[];
    expertItems: SearchItem[];
    kbItems: SearchItem[];
    actionItems: SearchItem[];
    flat: SearchItem[];
  }>(() => {
    const q = query.trim().toLowerCase();

    const channelItems: SearchItem[] = channels
      .filter((c) => {
        if (!q) return false;
        return (
          c.name.toLowerCase().includes(q) ||
          (c.description || '').toLowerCase().includes(q) ||
          (c.lastMessagePreview || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 5)
      .map((c) => ({
        kind: 'channel',
        id: `channel-${c.id}`,
        title: c.name,
        meta: `${c.kind === 'group' ? '协作群' : '私信'} · ${formatRelativeTime(c.lastMessageAt)}`,
        channel: c
      }));

    const botItems: SearchItem[] = bots
      .filter((b) => {
        if (!q) return false;
        return (
          b.name.toLowerCase().includes(q) ||
          b.shortTitle.toLowerCase().includes(q) ||
          (b.duty || '').toLowerCase().includes(q) ||
          b.slug.toLowerCase().includes(q)
        );
      })
      .slice(0, 5)
      .map((b) => ({
        kind: 'bot',
        id: `bot-${b.id}`,
        title: b.name,
        meta: `${b.shortTitle || '专职助手'} · 发起私信`,
        bot: b
      }));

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

    const wikiItems: SearchItem[] = wikiPages
      .filter((w) => {
        if (!q) return false;
        return (
          w.title.toLowerCase().includes(q) ||
          (w.summary || '').toLowerCase().includes(q) ||
          (w.content || '').toLowerCase().includes(q) ||
          (w.tags || []).some((t) => t.toLowerCase().includes(q))
        );
      })
      .slice(0, 5)
      .map((w) => ({
        kind: 'wiki',
        id: `wiki-${w.id}`,
        title: w.title,
        meta: `${w.botName ? `${w.botName} 记忆` : '个人记忆'} · ${formatRelativeTime(w.updatedAt)}`,
        page: w
      }));

    const scheduledItems: SearchItem[] = scheduledTasks
      .filter((t) => {
        if (!q) return false;
        return (
          t.name.toLowerCase().includes(q) ||
          (t.prompt || '').toLowerCase().includes(q) ||
          (t.scheduleLabel || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 5)
      .map((t) => ({
        kind: 'scheduled',
        id: `scheduled-${t.id}`,
        title: t.name,
        meta: `${t.enabled ? '已启用' : '已暂停'} · ${t.scheduleLabel || t.cronExpr}`,
        task: t
      }));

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
      channelItems,
      botItems,
      sessionItems,
      projectItems,
      wikiItems,
      scheduledItems,
      expertItems,
      kbItems,
      actionItems,
      flat: [
        ...channelItems,
        ...botItems,
        ...sessionItems,
        ...projectItems,
        ...wikiItems,
        ...scheduledItems,
        ...expertItems,
        ...kbItems,
        ...actionItems
      ]
    };
  }, [
    query,
    channels,
    bots,
    sessions,
    projects,
    wikiPages,
    scheduledTasks,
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
    if (item.kind === 'channel') {
      onSelectChannel?.(item.channel);
    } else if (item.kind === 'bot') {
      onOpenBotDm?.(item.bot);
    } else if (item.kind === 'session') {
      onSelectSession(item.session);
    } else if (item.kind === 'project') {
      onSelectProject(item.project);
    } else if (item.kind === 'wiki') {
      onOpenWikiPage?.(item.page);
    } else if (item.kind === 'scheduled') {
      onOpenScheduledTasks?.();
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
      item.kind === 'channel' ? (
        <MessageCircle size={14} color="var(--brand)" />
      ) : item.kind === 'bot' ? (
        <Bot size={14} color="var(--brand)" />
      ) : item.kind === 'session' ? (
        <MessageSquare size={14} color="var(--ds-text-muted)" />
      ) : item.kind === 'project' ? (
        <Folder size={14} color="var(--brand)" />
      ) : item.kind === 'wiki' ? (
        <FileText size={14} color="var(--ds-info, #3b82f6)" />
      ) : item.kind === 'scheduled' ? (
        <Clock size={14} color="var(--ds-warning, #d97706)" />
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
            placeholder="搜索频道、助手、会话、项目、个人记忆、知识库或定时任务..."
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
              未找到与「{query}」匹配的频道、助手、会话、项目或记忆
            </div>
          ) : (
            <>
              {results.channelItems.length > 0 && (
                <>
                  <div className="search-group-label">消息频道</div>
                  {results.channelItems.map(renderItem)}
                </>
              )}
              {results.botItems.length > 0 && (
                <>
                  <div className="search-group-label">专职助手</div>
                  {results.botItems.map(renderItem)}
                </>
              )}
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
              {results.wikiItems.length > 0 && (
                <>
                  <div className="search-group-label">个人记忆（Wiki）</div>
                  {results.wikiItems.map(renderItem)}
                </>
              )}
              {results.scheduledItems.length > 0 && (
                <>
                  <div className="search-group-label">定时任务</div>
                  {results.scheduledItems.map(renderItem)}
                </>
              )}
              {results.expertItems.length > 0 && (
                <>
                  <div className="search-group-label">专家角色</div>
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
