import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BotDTO,
  ChannelAttachmentDTO,
  ClarityRequestDTO,
  ExpertDTO,
  KnowledgeBaseDTO,
  MessageDTO,
  ModelProviderDTO,
  PermissionPolicy,
  ProjectFileDTO,
  ResolveClarityRequest,
  RunMode,
  SessionDTO,
  SkillDTO,
  ThinkingLevel,
  ToolApprovalDTO,
  ToolEventDTO,
  UserDTO,
  UserSettingsDTO,
  WikiNoticeDTO,
  WikiPageDTO
} from '@teachcub/shared';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  MessageSquare,
  PanelLeftOpen,
  PanelRight,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { BtwSideCard, type BtwSideState } from './BtwSideCard';
import { ChatOutlineNav } from './ChatOutlineNav';
import { Composer, type SlashCommandKey } from './Composer';
import { TeloLogo } from './BotAvatar';
import { ClarityCard } from './ClarityCard';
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
import {
  isSteerToolEvent,
  PromptQueueBar,
  SteeredPromptCard,
  type QueuedPromptItem
} from './PromptQueueBar';
import {
  parseMessageAttachments,
  splitContentByClarities,
  type ChatAttachmentItem
} from '../utils/attachments';
import { resolveMessageDeliverables } from '../utils/deliverables';

export interface StreamingDraft {
  content: string;
  thinking: string;
  toolEvents: ToolEventDTO[];
  model?: string;
}

interface ChatWorkspaceProps {
  user: UserDTO;
  settings: UserSettingsDTO;
  providers: ModelProviderDTO[];
  hasConfiguredProvider?: boolean;
  knowledgeBases: KnowledgeBaseDTO[];
  selectedKbIds: string[];
  activeExpert: ExpertDTO | null;
  installedBots?: BotDTO[];
  skills?: SkillDTO[];
  wikiPages?: WikiPageDTO[];
  sidebarCollapsed: boolean;
  rightPanelOpen: boolean;
  activeSession: SessionDTO | null;
  activeProjectName: string | null;
  projectFiles?: ProjectFileDTO[];
  messages: MessageDTO[];
  loadingMessages: boolean;
  streamingDraft: StreamingDraft | null;
  isStreaming: boolean;
  streamError: string | null;
  approvals: ToolApprovalDTO[];
  resolvingApprovalIds: Record<string, boolean>;
  clarities?: ClarityRequestDTO[];
  resolvingClarityIds?: Record<string, boolean>;
  composerText: string;
  composerFocusTick?: number;
  draftMode: RunMode;
  draftPermission: PermissionPolicy;
  draftModel: string;
  draftThinkingLevel: ThinkingLevel;
  isEnhancing: boolean;
  canUndoEnhance: boolean;
  predictedNextInput?: string;
  onClearPrediction?: () => void;
  onExpandSidebar: () => void;
  onToggleRightPanel: () => void;
  onOpenRightPanel: () => void;
  onOpenBrowserPanel?: () => void;
  browserActive?: boolean;
  onOpenSearch: () => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onComposerTextChange: (next: string) => void;
  onSendMessage: (text: string) => void;
  onQueueMessage?: (text: string) => void;
  queuedPrompts?: QueuedPromptItem[];
  steeringQueueId?: string | null;
  onSteerQueuedPrompt?: (item: QueuedPromptItem) => void;
  onWithdrawQueuedPrompt?: (item: QueuedPromptItem) => void;
  onSendQueuedPrompt?: (item: QueuedPromptItem) => void;
  onSteerMessage?: (text: string) => void;
  onAbortStream: () => void;
  onDismissError: () => void;
  onResolveApproval: (
    approvalId: string,
    decision: 'approved' | 'rejected',
    rememberForSession?: boolean
  ) => Promise<void>;
  onResolveClarity?: (clarityId: string, payload: ResolveClarityRequest) => Promise<void> | void;
  onOpenWikiPage?: (pageId: string, conflictId?: string) => void;
  onClickCitation?: (target: CitationClickTarget) => void;
  onClickFileRef?: (fileName: string) => void;
  onPreviewDeliverable?: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void;
  onOpenDeliverableFolder?: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void | Promise<void>;
  onNotify?: (message: string, type?: 'info' | 'error') => void;
  onEnhancePrompt: () => void;
  onUndoEnhance: () => void;
  onChangeMode: (mode: RunMode) => void;
  onChangePermission: (permission: PermissionPolicy) => void;
  onChangeModel: (model: string) => void;
  onChangeThinkingLevel: (level: ThinkingLevel) => void;
  onToggleKb: (kbId: string) => void;
  onClearKbs: () => void;
  onOpenCreateKb: () => void;
  onManageKbs: () => void;
  onInspectExpert: (expert: ExpertDTO) => void;
  onClearExpert: () => void;
  onExecuteSlashCommand: (cmd: SlashCommandKey) => void;
  onAttachFiles?: (files: File[]) => void;
  pendingAttachments?: ChatAttachmentItem[];
  onRemoveAttachment?: (id: string) => void;
  onClickAttachmentFile?: (att: ChatAttachmentItem) => void;
  onClickAttachmentImage?: (att: ChatAttachmentItem) => void;
  onRegenerateLast?: () => void;
  onExportSession?: () => void;
  onOpenProviderSettings: () => void;
}

