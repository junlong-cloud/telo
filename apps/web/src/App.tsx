import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveRunSummaryDTO,
  AgentRunDTO,
  AuthMeResponse,
  BotDTO,
  BotTeamDTO,
  BrowserStateDTO,
  ChannelAttachmentDTO,
  ChatChannelDTO,
  ClarityRequestDTO,
  CreateKbRequest,
  ExpertDTO,
  KbCitationResolveResponse,
  KbEngineStatusDTO,
  KnowledgeBaseDTO,
  LibraryArtifactDTO,
  MessageDTO,
  ModelProviderDTO,
  PermissionPolicy,
  ProjectDTO,
  ProjectFileDTO,
  ProjectGroupDTO,
  ResolveClarityRequest,
  RunMode,
  SessionDTO,
  SkillDTO,
  ThinkingLevel,
  ToolApprovalDTO,
  ToolCatalogItemDTO,
  UpdateSessionRequest,
  UserDTO,
  UserSettingsDTO,
  WebPageAnnotationItemDTO,
  WikiConflictDTO,
  WikiPageDTO,
  WorkspaceUpdateScope
} from '@teachcub/shared';
import { Loader2 } from 'lucide-react';
import { api, ApiError } from './api/client';
import { ChatWorkspace, type StreamingDraft } from './components/ChatWorkspace';
import type { SlashCommandKey } from './components/Composer';
import type { QueuedPromptItem } from './components/PromptQueueBar';
import { loadPersistedPromptQueue, savePersistedPromptQueue } from './utils/promptQueueStorage';
import {
  ConfirmDialog,
  CreateGroupDialog,
  CreateKbDialog,
  CreateProjectDialog,
  EditProjectDialog,
  Toast,
  type ToastState
} from './components/Dialogs';
import { ImageLightboxModal } from './components/AttachmentTray';
import { FileManagerPanel } from './components/FileManagerPanel';
import type { CitationClickTarget } from './components/KbSourcesBar';
import { TeloLogo } from './components/BotAvatar';
import { NavRail, type NavRoute } from './components/NavRail';
import { SearchModal } from './components/SearchModal';
import type { SettingsTab } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import {
  buildChatAttachmentRawUrl,
  buildProjectRawUrl,
  encodeAttachmentsIntoMessage,
  getAttachmentExt,
  isAttachmentImage,
  stripAttachmentMarkerForPreview,
  type ChatAttachmentItem
} from './utils/attachments';
import {
  isDesktopApp,
  notifyDesktop,
  onDesktopNotificationClick,
  openNativePath,
  setDesktopCloseToTray,
  setDesktopTheme,
  showNativeItemInFolder,
  subscribeDesktopUpdateState
} from './utils/desktop';
import { findMatchingProjectFile } from './utils/deliverables';

