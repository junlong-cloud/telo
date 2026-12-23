import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ImportMcpJsonSkippedItemDTO,
  McpConnectorAuthType,
  McpConnectorDTO,
  McpConnectorPresetCategory,
  McpConnectorPresetDTO
} from '@teachcub/shared';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlink,
  Wrench,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { isDesktopApp, openDesktopBrowserExtDir } from '../utils/desktop';
import { formatRelativeTime } from '../utils/format';

interface SettingsConnectorsPanelProps {
  onNotify: (msg: string, type?: 'info' | 'error') => void;
  onChanged?: () => void | Promise<void>;
}

type PresetCategoryFilter = '全部' | McpConnectorPresetCategory;

const PRESET_CATEGORY_TABS: PresetCategoryFilter[] = [
  '全部',
  '联网与搜索',
  '学术与知识',
  '办公与协同',
  '绘图与工具'
];

const CONNECTOR_CATEGORIES = [
  '联网与搜索',
  '学术与知识',
  '办公与协同',
  '绘图与工具',
  '通用工具'
] as const;

const AUTH_TYPE_OPTIONS: Array<{ value: McpConnectorAuthType; label: string }> = [
  { value: 'none', label: '无需鉴权' },
  { value: 'bearer', label: 'Bearer 令牌' },
  { value: 'api_key_header', label: 'API Key 请求头' },
  { value: 'custom_headers', label: '自定义请求头' }
];

interface ConnectorVisual {
  glyph: string;
  bg: string;
  fg: string;
  darkBg: string;
  darkFg: string;
}

const PRESET_VISUALS: Record<string, ConnectorVisual> = {
  'bocha-search': { glyph: '博', bg: '#E8F3FF', fg: '#1D4ED8', darkBg: 'rgba(59, 130, 246, 0.18)', darkFg: '#93C5FD' },
  'tavily-search': { glyph: 'T', bg: '#ECFDF5', fg: '#047857', darkBg: 'rgba(16, 185, 129, 0.18)', darkFg: '#6EE7B7' },
  'exa-search': { glyph: 'E', bg: '#EEF2FF', fg: '#4338CA', darkBg: 'rgba(129, 140, 248, 0.2)', darkFg: '#C7D2FE' },
  'arxiv-papers': { glyph: 'Ax', bg: '#FEF2F2', fg: '#B91C1C', darkBg: 'rgba(248, 113, 113, 0.18)', darkFg: '#FCA5A5' },
  'semantic-scholar': { glyph: 'S2', bg: '#EFF6FF', fg: '#1E40AF', darkBg: 'rgba(96, 165, 250, 0.18)', darkFg: '#BFDBFE' },
  'feishu-workspace': { glyph: '飞', bg: '#E6F9F5', fg: '#0F766E', darkBg: 'rgba(45, 212, 191, 0.18)', darkFg: '#5EEAD4' },
  'notion-workspace': { glyph: 'N', bg: '#F3F2EE', fg: '#1C1917', darkBg: 'rgba(231, 229, 228, 0.14)', darkFg: '#E7E5E4' },
  'amap-maps': { glyph: '高', bg: '#E0F2FE', fg: '#0369A1', darkBg: 'rgba(56, 189, 248, 0.18)', darkFg: '#7DD3FC' },
  'mermaid-diagram': { glyph: 'M', bg: '#FCE7F3', fg: '#BE185D', darkBg: 'rgba(244, 114, 182, 0.18)', darkFg: '#F9A8D4' },
  'github-search': { glyph: 'GH', bg: '#F1F5F9', fg: '#0F172A', darkBg: 'rgba(203, 213, 225, 0.16)', darkFg: '#E2E8F0' }
};

function getConnectorVisual(presetId: string, name: string): ConnectorVisual {
  if (presetId && PRESET_VISUALS[presetId]) {
    return PRESET_VISUALS[presetId]!;
  }
  const ch = (name || 'M').trim().slice(0, 1).toUpperCase();
  return {
    glyph: ch || 'M',
    bg: '#FEF4D1',
    fg: '#8C6106',
    darkBg: 'rgba(245, 199, 66, 0.18)',
    darkFg: '#F5C742'
  };
}

function formatEndpointHost(url: string): string {
  try {
    const u = new URL(url);
    const pathPart = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return `${u.host}${pathPart}`;
  } catch {
    return url;
  }
}

interface HeaderDraftRow {
  id: string;
  key: string;
  value: string;
}

type ModalMode =
  | null
  | { kind: 'preset'; preset: McpConnectorPresetDTO }
  | { kind: 'custom'; tab: 'manual' | 'json' }
  | { kind: 'edit'; connector: McpConnectorDTO };

const SAMPLE_MCP_JSON = `{
  "mcpServers": {
    "tavily-search": {
      "url": "https://mcp.tavily.com/mcp/",
      "headers": {
        "Authorization": "Bearer tvly-your-api-key"
      }
    }
  }
}`;