const STARTER_PROMPTS = [
  {
    title: '设计一门本科课程大纲',
    desc: '按周次规划教学目标、重难点与考核方案',
    prompt: '请帮我设计一门 16 周的《人工智能导论》本科课程教学大纲，包含每周主题、实验任务和考核权重。'
  },
  {
    title: '梳理科研文献综述框架',
    desc: '提炼研究脉络、方法对比与待解决痛点',
    prompt: '请帮我拟定一份关于「大模型在高等教育个性化辅导中的应用」文献综述三级提纲，并列出关键对比维度。'
  },
  {
    title: '整理当前项目文档结构',
    desc: '列出项目目录文件并生成一份结构化说明',
    prompt: '请先查看当前项目目录已有文件，帮我整理一份清晰的项目 README.md 结构说明。'
  },
  {
    title: '草拟教研室周工作总结',
    desc: '按教学运行、科研推进与下周计划分栏整理',
    prompt: '请帮我起草一份简洁专业的高校教研室本周工作简报模板，包含教学运行、科研进展与下周重点三部分。'
  }
];

const ThinkingBlock: React.FC<{
  thinking: string;
  isLive: boolean;
  autoCollapse: boolean;
}> = ({ thinking, isLive, autoCollapse }) => {
  const [expanded, setExpanded] = useState<boolean>(isLive || !autoCollapse);

  useEffect(() => {
    if (!isLive && autoCollapse) {
      setExpanded(false);
    }
  }, [isLive, autoCollapse]);

  return (
    <div className="thinking-card">
      <button
        type="button"
        className="thinking-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className="thinking-toggle-left">
          {isLive ? <span className="thinking-dot" /> : <Brain size={13} />}
          <span>{isLive ? '正在深度思考...' : '思考过程'}</span>
        </span>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {expanded && <div className="thinking-body">{thinking}</div>}
    </div>
  );
};

const TOOL_LABELS: Record<string, string> = {
  write_project_file: '写入文件',
  read_project_file: '读取文件',
  list_project_files: '查看文件',
  find_project_files: '查找文件',
  rename_project_file: '重命名文件',
  export_office_document: '导出文档',
  manage_task_checklist: '任务进度',
  ask_clarification: '补充确认',
  load_skill_guide: '启用技能',
  read_skill_reference: '读取参考模板',
  update_project_context: '更新项目口径卡',
  read_skill: '启用技能',
  read_chat_attachment: '读取对话附件',
  delegate_to_bot: '协同分工',
  list_workspace_resources: '空间资源',
  create_or_update_bot: '配置助手',
  create_team_group: '组建群聊',
  manage_scheduled_task: '定时任务',
  search_personal_memory: '查阅记忆',
  save_personal_memory: '保存记忆',
  search_knowledge_base: '查阅知识库',
  read_knowledge_base_file: '精读知识库',
  run_role_validator: '自动核验',
  run_project_script: '脚本运算',
  run_local_command: '本机终端',
  save_bot_note: '岗位备忘',
  list_bot_notes: '读取备忘',
  search_project_files: '搜索文件',
  edit_project_file: '修改文件',
  fetch_url: '读取网页',
  web_search: '联网检索',
  fetch_webpage: '读取网页',
  browser_navigate: '打开网页',
  browser_click: '点击页面',
  browser_type: '页面输入',
  browser_read_page: '读取页面',
  format_academic_citation: '引文排版',
  export_ics_calendar: '导出日程',
  generate_quiz_sheet: '生成测验卷',
  analyze_csv_table: '分析表格',
  call_custom_connector: '外部服务'
};

function getToolDisplayName(toolName: string): string {
  return TOOL_LABELS[toolName] || toolName;
}

function parseApprovalArgs(raw: string): {
  fileName?: string;
  contentPreview?: string;
  command?: string;
  cwd?: string;
  riskNote?: string;
  raw: string;
} {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      const command = typeof parsed.command === 'string' ? parsed.command : undefined;
      const cwd = typeof parsed.cwd === 'string' ? parsed.cwd : undefined;
      const riskNote = typeof parsed.riskNote === 'string' ? parsed.riskNote : undefined;
      if (command) {
        return { command, cwd, riskNote, raw };
      }
      const fileName = typeof parsed.name === 'string' ? parsed.name : undefined;
      const content = typeof parsed.content === 'string' ? parsed.content : undefined;
      if (fileName || content) {
        return {
          fileName,
          contentPreview: content ? (content.length > 260 ? `${content.slice(0, 260)}…` : content) : undefined,
          raw
        };
      }
    }
  } catch {
    // fallback to raw preview
  }
  return { raw };
}