const AuthPage = lazy(() =>
  import('./components/AuthPage').then((m) => ({ default: m.AuthPage }))
);
const MessagesView = lazy(() =>
  import('./components/MessagesView').then((m) => ({ default: m.MessagesView }))
);
const MembersView = lazy(() =>
  import('./components/MembersView').then((m) => ({ default: m.MembersView }))
);
const ExpertDetailModal = lazy(() =>
  import('./components/ExpertDetailModal').then((m) => ({ default: m.ExpertDetailModal }))
);
const FilesPage = lazy(() =>
  import('./components/FilesPage').then((m) => ({ default: m.FilesPage }))
);
const LibraryPage = lazy(() =>
  import('./components/LibraryPage').then((m) => ({ default: m.LibraryPage }))
);
const AdminPage = lazy(() =>
  import('./components/AdminPage').then((m) => ({ default: m.AdminPage }))
);
const ScheduledTasksPage = lazy(() =>
  import('./components/ScheduledTasksPage').then((m) => ({ default: m.ScheduledTasksPage }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);

const RouteFallback: React.FC = () => (
  <main className="main-pane">
    <div className="empty-home">
      <Loader2 size={20} className="spin" color="var(--brand)" />
      <p>正在加载页面...</p>
    </div>
  </main>
);

const DEFAULT_SETTINGS: UserSettingsDTO = {
  language: 'zh-CN',
  themeMode: 'light',
  fontFamily: 'system',
  fontSize: '14px',
  sidebarScheduled: true,
  sidebarExperts: true,
  sidebarSkills: true,
  sidebarKb: true,
  showThinking: true,
  autoCollapseThinking: true,
  transcriptDensity: 'comfortable',
  contextDisplay: 'remaining',
  defaultMode: 'agent',
  defaultPermission: 'accept-edits',
  defaultModel: '',
  thinkingLevel: 'default',
  globalInstructions: '',
  memoryEnabled: true,
  desktopCloseToTray: true
};

interface PendingConfirm {
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

export const App: React.FC = () => {
  // Auth state
  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState<UserDTO | null>(null);
  const [authModes, setAuthModes] = useState<AuthMeResponse['authModes']>({
    local: true,
    campusSsoEnabled: false
  });

  // Workspace data
  const [settings, setSettings] = useState<UserSettingsDTO>(DEFAULT_SETTINGS);
  const [providers, setProviders] = useState<ModelProviderDTO[]>([]);
  const [groups, setGroups] = useState<ProjectGroupDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [sessions, setSessions] = useState<SessionDTO[]>([]);

  // v0.2.0: Experts & Knowledge Bases
  const [experts, setExperts] = useState<ExpertDTO[]>([]);
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBaseDTO[]>([]);
  const [kbEngine, setKbEngine] = useState<KbEngineStatusDTO | null>(null);
  const [focusKbId, setFocusKbId] = useState<string | null>(null);

  // v0.5.0: Telo Bots, Teams, Runs, Skills & Messages Channels
  const [bots, setBots] = useState<BotDTO[]>([]);
  const [botTeams, setBotTeams] = useState<BotTeamDTO[]>([]);
  const [toolCatalog, setToolCatalog] = useState<ToolCatalogItemDTO[]>([]);
  const [agentRuns, setAgentRuns] = useState<AgentRunDTO[]>([]);
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [channels, setChannels] = useState<ChatChannelDTO[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const [channelDraftPrompt, setChannelDraftPrompt] = useState<string>('');
  const [pinnedPanelProjectId, setPinnedPanelProjectId] = useState<string | null>(null);

  // v0.6.0: Personal Wiki, Conflicts & Clarity Interactive Cards
  const [wikiPages, setWikiPages] = useState<WikiPageDTO[]>([]);
  const [pendingWikiConflicts, setPendingWikiConflicts] = useState<WikiConflictDTO[]>([]);
  const [kbHomeTick, setKbHomeTick] = useState(0);
  const [scheduledRefreshTick, setScheduledRefreshTick] = useState(0);
  const [focusReadDocName, setFocusReadDocName] = useState<string | null>(null);
  const [clarities, setClarities] = useState<ClarityRequestDTO[]>([]);
  const [resolvingClarityIds, setResolvingClarityIds] = useState<Record<string, boolean>>({});

  // Navigation & layout (default to Mira-style Messages view!)
  const [route, setRoute] = useState<NavRoute>('messages');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightPanelTab, setRightPanelTab] = useState<'files' | 'browser' | 'citation' | 'attachment'>('files');
  const [rightPanelTabTick, setRightPanelTabTick] = useState(0);
  const [browserState, setBrowserState] = useState<BrowserStateDTO | null>(null);
  const [citationView, setCitationView] = useState<KbCitationResolveResponse | null>(null);
  const [citationHitChunks, setCitationHitChunks] = useState<number[]>([]);
  const [loadingCitation, setLoadingCitation] = useState(false);
  const sessionPredictSeqRef = useRef(0);
  const composerTextRef = useRef('');
  const [queuedPromptsBySession, setQueuedPromptsBySession] = useState<Record<string, QueuedPromptItem[]>>({});
  const queuedPromptsRef = useRef<Record<string, QueuedPromptItem[]>>({});
  const [steeringQueueId, setSteeringQueueId] = useState<string | null>(null);

  const userIdRef = useRef<string | null>(null);
  userIdRef.current = user?.id ?? null;

  useEffect(() => {
    if (!user?.id) {
      setQueuedPromptsBySession({});
      queuedPromptsRef.current = {};
      return;
    }
    const restored = loadPersistedPromptQueue(user.id, 'sessions');
    setQueuedPromptsBySession(restored);
    queuedPromptsRef.current = restored;
  }, [user?.id]);

  const updateSessionQueue = useCallback(
    (sessionKey: string, updater: (prev: QueuedPromptItem[]) => QueuedPromptItem[]) => {
      setQueuedPromptsBySession((prev) => {
        const current = prev[sessionKey] || [];
        const nextList = updater(current);
        const nextMap = { ...prev };
        if (nextList.length === 0) {
          delete nextMap[sessionKey];
        } else {
          nextMap[sessionKey] = nextList;
        }
        queuedPromptsRef.current = nextMap;
        savePersistedPromptQueue(userIdRef.current, 'sessions', nextMap);
        return nextMap;
      });
    },
    []
  );

  const openRightPanelTab = useCallback((tab: 'files' | 'browser' | 'citation' | 'attachment') => {
    setRightPanelTab(tab);
    setRightPanelTabTick((n) => n + 1);
    setRightPanelOpen(true);
  }, []);

  const handleCitationClick = useCallback(
    async (target: CitationClickTarget) => {
      setLoadingCitation(true);
      setCitationView(null);
      setCitationHitChunks(Array.isArray(target.hitChunks) && target.hitChunks.length > 1 ? target.hitChunks : []);
      openRightPanelTab('citation');
      try {
        const res = await api.resolveKbCitation({
          citation: target.citation,
          quote: target.quote,
          kbId: target.kbId,
          fileId: target.fileId,
          chunkIndex: target.chunkIndex
        });
        setCitationView(res);
      } catch (err) {
        setCitationView({
          found: false,
          citation: target.citation,
          reason: err instanceof ApiError ? err.message : '加载知识库原文失败'
        });
      } finally {
        setLoadingCitation(false);
      }
    },
    [openRightPanelTab]
  );

  const handleSelectCitationChunk = useCallback(
    (chunkIndex: number) => {
      if (!citationView?.fileId || !citationView.fileName) return;
      void handleCitationClick({
        citation: `[出处：${citationView.kbName ? `${citationView.kbName} / ` : ''}${citationView.fileName} #片段${chunkIndex}]`,
        kbId: citationView.kbId,
        fileId: citationView.fileId,
        chunkIndex,
        hitChunks: citationHitChunks
      });
    },
    [citationView, citationHitChunks, handleCitationClick]
  );

  const handleOpenCitationInKb = useCallback((kbId: string, fileName: string) => {
    setFocusKbId(kbId);
    setFocusReadDocName(fileName);
    setRoute('kb');
  }, []);

  const handleBrowserUpdated = useCallback(
    (next: BrowserStateDTO) => {
      setBrowserState(next);
      openRightPanelTab('browser');
    },
    [openRightPanelTab]
  );

  // Active session & conversation state
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [approvals, setApprovals] = useState<ToolApprovalDTO[]>([]);
  const [resolvingApprovalIds, setResolvingApprovalIds] = useState<Record<string, boolean>>({});
  const [streamingDraft, setStreamingDraft] = useState<StreamingDraft | null>(null);
  const [streamingSessionIds, setStreamingSessionIds] = useState<string[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const isStreaming = Boolean(activeSessionId && streamingSessionIds.includes(activeSessionId));
  const primaryStreamingSessionId = streamingSessionIds[0] ?? null;

  const hasConfiguredProvider = useMemo(() => {
    if (providers.length === 0) return true;
    const isLocalUrl = (u: string) =>
      /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
        u.trim()
      ) || u.startsWith('mock://');
    return providers.some(
      (p) =>
        p.status !== 'disabled' &&
        (p.hasApiKey ||
          (isLocalUrl(p.baseUrl || '') &&
            (p.isDefault || p.name !== '本地算力盒子 (OpenAI 兼容)')))
    );
  }, [providers]);

  // Composer state
  const [composerText, setComposerText] = useState('');
  const [pendingChatAttachments, setPendingChatAttachments] = useState<ChatAttachmentItem[]>([]);
  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    name: string;
    downloadUrl?: string;
  } | null>(null);
  const [requestedPanelFile, setRequestedPanelFile] = useState<{
    projectId: string;
    fileId?: string;
    fileName?: string;
    tick: number;
  } | null>(null);
  const [attachmentPreview, setAttachmentPreview] = useState<{
    id: string;
    name: string;
    ext: string;
    attachmentId?: string;
    localText?: string;
    tick: number;
  } | null>(null);
  const [editingProject, setEditingProject] = useState<ProjectDTO | null>(null);
  const [desktopUpdateAvailable, setDesktopUpdateAvailable] = useState<string | null>(null);
  const notifiedUpdateVerRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isDesktopApp()) return;
    return subscribeDesktopUpdateState((st) => {
      if (st.status === 'available' || st.status === 'downloaded') {
        setDesktopUpdateAvailable(st.latestVersion || '新版本');
        if (st.latestVersion && notifiedUpdateVerRef.current !== st.latestVersion) {
          notifiedUpdateVerRef.current = st.latestVersion;
          setToast({
            id: Date.now(),
            message: `发现 Telo v${st.latestVersion}，可在「设置 → 应用与更新」一键原地升级`,
            type: 'info'
          });
        }
      } else if (st.status === 'up-to-date') {
        setDesktopUpdateAvailable(null);
      }
    });
  }, []);
  composerTextRef.current = composerText;
  const [composerFocusTick, setComposerFocusTick] = useState(0);
  const [predictedNextInput, setPredictedNextInput] = useState('');
  const [enhanceUndoText, setEnhanceUndoText] = useState<string | null>(null);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [draftMode, setDraftMode] = useState<RunMode>('agent');
  const [draftPermission, setDraftPermission] = useState<PermissionPolicy>('accept-edits');
  const [draftModel, setDraftModel] = useState<string>('');
  const [draftThinkingLevel, setDraftThinkingLevel] = useState<ThinkingLevel>('medium');
  const [draftSelectedKbIds, setDraftSelectedKbIds] = useState<string[]>([]);
  const [draftSelectedExpertId, setDraftSelectedExpertId] = useState<string | null>(null);

  // Project files state
  const [projectFiles, setProjectFiles] = useState<ProjectFileDTO[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesRefreshTick, setFilesRefreshTick] = useState(0);

  // Modals & toast
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [searchOpen, setSearchOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createProjectGroupId, setCreateProjectGroupId] = useState<string | null>(null);
  const [createKbOpen, setCreateKbOpen] = useState(false);
  const [createKbSource, setCreateKbSource] = useState<'page' | 'composer' | 'deposit'>('page');
  const [pendingDepositFile, setPendingDepositFile] = useState<ProjectFileDTO | null>(null);
  const [inspectingExpertId, setInspectingExpertId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<PendingConfirm | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const activeSessionIdRef = useRef<string | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) ?? channels[0] ?? null,
    [channels, activeChannelId]
  );

  const activeProject = useMemo(() => {
    const pid =
      route === 'messages'
        ? pinnedPanelProjectId ?? activeChannel?.projectId ?? null
        : activeSession?.projectId;
    return pid ? projects.find((p) => p.id === pid) ?? null : null;
  }, [projects, activeSession?.projectId, route, pinnedPanelProjectId, activeChannel?.projectId]);

  const installedBots = useMemo(() => bots.filter((b) => b.installed && b.enabled), [bots]);
  const runningBotCount = useMemo(() => agentRuns.filter((r) => r.status === 'running').length, [agentRuns]);

  const activeSelectedKbIds = useMemo(
    () => (activeSession ? activeSession.selectedKbIds || [] : draftSelectedKbIds),
    [activeSession, draftSelectedKbIds]
  );

  const activeSelectedExpertId = activeSession
    ? activeSession.selectedExpertId ?? null
    : draftSelectedExpertId;

  const activeExpert = useMemo(
    () =>
      activeSelectedExpertId
        ? experts.find((e) => e.id === activeSelectedExpertId) ?? null
        : null,
    [experts, activeSelectedExpertId]
  );

  const inspectingExpert = useMemo(
    () => (inspectingExpertId ? experts.find((e) => e.id === inspectingExpertId) ?? null : null),
    [experts, inspectingExpertId]
  );

  activeSessionIdRef.current = activeSessionId;
  activeProjectIdRef.current = activeProject?.id ?? null;

  const notify = useCallback((message: string, type: 'info' | 'error' = 'info') => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), message, type });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const handleApiFailure = useCallback(
    (err: unknown, fallbackMsg: string) => {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        notify('登录状态已失效，请重新登录', 'error');
        return;
      }
      const msg = err instanceof ApiError ? err.message : fallbackMsg;
      notify(msg, 'error');
    },
    [notify]
  );

  // Apply base font size
  useEffect(() => {
    document.documentElement.style.setProperty('--base-font-size', settings.fontSize || '14px');
  }, [settings.fontSize]);

  // Apply Theme 3 Light/Dark mode (synced with settings + localStorage fallback for auth screen)
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('telo-theme-mode');
      if (saved === 'dark') return 'dark';
      if (saved === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch {
      // Ignore storage restrictions
    }
    return 'light';
  });

  useEffect(() => {
    const mode = settings.themeMode || (localStorage.getItem('telo-theme-mode') as 'light' | 'dark' | 'system' | null) || 'light';
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const compute = (): 'light' | 'dark' => {
      if (mode === 'dark') return 'dark';
      if (mode === 'system') return mq?.matches ? 'dark' : 'light';
      return 'light';
    };
    const apply = () => {
      const next = compute();
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.style.backgroundColor = next === 'dark' ? '#181613' : '#f8f6f2';
      void setDesktopTheme(next, mode);
    };
    apply();
    try {
      localStorage.setItem('telo-theme-mode', mode);
    } catch {
      // Ignore storage restrictions
    }
    if (mode === 'system' && mq) {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [settings.themeMode]);

  // Sync desktop close-to-tray preference
  useEffect(() => {
    if (!isDesktopApp()) return;
    void setDesktopCloseToTray(settings.desktopCloseToTray !== false);
  }, [settings.desktopCloseToTray]);

  // Jump straight to the notified channel/session when clicking a desktop OS notification
  useEffect(() => {
    if (!isDesktopApp()) return;
    return onDesktopNotificationClick(({ channelId, sessionId }) => {
      if (channelId) {
        setActiveChannelId(channelId);
        setRoute('messages');
      } else if (sessionId) {
        setActiveSessionId(sessionId);
        activeSessionIdRef.current = sessionId;
        setRoute('chat');
      }
    });
  }, []);

  // Apply Screen Wake Lock when keepAwake or preventScreenSleep is enabled
  useEffect(() => {
    const wantsLock = Boolean(settings.keepAwake || settings.preventScreenSleep);
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!wantsLock || !nav.wakeLock) return;
    let sentinel: { release: () => Promise<void> } | null = null;
    let disposed = false;

    const acquire = async () => {
      try {
        if (!disposed && document.visibilityState === 'visible') {
          sentinel = await nav.wakeLock!.request('screen');
        }
      } catch {
        // Ignore browser permission / background restrictions
      }
    };
    void acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible' && !sentinel) void acquire();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVis);
      if (sentinel) void sentinel.release().catch(() => {});
    };
  }, [settings.keepAwake, settings.preventScreenSleep]);

  // Compute preferred model from settings + configured providers (API-key / local / mock)
  const resolveDefaultModel = useCallback(
    (nextSettings: UserSettingsDTO, nextProviders: ModelProviderDTO[]) => {
      const readyProviders = nextProviders.filter(
        (p) =>
          p.category !== 'classifier' &&
          p.models.length > 0 &&
          (p.hasApiKey ||
            p.baseUrl.startsWith('mock://') ||
            (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(p.baseUrl) &&
              p.name !== '本地算力盒子 (OpenAI 兼容)'))
      );
      const readyModels = new Set(readyProviders.flatMap((p) => p.models));
      if (nextSettings.defaultModel && readyModels.has(nextSettings.defaultModel)) {
        return nextSettings.defaultModel;
      }
      const defaultProv = readyProviders.find((p) => p.isDefault);
      if (defaultProv) return defaultProv.models[0];
      if (readyProviders.length > 0) return readyProviders[0].models[0];
      return nextSettings.defaultModel || '';
    },
    []
  );

  const loadProjectFiles = useCallback(
    async (projectId: string, bumpTick = false) => {
      setLoadingFiles(true);
      try {
        const { files } = await api.listProjectFiles(projectId);
        if (activeProjectIdRef.current === projectId) {
          setProjectFiles(files);
          if (bumpTick) setFilesRefreshTick((t) => t + 1);
        }
      } catch (err) {
        handleApiFailure(err, '加载项目文件失败');
      } finally {
        setLoadingFiles(false);
      }
    },
    [handleApiFailure]
  );

  // Keep project files hydrated when switching channels/projects while right panel is open
  useEffect(() => {
    if (!rightPanelOpen || !activeProject?.id) return;
    const pid = activeProject.id;
    activeProjectIdRef.current = pid;
    void loadProjectFiles(pid);
  }, [rightPanelOpen, activeProject?.id, loadProjectFiles]);

  const handleOpenFileRef = useCallback(
    async (fileName: string, preferredProjectId?: string | null) => {
      const pid = preferredProjectId || activeProject?.id || null;
      if (pid) {
        let matched =
          activeProject?.id === pid ? findMatchingProjectFile(projectFiles, fileName) : undefined;
        let freshFiles: ProjectFileDTO[] | null = null;
        if (!matched) {
          try {
            const res = await api.listProjectFiles(pid);
            freshFiles = res.files;
            matched = findMatchingProjectFile(res.files, fileName);
          } catch {
            // ignore and fall back to citation lookup
          }
        }
        if (matched) {
          setPinnedPanelProjectId(pid);
          activeProjectIdRef.current = pid;
          if (freshFiles) {
            setProjectFiles(freshFiles);
            setFilesRefreshTick((t) => t + 1);
          }
          setRequestedPanelFile({
            projectId: pid,
            fileId: matched.id,
            fileName: matched.name,
            tick: Date.now()
          });
          openRightPanelTab('files');
          if (!freshFiles) {
            void loadProjectFiles(pid, true);
          }
          return;
        }
      }
      void handleCitationClick({ citation: fileName });
    },
    [activeProject?.id, projectFiles, openRightPanelTab, loadProjectFiles, handleCitationClick]
  );

  const handlePreviewDeliverable = useCallback(
    (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => {
      const pid = att.projectId || fallbackProjectId || activeProject?.id || null;
      if (pid) {
        setPinnedPanelProjectId(pid);
        activeProjectIdRef.current = pid;
        setRequestedPanelFile({
          projectId: pid,
          fileId: att.fileId,
          fileName: att.name,
          tick: Date.now()
        });
        openRightPanelTab('files');
        void loadProjectFiles(pid, true);
        return;
      }
      void handleOpenFileRef(att.name, fallbackProjectId);
    },
    [activeProject?.id, openRightPanelTab, loadProjectFiles, handleOpenFileRef]
  );

  const handleOpenDeliverableFolder = useCallback(
    async (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => {
      const pid = att.projectId || fallbackProjectId || activeProject?.id || null;
      if (!pid) {
        notify('当前文件未关联项目文件夹');
        return;
      }
      if (isDesktopApp()) {
        try {
          let targetFileId = att.fileId;
          if (!targetFileId) {
            const localHit =
              activeProject?.id === pid ? findMatchingProjectFile(projectFiles, att.name) : undefined;
            if (localHit) {
              targetFileId = localHit.id;
            } else {
              const { files } = await api.listProjectFiles(pid);
              targetFileId = findMatchingProjectFile(files, att.name)?.id;
            }
          }
          if (targetFileId) {
            const loc = await api.getProjectFileLocalPath(pid, targetFileId);
            if (loc.exists && loc.absPath) {
              const ok = await showNativeItemInFolder(loc.absPath);
              if (ok) {
                notify(`已在文件夹中定位：${att.name}`);
                return;
              }
            }
            if (loc.folderPath) {
              const opened = await openNativePath(loc.folderPath);
              if (opened.ok) {
                notify(`已打开文件夹：${loc.folderPath}`);
                return;
              }
            }
          }
          const projLoc = await api.getProjectLocalPath(pid);
          if (projLoc.folderPath) {
            const opened = await openNativePath(projLoc.folderPath);
            if (opened.ok) {
              notify(`已打开文件夹：${projLoc.folderPath}`);
              return;
            }
          }
        } catch {
          // fallback to right sidebar files panel
        }
      }
      setPinnedPanelProjectId(pid);
      activeProjectIdRef.current = pid;
      setRequestedPanelFile(null);
      openRightPanelTab('files');
      void loadProjectFiles(pid, true);
      notify('已在右侧边栏打开项目文件夹');
    },
    [activeProject?.id, projectFiles, openRightPanelTab, loadProjectFiles, notify]
  );

  const loadSessionDetail = useCallback(
    async (sessionId: string, silent = false) => {
      if (!silent) {
        setLoadingMessages(true);
        setStreamError(null);
      }
      try {
        const detail = await api.getSession(sessionId);
        if (activeSessionIdRef.current !== sessionId) return;
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === detail.session.id);
          if (!exists) return [detail.session, ...prev];
          return prev.map((s) => (s.id === detail.session.id ? detail.session : s));
        });
        setMessages(detail.messages);
        setApprovals(detail.pendingApprovals || []);
        if (detail.session.projectId) {
          activeProjectIdRef.current = detail.session.projectId;
          void loadProjectFiles(detail.session.projectId);
        } else {
          setProjectFiles([]);
        }
      } catch (err) {
        handleApiFailure(err, '加载会话内容失败');
      } finally {
        if (!silent) setLoadingMessages(false);
      }
    },
    [handleApiFailure, loadProjectFiles]
  );

  const refreshProjects = useCallback(async () => {
    const res = await api.listProjects();
    setGroups(res.groups);
    setProjects(res.projects);
    return res;
  }, []);

  const refreshProviders = useCallback(async () => {
    const res = await api.listProviders();
    setProviders(res.providers);
    return res.providers;
  }, []);

  const refreshExperts = useCallback(async () => {
    try {
      const res = await api.listExperts();
      setExperts(res.experts);
    } catch {
      // Non-blocking legacy role list
    }
  }, []);

  const refreshBotsAndTeams = useCallback(async () => {
    try {
      const [botRes, skillRes] = await Promise.all([api.listBots(), api.listSkills()]);
      setBots(botRes.bots);
      setBotTeams(botRes.teams);
      setToolCatalog(botRes.toolCatalog);
      setAgentRuns(botRes.runs);
      setSkills(skillRes.skills);
    } catch {
      // Non-blocking
    }
  }, []);

  const refreshChannels = useCallback(async () => {
    try {
      const res = await api.listChannels();
      setChannels(res.channels);
      setActiveChannelId((prev) => {
        if (prev && res.channels.some((c) => c.id === prev)) return prev;
        return res.channels[0]?.id ?? null;
      });
    } catch {
      // Non-blocking
    }
  }, []);

  const refreshKnowledgeBases = useCallback(async () => {
    try {
      const res = await api.listKnowledgeBases();
      setKnowledgeBases(res.knowledgeBases);
      setKbEngine(res.engine);
    } catch {
      // Non-blocking
    }
  }, []);

  const refreshWiki = useCallback(async () => {
    try {
      const res = await api.listWikiPages();
      setWikiPages(res.pages || []);
      setPendingWikiConflicts(res.pendingConflicts || []);
    } catch {
      // Non-blocking
    }
  }, []);

  const handleWorkspaceUpdated = useCallback(
    async (scopes: WorkspaceUpdateScope[]) => {
      const jobs: Array<Promise<unknown>> = [];
      if (scopes.includes('bots')) jobs.push(refreshBotsAndTeams());
      if (scopes.includes('channels')) jobs.push(refreshChannels());
      if (scopes.includes('wiki')) jobs.push(refreshWiki());
      if (scopes.includes('scheduled')) setScheduledRefreshTick((n) => n + 1);
      if (jobs.length > 0) {
        await Promise.all(jobs);
      }
    },
    [refreshBotsAndTeams, refreshChannels, refreshWiki]
  );

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [settingsRes, providersRes, projectsRes, sessionsRes] = await Promise.all([
        api.getSettings(),
        api.listProviders(),
        api.listProjects(),
        api.listSessions()
      ]);

      void refreshExperts();
      void refreshKnowledgeBases();
      void refreshBotsAndTeams();
      void refreshChannels();
      void refreshWiki();

      setSettings(settingsRes.settings);
      setProviders(providersRes.providers);
      setGroups(projectsRes.groups);
      setProjects(projectsRes.projects);
      setSessions(sessionsRes.sessions);

      const defaultModel = resolveDefaultModel(settingsRes.settings, providersRes.providers);
      setDraftMode(settingsRes.settings.defaultMode);
      setDraftPermission(settingsRes.settings.defaultPermission);
      setDraftModel(defaultModel);
      setDraftThinkingLevel(settingsRes.settings.thinkingLevel);

      if (sessionsRes.sessions.length > 0) {
        const latest = sessionsRes.sessions[0];
        setActiveSessionId(latest.id);
        activeSessionIdRef.current = latest.id;
        if (latest.projectId) {
          activeProjectIdRef.current = latest.projectId;
        }
        await loadSessionDetail(latest.id);
      } else {
        setActiveSessionId(null);
        setMessages([]);
        setApprovals([]);
        setProjectFiles([]);
      }
    } catch (err) {
      handleApiFailure(err, '加载工作台数据失败');
    }
  }, [handleApiFailure, loadSessionDetail, refreshBotsAndTeams, refreshChannels, refreshExperts, refreshKnowledgeBases, refreshWiki, resolveDefaultModel]);

  // Initial auth check
  useEffect(() => {
    let cancelled = false;
    api
      .authMe()
      .then((res) => {
        if (cancelled) return;
        setAuthModes(res.authModes);
        setUser(res.user);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load workspace whenever user becomes authenticated
  useEffect(() => {
    if (user) {
      void loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  // Reconnect to any server-side background run when viewing a session (e.g. after tab switch or page reload)
  useEffect(() => {
    if (!user || !activeSessionId) return;
    const targetSid = activeSessionId;
    // Detach local readers for OTHER sessions (never aborts server background runs)
    for (const [sid, ac] of Array.from(abortControllersRef.current.entries())) {
      if (sid !== targetSid) {
        ac.abort();
        abortControllersRef.current.delete(sid);
      }
    }
    if (abortControllersRef.current.has(targetSid)) return;

    let cancelled = false;
    void api
      .listActiveSessionRuns()
      .then((res) => {
        if (cancelled || activeSessionIdRef.current !== targetSid) return;
        const activeRun = res.runs.find((r) => r.scopeId === targetSid);
        if (!activeRun || abortControllersRef.current.has(targetSid)) return;

        const controller = new AbortController();
        abortControllersRef.current.set(targetSid, controller);
        setStreamingSessionIds((prev) => (prev.includes(targetSid) ? prev : [...prev, targetSid]));
        setStreamingDraft({
          content: '',
          thinking: '',
          toolEvents: [],
          model: activeSession?.model || draftModel
        });
        let reattachedDone = false;

        void api
          .attachSessionStream(
            targetSid,
            0,
            {
              onMessagesReplaced: ({ removedIds }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                if (removedIds && removedIds.length > 0) {
                  const rm = new Set(removedIds);
                  setMessages((prev) => prev.filter((m) => !rm.has(m.id)));
                }
              },
              onUserMessage: (realMsg) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setMessages((prev) => (prev.some((m) => m.id === realMsg.id) ? prev : [...prev, realMsg]));
              },
              onDelta: ({ text: delta }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamingDraft((cur) =>
                  cur ? { ...cur, content: cur.content + delta } : { content: delta, thinking: '', toolEvents: [] }
                );
              },
              onThinkingDelta: ({ text: delta }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamingDraft((cur) =>
                  cur ? { ...cur, thinking: cur.thinking + delta } : { content: '', thinking: delta, toolEvents: [] }
                );
              },
              onToolStart: ({ toolCallId, toolName, summary }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamingDraft((cur) => {
                  const base = cur ?? { content: '', thinking: '', toolEvents: [] };
                  const exists = base.toolEvents.some((e) => e.toolCallId === toolCallId);
                  const nextEvents = exists
                    ? base.toolEvents.map((e) =>
                        e.toolCallId === toolCallId ? { ...e, toolName, summary, status: 'running' as const } : e
                      )
                    : [...base.toolEvents, { toolCallId, toolName, summary, status: 'running' as const }];
                  return { ...base, toolEvents: nextEvents };
                });
              },
              onToolEnd: ({ toolCallId, toolName, status, resultPreview, citations }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamingDraft((cur) => {
                  const base = cur ?? { content: '', thinking: '', toolEvents: [] };
                  const exists = base.toolEvents.some((e) => e.toolCallId === toolCallId);
                  const nextEvents = exists
                    ? base.toolEvents.map((e) =>
                        e.toolCallId === toolCallId
                          ? { ...e, toolName, status, resultPreview, ...(citations ? { citations } : {}) }
                          : e
                      )
                    : [
                        ...base.toolEvents,
                        { toolCallId, toolName, summary: toolName, status, resultPreview, ...(citations ? { citations } : {}) }
                      ];
                  return { ...base, toolEvents: nextEvents };
                });
              },
              onApprovalRequired: (approval) => {
                void notifyDesktop({
                  title: 'Telo 会话等待权限确认',
                  body: approval.summary || '有操作需要你确认放行',
                  sessionId: targetSid
                });
                if (activeSessionIdRef.current !== targetSid) return;
                setApprovals((prev) =>
                  prev.some((a) => a.id === approval.id)
                    ? prev.map((a) => (a.id === approval.id ? approval : a))
                    : [...prev, approval]
                );
              },
              onApprovalResolved: ({ approvalId, decision }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setApprovals((prev) => prev.map((a) => (a.id === approvalId ? { ...a, status: decision } : a)));
              },
              onClarityRequired: (clarity) => {
                void notifyDesktop({
                  title: 'Telo 会话需要你拍板',
                  body: clarity.title || '有待确认的口径问题',
                  sessionId: targetSid
                });
                if (activeSessionIdRef.current !== targetSid) return;
                setClarities((prev) =>
                  prev.some((c) => c.id === clarity.id)
                    ? prev.map((c) => (c.id === clarity.id ? clarity : c))
                    : [...prev, clarity]
                );
              },
              onClarityResolved: ({ clarityId, status, answers, customNotes }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setClarities((prev) =>
                  prev.map((c) => (c.id === clarityId ? { ...c, status, answers, customNotes } : c))
                );
              },
              onProjectFilesChanged: ({ projectId }) => {
                void refreshProjects();
                if (activeProjectIdRef.current === projectId) {
                  void loadProjectFiles(projectId, true);
                }
              },
              onWorkspaceUpdated: (payload) => {
                if (Array.isArray(payload?.scopes) && payload.scopes.length > 0) {
                  void handleWorkspaceUpdated(payload.scopes);
                }
              },
              onSessionUpdated: ({ session }) => {
                setSessions((prev) =>
                  prev.some((s) => s.id === session.id)
                    ? prev.map((s) => (s.id === session.id ? session : s))
                    : [session, ...prev]
                );
              },
              onDone: ({ message, session }) => {
                reattachedDone = true;
                void notifyDesktop({
                  title: `${session.title || '会话任务'} 已完成`,
                  body: stripAttachmentMarkerForPreview(message.content).replace(/[#>*`\s]+/g, ' ').trim().slice(0, 90) || '任务已完成',
                  sessionId: targetSid
                });
                setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamingDraft(null);
                setApprovals((prev) => prev.filter((a) => a.status === 'pending'));
                setMessages((prev) =>
                  prev.some((m) => m.id === message.id)
                    ? prev.map((m) => (m.id === message.id ? message : m))
                    : [...prev, message]
                );
              },
              onError: ({ message }) => {
                if (activeSessionIdRef.current !== targetSid) return;
                setStreamError(message || '后台任务执行出错');
              }
            },
            controller.signal
          )
          .catch(() => {})
          .finally(() => {
            if (abortControllersRef.current.get(targetSid) === controller) {
              abortControllersRef.current.delete(targetSid);
            }
            setStreamingSessionIds((prev) => prev.filter((id) => id !== targetSid));
            if (activeSessionIdRef.current === targetSid) {
              setStreamingDraft(null);
              if (!reattachedDone) {
                void loadSessionDetail(targetSid, true);
              }
            }
          });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [user, activeSessionId]);

  // Global keyboard shortcuts: Ctrl+B, Ctrl+K, Ctrl+\
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      } else if (key === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === '\\') {
        e.preventDefault();
        setRightPanelOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

  // Auto-collapse right panel when viewport narrows below 1180px so chat area is never crushed
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1180) {
        setRightPanelOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Actions
  const handleLogout = async () => {
    try {
      await api.authLogout();
    } catch {
      // Ignore logout network error and clear client state anyway
    }
    for (const ac of abortControllersRef.current.values()) {
      ac.abort();
    }
    abortControllersRef.current.clear();
    sessionPredictSeqRef.current += 1;
    setUser(null);
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    activeProjectIdRef.current = null;
    setSessions([]);
    setMessages([]);
    setApprovals([]);
    setProjects([]);
    setGroups([]);
    setProjectFiles([]);
    setExperts([]);
    setKnowledgeBases([]);
    setKbEngine(null);
    setProviders([]);
    setBots([]);
    setBotTeams([]);
    setAgentRuns([]);
    setSkills([]);
    setChannels([]);
    setActiveChannelId(null);
    setChannelDraftPrompt('');
    setPinnedPanelProjectId(null);
    setWikiPages([]);
    setPendingWikiConflicts([]);
    setFocusKbId(null);
    setFocusReadDocName(null);
    setClarities([]);
    setComposerText('');
    setPendingChatAttachments([]);
    setPredictedNextInput('');
    setEnhanceUndoText(null);
    setDraftSelectedKbIds([]);
    setDraftSelectedExpertId(null);
    setQueuedPromptsBySession({});
    queuedPromptsRef.current = {};
    setBrowserState(null);
    setCitationView(null);
    setCitationHitChunks([]);
    setAttachmentPreview(null);
    setRequestedPanelFile(null);
    setRightPanelOpen(false);
    setSearchOpen(false);
    setSettingsOpen(false);
    setStreamingDraft(null);
    setStreamError(null);
    setStreamingSessionIds([]);
    setRoute('messages');
  };

  const handleNewTask = useCallback(() => {
    setRoute('chat');
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    activeProjectIdRef.current = null;
    setMessages([]);
    setApprovals([]);
    setClarities([]);
    setStreamingDraft(null);
    setStreamError(null);
    setPredictedNextInput('');
    setProjectFiles([]);
    setDraftMode(settings.defaultMode);
    setDraftPermission(settings.defaultPermission);
    setDraftModel(resolveDefaultModel(settings, providers));
    setDraftThinkingLevel(settings.thinkingLevel);
    setDraftSelectedKbIds([]);
    setDraftSelectedExpertId(null);
  }, [providers, resolveDefaultModel, settings]);

  const handleSelectSession = useCallback(
    (session: SessionDTO) => {
      setRoute('chat');
      setActiveSessionId(session.id);
      activeSessionIdRef.current = session.id;
      activeProjectIdRef.current = session.projectId;
      setStreamingDraft(null);
      setStreamError(null);
      setPredictedNextInput('');
      setClarities([]);
      if (session.projectId && window.innerWidth >= 1280) {
        setRightPanelOpen(true);
      }
      void loadSessionDetail(session.id);
    },
    [loadSessionDetail]
  );

  const handleSelectProject = useCallback(
    async (project: ProjectDTO) => {
      setRoute('chat');
      if (window.innerWidth >= 1280) {
        setRightPanelOpen(true);
      }
      activeProjectIdRef.current = project.id;

      const existing = sessions.find((s) => s.projectId === project.id);
      if (existing) {
        setActiveSessionId(existing.id);
        activeSessionIdRef.current = existing.id;
        setStreamingDraft(null);
        setStreamError(null);
        setPredictedNextInput('');
        await loadSessionDetail(existing.id);
        return;
      }

      try {
        const { session } = await api.createSession({
          projectId: project.id,
          title: `${project.name} 对话`,
          mode: settings.defaultMode,
          permission: settings.defaultPermission,
          model: resolveDefaultModel(settings, providers) || undefined,
          thinkingLevel: settings.thinkingLevel
        });
        setSessions((prev) => [session, ...prev]);
        setActiveSessionId(session.id);
        activeSessionIdRef.current = session.id;
        setMessages([]);
        setApprovals([]);
        setStreamingDraft(null);
        setStreamError(null);
        setPredictedNextInput('');
        await loadProjectFiles(project.id);
      } catch (err) {
        handleApiFailure(err, '创建项目会话失败');
      }
    },
    [handleApiFailure, loadProjectFiles, loadSessionDetail, providers, resolveDefaultModel, sessions, settings]
  );

  const handleRenameSession = async (sessionId: string, title: string) => {
    try {
      const { session } = await api.updateSession(sessionId, { title });
      setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
      notify('会话标题已更新');
    } catch (err) {
      handleApiFailure(err, '重命名会话失败');
    }
  };

  const handleDeleteSession = (session: SessionDTO) => {
    setConfirmState({
      title: '删除会话',
      description: `确定要删除会话「${session.title || '未命名会话'}」及其全部聊天记录吗？此操作不可撤销。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteSession(session.id);
          const remaining = sessions.filter((s) => s.id !== session.id);
          setSessions(remaining);
          if (activeSessionId === session.id) {
            if (remaining.length > 0) {
              handleSelectSession(remaining[0]);
            } else {
              handleNewTask();
            }
          }
          notify('会话已删除');
        } catch (err) {
          handleApiFailure(err, '删除会话失败');
        }
      }
    });
  };

  const handleUpdateSessionConfig = async (patch: UpdateSessionRequest) => {
    if (patch.mode) setDraftMode(patch.mode);
    if (patch.permission) setDraftPermission(patch.permission);
    if (patch.model !== undefined) setDraftModel(patch.model);
    if (patch.thinkingLevel) setDraftThinkingLevel(patch.thinkingLevel);
    if (patch.selectedKbIds !== undefined) setDraftSelectedKbIds(patch.selectedKbIds);
    if (patch.selectedExpertId !== undefined) setDraftSelectedExpertId(patch.selectedExpertId);

    if (!activeSessionId) return;
    try {
      const { session } = await api.updateSession(activeSessionId, patch);
      setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
    } catch (err) {
      handleApiFailure(err, '更新会话配置失败');
    }
  };

  const handleToggleKbSelection = async (kbId: string) => {
    const exists = activeSelectedKbIds.includes(kbId);
    const nextIds = exists
      ? activeSelectedKbIds.filter((id) => id !== kbId)
      : [...activeSelectedKbIds, kbId];
    await handleUpdateSessionConfig({ selectedKbIds: nextIds });
  };

  const handleToggleUseKbInChat = async (kb: KnowledgeBaseDTO) => {
    const exists = activeSelectedKbIds.includes(kb.id);
    const nextIds = exists
      ? activeSelectedKbIds.filter((id) => id !== kb.id)
      : [...activeSelectedKbIds, kb.id];
    await handleUpdateSessionConfig({ selectedKbIds: nextIds });
    notify(
      exists
        ? `已取消在对话中勾选「${kb.name}」`
        : `已将知识库「${kb.name}」带入当前对话选用`
    );
  };

  const handleClearKbs = async () => {
    await handleUpdateSessionConfig({ selectedKbIds: [] });
  };

  const handleUseExpert = async (expert: ExpertDTO) => {
    // Summon expert directly into a fresh New Task composer with pre-filled prompt & selected expert chip
    setRoute('chat');
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    activeProjectIdRef.current = null;
    setMessages([]);
    setApprovals([]);
    setClarities([]);
    setStreamingDraft(null);
    setStreamError(null);
    setPredictedNextInput('');
    setProjectFiles([]);
    setDraftSelectedExpertId(expert.id);
    setComposerText(expert.prompt || '');
    setEnhanceUndoText(null);
    notify(`已召唤「${expert.name}」，可直接发送或按需修改提示词`);
  };

  const handleClearExpert = async () => {
    await handleUpdateSessionConfig({ selectedExpertId: null });
    notify('已退出当前专家角色');
  };

  const handleCreateKbSubmit = async (payload: CreateKbRequest) => {
    try {
      const { knowledgeBase: created } = await api.createKnowledgeBase(payload);
      if (pendingDepositFile && activeProject) {
        await api.depositProjectFileToKb(created.id, {
          projectId: activeProject.id,
          fileId: pendingDepositFile.id
        });
        notify(`已新建知识库「${created.name}」并存入「${pendingDepositFile.name}」`);
        setPendingDepositFile(null);
      } else if (createKbSource === 'composer') {
        const nextIds = Array.from(new Set([...activeSelectedKbIds, created.id]));
        await handleUpdateSessionConfig({ selectedKbIds: nextIds });
        notify(`已新建并勾选知识库「${created.name}」`);
      } else {
        notify(`已新建知识库「${created.name}」`);
      }
      await refreshKnowledgeBases();
      if (!pendingDepositFile && createKbSource !== 'composer') {
        setFocusKbId(created.id);
      }
    } catch (err) {
      handleApiFailure(err, '新建知识库失败');
      throw err;
    }
  };

  const handleDepositToKb = async (kbId: string, file: ProjectFileDTO) => {
    if (!activeProject) return;
    try {
      await api.depositProjectFileToKb(kbId, {
        projectId: activeProject.id,
        fileId: file.id
      });
      await refreshKnowledgeBases();
      const kbName = knowledgeBases.find((k) => k.id === kbId)?.name || '目标知识库';
      notify(`已将「${file.name}」存入知识库「${kbName}」`);
    } catch (err) {
      handleApiFailure(err, '存入知识库失败');
    }
  };

  const handleDeleteKb = (kb: KnowledgeBaseDTO) => {
    setConfirmState({
      title: '删除知识库',
      description: `确定要删除知识库「${kb.name}」及其中的 ${kb.fileCount} 个文件索引吗？此操作不可恢复。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteKnowledgeBase(kb.id);
          if (draftSelectedKbIds.includes(kb.id)) {
            setDraftSelectedKbIds((prev) => prev.filter((id) => id !== kb.id));
          }
          setSessions((prev) =>
            prev.map((s) =>
              s.selectedKbIds?.includes(kb.id)
                ? { ...s, selectedKbIds: s.selectedKbIds.filter((id) => id !== kb.id) }
                : s
            )
          );
          await refreshKnowledgeBases();
          notify(`已删除知识库「${kb.name}」`);
        } catch (err) {
          handleApiFailure(err, '删除知识库失败');
        }
      }
    });
  };

  const handleToggleGroup = async (group: ProjectGroupDTO) => {
    const nextCollapsed = !group.collapsed;
    setGroups((prev) =>
      prev.map((g) => (g.id === group.id ? { ...g, collapsed: nextCollapsed } : g))
    );
    try {
      await api.updateProjectGroup(group.id, { collapsed: nextCollapsed });
    } catch (err) {
      setGroups((prev) =>
        prev.map((g) => (g.id === group.id ? { ...g, collapsed: group.collapsed } : g))
      );
      handleApiFailure(err, '更新分组折叠状态失败');
    }
  };

  const handleCreateGroup = async (name: string) => {
    try {
      const { group } = await api.createProjectGroup(name);
      setGroups((prev) => [...prev, group]);
      notify(`已创建分组「${group.name}」`);
    } catch (err) {
      handleApiFailure(err, '创建项目分组失败');
    }
  };

  const handleRenameGroup = async (groupId: string, name: string) => {
    try {
      const { group } = await api.updateProjectGroup(groupId, { name });
      setGroups((prev) => prev.map((g) => (g.id === group.id ? group : g)));
      notify('分组名称已更新');
    } catch (err) {
      handleApiFailure(err, '重命名分组失败');
    }
  };

  const handleDeleteGroup = (group: ProjectGroupDTO) => {
    setConfirmState({
      title: '删除项目分组',
      description: `删除分组「${group.name}」后，组内项目将保留并移至「未分组项目」。确定继续吗？`,
      confirmLabel: '删除分组',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteProjectGroup(group.id);
          await refreshProjects();
          notify(`已删除分组「${group.name}」`);
        } catch (err) {
          handleApiFailure(err, '删除分组失败');
        }
      }
    });
  };

  const handleCreateProject = async (payload: {
    name: string;
    groupId: string | null;
    description: string;
    localPath?: string | null;
  }) => {
    try {
      const { project } = await api.createProject(payload);
      await refreshProjects();
      notify(`已创建项目「${project.name}」`);
      await handleSelectProject(project);
    } catch (err) {
      handleApiFailure(err, '创建项目失败');
    }
  };

  const handleTogglePinSession = async (session: SessionDTO) => {
    const nextPinned = !session.pinned;
    try {
      const { session: updated } = await api.updateSession(session.id, { pinned: nextPinned });
      setSessions((prev) => {
        const mapped = prev.map((s) => (s.id === updated.id ? updated : s));
        return [...mapped].sort((a, b) => {
          const pa = a.pinned ? 1 : 0;
          const pb = b.pinned ? 1 : 0;
          if (pa !== pb) return pb - pa;
          return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        });
      });
      notify(nextPinned ? `已置顶「${session.title || '会话'}」` : '已取消置顶');
    } catch (err) {
      handleApiFailure(err, '更新会话置顶状态失败');
    }
  };

  const handleToggleArchiveSession = async (session: SessionDTO) => {
    const nextArchived = !session.archived;
    try {
      const { session: updated } = await api.updateSession(session.id, { archived: nextArchived });
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (nextArchived && activeSessionIdRef.current === session.id) {
        setActiveSessionId(null);
        activeSessionIdRef.current = null;
        setMessages([]);
      }
      notify(nextArchived ? `已归档「${session.title || '会话'}」` : `已恢复「${session.title || '会话'}」`);
    } catch (err) {
      handleApiFailure(err, '更新会话归档状态失败');
    }
  };

  const handleMoveSessionToProject = async (session: SessionDTO, projectId: string | null) => {
    try {
      const { session: updated } = await api.updateSession(session.id, { projectId });
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (activeSessionIdRef.current === session.id && projectId) {
        setPinnedPanelProjectId(projectId);
        activeProjectIdRef.current = projectId;
        void loadProjectFiles(projectId, true);
      }
      const targetName = projectId ? projects.find((p) => p.id === projectId)?.name || '目标项目' : null;
      notify(targetName ? `已将对话移入项目「${targetName}」` : '已将对话设为独立对话');
    } catch (err) {
      handleApiFailure(err, '移动会话失败');
    }
  };

  const handleOpenProjectFolder = async (project: ProjectDTO) => {
    if (isDesktopApp()) {
      try {
        const res = await api.getProjectLocalPath(project.id);
        if (res.folderPath) {
          const opened = await openNativePath(res.folderPath);
          if (opened.ok) {
            notify(`已打开文件夹：${res.folderPath}`);
            return;
          }
        }
      } catch {
        // fallback to in-app panel
      }
    }
    setPinnedPanelProjectId(project.id);
    activeProjectIdRef.current = project.id;
    openRightPanelTab('files');
    void loadProjectFiles(project.id, true);
  };

  const handleOpenSessionFolder = async (session: SessionDTO) => {
    if (!session.projectId) {
      notify('当前为独立对话，暂未关联项目文件夹（可先在菜单中「移动到项目」）');
      return;
    }
    const proj = projects.find((p) => p.id === session.projectId);
    if (proj) {
      await handleOpenProjectFolder(proj);
      return;
    }
    setPinnedPanelProjectId(session.projectId);
    activeProjectIdRef.current = session.projectId;
    openRightPanelTab('files');
    void loadProjectFiles(session.projectId, true);
  };

  const handleNewSessionInProject = async (project: ProjectDTO) => {
    try {
      const { session } = await api.createSession({
        projectId: project.id,
        title: `${project.name} 对话`,
        mode: draftMode,
        permission: draftPermission,
        model: draftModel || resolveDefaultModel(settings, providers) || undefined,
        thinkingLevel: draftThinkingLevel
      });
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
      activeSessionIdRef.current = session.id;
      setPinnedPanelProjectId(project.id);
      activeProjectIdRef.current = project.id;
      setMessages([]);
      setApprovals([]);
      setClarities([]);
      setStreamingDraft(null);
      setStreamError(null);
      setRoute('chat');
      openRightPanelTab('files');
      void loadProjectFiles(project.id, true);
      setComposerFocusTick((n) => n + 1);
    } catch (err) {
      handleApiFailure(err, '在项目中新建对话失败');
    }
  };

  const handleTogglePinProject = async (project: ProjectDTO) => {
    const nextPinned = !project.pinned;
    try {
      await api.updateProject(project.id, { pinned: nextPinned });
      await refreshProjects();
      notify(nextPinned ? `已置顶项目「${project.name}」` : '已取消置顶项目');
    } catch (err) {
      handleApiFailure(err, '更新项目置顶状态失败');
    }
  };

  const handleEditProjectSubmit = async (
    projectId: string,
    payload: { name: string; groupId: string | null; description: string; localPath?: string | null }
  ) => {
    try {
      await api.updateProject(projectId, payload);
      await refreshProjects();
      if (activeProjectIdRef.current === projectId) {
        void loadProjectFiles(projectId, true);
      }
      notify(`已更新项目「${payload.name}」`);
    } catch (err) {
      handleApiFailure(err, '更新项目失败');
      throw err;
    }
  };

  const handleOpenAttachmentFileInPanel = (att: ChatAttachmentItem) => {
    if (att.attachmentId) {
      setAttachmentPreview({
        id: att.id,
        name: att.name,
        ext: att.ext,
        attachmentId: att.attachmentId,
        tick: Date.now()
      });
      openRightPanelTab('attachment');
      return;
    }
    if (att.rawFile) {
      const f = att.rawFile;
      const isTextLike =
        f.size <= 1024 * 1024 &&
        /\.(md|markdown|txt|csv|json|py|ts|tsx|js|jsx|html|htm|css|xml|yml|yaml|sql|sh|log)$/i.test(f.name);
      if (isTextLike) {
        void f
          .text()
          .then((txt) => {
            setAttachmentPreview({
              id: att.id,
              name: att.name,
              ext: att.ext,
              localText: txt,
              tick: Date.now()
            });
            openRightPanelTab('attachment');
          })
          .catch(() => {
            setAttachmentPreview({ id: att.id, name: att.name, ext: att.ext, tick: Date.now() });
            openRightPanelTab('attachment');
          });
      } else {
        setAttachmentPreview({ id: att.id, name: att.name, ext: att.ext, tick: Date.now() });
        openRightPanelTab('attachment');
      }
      return;
    }
    if (att.projectId) {
      setPinnedPanelProjectId(att.projectId);
      activeProjectIdRef.current = att.projectId;
      openRightPanelTab('files');
      setRequestedPanelFile({
        projectId: att.projectId,
        fileId: att.fileId,
        fileName: att.name,
        tick: Date.now()
      });
      void loadProjectFiles(att.projectId, true);
      return;
    }
    if (att.inlineText) {
      setAttachmentPreview({
        id: att.id,
        name: att.name,
        ext: att.ext,
        localText: att.inlineText,
        tick: Date.now()
      });
      openRightPanelTab('attachment');
      return;
    }
    notify(`「${att.name}」暂无法预览`);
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
    setLightboxImage({
      url,
      name: att.name,
      downloadUrl: att.attachmentId
        ? api.getChatAttachmentRawUrl(att.attachmentId, true)
        : att.projectId && att.fileId
          ? api.getProjectFileDownloadUrl(att.projectId, att.fileId)
          : url
    });
  };

  const handleDeleteProject = (project: ProjectDTO) => {
    setConfirmState({
      title: '删除项目',
      description: project.localPath
        ? `确定要移除项目「${project.name}」吗？仅移除 Telo 内的项目记录，不会删除本机原文件夹（${project.localPath}）。`
        : `确定要删除项目「${project.name}」及其目录内文件吗？关联会话将转为独立对话。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteProject(project.id);
          await refreshProjects();
          const sessionsRes = await api.listSessions();
          setSessions(sessionsRes.sessions);
          if (activeProjectIdRef.current === project.id) {
            setProjectFiles([]);
            activeProjectIdRef.current = null;
          }
          notify(`已删除项目「${project.name}」`);
        } catch (err) {
          handleApiFailure(err, '删除项目失败');
        }
      }
    });
  };

  const handleDeleteFile = (file: ProjectFileDTO) => {
    if (!activeProject) return;
    const projectId = activeProject.id;
    setConfirmState({
      title: '删除项目文件',
      description: `确定要从项目中删除文件「${file.name}」吗？此操作不可恢复。`,
      confirmLabel: '删除文件',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteProjectFile(projectId, file.id);
          await Promise.all([loadProjectFiles(projectId, true), refreshProjects()]);
          notify(`已删除「${file.name}」`);
        } catch (err) {
          handleApiFailure(err, '删除文件失败');
        }
      }
    });
  };

  const handleUpdateSettings = async (patch: Partial<UserSettingsDTO>) => {
    const prev = settings;
    setSettings({ ...prev, ...patch });
    try {
      const { settings: updated } = await api.updateSettings(patch);
      setSettings(updated);
      if (patch.defaultMode) setDraftMode(updated.defaultMode);
      if (patch.defaultPermission) setDraftPermission(updated.defaultPermission);
      if (patch.defaultModel) setDraftModel(updated.defaultModel);
      if (patch.thinkingLevel) setDraftThinkingLevel(updated.thinkingLevel);
    } catch (err) {
      setSettings(prev);
      handleApiFailure(err, '保存设置失败');
    }
  };

  const handleSendMessage = async (
    text: string,
    overrideAttachments?: ChatAttachmentItem[],
    options?: { regenerate?: boolean }
  ) => {
    if (isStreaming) return;
    const isRegenerate = Boolean(options?.regenerate);
    const isFromQueue = overrideAttachments !== undefined;
    const stagedAttachments = isRegenerate ? [] : (overrideAttachments ?? pendingChatAttachments);
    const rawTrimmed = text.trim();
    if (!isRegenerate && !rawTrimmed && stagedAttachments.length === 0) return;

    // Upload staged attachments & auto-sync into bound project / workspace so specialist scripts can use them directly
    const uploadedAttachments: ChatAttachmentItem[] = [];
    const syncedProjectIds = new Set<string>();
    const uploadHints = {
      sessionId: activeSessionId || null,
      projectId: activeSession?.projectId || null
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
          handleApiFailure(err, `上传附件「${item.name}」失败`);
          return;
        }
      } else {
        uploadedAttachments.push(item);
      }
    }
    if (syncedProjectIds.size > 0) {
      void refreshProjects();
      for (const pid of syncedProjectIds) {
        if (activeProjectIdRef.current === pid) {
          void loadProjectFiles(pid, true);
        }
      }
    }

    const outgoingContent = isRegenerate ? rawTrimmed : encodeAttachmentsIntoMessage(rawTrimmed, uploadedAttachments);
    const attachedProjectId = uploadedAttachments.find((a) => a.projectId)?.projectId || null;

    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
    setStreamError(null);
    if (!isFromQueue && !isRegenerate) {
      setEnhanceUndoText(null);
      setComposerText('');
      setPendingChatAttachments([]);
    }
    setPredictedNextInput('');
    setApprovals((prev) => prev.filter((a) => a.status === 'pending'));
    setClarities((prev) => prev.filter((c) => c.status === 'pending'));

    let targetSessionId = activeSessionId;
    let targetSessionModel = activeSession?.model || draftModel;

    if (!targetSessionId) {
      if (isRegenerate) return;
      try {
        const previewTitle = stripAttachmentMarkerForPreview(outgoingContent);
        const defaultTitle = previewTitle.length > 26 ? `${previewTitle.slice(0, 26)}…` : previewTitle || '新建任务';
        const { session: created } = await api.createSession({
          projectId: attachedProjectId,
          title: defaultTitle,
          mode: draftMode,
          permission: draftPermission,
          model: draftModel || resolveDefaultModel(settings, providers) || undefined,
          thinkingLevel: draftThinkingLevel
        });
        let session = created;
        if (draftSelectedKbIds.length > 0 || draftSelectedExpertId) {
          const updatedRes = await api.updateSession(created.id, {
            selectedKbIds: draftSelectedKbIds,
            selectedExpertId: draftSelectedExpertId
          });
          session = updatedRes.session;
        }
        targetSessionId = session.id;
        targetSessionModel = session.model;
        setSessions((prev) => [session, ...prev]);
        setActiveSessionId(session.id);
        activeSessionIdRef.current = session.id;
      } catch (err) {
        setComposerText(text);
        setPendingChatAttachments(uploadedAttachments);
        handleApiFailure(err, '创建新会话失败');
        return;
      }
    }

    const tempUserId = `temp-user-${Date.now()}`;
    if (!isRegenerate) {
      const optimisticUserMsg: MessageDTO = {
        id: tempUserId,
        sessionId: targetSessionId,
        role: 'user',
        content: outgoingContent,
        createdAt: new Date().toISOString()
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);
    }
    setStreamingDraft({
      content: '',
      thinking: '',
      toolEvents: [],
      model: targetSessionModel
    });
    setStreamingSessionIds((prev) => (prev.includes(targetSessionId) ? prev : [...prev, targetSessionId]));

    const controller = new AbortController();
    abortControllersRef.current.set(targetSessionId, controller);
    let completedNormally = false;

    try {
      await api.streamSessionMessage(
        targetSessionId,
        outgoingContent,
        {
          onMessagesReplaced: ({ removedIds }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            if (removedIds && removedIds.length > 0) {
              const rm = new Set(removedIds);
              setMessages((prev) => prev.filter((m) => !rm.has(m.id)));
            }
          },
          onUserMessage: (realMsg) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setMessages((prev) => {
              const hasTemp = prev.some((m) => m.id === tempUserId);
              if (hasTemp) {
                return prev.map((m) => (m.id === tempUserId ? realMsg : m));
              }
              if (prev.some((m) => m.id === realMsg.id)) return prev;
              return [...prev, realMsg];
            });
          },
          onDelta: ({ text: delta }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamingDraft((cur) =>
              cur ? { ...cur, content: cur.content + delta } : { content: delta, thinking: '', toolEvents: [] }
            );
          },
          onThinkingDelta: ({ text: delta }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamingDraft((cur) =>
              cur ? { ...cur, thinking: cur.thinking + delta } : { content: '', thinking: delta, toolEvents: [] }
            );
          },
          onToolStart: ({ toolCallId, toolName, summary }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamingDraft((cur) => {
              const base = cur ?? { content: '', thinking: '', toolEvents: [] };
              const exists = base.toolEvents.some((e) => e.toolCallId === toolCallId);
              const nextEvents = exists
                ? base.toolEvents.map((e) =>
                    e.toolCallId === toolCallId
                      ? { ...e, toolName, summary, status: 'running' as const }
                      : e
                  )
                : [...base.toolEvents, { toolCallId, toolName, summary, status: 'running' as const }];
              return { ...base, toolEvents: nextEvents };
            });
          },
          onApprovalRequired: (approval) => {
            void notifyDesktop({
              title: 'Telo 会话等待权限确认',
              body: approval.summary || '助手请求确认一项操作，点此查看',
              sessionId: targetSessionId
            });
            if (activeSessionIdRef.current !== targetSessionId) return;
            setApprovals((prev) => {
              const exists = prev.some((a) => a.id === approval.id);
              return exists
                ? prev.map((a) => (a.id === approval.id ? approval : a))
                : [...prev, approval];
            });
          },
          onApprovalResolved: ({ approvalId, decision }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setApprovals((prev) =>
              prev.map((a) => (a.id === approvalId ? { ...a, status: decision } : a))
            );
          },
          onClarityRequired: (clarity) => {
            void notifyDesktop({
              title: 'Telo 会话需要你拍板',
              body: clarity.title || '有待确认的口径问题，点此查看',
              sessionId: targetSessionId
            });
            if (activeSessionIdRef.current !== targetSessionId) return;
            setClarities((prev) => {
              const exists = prev.some((c) => c.id === clarity.id);
              return exists
                ? prev.map((c) =>
                    c.id === clarity.id
                      ? { ...clarity, anchorOffset: clarity.anchorOffset ?? c.anchorOffset }
                      : c
                  )
                : [...prev, clarity];
            });
          },
          onClarityResolved: ({ clarityId, status, answers, customNotes }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setClarities((prev) =>
              prev.map((c) =>
                c.id === clarityId ? { ...c, status, answers, customNotes } : c
              )
            );
          },
          onWikiNotice: () => {
            void refreshWiki();
          },
          onWorkspaceUpdated: (payload) => {
            if (Array.isArray(payload?.scopes) && payload.scopes.length > 0) {
              void handleWorkspaceUpdated(payload.scopes);
            }
          },
          onToolEnd: ({ toolCallId, toolName, status, resultPreview, citations }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamingDraft((cur) => {
              const base = cur ?? { content: '', thinking: '', toolEvents: [] };
              const exists = base.toolEvents.some((e) => e.toolCallId === toolCallId);
              const nextEvents = exists
                ? base.toolEvents.map((e) =>
                    e.toolCallId === toolCallId
                      ? { ...e, toolName, status, resultPreview, ...(citations ? { citations } : {}) }
                      : e
                  )
                : [
                    ...base.toolEvents,
                    {
                      toolCallId,
                      toolName,
                      summary: toolName,
                      status,
                      resultPreview,
                      ...(citations ? { citations } : {})
                    }
                  ];
              return { ...base, toolEvents: nextEvents };
            });
          },
          onProjectFilesChanged: ({ projectId }) => {
            void refreshProjects();
            if (activeProjectIdRef.current === projectId) {
              void loadProjectFiles(projectId, true);
            }
          },
          onBrowserUpdated: (nextState) => {
            handleBrowserUpdated(nextState);
          },
          onMemorySaved: ({ memory }) => {
            const snippet =
              memory.content.length > 28 ? `${memory.content.slice(0, 28)}…` : memory.content;
            notify(`已保存个人记忆：${snippet}`);
          },
          onSessionUpdated: ({ session }) => {
            setSessions((prev) =>
              prev.some((s) => s.id === session.id)
                ? prev.map((s) => (s.id === session.id ? session : s))
                : [session, ...prev]
            );
          },
          onDone: ({ message, session }) => {
            completedNormally = true;
            const excerpt = stripAttachmentMarkerForPreview(message.content)
              .replace(/[#>*`\s]+/g, ' ')
              .trim()
              .slice(0, 90);
            void notifyDesktop({
              title: `${session.title || '会话任务'} 已完成`,
              body: excerpt || '任务已执行完毕，点此查看结果',
              sessionId: targetSessionId
            });
            setSessions((prev) => {
              const rest = prev.filter((s) => s.id !== session.id);
              return [session, ...rest];
            });
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamingDraft(null);
            setApprovals((prev) => prev.filter((a) => a.status === 'pending'));
            setMessages((prev) => {
              if (prev.some((m) => m.id === message.id)) {
                return prev.map((m) => (m.id === message.id ? message : m));
              }
              return [...prev, message];
            });
            if (settings.predictNextInput && message.content.trim()) {
              const reqSeq = ++sessionPredictSeqRef.current;
              void api
                .predictNextInput({ userText: text, assistantText: message.content })
                .then((r) => {
                  if (
                    reqSeq === sessionPredictSeqRef.current &&
                    activeSessionIdRef.current === targetSessionId &&
                    !composerTextRef.current.trim() &&
                    r.prediction
                  ) {
                    setPredictedNextInput(r.prediction);
                  }
                })
                .catch(() => {});
            }
          },
          onError: ({ message }) => {
            if (activeSessionIdRef.current !== targetSessionId) return;
            setStreamError(message || '模型响应出错，请检查模型服务商配置');
          }
        },
        controller.signal,
        isRegenerate ? { regenerate: true } : undefined
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User intentionally aborted
      } else if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        notify('登录状态已过期，请重新登录', 'error');
      } else {
        const msg = err instanceof ApiError ? err.message : '流式连接中断，请稍后重试';
        if (activeSessionIdRef.current === targetSessionId) {
          setStreamError(msg);
        }
      }
    } finally {
      if (abortControllersRef.current.get(targetSessionId) === controller) {
        abortControllersRef.current.delete(targetSessionId);
      }
      setStreamingSessionIds((prev) => prev.filter((id) => id !== targetSessionId));
      if (!completedNormally && activeSessionIdRef.current === targetSessionId) {
        setStreamingDraft(null);
        void loadSessionDetail(targetSessionId, true);
      }
      if (completedNormally && activeSessionIdRef.current === targetSessionId) {
        const pendingList = queuedPromptsRef.current[targetSessionId] || [];
        if (pendingList.length > 0) {
          const [nextItem, ...rest] = pendingList;
          updateSessionQueue(targetSessionId, () => rest);
          window.setTimeout(() => {
            void handleSendMessage(nextItem!.text, nextItem!.attachments);
          }, 0);
        }
      }
    }
  };

  const handleAbortStream = async () => {
    const sid = activeSessionIdRef.current;
    if (sid) {
      abortControllersRef.current.get(sid)?.abort();
      abortControllersRef.current.delete(sid);
      setStreamingSessionIds((prev) => prev.filter((id) => id !== sid));
      try {
        await api.abortSession(sid);
      } catch {
        // Ignore if stream already completed on server
      }
    }
    setStreamingDraft(null);
    notify('已停止生成');
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'approved' | 'rejected',
    rememberForSession = false
  ) => {
    setResolvingApprovalIds((prev) => ({ ...prev, [approvalId]: true }));
    try {
      const { approval } = await api.resolveApproval(approvalId, decision, rememberForSession);
      setApprovals((prev) => prev.map((a) => (a.id === approval.id ? approval : a)));
      notify(
        decision === 'approved'
          ? rememberForSession
            ? '已同意并在本会话自动放行同类操作'
            : '已同意工具执行'
          : '已拒绝该工具调用'
      );
    } catch (err) {
      handleApiFailure(err, '提交权限确认失败');
    } finally {
      setResolvingApprovalIds((prev) => {
        const next = { ...prev };
        delete next[approvalId];
        return next;
      });
    }
  };

  const handleResolveClarity = async (
    clarityId: string,
    payload: ResolveClarityRequest
  ) => {
    setResolvingClarityIds((prev) => ({ ...prev, [clarityId]: true }));
    try {
      const { clarity } = await api.resolveClarity(clarityId, payload);
      setClarities((prev) =>
        prev.map((c) =>
          c.id === clarity.id
            ? { ...clarity, anchorOffset: clarity.anchorOffset ?? c.anchorOffset }
            : c
        )
      );
      notify(payload.skipped ? '已跳过澄清，正在继续生成' : '已提交澄清选择，正在继续生成');
    } catch (err) {
      handleApiFailure(err, '提交澄清选择失败');
    } finally {
      setResolvingClarityIds((prev) => {
        const next = { ...prev };
        delete next[clarityId];
        return next;
      });
    }
  };

  const handleOpenWikiPage = useCallback(
    (_pageId: string, _conflictId?: string) => {
      // v0.14.0: Personal memory lives minimally inside 「设置 → 个人记忆」
      setSettingsTab('memory');
      setSettingsOpen(true);
      void refreshWiki();
    },
    [refreshWiki]
  );

  const handleJumpToSource = useCallback(
    (sourceType: 'messages' | 'chat', sourceId: string) => {
      if (sourceType === 'messages') {
        setActiveChannelId(sourceId);
        setRoute('messages');
        void refreshChannels();
      } else {
        setRoute('chat');
        setActiveSessionId(sourceId);
        activeSessionIdRef.current = sourceId;
        void loadSessionDetail(sourceId);
      }
    },
    [loadSessionDetail, refreshChannels]
  );

  const handleOpenProjectLocation = useCallback(
    (projectId: string) => {
      const found = projects.find((p) => p.id === projectId);
      if (found) {
        void handleSelectProject(found);
      } else {
        setPinnedPanelProjectId(projectId);
        activeProjectIdRef.current = projectId;
        setRightPanelOpen(true);
        void loadProjectFiles(projectId, true);
        setRoute('messages');
      }
    },
    [handleSelectProject, loadProjectFiles, projects]
  );

  const handleAddArtifactToChat = useCallback(
    (artifact: LibraryArtifactDTO, customPrompt?: string) => {
      const snippet =
        customPrompt || `请结合文件「${artifact.name}」（所属项目：${artifact.projectName}）继续处理：`;
      setChannelDraftPrompt(snippet);
      setPinnedPanelProjectId(artifact.projectId);
      activeProjectIdRef.current = artifact.projectId;
      setRightPanelOpen(true);
      void loadProjectFiles(artifact.projectId, true);
      setRoute('messages');
      notify(customPrompt ? `已将「${artifact.name}」修改意见填入消息输入框` : `已将「${artifact.name}」带入消息输入框`);
    },
    [loadProjectFiles, notify]
  );

  const handleEnhancePrompt = async () => {
    const original = composerText.trim();
    if (!original || isEnhancing) return;
    setIsEnhancing(true);
    try {
      const selectedKbNames = knowledgeBases
        .filter((k) => activeSelectedKbIds.includes(k.id))
        .map((k) => k.name);
      const res = await api.enhancePrompt({
        text: original,
        selectedKbNames: selectedKbNames.length > 0 ? selectedKbNames : undefined
      });
      setEnhanceUndoText(composerText);
      setComposerText(res.enhanced);
      notify(`提示词已增强（${res.usedModel}），可点击「撤销增强」还原`);
    } catch (err) {
      handleApiFailure(err, '提示词增强失败');
    } finally {
      setIsEnhancing(false);
    }
  };

  const handleUndoEnhance = () => {
    if (enhanceUndoText === null) return;
    setComposerText(enhanceUndoText);
    setEnhanceUndoText(null);
    notify('已还原增强前的原始输入');
  };

  const handleExecuteSlashCommand = async (cmd: SlashCommandKey) => {
    if (cmd === '/new') {
      handleNewTask();
      notify('已准备新建独立对话');
      return;
    }
    if (cmd === '/plan') {
      await handleUpdateSessionConfig({ mode: 'plan' });
      notify('已切换至「规划」运行模式');
      return;
    }
    if (cmd === '/compact') {
      if (!activeSessionId) {
        notify('当前还没有可压缩的历史会话', 'error');
        return;
      }
      try {
        const res = await api.compactSession(activeSessionId);
        if (res.compactedCount === 0) {
          notify(res.summaryPreview);
        } else {
          await loadSessionDetail(activeSessionId);
          notify(`已压缩前 ${res.compactedCount} 条历史消息，保留最近对话上下文`);
        }
      } catch (err) {
        handleApiFailure(err, '压缩上下文失败');
      }
      return;
    }
    if (cmd === '/export') {
      if (!activeSessionId) {
        notify('当前还没有可导出的对话', 'error');
        return;
      }
      window.open(api.getSessionExportUrl(activeSessionId), '_blank');
      notify('正在导出 Markdown 对话记录');
      return;
    }
    if (cmd === '/clear') {
      setComposerText('');
      setEnhanceUndoText(null);
      setPredictedNextInput('');
      if (activeSession) {
        try {
          const { session } = await api.createSession({
            projectId: activeSession.projectId,
            title: activeSession.projectName ? `${activeSession.projectName} 新对话` : '新对话',
            mode: activeSession.mode,
            permission: activeSession.permission,
            model: activeSession.model || undefined,
            thinkingLevel: activeSession.thinkingLevel
          });
          setSessions((prev) => [session, ...prev]);
          setActiveSessionId(session.id);
          activeSessionIdRef.current = session.id;
          setMessages([]);
          setApprovals([]);
          setStreamingDraft(null);
          setStreamError(null);
          notify('已清空并开启干净会话');
        } catch (err) {
          handleApiFailure(err, '重建干净会话失败');
        }
      } else {
        setMessages([]);
        setApprovals([]);
        setStreamError(null);
        notify('已清空当前内容');
      }
    }
  };

  const handleAttachFiles = async (files: File[]) => {
    if (files.length === 0) return;
    // Stage attachments purely in local memory until user clicks Send (removing before send leaves zero trace!)
    const added: ChatAttachmentItem[] = files.map((f) => {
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
      setPendingChatAttachments((prev) => [...prev, ...added]);
      setComposerFocusTick((n) => n + 1);
    }
  };

  const handleRegenerateLast = () => {
    if (isStreaming || !activeSessionId) return;
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    void handleSendMessage(lastUser.content, [], { regenerate: true });
  };

  const handleExportSession = () => {
    if (!activeSessionId) return;
    window.open(api.getSessionExportUrl(activeSessionId), '_blank');
    notify('已导出对话为 Markdown');
  };

  // Render Boot / Auth / Workbench
  if (authChecking) {
    return (
      <div className="boot-screen">
        <TeloLogo size={48} motion="alive" state="thinking" seed="boot-hero" />
        <Loader2 size={18} className="spin" color="var(--brand)" />
        <span>正在检查登录状态...</span>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <Suspense
          fallback={
            <div className="boot-screen">
              <TeloLogo size={48} motion="alive" state="thinking" seed="boot-hero" />
              <Loader2 size={18} className="spin" color="var(--brand)" />
              <span>正在加载登录页面...</span>
            </div>
          }
        >
          <AuthPage
            authModes={authModes}
            onAuthenticated={(authedUser) => {
              setUser(authedUser);
              notify(`欢迎回来，${authedUser.displayName || authedUser.username}`);
            }}
          />
        </Suspense>
        <Toast toast={toast} />
      </>
    );
  }

  const handleOpenBotDm = async (bot: BotDTO) => {
    try {
      const res = await api.openBotDm(bot.id);
      await refreshChannels();
      setActiveChannelId(res.channel.id);
      setRoute('messages');
    } catch (err) {
      handleApiFailure(err, '打开助手私信失败');
    }
  };

  const handleCreateTeamGroup = async (team: BotTeamDTO, prompt?: string) => {
    try {
      const existing = channels.find((c) => c.kind === 'group' && c.name === team.name);
      if (existing) {
        setActiveChannelId(existing.id);
        if (prompt) setChannelDraftPrompt(prompt);
        setRoute('messages');
        return;
      }
      const latestBotsRes = await api.listBots();
      setBots(latestBotsRes.bots);
      setBotTeams(latestBotsRes.teams);
      const teloBot = latestBotsRes.bots.find((b) => b.slug === 'telo-bot');
      const memberIds: string[] = [];
      if (teloBot) memberIds.push(teloBot.id);
      for (const m of team.members) {
        const found = latestBotsRes.bots.find((b) => b.slug === m.botSlug);
        if (found && !memberIds.includes(found.id)) memberIds.push(found.id);
      }
      const created = await api.createChannel({
        kind: 'group',
        name: team.name,
        description: team.summary,
        memberBotIds: memberIds
      });
      await refreshChannels();
      setActiveChannelId(created.channel.id);
      if (prompt) setChannelDraftPrompt(prompt);
      setRoute('messages');
      notify(`已开启「${team.name}」协作群`);
    } catch (err) {
      handleApiFailure(err, '拉起专家团工作群失败');
    }
  };

  const handleSteerSession = async (text: string) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    try {
      const res = await api.steerSession(sid, text);
      notify(res.message);
    } catch (err) {
      handleApiFailure(err, '补充指令失败');
    }
  };

  const handleQueueSessionMessage = (text: string) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    const rawTrimmed = text.trim();
    const staged = pendingChatAttachments;
    if (!rawTrimmed && staged.length === 0) return;
    const item: QueuedPromptItem = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text: rawTrimmed,
      attachments: staged,
      createdAt: Date.now()
    };
    updateSessionQueue(sid, (prev) => [...prev, item]);
    setComposerText('');
    setPendingChatAttachments([]);
    setEnhanceUndoText(null);
    setPredictedNextInput('');
  };

  const handleWithdrawQueuedPrompt = (item: QueuedPromptItem) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    updateSessionQueue(sid, (prev) => prev.filter((x) => x.id !== item.id));
    setComposerText((prev) => {
      const existing = prev.trim();
      if (!existing) return item.text;
      if (!item.text) return prev;
      return `${item.text}\n${existing}`;
    });
    if (item.attachments.length > 0) {
      setPendingChatAttachments((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        return [...item.attachments.filter((a) => !ids.has(a.id)), ...prev];
      });
    }
    setComposerFocusTick((n) => n + 1);
  };

  const handleSteerQueuedPrompt = async (item: QueuedPromptItem) => {
    const sid = activeSessionIdRef.current;
    if (!sid || steeringQueueId) return;
    setSteeringQueueId(item.id);
    try {
      const uploadedAttachments: ChatAttachmentItem[] = [];
      const uploadHints = {
        sessionId: sid,
        projectId: activeSession?.projectId || null
      };
      for (const att of item.attachments) {
        if (att.rawFile && !att.attachmentId) {
          const { attachment } = await api.uploadChatAttachment(att.rawFile, uploadHints);
          if (att.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(att.previewUrl);
          }
          if (attachment.syncedProjectId && activeProjectIdRef.current === attachment.syncedProjectId) {
            void loadProjectFiles(attachment.syncedProjectId, true);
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
      const res = await api.steerSession(sid, outgoing);
      updateSessionQueue(sid, (prev) => prev.filter((x) => x.id !== item.id));
      if (res.mode === 'idle') {
        void handleSendMessage(item.text, uploadedAttachments);
      } else {
        notify('已引导，助手将按补充方向继续推进');
      }
    } catch (err) {
      handleApiFailure(err, '引导指令失败');
    } finally {
      setSteeringQueueId(null);
    }
  };

  const handleSendQueuedPrompt = (item: QueuedPromptItem) => {
    const sid = activeSessionIdRef.current;
    if (!sid || isStreaming) return;
    updateSessionQueue(sid, (prev) => prev.filter((x) => x.id !== item.id));
    void handleSendMessage(item.text, item.attachments);
  };

  return (
    <div className={`app-shell telo-dual-shell ${sidebarCollapsed && route === 'chat' ? 'sidebar-collapsed' : ''}`}>
      <NavRail
        user={user}
        route={route}
        runningCount={runningBotCount}
        hasUpdateBadge={Boolean(desktopUpdateAvailable)}
        resolvedTheme={resolvedTheme}
        onToggleTheme={() => {
          const nextMode: 'light' | 'dark' = resolvedTheme === 'dark' ? 'light' : 'dark';
          setSettings((prev) => ({ ...prev, themeMode: nextMode }));
          try {
            localStorage.setItem('telo-theme-mode', nextMode);
          } catch {
            // Ignore storage restrictions
          }
          void api.updateSettings({ themeMode: nextMode }).catch(() => {});
        }}
        onNavigate={(nextRoute) => {
          setToast(null);
          setRoute(nextRoute);
          if (nextRoute === 'members') void refreshBotsAndTeams();
          if (nextRoute === 'messages') void refreshChannels();
          if (nextRoute === 'files') {
            void refreshProjects();
            void refreshKnowledgeBases();
          }
          if (nextRoute === 'kb') {
            if (route === 'kb') {
              setKbHomeTick((n) => n + 1);
            }
            void refreshKnowledgeBases();
          }
        }}
        onOpenSettings={() => {
          setToast(null);
          setSettingsTab(desktopUpdateAvailable ? 'about' : 'appearance');
          setSettingsOpen(true);
        }}
        onLogout={() => void handleLogout()}
      />

      {route === 'chat' && (
        <Sidebar
          user={user}
          settings={settings}
          route={route}
          sessions={sessions}
          activeSessionId={activeSessionId}
          runningSessionId={primaryStreamingSessionId}
          attentionSessionId={
            approvals.some((a) => a.status === 'pending') || clarities.some((c) => c.status === 'pending')
              ? activeSessionId
              : null
          }
          groups={groups}
          projects={projects}
          activeProjectId={activeProject?.id ?? null}
          onCollapse={() => setSidebarCollapsed(true)}
          onNavigate={setRoute}
          onNewTask={handleNewTask}
          onSelectSession={handleSelectSession}
          onRenameSession={handleRenameSession}
          onTogglePinSession={(s) => void handleTogglePinSession(s)}
          onToggleArchiveSession={(s) => void handleToggleArchiveSession(s)}
          onMoveSessionToProject={(s, pid) => void handleMoveSessionToProject(s, pid)}
          onOpenSessionFolder={(s) => void handleOpenSessionFolder(s)}
          onDeleteSession={handleDeleteSession}
          onToggleGroup={(g) => void handleToggleGroup(g)}
          onRenameGroup={handleRenameGroup}
          onDeleteGroup={handleDeleteGroup}
          onOpenCreateGroup={() => setCreateGroupOpen(true)}
          onOpenCreateProject={(gid = null) => {
            setCreateProjectGroupId(gid);
            setCreateProjectOpen(true);
          }}
          onSelectProject={(p) => void handleSelectProject(p)}
          onNewSessionInProject={(p) => void handleNewSessionInProject(p)}
          onTogglePinProject={(p) => void handleTogglePinProject(p)}
          onOpenProjectFolder={(p) => void handleOpenProjectFolder(p)}
          onEditProject={(p) => setEditingProject(p)}
          onDeleteProject={handleDeleteProject}
          onOpenSettings={() => {
            setSettingsTab('appearance');
            setSettingsOpen(true);
          }}
          onLogout={() => void handleLogout()}
        />
      )}

      {route === 'messages' ? (
        <Suspense fallback={<RouteFallback />}>
          <MessagesView
            user={user}
            channels={channels}
            activeChannelId={activeChannelId}
            installedBots={installedBots}
            skills={skills}
            projects={projects}
            knowledgeBases={knowledgeBases}
            wikiPages={wikiPages}
            hasConfiguredProvider={hasConfiguredProvider}
            onOpenProviderSettings={() => {
              setSettingsTab('providers');
              setSettingsOpen(true);
            }}
            predictNextInput={Boolean(settings.predictNextInput)}
            draftPrompt={channelDraftPrompt}
            onConsumeDraftPrompt={() => setChannelDraftPrompt('')}
            onSelectChannel={setActiveChannelId}
            onChannelsChanged={async () => {
              await Promise.all([refreshChannels(), refreshBotsAndTeams()]);
            }}
            onOpenProjectPanel={(pid, fileName, fileId) => {
              setPinnedPanelProjectId(pid);
              activeProjectIdRef.current = pid;
              openRightPanelTab('files');
              if (fileName || fileId) {
                setRequestedPanelFile({
                  projectId: pid,
                  fileId,
                  fileName,
                  tick: Date.now()
                });
              }
              void loadProjectFiles(pid, true);
            }}
            onPreviewImage={(img) => setLightboxImage(img)}
            onOpenAttachmentPreview={handleOpenAttachmentFileInPanel}
            onOpenBrowserPanel={(pid) => {
              if (pid) {
                setPinnedPanelProjectId(pid);
                activeProjectIdRef.current = pid;
                void loadProjectFiles(pid, true);
              }
              openRightPanelTab('browser');
            }}
            onBrowserUpdated={handleBrowserUpdated}
            browserActive={Boolean(browserState?.active)}
            onProjectFilesChanged={(pid) => {
              if (activeProjectIdRef.current === pid) {
                void loadProjectFiles(pid, true);
              } else if (route === 'messages' && activeChannel?.projectId === pid) {
                setPinnedPanelProjectId(pid);
                activeProjectIdRef.current = pid;
                void loadProjectFiles(pid, true);
              }
              void refreshProjects();
            }}
            onOpenWikiPage={handleOpenWikiPage}
            onOpenTaskSession={(sid) => {
              setRoute('chat');
              setActiveSessionId(sid);
              activeSessionIdRef.current = sid;
              setStreamingDraft(null);
              setStreamError(null);
              setPredictedNextInput('');
              setClarities([]);
              void api
                .listSessions()
                .then((res) => setSessions(res.sessions))
                .catch(() => {});
              void loadSessionDetail(sid);
            }}
            onClickCitation={(target) => void handleCitationClick(target)}
            onClickFileRef={(fname, pid) => void handleOpenFileRef(fname, pid)}
            onPreviewDeliverable={(att, pid) => handlePreviewDeliverable(att, pid)}
            onOpenDeliverableFolder={(att, pid) => handleOpenDeliverableFolder(att, pid)}
            onWikiChanged={refreshWiki}
            onWorkspaceUpdated={handleWorkspaceUpdated}
            onNotify={notify}
          />
        </Suspense>
      ) : route === 'members' ? (
        <Suspense fallback={<RouteFallback />}>
          <MembersView
            user={user}
            bots={bots}
            teams={botTeams}
            toolCatalog={toolCatalog}
            runs={agentRuns}
            skills={skills}
            providers={providers}
            projects={projects}
            knowledgeBases={knowledgeBases}
            onRefreshBots={refreshBotsAndTeams}
            onOpenBotDm={handleOpenBotDm}
            onOpenChannel={async (channelId) => {
              setActiveChannelId(channelId);
              setRoute('messages');
            }}
            onOpenSession={async (sessionId) => {
              const found = sessions.find((s) => s.id === sessionId);
              if (found) {
                handleSelectSession(found);
              }
              setRoute('chat');
            }}
            onOpenBotWorkspace={(pid) => {
              void refreshProjects();
              setPinnedPanelProjectId(pid);
              activeProjectIdRef.current = pid;
              setRoute('chat');
              openRightPanelTab('files');
              void loadProjectFiles(pid, true);
            }}
            onOpenWikiPage={handleOpenWikiPage}
            onCreateTeamGroup={handleCreateTeamGroup}
            onNotify={notify}
          />
        </Suspense>
      ) : route === 'chat' ? (
        <ChatWorkspace
          user={user}
          settings={settings}
          providers={providers}
          hasConfiguredProvider={hasConfiguredProvider}
          knowledgeBases={knowledgeBases}
          selectedKbIds={activeSelectedKbIds}
          activeExpert={activeExpert}
          installedBots={installedBots}
          skills={skills}
          wikiPages={wikiPages}
          sidebarCollapsed={sidebarCollapsed}
          rightPanelOpen={rightPanelOpen}
          activeSession={activeSession}
          activeProjectName={activeProject?.name ?? activeSession?.projectName ?? null}
          projectFiles={activeProject && activeProject.id === activeSession?.projectId ? projectFiles : []}
          messages={messages}
          loadingMessages={loadingMessages}
          streamingDraft={streamingDraft}
          isStreaming={isStreaming}
          streamError={streamError}
          approvals={approvals}
          resolvingApprovalIds={resolvingApprovalIds}
          clarities={clarities}
          resolvingClarityIds={resolvingClarityIds}
          composerText={composerText}
          composerFocusTick={composerFocusTick}
          draftMode={draftMode}
          draftPermission={draftPermission}
          draftModel={draftModel}
          draftThinkingLevel={draftThinkingLevel}
          isEnhancing={isEnhancing}
          canUndoEnhance={enhanceUndoText !== null}
          predictedNextInput={predictedNextInput}
          onClearPrediction={() => setPredictedNextInput('')}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
          onOpenRightPanel={() => openRightPanelTab('files')}
          onOpenBrowserPanel={() => openRightPanelTab('browser')}
          browserActive={Boolean(browserState?.active)}
          onOpenSearch={() => setSearchOpen(true)}
          onRenameSession={handleRenameSession}
          onComposerTextChange={(next) => {
            sessionPredictSeqRef.current += 1;
            setComposerText(next);
            if (next) setPredictedNextInput('');
            if (!next) setEnhanceUndoText(null);
          }}
          onSendMessage={(text) => void handleSendMessage(text)}
          onQueueMessage={handleQueueSessionMessage}
          queuedPrompts={activeSessionId ? queuedPromptsBySession[activeSessionId] || [] : []}
          steeringQueueId={steeringQueueId}
          onSteerQueuedPrompt={(item) => void handleSteerQueuedPrompt(item)}
          onWithdrawQueuedPrompt={handleWithdrawQueuedPrompt}
          onSendQueuedPrompt={handleSendQueuedPrompt}
          onSteerMessage={(text) => void handleSteerSession(text)}
          onAbortStream={() => void handleAbortStream()}
          onDismissError={() => setStreamError(null)}
          onResolveApproval={handleResolveApproval}
          onResolveClarity={handleResolveClarity}
          onOpenWikiPage={handleOpenWikiPage}
          onClickCitation={(target) => void handleCitationClick(target)}
          onClickFileRef={(fname) => void handleOpenFileRef(fname, activeProject?.id ?? activeSession?.projectId)}
          onPreviewDeliverable={(att, pid) =>
            handlePreviewDeliverable(att, pid ?? activeProject?.id ?? activeSession?.projectId)
          }
          onOpenDeliverableFolder={(att, pid) =>
            handleOpenDeliverableFolder(att, pid ?? activeProject?.id ?? activeSession?.projectId)
          }
          onNotify={notify}
          onEnhancePrompt={() => void handleEnhancePrompt()}
          onUndoEnhance={handleUndoEnhance}
          onChangeMode={(mode) => void handleUpdateSessionConfig({ mode })}
          onChangePermission={(permission) => void handleUpdateSessionConfig({ permission })}
          onChangeModel={(model) => void handleUpdateSessionConfig({ model })}
          onChangeThinkingLevel={(thinkingLevel) =>
            void handleUpdateSessionConfig({ thinkingLevel })
          }
          onToggleKb={(kbId) => void handleToggleKbSelection(kbId)}
          onClearKbs={() => void handleClearKbs()}
          onOpenCreateKb={() => {
            setPendingDepositFile(null);
            setCreateKbSource('composer');
            setCreateKbOpen(true);
          }}
          onManageKbs={() => setRoute('kb')}
          onInspectExpert={(expert) => setInspectingExpertId(expert.id)}
          onClearExpert={() => void handleClearExpert()}
          onExecuteSlashCommand={(cmd) => void handleExecuteSlashCommand(cmd)}
          onAttachFiles={(files) => void handleAttachFiles(files)}
          pendingAttachments={pendingChatAttachments}
          onRemoveAttachment={(id) =>
            setPendingChatAttachments((prev) => {
              const target = prev.find((item) => item.id === id);
              if (target?.previewUrl?.startsWith('blob:')) {
                URL.revokeObjectURL(target.previewUrl);
              }
              return prev.filter((item) => item.id !== id);
            })
          }
          onClickAttachmentFile={handleOpenAttachmentFileInPanel}
          onClickAttachmentImage={handlePreviewAttachmentImage}
          onRegenerateLast={handleRegenerateLast}
          onExportSession={handleExportSession}
          onOpenProviderSettings={() => {
            setSettingsTab('providers');
            setSettingsOpen(true);
          }}
        />
      ) : route === 'files' ? (
        <Suspense fallback={<RouteFallback />}>
          <FilesPage
            user={user}
            projects={projects}
            knowledgeBases={knowledgeBases}
            onRefreshKbs={refreshKnowledgeBases}
            onOpenCreateKb={() => {
              setPendingDepositFile(null);
              setCreateKbSource('page');
              setCreateKbOpen(true);
            }}
            onJumpToSource={handleJumpToSource}
            onOpenProjectLocation={handleOpenProjectLocation}
            onAddArtifactToChat={handleAddArtifactToChat}
            onNotify={notify}
          />
        </Suspense>
      ) : route === 'kb' ? (
        <Suspense fallback={<RouteFallback />}>
          <LibraryPage
            user={user}
            knowledgeBases={knowledgeBases}
            kbEngine={kbEngine}
            selectedKbIds={activeSelectedKbIds}
            initialKbId={focusKbId}
            initialReadDocName={focusReadDocName}
            homeResetTick={kbHomeTick}
            onConsumeInitialTarget={() => {
              setFocusKbId(null);
              setFocusReadDocName(null);
            }}
            onToggleSelectKb={(kbId) => {
              const found = knowledgeBases.find((k) => k.id === kbId);
              if (found) void handleToggleUseKbInChat(found);
            }}
            onOpenCreateKb={() => {
              setPendingDepositFile(null);
              setCreateKbSource('page');
              setCreateKbOpen(true);
            }}
            onDeleteKb={handleDeleteKb}
            onRefreshKbs={refreshKnowledgeBases}
            onOpenKbModelSettings={() => {
              setSettingsTab('kb-engine');
              setSettingsOpen(true);
            }}
            onNotify={notify}
          />
        </Suspense>
      ) : route === 'scheduled' ? (
        <Suspense fallback={<RouteFallback />}>
          <ScheduledTasksPage
            key={scheduledRefreshTick}
            bots={bots}
            experts={experts}
            projects={projects}
            knowledgeBases={knowledgeBases}
            providers={providers}
            defaultModel={settings.defaultModel || draftModel}
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => setSidebarCollapsed(false)}
            onBackToChat={() => setRoute('messages')}
            onOpenSession={(sid) => {
              setRoute('chat');
              setActiveSessionId(sid);
              activeSessionIdRef.current = sid;
              setStreamingDraft(null);
              setStreamError(null);
              setPredictedNextInput('');
              setClarities([]);
              void api
                .listSessions()
                .then((res) => setSessions(res.sessions))
                .catch(() => {});
              void loadSessionDetail(sid);
            }}
            onNotify={notify}
          />
        </Suspense>
      ) : (
        <Suspense fallback={<RouteFallback />}>
          <AdminPage
            currentUser={user}
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => setSidebarCollapsed(false)}
            onBackToChat={() => setRoute('messages')}
            onRefreshCatalogs={async () => {
              await Promise.all([refreshExperts(), refreshKnowledgeBases(), refreshBotsAndTeams()]);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      <FileManagerPanel
        open={rightPanelOpen && (route === 'chat' || route === 'messages')}
        project={activeProject}
        projects={projects}
        files={projectFiles}
        knowledgeBases={knowledgeBases}
        loadingFiles={loadingFiles}
        refreshTick={filesRefreshTick}
        requestedTab={rightPanelTab}
        tabRequestTick={rightPanelTabTick}
        requestedFile={requestedPanelFile}
        attachmentPreview={attachmentPreview}
        onClearAttachmentPreview={() => setAttachmentPreview(null)}
        browserState={browserState}
        onBrowserStateChange={setBrowserState}
        citationView={citationView}
        citationHitChunks={citationHitChunks}
        onSelectCitationChunk={handleSelectCitationChunk}
        loadingCitation={loadingCitation}
        onClearCitation={() => {
          setCitationView(null);
          setCitationHitChunks([]);
          setLoadingCitation(false);
        }}
        onOpenCitationInKb={handleOpenCitationInKb}
        onSummarizeBrowserPage={({ url, title }) => {
          const isLocalPreview = url.startsWith('telo://');
          const summaryPrompt = isLocalPreview
            ? `请帮我检查当前侧边栏浏览器预览的项目网页「${title}」，从排版布局、内容完整性与交互体验给出具体优化建议。`
            : `请阅读并总结当前侧边栏浏览器打开的页面「${title}」（${url}）的核心要点与关键信息。`;
          if (route === 'messages') {
            setChannelDraftPrompt(summaryPrompt);
          } else {
            setComposerText(summaryPrompt);
            setComposerFocusTick((n) => n + 1);
          }
          notify('已将当前网页总结请求填入对话输入框');
        }}
        onSubmitBrowserAnnotations={(promptText: string, _items: WebPageAnnotationItemDTO[]) => {
          if (route === 'messages') {
            setChannelDraftPrompt(promptText);
          } else {
            setComposerText((prev) => (prev.trim() ? `${prev.trim()}\n\n${promptText}` : promptText));
            setComposerFocusTick((n) => n + 1);
          }
        }}
        onClose={() => setRightPanelOpen(false)}
        onRefreshFiles={async () => {
          if (activeProject) {
            await Promise.all([loadProjectFiles(activeProject.id, true), refreshProjects()]);
          }
        }}
        onSelectProject={(p) => void handleSelectProject(p)}
        onOpenCreateProject={() => {
          setCreateProjectGroupId(null);
          setCreateProjectOpen(true);
        }}
        onDeleteFile={handleDeleteFile}
        onDepositToKb={handleDepositToKb}
        onDepositToNewKb={(file) => {
          setPendingDepositFile(file);
          setCreateKbSource('deposit');
          setCreateKbOpen(true);
        }}
        onSendAnnotationsToChat={(promptText, annotationIds) => {
          if (route === 'messages') {
            setChannelDraftPrompt(promptText);
            notify('已将批注修改要求填入当前消息输入框');
          } else {
            setRoute('chat');
            void handleSendMessage(promptText);
          }
          if (activeProject && annotationIds.length > 0) {
            void Promise.all(
              annotationIds.map((aid) =>
                api.updateFileAnnotation(activeProject.id, aid, { status: 'resolved' }).catch(() => null)
              )
            ).then(() => setFilesRefreshTick((t) => t + 1));
          }
        }}
        onSuggestPrompt={(promptText) => {
          if (route === 'messages') {
            setChannelDraftPrompt(promptText);
          } else {
            setComposerText(promptText);
          }
          notify('已将当前页修改提示填入对话输入框');
        }}
        onNotify={notify}
      />

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            initialTab={settingsTab}
            userRole={user.role}
            settings={settings}
            sidebarCollapsed={sidebarCollapsed}
            providers={providers}
            experts={experts}
            knowledgeBases={knowledgeBases}
            kbEngine={kbEngine}
            projects={projects}
            wikiPages={wikiPages}
            pendingConflicts={pendingWikiConflicts}
            onRefreshWiki={refreshWiki}
            onClose={() => setSettingsOpen(false)}
            onUpdateSettings={handleUpdateSettings}
            onReplaceSettings={(next) => setSettings(next)}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onProvidersChanged={async () => {
              const updated = await refreshProviders();
              if (!draftModel) {
                setDraftModel(resolveDefaultModel(settings, updated));
              }
            }}
            onKbEngineChanged={setKbEngine}
            onOpenOfficialModelGuide={() => {
              const officialKb = knowledgeBases.find((k) => k.isOfficial) || knowledgeBases[0];
              setSettingsOpen(false);
              if (officialKb) setFocusKbId(officialKb.id);
              setFocusReadDocName('免费领取');
              setRoute('kb');
              void refreshKnowledgeBases();
            }}
            onSkillsOrPluginsChanged={async () => {
              await refreshBotsAndTeams();
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      <SearchModal
        open={searchOpen}
        channels={channels}
        bots={installedBots}
        sessions={sessions}
        projects={projects}
        groups={groups}
        experts={experts}
        knowledgeBases={knowledgeBases}
        wikiPages={wikiPages}
        onClose={() => setSearchOpen(false)}
        onSelectChannel={(ch) => {
          setActiveChannelId(ch.id);
          setRoute('messages');
        }}
        onOpenBotDm={(bot) => void handleOpenBotDm(bot)}
        onSelectSession={handleSelectSession}
        onSelectProject={(p) => void handleSelectProject(p)}
        onUseExpert={(expert) => void handleUseExpert(expert)}
        onOpenKb={(kb) => {
          setFocusKbId(kb.id);
          setRoute('kb');
        }}
        onOpenWikiPage={(page) => handleOpenWikiPage(page.id)}
        onOpenScheduledTasks={() => setRoute('scheduled')}
        onNewTask={handleNewTask}
        onOpenCreateProject={() => {
          setCreateProjectGroupId(null);
          setCreateProjectOpen(true);
        }}
        onOpenSettings={() => {
          setSettingsTab('appearance');
          setSettingsOpen(true);
        }}
      />

      <CreateKbDialog
        open={createKbOpen}
        title={pendingDepositFile ? '新建知识库并存入文件' : '新建知识库'}
        submitLabel={pendingDepositFile ? '创建并存入' : '创建知识库'}
        subtitle={
          pendingDepositFile
            ? `创建后将立即把项目文件「${pendingDepositFile.name}」切片存入该知识库。`
            : undefined
        }
        onClose={() => {
          setCreateKbOpen(false);
          setPendingDepositFile(null);
        }}
        onSubmit={handleCreateKbSubmit}
      />

      {inspectingExpertId && (
        <Suspense fallback={null}>
          <ExpertDetailModal
            expertId={inspectingExpertId}
            initialExpert={inspectingExpert}
            activeExpertId={activeSelectedExpertId}
            onClose={() => setInspectingExpertId(null)}
            onUseExpert={(expert) => void handleUseExpert(expert)}
          />
        </Suspense>
      )}

      <CreateGroupDialog
        open={createGroupOpen}
        onClose={() => setCreateGroupOpen(false)}
        onSubmit={handleCreateGroup}
      />

      <CreateProjectDialog
        open={createProjectOpen}
        groups={groups}
        defaultGroupId={createProjectGroupId}
        onClose={() => setCreateProjectOpen(false)}
        onSubmit={handleCreateProject}
      />

      <EditProjectDialog
        project={editingProject}
        groups={groups}
        onClose={() => setEditingProject(null)}
        onSubmit={handleEditProjectSubmit}
      />

      <ImageLightboxModal
        image={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        description={confirmState?.description || ''}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (confirmState) await confirmState.onConfirm();
        }}
      />

      <Toast toast={toast} />
    </div>
  );
};