export const SettingsConnectorsPanel: React.FC<SettingsConnectorsPanelProps> = ({
  onNotify,
  onChanged
}) => {
  const [presets, setPresets] = useState<McpConnectorPresetDTO[]>([]);
  const [connectors, setConnectors] = useState<McpConnectorDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const desktopMode = isDesktopApp();
  const [extStatus, setExtStatus] = useState<{
    enabled: boolean;
    paired: boolean;
    connected: boolean;
    clientName: string | null;
    pairedAt: string | null;
    activeTabId: number | null;
    tabs: Array<{ tabId: number; url: string; title: string; authorizedAt: string }>;
    extensionDir: string;
    pendingCodeExpiresAt: string | null;
  } | null>(null);
  const [extPairCode, setExtPairCode] = useState<string | null>(null);
  const [extBusy, setExtBusy] = useState(false);

  const loadBrowserExtStatus = useCallback(async () => {
    if (!desktopMode) return;
    try {
      const res = await api.getBrowserExtensionStatus();
      setExtStatus(res.extension);
    } catch {
      // Ignore if running against remote web server
    }
  }, [desktopMode]);

  useEffect(() => {
    if (!desktopMode) return;
    void loadBrowserExtStatus();
    const timer = window.setInterval(() => void loadBrowserExtStatus(), 6000);
    return () => window.clearInterval(timer);
  }, [desktopMode, loadBrowserExtStatus]);
  const [search, setSearch] = useState('');
  const [presetCategory, setPresetCategory] = useState<PresetCategoryFilter>('全部');

  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedToolsIds, setExpandedToolsIds] = useState<Record<string, boolean>>({});

  // Modal state
  const [modal, setModal] = useState<ModalMode>(null);
  const [submitting, setSubmitting] = useState(false);

  // Manual / Preset / Edit form state
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formCategory, setFormCategory] = useState<string>('通用工具');
  const [formDesc, setFormDesc] = useState('');
  const [formAuthType, setFormAuthType] = useState<McpConnectorAuthType>('none');
  const [formHeaderName, setFormHeaderName] = useState('Authorization');
  const [formSecret, setFormSecret] = useState('');
  const [formClearSecret, setFormClearSecret] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [formCustomHeaders, setFormCustomHeaders] = useState<HeaderDraftRow[]>([
    { id: 'h-1', key: '', value: '' }
  ]);
  const [formAutoTest, setFormAutoTest] = useState(true);

  // JSON import form state
  const [jsonText, setJsonText] = useState('');
  const [jsonAutoTest, setJsonAutoTest] = useState(false);
  const [importSkipped, setImportSkipped] = useState<ImportMcpJsonSkippedItemDTO[]>([]);
  const [importSummary, setImportSummary] = useState<string | null>(null);

  const loadConnectors = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listConnectors();
      setPresets(res.presets);
      setConnectors(res.connectors);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : '无法连接到 Telo 本地服务（请确认服务正在运行后点击重试）'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConnectors();
  }, [loadConnectors]);

  const closeModal = useCallback(() => {
    setModal(null);
    setSubmitting(false);
    setShowSecret(false);
    setImportSkipped([]);
    setImportSummary(null);
  }, []);

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [modal, closeModal]);

  const openPresetModal = (preset: McpConnectorPresetDTO) => {
    setFormName(preset.name);
    setFormUrl(preset.defaultEndpointUrl);
    setFormCategory(preset.category);
    setFormDesc(preset.summary);
    setFormAuthType(preset.authType);
    setFormHeaderName(preset.authHeaderName || (preset.authType === 'api_key_header' ? 'x-api-key' : 'Authorization'));
    setFormSecret('');
    setFormClearSecret(false);
    setShowSecret(false);
    setFormCustomHeaders([{ id: 'h-1', key: '', value: '' }]);
    setFormAutoTest(true);
    setImportSkipped([]);
    setImportSummary(null);
    setModal({ kind: 'preset', preset });
  };

  const openCustomModal = (tab: 'manual' | 'json' = 'manual') => {
    setFormName('');
    setFormUrl('');
    setFormCategory('通用工具');
    setFormDesc('');
    setFormAuthType('none');
    setFormHeaderName('x-api-key');
    setFormSecret('');
    setFormClearSecret(false);
    setShowSecret(false);
    setFormCustomHeaders([{ id: 'h-1', key: '', value: '' }]);
    setFormAutoTest(true);
    setJsonText('');
    setJsonAutoTest(false);
    setImportSkipped([]);
    setImportSummary(null);
    setModal({ kind: 'custom', tab });
  };

  const openEditModal = (conn: McpConnectorDTO) => {
    setFormName(conn.name);
    setFormUrl(conn.endpointUrl);
    setFormCategory(conn.category || '通用工具');
    setFormDesc(conn.description || '');
    setFormAuthType(conn.authType);
    setFormHeaderName(conn.authHeaderName || 'Authorization');
    setFormSecret('');
    setFormClearSecret(false);
    setShowSecret(false);
    setFormCustomHeaders(
      conn.customHeaderKeys.length > 0
        ? conn.customHeaderKeys.map((k, idx) => ({ id: `h-${idx}-${k}`, key: k, value: '' }))
        : [{ id: 'h-1', key: '', value: '' }]
    );
    setFormAutoTest(false);
    setModal({ kind: 'edit', connector: conn });
  };

  const handleToggleEnabled = async (conn: McpConnectorDTO) => {
    if (togglingIds[conn.id]) return;
    const nextEnabled = !conn.enabled;
    setTogglingIds((p) => ({ ...p, [conn.id]: true }));
    setConnectors((prev) =>
      prev.map((c) => (c.id === conn.id ? { ...c, enabled: nextEnabled } : c))
    );
    try {
      const { connector: updated } = await api.updateConnector(conn.id, { enabled: nextEnabled });
      setConnectors((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      onNotify(`已${updated.enabled ? '启用' : '停用'}连接器「${updated.name}」`);
      void onChanged?.();
    } catch (err) {
      setConnectors((prev) =>
        prev.map((c) => (c.id === conn.id ? { ...c, enabled: conn.enabled } : c))
      );
      onNotify(err instanceof ApiError ? err.message : '切换连接器状态失败', 'error');
    } finally {
      setTogglingIds((p) => {
        const next = { ...p };
        delete next[conn.id];
        return next;
      });
    }
  };

  const handleTestConnector = async (conn: McpConnectorDTO) => {
    if (testingIds[conn.id]) return;
    setTestingIds((p) => ({ ...p, [conn.id]: true }));
    try {
      const res = await api.testConnector(conn.id);
      setConnectors((prev) => prev.map((c) => (c.id === res.connector.id ? res.connector : c)));
      onNotify(
        res.ok
          ? `「${conn.name}」${res.message}`
          : `「${conn.name}」测通失败：${res.message}`,
        res.ok ? 'info' : 'error'
      );
      void onChanged?.();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '测通请求失败', 'error');
    } finally {
      setTestingIds((p) => {
        const next = { ...p };
        delete next[conn.id];
        return next;
      });
    }
  };

  const handleDeleteConnector = async (conn: McpConnectorDTO) => {
    if (deletingIds[conn.id]) return;
    setDeletingIds((p) => ({ ...p, [conn.id]: true }));
    try {
      await api.deleteConnector(conn.id);
      setConnectors((prev) => prev.filter((c) => c.id !== conn.id));
      setConfirmDeleteId(null);
      onNotify(`已删除连接器「${conn.name}」`);
      void onChanged?.();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除连接器失败', 'error');
    } finally {
      setDeletingIds((p) => {
        const next = { ...p };
        delete next[conn.id];
        return next;
      });
    }
  };

  const collectCustomHeaders = (): Record<string, string> | undefined => {
    if (formAuthType !== 'custom_headers') return undefined;
    const out: Record<string, string> = {};
    for (const row of formCustomHeaders) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (k && v) out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const handleSubmitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal || submitting) return;

    const name = formName.trim();
    const url = formUrl.trim();
    if (!name) {
      onNotify('请填写连接器名称', 'error');
      return;
    }
    if (!url) {
      onNotify('请填写远程 MCP 服务地址', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const customHeaders = collectCustomHeaders();
      if (modal.kind === 'edit') {
        const { connector: updated } = await api.updateConnector(modal.connector.id, {
          name,
          endpointUrl: url,
          category: formCategory,
          description: formDesc.trim(),
          authType: formAuthType,
          authHeaderName:
            formAuthType === 'api_key_header'
              ? formHeaderName.trim() || 'x-api-key'
              : 'Authorization',
          ...(formClearSecret
            ? { clearSecret: true }
            : formSecret.trim()
              ? { secret: formSecret.trim() }
              : {}),
          ...(customHeaders ? { customHeaders } : {})
        });
        setConnectors((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        onNotify(`已更新连接器「${updated.name}」`);
        void onChanged?.();
        closeModal();
        return;
      }

      const res = await api.createConnector({
        presetId: modal.kind === 'preset' ? modal.preset.presetId : undefined,
        name,
        endpointUrl: url,
        category: formCategory,
        description: formDesc.trim(),
        authType: formAuthType,
        authHeaderName:
          formAuthType === 'api_key_header'
            ? formHeaderName.trim() || 'x-api-key'
            : 'Authorization',
        secret: formSecret.trim() || undefined,
        customHeaders,
        enabled: true,
        autoTest: formAutoTest
      });

      setConnectors((prev) => [res.connector, ...prev]);
      if (res.test) {
        onNotify(
          res.test.ok
            ? `已连接「${res.connector.name}」并发现 ${res.test.tools.length} 项工具`
            : `已保存「${res.connector.name}」，测通提示：${res.test.message}`,
          res.test.ok ? 'info' : 'error'
        );
      } else {
        onNotify(`已添加连接器「${res.connector.name}」`);
      }
      void onChanged?.();
      closeModal();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存连接器失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!jsonText.trim()) {
      onNotify('请先粘贴 MCP JSON 配置', 'error');
      return;
    }

    setSubmitting(true);
    setImportSkipped([]);
    setImportSummary(null);
    try {
      const res = await api.importConnectorsJson({
        json: jsonText,
        autoTest: jsonAutoTest
      });
      if (res.imported.length > 0) {
        setConnectors((prev) => [...res.imported, ...prev]);
        void onChanged?.();
      }
      if (res.skipped.length > 0) {
        setImportSkipped(res.skipped);
        setImportSummary(res.message);
        onNotify(res.message, res.imported.length > 0 ? 'info' : 'error');
      } else {
        onNotify(res.message);
        closeModal();
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '解析导入失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const presetConnectedCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of connectors) {
      if (c.presetId) {
        map.set(c.presetId, (map.get(c.presetId) || 0) + 1);
      }
    }
    return map;
  }, [connectors]);

  const enabledConnectorCount = useMemo(
    () => connectors.filter((c) => c.enabled).length,
    [connectors]
  );
  const totalDiscoveredTools = useMemo(
    () => connectors.filter((c) => c.enabled).reduce((acc, c) => acc + c.tools.length, 0),
    [connectors]
  );

  const filteredConnectors = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return connectors;
    return connectors.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        c.endpointUrl.toLowerCase().includes(q) ||
        c.tools.some((t) => t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
    );
  }, [connectors, search]);

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return presets.filter((p) => {
      if (presetCategory !== '全部' && p.category !== presetCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [presets, presetCategory, search]);

  const renderAuthBadge = (c: McpConnectorDTO) => {
    if (c.authType === 'bearer' && c.hasSecret) return `Bearer · ${c.secretMasked}`;
    if (c.authType === 'api_key_header' && c.hasSecret) {
      return `${c.authHeaderName} · ${c.secretMasked}`;
    }
    if (c.authType === 'custom_headers' && c.hasCustomHeaders) {
      return `自定义头 (${c.customHeaderKeys.length})`;
    }
    return '免密钥';
  };

  return (
    <div className="telo-conn-panel">
      {/* Chrome / Edge Local Browser Extension Bridge (Desktop Only) */}
      {desktopMode && extStatus?.enabled && (
        <section className="telo-conn-section">
          <div className="telo-ext-card">
            <div className="telo-ext-head">
              <div className="telo-ext-title-wrap">
                <div className="telo-ext-ico">
                  <Globe size={16} />
                </div>
                <div>
                  <div className="telo-ext-title">
                    Chrome / Edge 浏览器扩展
                    <span className={`telo-ext-pill ${extStatus.connected ? 'on' : extStatus.paired ? 'idle' : ''}`}>
                      {extStatus.connected
                        ? `已连接 · ${extStatus.tabs.length} 个授权页`
                        : extStatus.paired
                          ? '已配对（待浏览器唤醒）'
                          : '未配对'}
                    </span>
                  </div>
                  <div className="telo-ext-sub">
                    将你平时已登录的校内系统 / 网页标签页交给 Telo 操作，免重复输密码
                  </div>
                </div>
              </div>
              <div className="telo-ext-actions">
                <button
                  type="button"
                  className="btn xs"
                  onClick={async () => {
                    const res = await openDesktopBrowserExtDir();
                    if (!res.ok) onNotify(res.error || '打开扩展目录失败', 'error');
                    else onNotify('已打开扩展文件夹，可在浏览器「扩展程序 → 加载已解压的扩展程序」中选择它');
                  }}
                >
                  <FolderOpen size={12} />
                  打开扩展文件夹
                </button>
                <button
                  type="button"
                  className="btn xs primary"
                  disabled={extBusy}
                  onClick={async () => {
                    setExtBusy(true);
                    try {
                      const res = await api.createBrowserExtensionPairCode();
                      setExtPairCode(res.code);
                      setExtStatus(res.extension);
                      onNotify('已生成一次性配对码（5 分钟内有效）');
                    } catch (err) {
                      onNotify(err instanceof ApiError ? err.message : '生成配对码失败', 'error');
                    } finally {
                      setExtBusy(false);
                    }
                  }}
                >
                  <KeyRound size={12} />
                  生成配对码
                </button>
                {extStatus.paired && (
                  <button
                    type="button"
                    className="btn xs"
                    disabled={extBusy}
                    onClick={async () => {
                      setExtBusy(true);
                      try {
                        await api.revokeBrowserExtensionPairing();
                        setExtPairCode(null);
                        await loadBrowserExtStatus();
                        onNotify('已断开浏览器扩展配对');
                      } catch (err) {
                        onNotify(err instanceof ApiError ? err.message : '断开失败', 'error');
                      } finally {
                        setExtBusy(false);
                      }
                    }}
                  >
                    <Unlink size={12} />
                    断开
                  </button>
                )}
              </div>
            </div>

            {extPairCode && (
              <div className="telo-ext-pair-box">
                <div className="telo-ext-pair-code">
                  <span className="telo-ext-pair-label">一次性配对码</span>
                  <strong>{extPairCode}</strong>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => {
                      void navigator.clipboard?.writeText(extPairCode);
                      onNotify('已复制配对码');
                    }}
                  >
                    <Copy size={11} /> 复制
                  </button>
                </div>
                <div className="telo-ext-pair-origin">
                  <span>本机连接地址：{window.location.origin}</span>
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => {
                      void navigator.clipboard?.writeText(window.location.origin);
                      onNotify('已复制本机连接地址');
                    }}
                  >
                    <Copy size={11} /> 复制地址
                  </button>
                </div>
              </div>
            )}

            {extStatus.tabs.length > 0 && (
              <div className="telo-ext-tabs">
                {extStatus.tabs.map((t) => {
                  const active = t.tabId === extStatus.activeTabId;
                  return (
                    <button
                      key={t.tabId}
                      type="button"
                      className={`telo-ext-tab-chip ${active ? 'is-active' : ''}`}
                      title={t.url}
                      onClick={async () => {
                        try {
                          await api.selectBrowserExtensionTab(t.tabId);
                          await loadBrowserExtStatus();
                          onNotify(`已切换优先操控标签页：${t.title}`);
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      <span className="telo-ext-tab-dot" />
                      <span>{t.title || t.url}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Top Action Bar */}
      <div className="telo-conn-toprow">
        <div className="wb-search-wrap" style={{ flex: '1 1 200px', maxWidth: 280 }}>
          <Search size={13} className="wb-search-ico" />
          <input
            className="wb-search-input"
            placeholder="搜索连接器或工具..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="telo-conn-top-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadConnectors()}
            disabled={loading}
            title="刷新连接器"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
          <button
            type="button"
            className="btn sm primary"
            onClick={() => openCustomModal('manual')}
          >
            <Plus size={14} />
            自定义连接器
          </button>
        </div>
      </div>

      {loading && presets.length === 0 ? (
        <div className="empty-panel" style={{ padding: '44px 20px' }}>
          <Loader2 size={20} className="spin" color="var(--brand)" />
        </div>
      ) : error ? (
        <div className="empty-panel" style={{ padding: '36px 20px' }}>
          <AlertCircle size={20} color="var(--ds-error)" />
          <div className="empty-panel-title">加载连接器失败</div>
          <p className="empty-panel-desc">{error}</p>
          <button type="button" className="btn sm primary" onClick={() => void loadConnectors()}>
            重试
          </button>
        </div>
      ) : (
        <>
          {/* Section 1: Connected Instances */}
          <section className="telo-conn-section">
            <div className="telo-conn-section-head">
              <div className="telo-conn-section-title">
                <span>已连接</span>
                <span className="mono-tag">{connectors.length}</span>
              </div>
              {connectors.length > 0 && (
                <div className="telo-conn-section-meta">
                  已启用 {enabledConnectorCount} 项 · 继承工具 {totalDiscoveredTools} 项
                </div>
              )}
            </div>

            {filteredConnectors.length === 0 ? (
              <div className="telo-conn-empty">
                <div className="telo-conn-empty-ico">
                  <Plug size={17} />
                </div>
                <div className="telo-conn-empty-body">
                  <div className="telo-conn-empty-title">
                    {connectors.length === 0 ? '暂未接入外部 MCP 连接器' : '未找到匹配的已连接服务'}
                  </div>
                  <div className="telo-conn-empty-desc">
                    {connectors.length === 0
                      ? '可从下方精选目录快速连接，或粘贴标准 MCP JSON 批量导入。'
                      : '尝试更换关键词，或清空搜索查看全部连接器。'}
                  </div>
                </div>
                {connectors.length === 0 && (
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => openCustomModal('json')}
                  >
                    <Code2 size={12} />
                    粘贴 JSON 导入
                  </button>
                )}
              </div>
            ) : (
              <div className="telo-conn-list">
                {filteredConnectors.map((conn) => {
                  const vis = getConnectorVisual(conn.presetId, conn.name);
                  const testing = Boolean(testingIds[conn.id]);
                  const toggling = Boolean(togglingIds[conn.id]);
                  const deleting = Boolean(deletingIds[conn.id]);
                  const toolsExpanded = Boolean(expandedToolsIds[conn.id]);
                  const visibleTools = toolsExpanded ? conn.tools : conn.tools.slice(0, 4);

                  return (
                    <article
                      key={conn.id}
                      className={`telo-conn-card ${conn.enabled ? '' : 'is-disabled'}`}
                    >
                      <div className="telo-conn-card-main">
                        <span
                          className="telo-conn-glyph"
                          style={
                            {
                              '--conn-bg': vis.bg,
                              '--conn-fg': vis.fg,
                              '--conn-dark-bg': vis.darkBg,
                              '--conn-dark-fg': vis.darkFg
                            } as React.CSSProperties
                          }
                          aria-hidden="true"
                        >
                          {vis.glyph}
                        </span>

                        <div className="telo-conn-card-info">
                          <div className="telo-conn-card-head">
                            <span className="telo-conn-card-name" title={conn.name}>
                              {conn.name}
                            </span>
                            <span className="telo-conn-cat-chip">{conn.category}</span>
                            {!conn.enabled ? (
                              <span className="telo-conn-status is-muted">已停用</span>
                            ) : conn.status === 'connected' ? (
                              <span className="telo-conn-status is-ok">
                                <span className="telo-conn-dot" />
                                已连通 · {conn.tools.length} 工具
                              </span>
                            ) : conn.status === 'error' ? (
                              <span className="telo-conn-status is-err">
                                <span className="telo-conn-dot" />
                                连接异常
                              </span>
                            ) : (
                              <span className="telo-conn-status is-idle">
                                <span className="telo-conn-dot" />
                                待测通
                              </span>
                            )}
                          </div>

                          <div className="telo-conn-card-sub">
                            <span className="telo-conn-url" title={conn.endpointUrl}>
                              <Link2 size={11} />
                              {formatEndpointHost(conn.endpointUrl)}
                            </span>
                            <span className="telo-conn-sep">·</span>
                            <span className="telo-conn-auth">
                              <KeyRound size={11} />
                              {renderAuthBadge(conn)}
                            </span>
                            {conn.lastTestedAt && (
                              <>
                                <span className="telo-conn-sep">·</span>
                                <span>测通于 {formatRelativeTime(conn.lastTestedAt)}</span>
                              </>
                            )}
                          </div>

                          {conn.status === 'error' && conn.lastError && (
                            <div className="telo-conn-error-line" title={conn.lastError}>
                              <AlertCircle size={12} />
                              <span>{conn.lastError}</span>
                            </div>
                          )}

                          {conn.tools.length > 0 && (
                            <div className="telo-conn-tools-area">
                              <div className="telo-conn-tool-chips">
                                {visibleTools.map((t) => (
                                  <span
                                    key={t.name}
                                    className="telo-conn-tool-chip"
                                    title={t.description || t.name}
                                  >
                                    <Wrench size={10} />
                                    {t.name}
                                  </span>
                                ))}
                                {conn.tools.length > 4 && (
                                  <button
                                    type="button"
                                    className="telo-conn-tools-more"
                                    onClick={() =>
                                      setExpandedToolsIds((prev) => ({
                                        ...prev,
                                        [conn.id]: !prev[conn.id]
                                      }))
                                    }
                                  >
                                    {toolsExpanded ? (
                                      <>
                                        收起 <ChevronUp size={11} />
                                      </>
                                    ) : (
                                      <>
                                        +{conn.tools.length - 4} 项工具 <ChevronDown size={11} />
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                              {toolsExpanded && (
                                <div className="telo-conn-tools-detail">
                                  {conn.tools.map((t) => (
                                    <div key={t.name} className="telo-conn-tool-desc-row">
                                      <code>{t.name}</code>
                                      <span>{t.description || '外部连接器工具'}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="telo-conn-card-foot">
                        <div className="telo-conn-foot-actions">
                          <button
                            type="button"
                            className="btn xs ghost"
                            disabled={testing}
                            onClick={() => void handleTestConnector(conn)}
                          >
                            {testing ? (
                              <Loader2 size={12} className="spin" />
                            ) : (
                              <Activity size={12} />
                            )}
                            {testing ? '测通中...' : '一键测通'}
                          </button>
                          <button
                            type="button"
                            className="btn xs ghost"
                            onClick={() => openEditModal(conn)}
                          >
                            <Pencil size={12} />
                            编辑
                          </button>
                          {confirmDeleteId === conn.id ? (
                            <span className="telo-conn-del-confirm">
                              <button
                                type="button"
                                className="btn xs danger"
                                disabled={deleting}
                                onClick={() => void handleDeleteConnector(conn)}
                              >
                                {deleting ? <Loader2 size={11} className="spin" /> : null}
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="btn xs ghost"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                取消
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="btn xs ghost telo-conn-del-trigger"
                              onClick={() => setConfirmDeleteId(conn.id)}
                            >
                              <Trash2 size={12} />
                              删除
                            </button>
                          )}
                        </div>

                        <div className="wb-skill-toggle-wrap">
                          <span
                            style={{
                              fontSize: 11.5,
                              color: conn.enabled ? 'var(--ds-success)' : 'var(--ds-text-faint)'
                            }}
                          >
                            {conn.enabled ? '已启用' : '已停用'}
                          </span>
                          <button
                            type="button"
                            className={`switch ${conn.enabled ? 'on' : ''}`}
                            role="switch"
                            aria-checked={conn.enabled}
                            aria-label={`${conn.enabled ? '停用' : '启用'} ${conn.name}`}
                            disabled={toggling}
                            onClick={() => void handleToggleEnabled(conn)}
                          />
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Curated 10 Presets Catalog */}
          <section className="telo-conn-section">
            <div className="telo-conn-section-head">
              <div className="telo-conn-section-title">
                <span>精选常用连接器</span>
                <span className="mono-tag">{presets.length}</span>
              </div>
              <div className="wb-cat-pills" role="group" aria-label="连接器分类">
                {PRESET_CATEGORY_TABS.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`wb-cat-pill ${presetCategory === cat ? 'active' : ''}`}
                    onClick={() => setPresetCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {filteredPresets.length === 0 ? (
              <div className="empty-panel" style={{ padding: '28px 16px' }}>
                <div className="empty-panel-title">当前分类下没有匹配的精选连接器</div>
              </div>
            ) : (
              <div className="wb-skill-grid">
                {filteredPresets.map((preset) => {
                  const vis = getConnectorVisual(preset.presetId, preset.name);
                  const addedCount = presetConnectedCounts.get(preset.presetId) || 0;
                  return (
                    <article key={preset.presetId} className="telo-conn-preset-card">
                      <div className="wb-skill-card-top">
                        <span
                          className="telo-conn-glyph"
                          style={
                            {
                              '--conn-bg': vis.bg,
                              '--conn-fg': vis.fg,
                              '--conn-dark-bg': vis.darkBg,
                              '--conn-dark-fg': vis.darkFg
                            } as React.CSSProperties
                          }
                          aria-hidden="true"
                        >
                          {vis.glyph}
                        </span>
                        <div className="wb-skill-card-meta">
                          <div className="wb-skill-card-title-row">
                            <span className="wb-skill-card-title" title={preset.name}>
                              {preset.name}
                            </span>
                            {addedCount > 0 ? (
                              <span className="telo-conn-added-badge">
                                <CheckCircle2 size={11} />
                                已添加 {addedCount}
                              </span>
                            ) : (
                              <span className="telo-conn-cat-chip">{preset.category}</span>
                            )}
                          </div>
                          <p className="wb-skill-card-desc" title={preset.summary}>
                            {preset.summary}
                          </p>
                        </div>
                      </div>

                      <div className="wb-skill-card-foot">
                        <div className="telo-conn-preset-meta">
                          <span>{preset.requiresKey ? '需 API Key' : '免密钥可用'}</span>
                          {preset.docsUrl && (
                            <a
                              href={preset.docsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="telo-conn-doc-link"
                            >
                              文档
                              <ExternalLink size={10} />
                            </a>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn xs"
                          onClick={() => openPresetModal(preset)}
                        >
                          <Plus size={12} />
                          {addedCount > 0 ? '再连一个' : '连接'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Unified Connect / Custom / Edit / JSON Import Modal */}
      {modal && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 155 }}
          onMouseDown={(e) => {
            e.stopPropagation();
            closeModal();
          }}
        >
          <div
            className="dialog-box telo-conn-modal"
            role="dialog"
            aria-label="配置连接器"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <h3>
                {modal.kind === 'edit'
                  ? `编辑连接器 · ${modal.connector.name}`
                  : modal.kind === 'preset'
                    ? `连接 ${modal.preset.name}`
                    : '添加自定义连接器'}
              </h3>
              <button
                type="button"
                className="icon-btn"
                onClick={closeModal}
                aria-label="关闭弹窗"
              >
                <X size={16} />
              </button>
            </div>

            {modal.kind === 'custom' && (
              <div className="telo-conn-modal-tabs">
                <button
                  type="button"
                  className={`telo-conn-modal-tab ${modal.tab === 'manual' ? 'active' : ''}`}
                  onClick={() => setModal({ kind: 'custom', tab: 'manual' })}
                >
                  <Plug size={13} />
                  手动填写
                </button>
                <button
                  type="button"
                  className={`telo-conn-modal-tab ${modal.tab === 'json' ? 'active' : ''}`}
                  onClick={() => setModal({ kind: 'custom', tab: 'json' })}
                >
                  <Code2 size={13} />
                  粘贴 MCP JSON 一键导入
                </button>
              </div>
            )}

            {modal.kind === 'custom' && modal.tab === 'json' ? (
              <form onSubmit={handleSubmitImportJson} className="telo-conn-form">
                <div className="dialog-body">
                  <p className="telo-conn-form-hint">
                    支持标准 <code>{'{ "mcpServers": { ... } }'}</code> 或单个连接器 JSON
                    对象，可一次批量导入多个远程 HTTP / SSE 连接器并自动加密保存请求头与密钥。
                  </p>

                  <div>
                    <label className="field-label" htmlFor="mcp-json-input">
                      MCP 配置 JSON
                    </label>
                    <textarea
                      id="mcp-json-input"
                      className="field-textarea telo-conn-json-input"
                      rows={9}
                      placeholder={SAMPLE_MCP_JSON}
                      value={jsonText}
                      onChange={(e) => setJsonText(e.target.value)}
                    />
                  </div>

                  <label className="telo-conn-checkbox">
                    <input
                      type="checkbox"
                      checked={jsonAutoTest}
                      onChange={(e) => setJsonAutoTest(e.target.checked)}
                    />
                    <span>导入后立即逐个测通并拉取工具列表</span>
                  </label>

                  {importSkipped.length > 0 && (
                    <div className="telo-conn-import-report">
                      {importSummary && (
                        <div className="telo-conn-import-summary">{importSummary}</div>
                      )}
                      {importSkipped.map((item, idx) => (
                        <div key={`${item.name}-${idx}`} className="telo-conn-import-skip-row">
                          <strong>{item.name}</strong>
                          <span>{item.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="dialog-foot">
                  <button type="button" className="btn sm" onClick={closeModal}>
                    {importSkipped.length > 0 ? '关闭' : '取消'}
                  </button>
                  <button type="submit" className="btn sm primary" disabled={submitting}>
                    {submitting && <Loader2 size={13} className="spin" />}
                    解析并导入
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleSubmitManual} className="telo-conn-form">
                <div className="dialog-body">
                  {modal.kind === 'preset' && (
                    <div className="telo-conn-preset-callout">
                      <div style={{ flex: 1 }}>
                        <div className="telo-conn-callout-text">{modal.preset.authHint}</div>
                      </div>
                      {modal.preset.docsUrl && (
                        <a
                          href={modal.preset.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn xs"
                          style={{ flexShrink: 0 }}
                        >
                          获取密钥
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  )}

                  <div className="telo-conn-form-grid">
                    <div>
                      <label className="field-label" htmlFor="conn-name">
                        名称
                      </label>
                      <input
                        id="conn-name"
                        className="field-input"
                        placeholder="如：博查联网搜索"
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="conn-cat">
                        分类
                      </label>
                      <select
                        id="conn-cat"
                        className="field-select"
                        value={formCategory}
                        onChange={(e) => setFormCategory(e.target.value)}
                      >
                        {CONNECTOR_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="field-label" htmlFor="conn-url">
                      MCP 服务地址（Streamable HTTP / SSE）
                    </label>
                    <input
                      id="conn-url"
                      className="field-input"
                      placeholder="https://example.com/mcp"
                      value={formUrl}
                      onChange={(e) => setFormUrl(e.target.value)}
                      required
                    />
                  </div>

                  <div>
                    <label className="field-label">鉴权方式</label>
                    <div className="telo-conn-auth-pills">
                      {AUTH_TYPE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`wb-cat-pill ${formAuthType === opt.value ? 'active' : ''}`}
                          onClick={() => setFormAuthType(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {formAuthType === 'bearer' && (
                    <div>
                      <label className="field-label" htmlFor="conn-secret-bearer">
                        Bearer 令牌（服务端加密存储，不回传明文）
                      </label>
                      <div className="telo-conn-secret-wrap">
                        <input
                          id="conn-secret-bearer"
                          type={showSecret ? 'text' : 'password'}
                          className="field-input"
                          placeholder={
                            modal.kind === 'edit' && modal.connector.hasSecret
                              ? `已保存 (${modal.connector.secretMasked})，留空保持不变`
                              : '粘贴 API Key 或访问令牌'
                          }
                          value={formSecret}
                          disabled={formClearSecret}
                          onChange={(e) => setFormSecret(e.target.value)}
                        />
                        <button
                          type="button"
                          className="icon-btn telo-conn-eye-btn"
                          onClick={() => setShowSecret((v) => !v)}
                          aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                        >
                          {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                      {modal.kind === 'edit' && modal.connector.hasSecret && (
                        <label className="telo-conn-checkbox" style={{ marginTop: 6 }}>
                          <input
                            type="checkbox"
                            checked={formClearSecret}
                            onChange={(e) => setFormClearSecret(e.target.checked)}
                          />
                          <span>清除已保存的密钥</span>
                        </label>
                      )}
                    </div>
                  )}

                  {formAuthType === 'api_key_header' && (
                    <div className="telo-conn-form-grid">
                      <div>
                        <label className="field-label" htmlFor="conn-header-name">
                          请求头名称
                        </label>
                        <input
                          id="conn-header-name"
                          className="field-input"
                          placeholder="x-api-key"
                          value={formHeaderName}
                          onChange={(e) => setFormHeaderName(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="conn-header-secret">
                          API Key 值
                        </label>
                        <div className="telo-conn-secret-wrap">
                          <input
                            id="conn-header-secret"
                            type={showSecret ? 'text' : 'password'}
                            className="field-input"
                            placeholder={
                              modal.kind === 'edit' && modal.connector.hasSecret
                                ? `已保存 (${modal.connector.secretMasked})`
                                : '粘贴密钥'
                            }
                            value={formSecret}
                            disabled={formClearSecret}
                            onChange={(e) => setFormSecret(e.target.value)}
                          />
                          <button
                            type="button"
                            className="icon-btn telo-conn-eye-btn"
                            onClick={() => setShowSecret((v) => !v)}
                            aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                          >
                            {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {formAuthType === 'custom_headers' && (
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          marginBottom: 6
                        }}
                      >
                        <label className="field-label" style={{ marginBottom: 0 }}>
                          自定义请求头（仅发送填写了值的行）
                        </label>
                        <button
                          type="button"
                          className="btn xs ghost"
                          onClick={() =>
                            setFormCustomHeaders((prev) => [
                              ...prev,
                              { id: `h-${Date.now()}`, key: '', value: '' }
                            ])
                          }
                        >
                          <Plus size={12} />
                          添加一行
                        </button>
                      </div>
                      <div className="telo-conn-kv-list">
                        {formCustomHeaders.map((row, idx) => (
                          <div key={row.id} className="telo-conn-kv-row">
                            <input
                              className="field-input"
                              placeholder="Header-Name"
                              value={row.key}
                              onChange={(e) =>
                                setFormCustomHeaders((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, key: e.target.value } : r
                                  )
                                )
                              }
                            />
                            <input
                              type="password"
                              className="field-input"
                              placeholder={
                                modal.kind === 'edit' &&
                                modal.connector.customHeaderKeys.includes(row.key)
                                  ? '已加密保存，重填可覆盖'
                                  : 'Header Value'
                              }
                              value={row.value}
                              onChange={(e) =>
                                setFormCustomHeaders((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, value: e.target.value } : r
                                  )
                                )
                              }
                            />
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="删除请求头"
                              disabled={formCustomHeaders.length <= 1}
                              onClick={() =>
                                setFormCustomHeaders((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="field-label" htmlFor="conn-desc">
                      说明（选填）
                    </label>
                    <input
                      id="conn-desc"
                      className="field-input"
                      placeholder="一句话说明用途，方便区分多个连接器实例"
                      value={formDesc}
                      onChange={(e) => setFormDesc(e.target.value)}
                    />
                  </div>

                  {modal.kind !== 'edit' && (
                    <label className="telo-conn-checkbox">
                      <input
                        type="checkbox"
                        checked={formAutoTest}
                        onChange={(e) => setFormAutoTest(e.target.checked)}
                      />
                      <span>保存后立即测通并拉取可用工具</span>
                    </label>
                  )}
                </div>

                <div className="dialog-foot">
                  <button type="button" className="btn sm" onClick={closeModal}>
                    取消
                  </button>
                  <button type="submit" className="btn sm primary" disabled={submitting}>
                    {submitting && <Loader2 size={13} className="spin" />}
                    {modal.kind === 'edit'
                      ? '保存修改'
                      : formAutoTest
                        ? '连接并测通'
                        : '保存连接器'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
