import React, { useEffect, useMemo, useState } from 'react';
import {
  BOT_AVATAR_ACCESSORIES,
  BOT_AVATAR_EXPRESSIONS,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PROPS,
  BOT_AVATAR_SHAPES,
  paletteToAvatarStyle,
  resolveBotAvatarConfig,
  synthesizeBotAvatarFromText,
  type AgentRunDTO,
  type BotAvatarConfig,
  type BotDTO,
  type BotNoteDTO,
  type BotNoteKind,
  type BotTeamDTO,
  type KnowledgeBaseDTO,
  type ModelProviderDTO,
  type ProjectDTO,
  type SkillDTO,
  type ThinkingLevel,
  type ToolCatalogItemDTO,
  type UserDTO,
  type WikiPageDTO
} from '@teachcub/shared';
import {
  Activity,
  BookOpen,
  Check,
  ChevronRight,
  Clock,
  FolderOpen,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Store,
  Trash2,
  UserPlus,
  Users,
  Wrench,
  X,
  Zap
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { getDesktopInfo, isDesktopApp } from '../utils/desktop';
import { BotAvatar } from './BotAvatar';
import { formatRelativeTime, getRoleLabel } from '../utils/format';

interface MembersViewProps {
  user: UserDTO;
  bots: BotDTO[];
  teams: BotTeamDTO[];
  toolCatalog: ToolCatalogItemDTO[];
  runs: AgentRunDTO[];
  skills: SkillDTO[];
  providers: ModelProviderDTO[];
  projects: ProjectDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  onRefreshBots: () => Promise<void>;
  onOpenBotDm: (bot: BotDTO) => Promise<void>;
  onOpenBotWorkspace?: (projectId: string) => void;
  onOpenWikiPage?: (pageId: string) => void;
  onCreateTeamGroup: (team: BotTeamDTO, prompt?: string) => Promise<void>;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

type SubView = 'now' | 'market' | 'create' | 'bot-detail';

const AvatarDressUpPanel: React.FC<{
  value: BotAvatarConfig;
  onChange: (next: BotAvatarConfig) => void;
  onAutoMatch?: () => void;
}> = ({ value, onChange, onAutoMatch }) => (
  <div className="telo-avatar-dressup">
    <div className="telo-dressup-row">
      <span className="telo-dressup-label">体型</span>
      <div className="telo-dressup-chips">
        {BOT_AVATAR_SHAPES.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`telo-dressup-chip ${value.shape === s.id ? 'active' : ''}`}
            onClick={() => onChange({ ...value, shape: s.id })}
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
    <div className="telo-dressup-row">
      <span className="telo-dressup-label">套色</span>
      <div className="telo-dressup-chips">
        {BOT_AVATAR_PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`telo-dressup-chip ${value.palette === p.id ? 'active' : ''}`}
            onClick={() => onChange({ ...value, palette: p.id })}
          >
            <span className="telo-dressup-swatch" style={{ background: p.id === 'brand' ? p.accent : p.fur }} />
            {p.label}
          </button>
        ))}
      </div>
    </div>
    <div className="telo-dressup-row">
      <span className="telo-dressup-label">眼神</span>
      <div className="telo-dressup-chips">
        {BOT_AVATAR_EXPRESSIONS.map((e) => (
          <button
            key={e.id}
            type="button"
            className={`telo-dressup-chip ${value.expr === e.id ? 'active' : ''}`}
            onClick={() => onChange({ ...value, expr: e.id })}
          >
            {e.label}
          </button>
        ))}
      </div>
    </div>
    <div className="telo-dressup-row">
      <span className="telo-dressup-label">头饰</span>
      <div className="telo-dressup-chips">
        {BOT_AVATAR_ACCESSORIES.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`telo-dressup-chip ${value.acc === a.id ? 'active' : ''}`}
            onClick={() => onChange({ ...value, acc: a.id })}
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>
    <div className="telo-dressup-row">
      <span className="telo-dressup-label">道具</span>
      <div className="telo-dressup-chips">
        {BOT_AVATAR_PROPS.map((pr) => (
          <button
            key={pr.id}
            type="button"
            className={`telo-dressup-chip ${value.prop === pr.id ? 'active' : ''}`}
            onClick={() => onChange({ ...value, prop: pr.id })}
          >
            {pr.label}
          </button>
        ))}
      </div>
    </div>
    {onAutoMatch && (
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn xs ghost" onClick={onAutoMatch}>
          <Sparkles size={12} /> 按职责自动匹配形象
        </button>
      </div>
    )}
  </div>
);

const QUICK_CREATE_EXAMPLES = [
  '帮我建一个「高数助教」，负责微积分概念拆解、习题思路启发与随堂测验，绝不代写作业。',
  '帮我建一个「实验室安全员」，负责核对实验课安全规范、隐患自查清单和应急预案起草。',
  '帮我建一个「经费报销顾问」，根据学校财务制度审核差旅与科研经费报销单据缺项。'
];

function formatRunEventLabel(ev: string): string {
  if (ev.startsWith('已委派：')) return ev;
  if (ev.startsWith('delegated:')) return `已委派：${ev.slice('delegated:'.length)}`;
  if (ev === 'auto_validator:check_plan') return '自动质检：人培规范';
  if (ev === 'auto_validator:lesson_check') return '自动质检：教案结构';
  if (ev === 'auto_validator:deck_check') return '自动质检：课件质量';
  if (ev === 'auto_validator:review_check') return '自动质检：评审规范';
  if (ev.startsWith('auto_validator:')) return '已自动质检';
  if (ev === 'context_auto_compacted') return '自动压缩上下文';
  if (ev === 'timeout_guard_triggered') return '触发超时保护';
  if (ev === 'max_turns_guard_triggered') return '触发步数上限';
  if (ev === 'token_budget_guard_triggered') return '触发用量保护';
  if (ev.startsWith('loop_breaker:')) return '防循环自动熔断';
  return ev;
}

