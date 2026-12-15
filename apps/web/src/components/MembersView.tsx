import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BOT_AVATAR_ACCESSORIES,
  BOT_AVATAR_EXPRESSIONS,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PROPS,
  BOT_AVATAR_SHAPES,
  BOT_CAPABILITY_GROUPS,
  DEFAULT_BOT_CAPABILITY_POLICY,
  DEFAULT_BOT_MCP_POLICY,
  paletteToAvatarStyle,
  resolveBotAvatarConfig,
  synthesizeBotAvatarFromText,
  type AgentRunDTO,
  type BotActivityItemDTO,
  type BotActivityResponse,
  type BotAvatarConfig,
  type BotCapabilityKey,
  type BotDTO,
  type BotNoteDTO,
  type BotNoteKind,
  type BotTeamDTO,
  type CapabilityAccessMode,
  type KnowledgeBaseDTO,
  type McpConnectorDTO,
  type ModelProviderDTO,
  type ProjectDTO,
  type SkillDTO,
  type ThinkingLevel,
  type ToolCatalogItemDTO,
  type UserDTO
} from '@teachcub/shared';
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FolderOpen,
  Layers,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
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
import { BotAvatar, type ApeAvatarHandle } from './BotAvatar';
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
  onOpenChannel?: (channelId: string) => Promise<void>;
  onOpenSession?: (sessionId: string) => Promise<void>;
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
  onOpenChannel,
  onOpenSession,
  onOpenBotWorkspace,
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
  const quickAvatarRef = useRef<ApeAvatarHandle | null>(null);

  // Bot detail editor state
  const [draft, setDraft] = useState<BotDTO | null>(null);
  const [savingBot, setSavingBot] = useState(false);
  const [resettingBot, setResettingBot] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [skillSearch, setSkillSearch] = useState('');
  const [delegatePickerOpen, setDelegatePickerOpen] = useState(false);
  const [kbPickerOpen, setKbPickerOpen] = useState(false);
  const [dressUpOpen, setDressUpOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [rawToolsOpen, setRawToolsOpen] = useState(false);
  const detailAvatarRef = useRef<ApeAvatarHandle | null>(null);

  const reactToAvatarChange = (
    ref: React.RefObject<ApeAvatarHandle | null>,
    prev: BotAvatarConfig,
    next: BotAvatarConfig
  ) => {
    if (prev.acc !== next.acc) {
      ref.current?.play('hat', 1);
    } else if (prev.shape !== next.shape || prev.palette !== next.palette) {
      ref.current?.play('tap', 1);
    }
  };
  const [botNotes, setBotNotes] = useState<BotNoteDTO[]>([]);
  const [botActivity, setBotActivity] = useState<BotActivityResponse | null>(null);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [connectors, setConnectors] = useState<McpConnectorDTO[]>([]);
  const [noteTab, setNoteTab] = useState<'done' | 'learned' | 'background'>('done');
  const [noteEditMode, setNoteEditMode] = useState(false);
  const [showAllDone, setShowAllDone] = useState(false);
  const [newNoteKind, setNewNoteKind] = useState<BotNoteKind>('lesson');
  const [newNoteContent, setNewNoteContent] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const [editingNoteKind, setEditingNoteKind] = useState<BotNoteKind>('lesson');
  const [savingNoteEdit, setSavingNoteEdit] = useState(false);
  const isDesktop = isDesktopApp();

  useEffect(() => {
    if (!draft?.id) {
      setBotNotes([]);
      setBotActivity(null);
      return;
    }
    let cancelled = false;
    setLoadingActivity(true);
    void api
      .listBotNotes(draft.id)
      .then((res) => {
        if (!cancelled) setBotNotes(res.notes || []);
      })
      .catch(() => {
        if (!cancelled) setBotNotes([]);
      });
    void api
      .getBotActivity(draft.id)
      .then((res) => {
        if (!cancelled) setBotActivity(res);
      })
      .catch(() => {
        if (!cancelled) setBotActivity(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingActivity(false);
      });
    void api
      .listConnectors()
      .then((res) => {
        if (!cancelled) setConnectors(res.connectors || []);
      })
      .catch(() => {
        if (!cancelled) setConnectors([]);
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
      capabilityPolicy: bot.capabilityPolicy || { ...DEFAULT_BOT_CAPABILITY_POLICY },
      mcpPolicy: bot.mcpPolicy || { ...DEFAULT_BOT_MCP_POLICY },
      avatarConfig: resolveBotAvatarConfig(bot.avatarStyle, bot.avatarConfig, bot.roleType === 'coordinator')
    });
    setSkillPickerOpen(false);
    setSkillSearch('');
    setDelegatePickerOpen(false);
    setKbPickerOpen(false);
    setDressUpOpen(false);
    setAdvancedOpen(false);
    setRawToolsOpen(false);
    setNoteTab('done');
    setNoteEditMode(false);
    setShowAllDone(false);
    setEditingNoteId(null);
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
        capabilityPolicy: draft.capabilityPolicy,
        mcpPolicy: draft.mcpPolicy,
        kbIds: draft.kbIds,
        validatorName: draft.validatorName,
        maxTurns: draft.maxTurns,
        enabled: draft.enabled
      });
      setDraft(res.bot);
      await onRefreshBots();
      detailAvatarRef.current?.play('nod', 1);
      onNotify(`已保存「${res.bot.name}」的配置`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存助手配置失败', 'error');
    } finally {
      setSavingBot(false);
    }
  };

  const handleResetBotDefaults = async () => {
    if (!draft || !draft.isBuiltin) return;
    setResettingBot(true);
    try {
      const res = await api.resetBotDefaults(draft.id);
      setDraft({
        ...res.bot,
        avatarConfig: resolveBotAvatarConfig(res.bot.avatarStyle, res.bot.avatarConfig, res.bot.roleType === 'coordinator')
      });
      await onRefreshBots();
      detailAvatarRef.current?.play('nod', 1);
      onNotify(`已恢复「${res.bot.name}」的默认职责与能力策略（你的笔记和自选模型已完整保留）`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '重置默认配置失败', 'error');
    } finally {
      setResettingBot(false);
    }
  };

  const handleCancelDraft = () => {
    if (!draft) return;
    const saved = bots.find((b) => b.id === draft.id);
    if (saved) {
      setDraft({
        ...saved,
        capabilityPolicy: saved.capabilityPolicy || { ...DEFAULT_BOT_CAPABILITY_POLICY },
        mcpPolicy: saved.mcpPolicy || { ...DEFAULT_BOT_MCP_POLICY },
        avatarConfig: resolveBotAvatarConfig(saved.avatarStyle, saved.avatarConfig, saved.roleType === 'coordinator')
      });
      onNotify('已还原未保存的修改');
    }
  };

  const handleJumpActivity = (item: BotActivityItemDTO) => {
    if (!item.jumpTarget) return;
    if (item.jumpTarget.kind === 'channel') {
      void onOpenChannel?.(item.jumpTarget.id);
    } else if (item.jumpTarget.kind === 'session') {
      void onOpenSession?.(item.jumpTarget.id);
    }
  };

  const formatMonthDay = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}-${dd}`;
  };

  const formatSessionClock = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    return formatMonthDay(iso);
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
                        motion="alive"
                        state="working"
                        seed={r.id}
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
                <BotAvatar
                  avatarConfig={quickPreviewAvatar}
                  size={56}
                  motion="interactive"
                  follow="local"
                  seed="quick-create"
                  avatarRef={quickAvatarRef}
                />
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
                    onChange={(next) => {
                      reactToAvatarChange(quickAvatarRef, quickPreviewAvatar, next);
                      setQuickCustomAvatar(next);
                    }}
                    onAutoMatch={() => {
                      setQuickCustomAvatar(null);
                      quickAvatarRef.current?.play('nod', 1);
                    }}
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

        {subView === 'bot-detail' && draft && (() => {
          const capPolicy = draft.capabilityPolicy || DEFAULT_BOT_CAPABILITY_POLICY;
          const mcpPolicy = draft.mcpPolicy || DEFAULT_BOT_MCP_POLICY;
          const doneItems = botActivity?.doneItems || [];
          const recentSessions = botActivity?.recentSessions || [];
          const learnedNotes = botNotes.filter((n) => n.kind === 'rule' || n.kind === 'lesson');
          const bgNotes = botNotes.filter((n) => n.kind === 'background');
          const visibleDoneItems = showAllDone ? doneItems : doneItems.slice(0, 4);
          const hiddenDoneCount = Math.max(0, doneItems.length - 4);
          const visibleCapGroups = BOT_CAPABILITY_GROUPS.filter((g) => !g.desktopOnly || isDesktop);
          const filteredPickerSkills = skillItems.filter((s) => {
            if (draft.skillIds.includes(s.id) || draft.skillIds.includes(s.slug)) return false;
            const q = skillSearch.trim().toLowerCase();
            if (!q) return true;
            return (
              s.label.toLowerCase().includes(q) ||
              s.slug.toLowerCase().includes(q) ||
              s.desc.toLowerCase().includes(q) ||
              (s.domainLabel || '').toLowerCase().includes(q)
            );
          });
          const updateCapMode = (key: BotCapabilityKey, mode: CapabilityAccessMode) => {
            setDraft({
              ...draft,
              capabilityPolicy: { ...capPolicy, [key]: mode }
            });
          };

          return (
            <div className="telo-bot-config-wrap telo-bot-config-mira">
              {/* Top Action Header Bar (Avatar + Name + Role Pill | Reset · Cancel · Save · Message) */}
              <div className="telo-bot-topbar">
                <div className="telo-bot-topbar-left">
                  <BotAvatar
                    styleKey={draft.avatarStyle}
                    avatarConfig={draft.avatarConfig}
                    text={draft.avatarText}
                    size={34}
                    isCoordinator={draft.roleType === 'coordinator'}
                    seed={draft.id}
                  />
                  <h2>{draft.name || '未命名助手'}</h2>
                  <span className="telo-bot-role-pill">
                    {draft.roleType === 'coordinator' ? '总管' : '助手'}
                  </span>
                </div>
                <div className="telo-bot-topbar-actions">
                  {draft.isBuiltin && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={resettingBot}
                      onClick={() => void handleResetBotDefaults()}
                      title="恢复内置默认职责、技能与能力策略（保留你的笔记与自选模型）"
                    >
                      {resettingBot ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}
                      重置默认
                    </button>
                  )}
                  <button type="button" className="btn sm ghost" onClick={handleCancelDraft}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={savingBot}
                    onClick={() => void handleSaveBot()}
                  >
                    {savingBot ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                    保存
                  </button>
                  <button type="button" className="btn sm" onClick={() => void onOpenBotDm(draft)}>
                    <MessageSquare size={13} />
                    发消息
                  </button>
                </div>
              </div>

              {/* Top Strip: 它的会话 (Recent Sessions / Runs with 1-Click Jump) */}
              <section className="telo-bot-sessions-sec">
                <div className="telo-bot-sec-head">
                  <span className="telo-bot-sec-label">它的会话</span>
                  <span className="telo-bot-sec-stat">
                    为你办 {botActivity?.runningCount ?? 0} 件 · 已完成 {botActivity?.completedCount ?? 0} 件
                  </span>
                </div>
                {loadingActivity && !botActivity ? (
                  <div className="telo-bot-sessions-empty">正在读取近期会话…</div>
                ) : recentSessions.length === 0 ? (
                  <div className="telo-bot-sessions-empty">
                    还没有处理过任务，点右上角「发消息」就可以开工
                  </div>
                ) : (
                  <div className="telo-bot-sessions-strip">
                    {recentSessions.map((item) => (
                      <button
                        key={item.runId}
                        type="button"
                        className={`telo-bot-session-card ${item.jumpTarget ? 'clickable' : ''}`}
                        disabled={!item.jumpTarget}
                        onClick={() => handleJumpActivity(item)}
                        title={item.summary || item.title}
                      >
                        <BotAvatar
                          styleKey={draft.avatarStyle}
                          avatarConfig={draft.avatarConfig}
                          text={draft.avatarText}
                          size={30}
                          isCoordinator={draft.roleType === 'coordinator'}
                          seed={draft.id}
                        />
                        <div className="telo-bot-session-body">
                          <div className="telo-bot-session-title">{item.title}</div>
                          <div className="telo-bot-session-meta">
                            {item.status === 'running' ? (
                              <span className="telo-bot-session-status running">
                                <Loader2 size={11} className="spin" /> 执行中
                              </span>
                            ) : (
                              <span className="telo-bot-session-status done">
                                <CheckCircle2 size={11} /> 已完成 · {item.sourceLabel}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="telo-bot-session-time">{formatSessionClock(item.startedAt)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Settings Section Heading */}
              <div className="telo-bot-sec-head" style={{ marginTop: 2 }}>
                <span className="telo-bot-sec-label strong">设置</span>
              </div>

              {/* Hero Card: Left Identity + Right Ultra-Light Single Duty Box + Collapsible Advanced Params */}
              <section className="telo-config-card telo-bot-hero-card">
                <div className="telo-bot-hero-grid">
                  <div className="telo-bot-hero-id">
                    <div className="telo-bot-hero-avatar-wrap">
                      <BotAvatar
                        styleKey={draft.avatarStyle}
                        avatarConfig={draft.avatarConfig}
                        text={draft.avatarText}
                        size={58}
                        isCoordinator={draft.roleType === 'coordinator'}
                        motion="interactive"
                        follow="local"
                        seed={draft.id}
                        avatarRef={detailAvatarRef}
                      />
                      {draft.roleType !== 'coordinator' && (
                        <button
                          type="button"
                          className={`telo-avatar-edit-badge ${dressUpOpen ? 'active' : ''}`}
                          onClick={() => setDressUpOpen((v) => !v)}
                          title="小猩猩换装与配色"
                          aria-label="小猩猩换装与配色"
                        >
                          <Sparkles size={11} />
                        </button>
                      )}
                    </div>
                    <div className="telo-bot-hero-id-fields">
                      <input
                        className="telo-bot-name-input"
                        value={draft.name}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            name: e.target.value,
                            avatarText: e.target.value.slice(0, 1) || draft.avatarText
                          })
                        }
                        placeholder="助手名称（建议 2-5 字）"
                      />
                      <div className="telo-bot-hero-subrow">
                        <input
                          className="field-input sm telo-bot-short-input"
                          value={draft.shortTitle}
                          onChange={(e) => setDraft({ ...draft, shortTitle: e.target.value })}
                          placeholder="一句话岗位定位"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="telo-bot-hero-duty">
                    <div className="telo-bot-duty-label">
                      <span>职责</span>
                      <span className="telo-optional-pill">选填</span>
                      <span className="telo-bot-duty-hint">
                        每次开工都会带上，Telo Bot 也按这段分配工作
                      </span>
                    </div>
                    <textarea
                      className="field-textarea telo-bot-duty-textarea"
                      rows={4}
                      value={draft.duty}
                      onChange={(e) => setDraft({ ...draft, duty: e.target.value })}
                      placeholder="一句话说清它负责什么、从哪做到哪；写得越轻越准，具体套路交给下面的技能。"
                    />
                  </div>
                </div>

                {dressUpOpen && draft.roleType !== 'coordinator' && (
                  <div className="telo-bot-dressup-drawer">
                    <div className="telo-color-dots" style={{ marginBottom: 8 }}>
                      {BOT_AVATAR_PALETTES.slice(1, 10).map((p) => {
                        const cur = resolveBotAvatarConfig(draft.avatarStyle, draft.avatarConfig);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`telo-color-pick ${cur.palette === p.id ? 'active' : ''}`}
                            title={p.label}
                            onClick={() => {
                              const nextCfg = { ...cur, palette: p.id };
                              reactToAvatarChange(detailAvatarRef, cur, nextCfg);
                              setDraft({
                                ...draft,
                                avatarStyle: p.styleKey,
                                avatarConfig: nextCfg
                              });
                            }}
                          >
                            <BotAvatar avatarConfig={{ ...cur, palette: p.id }} size={20} />
                          </button>
                        );
                      })}
                    </div>
                    <AvatarDressUpPanel
                      value={resolveBotAvatarConfig(draft.avatarStyle, draft.avatarConfig)}
                      onChange={(next) => {
                        const prevCfg = resolveBotAvatarConfig(draft.avatarStyle, draft.avatarConfig);
                        reactToAvatarChange(detailAvatarRef, prevCfg, next);
                        setDraft({
                          ...draft,
                          avatarStyle: paletteToAvatarStyle(next.palette),
                          avatarConfig: next
                        });
                      }}
                      onAutoMatch={() => {
                        const matched = synthesizeBotAvatarFromText(`${draft.name} ${draft.shortTitle} ${draft.duty}`);
                        detailAvatarRef.current?.play('nod', 1);
                        setDraft({
                          ...draft,
                          avatarStyle: matched.avatarStyle,
                          avatarConfig: matched.avatarConfig
                        });
                      }}
                    />
                  </div>
                )}

                {/* Collapsible Advanced Execution Parameters (replaces the old 5-textarea wall) */}
                <div className="telo-bot-adv-wrap">
                  <button
                    type="button"
                    className="telo-bot-adv-toggle"
                    onClick={() => setAdvancedOpen((v) => !v)}
                  >
                    {advancedOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    <span>高级执行参数（开工前提、验收标尺、铁律、执行路径与步数上限）</span>
                  </button>
                  {advancedOpen && (
                    <div className="telo-bot-adv-body">
                      <div className="telo-config-field">
                        <label className="telo-cfg-label">
                          开工必查前提 <span>背景笔记里已有就不问，缺了真做不下去才问</span>
                        </label>
                        <textarea
                          className="field-textarea"
                          rows={2}
                          value={draft.requiredPremises || ''}
                          onChange={(e) => setDraft({ ...draft, requiredPremises: e.target.value })}
                          placeholder="例如：省份/学校与年份；背景里有就不问，缺了才问并记进背景。"
                        />
                      </div>
                      <div className="telo-config-field">
                        <label className="telo-cfg-label">
                          完工验收标准 <span>做到什么才准交差，总管派活后也会按此核验</span>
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
                          判断品味与底线 <span>3～5 条最关键的边界要求</span>
                        </label>
                        <textarea
                          className="field-textarea"
                          rows={2}
                          value={draft.backgroundNotes}
                          onChange={(e) => setDraft({ ...draft, backgroundNotes: e.target.value })}
                        />
                      </div>
                      <div className="telo-bot-adv-row3">
                        <div className="telo-config-field" style={{ flex: 2 }}>
                          <label className="telo-cfg-label">执行路径</label>
                          <input
                            className="field-input sm"
                            value={draft.workflowHint}
                            onChange={(e) => setDraft({ ...draft, workflowHint: e.target.value })}
                            placeholder="例如：查背景与资料 → 实算成稿 → 质检交付"
                          />
                        </div>
                        <div className="telo-config-field" style={{ flex: 1 }}>
                          <label className="telo-cfg-label">离线质检脚本</label>
                          <select
                            className="telo-cfg-select"
                            value={draft.validatorName || ''}
                            onChange={(e) => setDraft({ ...draft, validatorName: e.target.value || null })}
                          >
                            <option value="">无强制校验</option>
                            <option value="check_plan">人培规范校验</option>
                            <option value="lesson_check">教案结构校验</option>
                            <option value="deck_check">课件大纲校验</option>
                            <option value="review_check">评审规范校验</option>
                          </select>
                        </div>
                        <div className="telo-config-field" style={{ width: 96, flex: '0 0 auto' }}>
                          <label className="telo-cfg-label">步数上限</label>
                          <input
                            type="number"
                            min={2}
                            max={30}
                            className="field-input sm"
                            value={draft.maxTurns}
                            onChange={(e) => setDraft({ ...draft, maxTurns: Number(e.target.value) || 12 })}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Two-Column Asymmetric Body (Mira Layout: Left 1.35fr | Right 1fr) */}
              <div className="telo-bot-two-col">
                {/* LEFT COLUMN: Model & Reasoning -> Collaboration & Capabilities -> Unified 3-Tab Notes */}
                <div className="telo-bot-col-main">
                  {/* Card: 模型与推理 */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title">模型与推理</div>
                    <section className="telo-config-card telo-bot-kv-card">
                      <div className="telo-bot-kv-row">
                        <span className="telo-bot-kv-label">模型</span>
                        <select
                          className="telo-cfg-select telo-bot-kv-select"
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
                      <div className="telo-bot-kv-row">
                        <span className="telo-bot-kv-label">推理强度</span>
                        <select
                          className="telo-cfg-select telo-bot-kv-select"
                          value={draft.thinkingLevel}
                          onChange={(e) =>
                            setDraft({ ...draft, thinkingLevel: e.target.value as ThinkingLevel | 'default' })
                          }
                        >
                          <option value="default">默认</option>
                          <option value="off">关闭</option>
                          <option value="low">轻度</option>
                          <option value="medium">标准</option>
                          <option value="high">深度</option>
                        </select>
                      </div>
                    </section>
                  </div>

                  {/* Card: 协作与能力 */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title">协作与能力</div>
                    <section className="telo-config-card telo-bot-kv-card">
                      {/* 可以调用 */}
                      <div className="telo-bot-collab-row">
                        <span className="telo-bot-kv-label">可以调用</span>
                        <div className="telo-bot-collab-body">
                          <div className="telo-pill-wrap">
                            {draft.allowedDelegateBotIds.length === 0 ? (
                              <span className="telo-muted-inline">不调用别的助手</span>
                            ) : draft.allowedDelegateBotIds.includes('*') ? (
                              <span className="telo-skill-chip">
                                全部已安装助手
                                <button
                                  type="button"
                                  aria-label="取消全量委派"
                                  onClick={() => setDraft({ ...draft, allowedDelegateBotIds: [] })}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ) : (
                              draft.allowedDelegateBotIds.map((slugOrId) => {
                                const targetBot = bots.find((b) => b.slug === slugOrId || b.id === slugOrId);
                                return (
                                  <span key={slugOrId} className="telo-skill-chip">
                                    {targetBot?.name || slugOrId}
                                    <button
                                      type="button"
                                      aria-label={`移除 ${targetBot?.name || slugOrId}`}
                                      onClick={() => toggleDraftArray('allowedDelegateBotIds', slugOrId)}
                                    >
                                      <X size={11} />
                                    </button>
                                  </span>
                                );
                              })
                            )}
                            <button
                              type="button"
                              className="telo-add-chip-btn"
                              onClick={() => setDelegatePickerOpen((o) => !o)}
                            >
                              <Plus size={12} /> 添加
                            </button>
                          </div>
                          {delegatePickerOpen && (
                            <div className="telo-inline-picker">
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
                                    (draft.allowedDelegateBotIds.includes(b.slug) ||
                                      draft.allowedDelegateBotIds.includes(b.id));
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
                                      {checked && <Check size={11} />}
                                      {b.name}
                                    </button>
                                  );
                                })}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 技能 */}
                      <div className="telo-bot-collab-row">
                        <span className="telo-bot-kv-label">技能</span>
                        <div className="telo-bot-collab-body">
                          <div className="telo-pill-wrap">
                            {draft.skillIds.length === 0 && (
                              <span className="telo-muted-inline">未单独绑定技能（按右侧「未选技能」策略运行）</span>
                            )}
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
                            <div className="telo-skill-picker-box">
                              <div className="telo-skill-picker-search">
                                <Search size={13} />
                                <input
                                  value={skillSearch}
                                  onChange={(e) => setSkillSearch(e.target.value)}
                                  placeholder={`搜索可用技能（共 ${skillItems.length} 项）…`}
                                />
                              </div>
                              <div className="telo-skill-picker">
                                {filteredPickerSkills.length === 0 ? (
                                  <div className="telo-muted-hint" style={{ padding: '8px 6px' }}>
                                    没有匹配的待选技能
                                  </div>
                                ) : (
                                  filteredPickerSkills.map((s) => (
                                    <button
                                      key={s.id}
                                      type="button"
                                      className="telo-skill-pick-item"
                                      onClick={() => toggleDraftArray('skillIds', s.slug)}
                                    >
                                      <div className="telo-skill-pick-head">
                                        <strong>{s.label}</strong>
                                        {s.domainLabel && <span className="telo-skill-domain-tag">{s.domainLabel}</span>}
                                      </div>
                                      <small>{s.desc}</small>
                                    </button>
                                  ))
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 知识库 */}
                      <div className="telo-bot-collab-row">
                        <span className="telo-bot-kv-label">知识库</span>
                        <div className="telo-bot-collab-body">
                          {knowledgeBases.length === 0 ? (
                            <span className="telo-muted-inline">暂无知识库，可在左侧「知识库」新建后挂载</span>
                          ) : (
                            <>
                              <div className="telo-pill-wrap">
                                {draft.kbIds.length === 0 && (
                                  <span className="telo-muted-inline">未绑定专属知识库</span>
                                )}
                                {draft.kbIds.map((kid) => {
                                  const kb = knowledgeBases.find((k) => k.id === kid);
                                  if (!kb) return null;
                                  return (
                                    <span key={kid} className="telo-skill-chip">
                                      {kb.name}
                                      <button
                                        type="button"
                                        aria-label={`移除 ${kb.name}`}
                                        onClick={() => toggleDraftArray('kbIds', kid)}
                                      >
                                        <X size={11} />
                                      </button>
                                    </span>
                                  );
                                })}
                                <button
                                  type="button"
                                  className="telo-add-chip-btn"
                                  onClick={() => setKbPickerOpen((o) => !o)}
                                >
                                  <Plus size={12} /> 添加
                                </button>
                              </div>
                              {kbPickerOpen && (
                                <div className="telo-inline-picker">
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
                            </>
                          )}
                        </div>
                      </div>

                      {/* MCP 服务器 */}
                      <div className="telo-bot-collab-row">
                        <span className="telo-bot-kv-label">MCP 服务器</span>
                        <div className="telo-bot-collab-body">
                          <select
                            className="telo-cfg-select telo-bot-mcp-select"
                            value={mcpPolicy.mode}
                            onChange={(e) => {
                              const nextMode = e.target.value as 'all' | 'none' | 'selected';
                              setDraft({
                                ...draft,
                                mcpPolicy:
                                  nextMode === 'selected'
                                    ? {
                                        mode: 'selected',
                                        connectorIds:
                                          mcpPolicy.mode === 'selected' ? mcpPolicy.connectorIds : []
                                      }
                                    : { mode: nextMode }
                              });
                            }}
                          >
                            <option value="all">全部（和普通会话一样）</option>
                            <option value="selected">仅使用以下选中的连接器</option>
                            <option value="none">禁用全部 MCP 连接器</option>
                          </select>
                          {mcpPolicy.mode === 'selected' && (
                            <div className="telo-inline-picker" style={{ marginTop: 8 }}>
                              {connectors.length === 0 ? (
                                <span className="telo-muted-inline">
                                  暂未配置外部 MCP 连接器，可在「设置 → 工具与连接器」添加
                                </span>
                              ) : (
                                connectors.map((c) => {
                                  const on = mcpPolicy.connectorIds.includes(c.id);
                                  return (
                                    <button
                                      key={c.id}
                                      type="button"
                                      className={`telo-chip-toggle ${on ? 'active' : ''}`}
                                      onClick={() => {
                                        const nextIds = on
                                          ? mcpPolicy.connectorIds.filter((x) => x !== c.id)
                                          : [...mcpPolicy.connectorIds, c.id];
                                        setDraft({
                                          ...draft,
                                          mcpPolicy: { mode: 'selected', connectorIds: nextIds }
                                        });
                                      }}
                                    >
                                      {on && <Check size={11} />}
                                      {c.name}
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </section>
                  </div>

                  {/* Card: 笔记 (Unified 3-Tab: 做过的 | 学到的 | 背景 + 编辑) */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title-row">
                      <span className="telo-bot-block-title">笔记</span>
                      <span className="telo-bot-block-sub">
                        它自己记的：做完的活、被纠正过的、这个空间的来龙去脉
                      </span>
                    </div>
                    <section className="telo-config-card telo-bot-notes-card">
                      <div className="telo-notes-tabs-bar">
                        <div className="telo-notes-tabs">
                          <button
                            type="button"
                            className={`telo-notes-tab ${noteTab === 'done' ? 'active' : ''}`}
                            onClick={() => {
                              setNoteTab('done');
                              setEditingNoteId(null);
                            }}
                          >
                            做过的 <span>{doneItems.length}</span>
                          </button>
                          <button
                            type="button"
                            className={`telo-notes-tab ${noteTab === 'learned' ? 'active' : ''}`}
                            onClick={() => {
                              setNoteTab('learned');
                              setNewNoteKind('lesson');
                              setEditingNoteId(null);
                            }}
                          >
                            学到的 <span>{learnedNotes.length}</span>
                          </button>
                          <button
                            type="button"
                            className={`telo-notes-tab ${noteTab === 'background' ? 'active' : ''}`}
                            onClick={() => {
                              setNoteTab('background');
                              setNewNoteKind('background');
                              setEditingNoteId(null);
                            }}
                          >
                            背景 <span>{bgNotes.length}</span>
                          </button>
                        </div>
                        <button
                          type="button"
                          className={`btn xs ghost telo-notes-edit-btn ${noteEditMode ? 'active' : ''}`}
                          onClick={() => {
                            setNoteEditMode((v) => !v);
                            setEditingNoteId(null);
                          }}
                        >
                          <Pencil size={12} />
                          {noteEditMode ? '完成' : '编辑'}
                        </button>
                      </div>

                      {noteTab === 'done' && (
                        <div className="telo-notes-list">
                          {doneItems.length === 0 ? (
                            <div className="telo-notes-empty">
                              还没有已完成的任务记录，给它派个活就会自动记在这里。
                            </div>
                          ) : (
                            <>
                              {visibleDoneItems.map((item) => (
                                <div key={item.runId} className="telo-notes-done-row">
                                  <span className="telo-notes-date">{formatMonthDay(item.startedAt)}</span>
                                  <div className="telo-notes-done-main">
                                    <div className="telo-notes-done-title">{item.title}</div>
                                    {item.summary && item.summary !== item.title && (
                                      <div className="telo-notes-done-summary">{item.summary}</div>
                                    )}
                                  </div>
                                  <div className="telo-notes-done-right">
                                    {item.jumpTarget ? (
                                      <button
                                        type="button"
                                        className="telo-notes-jump-link"
                                        onClick={() => handleJumpActivity(item)}
                                      >
                                        {item.sourceLabel} <ChevronRight size={12} />
                                      </button>
                                    ) : (
                                      <span className="telo-notes-jump-muted">{item.sourceLabel}</span>
                                    )}
                                    {noteEditMode && (
                                      <button
                                        type="button"
                                        className="icon-btn danger"
                                        style={{ width: 22, height: 22 }}
                                        title="从「做过的」列表中移除"
                                        onClick={async () => {
                                          try {
                                            await api.hideBotActivityItem(draft.id, item.runId);
                                            setBotActivity((prev) =>
                                              prev
                                                ? {
                                                    ...prev,
                                                    doneItems: prev.doneItems.filter((x) => x.runId !== item.runId)
                                                  }
                                                : prev
                                            );
                                            onNotify('已从「做过的」列表中隐藏该记录');
                                          } catch (err) {
                                            onNotify(err instanceof ApiError ? err.message : '操作失败', 'error');
                                          }
                                        }}
                                      >
                                        <Trash2 size={11} />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              ))}
                              {hiddenDoneCount > 0 && (
                                <button
                                  type="button"
                                  className="telo-notes-more-btn"
                                  onClick={() => setShowAllDone((v) => !v)}
                                >
                                  {showAllDone ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                  <span>{showAllDone ? '收起更早记录' : `更早的 ${hiddenDoneCount} 件`}</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      {(noteTab === 'learned' || noteTab === 'background') && (() => {
                        const activeList = noteTab === 'learned' ? learnedNotes : bgNotes;
                        return (
                          <div className="telo-notes-list">
                            {activeList.length === 0 ? (
                              <div className="telo-notes-empty">
                                {noteTab === 'learned'
                                  ? '你在对话里纠正它的习惯（如「以后/下次…」）会自动记到这里，也可以在下方手动补充。'
                                  : '常驻背景与已确认口径记在这里，下次开工自动复用，不用重复追问。'}
                              </div>
                            ) : (
                              activeList.map((note) => {
                                const isEditing = editingNoteId === note.id;
                                return (
                                  <div
                                    key={note.id}
                                    className="telo-notes-item-row"
                                    title={note.sourceQuote ? `原话：${note.sourceQuote}` : undefined}
                                  >
                                    <span className="telo-notes-date">{formatMonthDay(note.updatedAt)}</span>
                                    <div className="telo-notes-item-body">
                                      {isEditing ? (
                                        <div className="telo-notes-inline-edit">
                                          {noteTab === 'learned' && (
                                            <select
                                              className="telo-cfg-select"
                                              style={{ width: 82, flex: '0 0 auto' }}
                                              value={editingNoteKind}
                                              onChange={(e) => setEditingNoteKind(e.target.value as BotNoteKind)}
                                            >
                                              <option value="rule">规矩</option>
                                              <option value="lesson">教训</option>
                                              <option value="background">背景</option>
                                            </select>
                                          )}
                                          <input
                                            className="field-input sm"
                                            style={{ flex: 1 }}
                                            value={editingNoteText}
                                            onChange={(e) => setEditingNoteText(e.target.value)}
                                          />
                                          <button
                                            type="button"
                                            className="btn xs primary"
                                            disabled={savingNoteEdit || editingNoteText.trim().length < 3}
                                            onClick={async () => {
                                              setSavingNoteEdit(true);
                                              try {
                                                const res = await api.updateBotNote(draft.id, note.id, {
                                                  kind: editingNoteKind,
                                                  content: editingNoteText.trim()
                                                });
                                                setBotNotes((prev) =>
                                                  prev.map((item) => (item.id === note.id ? res.note : item))
                                                );
                                                setEditingNoteId(null);
                                                onNotify('已更新笔记');
                                              } catch (err) {
                                                onNotify(err instanceof ApiError ? err.message : '更新失败', 'error');
                                              } finally {
                                                setSavingNoteEdit(false);
                                              }
                                            }}
                                          >
                                            保存
                                          </button>
                                          <button
                                            type="button"
                                            className="btn xs ghost"
                                            onClick={() => setEditingNoteId(null)}
                                          >
                                            取消
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="telo-notes-item-text">
                                          {noteTab === 'learned' && (
                                            <span className={`telo-note-kind-pill ${note.kind}`}>
                                              {note.kind === 'rule' ? '规矩' : '教训'}
                                            </span>
                                          )}
                                          <span>{note.content}</span>
                                        </div>
                                      )}
                                    </div>
                                    {noteEditMode && !isEditing && (
                                      <div className="telo-notes-item-actions">
                                        <button
                                          type="button"
                                          className="icon-btn"
                                          style={{ width: 22, height: 22 }}
                                          title="编辑这条笔记"
                                          onClick={() => {
                                            setEditingNoteId(note.id);
                                            setEditingNoteText(note.content);
                                            setEditingNoteKind(note.kind);
                                          }}
                                        >
                                          <Pencil size={11} />
                                        </button>
                                        <button
                                          type="button"
                                          className="icon-btn danger"
                                          style={{ width: 22, height: 22 }}
                                          title="删除这条笔记"
                                          onClick={async () => {
                                            try {
                                              await api.deleteBotNote(draft.id, note.id);
                                              setBotNotes((prev) => prev.filter((item) => item.id !== note.id));
                                              onNotify('已删除该条笔记');
                                            } catch (err) {
                                              onNotify(err instanceof ApiError ? err.message : '删除失败', 'error');
                                            }
                                          }}
                                        >
                                          <Trash2 size={11} />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })
                            )}

                            {/* Quick Add Note Bar */}
                            <div className="telo-notes-add-bar">
                              {noteTab === 'learned' && (
                                <select
                                  className="telo-cfg-select"
                                  style={{ width: 84, flex: '0 0 auto' }}
                                  value={newNoteKind === 'background' ? 'lesson' : newNoteKind}
                                  onChange={(e) => setNewNoteKind(e.target.value as BotNoteKind)}
                                >
                                  <option value="rule">规矩</option>
                                  <option value="lesson">教训</option>
                                </select>
                              )}
                              <input
                                className="field-input sm"
                                style={{ flex: 1 }}
                                placeholder={
                                  noteTab === 'background'
                                    ? '补充一条长期背景（如：本校高职三年制总学分固定 145、代码主仓在 D:/Work）'
                                    : '记一条规矩或踩坑教训（如：查省市政策前先核省份和年份）'
                                }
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
                                    const kindToSave: BotNoteKind =
                                      noteTab === 'background'
                                        ? 'background'
                                        : newNoteKind === 'rule'
                                          ? 'rule'
                                          : 'lesson';
                                    const res = await api.saveBotNote(draft.id, {
                                      kind: kindToSave,
                                      content: newNoteContent.trim()
                                    });
                                    setBotNotes((prev) => [res.note, ...prev.filter((n) => n.id !== res.note.id)]);
                                    setNewNoteContent('');
                                    onNotify(`已记入「${draft.name}」${noteTab === 'background' ? '背景' : '学到的'}笔记`);
                                  } catch (err) {
                                    onNotify(err instanceof ApiError ? err.message : '保存失败', 'error');
                                  } finally {
                                    setAddingNote(false);
                                  }
                                }}
                              >
                                {addingNote ? <Loader2 size={11} className="spin" /> : <Plus size={11} />}
                                添加
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </section>
                  </div>
                </div>

                {/* RIGHT COLUMN: Workspace & Scope -> Built-in Tools & Unselected Skills -> Status & Management */}
                <div className="telo-bot-col-side">
                  {/* Card: 工作区与范围 */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title">工作区与范围</div>
                    <section className="telo-config-card telo-bot-kv-card">
                      <div className="telo-bot-kv-row">
                        <span className="telo-bot-kv-label">工作区</span>
                        <div className="telo-bot-ws-control">
                          <select
                            className="telo-cfg-select telo-bot-kv-select"
                            value={draft.defaultProjectId || ''}
                            onChange={(e) => setDraft({ ...draft, defaultProjectId: e.target.value || null })}
                          >
                            <option value="">自动使用专属工作区</option>
                            {projects
                              .filter((p) => !p.isBotWorkspace || p.ownerBotId === draft.id)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            className="icon-btn"
                            title="打开该助手默认工作区文件"
                            onClick={async () => {
                              try {
                                const res = await api.ensureBotWorkspace(draft.id);
                                onOpenBotWorkspace?.(res.workspace.projectId);
                              } catch (err) {
                                onNotify(err instanceof ApiError ? err.message : '打开工作区失败', 'error');
                              }
                            }}
                          >
                            <FolderOpen size={14} />
                          </button>
                        </div>
                      </div>
                      {isTeamSpaceMode && (
                        <div className="telo-bot-kv-row">
                          <span className="telo-bot-kv-label">给谁用</span>
                          <select
                            className="telo-cfg-select telo-bot-kv-select"
                            value={draft.visibility}
                            onChange={(e) =>
                              setDraft({ ...draft, visibility: e.target.value as BotDTO['visibility'] })
                            }
                          >
                            <option value="all">全员</option>
                            <option value="admins">仅管理员</option>
                            <option value="owner">仅自己</option>
                          </select>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Card: 内置工具与未选技能 */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title">内置工具与未选技能</div>
                    <div className="telo-bot-block-caption">
                      按需加载可省首轮 Token，禁用可防止助手误调用不需要的工具
                    </div>
                    <section className="telo-config-card telo-bot-cap-card">
                      {visibleCapGroups.map((grp) => (
                        <div key={grp.key} className="telo-bot-cap-row">
                          <div className="telo-bot-cap-info">
                            <div className="telo-bot-cap-name">{grp.label}</div>
                            <div className="telo-bot-cap-desc">{grp.description}</div>
                          </div>
                          <select
                            className={`telo-bot-cap-select mode-${capPolicy[grp.key]}`}
                            aria-label={grp.label}
                            value={capPolicy[grp.key]}
                            onChange={(e) => updateCapMode(grp.key, e.target.value as CapabilityAccessMode)}
                          >
                            <option value="enabled">默认开启</option>
                            <option value="on_demand">按需加载</option>
                            <option value="disabled">禁用</option>
                          </select>
                        </div>
                      ))}

                      <div className="telo-bot-raw-tools-foot">
                        <button
                          type="button"
                          className="telo-bot-adv-toggle"
                          onClick={() => setRawToolsOpen((v) => !v)}
                        >
                          <Wrench size={12} />
                          <span>
                            {rawToolsOpen ? '收起底层明细工具' : `展开底层明细工具 (${toolCatalog.length})`}
                          </span>
                        </button>
                        {rawToolsOpen && (
                          <div className="telo-bot-raw-tools-body">
                            <select
                              className="telo-cfg-select"
                              style={{ marginBottom: 10 }}
                              value={draft.toolMode}
                              onChange={(e) => setDraft({ ...draft, toolMode: e.target.value as 'all' | 'selected' })}
                            >
                              <option value="all">全部（和普通会话一样）</option>
                              <option value="selected">按岗位精准勾选（推荐）</option>
                            </select>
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
                        )}
                      </div>
                    </section>
                  </div>

                  {/* Card: 状态与管理 */}
                  <div className="telo-bot-block">
                    <div className="telo-bot-block-title">状态与管理</div>
                    <section className="telo-config-card telo-bot-kv-card">
                      <div className="telo-bot-status-row">
                        <div className="telo-bot-cap-info">
                          <div className="telo-bot-cap-name">启用</div>
                          <div className="telo-bot-cap-desc">
                            {draft.roleType === 'coordinator'
                              ? '空间总管始终保持开启以负责调度'
                              : '关掉后不再接任何活，配置和笔记都保留'}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={draft.enabled}
                          aria-label="启用此助手"
                          disabled={draft.roleType === 'coordinator'}
                          className={`telo-ios-switch ${draft.enabled ? 'on' : ''}`}
                          onClick={() => setDraft({ ...draft, enabled: !draft.enabled })}
                        >
                          <span className="telo-ios-switch-thumb" />
                        </button>
                      </div>

                      {draft.roleType !== 'coordinator' && (
                        <div className="telo-bot-status-row danger-row">
                          <div className="telo-bot-cap-info">
                            <div className="telo-bot-cap-name">
                              {draft.isBuiltin ? '移出成员列表' : '删除这个助手'}
                            </div>
                            <div className="telo-bot-cap-desc">
                              {draft.isBuiltin
                                ? '移出后可随时在「助手市场」重新加入'
                                : '删除后不可恢复，请谨慎操作'}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn xs danger"
                            onClick={() => void handleRemoveBot(draft)}
                          >
                            {draft.isBuiltin ? '移除' : '删除'}
                          </button>
                        </div>
                      )}
                    </section>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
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
