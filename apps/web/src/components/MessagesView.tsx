import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveRunSummaryDTO,
  BotAvatarStyle,
  BotDTO,
  BrowserStateDTO,
  ChannelAttachmentDTO,
  ChannelMessageDTO,
  ChatChannelDTO,
  ClarityRequestDTO,
  DelegateTraceItemDTO,
  KnowledgeBaseDTO,
  ProjectDTO,
  ResolveClarityRequest,
  SkillDTO,
  ToolApprovalDTO,
  ToolEventDTO,
  UserDTO,
  WikiNoticeDTO,
  WikiPageDTO,
  WorkspaceUpdateScope
} from '@teachcub/shared';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  MessageCircleQuestion,
  MoreHorizontal,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Users,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { deriveChannelApeState } from '../avatar/ape-state';
import { BotAvatar, GroupAvatarCollage } from './BotAvatar';
import { BtwSideCard, type BtwSideState } from './BtwSideCard';
import { ChatOutlineNav } from './ChatOutlineNav';
import { ApprovalCard } from './ChatWorkspace';
import { ClarityCard } from './ClarityCard';
import { FileTypeIcon, getNormalizedExt, isImageExt } from './FileTypeIcon';
import { RichMarkdown } from './RichMarkdown';
import { DeliverableFilesCard } from './DeliverableFilesCard';
import { KbSourcesBar, type CitationClickTarget } from './KbSourcesBar';
import {
  copyCleanMessageText,
  getActiveWorkingActionLabel,
  splitVisibleToolEvents,
  ToolStepsCollapseBar,
  WorkingStatusBar
} from './WorkingStatusBar';
import { AttachmentTray } from './AttachmentTray';
import { AttachmentIntentPills, ChatDragDropOverlay } from './AttachmentIntentPills';
import { notifyDesktop } from '../utils/desktop';
import {
  isSteerToolEvent,
  PromptQueueBar,
  SteeredPromptCard,
  type QueuedPromptItem
} from './PromptQueueBar';
import { loadPersistedPromptQueue, savePersistedPromptQueue } from '../utils/promptQueueStorage';
import {
  buildChatAttachmentRawUrl,
  buildProjectRawUrl,
  encodeAttachmentsIntoMessage,
  getAttachmentExt,
  isAttachmentImage,
  parseMessageAttachments,
  splitContentByClarities,
  stripAttachmentMarkerForPreview,
  type ChatAttachmentItem
} from '../utils/attachments';
import { formatRelativeTime } from '../utils/format';
import { resolveMessageDeliverables } from '../utils/deliverables';

interface MessagesViewProps {
  user: UserDTO;
  channels: ChatChannelDTO[];
  activeChannelId: string | null;
  installedBots: BotDTO[];
  skills?: SkillDTO[];
  projects: ProjectDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  wikiPages?: WikiPageDTO[];
  hasConfiguredProvider?: boolean;
  onOpenProviderSettings?: () => void;
  predictNextInput?: boolean;
  draftPrompt?: string;
  onConsumeDraftPrompt?: () => void;
  onSelectChannel: (channelId: string) => void;
  onChannelsChanged: () => Promise<void>;
  onOpenProjectPanel: (projectId: string, fileName?: string, fileId?: string) => void;
  onPreviewImage?: (image: { url: string; name: string; downloadUrl?: string }) => void;
  onOpenAttachmentPreview?: (att: ChatAttachmentItem) => void;
  onOpenBrowserPanel?: (projectId?: string) => void;
  onBrowserUpdated?: (state: BrowserStateDTO) => void;
  browserActive?: boolean;
  onProjectFilesChanged: (projectId: string) => void;
  onOpenWikiPage?: (pageId: string, conflictId?: string) => void;
  onOpenTaskSession?: (sessionId: string) => void;
  onClickCitation?: (target: CitationClickTarget) => void;
  onClickFileRef?: (fileName: string, projectId?: string | null) => void;
  onPreviewDeliverable?: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void;
  onOpenDeliverableFolder?: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void | Promise<void>;
  onWikiChanged?: () => Promise<void>;
  onWorkspaceUpdated?: (scopes: WorkspaceUpdateScope[]) => Promise<void> | void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const BOT_STARTER_PROMPTS: Record<string, string[]> = {
  'telo-bot': [
    '帮我盘点下当前空间有哪些助手、项目和知识库，我接下来想做一个新专题',
    '每天早上 9 点帮我整理一次本周待办和工作进展提醒',
    '我想修订专业人才培养方案，帮我拉起教研、表格和审核专家团一起做'
  ],
  'product-dev': [
    '帮我排查下电脑最近开网页慢、3100 端口被谁占用了，顺便看下磁盘空间（先只读诊断）',
    '我想做一个院系小工具，先帮我梳理需求并写一份清晰的一页纸 PRD',
    '帮我写个自动化脚本处理项目里的表格数据，跑通测试后把结果导出给我'
  ],
  'doc-writer': [
    '帮我起草一份正式工作通知，并按公文规范导出可直接用的 Word 文档',
    '把这段会议录音转写稿整理成正式会议纪要和三要素待办表'
  ],
  'sheet-analyst': [
    '帮我体检项目里的 Excel/CSV 数据表，用脚本精确算平合计与占比并导出汇总 .xlsx',
    '把这两张不同口径的统计表做跨表对账，列出差异明细并输出新表格'
  ],
  'slide-designer': [
    '把这份汇报材料提炼成 10 页 16:9 可编辑 .pptx 演示稿，每页带演讲者备注',
    '帮我检查并精简这份超长课件 PPT，去掉堆字并优化逻辑节奏'
  ],
  'web-builder': [
    '帮我做一个精致的单文件 HTML 活动专题页，支持在右侧浏览器直接预览和标注改稿',
    '把项目里的数据整理成一个可交互的 HTML 可视化数据看板'
  ],
  researcher: [
    '帮我查高职人才培养方案最新制订细则，列出核心硬指标并附官网原文链接',
    '对比分析 3 个主流方案的优缺点，整理成带出处的调研对比矩阵'
  ],
  reviewer: [
    '按评分红线帮我红队审校项目里的材料，逐条列出致命缺项和数字勾稽问题',
    '帮我核对正文、表格和附件里的数字口径是否前后一致'
  ],
  'teaching-expert': [
    '帮我编写《大数据与会计实务》规范课程教学大纲和第 1 讲可直接上课的授课讲义',
    '按知识模块和难度帮我出一套 100 分试卷（学生空白卷 + 教师答案解析卷分开导出）',
    '帮我批量批改项目里的学生作业，给出具体到错因的评语和全班高频错题讲评稿'
  ],
  'bid-specialist': [
    '帮我拆解这份招标文件：列出资格门槛、★/▲实质性条款、100 分评分细则表和可投性风险判断',
    '按评分细则一比一对位起草标书技术方案与评分索引表，缺材料统一标【待补充】并导出 Word',
    '交标前帮我做一次七大废标红线终检，脚本核平报价大小写合计并排查有没有串项目名'
  ],
  'legal-counsel': [
    '帮我逐条审查这份合同（先问我方立场和商业/高校口径），按高/中/低风险标出陷阱并给可直接替换的修订条款',
    '这份校企合作/横向科研协议里的知识产权归属和验收付款条款有没有坑？帮我出修改建议和谈判底线'
  ],
  'finance-specialist': [
    '帮我把项目里的银行流水和发票表做脚本精准交叉对账，标出缺票与差异明细并导出带公式的 Excel 台账',
    '帮我梳理报税（或科研经费序时进度与年底关账）关键节点，并设好每月自动推送的 Telo 定时提醒'
  ]
};

function getBotStarterPrompts(bot?: BotDTO): string[] {
  if (!bot) return [];
  if (BOT_STARTER_PROMPTS[bot.slug]) return BOT_STARTER_PROMPTS[bot.slug];
  const shortDuty = (bot.duty || '').replace(/^[「【]?[^：:]{1,12}[：:]/, '').trim().slice(0, 42);
  return [
    `先帮我看看当前项目或知识库里已有的相关材料，梳理下一步怎么做`,
    shortDuty ? `请围绕「${shortDuty}」先给我一个简明方案并列出需要我确认的前提` : `请先告诉我开工前需要我提供哪些前提信息`
  ];
}

export const MessagesView: React.FC<MessagesViewProps> = ({
  user,
  channels,
  activeChannelId,
  installedBots,
  skills = [],
  projects,
  knowledgeBases,
  wikiPages = [],
  hasConfiguredProvider = true,
  onOpenProviderSettings,
  predictNextInput = false,
  draftPrompt,
  onConsumeDraftPrompt,
  onSelectChannel,
  onChannelsChanged,
  onOpenProjectPanel,
  onPreviewImage,
  onOpenAttachmentPreview,
  onOpenBrowserPanel,
  onBrowserUpdated,
  browserActive = false,
  onProjectFilesChanged,
  onOpenWikiPage,
  onOpenTaskSession,
  onClickCitation,
  onClickFileRef,
  onPreviewDeliverable,
  onOpenDeliverableFolder,
  onWikiChanged,
  onWorkspaceUpdated,
  onNotify
}) => {
  const [search, setSearch] = useState('');
  const [messages, setMessages] = useState<ChannelMessageDTO[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [inputText, setInputText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentItem[]>([]);
  const [predictedNext, setPredictedNext] = useState('');
  const [streamingChannelId, setStreamingChannelId] = useState<string | null>(null);
  const streamingChannelIdRef = useRef<string | null>(null);
  streamingChannelIdRef.current = streamingChannelId;
  const [channelStreamError, setChannelStreamError] = useState<string | null>(null);
  const [justCompletedChannelId, setJustCompletedChannelId] = useState<string | null>(null);
  const completeSmileTimerRef = useRef<number | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [streamingBot, setStreamingBot] = useState<{
    botName: string;
    avatarStyle: BotAvatarStyle;
    avatarText: string;
  } | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingTools, setStreamingTools] = useState<ToolEventDTO[]>([]);
  const [streamingDelegates, setStreamingDelegates] = useState<DelegateTraceItemDTO[]>([]);
  const [streamingClarities, setStreamingClarities] = useState<ClarityRequestDTO[]>([]);
  const [resolvingClarityId, setResolvingClarityId] = useState<string | null>(null);
  const [streamingApprovals, setStreamingApprovals] = useState<ToolApprovalDTO[]>([]);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryStepsIds, setExpandedHistoryStepsIds] = useState<Record<string, boolean>>({});
  const [streamingStepsExpanded, setStreamingStepsExpanded] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  // @ mention & / slash command popup
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [slashIdx, setSlashIdx] = useState(0);

  // WeChat-style quote reply, prompt enhance & Teamily-style menu/delete
  const [replyToMsg, setReplyToMsg] = useState<ChannelMessageDTO | null>(null);
  const [btwState, setBtwState] = useState<BtwSideState | null>(null);
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ channel: ChatChannelDTO; x: number; y: number } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatChannelDTO | null>(null);
  const [deletingChannel, setDeletingChannel] = useState(false);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [enhanceUndoText, setEnhanceUndoText] = useState<string | null>(null);
  const msgScrollRef = useRef<HTMLDivElement | null>(null);
  const [queuedPromptsByChannel, setQueuedPromptsByChannel] = useState<Record<string, QueuedPromptItem[]>>(() =>
    loadPersistedPromptQueue(user.id, 'channels')
  );
  const queuedPromptsRef = useRef<Record<string, QueuedPromptItem[]>>(queuedPromptsByChannel);
  const [steeringQueueId, setSteeringQueueId] = useState<string | null>(null);

  useEffect(() => {
    const restored = loadPersistedPromptQueue(user.id, 'channels');
    setQueuedPromptsByChannel(restored);
    queuedPromptsRef.current = restored;
  }, [user.id]);