export const MembersView: React.FC<MembersViewProps> = ({
  user,
  bots,
  teams,
  toolCatalog,
  runs,
  skills,
  providers,
  projects,
  knowledgeBases,
  onRefreshBots,
  onOpenBotDm,
  onOpenBotWorkspace,
  onOpenWikiPage,
  onCreateTeamGroup,
  onNotify
}) => {
  const [subView, setSubView] = useState<SubView>('market');
  const [marketTab, setMarketTab] = useState<'teams' | 'single'>('teams');
  const [railSearch, setRailSearch] = useState('');
  const [marketSearch, setMarketSearch] = useState('');
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [detailTeam, setDetailTeam] = useState<BotTeamDTO | null>(null);
  const [installingTeamSlug, setInstallingTeamSlug] = useState<string | null>(null);
  const [spaceMembers, setSpaceMembers] = useState<
    Array<{ id: string; username: string; displayName: string; role: string; isSelf: boolean }>
  >([]);
  // Personal edition hides multi-member space concepts (creditSource / visibility / human members)
  // until connected to a remote campus/team server.
  const [isTeamSpaceMode, setIsTeamSpaceMode] = useState(false);

  useEffect(() => {
    if (!isDesktopApp()) return;
    let cancelled = false;
    void getDesktopInfo()
      .then((info) => {
        if (!cancelled && info?.mode === 'remote') {
          setIsTeamSpaceMode(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Quick-create state
  const [quickPrompt, setQuickPrompt] = useState('');
  const [creatingQuick, setCreatingQuick] = useState(false);
  const [quickCustomAvatar, setQuickCustomAvatar] = useState<BotAvatarConfig | null>(null);
  const [quickDressUpOpen, setQuickDressUpOpen] = useState(false);

  // Bot detail editor state
  const [draft, setDraft] = useState<BotDTO | null>(null);
  const [savingBot, setSavingBot] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [dressUpOpen, setDressUpOpen] = useState(false);
  const [botExperiences, setBotExperiences] = useState<WikiPageDTO[]>([]);
  const [newExpTitle, setNewExpTitle] = useState('');
  const [newExpContent, setNewExpContent] = useState('');
  const [addingExp, setAddingExp] = useState(false);
  const [botNotes, setBotNotes] = useState<BotNoteDTO[]>([]);
  const [newNoteKind, setNewNoteKind] = useState<BotNoteKind>('rule');
  const [newNoteContent, setNewNoteContent] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  useEffect(() => {
    if (!draft?.id) {
      setBotExperiences([]);
      setBotNotes([]);
      return;
    }
    let cancelled = false;
    void api
      .listWikiPages(draft.id)
      .then((res) => {
        if (!cancelled) setBotExperiences(res.pages || []);
      })
      .catch(() => {
        if (!cancelled) setBotExperiences([]);
      });
    void api
      .listBotNotes(draft.id)
      .then((res) => {
        if (!cancelled) setBotNotes(res.notes || []);
      })
      .catch(() => {
        if (!cancelled) setBotNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [draft?.id]);

  const quickAutoMatched = useMemo(
    () => synthesizeBotAvatarFromText(quickPrompt || '专属助手'),
    [quickPrompt]
  );
  const quickPreviewAvatar = quickCustomAvatar || quickAutoMatched.avatarConfig;

  const botConfigByIdOrName = useMemo(() => {
    const map = new Map<string, BotAvatarConfig>();
    for (const b of bots) {
      if (b.avatarConfig) {
        map.set(b.id, b.avatarConfig);
        map.set(b.name, b.avatarConfig);
      }
    }
    return map;
  }, [bots]);

  // Runs refresh
  const [refreshingRuns, setRefreshingRuns] = useState(false);

  useEffect(() => {
    if (!isTeamSpaceMode) return;
    void api
      .listSpaceMembers()
      .then((res) => setSpaceMembers(res.members))
      .catch(() => {});
  }, [isTeamSpaceMode]);

  const installedBots = useMemo(() => bots.filter((b) => b.installed), [bots]);
  const specialistBots = useMemo(() => bots.filter((b) => b.roleType !== 'coordinator'), [bots]);
  const builtinCatalogCount = useMemo(() => specialistBots.filter((b) => b.isBuiltin).length, [specialistBots]);

  const filteredRailBots = useMemo(() => {
    const q = railSearch.trim().toLowerCase();
    if (!q) return installedBots;
    return installedBots.filter(
      (b) => b.name.toLowerCase().includes(q) || b.duty.toLowerCase().includes(q) || b.shortTitle.toLowerCase().includes(q)
    );
  }, [installedBots, railSearch]);

  const filteredTeams = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    if (!q) return teams;
    return teams.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.summary.toLowerCase().includes(q) ||
        t.members.some((m) => m.name.toLowerCase().includes(q) || m.summary.toLowerCase().includes(q))
    );
  }, [teams, marketSearch]);

  const filteredSingleBots = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    if (!q) return specialistBots;
    return specialistBots.filter(
      (b) => b.name.toLowerCase().includes(q) || b.duty.toLowerCase().includes(q) || b.shortTitle.toLowerCase().includes(q)
    );
  }, [specialistBots, marketSearch]);

  const allModels = useMemo(() => {
    const list: string[] = [];
    for (const p of providers) {
      if (p.category === 'classifier') continue;
      for (const m of p.models) {
        if (!list.includes(m)) list.push(m);
      }
    }
    if (!list.includes('deepseek-flash')) list.unshift('deepseek-flash');
    return list;
  }, [providers]);

  const skillItems = useMemo(() => skills.filter((s) => s.kind === 'skill'), [skills]);

  const openBotDetail = (bot: BotDTO) => {
    setSelectedBotId(bot.id);
    setDraft({
      ...bot,
      avatarConfig: resolveBotAvatarConfig(bot.avatarStyle, bot.avatarConfig, bot.roleType === 'coordinator')
    });
    setSkillPickerOpen(false);
    setDressUpOpen(false);
    setSubView('bot-detail');
  };

  useEffect(() => {
    if (subView === 'bot-detail' && selectedBotId) {
      const latest = bots.find((b) => b.id === selectedBotId);
      if (latest && (!draft || draft.id !== latest.id)) {
        setDraft({ ...latest });
      }
    }
  }, [bots, selectedBotId, subView]);

  const handleInstallTeam = async (team: BotTeamDTO) => {
    setInstallingTeamSlug(team.slug);
    try {
      const res = await api.installBotTeam(team.slug);
      await onRefreshBots();
      if (res.installedNow.length > 0) {
        const reusedHint = res.reused.length > 0 ? `，复用已有 ${res.reused.length} 位` : '';
        onNotify(`已添加「${team.name}」：新增 ${res.installedNow.length} 位助手${reusedHint}`);
      } else {
        onNotify(`「${team.name}」全部成员已在空间中，可直接发消息或拉群调用`);
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '添加专家团失败', 'error');
    } finally {
      setInstallingTeamSlug(null);
    }
  };

  const handleInstallSingleBot = async (bot: BotDTO) => {
    try {
      await api.updateBot(bot.id, { installed: true, enabled: true });
      await onRefreshBots();
      onNotify(`已将「${bot.name}」加入空间成员`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '添加助手失败', 'error');
    }
  };

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickPrompt.trim()) return;
    setCreatingQuick(true);
    try {
      const res = await api.quickCreateBot(quickPrompt.trim(), quickCustomAvatar || undefined);
      setQuickPrompt('');
      setQuickCustomAvatar(null);
      setQuickDressUpOpen(false);
      await onRefreshBots();
      onNotify(
        res.draftSource === 'model'
          ? `已由 AI 规划并新建助手「${res.bot.name}」`
          : `已新建助手「${res.bot.name}」并加入空间`
      );
      openBotDetail(res.bot);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '新建助手失败', 'error');
    } finally {
      setCreatingQuick(false);
    }
  };

  const handleSaveBot = async () => {
    if (!draft) return;
    setSavingBot(true);
    try {
      const res = await api.updateBot(draft.id, {
        name: draft.name,
        shortTitle: draft.shortTitle,
        avatarStyle: draft.avatarStyle,
        avatarText: draft.avatarText,
        avatarConfig: draft.avatarConfig,
        duty: draft.duty,
        requiredPremises: draft.requiredPremises || '',
        doneMeans: draft.doneMeans || '',
        backgroundNotes: draft.backgroundNotes,
        workflowHint: draft.workflowHint,
        model: draft.model,
        thinkingLevel: draft.thinkingLevel,
        creditSource: draft.creditSource,
        visibility: draft.visibility,
        defaultProjectId: draft.defaultProjectId,
        allowedDelegateBotIds: draft.allowedDelegateBotIds,
        skillIds: draft.skillIds,
        toolMode: draft.toolMode,
        toolIds: draft.toolIds,
        kbIds: draft.kbIds,
        validatorName: draft.validatorName,
        maxTurns: draft.maxTurns,
        enabled: draft.enabled
      });
      setDraft(res.bot);
      await onRefreshBots();
      onNotify(`已保存「${res.bot.name}」的配置`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存助手配置失败', 'error');
    } finally {
      setSavingBot(false);
    }
  };

  const handleRemoveBot = async (bot: BotDTO) => {
    try {
      await api.deleteBot(bot.id);
      await onRefreshBots();
      onNotify(bot.isBuiltin ? `已从空间移除「${bot.name}」，可随时在助手市场重新添加` : `已删除自定义助手「${bot.name}」`);
      setSubView('market');
      setSelectedBotId(null);
      setDraft(null);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '移除助手失败', 'error');
    }
  };

  const toggleDraftArray = (key: 'skillIds' | 'toolIds' | 'kbIds' | 'allowedDelegateBotIds', item: string) => {
    if (!draft) return;
    const prev = draft[key];
    const next = prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item];
    setDraft({ ...draft, [key]: next });
  };

  const activeRuns = runs.filter((r) => r.status === 'running');
  const recentRuns = runs.filter((r) => r.status !== 'running');

  const toolGroups: Array<{ key: ToolCatalogItemDTO['group']; title: string }> = [
    { key: 'pi-native', title: '原生文件工具（安全沙箱）' },
    { key: 'campus-safe', title: '高校安全与文档导出工具' },
    { key: 'plugin', title: '已适配网页插件工具' },
    { key: 'orchestration', title: '多 Bot 协调委派' }
  ];

  return (
    <div className="telo-split-view">
      {/* Secondary Rail — directly aligned with Mira Fig 3 & 4 */}
      <aside className="telo-sub-rail">
        <div className="telo-sub-header">
          <div>
            <h2>成员</h2>
            <div className="telo-space-pill">
              <span className="telo-online-dot" />
              <span>{user.displayName || user.username} 的 Telo</span>
            </div>
          </div>
        </div>

        <div className="telo-sub-search">
          <Search size={14} />
          <input
            type="text"
            placeholder="搜索助手和成员"
            value={railSearch}
            onChange={(e) => setRailSearch(e.target.value)}
          />
        </div>

        <div className="telo-sub-nav">
          <button
            type="button"
            className={`telo-sub-nav-item ${subView === 'now' ? 'active' : ''}`}
            onClick={() => {
              setSelectedBotId(null);
              setSubView('now');
              void onRefreshBots();
            }}
          >
            <span className="telo-sub-nav-icon amber">
              <Zap size={15} />
            </span>
            <span className="telo-sub-nav-text">
              <strong>现在</strong>
              <small>{activeRuns.length > 0 ? `${activeRuns.length} 位助手执行中` : '谁在做什么'}</small>
            </span>
          </button>

          <button
            type="button"
            className={`telo-sub-nav-item ${subView === 'market' ? 'active' : ''}`}
            onClick={() => {
              setSelectedBotId(null);
              setSubView('market');
            }}
          >
            <span className="telo-sub-nav-icon blue">
              <Store size={15} />
            </span>
            <span className="telo-sub-nav-text">
              <strong>助手市场</strong>
              <small>
                {teams.length} 个专家团 · {builtinCatalogCount} 个助手
              </small>
            </span>
          </button>

          <button
            type="button"
            className={`telo-sub-nav-item ${subView === 'create' ? 'active' : ''}`}
            onClick={() => {
              setSelectedBotId(null);
              setSubView('create');
            }}
          >
            <span className="telo-sub-nav-icon slate">
              <Plus size={15} />
            </span>
            <span className="telo-sub-nav-text">
              <strong>新建助手</strong>
              <small>一句话建好</small>
            </span>
          </button>
        </div>

        <div className="telo-sub-scroll">
          <div className="telo-sub-section-title">助手 {installedBots.length}</div>
          {filteredRailBots.map((bot) => {
            const active = subView === 'bot-detail' && selectedBotId === bot.id;
            return (
              <button
                key={bot.id}
                type="button"
                className={`telo-member-row ${active ? 'active' : ''}`}
                onClick={() => openBotDetail(bot)}
              >
                <BotAvatar
                  styleKey={bot.avatarStyle}
                  avatarConfig={bot.avatarConfig}
                  text={bot.avatarText}
                  size={30}
                  isCoordinator={bot.roleType === 'coordinator'}
                />
                <span className="telo-member-row-body">
                  <strong>{bot.name}</strong>
                  <small>{bot.duty}</small>
                </span>
              </button>
            );
          })}

          {isTeamSpaceMode && (
            <>
              <div className="telo-sub-section-title" style={{ marginTop: 14 }}>
                成员 {spaceMembers.length || 1}
              </div>
              {(spaceMembers.length > 0
                ? spaceMembers
                : [{ id: user.id, username: user.username, displayName: user.displayName || user.username, role: user.role, isSelf: true }]
              ).map((m) => (
                <div key={m.id} className="telo-member-row static">
                  <span className="telo-human-avatar">{(m.displayName || m.username).slice(0, 1).toUpperCase()}</span>
                  <span className="telo-member-row-body">
                    <strong>
                      {m.displayName} <span className="badge sm">{getRoleLabel(m.role as UserDTO['role'])}</span>
                    </strong>
                    <small>{m.isSelf ? '你' : `@${m.username}`}</small>
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="telo-sub-main">
        {subView === 'market' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <h1>助手市场</h1>
              <div className="telo-market-toolbar">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${marketTab === 'teams' ? 'active' : ''}`}
                    onClick={() => setMarketTab('teams')}
                  >
                    专家团 <span className="seg-count">{teams.length}</span>
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${marketTab === 'single' ? 'active' : ''}`}
                    onClick={() => setMarketTab('single')}
                  >
                    单个助手 <span className="seg-count">{specialistBots.length}</span>
                  </button>
                </div>

                <div className="telo-market-right">
                  <div className="telo-inline-search">
                    <Search size={14} />
                    <input
                      type="text"
                      placeholder="搜索助手、专家团"
                      value={marketSearch}
                      onChange={(e) => setMarketSearch(e.target.value)}
                    />
                  </div>
                  <button type="button" className="btn sm" onClick={() => setSubView('create')}>
                    <Plus size={13} />
                    自己建一个
                  </button>
                </div>
              </div>
            </div>

            {marketTab === 'teams' ? (
              <div className="telo-team-grid">
                {filteredTeams.map((team) => (
                  <article key={team.id} className="telo-team-card">
                    <div className="telo-team-card-top">
                      <div className="telo-team-title-row">
                        <h3>{team.name}</h3>
                        <span className="badge">{team.members.length} 个助手</span>
                        <span className="badge muted">{team.category === 'workflow' ? '固定链路' : '部门岗位'}</span>
                      </div>
                      <p className="telo-team-summary">{team.summary}</p>
                    </div>

                    <div className="telo-team-members-list">
                      {team.members.map((m) => (
                        <div key={m.botSlug} className="telo-team-member-line">
                          <BotAvatar styleKey={m.avatarStyle} avatarConfig={m.avatarConfig} text={m.avatarText} size={22} />
                          <strong className="telo-tm-name">{m.name}</strong>
                          <span className="telo-tm-desc">{m.summary}</span>
                          {m.installed && <span className="telo-tm-owned">已有</span>}
                        </div>
                      ))}
                    </div>

                    <div className="telo-team-card-foot">
                      <span className="telo-tm-coord">{team.coordinatorLabel}</span>
                      <div className="telo-team-card-actions">
                        <button type="button" className="btn sm ghost" onClick={() => setDetailTeam(team)}>
                          详情
                        </button>
                        {team.allInstalled ? (
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() => void onCreateTeamGroup(team)}
                          >
                            拉群协作
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn sm primary"
                            disabled={installingTeamSlug === team.slug}
                            onClick={() => void handleInstallTeam(team)}
                          >
                            {installingTeamSlug === team.slug ? <Loader2 size={13} className="spin" /> : null}
                            添加
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="telo-single-grid">
                {filteredSingleBots.map((bot) => (
                  <article key={bot.id} className="telo-single-card">
                    <div className="telo-single-card-head">
                      <BotAvatar styleKey={bot.avatarStyle} avatarConfig={bot.avatarConfig} text={bot.avatarText} size={36} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="telo-single-title">
                          <strong>{bot.name}</strong>
                          <span className="badge">{bot.shortTitle}</span>
                          {bot.validatorName && <span className="badge success">自动质检</span>}
                        </div>
                        <p className="telo-single-duty">{bot.duty}</p>
                      </div>
                    </div>
                    <div className="telo-single-foot">
                      <span className="telo-single-meta">
                        {bot.skillIds.length} 技能 · {bot.toolMode === 'all' ? '全部工具' : `${bot.toolIds.length} 工具`}
                      </span>
                      <div className="telo-team-card-actions">
                        {bot.installed ? (
                          <>
                            <button type="button" className="btn xs" onClick={() => openBotDetail(bot)}>
                              配置
                            </button>
                            <button type="button" className="btn xs primary" onClick={() => void onOpenBotDm(bot)}>
                              发消息
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn xs primary"
                            onClick={() => void handleInstallSingleBot(bot)}
                          >
                            添加
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {subView === 'now' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <div className="telo-row-between">
                <div>
                  <h1>现在</h1>
                  <p className="telo-page-sub">查看正在执行的助手与近期任务耗时、用量及质检记录</p>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={refreshingRuns}
                  onClick={async () => {
                    setRefreshingRuns(true);
                    await onRefreshBots();
                    setRefreshingRuns(false);
                  }}
                >
                  <RefreshCw size={13} className={refreshingRuns ? 'spin' : ''} />
                  刷新
                </button>
              </div>
            </div>

            <div className="telo-now-section">
              <div className="telo-now-label">
                <Activity size={14} />
                正在执行 ({activeRuns.length})
              </div>
              {activeRuns.length === 0 ? (
                <div className="telo-empty-card">当前所有助手均处于待命状态，去「消息」给 Telo Bot 派个任务试试。</div>
              ) : (
                <div className="telo-run-list">
                  {activeRuns.map((r) => (
                    <div key={r.id} className="telo-run-row running">
                      <BotAvatar
                        styleKey={r.avatarStyle}
                        avatarConfig={(r.botId && botConfigByIdOrName.get(r.botId)) || botConfigByIdOrName.get(r.botName)}
                        text={r.botName.slice(0, 1)}
                        size={28}
                        isCoordinator={r.botName === 'Telo Bot'}
                        thinking
                      />
                      <div className="telo-run-main">
                        <strong>
                          {r.botName} <span className="badge info">执行中</span>
                        </strong>
                        <p>{r.taskPreview}</p>
                      </div>
                      <span className="telo-run-meta">{r.sourceTitle}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="telo-now-section">
              <div className="telo-now-label">
                <Clock size={14} />
                最近执行记录 ({recentRuns.length})
              </div>
              {recentRuns.length === 0 ? (
                <div className="telo-empty-card">暂无历史执行记录。</div>
              ) : (
                <div className="telo-run-list">
                  {recentRuns.map((r) => (
                    <div key={r.id} className="telo-run-row">
                      <BotAvatar
                        styleKey={r.avatarStyle}
                        avatarConfig={(r.botId && botConfigByIdOrName.get(r.botId)) || botConfigByIdOrName.get(r.botName)}
                        text={r.botName.slice(0, 1)}
                        size={28}
                        isCoordinator={r.botName === 'Telo Bot'}
                      />
                      <div className="telo-run-main">
                        <div className="telo-run-title">
                          <strong>{r.botName}</strong>
                          <span className={`badge ${r.status === 'done' ? 'success' : 'error'}`}>
                            {r.status === 'done' ? '已完成' : r.status === 'aborted' ? '已中止' : '异常'}
                          </span>
                          <span className="telo-run-source">{r.sourceTitle}</span>
                        </div>
                        <p>{r.taskPreview}</p>
                        {(r.validatorReport || r.harnessEvents.length > 0) && (
                          <div className="telo-run-tags">
                            {r.validatorReport && <span className="badge success">{r.validatorReport.slice(0, 40)}</span>}
                            {r.harnessEvents.map((ev) => (
                              <span key={ev} className="badge muted">
                                {formatRunEventLabel(ev)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="telo-run-stats">
                        <span>{r.durationMs < 100 ? '<0.1s' : `${(r.durationMs / 1000).toFixed(1)}s`}</span>
                        <small>
                          {r.stepsCount} 步 · {r.promptTokens + r.completionTokens} tokens
                        </small>
                        <small>{formatRelativeTime(r.startedAt)}</small>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {subView === 'create' && (
          <div className="telo-market-wrap">
            <div className="telo-market-head">
              <h1>新建助手</h1>
              <p className="telo-page-sub">用一句话说清它负责什么、不能做什么，系统自动配好岗位职责、技能与工具，建完可随时细调。</p>
            </div>

            <form className="telo-create-card" onSubmit={handleQuickCreate}>
              <div className="telo-quick-preview-bar">
                <BotAvatar avatarConfig={quickPreviewAvatar} size={52} />
                <div className="telo-quick-preview-info">
                  <div className="telo-quick-preview-title">
                    {quickCustomAvatar ? '已自定义专属小猩猩形象' : '已按职责自动匹配小猩猩形象'}
                  </div>
                  <div className="telo-quick-preview-meta">
                    {BOT_AVATAR_SHAPES.find((s) => s.id === quickPreviewAvatar.shape)?.label} ·{' '}
                    {BOT_AVATAR_PALETTES.find((p) => p.id === quickPreviewAvatar.palette)?.label} ·{' '}
                    {BOT_AVATAR_ACCESSORIES.find((a) => a.id === quickPreviewAvatar.acc)?.label} ·{' '}
                    {BOT_AVATAR_PROPS.find((p) => p.id === quickPreviewAvatar.prop)?.label}
                  </div>
                </div>
                <button
                  type="button"
                  className={`btn sm ${quickDressUpOpen ? 'active' : ''}`}
                  onClick={() => setQuickDressUpOpen((v) => !v)}
                >
                  {quickDressUpOpen ? '收起换装' : '换装微调'}
                </button>
              </div>

              {quickDressUpOpen && (
                <div style={{ marginBottom: 12 }}>
                  <AvatarDressUpPanel
                    value={quickPreviewAvatar}
                    onChange={(next) => setQuickCustomAvatar(next)}
                    onAutoMatch={() => setQuickCustomAvatar(null)}
                  />
                </div>
              )}

              <textarea
                className="field-textarea"
                rows={4}
                placeholder="例如：帮我建一个「高数助教」，负责微积分知识点启发、随堂小测出题，绝不直接替学生写作业。"
                value={quickPrompt}
                onChange={(e) => setQuickPrompt(e.target.value)}
                disabled={creatingQuick}
              />
              <div className="telo-create-examples">
                {QUICK_CREATE_EXAMPLES.map((ex, i) => (
                  <button
                    key={i}
                    type="button"
                    className="telo-example-chip"
                    onClick={() => setQuickPrompt(ex)}
                  >
                    <Sparkles size={12} />
                    <span>{ex}</span>
                  </button>
                ))}
              </div>
              <div className="telo-create-actions">
                <button type="submit" className="btn primary" disabled={creatingQuick || !quickPrompt.trim()}>
                  {creatingQuick ? <Loader2 size={14} className="spin" /> : <UserPlus size={14} />}
                  {creatingQuick ? '正在智能规划配置…' : '立即创建并加入空间'}
                </button>
              </div>
            </form>
          </div>
        )}

        {subView === 'bot-detail' && draft && (
          <div className="telo-bot-config-wrap">
            <div className="telo-bot-config-head">
              <h2>设置</h2>
              <div className="telo-team-card-actions">
                <button
                  type="button"
                  className="btn sm"
                  onClick={async () => {
                    try {
                      const res = await api.ensureBotWorkspace(draft.id);
                      onOpenBotWorkspace?.(res.workspace.projectId);
                    } catch (err) {
                      onNotify(err instanceof ApiError ? err.message : '打开工作区失败', 'error');
                    }
                  }}
                  title="查看该助手的默认专属工作区文件"
                >
                  <FolderOpen size={13} />
                  专属工作区
                </button>
                <button type="button" className="btn sm" onClick={() => void onOpenBotDm(draft)}>
                  <MessageSquare size={13} />
                  发消息
                </button>
                {draft.roleType !== 'coordinator' && (
                  <button type="button" className="btn sm danger" onClick={() => void handleRemoveBot(draft)}>
                    <Trash2 size={13} />
                    移除
                  </button>
                )}
                <button type="button" className="btn sm primary" disabled={savingBot} onClick={() => void handleSaveBot()}>
                  {savingBot ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                  保存配置
                </button>
              </div>
            </div>

            {/* Card 1: Identity, Duty, Background Notes (exact Mira Fig 4 style!) */}
            <section className="telo-config-card">
              <div className="telo-bot-id-row">
                <BotAvatar
                  styleKey={draft.avatarStyle}
                  avatarConfig={draft.avatarConfig}
                  text={draft.avatarText}
                  size={52}
                  isCoordinator={draft.roleType === 'coordinator'}
                />
                <div className="telo-bot-id-inputs">
                  <input
                    className="telo-bot-name-input"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft({ ...draft, name: e.target.value, avatarText: e.target.value.slice(0, 1) || draft.avatarText })
                    }
                    placeholder="助手名称（建议 2-5 字）"
                  />
                  <div className="telo-bot-id-sub">
                    <input
                      className="field-input sm"
                      style={{ width: 140 }}
                      value={draft.shortTitle}
                      onChange={(e) => setDraft({ ...draft, shortTitle: e.target.value })}
                      placeholder="岗位短标签"
                    />
                    {draft.roleType !== 'coordinator' && (
                      <>
                        <div className="telo-color-dots">
                          {BOT_AVATAR_PALETTES.slice(1, 10).map((p) => {
                            const cur = resolveBotAvatarConfig(draft.avatarStyle, draft.avatarConfig);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`telo-color-pick ${cur.palette === p.id ? 'active' : ''}`}
                                title={p.label}
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    avatarStyle: p.styleKey,
                                    avatarConfig: { ...cur, palette: p.id }
                                  })
                                }
                              >
                                <BotAvatar avatarConfig={{ ...cur, palette: p.id }} size={20} />
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          className={`btn xs ${dressUpOpen ? 'active' : ''}`}
                          onClick={() => setDressUpOpen((v) => !v)}
                        >
                          <Sparkles size={12} /> {dressUpOpen ? '收起换装' : '小猩猩换装'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {dressUpOpen && draft.roleType !== 'coordinator' && (
                <AvatarDressUpPanel
                  value={resolveBotAvatarConfig(draft.avatarStyle, draft.avatarConfig)}
                  onChange={(next) =>
                    setDraft({
                      ...draft,
                      avatarStyle: paletteToAvatarStyle(next.palette),
                      avatarConfig: next
                    })
                  }
                  onAutoMatch={() => {
                    const matched = synthesizeBotAvatarFromText(`${draft.name} ${draft.shortTitle} ${draft.duty}`);
                    setDraft({
                      ...draft,
                      avatarStyle: matched.avatarStyle,
                      avatarConfig: matched.avatarConfig
                    });
                  }}
                />
              )}

              <div className="telo-config-field">
                <label className="telo-cfg-label">
                  职责 <span>写短写准，每次开工都会带上，Telo Bot 也按这段分配工作</span>
                </label>
                <textarea
                  className="field-textarea"
                  rows={2}
                  value={draft.duty}
                  onChange={(e) => setDraft({ ...draft, duty: e.target.value })}
                />
              </div>

              <div className="telo-config-field">
                <label className="telo-cfg-label">
                  开工必查前提 <span>备忘或知识库已有就不问；缺了会跑偏才先弹澄清卡片问齐</span>
                </label>
                <textarea
                  className="field-textarea"
                  rows={2}
                  value={draft.requiredPremises || ''}
                  onChange={(e) => setDraft({ ...draft, requiredPremises: e.target.value })}
                  placeholder="例如：省份/学校、年份/版本、学段或专业层次"
                />
              </div>

              <div className="telo-config-field">
                <label className="telo-cfg-label">
                  完工验收标准 <span>做到什么才准交差，总管派活后也会按此核验与补修</span>
                </label>
                <textarea
                  className="field-textarea"
                  rows={2}
                  value={draft.doneMeans || ''}
                  onChange={(e) => setDraft({ ...draft, doneMeans: e.target.value })}
                  placeholder="例如：数字经项目脚本核平、成品已落盘并附出处"
                />
              </div>

              <div className="telo-config-field">
                <label className="telo-cfg-label">
                  岗位铁律与禁区 <span>3～5 条最关键的边界要求，越短执行越稳</span>
                </label>
                <textarea
                  className="field-textarea"
                  rows={3}
                  value={draft.backgroundNotes}
                  onChange={(e) => setDraft({ ...draft, backgroundNotes: e.target.value })}
                />
              </div>

              <div className="telo-config-field">
                <label className="telo-cfg-label">
                  执行路径 <span>固定步骤与人工停点提示</span>
                </label>
                <input
                  className="field-input"
                  value={draft.workflowHint}
                  onChange={(e) => setDraft({ ...draft, workflowHint: e.target.value })}
                  placeholder="例如：核对前提 → 脚本核平 → 输出成品 → 质检交付"
                />
              </div>
            </section>

            {/* Card 2: 6-Cell Model / Effort / Credit / Scope / Workspace / Harness Grid (exact Fig 4!) */}
            <section className="telo-config-grid-6">
              <div className="telo-cfg-cell">
                <span>模型</span>
                <select
                  className="telo-cfg-select"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                >
                  <option value="">默认（跟随全局设置）</option>
                  {allModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div className="telo-cfg-cell">
                <span>推理强度</span>
                <select
                  className="telo-cfg-select"
                  value={draft.thinkingLevel}
                  onChange={(e) => setDraft({ ...draft, thinkingLevel: e.target.value as ThinkingLevel | 'default' })}
                >
                  <option value="default">默认</option>
                  <option value="off">关闭</option>
                  <option value="low">轻度</option>
                  <option value="medium">标准</option>
                  <option value="high">深度</option>
                </select>
              </div>

              {isTeamSpaceMode && (
                <>
                  <div className="telo-cfg-cell">
                    <span>额度来源</span>
                    <select
                      className="telo-cfg-select"
                      value={draft.creditSource}
                      onChange={(e) => setDraft({ ...draft, creditSource: e.target.value as BotDTO['creditSource'] })}
                    >
                      <option value="auto">自动</option>
                      <option value="space">空间额度</option>
                      <option value="personal">个人账号</option>
                    </select>
                  </div>

                  <div className="telo-cfg-cell">
                    <span>给谁用</span>
                    <select
                      className="telo-cfg-select"
                      value={draft.visibility}
                      onChange={(e) => setDraft({ ...draft, visibility: e.target.value as BotDTO['visibility'] })}
                    >
                      <option value="all">全员</option>
                      <option value="admins">仅管理员</option>
                      <option value="owner">仅自己</option>
                    </select>
                  </div>
                </>
              )}

              <div className="telo-cfg-cell">
                <span>默认工作区</span>
                <select
                  className="telo-cfg-select"
                  value={draft.defaultProjectId || ''}
                  onChange={(e) => setDraft({ ...draft, defaultProjectId: e.target.value || null })}
                >
                  <option value="">自动使用本助手专属工作区</option>
                  {projects
                    .filter((p) => !p.isBotWorkspace || p.ownerBotId === draft.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>

              <div className="telo-cfg-cell">
                <span>自动质检与步数上限</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
                  <select
                    className="telo-cfg-select"
                    style={{ flex: 1 }}
                    value={draft.validatorName || ''}
                    onChange={(e) => setDraft({ ...draft, validatorName: e.target.value || null })}
                  >
                    <option value="">无强制校验</option>
                    <option value="check_plan">人培规范校验</option>
                    <option value="lesson_check">教案结构校验</option>
                    <option value="deck_check">课件质量校验</option>
                    <option value="review_check">评审规范校验</option>
                  </select>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    className="field-input sm"
                    style={{ width: 68, height: 34, textAlign: 'center', flexShrink: 0 }}
                    title="单次最大步数"
                    value={draft.maxTurns}
                    onChange={(e) => setDraft({ ...draft, maxTurns: Number(e.target.value) || 12 })}
                  />
                </div>
              </div>
            </section>

            {/* Card 3: Delegation, Skills Pills, Tools, KBs (exact Fig 4!) */}
            <section className="telo-config-card">
              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">可以调用</div>
                <div className="telo-cfg-row-body">
                  <div className="telo-pill-wrap">
                    <button
                      type="button"
                      className={`telo-chip-toggle ${draft.allowedDelegateBotIds.length === 0 ? 'active' : ''}`}
                      onClick={() => setDraft({ ...draft, allowedDelegateBotIds: [] })}
                    >
                      不调用别的助手
                    </button>
                    <button
                      type="button"
                      className={`telo-chip-toggle ${draft.allowedDelegateBotIds.includes('*') ? 'active' : ''}`}
                      onClick={() => setDraft({ ...draft, allowedDelegateBotIds: ['*'] })}
                    >
                      可委派全部已安装助手
                    </button>
                    {installedBots
                      .filter((b) => b.id !== draft.id && b.roleType !== 'coordinator')
                      .map((b) => {
                        const checked =
                          !draft.allowedDelegateBotIds.includes('*') &&
                          (draft.allowedDelegateBotIds.includes(b.slug) || draft.allowedDelegateBotIds.includes(b.id));
                        return (
                          <button
                            key={b.id}
                            type="button"
                            className={`telo-chip-toggle ${checked ? 'active' : ''}`}
                            onClick={() => {
                              const cleaned = draft.allowedDelegateBotIds.filter((x) => x !== '*');
                              const next = cleaned.includes(b.slug)
                                ? cleaned.filter((x) => x !== b.slug)
                                : [...cleaned, b.slug];
                              setDraft({ ...draft, allowedDelegateBotIds: next });
                            }}
                          >
                            {b.name}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>

              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">技能</div>
                <div className="telo-cfg-row-body">
                  <div className="telo-pill-wrap">
                    {draft.skillIds.map((sid) => {
                      const sk = skillItems.find((s) => s.id === sid || s.slug === sid);
                      return (
                        <span key={sid} className="telo-skill-chip">
                          {sk?.label || sid}
                          <button
                            type="button"
                            aria-label={`移除 ${sk?.label || sid}`}
                            onClick={() => toggleDraftArray('skillIds', sid)}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      );
                    })}
                    <button
                      type="button"
                      className="telo-add-chip-btn"
                      onClick={() => setSkillPickerOpen((o) => !o)}
                    >
                      <Plus size={12} /> 添加
                    </button>
                  </div>

                  {skillPickerOpen && (
                    <div className="telo-skill-picker">
                      {skillItems
                        .filter((s) => !draft.skillIds.includes(s.id) && !draft.skillIds.includes(s.slug))
                        .map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            className="telo-skill-pick-item"
                            onClick={() => toggleDraftArray('skillIds', s.id)}
                          >
                            <strong>{s.label}</strong>
                            <small>{s.desc}</small>
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">
                  <Wrench size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                  原生与扩展工具
                </div>
                <div className="telo-cfg-row-body">
                  <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                    <select
                      className="telo-cfg-select"
                      style={{ maxWidth: 260 }}
                      value={draft.toolMode}
                      onChange={(e) => setDraft({ ...draft, toolMode: e.target.value as 'all' | 'selected' })}
                    >
                      <option value="all">全部（和普通会话一样）</option>
                      <option value="selected">按岗位精准勾选（推荐）</option>
                    </select>
                  </div>

                  {draft.toolMode === 'selected' && (
                    <div className="telo-tools-grouped">
                      {toolGroups.map((g) => {
                        const items = toolCatalog.filter((t) => t.group === g.key);
                        if (items.length === 0) return null;
                        return (
                          <div key={g.key} className="telo-tool-group">
                            <div className="telo-tool-group-title">{g.title}</div>
                            <div className="telo-pill-wrap">
                              {items.map((t) => {
                                const on = draft.toolIds.includes(t.id);
                                return (
                                  <button
                                    key={t.id}
                                    type="button"
                                    className={`telo-chip-toggle ${on ? 'active' : ''}`}
                                    title={t.description}
                                    onClick={() => toggleDraftArray('toolIds', t.id)}
                                  >
                                    {on && <Check size={11} />}
                                    {t.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">绑定知识库</div>
                <div className="telo-cfg-row-body">
                  {knowledgeBases.length === 0 ? (
                    <span className="telo-muted-hint">空间暂未创建知识库，可在左侧「知识库」新建后挂载。</span>
                  ) : (
                    <div className="telo-pill-wrap">
                      {knowledgeBases.map((kb) => {
                        const on = draft.kbIds.includes(kb.id);
                        return (
                          <button
                            key={kb.id}
                            type="button"
                            className={`telo-chip-toggle ${on ? 'active' : ''}`}
                            onClick={() => toggleDraftArray('kbIds', kb.id)}
                          >
                            {on && <Check size={11} />}
                            {kb.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">岗位备忘</div>
                <div className="telo-cfg-row-body">
                  <div className="telo-muted-hint" style={{ marginBottom: 8 }}>
                    你在对话里纠正它的习惯（如「以后/下次…」）会自动沉淀到这里，开工必先对照，背景里已有的前提不再重复问。
                  </div>
                  {botNotes.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                      {botNotes.map((note) => {
                        const badgeText =
                          note.kind === 'rule' ? '规矩' : note.kind === 'lesson' ? '教训' : '背景';
                        const badgeBg =
                          note.kind === 'rule'
                            ? 'rgba(37, 99, 235, 0.12)'
                            : note.kind === 'lesson'
                              ? 'rgba(217, 119, 6, 0.14)'
                              : 'rgba(16, 185, 129, 0.13)';
                        const badgeColor =
                          note.kind === 'rule' ? '#2563eb' : note.kind === 'lesson' ? '#b45309' : '#047857';
                        return (
                          <div
                            key={note.id}
                            title={note.sourceQuote ? `原话：${note.sourceQuote}` : undefined}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '7px 10px',
                              borderRadius: 8,
                              border: '1px solid var(--ds-border-subtle)',
                              background: 'var(--ds-bg-secondary)'
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                              <span
                                style={{
                                  flexShrink: 0,
                                  fontSize: 11,
                                  fontWeight: 600,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: badgeBg,
                                  color: badgeColor
                                }}
                              >
                                {badgeText}
                              </span>
                              <span style={{ fontSize: 12.5, color: 'var(--ds-text-primary)', wordBreak: 'break-word' }}>
                                {note.content}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="icon-btn danger"
                              style={{ width: 22, height: 22, flexShrink: 0 }}
                              title="删除此条岗位备忘"
                              onClick={async () => {
                                try {
                                  await api.deleteBotNote(draft.id, note.id);
                                  setBotNotes((prev) => prev.filter((item) => item.id !== note.id));
                                  onNotify('已移除岗位备忘');
                                } catch (err) {
                                  onNotify(err instanceof ApiError ? err.message : '删除失败', 'error');
                                }
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select
                      className="telo-cfg-select"
                      style={{ width: 92, flex: '0 0 auto' }}
                      value={newNoteKind}
                      onChange={(e) => setNewNoteKind(e.target.value as BotNoteKind)}
                    >
                      <option value="rule">工作规矩</option>
                      <option value="lesson">踩坑教训</option>
                      <option value="background">业务背景</option>
                    </select>
                    <input
                      className="field-input sm"
                      style={{ flex: '1 1 220px' }}
                      placeholder="例如：查省市政策前先问清省份和年份，再联网检索"
                      value={newNoteContent}
                      onChange={(e) => setNewNoteContent(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn xs primary"
                      disabled={addingNote || newNoteContent.trim().length < 3}
                      onClick={async () => {
                        setAddingNote(true);
                        try {
                          const res = await api.saveBotNote(draft.id, {
                            kind: newNoteKind,
                            content: newNoteContent.trim()
                          });
                          setBotNotes((prev) => [res.note, ...prev.filter((n) => n.id !== res.note.id)]);
                          setNewNoteContent('');
                          onNotify(`已记入「${draft.name}」岗位备忘`);
                        } catch (err) {
                          onNotify(err instanceof ApiError ? err.message : '保存失败', 'error');
                        } finally {
                          setAddingNote(false);
                        }
                      }}
                    >
                      {addingNote ? <Loader2 size={11} className="spin" /> : <Plus size={11} />}
                      添加备忘
                    </button>
                  </div>
                </div>
              </div>

              <div className="telo-cfg-row">
                <div className="telo-cfg-row-label">岗位经验笔记</div>
                <div className="telo-cfg-row-body">
                  <div className="telo-muted-hint" style={{ marginBottom: 8 }}>
                    该助手跨会话沉淀的专属口径、格式习惯或避坑经验，开工时会自动优先带入（不会串给其他助手）。
                  </div>
                  {botExperiences.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                      {botExperiences.map((exp) => (
                        <div
                          key={exp.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 10px',
                            borderRadius: 8,
                            border: '1px solid var(--ds-border-subtle)',
                            background: 'var(--ds-bg-secondary)'
                          }}
                        >
                          <button
                            type="button"
                            className="btn xs ghost"
                            style={{ flex: 1, justifyContent: 'flex-start', textAlign: 'left', padding: 0 }}
                            onClick={() => onOpenWikiPage?.(exp.id)}
                          >
                            <BookOpen size={12} />
                            <span style={{ fontWeight: 550 }}>{exp.title}</span>
                            <span style={{ color: 'var(--ds-text-muted)', fontSize: 11.5, marginLeft: 6 }}>
                              {exp.summary.slice(0, 44)}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn danger"
                            style={{ width: 22, height: 22 }}
                            title="删除此条岗位经验"
                            onClick={async () => {
                              try {
                                await api.deleteWikiPage(exp.id);
                                setBotExperiences((prev) => prev.filter((item) => item.id !== exp.id));
                                onNotify('已移除岗位经验');
                              } catch (err) {
                                onNotify(err instanceof ApiError ? err.message : '删除失败', 'error');
                              }
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      className="field-input sm"
                      style={{ flex: '1 1 140px' }}
                      placeholder="经验标题（如：报到率口径）"
                      value={newExpTitle}
                      onChange={(e) => setNewExpTitle(e.target.value)}
                    />
                    <input
                      className="field-input sm"
                      style={{ flex: '2 1 220px' }}
                      placeholder="具体口径或偏好要求..."
                      value={newExpContent}
                      onChange={(e) => setNewExpContent(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn xs primary"
                      disabled={addingExp || !newExpTitle.trim() || !newExpContent.trim()}
                      onClick={async () => {
                        setAddingExp(true);
                        try {
                          const res = await api.createWikiPage({
                            title: newExpTitle.trim(),
                            content: newExpContent.trim(),
                            tags: ['岗位经验', draft.name],
                            botId: draft.id,
                            botName: draft.name
                          });
                          setBotExperiences((prev) => [res.page, ...prev]);
                          setNewExpTitle('');
                          setNewExpContent('');
                          onNotify(`已记入「${draft.name}」的岗位经验`);
                        } catch (err) {
                          onNotify(err instanceof ApiError ? err.message : '记录失败', 'error');
                        } finally {
                          setAddingExp(false);
                        }
                      }}
                    >
                      {addingExp ? <Loader2 size={11} className="spin" /> : <Plus size={11} />}
                      记一条经验
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Team Detail Modal (aligned with user's Figs 1-3: 团队帮你做 + 团队成员 + 一键召唤!) */}
      {detailTeam && (
        <div className="modal-backdrop" onMouseDown={() => setDetailTeam(null)}>
          <div className="dialog-box telo-team-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="telo-team-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <div className="telo-team-modal-badge">
                  <Layers size={22} />
                </div>
                <div>
                  <h3>{detailTeam.name}</h3>
                  <p>{detailTeam.summary}</p>
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDetailTeam(null)}>
                <X size={16} />
              </button>
            </div>

            <div className="telo-team-modal-sec">
              <div className="telo-modal-sec-title">团队帮你做</div>
              <div className="telo-sample-prompts">
                {detailTeam.samplePrompts.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="telo-sample-prompt-row"
                    onClick={async () => {
                      const t = detailTeam;
                      setDetailTeam(null);
                      if (!t.allInstalled) {
                        await handleInstallTeam(t);
                      }
                      await onCreateTeamGroup(t, p);
                    }}
                  >
                    <span>“{p}”</span>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
            </div>

            <div className="telo-team-modal-sec">
              <div className="telo-modal-sec-title">
                <Users size={14} /> 团队成员（{detailTeam.members.length} 位专职助手 + 1 位主理人 · 跨团复用）
              </div>
              <div className="telo-modal-members-grid">
                <div className="telo-modal-member-item">
                  <BotAvatar styleKey="bot-blue" text="T" size={34} isCoordinator />
                  <div>
                    <strong>
                      Telo Bot <span className="badge sm">主理人</span>
                    </strong>
                    <small>带队分活 · 进度协调</small>
                  </div>
                </div>
                {detailTeam.members.map((m) => (
                  <div key={m.botSlug} className="telo-modal-member-item">
                    <BotAvatar styleKey={m.avatarStyle} avatarConfig={m.avatarConfig} text={m.avatarText} size={34} />
                    <div>
                      <strong>
                        {m.name} {m.installed && <span className="badge sm success">已有</span>}
                      </strong>
                      <small>{m.roleBadge || m.summary.slice(0, 14)}</small>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="dialog-actions" style={{ marginTop: 18 }}>
              <button type="button" className="btn" onClick={() => setDetailTeam(null)}>
                关闭
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const t = detailTeam;
                  setDetailTeam(null);
                  if (!t.allInstalled) {
                    await handleInstallTeam(t);
                  }
                  await onCreateTeamGroup(t);
                }}
              >
                {detailTeam.allInstalled ? '拉群开始协作' : '一键添加并拉群'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