function formatToolSummary(event: ToolEventDTO): string {
  const raw = (event.summary || '').trim();
  if (raw === '默认检索可用知识库（毫秒级轻检）') {
    return '已自动参考知识库相关资料';
  }
  return raw;
}

const ToolEventRow: React.FC<{ event: ToolEventDTO; awaitingApproval?: boolean }> = ({
  event,
  awaitingApproval = false
}) => {
  const [showPreview, setShowPreview] = useState(event.status === 'error');
  const displayName = getToolDisplayName(event.toolName);
  const displaySummary = formatToolSummary(event);

  const statusBadge = () => {
    if (event.status === 'running' && awaitingApproval) {
      return (
        <span className="badge warning">
          <ShieldAlert size={11} />
          待确认
        </span>
      );
    }
    switch (event.status) {
      case 'running':
        return (
          <span className="badge brand">
            <Loader2 size={11} className="spin" />
            执行中
          </span>
        );
      case 'done':
        return (
          <span className="badge success">
            <CheckCircle2 size={11} />
            已完成
          </span>
        );
      case 'rejected':
        return (
          <span className="badge warning">
            <Ban size={11} />
            已拒绝
          </span>
        );
      case 'error':
        return (
          <span className="badge error">
            <AlertCircle size={11} />
            执行失败
          </span>
        );
    }
  };

  return (
    <div className="tool-event-card">
      <div className="tool-event-top">
        <div className="tool-event-left">
          <Wrench size={13} color="var(--ds-text-muted)" style={{ flexShrink: 0 }} />
          <span className="tool-event-name">{displayName}</span>
          {displaySummary && displaySummary !== displayName && displaySummary !== `调用 ${event.toolName}` && (
            <span className="tool-event-summary" title={displaySummary}>
              {displaySummary}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {statusBadge()}
          {event.resultPreview && (
            <button
              type="button"
              className="btn xs"
              onClick={() => setShowPreview((v) => !v)}
            >
              {showPreview ? '收起结果' : '查看结果'}
              {showPreview ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
          )}
        </div>
      </div>
      {showPreview && event.resultPreview && (
        <div className="tool-event-preview">{event.resultPreview}</div>
      )}
    </div>
  );
};

export const ApprovalCard: React.FC<{
  approval: ToolApprovalDTO;
  busy: boolean;
  onResolve: (id: string, decision: 'approved' | 'rejected', rememberForSession?: boolean) => Promise<void>;
}> = ({ approval, busy, onResolve }) => {
  const isPending = approval.status === 'pending';
  const isApproved = approval.status === 'approved';
  const isRejected = approval.status === 'rejected';
  const toolLabel = getToolDisplayName(approval.toolName);
  const parsedArgs = useMemo(() => parseApprovalArgs(approval.argsPreview || ''), [approval.argsPreview]);

  if (!isPending) {
    return (
      <div className={`approval-card compact ${approval.status}`} role="region" aria-label="工具执行权限确认结果">
        <div className="approval-head">
          <div className="approval-title-row">
            <span className="approval-icon">
              {isApproved ? <ShieldCheck size={14} /> : <Ban size={14} />}
            </span>
            <span>
              {isApproved ? '已同意执行' : '已拒绝执行'} · {approval.summary || toolLabel}
            </span>
            {approval.requestedByBotName && (
              <span className="badge brand">来自 {approval.requestedByBotName}</span>
            )}
          </div>
          <span className={`badge ${isApproved ? 'success' : 'warning'}`}>
            {isApproved ? '已同意' : '已拒绝'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={`approval-card ${approval.status}`} role="region" aria-label="工具执行权限确认">
      <div className="approval-head">
        <div className="approval-title-row">
          <span className="approval-icon">
            <ShieldAlert size={15} />
          </span>
          <span>等待确认操作权限</span>
          {approval.requestedByBotName && (
            <span className="badge brand">来自 {approval.requestedByBotName}</span>
          )}
          <span className="tool-event-name">{toolLabel}</span>
        </div>
        <span className="badge brand">待确认</span>
      </div>

      {approval.summary && <div className="approval-summary">{approval.summary}</div>}

      {parsedArgs.command ? (
        <div className="approval-preview-box">
          {parsedArgs.riskNote && (
            <div className="approval-preview-row">
              <span className="approval-preview-label">授权说明</span>
              <span className="approval-preview-value">{parsedArgs.riskNote}</span>
            </div>
          )}
          {parsedArgs.cwd && (
            <div className="approval-preview-row">
              <span className="approval-preview-label">工作目录</span>
              <span className="approval-preview-value">{parsedArgs.cwd}</span>
            </div>
          )}
          <pre className="approval-args" style={{ marginTop: 6 }}>{parsedArgs.command}</pre>
        </div>
      ) : parsedArgs.fileName || parsedArgs.contentPreview ? (
        <div className="approval-preview-box">
          {parsedArgs.fileName && (
            <div className="approval-preview-row">
              <span className="approval-preview-label">目标文件</span>
              <span className="approval-preview-value">{parsedArgs.fileName}</span>
            </div>
          )}
          {parsedArgs.contentPreview && (
            <div className="approval-preview-content">{parsedArgs.contentPreview}</div>
          )}
          <details className="approval-raw-details">
            <summary>查看原始参数</summary>
            <pre className="approval-args">{parsedArgs.raw}</pre>
          </details>
        </div>
      ) : (
        approval.argsPreview && <pre className="approval-args">{approval.argsPreview}</pre>
      )}

      <div className="approval-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void onResolve(approval.id, 'rejected', false)}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <X size={13} />}
          拒绝
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          title={approval.rememberScopeLabel || '本会话内同类操作自动放行'}
          onClick={() => void onResolve(approval.id, 'approved', true)}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
          本会话记住并放行
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={() => void onResolve(approval.id, 'approved', false)}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
          同意本次
        </button>
      </div>
    </div>
  );
};

const MarkdownContent: React.FC<{
  content: string;
  onClickFileRef?: (fname: string) => void;
  onClickWikiRef?: (title: string) => void;
  onClickCitation?: (citation: string, surroundingQuote?: string) => void;
}> = React.memo(({ content, onClickFileRef, onClickWikiRef, onClickCitation }) => (
  <RichMarkdown
    content={content}
    onClickFileRef={onClickFileRef}
    onClickWikiRef={onClickWikiRef}
    onClickCitation={onClickCitation}
  />
));

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  user,
  settings,
  providers,
  hasConfiguredProvider = true,
  knowledgeBases,
  selectedKbIds,
  activeExpert,
  installedBots = [],
  skills = [],
  wikiPages = [],
  sidebarCollapsed,
  rightPanelOpen,
  activeSession,
  activeProjectName,
  projectFiles = [],
  messages,
  loadingMessages,
  streamingDraft,
  isStreaming,
  streamError,
  approvals,
  resolvingApprovalIds,
  clarities = [],
  resolvingClarityIds = {},
  composerText,
  composerFocusTick = 0,
  draftMode,
  draftPermission,
  draftModel,
  draftThinkingLevel,
  isEnhancing,
  canUndoEnhance,
  predictedNextInput,
  onClearPrediction,
  onExpandSidebar,
  onToggleRightPanel,
  onOpenRightPanel,
  onOpenBrowserPanel,
  browserActive = false,
  onOpenSearch,
  onRenameSession,
  onComposerTextChange,
  onSendMessage,
  onQueueMessage,
  queuedPrompts = [],
  steeringQueueId = null,
  onSteerQueuedPrompt,
  onWithdrawQueuedPrompt,
  onSendQueuedPrompt,
  onSteerMessage,
  onAbortStream,
  onDismissError,
  onResolveApproval,
  onResolveClarity,
  onOpenWikiPage,
  onClickCitation,
  onClickFileRef,
  onPreviewDeliverable,
  onOpenDeliverableFolder,
  onNotify,
  onEnhancePrompt,
  onUndoEnhance,
  onChangeMode,
  onChangePermission,
  onChangeModel,
  onChangeThinkingLevel,
  onToggleKb,
  onClearKbs,
  onOpenCreateKb,
  onManageKbs,
  onInspectExpert,
  onClearExpert,
  onExecuteSlashCommand,
  onAttachFiles,
  pendingAttachments = [],
  onRemoveAttachment,
  onClickAttachmentFile,
  onClickAttachmentImage,
  onRegenerateLast,
  onExportSession,
  onOpenProviderSettings
}) => {
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [btwState, setBtwState] = useState<BtwSideState | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const [expandedToolMsgIds, setExpandedToolMsgIds] = useState<Record<string, boolean>>({});
  const [streamingToolsExpanded, setStreamingToolsExpanded] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  useEffect(() => {
    setRenamingTitle(false);
    setBtwState(null);
    setStreamingToolsExpanded(false);
  }, [activeSession?.id]);

  useEffect(() => {
    if (!isStreaming) {
      setStreamingToolsExpanded(false);
    }
  }, [isStreaming]);

  // Auto-scroll when content streams or new messages/approvals arrive
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [
    messages.length,
    streamingDraft?.content,
    streamingDraft?.thinking,
    streamingDraft?.toolEvents.length,
    approvals.length
  ]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickBottomRef.current = distanceFromBottom < 120;
  };

  const renameCommittedRef = useRef(false);

  const beginInlineRename = () => {
    if (!activeSession) return;
    renameCommittedRef.current = false;
    setTitleInput(activeSession.title);
    setRenamingTitle(true);
  };

  const cancelInlineRename = () => {
    renameCommittedRef.current = true;
    setRenamingTitle(false);
  };

  const commitInlineRename = async () => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    setRenamingTitle(false);
    if (!activeSession) return;
    const trimmed = titleInput.trim();
    if (!trimmed || trimmed === activeSession.title.trim()) return;
    await onRenameSession(activeSession.id, trimmed);
  };

  const copyMessage = async (msg: MessageDTO) => {
    const ok = await copyCleanMessageText(msg.content);
    if (ok) {
      setCopiedId(msg.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 2000);
    }
  };

  const currentMode = activeSession?.mode ?? draftMode;
  const currentPermission = activeSession?.permission ?? draftPermission;
  const currentModel = activeSession?.model || draftModel;
  const currentThinking = activeSession?.thinkingLevel ?? draftThinkingLevel;
  const hasConversation = messages.length > 0 || Boolean(streamingDraft) || approvals.length > 0;

  const handleAskBtw = async (question: string) => {
    setBtwState({ question, answer: '', loading: true, error: null });
    try {
      const res = await api.askBtw({
        question,
        sessionId: activeSession?.id,
        model: currentModel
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

  return (
    <main className="main-pane">
      {/* Topbar: Breadcrumb + Search + Right Panel Toggle */}
      <header className="conversation-topbar">
        <div className="topbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开侧边栏 (Ctrl+B)"
              aria-label="展开侧边栏"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}

          <div className="topbar-breadcrumb">
            {activeSession?.projectId ? (
              <button
                type="button"
                className="crumb-scope"
                onClick={onOpenRightPanel}
                title="展开项目文件管理器"
              >
                <FolderOpen size={14} />
                <span>{activeProjectName || activeSession.projectName || '关联项目'}</span>
              </button>
            ) : (
              <span className="crumb-scope" style={{ cursor: 'default' }}>
                <MessageSquare size={14} />
                <span>独立对话</span>
              </span>
            )}

            <span className="crumb-sep">/</span>

            {renamingTitle && activeSession ? (
              <input
                className="crumb-rename-input"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                autoFocus
                onBlur={() => void commitInlineRename()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void commitInlineRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelInlineRename();
                  }
                }}
              />
            ) : activeSession ? (
              <button
                type="button"
                className="crumb-title"
                onClick={beginInlineRename}
                title="点击重命名会话标题"
              >
                {activeSession.title || '未命名会话'}
              </button>
            ) : (
              <span className="crumb-title" style={{ cursor: 'default' }}>
                新对话
              </span>
            )}
          </div>
        </div>

        <div className="topbar-actions-pill">
          {activeSession && messages.length > 0 && onExportSession && (
            <button
              type="button"
              className="icon-btn"
              title="导出当前对话为 Markdown (.md)"
              aria-label="导出对话"
              onClick={onExportSession}
            >
              <Download size={15} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title="全局搜索会话与项目 (Ctrl+K)"
            aria-label="全局搜索"
            onClick={onOpenSearch}
          >
            <Search size={15} />
          </button>
          {onOpenBrowserPanel && (
            <button
              type="button"
              className={`icon-btn ${browserActive ? 'active' : ''}`}
              title="打开右侧内嵌浏览器"
              aria-label="打开右侧内嵌浏览器"
              onClick={onOpenBrowserPanel}
            >
              <Globe size={15} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${rightPanelOpen ? 'active' : ''}`}
            title="切换右侧文件管理器 (Ctrl+\)"
            aria-label="切换右侧文件管理器"
            onClick={onToggleRightPanel}
          >
            <PanelRight size={15} />
          </button>
        </div>
      </header>

      {/* Center Conversation Stream */}
      <div className={`chat-surface ${btwState ? 'has-btw' : ''}`}>
        {!hasConfiguredProvider && !onboardingDismissed && (
          <div className="telo-onboarding-banner" role="status">
            <div className="telo-onboarding-left">
              <KeyRound size={15} />
              <span>尚未配置模型密钥：填入 API Key 或本机地址即可开始对话</span>
            </div>
            <div className="telo-onboarding-actions">
              <button
                type="button"
                className="btn xs primary"
                onClick={onOpenProviderSettings}
              >
                <Settings2 size={12} /> 去配置模型
              </button>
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
        {loadingMessages ? (
          <div className="empty-home">
            <Loader2 size={22} className="spin" color="var(--brand)" />
            <p>正在加载会话记录...</p>
          </div>
        ) : !hasConversation ? (
          <div className="empty-home">
            <div
              className="empty-home-logo"
              style={{ background: 'transparent', boxShadow: 'none', padding: 0 }}
            >
              <TeloLogo size={52} motion="interactive" follow="page" seed="chat-home" />
            </div>
            <h2>{activeExpert ? activeExpert.name : `你好，${user.displayName || user.username}`}</h2>
            <p>
              {activeExpert
                ? activeExpert.summary
                : activeSession?.projectId
                  ? `当前已进入项目「${activeProjectName || activeSession.projectName || '当前项目'}」，可结合右侧文件管理器协同改稿，或在输入框 @ 助手参与。`
                  : 'Telo 高校 AI 工作伙伴已就绪，输入 @ 可随时召唤空间助手协同完成教学、科研或项目任务。'}
            </p>

            <div className="starter-grid">
              {STARTER_PROMPTS.map((item, idx) => {
                const resolvedItem =
                  idx === 2 && !activeSession?.projectId
                    ? {
                        title: '设计实验课考核评分量表',
                        desc: '制定分维度评价标准、分值权重与评分细则',
                        prompt: '请帮我设计一份高校计算机实验课程考核评分量表，包含方案设计、代码实现、实验报告与答辩四个维度及权重说明。'
                      }
                    : item;
                return (
                  <button
                    key={resolvedItem.title}
                    type="button"
                    className="starter-chip"
                    onClick={() => onComposerTextChange(resolvedItem.prompt)}
                  >
                    <span className="starter-chip-title">{resolvedItem.title}</span>
                    <span className="starter-chip-desc">{resolvedItem.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className={`thread-scroll ${
              settings.transcriptDensity === 'compact' ? 'density-compact' : ''
            }`}
          >
            <div className="thread-inner">
              {messages.map((msg) => {
                if (msg.role === 'user') {
                  const parsedUser = parseMessageAttachments(msg.content);
                  return (
                    <div key={msg.id} className="msg-row user" data-outline-msg-id={msg.id}>
                      {parsedUser.attachments.length > 0 && (
                        <div className="msg-user-att-wrap">
                          <AttachmentTray
                            attachments={parsedUser.attachments}
                            compact
                            onClickFile={onClickAttachmentFile}
                            onClickImage={onClickAttachmentImage}
                          />
                        </div>
                      )}
                      {parsedUser.text.trim() && (
                        <div className="msg-bubble">{parsedUser.text}</div>
                      )}
                    </div>
                  );
                }

                if (msg.role === 'system') {
                  return (
                    <div key={msg.id} className="msg-row system">
                      <div className="system-note">{msg.content}</div>
                    </div>
                  );
                }

                return (
                  <div key={msg.id} className="msg-row assistant">
                    {settings.showThinking && msg.thinking && (
                      <ThinkingBlock
                        thinking={msg.thinking}
                        isLive={false}
                        autoCollapse={settings.autoCollapseThinking}
                      />
                    )}

                    {msg.toolEvents && msg.toolEvents.length > 0 && (() => {
                      const isExpanded = Boolean(expandedToolMsgIds[msg.id]);
                      const { visibleEvents, totalRegular, hiddenCount, hiddenErrorCount } =
                        splitVisibleToolEvents(msg.toolEvents, isExpanded, 3);
                      return (
                        <div className="tool-events-list">
                          <ToolStepsCollapseBar
                            totalCount={totalRegular}
                            hiddenCount={hiddenCount}
                            hiddenErrorCount={hiddenErrorCount}
                            expanded={isExpanded}
                            onToggle={() =>
                              setExpandedToolMsgIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                          />
                          {visibleEvents.map((ev) =>
                            isSteerToolEvent(ev) ? (
                              <SteeredPromptCard
                                key={ev.toolCallId}
                                content={ev.summary}
                                showConnector={false}
                                onClickFile={onClickAttachmentFile}
                                onClickImage={onClickAttachmentImage}
                              />
                            ) : (
                              <ToolEventRow key={ev.toolCallId} event={ev} />
                            )
                          )}
                        </div>
                      );
                    })()}

                    {msg.content && (
                      <MarkdownContent
                        content={msg.content}
                        onClickFileRef={(fname) => (onClickFileRef ? onClickFileRef(fname) : onOpenRightPanel())}
                        onClickWikiRef={(title) => {
                          const found = wikiPages.find((w) => w.title === title);
                          if (found && onOpenWikiPage) onOpenWikiPage(found.id);
                        }}
                        onClickCitation={
                          onClickCitation
                            ? (citation, quote) => onClickCitation({ citation, quote })
                            : undefined
                        }
                      />
                    )}

                    <KbSourcesBar toolEvents={msg.toolEvents} onClickSource={onClickCitation} />

                    {(() => {
                      const deliverables = resolveMessageDeliverables({
                        attachments: msg.attachments,
                        toolEvents: msg.toolEvents,
                        fallbackProjectId: activeSession?.projectId,
                        projectFiles
                      });
                      if (deliverables.length === 0) return null;
                      return (
                        <DeliverableFilesCard
                          attachments={deliverables}
                          fallbackProjectId={activeSession?.projectId}
                          onPreview={(att, pid) => {
                            if (onPreviewDeliverable) {
                              onPreviewDeliverable(att, pid);
                            } else if (onClickFileRef) {
                              onClickFileRef(att.name);
                            } else {
                              onOpenRightPanel();
                            }
                          }}
                          onOpenFolder={(att, pid) => {
                            if (onOpenDeliverableFolder) {
                              return onOpenDeliverableFolder(att, pid);
                            }
                            onOpenRightPanel();
                          }}
                          onNotify={onNotify}
                        />
                      );
                    })()}

                    {msg.wikiNotices && msg.wikiNotices.length > 0 && (
                      <div className="telo-wiki-notice-stack">
                        {msg.wikiNotices.map((wn: WikiNoticeDTO, idx: number) => (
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

                    <div className="assistant-meta-bar">
                      {msg.model && (
                        <span
                          className="meta-pill"
                          title={
                            msg.tokenStats?.totalTokens !== undefined
                              ? `模型：${msg.model} · 本轮消耗 ${msg.tokenStats.totalTokens} tokens`
                              : `模型：${msg.model}`
                          }
                        >
                          {msg.model}
                        </span>
                      )}
                      {msg.content && (
                        <button
                          type="button"
                          className={`btn xs ghost ${copiedId === msg.id ? 'is-copied' : ''}`}
                          onClick={() => void copyMessage(msg)}
                          title="复制回复全文"
                        >
                          {copiedId === msg.id ? <Check size={12} /> : <Copy size={12} />}
                          {copiedId === msg.id ? '已复制' : '复制'}
                        </button>
                      )}
                      {!isStreaming &&
                        onRegenerateLast &&
                        messages.some((m) => m.role === 'user') &&
                        msg.id === messages[messages.length - 1]?.id && (
                          <button
                            type="button"
                            className="btn xs ghost"
                            onClick={onRegenerateLast}
                            title="原地重新生成本轮回复"
                          >
                            <RefreshCw size={11} />
                            重新生成
                          </button>
                        )}
                    </div>
                  </div>
                );
              })}

              {/* Live Streaming Assistant Draft */}
              {streamingDraft && (
                <div className="msg-row assistant">
                  {settings.showThinking && streamingDraft.thinking && (
                    <ThinkingBlock
                      thinking={streamingDraft.thinking}
                      isLive={isStreaming && !streamingDraft.content}
                      autoCollapse={settings.autoCollapseThinking}
                    />
                  )}

                  {streamingDraft.toolEvents.length > 0 && (() => {
                    const { visibleEvents, totalRegular, hiddenCount, hiddenErrorCount } =
                      splitVisibleToolEvents(streamingDraft.toolEvents, streamingToolsExpanded, 3);
                    return (
                      <div className="tool-events-list">
                        <ToolStepsCollapseBar
                          totalCount={totalRegular}
                          hiddenCount={hiddenCount}
                          hiddenErrorCount={hiddenErrorCount}
                          expanded={streamingToolsExpanded}
                          onToggle={() => setStreamingToolsExpanded((prev) => !prev)}
                        />
                        {visibleEvents.map((ev) => {
                          if (isSteerToolEvent(ev)) {
                            return (
                              <SteeredPromptCard
                                key={ev.toolCallId}
                                content={ev.summary}
                                showConnector={false}
                                onClickFile={onClickAttachmentFile}
                                onClickImage={onClickAttachmentImage}
                              />
                            );
                          }
                          const awaiting =
                            ev.status === 'running' &&
                            approvals.some((a) => a.status === 'pending' && a.toolName === ev.toolName);
                          return (
                            <ToolEventRow
                              key={ev.toolCallId}
                              event={ev}
                              awaitingApproval={awaiting}
                            />
                          );
                        })}
                      </div>
                    );
                  })()}

                  {approvals
                    .filter((a) => a.status !== 'pending')
                    .map((approval) => (
                      <ApprovalCard
                        key={approval.id}
                        approval={approval}
                        busy={Boolean(resolvingApprovalIds[approval.id])}
                        onResolve={onResolveApproval}
                      />
                    ))}

                  {(() => {
                    const resolvedClarities = clarities.filter((c) => c.status !== 'pending');
                    const segs = splitContentByClarities(streamingDraft.content, resolvedClarities);
                    if (segs.length === 0) {
                      return null;
                    }
                    return segs.map((seg) =>
                      seg.kind === 'clarity' ? (
                        <ClarityCard
                          key={seg.key}
                          clarity={seg.clarity}
                          submitting={Boolean(resolvingClarityIds[seg.clarity.id])}
                          onResolve={(cid, payload) => onResolveClarity?.(cid, payload)}
                        />
                      ) : (
                        <MarkdownContent
                          key={seg.key}
                          content={seg.text}
                          onClickFileRef={(fname) => (onClickFileRef ? onClickFileRef(fname) : onOpenRightPanel())}
                          onClickWikiRef={(title) => {
                            const found = wikiPages.find((w) => w.title === title);
                            if (found && onOpenWikiPage) onOpenWikiPage(found.id);
                          }}
                          onClickCitation={
                            onClickCitation
                              ? (citation, quote) => onClickCitation({ citation, quote })
                              : undefined
                          }
                        />
                      )
                    );
                  })()}
                  <KbSourcesBar toolEvents={streamingDraft.toolEvents} onClickSource={onClickCitation} />
                  {(() => {
                    const hasPendingApproval = approvals.some((a) => a.status === 'pending');
                    const hasPendingClarity = clarities.some((c) => c.status === 'pending');
                    return (
                      <WorkingStatusBar
                        active={isStreaming}
                        paused={hasPendingApproval || hasPendingClarity}
                        pausedReason={hasPendingApproval ? 'approval' : hasPendingClarity ? 'clarity' : null}
                        activeActionLabel={getActiveWorkingActionLabel(streamingDraft.toolEvents)}
                      />
                    );
                  })()}
                </div>
              )}

              {/* Stream Error Banner */}
              {streamError && (
                <div className="stream-error-banner" role="alert">
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flex: 1 }}>
                    <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{streamError}</span>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {onRegenerateLast && (
                      <button
                        type="button"
                        className="btn xs"
                        onClick={() => {
                          onDismissError();
                          onRegenerateLast();
                        }}
                      >
                        <RefreshCw size={11} />
                        重试
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn xs"
                      onClick={() => {
                        onDismissError();
                        onOpenProviderSettings();
                      }}
                    >
                      <Settings2 size={11} />
                      配置服务商
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={onDismissError}
                      aria-label="关闭提示"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Bottom Floating Composer (with ephemeral /btw Side-Question Card cleanly stacked inside) */}
        {hasConversation && (
          <ChatOutlineNav
            items={messages.filter((m) => m.role === 'user')}
            scrollContainerRef={scrollRef}
          />
        )}

        <Composer
          value={composerText}
          onChange={onComposerTextChange}
          focusTick={composerFocusTick}
          mode={currentMode}
          permission={currentPermission}
          model={currentModel}
          thinkingLevel={currentThinking}
          providers={providers}
          knowledgeBases={knowledgeBases}
          selectedKbIds={selectedKbIds}
          activeExpert={activeExpert}
          installedBots={installedBots}
          skills={skills}
          wikiPages={wikiPages}
          isStreaming={isStreaming}
          isEnhancing={isEnhancing}
          canUndoEnhance={canUndoEnhance}
          predictedNextInput={predictedNextInput}
          onClearPrediction={onClearPrediction}
          topSlot={(() => {
            const pendingApprovals = approvals.filter((a) => a.status === 'pending');
            const pendingClarities = clarities.filter((c) => c.status === 'pending');
            if (
              pendingApprovals.length === 0 &&
              pendingClarities.length === 0 &&
              queuedPrompts.length === 0 &&
              !btwState
            ) {
              return null;
            }
            return (
              <>
                {(pendingApprovals.length > 0 || pendingClarities.length > 0) && (
                  <div className="composer-dock-alerts" aria-label="待你确认的澄清与操作权限">
                    {pendingApprovals.map((approval) => (
                      <ApprovalCard
                        key={approval.id}
                        approval={approval}
                        busy={Boolean(resolvingApprovalIds[approval.id])}
                        onResolve={onResolveApproval}
                      />
                    ))}
                    {pendingClarities.map((clarity) => (
                      <ClarityCard
                        key={clarity.id}
                        clarity={clarity}
                        submitting={Boolean(resolvingClarityIds[clarity.id])}
                        onResolve={(cid, payload) => onResolveClarity?.(cid, payload)}
                      />
                    ))}
                  </div>
                )}
                {queuedPrompts.length > 0 && onSteerQueuedPrompt && onWithdrawQueuedPrompt && (
                  <PromptQueueBar
                    items={queuedPrompts}
                    isStreaming={isStreaming}
                    steeringId={steeringQueueId}
                    onSteer={onSteerQueuedPrompt}
                    onWithdraw={onWithdrawQueuedPrompt}
                    onSendNow={onSendQueuedPrompt}
                  />
                )}
                {btwState ? <BtwSideCard state={btwState} onClose={() => setBtwState(null)} /> : null}
              </>
            );
          })()}
          onSend={(text) => {
            stickBottomRef.current = true;
            onSendMessage(text);
          }}
          onQueue={onQueueMessage}
          onAskBtw={(q) => void handleAskBtw(q)}
          onSteer={onSteerMessage}
          onAbort={onAbortStream}
          onEnhance={onEnhancePrompt}
          onUndoEnhance={onUndoEnhance}
          onChangeMode={onChangeMode}
          onChangePermission={onChangePermission}
          onChangeModel={onChangeModel}
          onChangeThinkingLevel={onChangeThinkingLevel}
          onToggleKb={onToggleKb}
          onClearKbs={onClearKbs}
          onOpenCreateKb={onOpenCreateKb}
          onManageKbs={onManageKbs}
          onInspectExpert={onInspectExpert}
          onClearExpert={onClearExpert}
          onExecuteSlashCommand={onExecuteSlashCommand}
          onAttachFiles={onAttachFiles}
          pendingAttachments={pendingAttachments}
          onRemoveAttachment={onRemoveAttachment}
          onClickAttachmentFile={onClickAttachmentFile}
          onClickAttachmentImage={onClickAttachmentImage}
          onOpenProviderSettings={onOpenProviderSettings}
        />
      </div>
    </main>
  );
};