  const updateChannelQueue = (
    channelId: string,
    updater: (prev: QueuedPromptItem[]) => QueuedPromptItem[]
  ) => {
    setQueuedPromptsByChannel((prev) => {
      const current = prev[channelId] || [];
      const nextList = updater(current);
      const nextMap = { ...prev };
      if (nextList.length === 0) {
        delete nextMap[channelId];
      } else {
        nextMap[channelId] = nextList;
      }
      queuedPromptsRef.current = nextMap;
      savePersistedPromptQueue(user.id, 'channels', nextMap);
      return nextMap;
    });
  };
  const [railWidth, setRailWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('telo_msg_sidebar_w'));
      if (Number.isFinite(saved) && saved >= 210 && saved <= 460) return saved;
    } catch {
      // ignore
    }
    return 260;
  });
  const [resizingRail, setResizingRail] = useState(false);
  const railDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!railDragRef.current) return;
      const next = Math.min(460, Math.max(210, railDragRef.current.startWidth + (e.clientX - railDragRef.current.startX)));
      setRailWidth(next);
    };
    const onUp = () => {
      if (!railDragRef.current) return;
      railDragRef.current = null;
      setResizingRail(false);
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
      localStorage.setItem('telo_msg_sidebar_w', String(railWidth));
    } catch {
      // ignore
    }
  }, [railWidth]);

  const botAvatarByKey = useMemo(() => {
    const map = new Map<string, BotDTO['avatarConfig']>();
    for (const b of installedBots) {
      if (b.avatarConfig) {
        map.set(b.id, b.avatarConfig);
        map.set(b.name, b.avatarConfig);
      }
    }
    return map;
  }, [installedBots]);

  // Create group modal
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [groupProjectId, setGroupProjectId] = useState<string>('');
  const [groupKbIds, setGroupKbIds] = useState<string[]>([]);

  // Group settings drawer
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const [activeRunsByChannel, setActiveRunsByChannel] = useState<Record<string, ActiveRunSummaryDTO>>({});
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const messagesFetchSeqRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const attachRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const activeChannelIdRef = useRef<string | null>(activeChannelId);
  const predictSeqRef = useRef(0);
  const inputTextRef = useRef('');

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) || channels[0] || null,
    [channels, activeChannelId]
  );

  const activeChannelRunInfo = activeChannel ? activeRunsByChannel[activeChannel.id] ?? null : null;
  const isStreaming = Boolean(
    activeChannel && (streamingChannelId === activeChannel.id || activeChannelRunInfo)
  );

  // Detach local SSE readers on unmount WITHOUT aborting server-side background runs
  useEffect(() => {
    const controllers = abortControllersRef.current;
    return () => {
      for (const ac of controllers.values()) {
        ac.abort();
      }
      controllers.clear();
    };
  }, []);

  const clearCelebrateTimer = () => {
    if (completeSmileTimerRef.current !== null) {
      window.clearTimeout(completeSmileTimerRef.current);
      completeSmileTimerRef.current = null;
    }
    setJustCompletedChannelId(null);
  };

  useEffect(() => () => clearCelebrateTimer(), []);

  const liveChannelApeState = useMemo(
    () =>
      deriveChannelApeState({
        isStreaming,
        hasPendingClarity: streamingClarities.some((c) => c.status === 'pending'),
        hasPendingApproval: streamingApprovals.some((a) => a.status === 'pending'),
        hasRunningToolOrDelegate:
          streamingTools.some((t) => t.status === 'running') ||
          streamingDelegates.some((d) => d.status === 'running'),
        hasStreamingContent: streamingContent.trim().length > 0,
        hasStreamError: Boolean(channelStreamError),
        justCompleted: Boolean(activeChannel && justCompletedChannelId === activeChannel.id),
        isComposing: inputText.trim().length > 0
      }),
    [
      isStreaming,
      streamingClarities,
      streamingApprovals,
      streamingTools,
      streamingDelegates,
      streamingContent,
      channelStreamError,
      activeChannel,
      justCompletedChannelId,
      inputText
    ]
  );

  activeChannelIdRef.current = activeChannel?.id ?? null;
  inputTextRef.current = inputText;

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = Math.max(180, Math.floor((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.48));
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [inputText, activeChannelId]);

  useEffect(() => {
    if (draftPrompt) {
      setInputText(draftPrompt);
      onConsumeDraftPrompt?.();
      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
  }, [draftPrompt, onConsumeDraftPrompt]);

  const buildChannelStreamHandlers = (
    targetChannel: ChatChannelDTO,
    promptTextForPredict: string,
    onCompletedFlag: () => void
  ) => {
    const isViewingTarget = () => activeChannelIdRef.current === targetChannel.id;
    const clearRunBadge = () => {
      setActiveRunsByChannel((prev) => {
        if (!prev[targetChannel.id]) return prev;
        const next = { ...prev };
        delete next[targetChannel.id];
        return next;
      });
    };

    return {
      onRunQueued: (ev: { runId: string; queuePosition: number; maxConcurrent: number; message: string }) => {
        setActiveRunsByChannel((prev) => ({
          ...prev,
          [targetChannel.id]: {
            runId: ev.runId,
            scopeType: 'channel',
            scopeId: targetChannel.id,
            status: 'queued',
            queuePosition: ev.queuePosition,
            startedAt: Date.now()
          }
        }));
      },
      onRunStarted: (ev: { runId: string }) => {
        setActiveRunsByChannel((prev) => ({
          ...prev,
          [targetChannel.id]: {
            runId: ev.runId,
            scopeType: 'channel',
            scopeId: targetChannel.id,
            status: 'running',
            queuePosition: 0,
            startedAt: prev[targetChannel.id]?.startedAt || Date.now()
          }
        }));
      },
      onStreamIdle: () => {
        clearRunBadge();
      },
      onMessagesReplaced: ({ removedIds }: { removedIds: string[] }) => {
        if (!isViewingTarget()) return;
        if (removedIds && removedIds.length > 0) {
          const rm = new Set(removedIds);
          setMessages((prev) => prev.filter((x) => !rm.has(x.id)));
        }
      },
      onUserMessage: (msg: ChannelMessageDTO) => {
        if (!isViewingTarget()) return;
        setMessages((prev) => (prev.some((x) => x.id === msg.id) ? prev : [...prev, msg]));
      },
      onBotStart: (info: { botId: string; botName: string; avatarStyle: string; avatarText: string }) => {
        if (!isViewingTarget()) return;
        setStreamingBot({
          botName: info.botName,
          avatarStyle: (info.avatarStyle as BotAvatarStyle) || 'bot-blue',
          avatarText: info.avatarText || info.botName.slice(0, 1)
        });
        setStreamingContent('');
        setStreamingTools([]);
        setStreamingDelegates([]);
      },
      onDelta: ({ text: chunk }: { text: string }) => {
        if (!isViewingTarget()) return;
        setStreamingContent((prev) => prev + chunk);
      },
      onToolStart: (ev: { toolCallId: string; toolName: string; summary: string }) => {
        if (!isViewingTarget()) return;
        setStreamingTools((prev) =>
          prev.some((t) => t.toolCallId === ev.toolCallId) ? prev : [...prev, { ...ev, status: 'running' }]
        );
      },
      onToolEnd: (ev: {
        toolCallId: string;
        toolName: string;
        status: 'done' | 'rejected' | 'error';
        resultPreview: string;
        citations?: ToolEventDTO['citations'];
      }) => {
        if (!isViewingTarget()) return;
        setStreamingTools((prev) =>
          prev.map((t) =>
            t.toolCallId === ev.toolCallId
              ? { ...t, status: ev.status, resultPreview: ev.resultPreview, ...(ev.citations ? { citations: ev.citations } : {}) }
              : t
          )
        );
      },
      onDelegateStart: (d: {
        botId: string;
        botName: string;
        avatarStyle: string;
        task: string;
        channelId?: string;
        channelName?: string;
      }) => {
        if (!isViewingTarget()) return;
        setStreamingDelegates((prev) => [
          ...prev,
          {
            runId: `tmp_${Date.now()}_${prev.length}`,
            botId: d.botId,
            botName: d.botName,
            avatarStyle: (d.avatarStyle as BotAvatarStyle) || 'bot-blue',
            task: d.task,
            status: 'running',
            durationMs: 0,
            summary: '正在执行中…',
            channelId: d.channelId,
            channelName: d.channelName,
            currentStep: '正在接手并分析任务…'
          }
        ]);
      },
      onDelegateProgress: (ev: { botId?: string; botName?: string; channelId?: string; step: string }) => {
        if (!isViewingTarget()) return;
        setStreamingDelegates((prev) => {
          const idx = prev.findIndex((x) => x.botId === ev.botId && x.status === 'running');
          if (idx < 0) return prev;
          const copy = [...prev];
          copy[idx] = { ...copy[idx]!, currentStep: ev.step };
          return copy;
        });
      },
      onDelegateEnd: (trace: DelegateTraceItemDTO) => {
        if (!isViewingTarget()) return;
        setStreamingDelegates((prev) => {
          const idx = prev.findIndex((x) => x.botId === trace.botId && x.status === 'running');
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = trace;
            return copy;
          }
          return [...prev, trace];
        });
      },
      onClarityRequired: (clarity: ClarityRequestDTO) => {
        void notifyDesktop({
          title: `${targetChannel.name} 需要你拍板`,
          body: clarity.title || '有待确认的口径问题，点此回工作台查看',
          channelId: targetChannel.id
        });
        if (!isViewingTarget()) return;
        setStreamingClarities((prev) => (prev.some((c) => c.id === clarity.id) ? prev : [...prev, clarity]));
      },
      onClarityResolved: (ev: {
        clarityId: string;
        status: 'submitted' | 'skipped';
        answers?: Record<string, string[]>;
        customNotes?: Record<string, string>;
      }) => {
        if (!isViewingTarget()) return;
        setStreamingClarities((prev) =>
          prev.map((c) =>
            c.id === ev.clarityId
              ? { ...c, status: ev.status, answers: ev.answers, customNotes: ev.customNotes }
              : c
          )
        );
      },
      onApprovalRequired: (approval: ToolApprovalDTO) => {
        void notifyDesktop({
          title: `${targetChannel.name} 等待权限确认`,
          body: approval.summary || '助手请求确认一项操作，点此回工作台放行',
          channelId: targetChannel.id
        });
        if (!isViewingTarget()) return;
        setStreamingApprovals((prev) => (prev.some((a) => a.id === approval.id) ? prev : [...prev, approval]));
      },
      onApprovalResolved: (ev: { approvalId: string; decision: 'approved' | 'rejected' }) => {
        if (!isViewingTarget()) return;
        setStreamingApprovals((prev) =>
          prev.map((a) => (a.id === ev.approvalId ? { ...a, status: ev.decision } : a))
        );
      },
      onWikiNotice: () => {
        void onWikiChanged?.();
      },
      onProjectFilesChanged: ({ projectId }: { projectId: string }) => {
        onProjectFilesChanged(projectId);
      },
      onWorkspaceUpdated: (payload: { scopes?: WorkspaceUpdateScope[] }) => {
        const scopes = Array.isArray(payload?.scopes) ? payload.scopes : [];
        if (scopes.length === 0) return;
        if (onWorkspaceUpdated) {
          void onWorkspaceUpdated(scopes);
        } else {
          if (scopes.includes('bots') || scopes.includes('channels')) {
            void onChannelsChanged();
          }
          if (scopes.includes('wiki')) {
            void onWikiChanged?.();
          }
        }
      },
      onBrowserUpdated: (state: BrowserStateDTO) => {
        onBrowserUpdated?.(state);
      },
      onBotDone: (msg: ChannelMessageDTO) => {
        const plainExcerpt = stripAttachmentMarkerForPreview(msg.content)
          .replace(/[#>*`\s]+/g, ' ')
          .trim()
          .slice(0, 90);
        void notifyDesktop({
          title: `${msg.senderName || targetChannel.name} 已完成回复`,
          body: plainExcerpt || '任务已执行完毕，点此查看交付成果',
          channelId: targetChannel.id
        });
        if (!isViewingTarget()) return;
        setMessages((prev) => (prev.some((x) => x.id === msg.id) ? prev : [...prev, msg]));
        setStreamingContent('');
        setStreamingTools([]);
        setStreamingDelegates([]);
        clearCelebrateTimer();
        const doneCid = targetChannel.id;
        setJustCompletedChannelId(doneCid);
        completeSmileTimerRef.current = window.setTimeout(() => {
          completeSmileTimerRef.current = null;
          setJustCompletedChannelId((cur) => (cur === doneCid ? null : cur));
        }, 2200);
        if (predictNextInput && promptTextForPredict && msg.content.trim()) {
          const targetChannelId = targetChannel.id;
          const reqSeq = ++predictSeqRef.current;
          void api
            .predictNextInput({ userText: promptTextForPredict, assistantText: msg.content })
            .then((r) => {
              if (
                reqSeq === predictSeqRef.current &&
                activeChannelIdRef.current === targetChannelId &&
                !inputTextRef.current.trim() &&
                r.prediction
              ) {
                setPredictedNext(r.prediction);
              }
            })
            .catch(() => {});
        }
      },
      onDone: async () => {
        onCompletedFlag();
        clearRunBadge();
        await onChannelsChanged();
      },
      onError: ({ message }: { message: string }) => {
        clearRunBadge();
        if (!isViewingTarget()) return;
        clearCelebrateTimer();
        setChannelStreamError(message || '模型响应出错，请检查模型服务商配置');
      }
    };
  };

  useEffect(() => {
    // Switching channel MUST invalidate any in-flight prediction & stale message loads from previous channel
    predictSeqRef.current += 1;
    const reqSeq = ++messagesFetchSeqRef.current;
    setPredictedNext('');
    setChannelStreamError(null);
    clearCelebrateTimer();

    // Detach local readers for other channels (never aborts server background runs) so returning replays cleanly
    for (const [cid, controller] of Array.from(abortControllersRef.current.entries())) {
      if (cid !== activeChannel?.id) {
        controller.abort();
        abortControllersRef.current.delete(cid);
      }
    }
    if (streamingChannelIdRef.current && streamingChannelIdRef.current !== activeChannel?.id) {
      setStreamingChannelId(null);
      setStreamingBot(null);
      setStreamingContent('');
      setStreamingTools([]);
      setStreamingStepsExpanded(false);
      setStreamingDelegates([]);
      setStreamingClarities([]);
      setStreamingApprovals([]);
    }

    if (!activeChannel) {
      setMessages([]);
      setLoadingMsgs(false);
      return;
    }
    const targetChannel = activeChannel;
    const targetCid = targetChannel.id;
    setReplyToMsg(null);
    setBtwState(null);
    setGroupInfoOpen(false);
    setLoadingMsgs(true);
    void Promise.all([
      api.listChannelMessages(targetCid),
      api.listActiveChannelRuns().catch(() => ({ runs: [] as ActiveRunSummaryDTO[] }))
    ])
      .then(([msgRes, runRes]) => {
        if (reqSeq !== messagesFetchSeqRef.current || activeChannelIdRef.current !== targetCid) return;
        setMessages(msgRes.messages);
        const runMap: Record<string, ActiveRunSummaryDTO> = {};
        for (const r of runRes.runs) {
          runMap[r.scopeId] = r;
        }
        setActiveRunsByChannel(runMap);

        const activeRun = runMap[targetCid];
        if (activeRun && !abortControllersRef.current.has(targetCid)) {
          const ac = new AbortController();
          abortControllersRef.current.set(targetCid, ac);
          setStreamingChannelId(targetCid);
          setStreamingBot(null);
          setStreamingContent('');
          setStreamingTools([]);
          setStreamingStepsExpanded(false);
          setStreamingDelegates([]);
          setStreamingClarities([]);
          setStreamingApprovals([]);
          let reattachedDone = false;
          const handlers = buildChannelStreamHandlers(targetChannel, '', () => {
            reattachedDone = true;
          });
          void api
            .attachChannelStream(targetCid, 0, handlers, ac.signal)
            .catch((err) => {
              if ((err as { name?: string })?.name !== 'AbortError' && activeChannelIdRef.current === targetCid) {
                setChannelStreamError(err instanceof ApiError ? err.message : '恢复后台任务连接失败');
              }
            })
            .finally(() => {
              if (abortControllersRef.current.get(targetCid) === ac) {
                abortControllersRef.current.delete(targetCid);
              }
              if (streamingChannelIdRef.current === targetCid) {
                setStreamingChannelId(null);
                setStreamingBot(null);
                setStreamingContent('');
                setStreamingTools([]);
                setStreamingStepsExpanded(false);
                setStreamingDelegates([]);
                setStreamingClarities([]);
                setStreamingApprovals([]);
              }
              if (reattachedDone && activeChannelIdRef.current === targetCid) {
                void api
                  .listChannelMessages(targetCid)
                  .then((latest) => {
                    if (activeChannelIdRef.current === targetCid) setMessages(latest.messages);
                  })
                  .catch(() => {});
              }
            });
        }
      })
      .catch((err) => {
        if (reqSeq !== messagesFetchSeqRef.current || activeChannelIdRef.current !== targetCid) return;
        onNotify(err instanceof ApiError ? err.message : '加载消息失败', 'error');
      })
      .finally(() => {
        if (reqSeq === messagesFetchSeqRef.current) {
          setLoadingMsgs(false);
        }
      });
  }, [activeChannel?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingContent, streamingDelegates.length, streamingClarities.length]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const filteredChannels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return channels.filter((c) => {
      if (!q) return true;
      const memberStr = c.memberBots.map((m) => m.name).join(' ').toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.lastMessagePreview.toLowerCase().includes(q) ||
        memberStr.includes(q)
      );
    });
  }, [channels, search]);

  type MsgSlashItem =
    | { kind: 'btw'; cmd: '/btw'; title: string; desc: string }
    | { kind: 'skill'; cmd: string; skill: SkillDTO };

  const enabledSkills = useMemo(
    () => skills.filter((s) => s.enabled && s.kind === 'skill'),
    [skills]
  );

  const slashMenuItems = useMemo(() => {
    const m = /(?:^|\s)(\/[\u4e00-\u9fa5A-Za-z0-9_.:-]*)$/.exec(inputText);
    if (!m) return [] as MsgSlashItem[];
    const token = m[1] || '';
    const isAtStart = inputText.trimStart() === token && !inputText.includes('\n');
    const lower = token.toLowerCase();
    const out: MsgSlashItem[] = [];

    if (isAtStart && '/btw'.startsWith(lower)) {
      out.push({
        kind: 'btw',
        cmd: '/btw',
        title: '顺便一问',
        desc: '借当前上下文临时解答，不记入主对话'
      });
    }

    const isSkillPrefix =
      lower === '/' ||
      '/skill:'.startsWith(lower) ||
      lower.startsWith('/skill:') ||
      lower.startsWith('/技能:') ||
      lower === '/技能';

    if ((isAtStart || isSkillPrefix) && enabledSkills.length > 0) {
      const q = lower.startsWith('/skill:')
        ? lower.slice(7)
        : lower.startsWith('/技能:')
          ? lower.slice(4)
          : isSkillPrefix
            ? ''
            : lower.slice(1);
      const matched = enabledSkills
        .filter(
          (s) =>
            !q ||
            s.slug.toLowerCase().includes(q) ||
            s.label.toLowerCase().includes(q) ||
            s.desc.toLowerCase().includes(q)
        )
        .slice(0, 8);
      for (const sk of matched) {
        out.push({ kind: 'skill', cmd: `/skill:${sk.slug}`, skill: sk });
      }
    }
    return out;
  }, [inputText, enabledSkills]);

  useEffect(() => {
    setSlashIdx(0);
  }, [slashMenuItems.length, inputText]);

  const fillBtwCommand = () => {
    setInputText('/btw ');
    setMentionQuery(null);
    setPredictedNext('');
    window.setTimeout(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(5, 5);
      }
    }, 0);
  };

  const selectMsgSlashItem = (item: MsgSlashItem) => {
    if (item.kind === 'btw') {
      fillBtwCommand();
      return;
    }
    const next = inputText.replace(/(\/[\u4e00-\u9fa5A-Za-z0-9_.:-]*)$/, `${item.cmd} `);
    setInputText(next);
    setMentionQuery(null);
    setPredictedNext('');
    window.setTimeout(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
      }
    }, 0);
  };

  const isProtectedMainChannel = (channel: ChatChannelDTO): boolean =>
    channel.kind === 'dm' &&
    channel.memberBots.length === 1 &&
    channel.memberBots[0]?.roleType === 'coordinator';

  const handleTogglePin = async (channel: ChatChannelDTO) => {
    if (pinningId === channel.id) return;
    setPinningId(channel.id);
    setCtxMenu(null);
    try {
      const nextPinned = !channel.pinned;
      await api.updateChannel(channel.id, { pinned: nextPinned });
      await onChannelsChanged();
      onNotify(nextPinned ? `已置顶「${channel.name}」` : `已取消置顶「${channel.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '更新置顶状态失败', 'error');
    } finally {
      setPinningId(null);
    }
  };

  const handleToggleUnread = async (channel: ChatChannelDTO) => {
    setCtxMenu(null);
    try {
      const nextUnread = channel.unreadCount > 0 ? 0 : 1;
      await api.updateChannel(channel.id, { unreadCount: nextUnread });
      await onChannelsChanged();
      onNotify(nextUnread > 0 ? `已将「${channel.name}」标记为未读` : `已将「${channel.name}」标为已读`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '更新未读状态失败', 'error');
    }
  };

  const handleConfirmDeleteChannel = async () => {
    if (!deleteTarget || deletingChannel) return;
    setDeletingChannel(true);
    try {
      const targetId = deleteTarget.id;
      const targetName = deleteTarget.name;
      await api.deleteChannel(targetId);
      setDeleteTarget(null);
      await onChannelsChanged();
      if (activeChannelId === targetId) {
        const fallback = channels.find((c) => c.id !== targetId);
        if (fallback) onSelectChannel(fallback.id);
      }
      onNotify(`已删除对话「${targetName}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除对话失败', 'error');
    } finally {
      setDeletingChannel(false);
    }
  };

  const handleEnhancePrompt = async () => {
    const original = inputText.trim();
    if (!original || isEnhancing || isStreaming) return;
    setIsEnhancing(true);
    try {
      const kbIdSet = new Set(activeChannel?.kbIds || []);
      const selectedKbNames = knowledgeBases.filter((k) => kbIdSet.has(k.id)).map((k) => k.name);
      const res = await api.enhancePrompt({
        text: original,
        selectedKbNames: selectedKbNames.length > 0 ? selectedKbNames : undefined
      });
      setEnhanceUndoText(inputText);
      setInputText(res.enhanced);
      setPredictedNext('');
      onNotify(`提示词已增强（${res.usedModel}），可点击「撤销增强」还原`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '提示词增强失败', 'error');
    } finally {
      setIsEnhancing(false);
    }
  };

  const handleUndoEnhance = () => {
    if (enhanceUndoText === null) return;
    setInputText(enhanceUndoText);
    setEnhanceUndoText(null);
    onNotify('已还原增强前的原始输入');
  };

  const handleAskBtw = async (question: string) => {
    if (!activeChannel) return;
    setBtwState({ question, answer: '', loading: true, error: null });
    try {
      const res = await api.askBtw({
        question,
        channelId: activeChannel.id
      });
      setBtwState({
        question: res.question,
        answer: res.answer,
        loading: false,
        usedModel: res.usedModel,
        durationMs: res.durationMs
      });
    } catch (err) {
      setBtwState({
        question,
        answer: '',
        loading: false,
        error: err instanceof ApiError ? err.message : '顺便一问请求失败，请稍后重试'
      });
    }
  };

  const mentionCandidates = useMemo(() => {
    // WeChat-style @ mention: ONLY trigger in group chats and ONLY list bots already in this group
    if (mentionQuery === null || activeChannel?.kind !== 'group') return [];
    const q = mentionQuery.toLowerCase();
    const channelIds = new Set(activeChannel.memberBotIds || []);
    const groupMembers = installedBots.filter((b) => channelIds.has(b.id));
    return groupMembers.filter(
      (b) => !q || b.name.toLowerCase().includes(q) || b.slug.toLowerCase().includes(q)
    );
  }, [mentionQuery, installedBots, activeChannel]);

  const wikiMentionCandidates = useMemo(() => {
    // Privacy guard: only surface personal Wiki pages when user explicitly types @wiki / @记忆
    if (mentionQuery === null || wikiPages.length === 0) return [];
    if (!/^(?:wiki:?|记忆:?)/i.test(mentionQuery)) return [];
    const q = mentionQuery.replace(/^(?:wiki:?|记忆:?)/i, '').toLowerCase();
    return wikiPages
      .filter((w) => !q || w.title.toLowerCase().includes(q) || w.tags.some((t) => t.toLowerCase().includes(q)))
      .slice(0, 5);
  }, [mentionQuery, wikiPages]);

  const insertWikiMention = (page: WikiPageDTO) => {
    setInputText((prev) => prev.replace(/@([\u4e00-\u9fa5A-Za-z0-9_:《》-]*)$/, `@Wiki:${page.title} `));
    setMentionQuery(null);
  };

  const handleResolveClarity = async (clarityId: string, payload: ResolveClarityRequest) => {
    setResolvingClarityId(clarityId);
    try {
      await api.resolveClarity(clarityId, payload);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '提交澄清确认失败', 'error');
    } finally {
      setResolvingClarityId(null);
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'approved' | 'rejected',
    rememberForSession = false
  ) => {
    setResolvingApprovalId(approvalId);
    try {
      await api.resolveApproval(approvalId, decision, rememberForSession);
      setStreamingApprovals((prev) =>
        prev.map((a) =>
          a.id === approvalId ? { ...a, status: decision, rememberedForSession: rememberForSession } : a
        )
      );
      if (decision === 'approved' && rememberForSession) {
        onNotify('已同意并在本会话自动放行同类操作');
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '提交权限确认失败', 'error');
    } finally {
      setResolvingApprovalId(null);
    }
  };

  const handleInputChange = (val: string) => {
    setInputText(val);
    const m = /@([\u4e00-\u9fa5A-Za-z0-9_:《》-]*)$/.exec(val);
    if (m) {
      setMentionQuery(m[1] ?? '');
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }
  };

  const insertMention = (bot: BotDTO) => {
    setInputText((prev) => prev.replace(/@([\u4e00-\u9fa5A-Za-z0-9_:《》-]*)$/, `@${bot.name} `));
    setMentionQuery(null);
  };

  const handleSend = async () => {
    if (!activeChannel) return;
    const text = inputText.trim();
    if (!text && pendingAttachments.length === 0) return;

    // Bare `/skill:<slug>` without task text -> add space & focus so user appends instruction
    if (text && /^\/skill:[\u4e00-\u9fa5A-Za-z0-9_.-]+$/i.test(text)) {
      const next = `${text} `;
      setInputText(next);
      window.setTimeout(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(next.length, next.length);
        }
      }, 0);
      return;
    }

    // Intercept `/btw <question>` -> stateless side-question card (zero main history pollution)
    const btwMatch = text ? /^\/btw(?:\s+([\s\S]+))?$/i.exec(text) : null;
    if (btwMatch) {
      const q = (btwMatch[1] || '').trim();
      if (!q) {
        fillBtwCommand();
        return;
      }
      setInputText('');
      setMentionQuery(null);
      setPredictedNext('');
      await handleAskBtw(q);
      return;
    }

    // Queue follow-up prompt when Bot is already executing (user can Steer or Withdraw above composer)
    if (isStreaming) {
      const item: QueuedPromptItem = {
        id: `cq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text,
        attachments: pendingAttachments,
        replyTo: replyToMsg
          ? {
              id: replyToMsg.id,
              senderName: replyToMsg.senderName,
              excerpt: stripAttachmentMarkerForPreview(replyToMsg.content).slice(0, 80)
            }
          : null,
        createdAt: Date.now()
      };
      updateChannelQueue(activeChannel.id, (prev) => [...prev, item]);
      setInputText('');
      setPendingAttachments([]);
      setEnhanceUndoText(null);
      setReplyToMsg(null);
      setMentionQuery(null);
      setPredictedNext('');
      return;
    }

    await sendChannelPrompt(activeChannel, text, pendingAttachments, replyToMsg?.id || null, true);
  };

  const sendChannelPrompt = async (
    targetChannel: ChatChannelDTO,
    text: string,
    stagedAttachments: ChatAttachmentItem[],
    quotedId: string | null,
    clearComposer: boolean,
    regenerate = false
  ) => {
    const uploadedAttachments: ChatAttachmentItem[] = [];
    const syncedProjectIds = new Set<string>();
    if (!regenerate) {
      const uploadHints = {
        channelId: targetChannel.id,
        projectId: targetChannel.projectId || null,
        botId: targetChannel.memberBotIds?.[0] || null
      };
      for (const item of stagedAttachments) {
        if (item.rawFile && !item.attachmentId) {
          try {
            const { attachment } = await api.uploadChatAttachment(item.rawFile, uploadHints);
            if (item.previewUrl?.startsWith('blob:')) {
              URL.revokeObjectURL(item.previewUrl);
            }
            if (attachment.syncedProjectId) {
              syncedProjectIds.add(attachment.syncedProjectId);
            }
            uploadedAttachments.push({
              id: item.id,
              attachmentId: attachment.id,
              name: attachment.name,
              ext: attachment.ext,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              isImage: attachment.isImage,
              previewUrl: attachment.isImage ? attachment.rawUrl : undefined,
              ...(attachment.syncedProjectId ? { projectId: attachment.syncedProjectId } : {}),
              ...(attachment.syncedFileId ? { fileId: attachment.syncedFileId } : {})
            });
          } catch (err) {
            onNotify(err instanceof ApiError ? err.message : `上传附件「${item.name}」失败`, 'error');
            return;
          }
        } else {
          uploadedAttachments.push(item);
        }
      }
      for (const pid of syncedProjectIds) {
        onProjectFilesChanged(pid);
      }
    }

    const outgoingContent = regenerate ? '' : encodeAttachmentsIntoMessage(text, uploadedAttachments);
    if (clearComposer && !regenerate) {
      setInputText('');
      setPendingAttachments([]);
      setEnhanceUndoText(null);
      setReplyToMsg(null);
      setMentionQuery(null);
    }
    setPredictedNext('');
    setChannelStreamError(null);
    clearCelebrateTimer();
    setStreamingChannelId(targetChannel.id);
    setStreamingContent('');
    setStreamingTools([]);
    setStreamingStepsExpanded(false);
    setStreamingDelegates([]);
    setStreamingClarities([]);
    setStreamingApprovals([]);
    setStreamingBot(null);
    setActiveRunsByChannel((prev) => ({
      ...prev,
      [targetChannel.id]: {
        runId: `pending_${Date.now()}`,
        scopeType: 'channel',
        scopeId: targetChannel.id,
        status: 'running',
        queuePosition: 0,
        startedAt: Date.now()
      }
    }));

    const ac = new AbortController();
    abortControllersRef.current.set(targetChannel.id, ac);
    let completedNormally = false;
    const isViewingTarget = () => activeChannelIdRef.current === targetChannel.id;

    try {
      await api.streamChannelMessage(
        targetChannel.id,
        regenerate
          ? { content: '', regenerate: true }
          : { content: outgoingContent, replyToMessageId: quotedId },
        buildChannelStreamHandlers(targetChannel, text, () => {
          completedNormally = true;
        }),
        ac.signal
      );
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        const msg = err instanceof ApiError ? err.message : '发送消息失败';
        setActiveRunsByChannel((prev) => {
          if (!prev[targetChannel.id]) return prev;
          const next = { ...prev };
          delete next[targetChannel.id];
          return next;
        });
        if (isViewingTarget()) {
          clearCelebrateTimer();
          setChannelStreamError(msg);
        }
      }
    } finally {
      if (abortControllersRef.current.get(targetChannel.id) === ac) {
        abortControllersRef.current.delete(targetChannel.id);
      }
      if (streamingChannelIdRef.current === targetChannel.id) {
        setStreamingChannelId(null);
        setStreamingBot(null);
        setStreamingContent('');
        setStreamingTools([]);
        setStreamingStepsExpanded(false);
        setStreamingDelegates([]);
        setStreamingClarities([]);
        setStreamingApprovals([]);
      }
      if (completedNormally && activeChannelIdRef.current === targetChannel.id) {
        const pendingList = queuedPromptsRef.current[targetChannel.id] || [];
        if (pendingList.length > 0) {
          const [nextItem, ...rest] = pendingList;
          updateChannelQueue(targetChannel.id, () => rest);
          window.setTimeout(() => {
            void sendChannelPrompt(
              targetChannel,
              nextItem!.text,
              nextItem!.attachments,
              nextItem!.replyTo?.id || null,
              false
            );
          }, 0);
        }
      }
    }
  };

  const handleCopyChannelMessage = async (msg: ChannelMessageDTO) => {
    const ok = await copyCleanMessageText(msg.content);
    if (ok) {
      setCopiedMsgId(msg.id);
      window.setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 2000);
    } else {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  const handleRegenerateChannelLast = () => {
    if (isStreaming || !activeChannel) return;
    const lastUser = [...messages].reverse().find((m) => m.senderType === 'user');
    if (!lastUser) return;
    void sendChannelPrompt(activeChannel, lastUser.content, [], null, false, true);
  };

  const handleWithdrawQueuedChannelPrompt = (item: QueuedPromptItem) => {
    if (!activeChannel) return;
    updateChannelQueue(activeChannel.id, (prev) => prev.filter((x) => x.id !== item.id));
    setInputText((prev) => {
      const existing = prev.trim();
      if (!existing) return item.text;
      if (!item.text) return prev;
      return `${item.text}\n${existing}`;
    });
    if (item.attachments.length > 0) {
      setPendingAttachments((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        return [...item.attachments.filter((a) => !ids.has(a.id)), ...prev];
      });
    }
    window.setTimeout(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 0);
  };

  const handleSteerQueuedChannelPrompt = async (item: QueuedPromptItem) => {
    if (!activeChannel || steeringQueueId) return;
    setSteeringQueueId(item.id);
    try {
      const uploadedAttachments: ChatAttachmentItem[] = [];
      const uploadHints = {
        channelId: activeChannel.id,
        projectId: activeChannel.projectId || null,
        botId: activeChannel.memberBotIds?.[0] || null
      };
      for (const att of item.attachments) {
        if (att.rawFile && !att.attachmentId) {
          const { attachment } = await api.uploadChatAttachment(att.rawFile, uploadHints);
          if (att.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(att.previewUrl);
          }
          if (attachment.syncedProjectId) {
            onProjectFilesChanged(attachment.syncedProjectId);
          }
          uploadedAttachments.push({
            id: att.id,
            attachmentId: attachment.id,
            name: attachment.name,
            ext: attachment.ext,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            isImage: attachment.isImage,
            previewUrl: attachment.isImage ? attachment.rawUrl : undefined,
            ...(attachment.syncedProjectId ? { projectId: attachment.syncedProjectId } : {}),
            ...(attachment.syncedFileId ? { fileId: attachment.syncedFileId } : {})
          });
        } else {
          uploadedAttachments.push(att);
        }
      }
      const outgoing = encodeAttachmentsIntoMessage(item.text, uploadedAttachments);
      const res = await api.steerChannel(activeChannel.id, outgoing);
      updateChannelQueue(activeChannel.id, (prev) => prev.filter((x) => x.id !== item.id));
      if (res.mode === 'idle') {
        void sendChannelPrompt(activeChannel, item.text, uploadedAttachments, item.replyTo?.id || null, false);
      } else {
        onNotify('已引导，助手将按补充方向继续推进');
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '引导指令失败', 'error');
    } finally {
      setSteeringQueueId(null);
    }
  };

  const handleSendQueuedChannelPrompt = (item: QueuedPromptItem) => {
    if (!activeChannel || isStreaming) return;
    updateChannelQueue(activeChannel.id, (prev) => prev.filter((x) => x.id !== item.id));
    void sendChannelPrompt(activeChannel, item.text, item.attachments, item.replyTo?.id || null, false);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim() || groupMemberIds.length === 0) return;
    try {
      const res = await api.createChannel({
        kind: 'group',
        name: groupName.trim(),
        memberBotIds: groupMemberIds,
        projectId: groupProjectId || null,
        kbIds: groupKbIds
      });
      await onChannelsChanged();
      onSelectChannel(res.channel.id);
      setCreateGroupOpen(false);
      setGroupName('');
      setGroupMemberIds([]);
      setGroupProjectId('');
      setGroupKbIds([]);
      onNotify(`已建立工作群「${res.channel.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '创建工作群失败', 'error');
    }
  };

  const handleAttachFile = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const added: ChatAttachmentItem[] = list.map((f) => {
      const isImg = isAttachmentImage(f.name, f.type);
      const ext = getAttachmentExt(f.name);
      return {
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: f.name,
        ext,
        mimeType: f.type,
        sizeBytes: f.size,
        isImage: isImg,
        previewUrl: isImg ? URL.createObjectURL(f) : undefined,
        rawFile: f
      };
    });
    if (added.length > 0) {
      setPendingAttachments((prev) => [...prev, ...added]);
    }
  };

  const handleOpenAttachmentFile = (att: ChatAttachmentItem) => {
    if (onOpenAttachmentPreview) {
      onOpenAttachmentPreview(att);
      return;
    }
    if (att.projectId) {
      onOpenProjectPanel(att.projectId, att.name, att.fileId);
    }
  };

  const handlePreviewAttachmentImage = (att: ChatAttachmentItem) => {
    const url =
      att.previewUrl ||
      (att.attachmentId
        ? buildChatAttachmentRawUrl(att.attachmentId)
        : att.projectId && att.fileId
          ? buildProjectRawUrl(att.projectId, att.fileId)
          : undefined);
    if (!url) return;
    onPreviewImage?.({
      url,
      name: att.name,
      downloadUrl: att.attachmentId
        ? api.getChatAttachmentRawUrl(att.attachmentId, true)
        : att.projectId && att.fileId
          ? api.getProjectFileDownloadUrl(att.projectId, att.fileId)
          : url
    });
  };

  const toggleGroupMember = async (botId: string) => {
    if (!activeChannel) return;
    const cur = activeChannel.memberBotIds;
    const next = cur.includes(botId) ? cur.filter((x) => x !== botId) : [...cur, botId];
    if (next.length === 0) {
      onNotify('群聊至少保留 1 位助手', 'error');
      return;
    }
    try {
      await api.updateChannel(activeChannel.id, { memberBotIds: next });
      await onChannelsChanged();
      onNotify('已更新群成员');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '更新群成员失败', 'error');
    }
  };

  const openCreateGroupModal = () => {
    const defaultIds = installedBots.slice(0, 4).map((b) => b.id);
    setGroupMemberIds(defaultIds);
    setCreateGroupOpen(true);
  };

  return (
    <div className="telo-split-view">
      {/* Left Messages List (exact Mira Fig 1 aesthetic!) */}
      <aside
        className={`telo-sub-rail ${resizingRail ? 'resizing' : ''}`}
        style={{ width: railWidth, flexBasis: railWidth }}
      >
        <div className="telo-sub-header">
          <div>
            <h2>消息</h2>
            <div className="telo-space-pill">
              <span className="telo-online-dot" />
              <span>{user.displayName || user.username} 的 Telo</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="拉多个助手建工作群"
            aria-label="新建工作群"
            onClick={openCreateGroupModal}
          >
            <Plus size={17} />
          </button>
        </div>

        <div className="telo-sub-search">
          <Search size={14} />
          <input
            type="text"
            placeholder="搜索消息"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="telo-sub-scroll telo-chan-list">
          {filteredChannels.length === 0 ? (
            <div className="telo-list-empty">未找到匹配的消息对话</div>
          ) : (
            filteredChannels.map((c, idx) => {
              const active = activeChannel?.id === c.id;
              const isCoord = c.kind === 'dm' && c.memberBots.some((m) => m.roleType === 'coordinator');
              const nextChan = filteredChannels[idx + 1];
              const showPinDivider = c.pinned && nextChan && !nextChan.pinned;
              const rawPreview =
                c.kind === 'group' && (!c.lastMessagePreview || c.lastMessagePreview.startsWith('已拉入 '))
                  ? c.memberBots.map((m) => m.name).join('、')
                  : c.lastMessagePreview || c.description;
              const groupSubtitle = rawPreview
                .replace(new RegExp(`^${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:：]\\s*`), '')
                .replace(/^\[[^\]]{1,24}\]\s*/, '');
              return (
                <React.Fragment key={c.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    className={`telo-chan-item ${active ? 'active' : ''} ${c.pinned ? 'is-pinned' : ''}`}
                    data-channel-id={c.id}
                    data-channel-kind={c.kind}
                    data-pinned={c.pinned ? 'true' : 'false'}
                    data-unread={c.unreadCount > 0 ? 'true' : 'false'}
                    onClick={() => {
                      onSelectChannel(c.id);
                      if (c.unreadCount > 0) {
                        void api.updateChannel(c.id, { unreadCount: 0 }).then(() => onChannelsChanged()).catch(() => {});
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtxMenu({ channel: c, x: e.clientX, y: e.clientY });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectChannel(c.id);
                        if (c.unreadCount > 0) {
                          void api.updateChannel(c.id, { unreadCount: 0 }).then(() => onChannelsChanged()).catch(() => {});
                        }
                      }
                    }}
                  >
                    {c.kind === 'group' ? (
                      <GroupAvatarCollage
                        members={c.memberBots.map((m) => ({
                          id: m.id,
                          avatarStyle: m.avatarStyle,
                          avatarConfig: m.avatarConfig || botAvatarByKey.get(m.id),
                          avatarText: m.avatarText,
                          name: m.name,
                          roleType: m.roleType
                        }))}
                        size={42}
                      />
                    ) : (
                      <BotAvatar
                        styleKey={c.avatarStyle}
                        avatarConfig={c.memberBots[0]?.avatarConfig || botAvatarByKey.get(c.name)}
                        text={c.avatarText}
                        size={42}
                        variant="circle"
                        showAiBadge
                        isCoordinator={isCoord}
                        motion={streamingChannelId === c.id ? 'alive' : 'static'}
                        state={
                          streamingChannelId === c.id
                            ? c.id === activeChannel?.id
                              ? liveChannelApeState
                              : 'working'
                            : 'idle'
                        }
                        seed={c.id}
                      />
                    )}
                    <span className="telo-chan-item-body">
                      <span className="telo-chan-top">
                        <strong className="telo-chan-name-wrap">
                          <span className="telo-chan-name-text">{c.name}</span>
                          {c.pinned && (
                            <span className="telo-chan-pin-mark" title="已置顶" aria-label="已置顶">
                              <Pin size={10} />
                            </span>
                          )}
                        </strong>
                        <span className="telo-chan-right-slot">
                          <small className="telo-chan-time">{formatRelativeTime(c.lastMessageAt)}</small>
                          <span className="telo-chan-hover-actions">
                            <button
                              type="button"
                              className={`telo-chan-pin-btn ${c.pinned ? 'pinned' : ''}`}
                              title={c.pinned ? '取消置顶' : '置顶对话'}
                              aria-label={c.pinned ? `取消置顶 ${c.name}` : `置顶对话 ${c.name}`}
                              disabled={pinningId === c.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleTogglePin(c);
                              }}
                            >
                              {c.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                            </button>
                            <button
                              type="button"
                              className="telo-chan-more-btn"
                              title="更多操作"
                              aria-label={`更多操作 ${c.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setCtxMenu({ channel: c, x: rect.left, y: rect.bottom + 8 });
                              }}
                            >
                              <MoreHorizontal size={13} />
                            </button>
                          </span>
                        </span>
                      </span>
                      <span className="telo-chan-preview-row">
                        <span className="telo-chan-preview">{groupSubtitle}</span>
                        {c.unreadCount > 0 && (
                          <span className="telo-chan-unread-dot" aria-label="未读消息" title="未读" />
                        )}
                      </span>
                    </span>
                  </div>
                  {showPinDivider && <div className="telo-chan-pin-divider" aria-hidden="true" />}
                </React.Fragment>
              );
            })
          )}
        </div>
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整消息栏宽度"
          title="拖拽调整宽度，双击恢复默认"
          onMouseDown={(e) => {
            e.preventDefault();
            railDragRef.current = { startX: e.clientX, startWidth: railWidth };
            setResizingRail(true);
            document.body.classList.add('is-col-resizing');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
          }}
          onDoubleClick={() => setRailWidth(260)}
        />
      </aside>

      {/* Main Chat Canvas (Mira Fig 1 clean rounded card + full-pane drag & drop upload!) */}
      <div
        className={`telo-msg-main ${isDraggingFiles ? 'is-drag-over' : ''}`}
        onDragEnter={(e) => {
          if (!activeChannel) return;
          if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
            e.preventDefault();
            dragDepthRef.current += 1;
            setIsDraggingFiles(true);
          }
        }}
        onDragOver={(e) => {
          if (!activeChannel) return;
          if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDragLeave={(e) => {
          if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
            if (dragDepthRef.current === 0) setIsDraggingFiles(false);
          }
        }}
        onDrop={(e) => {
          dragDepthRef.current = 0;
          setIsDraggingFiles(false);
          if (!activeChannel) return;
          const dropped = Array.from(e.dataTransfer?.files || []);
          if (dropped.length > 0) {
            e.preventDefault();
            void handleAttachFile(dropped);
          }
        }}
      >
        <ChatDragDropOverlay
          visible={isDraggingFiles}
          targetLabel={activeChannel?.projectName || activeChannel?.name}
        />
        {!activeChannel ? (
          <div className="telo-empty-card" style={{ margin: 32 }}>
            选择一个助手或工作群开始对话
          </div>
        ) : (
          <>
            <header className="telo-msg-header">
              <div className="telo-msg-header-left">
                {activeChannel.kind === 'group' ? (
                  <GroupAvatarCollage
                    members={activeChannel.memberBots.map((m) => ({
                      id: m.id,
                      avatarStyle: m.avatarStyle,
                      avatarConfig: m.avatarConfig || botAvatarByKey.get(m.id),
                      avatarText: m.avatarText,
                      name: m.name,
                      roleType: m.roleType
                    }))}
                    size={38}
                  />
                ) : (
                  <BotAvatar
                    styleKey={activeChannel.avatarStyle}
                    avatarConfig={activeChannel.memberBots[0]?.avatarConfig || botAvatarByKey.get(activeChannel.name)}
                    text={activeChannel.avatarText}
                    size={38}
                    variant="circle"
                    showAiBadge
                    isCoordinator={
                      activeChannel.kind === 'dm' && activeChannel.memberBots.some((m) => m.roleType === 'coordinator')
                    }
                    motion="alive"
                    state={liveChannelApeState}
                    seed={activeChannel.id}
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="telo-msg-title-row">
                    <h2>{activeChannel.name}</h2>
                    {activeChannel.kind === 'group' && (
                      <span className="telo-group-count">{activeChannel.memberBots.length} 位助手</span>
                    )}
                  </div>
                  <p className="telo-msg-subtitle">{activeChannel.description}</p>
                </div>
              </div>

              <div className="telo-msg-header-actions">
                {activeChannel.projectId && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => onOpenProjectPanel(activeChannel.projectId!)}
                  >
                    <FolderOpen size={14} />
                    {activeChannel.projectName || '群文件区'}
                  </button>
                )}
                {onOpenBrowserPanel && (
                  <button
                    type="button"
                    className={`icon-btn sb-header-globe-btn ${browserActive ? 'active' : ''}`}
                    title="打开右侧内嵌浏览器"
                    aria-label="打开右侧内嵌浏览器"
                    onClick={() => onOpenBrowserPanel(activeChannel.projectId || undefined)}
                  >
                    <Globe size={15} />
                    {browserActive && <span className="sb-header-live-dot" />}
                  </button>
                )}
                <button
                  type="button"
                  className={`btn sm ${groupInfoOpen ? 'active' : ''}`}
                  onClick={() => setGroupInfoOpen((v) => !v)}
                >
                  {activeChannel.kind === 'group' ? <Users size={14} /> : <Settings2 size={14} />}
                  {activeChannel.kind === 'group' ? '群成员与摘要' : '绑定与上下文'}
                </button>
              </div>
            </header>

            <div className="telo-msg-body-split">
              <div className="telo-msg-column">
                {!hasConfiguredProvider && !onboardingDismissed && (
                  <div className="telo-onboarding-banner" role="status">
                    <div className="telo-onboarding-left">
                      <KeyRound size={15} />
                      <span>尚未配置模型密钥：填入 API Key 或本机地址即可开始对话</span>
                    </div>
                    <div className="telo-onboarding-actions">
                      {onOpenProviderSettings && (
                        <button
                          type="button"
                          className="btn xs primary"
                          onClick={onOpenProviderSettings}
                        >
                          <Settings2 size={12} /> 去配置模型
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="暂时收起引导"
                        onClick={() => setOnboardingDismissed(true)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )}
                <div className="telo-msg-scroll" ref={msgScrollRef}>
                  {loadingMsgs ? (
                    <div className="telo-loading-row">
                      <Loader2 size={16} className="spin" /> 加载消息中…
                    </div>
                  ) : (
                    <>
                    {messages.map((m) => {
                      if (m.senderType === 'system') {
                        return (
                          <div key={m.id} className="telo-sys-pill">
                            {m.content}
                          </div>
                        );
                      }
                      const isUser = m.senderType === 'user';
                      const regularTools = (m.toolEvents || []).filter((t) => !isSteerToolEvent(t));
                      const steeredEvents = (m.toolEvents || []).filter((t) => isSteerToolEvent(t));
                      const hasTrace =
                        (m.durationMs && m.durationMs > 0) ||
                        (m.delegateTraces && m.delegateTraces.length > 0) ||
                        regularTools.length > 0;
                      const traceOpen = Boolean(expandedTraceIds[m.id]);

                      return (
                        <div
                          key={m.id}
                          className={`telo-bubble-row ${isUser ? 'is-user' : 'is-bot'}`}
                          data-outline-msg-id={isUser ? m.id : undefined}
                        >
                          {!isUser && (
                            <BotAvatar
                              styleKey={m.senderAvatarStyle}
                              avatarConfig={(m.senderBotId && botAvatarByKey.get(m.senderBotId)) || botAvatarByKey.get(m.senderName)}
                              text={m.senderAvatarText || m.senderName.slice(0, 1)}
                              size={32}
                              variant="circle"
                              isCoordinator={m.senderName === 'Telo Bot'}
                            />
                          )}
                          <div className="telo-bubble-col">
                            {!isUser && (
                              <div className="telo-bubble-meta">
                                <strong>{m.senderName}</strong>
                                <span>{formatRelativeTime(m.createdAt)}</span>
                              </div>
                            )}

                            <div className={`telo-bubble ${isUser ? 'user' : 'bot'}`}>
                              {!isUser && hasTrace && (
                                <div className="telo-trace-box">
                                  <button
                                    type="button"
                                    className="telo-trace-toggle"
                                    onClick={() =>
                                      setExpandedTraceIds((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                                    }
                                  >
                                    <CheckCircle2 size={13} />
                                      <span>
                                        处理了 {Math.max(100, m.durationMs || 100) < 150 ? '<0.1s' : `${((m.durationMs || 800) / 1000).toFixed(1)}s`}
                                        {m.delegateTraces && m.delegateTraces.length > 0
                                          ? ` · 委派 ${m.delegateTraces.map((d) => d.botName).join('、')}`
                                          : ''}
                                      </span>
                                    {traceOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                  </button>

                                  {traceOpen && (
                                    <div className="telo-trace-details">
                                      {m.delegateTraces?.map((d) => (
                                        <div key={d.runId} className="telo-trace-item">
                                          <BotAvatar
                                            styleKey={d.avatarStyle}
                                            avatarConfig={botAvatarByKey.get(d.botId) || botAvatarByKey.get(d.botName)}
                                            text={d.botName.slice(0, 1)}
                                            size={18}
                                          />
                                          <div className="telo-trace-item-body">
                                            <div className="telo-trace-item-head">
                                              <strong>
                                                {d.botName}（{d.durationMs < 100 ? '<0.1s' : `${(d.durationMs / 1000).toFixed(1)}s`}）
                                              </strong>
                                              {d.channelId && d.channelId !== activeChannel.id && (
                                                <button
                                                  type="button"
                                                  className="telo-trace-jump-btn"
                                                  onClick={() => {
                                                    void onChannelsChanged().finally(() => onSelectChannel(d.channelId!));
                                                  }}
                                                >
                                                  {d.channelName && d.channelName !== d.botName
                                                    ? `进入「${d.channelName}」`
                                                    : '查看执行记录'}
                                                </button>
                                              )}
                                            </div>
                                            <small>{d.summary.replace(/\*\*(.+?)\*\*/g, '$1')}</small>
                                          </div>
                                        </div>
                                      ))}
                                      {(() => {
                                        const stepsOpen = Boolean(expandedHistoryStepsIds[m.id]);
                                        const { visibleEvents, totalRegular, hiddenCount, hiddenErrorCount } =
                                          splitVisibleToolEvents(regularTools, stepsOpen, 3);
                                        return (
                                          <>
                                            <ToolStepsCollapseBar
                                              compact
                                              totalCount={totalRegular}
                                              hiddenCount={hiddenCount}
                                              hiddenErrorCount={hiddenErrorCount}
                                              expanded={stepsOpen}
                                              onToggle={() =>
                                                setExpandedHistoryStepsIds((prev) => ({
                                                  ...prev,
                                                  [m.id]: !prev[m.id]
                                                }))
                                              }
                                            />
                                            {visibleEvents.map((t) => (
                                              <div key={t.toolCallId} className="telo-trace-tool">
                                                <span>• {t.summary}</span>
                                                <small>{t.status === 'done' ? '已完成' : t.status === 'error' ? '失败' : t.status}</small>
                                              </div>
                                            ))}
                                          </>
                                        );
                                      })()}
                                    </div>
                                  )}
                                </div>
                              )}

                              {!isUser && steeredEvents.length > 0 && (
                                <div className="telo-steered-list">
                                  {steeredEvents.map((st) => (
                                    <SteeredPromptCard
                                      key={st.toolCallId}
                                      content={st.summary}
                                      onClickFile={handleOpenAttachmentFile}
                                      onClickImage={handlePreviewAttachmentImage}
                                    />
                                  ))}
                                </div>
                              )}

                              {m.replyTo && (
                                <div className={`telo-msg-quote-chip ${isUser ? 'on-user' : ''}`}>
                                  <span className="telo-msg-quote-author">{m.replyTo.senderName}</span>
                                  <span className="telo-msg-quote-text">{m.replyTo.excerpt}</span>
                                </div>
                              )}

                              {isUser ? (
                                (() => {
                                  const parsedUser = parseMessageAttachments(m.content);
                                  return (
                                    <div className="telo-user-msg-body">
                                      {parsedUser.attachments.length > 0 && (
                                        <AttachmentTray
                                          attachments={parsedUser.attachments}
                                          compact
                                          onClickFile={handleOpenAttachmentFile}
                                          onClickImage={handlePreviewAttachmentImage}
                                        />
                                      )}
                                      {parsedUser.text.trim() && (
                                        <div className="telo-user-text">{parsedUser.text}</div>
                                      )}
                                    </div>
                                  );
                                })()
                              ) : (
                                <RichMarkdown
                                  content={m.content}
                                  onClickFileRef={(fname) => {
                                    if (onClickFileRef) {
                                      onClickFileRef(fname, activeChannel.projectId);
                                    } else if (activeChannel.projectId) {
                                      onOpenProjectPanel(activeChannel.projectId, fname);
                                    }
                                  }}
                                  onClickWikiRef={(title) => {
                                    const found = wikiPages.find((w) => w.title === title);
                                    if (found && onOpenWikiPage) onOpenWikiPage(found.id);
                                  }}
                                  onClickCitation={
                                    onClickCitation
                                      ? (citation, quote) => onClickCitation({ citation, quote })
                                      : undefined
                                  }
                                  onCopySuccess={(label) => onNotify(label)}
                                />
                              )}

                              {!isUser && (
                                <KbSourcesBar toolEvents={m.toolEvents} onClickSource={onClickCitation} />
                              )}

                              {!isUser && (() => {
                                const deliverables = resolveMessageDeliverables({
                                  attachments: m.attachments,
                                  toolEvents: m.toolEvents,
                                  fallbackProjectId: activeChannel.projectId
                                });
                                if (deliverables.length === 0) return null;
                                return (
                                  <DeliverableFilesCard
                                    attachments={deliverables}
                                    fallbackProjectId={activeChannel.projectId}
                                    onPreview={(att, pid) => {
                                      if (onPreviewDeliverable) {
                                        onPreviewDeliverable(att, pid);
                                      } else if (att.projectId || pid) {
                                        onOpenProjectPanel((att.projectId || pid)!, att.name, att.fileId);
                                      }
                                    }}
                                    onOpenFolder={(att, pid) => {
                                      if (onOpenDeliverableFolder) {
                                        return onOpenDeliverableFolder(att, pid);
                                      }
                                      const targetPid = att.projectId || pid;
                                      if (targetPid) onOpenProjectPanel(targetPid);
                                    }}
                                    onNotify={onNotify}
                                  />
                                );
                              })()}

                              {!isUser && m.wikiNotices && m.wikiNotices.length > 0 && (
                                <div className="telo-wiki-notice-stack">
                                  {m.wikiNotices.map((wn: WikiNoticeDTO, idx: number) => (
                                    <div key={idx} className={`telo-wiki-notice-bar ${wn.kind === 'conflict' ? 'conflict' : ''}`}>
                                      <span className="telo-wiki-notice-left">
                                        {wn.kind === 'conflict' ? <AlertTriangle size={13} /> : <BookOpen size={13} />}
                                        <span>
                                          {wn.summary.replace(/\s*Wiki\s*页面/g, '记忆').replace(/\s*\bWiki\b/g, '记忆')}
                                        </span>
                                      </span>
                                      {onOpenWikiPage && (
                                        <button
                                          type="button"
                                          className="telo-wiki-notice-btn"
                                          onClick={() => onOpenWikiPage(wn.pageId, wn.conflictId)}
                                        >
                                          {wn.kind === 'conflict' ? '查看处理' : '查看记忆'}
                                        </button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className={`telo-bubble-foot ${isUser ? 'is-user' : ''}`}>
                              {!isUser && m.content.trim() && (
                                <button
                                  type="button"
                                  className={`telo-quote-reply-btn ${copiedMsgId === m.id ? 'is-copied' : ''}`}
                                  onClick={() => void handleCopyChannelMessage(m)}
                                  title="复制回复全文"
                                >
                                  {copiedMsgId === m.id ? <Check size={12} /> : <Copy size={12} />}
                                  {copiedMsgId === m.id ? '已复制' : '复制'}
                                </button>
                              )}
                              {!isUser &&
                                !isStreaming &&
                                (() => {
                                  let lastUserIdx = -1;
                                  let lastBotIdx = -1;
                                  for (let i = messages.length - 1; i >= 0; i -= 1) {
                                    if (lastBotIdx === -1 && messages[i]?.senderType === 'bot') lastBotIdx = i;
                                    if (lastUserIdx === -1 && messages[i]?.senderType === 'user') lastUserIdx = i;
                                    if (lastBotIdx !== -1 && lastUserIdx !== -1) break;
                                  }
                                  return lastUserIdx >= 0 && lastBotIdx > lastUserIdx && messages[lastBotIdx]?.id === m.id;
                                })() && (
                                  <button
                                    type="button"
                                    className="telo-quote-reply-btn"
                                    onClick={handleRegenerateChannelLast}
                                    title="原地重新生成本轮回复"
                                  >
                                    <RefreshCw size={12} />
                                    重新生成
                                  </button>
                                )}
                              <button
                                type="button"
                                className="telo-quote-reply-btn"
                                onClick={() => {
                                  setReplyToMsg(m);
                                  composerRef.current?.focus();
                                }}
                              >
                                <CornerUpLeft size={12} />
                                引用回复
                              </button>
                              {!isUser && m.taskSessionId && onOpenTaskSession && (
                                <button
                                  type="button"
                                  className="telo-quote-reply-btn telo-task-link-btn"
                                  onClick={() => onOpenTaskSession(m.taskSessionId!)}
                                  title="跳转到独立任务会话查看完整过程与产出文件"
                                >
                                  <ExternalLink size={12} />
                                  查看任务会话
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {!isStreaming &&
                      activeChannel.kind === 'dm' &&
                      !messages.some((m) => m.senderType === 'user') &&
                      (() => {
                        const dmBot =
                          installedBots.find((b) => b.id === activeChannel.memberBots[0]?.id) ||
                          installedBots.find((b) => b.name === activeChannel.name);
                        const starters = getBotStarterPrompts(dmBot);
                        if (starters.length === 0) return null;
                        return (
                          <div className="telo-starter-box" aria-label="试试这样交给我">
                            <div className="telo-starter-title">试试这样交给我（点击填入输入框，修改后再发）</div>
                            <div className="telo-starter-list">
                              {starters.map((promptText, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  className="telo-starter-chip"
                                  onClick={() => {
                                    setInputText(promptText);
                                    composerRef.current?.focus();
                                  }}
                                >
                                  <Sparkles size={13} />
                                  <span>{promptText}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )}

                  {/* Active Streaming Bubble */}
                  {isStreaming && (
                    <div className="telo-bubble-row is-bot">
                      <BotAvatar
                        styleKey={streamingBot?.avatarStyle || activeChannel.avatarStyle}
                        avatarConfig={
                          (streamingBot?.botName && botAvatarByKey.get(streamingBot.botName)) ||
                          activeChannel.memberBots[0]?.avatarConfig
                        }
                        text={streamingBot?.avatarText || activeChannel.avatarText}
                        size={32}
                        variant="circle"
                        isCoordinator={(streamingBot?.botName || activeChannel.name) === 'Telo Bot'}
                        motion="alive"
                        state={liveChannelApeState}
                        seed={streamingBot?.botName || activeChannel.id}
                      />
                      <div className="telo-bubble-col">
                        <div className="telo-bubble-meta">
                          <strong>{streamingBot?.botName || activeChannel.name}</strong>
                          <span className="telo-streaming-tag">
                            <Loader2 size={11} className="spin" /> 正在处理中
                          </span>
                        </div>
                        <div className="telo-bubble bot">
                          {streamingDelegates.length > 0 && (
                            <div className="telo-trace-box">
                              {streamingDelegates.map((d) => (
                                <div key={d.runId} className="telo-trace-item">
                                  <BotAvatar
                                    styleKey={d.avatarStyle}
                                    avatarConfig={botAvatarByKey.get(d.botId) || botAvatarByKey.get(d.botName)}
                                    text={d.botName.slice(0, 1)}
                                    size={18}
                                    motion={d.status === 'running' ? 'alive' : 'static'}
                                    state={
                                      d.status === 'running'
                                        ? 'working'
                                        : d.status === 'error'
                                          ? 'error'
                                          : 'idle'
                                    }
                                    seed={d.runId}
                                  />
                                  <div className="telo-trace-item-body">
                                    <div className="telo-trace-item-head">
                                      <strong>
                                        委派 {d.botName} ·{' '}
                                        {d.status === 'running'
                                          ? d.currentStep || '执行中…'
                                          : d.status === 'error'
                                            ? '执行异常'
                                            : `${(d.durationMs / 1000).toFixed(1)}s`}
                                      </strong>
                                      {d.channelId && d.channelId !== activeChannel.id && (
                                        <button
                                          type="button"
                                          className="telo-trace-jump-btn"
                                          onClick={() => {
                                            void onChannelsChanged().finally(() => onSelectChannel(d.channelId!));
                                          }}
                                        >
                                          {d.channelName && d.channelName !== d.botName
                                            ? `进入「${d.channelName}」`
                                            : '查看执行记录'}
                                        </button>
                                      )}
                                    </div>
                                    <small>{d.task}</small>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          {streamingTools.length > 0 && (() => {
                            const { visibleEvents, totalRegular, hiddenCount, hiddenErrorCount } =
                              splitVisibleToolEvents(streamingTools, streamingStepsExpanded, 3);
                            return (
                              <div className="telo-trace-details" style={{ marginBottom: 8 }}>
                                <ToolStepsCollapseBar
                                  compact
                                  totalCount={totalRegular}
                                  hiddenCount={hiddenCount}
                                  hiddenErrorCount={hiddenErrorCount}
                                  expanded={streamingStepsExpanded}
                                  onToggle={() => setStreamingStepsExpanded((prev) => !prev)}
                                />
                                {visibleEvents.map((t) =>
                                  isSteerToolEvent(t) ? (
                                    <SteeredPromptCard
                                      key={t.toolCallId}
                                      content={t.summary}
                                      onClickFile={handleOpenAttachmentFile}
                                      onClickImage={handlePreviewAttachmentImage}
                                    />
                                  ) : (
                                    <div key={t.toolCallId} className="telo-trace-tool">
                                      <span>• {t.summary}</span>
                                      <small>{t.status === 'running' ? '执行中…' : t.status === 'error' ? '失败' : '已完成'}</small>
                                    </div>
                                  )
                                )}
                              </div>
                            );
                          })()}
                          {(() => {
                            const resolvedClarities = streamingClarities.filter((c) => c.status !== 'pending');
                            const segs = splitContentByClarities(streamingContent, resolvedClarities);
                            if (segs.length === 0) {
                              return null;
                            }
                            return segs.map((seg) =>
                              seg.kind === 'clarity' ? (
                                <ClarityCard
                                  key={seg.key}
                                  clarity={seg.clarity}
                                  submitting={resolvingClarityId === seg.clarity.id}
                                  onResolve={handleResolveClarity}
                                />
                              ) : (
                                <RichMarkdown
                                  key={seg.key}
                                  content={seg.text}
                                  onClickFileRef={(fname) => {
                                    if (onClickFileRef) {
                                      onClickFileRef(fname, activeChannel.projectId);
                                    } else if (activeChannel.projectId) {
                                      onOpenProjectPanel(activeChannel.projectId, fname);
                                    }
                                  }}
                                  onClickWikiRef={(title) => {
                                    const found = wikiPages.find((w) => w.title === title);
                                    if (found && onOpenWikiPage) onOpenWikiPage(found.id);
                                  }}
                                  onClickCitation={
                                    onClickCitation
                                      ? (citation, quote) => onClickCitation({ citation, quote })
                                      : undefined
                                  }
                                  onCopySuccess={(label) => onNotify(label)}
                                />
                              )
                            );
                          })()}
                          <KbSourcesBar toolEvents={streamingTools} onClickSource={onClickCitation} />
                          {(() => {
                            const hasPendingApproval = streamingApprovals.some((a) => a.status === 'pending');
                            const hasPendingClarity = streamingClarities.some((c) => c.status === 'pending');
                            return (
                              <WorkingStatusBar
                                compact
                                active={isStreaming}
                                paused={hasPendingApproval || hasPendingClarity}
                                pausedReason={hasPendingApproval ? 'approval' : hasPendingClarity ? 'clarity' : null}
                                activeActionLabel={getActiveWorkingActionLabel(streamingTools, streamingDelegates)}
                              />
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  )}
                  {channelStreamError && (
                    <div className="stream-error-banner" role="alert">
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flex: 1 }}>
                        <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>{channelStreamError}</span>
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn xs"
                          onClick={() => {
                            setChannelStreamError(null);
                            handleRegenerateChannelLast();
                          }}
                        >
                          <RefreshCw size={11} />
                          重试
                        </button>
                        {onOpenProviderSettings && (
                          <button
                            type="button"
                            className="btn xs primary"
                            onClick={() => {
                              setChannelStreamError(null);
                              onOpenProviderSettings();
                            }}
                          >
                            <Settings2 size={11} />
                            配置服务商
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setChannelStreamError(null)}
                          aria-label="关闭提示"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                  <div ref={bottomRef} />
                </div>

                {!loadingMsgs && messages.length > 0 && (
                  <ChatOutlineNav
                    items={messages.filter((m) => m.senderType === 'user')}
                    scrollContainerRef={msgScrollRef}
                  />
                )}

                {/* Clean Mira/WeChat Message Composer with Pinned Clarity Dock, /btw Side Card, Quote-Reply Bar, @Bot Picker & Live Steer */}
                <div className="telo-msg-composer-wrap">
                  {(() => {
                    const pendingClarities = streamingClarities.filter((c) => c.status === 'pending');
                    const pendingApprovals = streamingApprovals.filter((a) => a.status === 'pending');
                    if (pendingClarities.length === 0 && pendingApprovals.length === 0) return null;
                    return (
                      <div className="composer-dock-alerts" aria-label="待你确认的澄清与操作权限">
                        {pendingApprovals.map((approval) => (
                          <ApprovalCard
                            key={approval.id}
                            approval={approval}
                            busy={resolvingApprovalId === approval.id}
                            onResolve={handleResolveApproval}
                          />
                        ))}
                        {pendingClarities.map((clarity) => (
                          <ClarityCard
                            key={clarity.id}
                            clarity={clarity}
                            submitting={resolvingClarityId === clarity.id}
                            onResolve={handleResolveClarity}
                          />
                        ))}
                      </div>
                    );
                  })()}

                  <PromptQueueBar
                    items={queuedPromptsByChannel[activeChannel.id] || []}
                    isStreaming={isStreaming}
                    steeringId={steeringQueueId}
                    onSteer={(item) => void handleSteerQueuedChannelPrompt(item)}
                    onWithdraw={handleWithdrawQueuedChannelPrompt}
                    onSendNow={handleSendQueuedChannelPrompt}
                  />

                  {btwState && (
                    <BtwSideCard
                      state={btwState}
                      onClose={() => setBtwState(null)}
                      onNotify={onNotify}
                    />
                  )}

                  {replyToMsg && (
                    <div className="telo-reply-draft-bar">
                      <CornerUpLeft size={13} />
                      <span className="telo-reply-draft-label">回复 {replyToMsg.senderName}：</span>
                      <span className="telo-reply-draft-text">
                        {stripAttachmentMarkerForPreview(replyToMsg.content)
                          .replace(/[#>*`\s]+/g, ' ')
                          .trim()
                          .slice(0, 80)}
                      </span>
                      <button
                        type="button"
                        className="icon-btn xs"
                        title="取消引用"
                        aria-label="取消引用回复"
                        onClick={() => setReplyToMsg(null)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )}

                  {slashMenuItems.length > 0 && (
                    <div className="telo-mention-menu telo-btw-slash-menu" role="listbox" aria-label="快捷命令与技能">
                      {slashMenuItems.map((item, idx) => {
                        const prev = idx > 0 ? slashMenuItems[idx - 1] : null;
                        const showCmdHead = item.kind === 'btw' && !prev;
                        const showSkillHead = item.kind === 'skill' && (!prev || prev.kind !== 'skill');
                        return (
                          <React.Fragment key={item.cmd}>
                            {showCmdHead && (
                              <div className="telo-mention-head telo-slash-head">
                                <span>快捷命令</span>
                                <span>Tab / Enter 填入</span>
                              </div>
                            )}
                            {showSkillHead && (
                              <>
                                {prev && <div className="telo-slash-sep" />}
                                <div className="telo-mention-head telo-slash-head">
                                  <span>技能指令（/skill:）</span>
                                  <span>Tab / Enter 填入</span>
                                </div>
                              </>
                            )}
                            <button
                              type="button"
                              className={`telo-mention-item telo-slash-item ${idx === slashIdx ? 'active' : ''}`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                selectMsgSlashItem(item);
                              }}
                            >
                              <span className={`telo-wiki-mini-ico ${item.kind === 'skill' ? 'is-skill' : ''}`}>
                                {item.kind === 'btw' ? (
                                  <MessageCircleQuestion size={13} />
                                ) : (
                                  <Sparkles size={13} />
                                )}
                              </span>
                              <span className="telo-slash-item-body">
                                <span className="telo-slash-item-top">
                                  <code className={`telo-slash-code ${item.kind === 'skill' ? 'is-skill' : ''}`}>
                                    {item.cmd}
                                  </code>
                                  <span className="telo-slash-label">
                                    {item.kind === 'btw' ? item.title : item.skill.label}
                                  </span>
                                </span>
                                <span className="telo-slash-desc">
                                  {item.kind === 'btw' ? item.desc : item.skill.desc}
                                </span>
                              </span>
                            </button>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  )}

                  {mentionQuery !== null && (mentionCandidates.length > 0 || wikiMentionCandidates.length > 0) && (
                    <div className="telo-mention-menu">
                      {mentionCandidates.length > 0 && (
                        <>
                          <div className="telo-mention-head">群内助手成员</div>
                          {mentionCandidates.map((b, i) => (
                            <button
                              key={b.id}
                              type="button"
                              className={`telo-mention-item ${i === mentionIdx ? 'active' : ''}`}
                              onClick={() => insertMention(b)}
                            >
                              <BotAvatar
                                styleKey={b.avatarStyle}
                                avatarConfig={b.avatarConfig}
                                text={b.avatarText}
                                size={22}
                                isCoordinator={b.roleType === 'coordinator'}
                              />
                              <strong>{b.name}</strong>
                              <small>{b.shortTitle}</small>
                            </button>
                          ))}
                        </>
                      )}
                      {wikiMentionCandidates.length > 0 && (
                        <>
                          <div className="telo-mention-head">引用个人记忆</div>
                          {wikiMentionCandidates.map((w) => (
                            <button
                              key={w.id}
                              type="button"
                              className="telo-mention-item"
                              onClick={() => insertWikiMention(w)}
                            >
                              <span className="telo-wiki-mini-ico">
                                <BookOpen size={13} />
                              </span>
                              <strong>{w.title}</strong>
                              <small>{w.tags[0] ? `#${w.tags[0]}` : '个人 Wiki'}</small>
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}

                  {activeChannelRunInfo?.status === 'queued' && (
                    <div className="run-queued-banner" role="status">
                      <Loader2 size={13} className="spin" />
                      <span>
                        当前已有 3 个后台任务并行执行，本对话排在第 {activeChannelRunInfo.queuePosition || 1} 位，前序任务结束后会自动开工…
                      </span>
                    </div>
                  )}

                  <div className="telo-msg-composer">
                    {pendingAttachments.length > 0 && (
                      <>
                        <AttachmentTray
                          attachments={pendingAttachments}
                          removable
                          onRemove={(id) =>
                            setPendingAttachments((prev) => {
                              const target = prev.find((item) => item.id === id);
                              if (target?.previewUrl?.startsWith('blob:')) {
                                URL.revokeObjectURL(target.previewUrl);
                              }
                              return prev.filter((item) => item.id !== id);
                            })
                          }
                          onClickFile={handleOpenAttachmentFile}
                          onClickImage={handlePreviewAttachmentImage}
                        />
                        {!inputText.trim() && (
                          <AttachmentIntentPills
                            attachments={pendingAttachments}
                            disabled={isStreaming}
                            onSelectIntent={(prompt) => {
                              if (!activeChannel) return;
                              void sendChannelPrompt(
                                activeChannel,
                                prompt,
                                pendingAttachments,
                                replyToMsg?.id || null,
                                true
                              );
                            }}
                          />
                        )}
                      </>
                    )}
                    <textarea
                      ref={composerRef}
                      rows={2}
                      placeholder={
                        isStreaming
                          ? '助手正在处理中，输入下一条指令按回车即可排队…'
                          : !inputText && predictedNext
                            ? predictedNext
                            : activeChannel.kind === 'group'
                              ? `在「${activeChannel.name}」发消息，输入 @ 可指定群内助手`
                              : `给 ${activeChannel.name} 发消息，直接说出要办的事`
                      }
                      value={inputText}
                      onChange={(e) => {
                        if (e.target.value) setPredictedNext('');
                        handleInputChange(e.target.value);
                      }}
                      onPaste={(e) => {
                        const pastedFiles = Array.from(e.clipboardData?.files || []);
                        if (pastedFiles.length > 0) {
                          e.preventDefault();
                          void handleAttachFile(pastedFiles);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (slashMenuItems.length > 0) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setSlashIdx((i) => (i + 1) % slashMenuItems.length);
                            return;
                          }
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setSlashIdx((i) => (i - 1 + slashMenuItems.length) % slashMenuItems.length);
                            return;
                          }
                          if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                            e.preventDefault();
                            selectMsgSlashItem(slashMenuItems[slashIdx] || slashMenuItems[0]!);
                            return;
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            setInputText((prev) => prev.replace(/(\/[\u4e00-\u9fa5A-Za-z0-9_.:-]*)$/, ''));
                            return;
                          }
                        }
                        if (e.key === 'Tab' && !inputText && predictedNext && !isStreaming) {
                          e.preventDefault();
                          handleInputChange(predictedNext);
                          setPredictedNext('');
                          return;
                        }
                        if (mentionQuery !== null && mentionCandidates.length > 0) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setMentionIdx((i) => (i + 1) % mentionCandidates.length);
                            return;
                          }
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setMentionIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                            return;
                          }
                          if (e.key === 'Enter' || e.key === 'Tab') {
                            e.preventDefault();
                            insertMention(mentionCandidates[mentionIdx] || mentionCandidates[0]!);
                            return;
                          }
                          if (e.key === 'Escape') {
                            setMentionQuery(null);
                            return;
                          }
                        }
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          setPredictedNext('');
                          void handleSend();
                        }
                      }}
                    />
                    {!inputText && predictedNext && !isStreaming && (
                      <button
                        type="button"
                        className="telo-predict-hint"
                        onClick={() => {
                          handleInputChange(predictedNext);
                          setPredictedNext('');
                        }}
                      >
                        <span className="telo-predict-tab-kbd">Tab</span>
                        <span>填入预测的下一条输入</span>
                      </button>
                    )}

                    <div className="telo-msg-composer-bar">
                      <div className="telo-msg-composer-left">
                        <input
                          ref={attachRef}
                          type="file"
                          multiple
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            void handleAttachFile(e.target.files);
                            e.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          className="icon-btn sm"
                          title="上传或粘贴文档、表格、PPT 与图片作为附件"
                          onClick={() => attachRef.current?.click()}
                        >
                          <Paperclip size={15} />
                        </button>
                      </div>

                      <div className="telo-msg-composer-right">
                        {enhanceUndoText !== null && (
                          <button
                            type="button"
                            className="composer-btn undo"
                            onClick={handleUndoEnhance}
                            title="还原增强前的原始输入"
                          >
                            <Undo2 size={13} />
                            <span>撤销增强</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="composer-btn"
                          onClick={() => void handleEnhancePrompt()}
                          disabled={isEnhancing || isStreaming || !inputText.trim()}
                          title="优化当前提示词表达"
                        >
                          {isEnhancing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                          <span>{isEnhancing ? '增强中...' : '增强提示词'}</span>
                        </button>
                        {isStreaming && (
                          <button
                            type="button"
                            className="btn xs danger"
                            onClick={() => {
                              abortControllersRef.current.get(activeChannel.id)?.abort();
                              abortControllersRef.current.delete(activeChannel.id);
                              setActiveRunsByChannel((prev) => {
                                if (!prev[activeChannel.id]) return prev;
                                const next = { ...prev };
                                delete next[activeChannel.id];
                                return next;
                              });
                              setStreamingChannelId((cur) => (cur === activeChannel.id ? null : cur));
                              void api.abortChannel(activeChannel.id);
                            }}
                          >
                            <Square size={11} /> 停止
                          </button>
                        )}
                        <button
                          type="button"
                          className="telo-send-circle"
                          disabled={!inputText.trim() && pendingAttachments.length === 0}
                          title={isStreaming ? '加入排队 (Enter)' : '发送消息'}
                          aria-label={isStreaming ? '加入排队' : '发送消息'}
                          onClick={() => void handleSend()}
                        >
                          <ArrowUp size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Drawer: Group Members & Shared Summary */}
              {groupInfoOpen && (
                <aside className="telo-right-drawer">
                  <div className="telo-drawer-head">
                    <strong>{activeChannel.kind === 'group' ? '群成员与共享上下文' : '对话绑定与上下文'}</strong>
                    <button type="button" className="icon-btn sm" onClick={() => setGroupInfoOpen(false)}>
                      <X size={15} />
                    </button>
                  </div>
                  <div className="telo-drawer-scroll">
                    <div className="telo-drawer-sec">
                      <label className="field-label">绑定项目工作区（产出文件自动落入）</label>
                      <select
                        className="field-input"
                        value={activeChannel.projectId || ''}
                        onChange={async (e) => {
                          await api.updateChannel(activeChannel.id, { projectId: e.target.value || null });
                          await onChannelsChanged();
                          onNotify('已更新绑定项目');
                        }}
                      >
                        <option value="">暂不绑定项目</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="telo-drawer-sec">
                      <label className="field-label">挂载知识库</label>
                      <div className="telo-pill-wrap">
                        {knowledgeBases.length === 0 ? (
                          <span className="telo-muted-hint">暂无知识库</span>
                        ) : (
                          knowledgeBases.map((kb) => {
                            const on = activeChannel.kbIds.includes(kb.id);
                            return (
                              <button
                                key={kb.id}
                                type="button"
                                className={`telo-chip-toggle ${on ? 'active' : ''}`}
                                onClick={async () => {
                                  const next = on
                                    ? activeChannel.kbIds.filter((x) => x !== kb.id)
                                    : [...activeChannel.kbIds, kb.id];
                                  await api.updateChannel(activeChannel.id, { kbIds: next });
                                  await onChannelsChanged();
                                }}
                              >
                                {on && <Check size={11} />}
                                {kb.name}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {activeChannel.kind === 'group' && (
                      <>
                        <div className="telo-drawer-sec">
                          <label className="field-label">群内助手（点击拉入或移出）</label>
                          <div className="telo-pill-wrap">
                            {installedBots.map((b) => {
                              const inGroup = activeChannel.memberBotIds.includes(b.id);
                              return (
                                <button
                                  key={b.id}
                                  type="button"
                                  className={`telo-chip-toggle ${inGroup ? 'active' : ''}`}
                                  onClick={() => void toggleGroupMember(b.id)}
                                >
                                  {inGroup && <Check size={11} />}
                                  {b.name}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="telo-drawer-sec">
                          <label className="field-label">
                            <Sparkles size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                            群共享工作摘要（新拉助手自动同步）
                          </label>
                          <div className="telo-summary-box">
                            {activeChannel.groupSummary ? (
                              <div className="telo-summary-list">
                                {activeChannel.groupSummary
                                  .split('\n')
                                  .map((line) => line.replace(/^-\s*/, '').trim())
                                  .filter(Boolean)
                                  .map((line, i) => (
                                    <div key={i} className="telo-summary-item">
                                      <span className="telo-summary-dot" />
                                      <span>{line}</span>
                                    </div>
                                  ))}
                              </div>
                            ) : (
                              <span>群内产生工作对话后，系统将自动沉淀阶段目标与交付摘要。</span>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </aside>
              )}
            </div>
          </>
        )}
      </div>

      {/* Create Multi-Bot Work Group Modal */}
      {createGroupOpen && (
        <div className="modal-backdrop" onMouseDown={() => setCreateGroupOpen(false)}>
          <form
            className="dialog-box"
            style={{ maxWidth: 520 }}
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={handleCreateGroup}
          >
            <div className="dialog-header">
              <h3>新建多助手工作群</h3>
              <button type="button" className="icon-btn" onClick={() => setCreateGroupOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label className="field-label" htmlFor="grp-name">
                  群聊名称
                </label>
                <input
                  id="grp-name"
                  className="field-input"
                  placeholder="例如：2026 秋季《人工智能》建课群"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  autoFocus
                />
              </div>

              <div>
                <label className="field-label">选择加入群聊的助手（已选 {groupMemberIds.length} 位）</label>
                <div className="telo-pill-wrap">
                  {installedBots.map((b) => {
                    const checked = groupMemberIds.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        className={`telo-chip-toggle ${checked ? 'active' : ''}`}
                        onClick={() =>
                          setGroupMemberIds((prev) =>
                            prev.includes(b.id) ? prev.filter((x) => x !== b.id) : [...prev, b.id]
                          )
                        }
                      >
                        <BotAvatar
                          styleKey={b.avatarStyle}
                          avatarConfig={b.avatarConfig}
                          text={b.avatarText}
                          size={16}
                          isCoordinator={b.roleType === 'coordinator'}
                        />
                        {b.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="field-label">关联项目目录（选填，用于存放群产出文件）</label>
                <select
                  className="field-input"
                  value={groupProjectId}
                  onChange={(e) => setGroupProjectId(e.target.value)}
                >
                  <option value="">暂不绑定项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setCreateGroupOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={!groupName.trim() || groupMemberIds.length === 0}
              >
                创建工作群
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Teamily AI-style Right-Click & Hover Context Menu */}
      {ctxMenu && (
        <div
          className="telo-chan-ctx-menu"
          role="menu"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 184),
            top: Math.min(ctxMenu.y, window.innerHeight - 172)
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="telo-chan-ctx-item"
            onClick={() => void handleTogglePin(ctxMenu.channel)}
          >
            {ctxMenu.channel.pinned ? <PinOff size={14} /> : <Pin size={14} />}
            <span>{ctxMenu.channel.pinned ? '取消置顶' : '置顶对话'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="telo-chan-ctx-item"
            onClick={() => void handleToggleUnread(ctxMenu.channel)}
          >
            <CircleDot size={14} />
            <span>{ctxMenu.channel.unreadCount > 0 ? '标为已读' : '标记为未读'}</span>
          </button>
          {ctxMenu.channel.kind === 'group' && (
            <button
              type="button"
              role="menuitem"
              className="telo-chan-ctx-item"
              onClick={() => {
                onSelectChannel(ctxMenu.channel.id);
                setGroupInfoOpen(true);
                setCtxMenu(null);
              }}
            >
              <Users size={14} />
              <span>群成员与摘要</span>
            </button>
          )}
          {!isProtectedMainChannel(ctxMenu.channel) && (
            <>
              <div className="telo-chan-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="telo-chan-ctx-item danger"
                onClick={() => {
                  const target = ctxMenu.channel;
                  setCtxMenu(null);
                  setDeleteTarget(target);
                }}
              >
                <Trash2 size={14} />
                <span>删除对话</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Teamily AI-style Centered Delete Conversation Confirmation Modal */}
      {deleteTarget && (
        <div
          className="modal-backdrop telo-delete-backdrop"
          style={{ zIndex: 170 }}
          onMouseDown={() => {
            if (!deletingChannel) setDeleteTarget(null);
          }}
        >
          <div
            className="telo-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="telo-delete-dialog-title"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <h3 id="telo-delete-dialog-title" className="telo-delete-title">
              删除对话
            </h3>
            <p className="telo-delete-desc">这将永久删除此对话和所有消息。</p>
            <div className="telo-delete-actions">
              <button
                type="button"
                className="telo-delete-cancel-btn"
                disabled={deletingChannel}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="telo-delete-confirm-btn"
                disabled={deletingChannel}
                onClick={() => void handleConfirmDeleteChannel()}
              >
                {deletingChannel && <Loader2 size={14} className="spin" />}
                <span>删除</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
