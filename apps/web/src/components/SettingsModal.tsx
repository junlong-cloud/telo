import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ExpertDTO,
  HealthResponse,
  KbEngineStatusDTO,
  KbModelSlot,
  KbModelsConfigResponse,
  KnowledgeBaseDTO,
  MemoryItemDTO,
  ModelProviderDTO,
  PermissionPolicy,
  ProjectDTO,
  RunMode,
  ScanProviderModelsResponse,
  StorageInfoDTO,
  ThinkingLevel,
  UserRole,
  UserSettingsDTO,
  WikiConflictDTO,
  WikiPageDTO
} from '@teachcub/shared';
import {
  Activity,
  AlertTriangle,
  BookMarked,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  HelpCircle,
  Info,
  Loader2,
  MessageSquare,
  Palette,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
  Sparkles,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import {
  checkDesktopUpdates,
  downloadDesktopUpdate,
  getDesktopInfo,
  getDesktopUpdateConfig,
  getDesktopUpdateState,
  installDesktopUpdate,
  isDesktopApp,
  openDesktopDataDir,
  pickNativeFolder,
  setDesktopUpdateConfig,
  subscribeDesktopUpdateState,
  type DesktopRuntimeInfo,
  type DesktopUpdateConfig,
  type DesktopUpdateState
} from '../utils/desktop';
import { TeloLogo } from './BotAvatar';
import { RichMarkdown } from './RichMarkdown';
import {
  formatRelativeTime,
  PERMISSION_OPTIONS,
  RUN_MODE_OPTIONS,
  sanitizeEngineDisplayText,
  THINKING_OPTIONS
} from '../utils/format';
import { SettingsImPanel } from './SettingsImPanel';
import { SettingsSkillsPanel } from './SettingsSkillsPanel';
import { SettingsConnectorsPanel } from './SettingsConnectorsPanel';

export type SettingsTab =
  | 'appearance'
  | 'providers'
  | 'skills'
  | 'connectors'
  | 'im'
  | 'kb-engine'
  | 'instructions'
  | 'memory'
  | 'about';

interface SettingsModalProps {
  open: boolean;
  initialTab: SettingsTab;
  userRole?: UserRole;
  settings: UserSettingsDTO;
  sidebarCollapsed: boolean;
  providers: ModelProviderDTO[];
  experts: ExpertDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  kbEngine: KbEngineStatusDTO | null;
  projects: ProjectDTO[];
  wikiPages?: WikiPageDTO[];
  pendingConflicts?: WikiConflictDTO[];
  onRefreshWiki?: () => Promise<void>;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<UserSettingsDTO>) => Promise<void>;
  onReplaceSettings: (next: UserSettingsDTO) => void;
  onToggleSidebar: () => void;
  onProvidersChanged: () => Promise<void>;
  onKbEngineChanged: (engine: KbEngineStatusDTO) => void;
  onOpenOfficialModelGuide?: () => void;
  onSkillsOrPluginsChanged?: () => Promise<void>;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

interface ProviderTestState {
  testing: boolean;
  result?: { ok: boolean; latencyMs: number; message: string };
}

const SCAN_PRESETS: Array<{
  id: string;
  label: string;
  baseUrl: string;
  accent: string;
  glyph: string;
}> = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', accent: '#2563eb', glyph: 'D' },
  { id: 'kimi', label: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', accent: '#111827', glyph: 'K' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', accent: '#1d4ed8', glyph: 'Z' },
  { id: 'qwen', label: '通义千问 Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', accent: '#6d28d9', glyph: 'Q' },
  { id: 'minimax', label: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1', accent: '#db2777', glyph: 'M' },
  { id: 'volcengine', label: '火山方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', accent: '#0284c7', glyph: '火' },
  { id: 'bailian', label: '阿里百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', accent: '#ea580c', glyph: '百' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', accent: '#0f172a', glyph: 'R' },
  { id: 'siliconflow', label: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', accent: '#7c3aed', glyph: 'S' },
  { id: 'custom', label: '自定义', baseUrl: '', accent: '#475569', glyph: '+' }
];

function isConfiguredSelectableProvider(p: ModelProviderDTO): boolean {
  if (p.category === 'classifier' || p.models.length === 0) return false;
  if (p.hasApiKey) return true;
  if (p.baseUrl.startsWith('mock://')) return true;
  if (
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(p.baseUrl) &&
    p.name !== '本地算力盒子 (OpenAI 兼容)'
  ) {
    return true;
  }
  return false;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab,
  userRole,
  settings,
  sidebarCollapsed,
  providers,
  experts,
  knowledgeBases,
  kbEngine,
  projects,
  wikiPages = [],
  pendingConflicts = [],
  onRefreshWiki,
  onClose,
  onUpdateSettings,
  onReplaceSettings,
  onToggleSidebar,
  onProvidersChanged,
  onKbEngineChanged,
  onOpenOfficialModelGuide,
  onSkillsOrPluginsChanged,
  onNotify
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [instructionsDraft, setInstructionsDraft] = useState(settings.globalInstructions);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [confirmResetInst, setConfirmResetInst] = useState(false);
  const [resettingInstructions, setResettingInstructions] = useState(false);

  // Unified minimalist personal memories state (v0.14.0)
  const [explicitMemories, setExplicitMemories] = useState<MemoryItemDTO[]>([]);
  const [loadingMemories, setLoadingMemories] = useState(false);
  const [memorySearch, setMemorySearch] = useState('');
  const [expandedMemoryId, setExpandedMemoryId] = useState<string | null>(null);
  const [addingMemory, setAddingMemory] = useState(false);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [savingMemory, setSavingMemory] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [confirmClearAllMemories, setConfirmClearAllMemories] = useState(false);
  const [clearingAllMemories, setClearingAllMemories] = useState(false);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);

  // KB Engine config state
  const [localEngine, setLocalEngine] = useState<KbEngineStatusDTO | null>(kbEngine);
  const [engineUrlDraft, setEngineUrlDraft] = useState(kbEngine?.baseUrl || 'http://127.0.0.1:8080');
  const [engineKeyDraft, setEngineKeyDraft] = useState('');
  const [showEngineKey, setShowEngineKey] = useState(false);
  const [loadingEngine, setLoadingEngine] = useState(false);
  const [savingEngine, setSavingEngine] = useState(false);
  const [testingEngine, setTestingEngine] = useState(false);
  const [engineTestResult, setEngineTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    message: string;
  } | null>(null);

  // v0.6.0: KB 3-Model Config (Embedding / Rerank / VLM)
  const [kbModelsConfig, setKbModelsConfig] = useState<KbModelsConfigResponse | null>(null);
  const [loadingKbModels, setLoadingKbModels] = useState(false);
  const [kbSlotDrafts, setKbSlotDrafts] = useState<
    Record<
      KbModelSlot,
      { enabled: boolean; providerName: string; baseUrl: string; model: string; apiKey: string }
    >
  >({
    embedding: { enabled: false, providerName: '', baseUrl: '', model: '', apiKey: '' },
    rerank: { enabled: false, providerName: '', baseUrl: '', model: '', apiKey: '' },
    vlm: { enabled: false, providerName: '', baseUrl: '', model: '', apiKey: '' }
  });
  const [showSlotKey, setShowSlotKey] = useState<Record<KbModelSlot, boolean>>({
    embedding: false,
    rerank: false,
    vlm: false
  });
  const [savingSlot, setSavingSlot] = useState<KbModelSlot | null>(null);
  const [testingSlot, setTestingSlot] = useState<KbModelSlot | null>(null);
  const [slotTestMap, setSlotTestMap] = useState<
    Partial<Record<KbModelSlot, { ok: boolean; latencyMs: number; message: string }>>
  >({});
  const [showFreeModelGuide, setShowFreeModelGuide] = useState(false);

  // v0.7.5: Mira-style Model Scanner state (with custom endpoint ref)
  const scanUrlInputRef = useRef<HTMLInputElement | null>(null);
  const [scanPresetId, setScanPresetId] = useState('');
  const [scanBaseUrl, setScanBaseUrl] = useState('');
  const [scanApiKey, setScanApiKey] = useState('');
  const [showScanKey, setShowScanKey] = useState(false);
  const [scanningModels, setScanningModels] = useState(false);
  const [scanResult, setScanResult] = useState<ScanProviderModelsResponse | null>(null);
  const [scanProviderName, setScanProviderName] = useState('');
  const [scanSelectedModels, setScanSelectedModels] = useState<string[]>([]);
  const [scanSetDefault, setScanSetDefault] = useState(true);
  const [scanManualModel, setScanManualModel] = useState('');
  const [savingScannedProvider, setSavingScannedProvider] = useState(false);
  const [showProviderForm, setShowProviderForm] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provName, setProvName] = useState('');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provApiKey, setProvApiKey] = useState('');
  const [provShowKey, setProvShowKey] = useState(false);
  const [provModelsText, setProvModelsText] = useState('');
  const [provIsDefault, setProvIsDefault] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [confirmDeleteProvId, setConfirmDeleteProvId] = useState<string | null>(null);
  const [deletingProvId, setDeletingProvId] = useState<string | null>(null);
  const [testMap, setTestMap] = useState<Record<string, ProviderTestState>>({});

  // Storage management state (Data path & cache)
  const [storageInfo, setStorageInfo] = useState<StorageInfoDTO | null>(null);
  const [editingStoragePath, setEditingStoragePath] = useState(false);
  const [storagePathDraft, setStoragePathDraft] = useState('');
  const [savingStoragePath, setSavingStoragePath] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  // About health info
  const [health, setHealth] = useState<HealthResponse | null>(null);

  // Desktop runtime info & auto-updater state (only active inside Electron Desktop shell)
  const desktopMode = isDesktopApp();
  const [desktopInfo, setDesktopInfo] = useState<DesktopRuntimeInfo | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [updateConfig, setUpdateConfig] = useState<DesktopUpdateConfig | null>(null);
  const [updateSourceDraft, setUpdateSourceDraft] = useState('');
  const [savingUpdateCfg, setSavingUpdateCfg] = useState(false);

  useEffect(() => {
    if (!desktopMode) return;
    return subscribeDesktopUpdateState((next) => {
      setUpdateState(next);
    });
  }, [desktopMode]);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setInstructionsDraft(settings.globalInstructions);
      setShowProviderForm(false);
      setConfirmResetInst(false);
      setAddingMemory(false);
      setNewMemoryText('');
      setEngineTestResult(null);
      setEngineKeyDraft('');
      setShowEngineKey(false);
      if (desktopMode) {
        void getDesktopInfo()
          .then((info) => {
            if (info) {
              setDesktopInfo(info);
            }
          })
          .catch(() => {});
        void getDesktopUpdateState()
          .then((st) => {
            if (st) setUpdateState(st);
          })
          .catch(() => {});
        void getDesktopUpdateConfig()
          .then((cfg) => {
            if (cfg) {
              setUpdateConfig(cfg);
              setUpdateSourceDraft(cfg.updateSource || '');
            }
          })
          .catch(() => {});
      }
    }
  }, [open, initialTab, settings.globalInstructions, desktopMode]);

  useEffect(() => {
    if (kbEngine) {
      setLocalEngine(kbEngine);
      setEngineUrlDraft(kbEngine.baseUrl || 'http://127.0.0.1:8080');
    }
  }, [kbEngine]);

  const onKbEngineChangedRef = useRef(onKbEngineChanged);
  onKbEngineChangedRef.current = onKbEngineChanged;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const loadMemories = useCallback(async () => {
    setLoadingMemories(true);
    try {
      const res = await api.listMemories();
      setExplicitMemories(res.explicitMemories || []);
    } catch (err) {
      onNotifyRef.current(err instanceof ApiError ? err.message : '加载个人记忆列表失败', 'error');
    } finally {
      setLoadingMemories(false);
    }
  }, []);

  useEffect(() => {
    if (!open || (tab !== 'memory' && tab !== 'instructions')) return;
    void loadMemories();
    void onRefreshWiki?.();
  }, [open, tab, loadMemories, onRefreshWiki]);

  useEffect(() => {
    if (!open || tab !== 'kb-engine') return;
    let cancelled = false;
    setLoadingEngine(true);
    setLoadingKbModels(true);
    api
      .getKbEngine()
      .then((res) => {
        if (cancelled) return;
        setLocalEngine(res.engine);
        setEngineUrlDraft(res.engine.baseUrl || 'http://127.0.0.1:8080');
        onKbEngineChangedRef.current(res.engine);
      })
      .catch(() => {
        // Keep cached engine info if fetch fails
      })
      .finally(() => {
        if (!cancelled) setLoadingEngine(false);
      });
    api
      .getKbModelsConfig()
      .then((res) => {
        if (cancelled) return;
        setKbModelsConfig(res);
        setKbSlotDrafts({
          embedding: {
            enabled: res.slots.embedding.enabled,
            providerName: res.slots.embedding.providerName,
            baseUrl: res.slots.embedding.baseUrl,
            model: res.slots.embedding.model,
            apiKey: ''
          },
          rerank: {
            enabled: res.slots.rerank.enabled,
            providerName: res.slots.rerank.providerName,
            baseUrl: res.slots.rerank.baseUrl,
            model: res.slots.rerank.model,
            apiKey: ''
          },
          vlm: {
            enabled: res.slots.vlm.enabled,
            providerName: res.slots.vlm.providerName,
            baseUrl: res.slots.vlm.baseUrl,
            model: res.slots.vlm.model,
            apiKey: ''
          }
        });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingKbModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  const isAdmin = userRole === 'admin';

  useEffect(() => {
    if (!open || tab !== 'about') return;
    let cancelled = false;
    if (isAdmin) {
      api
        .getStorageInfo()
        .then((res) => {
          if (!cancelled) {
            setStorageInfo(res.storage);
            setStoragePathDraft(res.storage.configuredDataDir);
          }
        })
        .catch(() => {});
    }
    api
      .health()
      .then((res) => {
        if (!cancelled) setHealth(res);
      })
      .catch(() => {
        if (!cancelled) setHealth(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, isAdmin]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const openNewProviderForm = () => {
    setEditingProviderId(null);
    setProvName('');
    setProvBaseUrl('');
    setProvApiKey('');
    setProvShowKey(false);
    setProvModelsText('');
    setProvIsDefault(providers.length === 0);
    setShowProviderForm(true);
  };

  const openEditProviderForm = (prov: ModelProviderDTO) => {
    setEditingProviderId(prov.id);
    setProvName(prov.name);
    setProvBaseUrl(prov.baseUrl);
    setProvApiKey('');
    setProvShowKey(false);
    setProvModelsText(prov.models.join(', '));
    setProvIsDefault(prov.isDefault);
    setShowProviderForm(true);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = provName.trim();
    const baseUrl = provBaseUrl.trim();
    const models = provModelsText
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!name || !baseUrl || models.length === 0) {
      onNotify('请完整填写服务商名称、接口地址以及至少一个模型 ID', 'error');
      return;
    }

    setSavingProvider(true);
    try {
      if (editingProviderId) {
        await api.updateProvider(editingProviderId, {
          name,
          baseUrl,
          apiKey: provApiKey.trim() ? provApiKey.trim() : undefined,
          models,
          isDefault: provIsDefault
        });
        onNotify(`已更新模型服务商「${name}」`);
      } else {
        await api.createProvider({
          name,
          baseUrl,
          apiKey: provApiKey.trim() || undefined,
          models,
          isDefault: provIsDefault
        });
        onNotify(`已添加模型服务商「${name}」`);
      }
      await onProvidersChanged();
      setShowProviderForm(false);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存服务商失败', 'error');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async (prov: ModelProviderDTO) => {
    setDeletingProvId(prov.id);
    try {
      await api.deleteProvider(prov.id);
      setConfirmDeleteProvId(null);
      await onProvidersChanged();
      onNotify(`已删除服务商「${prov.name}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除服务商失败', 'error');
    } finally {
      setDeletingProvId(null);
    }
  };

  const handleTestProvider = async (prov: ModelProviderDTO) => {
    setTestMap((prev) => ({ ...prev, [prov.id]: { testing: true } }));
    try {
      const result = await api.testProvider(prov.id);
      setTestMap((prev) => ({ ...prev, [prov.id]: { testing: false, result } }));
      if (result.ok) {
        onNotify(`「${prov.name}」连通成功（${result.latencyMs}ms）`);
      } else {
        onNotify(`「${prov.name}」连通失败：${result.message}`, 'error');
      }
    } catch (err) {
      const message = err instanceof ApiError ? err.message : '测试请求失败';
      setTestMap((prev) => ({
        ...prev,
        [prov.id]: { testing: false, result: { ok: false, latencyMs: 0, message } }
      }));
    }
  };

  const handleSaveInstructions = async () => {
    setSavingInstructions(true);
    try {
      await onUpdateSettings({ globalInstructions: instructionsDraft });
      onNotify('全局指令已保存');
    } finally {
      setSavingInstructions(false);
    }
  };

  const handleResetInstructions = async () => {
    setResettingInstructions(true);
    try {
      const { settings: resetSettings } = await api.resetGlobalInstructions();
      onReplaceSettings(resetSettings);
      setInstructionsDraft(resetSettings.globalInstructions);
      setConfirmResetInst(false);
      onNotify('已恢复系统默认全局指令');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '恢复默认指令失败', 'error');
    } finally {
      setResettingInstructions(false);
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = newMemoryText.trim();
    if (!content) return;
    setSavingMemory(true);
    try {
      const { memory } = await api.createMemory(content);
      setExplicitMemories((prev) => [memory, ...prev]);
      setNewMemoryText('');
      setAddingMemory(false);
      onNotify('已添加个人记忆');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '添加记忆失败', 'error');
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDeleteMemory = async (item: MemoryItemDTO) => {
    setDeletingMemoryId(item.id);
    try {
      await api.deleteMemory(item.id);
      setExplicitMemories((prev) => prev.filter((m) => m.id !== item.id));
      onNotify('已删除该条记忆');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除记忆失败', 'error');
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const handleDeleteWikiMemory = async (page: WikiPageDTO) => {
    setDeletingMemoryId(page.id);
    try {
      await api.deleteWikiPage(page.id);
      await onRefreshWiki?.();
      onNotify(`已删除记忆「${page.title}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除记忆失败', 'error');
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const handleClearAllMemories = async () => {
    setClearingAllMemories(true);
    try {
      const res = await api.clearAllMemories();
      setExplicitMemories([]);
      setConfirmClearAllMemories(false);
      await onRefreshWiki?.();
      onNotify(`已清空 ${res.clearedCount} 条个人记忆`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '清空记忆失败', 'error');
    } finally {
      setClearingAllMemories(false);
    }
  };

  const handleResolveMemoryConflict = async (
    conflict: WikiConflictDTO,
    action: 'replace' | 'keep' | 'outdated'
  ) => {
    setResolvingConflictId(conflict.id);
    try {
      await api.resolveWikiConflict(conflict.id, { action });
      await onRefreshWiki?.();
      onNotify(
        action === 'replace'
          ? '已采用新口径更新记忆'
          : action === 'keep'
            ? '已保留原记忆口径'
            : '已标记旧口径过时并更新'
      );
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '处理记忆冲突失败', 'error');
    } finally {
      setResolvingConflictId(null);
    }
  };

  const handleSaveKbEngine = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = engineUrlDraft.trim() || 'http://127.0.0.1:8080';
    setSavingEngine(true);
    try {
      const { engine } = await api.updateKbEngine({
        baseUrl: trimmedUrl,
        apiKey: engineKeyDraft.trim() ? engineKeyDraft.trim() : undefined
      });
      setLocalEngine(engine);
      setEngineUrlDraft(engine.baseUrl || trimmedUrl);
      setEngineKeyDraft('');
      setShowEngineKey(false);
      onKbEngineChanged(engine);
      onNotify('文档解析引擎配置已加密保存');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存知识库检索服务配置失败', 'error');
    } finally {
      setSavingEngine(false);
    }
  };

  const handleTestKbEngine = async () => {
    setTestingEngine(true);
    setEngineTestResult(null);
    try {
      const res = await api.testKbEngine();
      setLocalEngine(res.engine);
      onKbEngineChanged(res.engine);
      const cleanMessage = sanitizeEngineDisplayText(res.message);
      setEngineTestResult({ ok: res.ok, latencyMs: res.latencyMs, message: cleanMessage });
      if (res.ok) {
        onNotify(`知识库检索服务连通成功（${res.latencyMs}ms）`);
      } else {
        onNotify(cleanMessage || '暂未连接到外部文档解析引擎，当前使用内置本地检索', 'error');
      }
    } catch (err) {
      const msg = sanitizeEngineDisplayText(
        err instanceof ApiError ? err.message : '检测连接请求失败'
      );
      setEngineTestResult({ ok: false, latencyMs: 0, message: msg });
      onNotify(msg, 'error');
    } finally {
      setTestingEngine(false);
    }
  };

  const handleScanProviderModels = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const url = scanBaseUrl.trim();
    if (!url) {
      onNotify('请先点击下方服务商快捷芯片，或手动填入接口地址', 'error');
      return;
    }
    setScanningModels(true);
    setScanResult(null);
    try {
      const res = await api.scanProviderModels({
        baseUrl: url,
        apiKey: scanApiKey.trim() || undefined,
        presetId: scanPresetId || undefined
      });
      setScanResult(res);
      setScanProviderName(res.suggestedName);
      const prePicked = res.models.filter((m) => m.recommended).map((m) => m.id);
      setScanSelectedModels(
        prePicked.length > 0 ? prePicked : res.models.slice(0, 4).map((m) => m.id)
      );
      if (!res.ok) {
        onNotify(res.message, 'error');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '扫描模型接口失败';
      setScanResult({
        ok: false,
        latencyMs: 0,
        detectedProtocol: 'openai',
        suggestedName: scanPresetId || '自定义服务',
        models: [],
        message: msg
      });
      onNotify(msg, 'error');
    } finally {
      setScanningModels(false);
    }
  };

  const handleToggleScannedModel = (modelId: string) => {
    setScanSelectedModels((prev) =>
      prev.includes(modelId) ? prev.filter((id) => id !== modelId) : [...prev, modelId]
    );
  };

  const handleAddManualScanModel = () => {
    const id = scanManualModel.trim();
    if (!id) return;
    setScanSelectedModels((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setScanResult((prev) =>
      prev && !prev.models.some((m) => m.id === id)
        ? { ...prev, ok: true, models: [{ id, recommended: true }, ...prev.models] }
        : prev
    );
    setScanManualModel('');
  };

  const handleSaveScannedProvider = async () => {
    const url = scanBaseUrl.trim().replace(/\/+$/, '');
    const name = scanProviderName.trim() || scanResult?.suggestedName || '自定义模型服务';
    if (!url || scanSelectedModels.length === 0) {
      onNotify('请至少勾选或添加一个可用模型', 'error');
      return;
    }
    setSavingScannedProvider(true);
    try {
      const scannedMeta: Record<string, { contextWindow?: number; maxTokens?: number }> = {};
      for (const item of scanResult?.models || []) {
        if (item.contextWindow || item.maxTokens) {
          scannedMeta[item.id] = {
            ...(item.contextWindow ? { contextWindow: item.contextWindow } : {}),
            ...(item.maxTokens ? { maxTokens: item.maxTokens } : {})
          };
        }
      }
      const existing = providers.find(
        (p) =>
          p.baseUrl.replace(/\/+$/, '').toLowerCase() === url.toLowerCase() &&
          p.name === name &&
          p.category !== 'classifier'
      );
      if (existing) {
        const mergedModels = Array.from(new Set([...scanSelectedModels, ...existing.models]));
        await api.updateProvider(existing.id, {
          name,
          baseUrl: url,
          apiKey: scanApiKey.trim() || undefined,
          models: mergedModels,
          modelMeta: { ...(existing.modelMeta || {}), ...scannedMeta },
          isDefault: scanSetDefault
        });
        onNotify(`已更新「${name}」并启用 ${scanSelectedModels.length} 个扫描模型`);
      } else {
        await api.createProvider({
          name,
          baseUrl: url,
          apiKey: scanApiKey.trim() || undefined,
          models: scanSelectedModels,
          modelMeta: scannedMeta,
          isDefault: scanSetDefault,
          presetId: scanPresetId || undefined
        });
        onNotify(`已添加「${name}」并启用 ${scanSelectedModels.length} 个模型`);
      }
      await onProvidersChanged();
      if (scanSetDefault && scanSelectedModels[0] && !configuredModels.includes(settings.defaultModel)) {
        await onUpdateSettings({ defaultModel: scanSelectedModels[0] });
      }
      setScanApiKey('');
      setScanResult(null);
      setScanSelectedModels([]);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存扫描结果失败', 'error');
    } finally {
      setSavingScannedProvider(false);
    }
  };

  const handleApplyFreePreset = (slot: KbModelSlot) => {
    const rec = kbModelsConfig?.freeRecommendations.find((r) => r.slot === slot);
    if (!rec) return;
    setKbSlotDrafts((prev) => ({
      ...prev,
      [slot]: {
        ...prev[slot],
        enabled: true,
        providerName: rec.provider,
        baseUrl: rec.baseUrl,
        model: rec.model
      }
    }));
    onNotify(`已填入免费推荐「${rec.model}」，贴入 API Key 后保存即可生效`);
  };

  const handleSaveKbModelSlot = async (slot: KbModelSlot) => {
    const draft = kbSlotDrafts[slot];
    setSavingSlot(slot);
    try {
      const res = await api.updateKbModelSlot({
        slot,
        enabled: draft.enabled,
        providerName: draft.providerName.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        apiKey: draft.apiKey.trim() || undefined
      });
      setKbModelsConfig(res);
      setKbSlotDrafts((prev) => ({
        ...prev,
        [slot]: {
          enabled: res.slots[slot].enabled,
          providerName: res.slots[slot].providerName,
          baseUrl: res.slots[slot].baseUrl,
          model: res.slots[slot].model,
          apiKey: ''
        }
      }));
      onNotify(res.syncNote ? `模型已保存（${res.syncNote}）` : '模型配置已加密保存');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存模型配置失败', 'error');
    } finally {
      setSavingSlot(null);
    }
  };

  const handleTestKbModelSlot = async (slot: KbModelSlot) => {
    setTestingSlot(slot);
    try {
      const res = await api.testKbModelSlot(slot);
      setSlotTestMap((prev) => ({ ...prev, [slot]: res }));
      onNotify(res.message, res.ok ? 'info' : 'error');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '模型连通性检测失败';
      setSlotTestMap((prev) => ({ ...prev, [slot]: { ok: false, latencyMs: 0, message: msg } }));
      onNotify(msg, 'error');
    } finally {
      setTestingSlot(null);
    }
  };

  const formatMiB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

  const handleSaveStoragePath = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = storagePathDraft.trim();
    if (!target) return;
    setSavingStoragePath(true);
    try {
      const { storage } = await api.updateStoragePath({ dataDir: target });
      setStorageInfo(storage);
      setEditingStoragePath(false);
      onNotify(storage.pendingRestart ? '数据保存路径已更新，下次重启服务后生效' : '数据保存路径已更新');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '修改保存路径失败', 'error');
    } finally {
      setSavingStoragePath(false);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    try {
      const res = await api.clearStorageCache();
      setStorageInfo(res.storage);
      onNotify(`已清理缓存（释放 ${formatMiB(res.freedBytes)}）`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '清理缓存失败', 'error');
    } finally {
      setClearingCache(false);
    }
  };

  const configuredModels = Array.from(
    new Set(providers.filter(isConfiguredSelectableProvider).flatMap((p) => p.models))
  );
  const autoTitleSelectValue =
    settings.autoTitleModel === 'off'
      ? 'off'
      : settings.autoTitleModel && configuredModels.includes(settings.autoTitleModel)
        ? settings.autoTitleModel
        : '';
  const enhanceModelSelectValue =
    settings.enhancePromptModel && configuredModels.includes(settings.enhancePromptModel)
      ? settings.enhancePromptModel
      : '';

  const hasAvailableUpdate =
    desktopMode && (updateState?.status === 'available' || updateState?.status === 'downloaded');

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'appearance', label: '外观', icon: <Palette size={15} /> },
    { id: 'providers', label: '模型与服务商', icon: <Cpu size={15} /> },
    { id: 'skills', label: '技能', icon: <Sparkles size={15} /> },
    { id: 'connectors', label: '连接器', icon: <Plug size={15} /> },
    { id: 'im', label: 'IM 通信', icon: <MessageSquare size={15} /> },
    { id: 'kb-engine', label: '知识库检索模型', icon: <Database size={15} /> },
    { id: 'instructions', label: '全局指令', icon: <FileText size={15} /> },
    { id: 'memory', label: '个人记忆', icon: <Brain size={15} /> },
    { id: 'about', label: '应用与更新', icon: <Info size={15} /> }
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="settings-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="icon-btn settings-close-btn"
          onClick={onClose}
          aria-label="关闭设置"
        >
          <X size={16} />
        </button>

        {/* Left Category Rail */}
        <aside className="settings-rail">
          <div className="settings-rail-title">工作台设置</div>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`settings-nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.id === 'memory' && pendingConflicts.length > 0 && (
                <span
                  aria-label={`${pendingConflicts.length} 项待确认记忆冲突`}
                  className="telo-nav-badge"
                  style={{ marginLeft: 'auto' }}
                >
                  {pendingConflicts.length}
                </span>
              )}
              {item.id === 'about' && hasAvailableUpdate && (
                <span
                  aria-label="有可用新版本"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: 'var(--brand, #f5c842)',
                    marginLeft: 'auto',
                    flexShrink: 0
                  }}
                />
              )}
            </button>
          ))}
        </aside>

        {/* Right Content Area */}
        <section className="settings-content">
          {tab === 'appearance' && (
            <>
              <div className="settings-page-head">
                <h2>外观与界面</h2>
              </div>

              <div className="settings-card">
                <div className="settings-card-title">主题与配色（奶油香蕉 · 日间纸白 / 夜间暖炭）</div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">界面深浅色</div>
                  </div>
                  <div className="seg-control">
                    <button
                      type="button"
                      className={`seg-btn ${(settings.themeMode || 'light') === 'light' ? 'active' : ''}`}
                      onClick={() => void onUpdateSettings({ themeMode: 'light' })}
                    >
                      日间纸白
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${settings.themeMode === 'dark' ? 'active' : ''}`}
                      onClick={() => void onUpdateSettings({ themeMode: 'dark' })}
                    >
                      夜间暖炭
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${settings.themeMode === 'system' ? 'active' : ''}`}
                      onClick={() => void onUpdateSettings({ themeMode: 'system' })}
                    >
                      跟随系统
                    </button>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-title">侧边栏显隐</div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">展开左侧边栏</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${!sidebarCollapsed ? 'on' : ''}`}
                    role="switch"
                    aria-checked={!sidebarCollapsed}
                    onClick={onToggleSidebar}
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">显示「定时任务」入口</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.sidebarScheduled ? 'on' : ''}`}
                    role="switch"
                    aria-checked={settings.sidebarScheduled}
                    onClick={() =>
                      void onUpdateSettings({ sidebarScheduled: !settings.sidebarScheduled })
                    }
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">显示「成员」入口</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.sidebarExperts ? 'on' : ''}`}
                    role="switch"
                    aria-checked={settings.sidebarExperts}
                    onClick={() =>
                      void onUpdateSettings({ sidebarExperts: !settings.sidebarExperts })
                    }
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">显示「知识库」入口</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.sidebarKb ? 'on' : ''}`}
                    role="switch"
                    aria-checked={settings.sidebarKb}
                    onClick={() => void onUpdateSettings({ sidebarKb: !settings.sidebarKb })}
                  />
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-title">对话阅读体验</div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">对话密度</div>
                  </div>
                  <div className="seg-control">
                    <button
                      type="button"
                      className={`seg-btn ${settings.transcriptDensity === 'comfortable' ? 'active' : ''}`}
                      onClick={() => void onUpdateSettings({ transcriptDensity: 'comfortable' })}
                    >
                      舒适
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${settings.transcriptDensity === 'compact' ? 'active' : ''}`}
                      onClick={() => void onUpdateSettings({ transcriptDensity: 'compact' })}
                    >
                      紧凑
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">正文字号</div>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.fontSize || '14px'}
                    onChange={(e) => void onUpdateSettings({ fontSize: e.target.value })}
                  >
                    <option value="13px">小（13px）</option>
                    <option value="14px">标准（14px）</option>
                    <option value="15px">大（15px）</option>
                  </select>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">显示思考过程块</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.showThinking ? 'on' : ''}`}
                    role="switch"
                    aria-checked={settings.showThinking}
                    onClick={() => void onUpdateSettings({ showThinking: !settings.showThinking })}
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">回复完成后自动折叠思考块</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.autoCollapseThinking ? 'on' : ''}`}
                    role="switch"
                    aria-checked={settings.autoCollapseThinking}
                    onClick={() =>
                      void onUpdateSettings({
                        autoCollapseThinking: !settings.autoCollapseThinking
                      })
                    }
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'providers' && (
            <>
              <div className="settings-page-head">
                <h2>模型与服务商</h2>
              </div>

              {/* Fig 1: Mira-Style Model Provider Scanner */}
              <div className="telo-settings-sec-head">
                <div className="telo-settings-sec-title">模型供应商</div>
              </div>

              <form className="telo-scan-card" onSubmit={handleScanProviderModels}>
                <div className="telo-scan-inputs">
                  <div className="telo-scan-col url">
                    <label className="field-label" htmlFor="scan-base-url">
                      接口地址
                    </label>
                    <input
                      ref={scanUrlInputRef}
                      id="scan-base-url"
                      className="field-input"
                      placeholder="https://api.example.com/v1"
                      value={scanBaseUrl}
                      onChange={(e) => setScanBaseUrl(e.target.value)}
                      disabled={scanningModels}
                    />
                  </div>
                  <div className="telo-scan-col key">
                    <label className="field-label" htmlFor="scan-api-key">
                      API key
                    </label>
                    <div style={{ position: 'relative' }}>
                      <input
                        id="scan-api-key"
                        className="field-input"
                        style={{ paddingRight: 34 }}
                        type={showScanKey ? 'text' : 'password'}
                        placeholder="sk-..."
                        value={scanApiKey}
                        onChange={(e) => setScanApiKey(e.target.value)}
                        disabled={scanningModels}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        style={{
                          position: 'absolute',
                          right: 4,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          width: 26,
                          height: 26
                        }}
                        onClick={() => setShowScanKey((v) => !v)}
                        aria-label={showScanKey ? '隐藏 API key' : '显示 API key'}
                      >
                        {showScanKey ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="telo-scan-btn"
                    disabled={scanningModels || !scanBaseUrl.trim()}
                  >
                    {scanningModels ? <Loader2 size={15} className="spin" /> : <ScanSearch size={15} />}
                    <span>{scanningModels ? '扫描中' : '扫描'}</span>
                  </button>
                </div>

                <div className="telo-preset-chips">
                  {SCAN_PRESETS.map((preset) => {
                    const active =
                      scanPresetId === preset.id ||
                      (!scanPresetId &&
                        Boolean(preset.baseUrl) &&
                        preset.id !== 'bailian' &&
                        scanBaseUrl.trim().replace(/\/+$/, '') === preset.baseUrl);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`telo-preset-chip ${active ? 'active' : ''}`}
                        onClick={() => {
                          setScanPresetId(preset.id);
                          setScanBaseUrl(preset.baseUrl);
                          setScanResult(null);
                          if (preset.id === 'custom') {
                            window.setTimeout(() => scanUrlInputRef.current?.focus(), 0);
                          }
                        }}
                      >
                        <span className="telo-preset-dot" style={{ background: preset.accent }}>
                          {preset.glyph}
                        </span>
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="telo-scan-footnote">
                  <Info size={13} />
                  <span>填入接口地址与 API key 后点击扫描，自动探测可用模型并保留提供方默认上下文与思考参数。</span>
                </div>

                {scanResult && (
                  <div className="telo-scan-result">
                    <div className={`provider-test-msg ${scanResult.ok ? 'ok' : 'fail'}`}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {scanResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                        {scanResult.message}
                      </span>
                      {scanResult.latencyMs > 0 && (
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                          {scanResult.latencyMs} ms
                        </span>
                      )}
                    </div>

                    <div className="telo-scan-save-head">
                      <input
                        className="field-input sm"
                        style={{ maxWidth: 220 }}
                        placeholder="服务商名称"
                        value={scanProviderName}
                        onChange={(e) => setScanProviderName(e.target.value)}
                      />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.4, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          style={{ accentColor: '#2563eb' }}
                          checked={scanSetDefault}
                          onChange={(e) => setScanSetDefault(e.target.checked)}
                        />
                        设为默认服务商
                      </label>
                      {scanResult.models.length > 0 && (
                        <button
                          type="button"
                          className="telo-link-btn"
                          style={{ marginLeft: 'auto' }}
                          onClick={() =>
                            setScanSelectedModels(
                              scanSelectedModels.length === scanResult.models.length
                                ? []
                                : scanResult.models.map((m) => m.id)
                            )
                          }
                        >
                          {scanSelectedModels.length === scanResult.models.length ? '取消全选' : '全选模型'}
                        </button>
                      )}
                    </div>

                    {scanResult.models.length > 0 && (
                      <div className="telo-scan-model-grid">
                        {scanResult.models.map((m) => {
                          const checked = scanSelectedModels.includes(m.id);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className={`telo-scan-model-chip ${checked ? 'selected' : ''}`}
                              onClick={() => handleToggleScannedModel(m.id)}
                            >
                              <span className="telo-scan-check">{checked ? '✓' : ''}</span>
                              <span className="telo-scan-model-id">{m.id}</span>
                              {m.recommended && <span className="telo-scan-rec">推荐</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="telo-scan-foot-actions">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, maxWidth: 290 }}>
                        <input
                          className="field-input sm"
                          placeholder="或手动补充模型 ID…"
                          value={scanManualModel}
                          onChange={(e) => setScanManualModel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddManualScanModel();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn xs"
                          style={{ height: 32, flexShrink: 0 }}
                          onClick={handleAddManualScanModel}
                        >
                          添加
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="btn xs"
                          onClick={() => {
                            setScanResult(null);
                            setScanSelectedModels([]);
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn xs primary"
                          disabled={savingScannedProvider || scanSelectedModels.length === 0}
                          onClick={() => void handleSaveScannedProvider()}
                        >
                          {savingScannedProvider && <Loader2 size={12} className="spin" />}
                          保存并启用 ({scanSelectedModels.length})
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </form>

              {/* Background Mini-Task Models (Configured API-Key Models Only + Default Follow Main Model + Auto Low Thinking) */}
              <div className="telo-settings-sec-head" style={{ marginTop: 18 }}>
                <div className="telo-settings-sec-title">后台小任务模型</div>
              </div>

              <div className="telo-minitask-card">
                <div className="telo-minitask-row">
                  <div className="telo-minitask-info">
                    <div className="telo-minitask-label">自动命名会话</div>
                    <div className="telo-minitask-desc">
                      新会话按首条消息起短标题；选「跟随默认模型」沿用默认模型，手动改名优先。
                    </div>
                  </div>
                  <select
                    className="telo-minitask-select"
                    aria-label="自动命名会话模型"
                    value={autoTitleSelectValue}
                    onChange={(e) => void onUpdateSettings({ autoTitleModel: e.target.value })}
                  >
                    <option value="">跟随默认模型</option>
                    <option value="off">关闭</option>
                    {configuredModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="telo-minitask-row">
                  <div className="telo-minitask-info">
                    <div className="telo-minitask-label">预测下一条输入</div>
                    <div className="telo-minitask-desc">
                      仅在 AI 回复后结合末尾上下文猜一句简短追问，灰字显示在输入框里，按 Tab 填入；空对话不触发。
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.predictNextInput ? 'on' : ''}`}
                    role="switch"
                    aria-checked={Boolean(settings.predictNextInput)}
                    aria-label="预测下一条输入"
                    onClick={() =>
                      void onUpdateSettings({ predictNextInput: !settings.predictNextInput })
                    }
                  />
                </div>

                <div className="telo-minitask-row">
                  <div className="telo-minitask-info">
                    <div className="telo-minitask-label">增强提示词模型</div>
                    <div className="telo-minitask-desc">
                      点击输入框旁「增强提示词」时优先使用的模型；选「跟随默认模型」则沿用当前默认对话模型。
                    </div>
                  </div>
                  <select
                    className="telo-minitask-select"
                    aria-label="增强提示词模型"
                    value={enhanceModelSelectValue}
                    onChange={(e) => void onUpdateSettings({ enhancePromptModel: e.target.value })}
                  >
                    <option value="">跟随默认模型</option>
                    {configuredModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Saved Providers List */}
              <div className="telo-settings-sec-head" style={{ marginTop: 18 }}>
                <div className="telo-settings-sec-title">已接入的服务商（{providers.length}）</div>
              </div>

              {showProviderForm && (
                <form className="provider-form-card" onSubmit={handleSaveProvider}>
                  <div className="settings-card-head">
                    <span className="settings-card-title">
                      {editingProviderId ? '编辑模型服务商' : '新增模型服务商'}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setShowProviderForm(false)}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="form-grid-2">
                    <div>
                      <label className="field-label" htmlFor="prov-name">
                        服务商名称
                      </label>
                      <input
                        id="prov-name"
                        className="field-input"
                        placeholder="例如：DeepSeek / 校内算力网关"
                        value={provName}
                        onChange={(e) => setProvName(e.target.value)}
                        disabled={savingProvider}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="prov-url">
                        Base URL
                      </label>
                      <input
                        id="prov-url"
                        className="field-input"
                        placeholder="https://api.deepseek.com/v1"
                        value={provBaseUrl}
                        onChange={(e) => setProvBaseUrl(e.target.value)}
                        disabled={savingProvider}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="field-label" htmlFor="prov-key">
                      API Key{editingProviderId ? '（留空则保持原密钥不变）' : ''}
                    </label>
                    <div style={{ position: 'relative' }}>
                      <input
                        id="prov-key"
                        className="field-input"
                        style={{ paddingRight: 36 }}
                        type={provShowKey ? 'text' : 'password'}
                        placeholder={
                          editingProviderId
                            ? '如需更换请输入新的 API Key'
                            : 'sk-...'
                        }
                        value={provApiKey}
                        onChange={(e) => setProvApiKey(e.target.value)}
                        disabled={savingProvider}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        style={{
                          position: 'absolute',
                          right: 4,
                          top: '50%',
                          transform: 'translateY(-50%)'
                        }}
                        onClick={() => setProvShowKey((v) => !v)}
                      >
                        {provShowKey ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="field-label" htmlFor="prov-models">
                      可用模型 ID（用英文逗号或换行分隔）
                    </label>
                    <input
                      id="prov-models"
                      className="field-input"
                      placeholder="例如：deepseek-chat, deepseek-reasoner"
                      value={provModelsText}
                      onChange={(e) => setProvModelsText(e.target.value)}
                      disabled={savingProvider}
                    />
                  </div>

                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 12.6,
                      cursor: 'pointer'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={provIsDefault}
                      onChange={(e) => setProvIsDefault(e.target.checked)}
                    />
                    设为默认模型服务商
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setShowProviderForm(false)}
                      disabled={savingProvider}
                    >
                      取消
                    </button>
                    <button type="submit" className="btn primary sm" disabled={savingProvider}>
                      {savingProvider && <Loader2 size={13} className="spin" />}
                      保存服务商
                    </button>
                  </div>
                </form>
              )}

              {providers.length === 0 ? (
                <div className="settings-card" style={{ alignItems: 'center', padding: 28 }}>
                  <span style={{ fontSize: 13.4, fontWeight: 560 }}>暂无模型服务商</span>
                  <span style={{ fontSize: 12.4, color: 'var(--ds-text-muted)' }}>
                    请先点击右上角「新增服务商」填入接口地址、API Key 与模型列表。
                  </span>
                </div>
              ) : (
                providers.map((prov) => {
                  const testState = testMap[prov.id];
                  return (
                    <div key={prov.id} className="provider-card">
                      <div className="provider-head">
                        <div>
                          <div className="provider-title-row">
                            <span className="provider-name">{prov.name}</span>
                            {prov.category === 'classifier' && <span className="badge">分类器</span>}
                            {prov.authType === 'subscription' && <span className="badge brand">订阅登录</span>}
                            {prov.isDefault && prov.category !== 'classifier' && (
                              <span className="badge brand">默认</span>
                            )}
                            {prov.hasApiKey ? (
                              <span className="badge success">
                                {prov.authType === 'subscription' ? '已授权' : '密钥已配置'} ({prov.apiKeyMasked})
                              </span>
                            ) : /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(prov.baseUrl) ||
                              prov.baseUrl.startsWith('mock://') ? (
                              <span className="badge success">本机免密钥</span>
                            ) : (
                              <span className="badge warning">
                                {prov.authType === 'subscription' ? '待授权登录' : '未配置 API Key'}
                              </span>
                            )}
                          </div>
                          <div className="provider-url">{prov.baseUrl}</div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            className="btn xs"
                            disabled={testState?.testing}
                            onClick={() => void handleTestProvider(prov)}
                          >
                            {testState?.testing ? (
                              <Loader2 size={12} className="spin" />
                            ) : (
                              <Activity size={12} />
                            )}
                            测试连通
                          </button>
                          <button
                            type="button"
                            className="btn xs"
                            onClick={() => openEditProviderForm(prov)}
                          >
                            <Pencil size={12} />
                            编辑
                          </button>
                          {confirmDeleteProvId === prov.id ? (
                            <>
                              <button
                                type="button"
                                className="btn xs danger"
                                disabled={deletingProvId === prov.id}
                                onClick={() => void handleDeleteProvider(prov)}
                              >
                                {deletingProvId === prov.id && (
                                  <Loader2 size={11} className="spin" />
                                )}
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="btn xs"
                                disabled={deletingProvId === prov.id}
                                onClick={() => setConfirmDeleteProvId(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn xs danger"
                              onClick={() => setConfirmDeleteProvId(prov.id)}
                            >
                              <Trash2 size={12} />
                              删除
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="provider-models">
                        {prov.models.map((m) => (
                          <span key={m} className="provider-model-chip">
                            {m}
                          </span>
                        ))}
                      </div>

                      {testState?.result && (
                        <div
                          className={`provider-test-msg ${testState.result.ok ? 'ok' : 'fail'}`}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            {testState.result.ok ? (
                              <CheckCircle2 size={14} />
                            ) : (
                              <XCircle size={14} />
                            )}
                            {testState.result.message}
                          </span>
                          {testState.result.latencyMs > 0 && (
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                              {testState.result.latencyMs} ms
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              <div className="settings-card">
                <div className="settings-card-title">新会话默认参数</div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">默认模型</div>
                  </div>
                  <select
                    className="settings-select"
                    value={configuredModels.includes(settings.defaultModel) ? settings.defaultModel : ''}
                    onChange={(e) => void onUpdateSettings({ defaultModel: e.target.value })}
                  >
                    {configuredModels.length === 0 ? (
                      <option value="">请先添加服务商 API Key</option>
                    ) : (
                      <>
                        {!configuredModels.includes(settings.defaultModel) && (
                          <option value="">请选择已接入模型</option>
                        )}
                        {configuredModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">默认运行模式</div>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.defaultMode}
                    onChange={(e) =>
                      void onUpdateSettings({ defaultMode: e.target.value as RunMode })
                    }
                  >
                    {RUN_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">默认权限策略</div>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.defaultPermission}
                    onChange={(e) =>
                      void onUpdateSettings({
                        defaultPermission: e.target.value as PermissionPolicy
                      })
                    }
                  >
                    {PERMISSION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">默认推理深度</div>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.thinkingLevel}
                    onChange={(e) =>
                      void onUpdateSettings({ thinkingLevel: e.target.value as ThinkingLevel })
                    }
                  >
                    {THINKING_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}

          {tab === 'kb-engine' && (
            <>
              <div className="settings-page-head">
                <h2>知识库检索模型</h2>
              </div>

              <div className="settings-card">
                <div className="settings-card-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Sparkles size={15} color="var(--brand)" />
                    <span className="settings-card-title">语义检索与视觉解析模型（可选填）</span>
                    {loadingKbModels && <Loader2 size={13} className="spin" color="var(--brand)" />}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {onOpenOfficialModelGuide ? (
                      <button
                        type="button"
                        className="btn xs"
                        onClick={onOpenOfficialModelGuide}
                      >
                        <BookOpen size={12} />
                        阅读官方领取指南
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn xs"
                        onClick={() => setShowFreeModelGuide((v) => !v)}
                      >
                        <BookOpen size={12} />
                        {showFreeModelGuide ? '收起申请指南' : '免费申请步骤指南'}
                      </button>
                    )}
                    <a
                      className="btn xs primary"
                      href="https://cloud.siliconflow.cn/account/ak"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      去官网免费领 Key
                      <ExternalLink size={11} />
                    </a>
                  </div>
                </div>

                <div className="settings-row" style={{ borderTop: 'none', paddingTop: 2 }}>
                  <div className="settings-row-info">
                    <div className="settings-row-sub">
                      可填写自己的 API Key，也可在下方点「填入免费推荐」并参照「知识库 → 官方使用说明」中的《免费领取知识库检索与视觉模型额度指南》申请后贴回；未填写时默认使用内置全文检索。
                    </div>
                  </div>
                </div>

                {showFreeModelGuide && kbModelsConfig?.guideMarkdown && (
                  <div className="telo-guide-inline-box">
                    <RichMarkdown content={kbModelsConfig.guideMarkdown} />
                  </div>
                )}

                <div className="telo-kb-model-grid">
                  {(
                    [
                      {
                        slot: 'embedding' as KbModelSlot,
                        title: '向量模型（Embedding）'
                      },
                      {
                        slot: 'rerank' as KbModelSlot,
                        title: '重排模型（Rerank）'
                      },
                      {
                        slot: 'vlm' as KbModelSlot,
                        title: '视觉解析模型（VLM）'
                      }
                    ] as const
                  ).map((item) => {
                    const savedSlot = kbModelsConfig?.slots[item.slot];
                    const draft = kbSlotDrafts[item.slot];
                    const rec = kbModelsConfig?.freeRecommendations.find((r) => r.slot === item.slot);
                    const testRes = slotTestMap[item.slot];
                    return (
                      <div key={item.slot} className="telo-kb-model-card">
                        <div className="telo-row-between" style={{ gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 13.5, fontWeight: 600 }}>{item.title}</span>
                            {savedSlot?.hasApiKey && savedSlot.enabled ? (
                              <span className="badge success">
                                已配置 ({savedSlot.apiKeyMasked})
                              </span>
                            ) : (
                              <span className="badge">{draft.model ? '待填 API Key' : '未配置'}</span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {rec && (
                              <button
                                type="button"
                                className="btn xs"
                                onClick={() => handleApplyFreePreset(item.slot)}
                              >
                                <Sparkles size={11} />
                                填入免费推荐
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn xs"
                              disabled={testingSlot === item.slot || savingSlot === item.slot}
                              onClick={() => void handleTestKbModelSlot(item.slot)}
                            >
                              {testingSlot === item.slot ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <Activity size={11} />
                              )}
                              测试
                            </button>
                          </div>
                        </div>

                        <div className="telo-kb-slot-fields">
                          <div>
                            <label className="field-label">服务商名称</label>
                            <input
                              className="field-input sm"
                              placeholder={rec?.provider || '例如：SiliconFlow / OpenAI'}
                              value={draft.providerName}
                              onChange={(e) =>
                                setKbSlotDrafts((prev) => ({
                                  ...prev,
                                  [item.slot]: { ...prev[item.slot], providerName: e.target.value }
                                }))
                              }
                            />
                          </div>
                          <div>
                            <label className="field-label">模型名称</label>
                            <input
                              className="field-input sm"
                              placeholder={rec?.model || '输入模型 ID'}
                              value={draft.model}
                              onChange={(e) =>
                                setKbSlotDrafts((prev) => ({
                                  ...prev,
                                  [item.slot]: { ...prev[item.slot], model: e.target.value }
                                }))
                              }
                            />
                          </div>
                          <div>
                            <label className="field-label">接口地址（Base URL）</label>
                            <input
                              className="field-input sm"
                              placeholder={rec?.baseUrl || 'https://api.siliconflow.cn/v1'}
                              value={draft.baseUrl}
                              onChange={(e) =>
                                setKbSlotDrafts((prev) => ({
                                  ...prev,
                                  [item.slot]: { ...prev[item.slot], baseUrl: e.target.value }
                                }))
                              }
                            />
                          </div>
                          <div>
                            <label className="field-label">API Key（加密保存）</label>
                            <div style={{ position: 'relative' }}>
                              <input
                                className="field-input sm"
                                style={{ paddingRight: 32 }}
                                type={showSlotKey[item.slot] ? 'text' : 'password'}
                                placeholder={
                                  savedSlot?.hasApiKey
                                    ? '已加密保存，留空保持不变'
                                    : '粘贴你的 API Key'
                                }
                                value={draft.apiKey}
                                onChange={(e) =>
                                  setKbSlotDrafts((prev) => ({
                                    ...prev,
                                    [item.slot]: {
                                      ...prev[item.slot],
                                      apiKey: e.target.value,
                                      enabled: true
                                    }
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="icon-btn"
                                style={{
                                  position: 'absolute',
                                  right: 3,
                                  top: '50%',
                                  transform: 'translateY(-50%)',
                                  width: 24,
                                  height: 24
                                }}
                                onClick={() =>
                                  setShowSlotKey((prev) => ({
                                    ...prev,
                                    [item.slot]: !prev[item.slot]
                                  }))
                                }
                                aria-label="切换密钥可见性"
                              >
                                {showSlotKey[item.slot] ? <EyeOff size={13} /> : <Eye size={13} />}
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="telo-row-between" style={{ marginTop: 8, justifyContent: 'flex-end' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                              <input
                                type="checkbox"
                                checked={draft.enabled}
                                onChange={(e) =>
                                  setKbSlotDrafts((prev) => ({
                                    ...prev,
                                    [item.slot]: { ...prev[item.slot], enabled: e.target.checked }
                                  }))
                                }
                              />
                              启用
                            </label>
                            <button
                              type="button"
                              className="btn xs primary"
                              disabled={savingSlot === item.slot}
                              onClick={() => void handleSaveKbModelSlot(item.slot)}
                            >
                              {savingSlot === item.slot && <Loader2 size={11} className="spin" />}
                              保存模型
                            </button>
                          </div>
                        </div>

                        {testRes && (
                          <div
                            className={`provider-test-msg ${testRes.ok ? 'ok' : 'fail'}`}
                            style={{ marginTop: 8 }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              {testRes.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                              {testRes.message}
                            </span>
                            {testRes.latencyMs > 0 && (
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                {testRes.latencyMs} ms
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="settings-card-title">本地文档解析服务状态</span>
                    {loadingEngine ? (
                      <Loader2 size={13} className="spin" color="var(--brand)" />
                    ) : localEngine?.mode === 'weknora' ? (
                      <span className="badge success">
                        <CheckCircle2 size={11} />
                        已连接文档解析引擎
                      </span>
                    ) : localEngine?.externalReachable ? (
                      <span className="badge warning">端口在线 · 待填密钥</span>
                    ) : (
                      <span className="badge">内建检索</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={testingEngine || savingEngine}
                    onClick={() => void handleTestKbEngine()}
                  >
                    {testingEngine ? (
                      <Loader2 size={13} className="spin" />
                    ) : (
                      <Activity size={13} />
                    )}
                    检测连接
                  </button>
                </div>

                <div className="settings-row" style={{ borderTop: 'none', paddingTop: 2 }}>
                  <div className="settings-row-info">
                    <div className="settings-row-sub">
                      {sanitizeEngineDisplayText(localEngine?.statusText) ||
                        '当前使用内建检索；填入本机解析服务密钥后启用深度解析。'}
                    </div>
                  </div>
                </div>

                {engineTestResult && (
                  <div className={`provider-test-msg ${engineTestResult.ok ? 'ok' : 'fail'}`}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {engineTestResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                      {engineTestResult.message ||
                        (engineTestResult.ok
                          ? '文档解析引擎连接正常'
                          : '无法连接到文档解析服务，请确认地址与密钥')}
                    </span>
                    {engineTestResult.latencyMs > 0 && (
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                        {engineTestResult.latencyMs} ms
                      </span>
                    )}
                  </div>
                )}
              </div>

              <form className="provider-card" onSubmit={handleSaveKbEngine}>
                <div className="settings-card-head">
                  <span className="settings-card-title">文档解析引擎连接配置</span>
                  {localEngine?.hasApiKey ? (
                    <span className="badge success">
                      接口密钥已加密保存 ({localEngine.apiKeyMasked})
                    </span>
                  ) : (
                    <span className="badge">未配置密钥</span>
                  )}
                </div>

                <div>
                  <label className="field-label" htmlFor="kb-engine-url">
                    本地文档解析服务地址
                  </label>
                  <input
                    id="kb-engine-url"
                    className="field-input"
                    placeholder="http://127.0.0.1:8080"
                    value={engineUrlDraft}
                    onChange={(e) => setEngineUrlDraft(e.target.value)}
                    disabled={savingEngine}
                  />
                </div>

                <div>
                  <label className="field-label" htmlFor="kb-engine-key">
                    接口密钥（服务端加密保存）
                  </label>
                  <div style={{ position: 'relative' }}>
                    <input
                      id="kb-engine-key"
                      className="field-input"
                      style={{ paddingRight: 36 }}
                      type={showEngineKey ? 'text' : 'password'}
                      placeholder={
                        localEngine?.hasApiKey
                          ? '留空则保持当前已加密保存的密钥不变'
                          : '请输入文档解析服务接口密钥（选填）'
                      }
                      value={engineKeyDraft}
                      onChange={(e) => setEngineKeyDraft(e.target.value)}
                      disabled={savingEngine}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      style={{
                        position: 'absolute',
                        right: 4,
                        top: '50%',
                        transform: 'translateY(-50%)'
                      }}
                      onClick={() => setShowEngineKey((v) => !v)}
                      aria-label={showEngineKey ? '隐藏密钥' : '显示密钥'}
                    >
                      {showEngineKey ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                    paddingTop: 2
                  }}
                >
                  <span style={{ fontSize: 11.8, color: 'var(--ds-text-muted)' }}>
                    仅治理与检索在 Telo 空间内新建的知识库，不会访问外部私人库。
                  </span>
                  <button type="submit" className="btn primary sm" disabled={savingEngine}>
                    {savingEngine && <Loader2 size={13} className="spin" />}
                    保存配置
                  </button>
                </div>
              </form>
            </>
          )}

          {tab === 'instructions' && (
            <>
              <div className="settings-page-head">
                <h2>全局指令与记忆</h2>
              </div>

              <div className="settings-card">
                <div className="settings-card-head">
                  <div className="settings-card-title">全局系统指令</div>
                </div>
                <textarea
                  className="field-textarea"
                  style={{ minHeight: 152 }}
                  placeholder="例如：我是计算机学院教师，回复请使用简洁学术中文，优先给出结构化提纲和可直接落地的教学示例。"
                  value={instructionsDraft}
                  onChange={(e) => setInstructionsDraft(e.target.value)}
                  disabled={savingInstructions || resettingInstructions}
                />
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {confirmResetInst ? (
                      <>
                        <button
                          type="button"
                          className="btn sm danger"
                          disabled={resettingInstructions}
                          onClick={() => void handleResetInstructions()}
                        >
                          {resettingInstructions && <Loader2 size={12} className="spin" />}
                          确认恢复默认指令
                        </button>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={resettingInstructions}
                          onClick={() => setConfirmResetInst(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={savingInstructions || resettingInstructions}
                        onClick={() => setConfirmResetInst(true)}
                      >
                        <RotateCcw size={13} />
                        恢复默认指令
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={
                      savingInstructions ||
                      resettingInstructions ||
                      instructionsDraft === settings.globalInstructions
                    }
                    onClick={() => void handleSaveInstructions()}
                  >
                    {savingInstructions && <Loader2 size={13} className="spin" />}
                    保存全局指令
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'memory' && (() => {
            const globalWikiMemories = wikiPages.filter((w) => !w.botId);
            const q = memorySearch.trim().toLowerCase();
            const stripLegacyAtt = (txt: string) =>
              (txt || '')
                .replace(/<!--TELO_ATT:[\s\S]*?-->\r?\n?/g, '')
                .replace(/<!--TELO_ATT:[\s\S]*$/g, '')
                .trim();
            const parseMemoryDetail = (rawContent: string): Array<{ kind: 'heading' | 'item'; text: string }> => {
              const rawOut: Array<{ kind: 'heading' | 'item'; text: string }> = [];
              for (const rawLine of (rawContent || '').split(/\r?\n/)) {
                const trimmed = rawLine.trim();
                if (!trimmed) continue;
                if (/^#+\s*/.test(trimmed)) {
                  const h = trimmed.replace(/^#+\s*/, '').trim();
                  if (h) rawOut.push({ kind: 'heading', text: h });
                  continue;
                }
                const cleaned = stripLegacyAtt(trimmed.replace(/^[-*•]\s*/, '').replace(/[*`]+/g, ''));
                if (cleaned && cleaned.length >= 2) {
                  rawOut.push({ kind: 'item', text: cleaned });
                }
              }
              return rawOut.filter(
                (entry, idx) => entry.kind === 'item' || rawOut[idx + 1]?.kind === 'item'
              );
            };
            const buildCleanSummary = (summary: string, content: string): string => {
              const s = stripLegacyAtt((summary || '').replace(/[#>*`]+/g, '')).trim();
              if (s && !/^(?:核心事实与口径|最近沉淀备注)$/u.test(s)) {
                return s.slice(0, 180);
              }
              const items = parseMemoryDetail(content)
                .filter((x) => x.kind === 'item')
                .map((x) => x.text);
              if (items.length > 0) {
                return items.slice(0, 2).join('；').slice(0, 180);
              }
              return '点击查看详情';
            };
            type UnifiedMemRow =
              | {
                  kind: 'explicit';
                  id: string;
                  title: string;
                  body: string;
                  detailLines: Array<{ kind: 'heading' | 'item'; text: string }>;
                  updatedAt: string;
                  raw: MemoryItemDTO;
                }
              | {
                  kind: 'distilled';
                  id: string;
                  title: string;
                  body: string;
                  detailLines: Array<{ kind: 'heading' | 'item'; text: string }>;
                  tags: string[];
                  updatedAt: string;
                  raw: WikiPageDTO;
                };
            const combinedRows: UnifiedMemRow[] = [
              ...explicitMemories.map((m) => ({
                kind: 'explicit' as const,
                id: m.id,
                title: '',
                body: stripLegacyAtt(m.content),
                detailLines: parseMemoryDetail(m.content),
                updatedAt: m.updatedAt || m.createdAt,
                raw: m
              })),
              ...globalWikiMemories.map((w) => ({
                kind: 'distilled' as const,
                id: w.id,
                title: w.title,
                body: buildCleanSummary(w.summary || '', w.content || ''),
                detailLines: parseMemoryDetail(w.content || ''),
                tags: w.tags || [],
                updatedAt: w.updatedAt || w.createdAt,
                raw: w
              }))
            ].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

            const filteredRows = q
              ? combinedRows.filter(
                  (r) =>
                    r.title.toLowerCase().includes(q) ||
                    r.body.toLowerCase().includes(q) ||
                    r.detailLines.some((d) => d.text.toLowerCase().includes(q)) ||
                    (r.kind === 'distilled' && r.tags.some((t) => t.toLowerCase().includes(q)))
                )
              : combinedRows;

            return (
              <>
                <div className="settings-page-head">
                  <h2>个人记忆</h2>
                </div>

                <div className="memory-panel-surface">
                  {/* Card 1: Minimal Switch Header */}
                  <div className="memory-card-white">
                    <div className="memory-head-row">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span className="memory-brain-icon">
                          <Brain size={18} />
                        </span>
                        <div>
                          <div style={{ fontSize: 14.5, fontWeight: 620, color: 'var(--ds-text-primary)' }}>
                            启用个人记忆
                          </div>
                          <div style={{ fontSize: 12.2, color: 'var(--ds-text-muted)', marginTop: 2 }}>
                            当前共 {combinedRows.length} 条记忆 · 仅你本人可见，按当前话题相关性自动匹配
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`switch blue ${settings.memoryEnabled ? 'on' : ''}`}
                        role="switch"
                        aria-checked={settings.memoryEnabled}
                        aria-label="开启或关闭个人记忆"
                        onClick={() =>
                          void onUpdateSettings({ memoryEnabled: !settings.memoryEnabled })
                        }
                      />
                    </div>
                  </div>

                  {/* Optional Pending Conflicts Card (only visible when real conflicts exist) */}
                  {pendingConflicts.length > 0 && (
                    <div className="memory-card-white" style={{ borderColor: 'var(--brand-border)' }}>
                      <div className="settings-card-head">
                        <span className="settings-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <AlertTriangle size={14} color="var(--brand-text)" />
                          待确认的口径变化 ({pendingConflicts.length})
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {pendingConflicts.map((c) => {
                          const busy = resolvingConflictId === c.id;
                          return (
                            <div key={c.id} className="memory-item-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                              <div style={{ fontSize: 12.8, fontWeight: 600, color: 'var(--ds-text-primary)' }}>
                                {c.pageTitle} · {c.fieldLabel}
                              </div>
                              <div style={{ fontSize: 12.2, color: 'var(--ds-text-secondary)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                                <span>原记录：{c.oldValue}</span>
                                <span style={{ color: 'var(--brand-text)', fontWeight: 550 }}>新提及：{c.suggestedValue}</span>
                              </div>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="btn xs primary"
                                  disabled={busy}
                                  onClick={() => void handleResolveMemoryConflict(c, 'replace')}
                                >
                                  采用新值
                                </button>
                                <button
                                  type="button"
                                  className="btn xs"
                                  disabled={busy}
                                  onClick={() => void handleResolveMemoryConflict(c, 'keep')}
                                >
                                  保留原值
                                </button>
                                <button
                                  type="button"
                                  className="btn xs ghost"
                                  disabled={busy}
                                  onClick={() => void handleResolveMemoryConflict(c, 'outdated')}
                                >
                                  旧版已过时
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Card 2: Unified Minimalist List with Search, Add, Single Delete & Clear All */}
                  <div
                    className="memory-card-white"
                    style={{ opacity: settings.memoryEnabled ? 1 : 0.55 }}
                  >
                    <div className="settings-card-head" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 160 }}>
                        <Search
                          size={13}
                          style={{
                            position: 'absolute',
                            left: 10,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            color: 'var(--ds-text-faint)'
                          }}
                        />
                        <input
                          type="text"
                          className="field-input"
                          style={{ paddingLeft: 30, height: 32, fontSize: 12.5 }}
                          placeholder="搜索个人记忆..."
                          value={memorySearch}
                          onChange={(e) => setMemorySearch(e.target.value)}
                        />
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {!addingMemory && (
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() => setAddingMemory(true)}
                          >
                            <Plus size={13} />
                            添加记忆
                          </button>
                        )}
                        {combinedRows.length > 0 && (
                          confirmClearAllMemories ? (
                            <>
                              <button
                                type="button"
                                className="btn sm danger"
                                disabled={clearingAllMemories}
                                onClick={() => void handleClearAllMemories()}
                              >
                                {clearingAllMemories && <Loader2 size={12} className="spin" />}
                                确认清空
                              </button>
                              <button
                                type="button"
                                className="btn sm"
                                disabled={clearingAllMemories}
                                onClick={() => setConfirmClearAllMemories(false)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => setConfirmClearAllMemories(true)}
                            >
                              <Trash2 size={13} />
                              清空全部
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {addingMemory && (
                      <form className="memory-add-form" onSubmit={handleCreateMemory} style={{ marginBottom: 10 }}>
                        <textarea
                          className="field-textarea"
                          style={{ minHeight: 68 }}
                          placeholder="输入希望 Telo 长期记住的内容，例如：我主讲《人工智能技术应用》，偏好先给结论再用分点列出依据…"
                          value={newMemoryText}
                          onChange={(e) => setNewMemoryText(e.target.value)}
                          autoFocus
                          disabled={savingMemory}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button
                            type="button"
                            className="btn xs"
                            disabled={savingMemory}
                            onClick={() => {
                              setAddingMemory(false);
                              setNewMemoryText('');
                            }}
                          >
                            取消
                          </button>
                          <button
                            type="submit"
                            className="btn xs primary"
                            disabled={savingMemory || !newMemoryText.trim()}
                          >
                            {savingMemory && <Loader2 size={11} className="spin" />}
                            保存记忆
                          </button>
                        </div>
                      </form>
                    )}

                    {loadingMemories && combinedRows.length === 0 ? (
                      <div style={{ padding: '26px 12px', textAlign: 'center', color: 'var(--ds-text-muted)', fontSize: 12.6 }}>
                        <Loader2 size={16} className="spin" color="var(--brand)" style={{ marginBottom: 6 }} />
                        <div>正在加载个人记忆...</div>
                      </div>
                    ) : filteredRows.length === 0 ? (
                      <div style={{ padding: '28px 14px', textAlign: 'center', color: 'var(--ds-text-muted)' }}>
                        <BookMarked size={20} style={{ opacity: 0.6, marginBottom: 6 }} />
                        <div style={{ fontSize: 13, fontWeight: 560, color: 'var(--ds-text-primary)' }}>
                          {q ? `没有找到包含「${memorySearch}」的记忆` : '还没有个人记忆'}
                        </div>
                        <div style={{ fontSize: 12.2, marginTop: 4 }}>
                          {q
                            ? '试试换个关键词，或清空搜索查看全部记忆。'
                            : '点击右上角「添加记忆」，或在对话里直接说“记住我主讲某某课程”即可自动沉淀。'}
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {filteredRows.map((row) => {
                          const rowKey = `${row.kind}-${row.id}`;
                          const itemLines = row.detailLines.filter((d) => d.kind === 'item');
                          const isExpandable =
                            row.kind === 'distilled'
                              ? itemLines.length > 0
                              : row.body.length > 120 || row.body.includes('\n');
                          const isExpanded = isExpandable && expandedMemoryId === rowKey;
                          return (
                            <div
                              key={rowKey}
                              className={`memory-item-row ${isExpandable ? 'is-expandable' : ''}`}
                              onClick={() => {
                                if (!isExpandable) return;
                                setExpandedMemoryId((cur) => (cur === rowKey ? null : rowKey));
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                {row.title && (
                                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-primary)', marginBottom: 2 }}>
                                    {row.title}
                                  </div>
                                )}
                                {!isExpanded ? (
                                  <div
                                    style={{
                                      color: row.title ? 'var(--ds-text-secondary)' : 'var(--ds-text-primary)',
                                      whiteSpace: 'pre-wrap',
                                      fontSize: 12.8,
                                      lineHeight: 1.55,
                                      display: '-webkit-box',
                                      WebkitLineClamp: 3,
                                      WebkitBoxOrient: 'vertical',
                                      overflow: 'hidden'
                                    }}
                                  >
                                    {row.body}
                                  </div>
                                ) : (
                                  <div className="memory-item-detail">
                                    {row.detailLines.length > 0 ? (
                                      row.detailLines.map((line, idx) =>
                                        line.kind === 'heading' ? (
                                          <div key={idx} className="memory-item-detail-sec">
                                            {line.text}
                                          </div>
                                        ) : (
                                          <div key={idx} className="memory-item-detail-line">
                                            • {line.text}
                                          </div>
                                        )
                                      )
                                    ) : (
                                      <div className="memory-item-detail-line">{row.body}</div>
                                    )}
                                  </div>
                                )}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 11.2, color: 'var(--ds-text-faint)', flexWrap: 'wrap' }}>
                                  <span className="badge" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                                    {row.kind === 'explicit' ? '手动添加' : '自动提取'}
                                  </span>
                                  <span>{formatRelativeTime(row.updatedAt) || '刚刚'}</span>
                                  {isExpandable && (
                                    <span className="memory-expand-hint">
                                      {isExpanded ? (
                                        <>
                                          收起 <ChevronUp size={12} />
                                        </>
                                      ) : (
                                        <>
                                          查看详情 <ChevronDown size={12} />
                                        </>
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="icon-btn danger"
                                style={{ width: 26, height: 26, flexShrink: 0 }}
                                disabled={deletingMemoryId === row.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void (row.kind === 'explicit'
                                    ? handleDeleteMemory(row.raw)
                                    : handleDeleteWikiMemory(row.raw));
                                }}
                                title="删除这条记忆"
                                aria-label="删除这条记忆"
                              >
                                {deletingMemoryId === row.id ? (
                                  <Loader2 size={12} className="spin" />
                                ) : (
                                  <Trash2 size={13} />
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </>
            );
          })()}

          {tab === 'skills' && (
            <>
              <div className="settings-page-head">
                <h2>技能</h2>
              </div>
              <SettingsSkillsPanel onNotify={onNotify} onChanged={onSkillsOrPluginsChanged} />
            </>
          )}

          {tab === 'connectors' && (
            <>
              <div className="settings-page-head">
                <h2>连接器</h2>
              </div>
              <SettingsConnectorsPanel onNotify={onNotify} onChanged={onSkillsOrPluginsChanged} />
            </>
          )}

          {tab === 'im' && (
            <>
              <div className="settings-page-head">
                <h2>IM 通信</h2>
              </div>
              <SettingsImPanel
                projects={projects}
                experts={experts}
                knowledgeBases={knowledgeBases}
                providers={providers}
                defaultModel={settings.defaultModel}
                onNotify={onNotify}
              />
            </>
          )}

          {tab === 'about' && (
            <>
              <div className="settings-page-head">
                <h2>应用与更新</h2>
              </div>

              <div className="about-hero">
                <TeloLogo size={52} motion="interactive" follow="local" seed="about-hero" />
                <div style={{ fontSize: 17, fontWeight: 650 }}>Telo</div>
                <span className="badge brand">
                  版本{' '}
                  {desktopInfo?.version
                    ? `v${desktopInfo.version.replace(/^v/i, '')}`
                    : health?.version
                      ? `v${health.version.replace(/^v/i, '')}`
                      : 'v0.18.2'}
                </span>
              </div>

              {/* 版本与更新 */}
              {desktopMode && (
                <div className="settings-card">
                  <div className="settings-card-title">版本与更新</div>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">
                        当前桌面端版本：v{desktopInfo?.version || '0.18.2'}
                      </div>
                      {updateState &&
                        updateState.status !== 'idle' &&
                        updateState.status !== 'up-to-date' &&
                        updateState.message && (
                          <div className="storage-path-sub">{updateState.message}</div>
                        )}
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {updateState?.status === 'available' ? (
                        <button
                          type="button"
                          className="btn primary sm"
                          onClick={async () => {
                            const next = await downloadDesktopUpdate();
                            if (next?.status === 'error') {
                              onNotify(next.error || '下载更新失败', 'error');
                            }
                          }}
                        >
                          <Download size={13} />
                          下载 v{updateState.latestVersion}
                        </button>
                      ) : updateState?.status === 'downloaded' ? (
                        <>
                          <button
                            type="button"
                            className="btn primary sm"
                            onClick={async () => {
                              const res = await installDesktopUpdate(true);
                              if (!res.ok) {
                                onNotify(res.error || '启动原地升级失败', 'error');
                              } else {
                                onNotify('正在退出并原地升级，完成后将自动重启 Telo…');
                              }
                            }}
                          >
                            立即重启并升级
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            onClick={async () => {
                              const res = await installDesktopUpdate(false);
                              if (!res.ok) onNotify(res.error || '启动安装向导失败', 'error');
                            }}
                          >
                            手动安装
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={
                            updateState?.status === 'checking' ||
                            updateState?.status === 'downloading' ||
                            updateState?.status === 'installing'
                          }
                          onClick={async () => {
                            const next = await checkDesktopUpdates();
                            if (!next) return;
                            if (next.status === 'available') {
                              onNotify(`发现新版本 Telo v${next.latestVersion}`);
                            } else if (next.status === 'up-to-date') {
                              onNotify(next.message || '当前已是最新版本');
                            } else if (next.status === 'error') {
                              onNotify(next.error || '检查更新失败', 'error');
                            }
                          }}
                        >
                          {updateState?.status === 'checking' ||
                          updateState?.status === 'downloading' ? (
                            <Loader2 size={13} className="spin" />
                          ) : (
                            <RefreshCw size={13} />
                          )}
                          检查更新
                        </button>
                      )}
                    </div>
                  </div>

                  {updateState?.status === 'downloading' && (
                    <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                      <div className="telo-update-progress-track">
                        <div
                          className="telo-update-progress-bar"
                          style={{ width: `${Math.max(4, updateState.progressPercent || 0)}%` }}
                        />
                      </div>
                      <div className="storage-path-sub">
                        已完成 {updateState.progressPercent}%（
                        {(updateState.downloadedBytes / (1024 * 1024)).toFixed(1)} MB /{' '}
                        {updateState.sizeBytes > 0
                          ? `${(updateState.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                          : '计算中'}
                        ）
                      </div>
                    </div>
                  )}

                  {(updateState?.status === 'available' || updateState?.status === 'downloaded') &&
                    updateState.notes.length > 0 && (
                      <div className="telo-update-notes">
                        <div className="telo-update-notes-title">
                          v{updateState.latestVersion} 更新内容：
                        </div>
                        <ul>
                          {updateState.notes.map((line, i) => (
                            <li key={i}>{line}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">启动时自动检查更新</div>
                    </div>
                    <button
                      type="button"
                      className={`switch ${updateConfig?.autoCheckUpdates !== false ? 'on' : ''}`}
                      role="switch"
                      aria-checked={updateConfig?.autoCheckUpdates !== false}
                      aria-label="启动时自动检查更新"
                      onClick={async () => {
                        const nextVal = !(updateConfig?.autoCheckUpdates !== false);
                        const res = await setDesktopUpdateConfig({ autoCheckUpdates: nextVal });
                        if (res.ok && res.config) {
                          setUpdateConfig(res.config);
                          onNotify(nextVal ? '已开启启动自动检查更新' : '已关闭启动自动检查更新');
                        }
                      }}
                    />
                  </div>

                  <div className="settings-row" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
                    <div className="settings-row-info">
                      <div className="settings-row-label">更新源地址（默认 GitHub Releases，支持改校内镜像或本机/局域网目录）</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, width: '100%' }}>
                      <input
                        className="field-input"
                        value={updateSourceDraft}
                        onChange={(e) => setUpdateSourceDraft(e.target.value)}
                        placeholder={updateConfig?.defaultUpdateSource || '留空使用官方 GitHub Releases，或填 https://... / 本机目录'}
                        disabled={savingUpdateCfg}
                      />
                      <button
                        type="button"
                        className="btn sm"
                        style={{ flexShrink: 0 }}
                        disabled={savingUpdateCfg}
                        onClick={async () => {
                          const draft = updateSourceDraft.trim();
                          const initialDir = draft && !/^https?:\/\//i.test(draft) ? draft : undefined;
                          const picked = await pickNativeFolder(initialDir);
                          if (picked) setUpdateSourceDraft(picked);
                        }}
                      >
                        <FolderOpen size={13} />
                        选目录
                      </button>
                      <button
                        type="button"
                        className="btn primary sm"
                        style={{ flexShrink: 0 }}
                        disabled={savingUpdateCfg}
                        onClick={async () => {
                          setSavingUpdateCfg(true);
                          try {
                            const res = await setDesktopUpdateConfig({
                              updateSource: updateSourceDraft.trim()
                            });
                            if (!res.ok) {
                              onNotify(res.error || '保存更新源失败', 'error');
                            } else if (res.config) {
                              setUpdateConfig(res.config);
                              setUpdateSourceDraft(res.config.updateSource);
                              onNotify('已保存更新源配置');
                            }
                          } finally {
                            setSavingUpdateCfg(false);
                          }
                        }}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 存储（仅管理员可见） */}
              {isAdmin && (
                <div className="settings-card">
                  <div className="settings-card-title">存储</div>
                  {desktopMode && (
                    <>
                      <div className="settings-row">
                        <div className="settings-row-info">
                          <div className="settings-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <span>数据保存路径</span>
                            <span
                              className="help-tip"
                              title="Telo 会话数据库、项目文件与知识库索引的本地存储目录"
                            >
                              <HelpCircle size={13} />
                            </span>
                          </div>
                          <div className="storage-path-sub">
                            {storageInfo?.configuredDataDir || '加载中...'}
                            {storageInfo?.pendingRestart && (
                              <span className="badge brand" style={{ marginLeft: 6 }}>
                                重启生效
                              </span>
                            )}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => void openDesktopDataDir()}
                          >
                            打开目录
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => {
                              setStoragePathDraft(storageInfo?.configuredDataDir || '');
                              setEditingStoragePath((v) => !v);
                            }}
                          >
                            更改路径...
                          </button>
                        </div>
                      </div>

                      {editingStoragePath && (
                        <form className="storage-edit-bar" onSubmit={handleSaveStoragePath}>
                          <input
                            className="field-input"
                            value={storagePathDraft}
                            onChange={(e) => setStoragePathDraft(e.target.value)}
                            placeholder="输入新的绝对目录路径，例如 D:\\TeloData"
                            disabled={savingStoragePath}
                            autoFocus
                          />
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => setEditingStoragePath(false)}
                            disabled={savingStoragePath}
                          >
                            取消
                          </button>
                          <button type="submit" className="btn primary sm" disabled={savingStoragePath}>
                            {savingStoragePath && <Loader2 size={12} className="spin" />}
                            保存
                          </button>
                        </form>
                      )}
                    </>
                  )}

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span>可清理缓存</span>
                        <span
                          className="help-tip"
                          title="清理临时解析缓存与中间产物，不影响会话记录与项目原文件"
                        >
                          <HelpCircle size={13} />
                        </span>
                      </div>
                      <div className="storage-path-sub">
                        {storageInfo ? formatMiB(storageInfo.cacheBytes) : '0.0 MiB'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={clearingCache}
                      onClick={() => void handleClearCache()}
                    >
                      {clearingCache && <Loader2 size={12} className="spin" />}
                      清理缓存...
                    </button>
                  </div>
                </div>
              )}

              {/* 电源与后台托盘 */}
              <div className="settings-card">
                <div className="settings-card-title">电源与托盘</div>
                {desktopMode && (
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span>关闭窗口时缩进系统托盘</span>
                        <span
                          className="help-tip"
                          title="点右上角关闭键时缩进托盘继续跑完后台长任务，并在完工或需要确认时弹出系统通知；右键托盘图标可彻底退出"
                        >
                          <HelpCircle size={13} />
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`switch ${settings.desktopCloseToTray !== false ? 'on' : ''}`}
                      role="switch"
                      aria-checked={settings.desktopCloseToTray !== false}
                      aria-label="关闭窗口时缩进系统托盘"
                      onClick={() => {
                        const nextVal = settings.desktopCloseToTray === false;
                        void onUpdateSettings({ desktopCloseToTray: nextVal });
                      }}
                    />
                  </div>
                )}
                {desktopMode && (
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span>保持电脑唤醒</span>
                        <span
                          className="help-tip"
                          title="长任务或定时执行期间尽量保持系统活跃，防止中途休眠中断"
                        >
                          <HelpCircle size={13} />
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`switch ${settings.keepAwake ? 'on' : ''}`}
                      role="switch"
                      aria-checked={Boolean(settings.keepAwake)}
                      aria-label="保持电脑唤醒"
                      onClick={() => void onUpdateSettings({ keepAwake: !settings.keepAwake })}
                    />
                  </div>
                )}

                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span>阻止屏幕休眠</span>
                      <span
                        className="help-tip"
                        title="前台使用工作台时请求浏览器屏幕常亮锁，避免演示或长流式生成熄屏"
                      >
                        <HelpCircle size={13} />
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${settings.preventScreenSleep ? 'on' : ''}`}
                    role="switch"
                    aria-checked={Boolean(settings.preventScreenSleep)}
                    aria-label="阻止屏幕休眠"
                    onClick={() =>
                      void onUpdateSettings({ preventScreenSleep: !settings.preventScreenSleep })
                    }
                  />
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-title">快捷键参考</div>
                <div className="settings-row">
                  <span className="settings-row-label">折叠 / 展开左侧栏</span>
                  <span className="kbd-pill">Ctrl + B</span>
                </div>
                <div className="settings-row">
                  <span className="settings-row-label">全局搜索会话与项目</span>
                  <span className="kbd-pill">Ctrl + K</span>
                </div>
                <div className="settings-row">
                  <span className="settings-row-label">开关右侧文件管理器</span>
                  <span className="kbd-pill">Ctrl + \</span>
                </div>
                <div className="settings-row">
                  <span className="settings-row-label">发送消息 / 换行</span>
                  <span className="kbd-pill">Enter / Shift + Enter</span>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
