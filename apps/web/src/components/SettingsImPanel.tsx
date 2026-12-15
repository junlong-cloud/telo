import React, { useCallback, useEffect, useState } from 'react';
import type {
  ExpertDTO,
  ImAccessMode,
  ImBotDTO,
  ImMessageLogDTO,
  ImPlatform,
  ImPlatformBindRowDTO,
  ImQuickQrStartResponse,
  ImQuickQrStatusResponse,
  KnowledgeBaseDTO,
  ModelProviderDTO,
  ProjectDTO
} from '@teachcub/shared';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  HelpCircle,
  History,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { formatRelativeTime } from '../utils/format';
import { TeloLogo } from './BotAvatar';

interface SettingsImPanelProps {
  projects: ProjectDTO[];
  experts: ExpertDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  providers: ModelProviderDTO[];
  defaultModel: string;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const SCAN_APP_NAMES: Record<ImPlatform, string> = {
  wechat: '微信',
  dingtalk: '钉钉',
  feishu: '飞书',
  wecom: '企业微信',
  qq: '手机 QQ'
};

const MANUAL_META: Record<
  ImPlatform,
  { appIdLabel: string; secretLabel: string; webhookPlaceholder: string }
> = {
  wechat: {
    appIdLabel: '微信绑定标识（选填）',
    secretLabel: '桥接密钥（选填）',
    webhookPlaceholder: '可选：本机微信桥接回调地址'
  },
  dingtalk: {
    appIdLabel: 'Client ID (AppKey)',
    secretLabel: 'Client Secret (AppSecret)',
    webhookPlaceholder: 'https://oapi.dingtalk.com/robot/send?access_token=...'
  },
  feishu: {
    appIdLabel: 'App ID',
    secretLabel: 'App Secret',
    webhookPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
  },
  wecom: {
    appIdLabel: 'Bot ID / Corp ID',
    secretLabel: 'Secret',
    webhookPlaceholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
  },
  qq: {
    appIdLabel: 'AppID',
    secretLabel: 'AppSecret',
    webhookPlaceholder: '可选：回调 Webhook 地址'
  }
};

export const SettingsImPanel: React.FC<SettingsImPanelProps> = ({
  projects,
  experts,
  knowledgeBases,
  providers,
  defaultModel,
  onNotify
}) => {
  const [platforms, setPlatforms] = useState<ImPlatformBindRowDTO[]>([]);
  const [bots, setBots] = useState<ImBotDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyPlatform, setBusyPlatform] = useState<ImPlatform | null>(null);
  const [openHelpPlatform, setOpenHelpPlatform] = useState<ImPlatform | null>(null);

  // Centered real WeChat iLink QR modal
  const [qrData, setQrData] = useState<ImQuickQrStartResponse | null>(null);
  const [qrStatus, setQrStatus] = useState<ImQuickQrStatusResponse['status']>('wait');
  const [qrStatusMsg, setQrStatusMsg] = useState('');
  const [refreshingQr, setRefreshingQr] = useState(false);

  // Advanced / manual credential & logs modal (accessible via gear icon or fallback link)
  const [configRow, setConfigRow] = useState<ImPlatformBindRowDTO | null>(null);
  const [configBot, setConfigBot] = useState<ImBotDTO | null>(null);
  const [configTab, setConfigTab] = useState<'settings' | 'logs'>('settings');
  const [logs, setLogs] = useState<ImMessageLogDTO[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [testingPush, setTestingPush] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Manual form fields
  const [name, setName] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [projectId, setProjectId] = useState('');
  const [expertId, setExpertId] = useState('');
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);
  const [model, setModel] = useState(defaultModel || 'deepseek-flash');
  const [accessMode, setAccessMode] = useState<ImAccessMode>('owner_only');
  const [savingManual, setSavingManual] = useState(false);

  const llmModels = Array.from(
    new Set(
      providers
        .filter(
          (p) =>
            p.category !== 'classifier' &&
            p.models.length > 0 &&
            (p.hasApiKey ||
              p.baseUrl.startsWith('mock://') ||
              (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(p.baseUrl) &&
                p.name !== '本地算力盒子 (OpenAI 兼容)'))
        )
        .flatMap((p) => p.models)
    )
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [platRes, botsRes] = await Promise.all([api.listImPlatforms(), api.listImBots()]);
      setPlatforms(platRes.platforms || []);
      setBots(botsRes.bots || []);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '加载 IM 助手列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleStartQrBind = async (row: ImPlatformBindRowDTO) => {
    setBusyPlatform(row.platform);
    try {
      const res = await api.startImPlatformQr(row.platform);
      setQrData(res);
      setQrStatus('wait');
      setQrStatusMsg(res.protocolNote || '请打开手机微信「扫一扫」扫描上方二维码');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '获取微信官方二维码失败', 'error');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleRefreshQr = async () => {
    if (!qrData) return;
    setRefreshingQr(true);
    try {
      const res = await api.startImPlatformQr(qrData.platform);
      setQrData(res);
      setQrStatus('wait');
      setQrStatusMsg(res.protocolNote || '二维码已刷新，请使用微信扫码');
      onNotify('二维码已刷新');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '刷新二维码失败', 'error');
    } finally {
      setRefreshingQr(false);
    }
  };

  // Auto-poll live WeChat iLink QR scan status while modal is open
  useEffect(() => {
    if (!qrData || (qrStatus !== 'wait' && qrStatus !== 'scaned')) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.getImPlatformQrStatus(qrData.platform, qrData.ticket);
        if (cancelled) return;
        setQrStatus(res.status);
        setQrStatusMsg(res.message);
        if (res.status === 'confirmed') {
          if (res.platforms) setPlatforms(res.platforms);
          const botsRes = await api.listImBots().catch(() => null);
          if (!cancelled && botsRes) setBots(botsRes.bots || []);
          onNotify('微信已绑定成功，实时消息通道已开启，可直接在手机微信对话');
          window.setTimeout(() => {
            if (!cancelled) setQrData(null);
          }, 700);
        }
      } catch {
        // Keep polling on transient glitch
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [onNotify, qrData, qrStatus]);

  const handleUnbind = async (row: ImPlatformBindRowDTO) => {
    setBusyPlatform(row.platform);
    try {
      const res = await api.unbindImPlatform(row.platform);
      setPlatforms(res.platforms);
      const botsRes = await api.listImBots();
      setBots(botsRes.bots || []);
      onNotify(`已解绑「${row.label}」`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '解绑失败', 'error');
    } finally {
      setBusyPlatform(null);
    }
  };

  const openAdvancedConfig = async (row: ImPlatformBindRowDTO) => {
    const matched = row.botId ? bots.find((b) => b.id === row.botId) || null : null;
    setConfigRow(row);
    setConfigBot(matched);
    setConfigTab('settings');
    setCopiedWebhook(false);
    setName(matched?.name || `Telo ${row.label}`);
    setAppId(matched?.appId || '');
    setAppSecret('');
    setWebhookUrl(matched?.webhookUrl || '');
    setProjectId(matched?.projectId || '');
    setExpertId(matched?.expertId || '');
    setSelectedKbIds(matched?.selectedKbIds || []);
    setModel(matched?.model || defaultModel || llmModels[0] || 'deepseek-flash');
    setAccessMode(matched?.accessMode || 'owner_only');
    if (matched) {
      setLoadingLogs(true);
      try {
        const res = await api.listImBotLogs(matched.id);
        setLogs(res.logs || []);
      } catch {
        setLogs([]);
      } finally {
        setLoadingLogs(false);
      }
    } else {
      setLogs([]);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configRow) return;
    setSavingManual(true);
    try {
      if (configBot) {
        await api.updateImBot(configBot.id, {
          name: name.trim() || `Telo ${configRow.label}`,
          appId: appId.trim() || undefined,
          appSecret: appSecret.trim() || undefined,
          webhookUrl: webhookUrl.trim() || undefined,
          projectId: projectId || null,
          expertId: expertId || null,
          selectedKbIds,
          model,
          accessMode,
          enabled: true
        });
        onNotify(`已更新「${configRow.label}」配置`);
      } else {
        await api.createImBot({
          platform: configRow.platform,
          name: name.trim() || `Telo ${configRow.label}`,
          appId: appId.trim() || undefined,
          appSecret: appSecret.trim() || undefined,
          webhookUrl: webhookUrl.trim() || undefined,
          projectId: projectId || null,
          expertId: expertId || null,
          selectedKbIds,
          model,
          accessMode,
          enableChat: true,
          notifyTaskDone: true,
          notifyScheduled: true
        });
        onNotify(`已通过手动凭证接入「${configRow.label}」`);
      }
      setConfigRow(null);
      await loadAll();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '保存助手配置失败', 'error');
    } finally {
      setSavingManual(false);
    }
  };

  const handleTestPush = async () => {
    if (!configBot) return;
    setTestingPush(true);
    try {
      const res = await api.testImBotPush(configBot.id);
      onNotify(res.message, res.ok ? 'info' : 'error');
      const logRes = await api.listImBotLogs(configBot.id);
      setLogs(logRes.logs || []);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '测试推送失败', 'error');
    } finally {
      setTestingPush(false);
    }
  };

  const handleCopyWebhook = async () => {
    if (!configBot?.inboundWebhookPath) return;
    const full = `${window.location.origin}${configBot.inboundWebhookPath}`;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedWebhook(true);
      onNotify('回调地址已复制');
      window.setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  const [downloadingAvatar, setDownloadingAvatar] = useState(false);

  const handleDownloadTeloAvatar = async () => {
    if (downloadingAvatar) return;
    setDownloadingAvatar(true);
    try {
      const resp = await fetch('/telo-logo.svg');
      if (!resp.ok) throw new Error('无法读取 Telo 官方图标');
      const rawSvg = await resp.text();
      // Remove rounded-corner clip so WeChat's own square/circle avatar crop has zero transparent corners
      const fullBleedSvg = rawSvg.replace(/rx="38"/g, 'rx="0"');
      const svgBlob = new Blob([fullBleedSvg], { type: 'image/svg+xml;charset=utf-8' });
      const svgUrl = URL.createObjectURL(svgBlob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('渲染头像图片失败'));
          el.src = svgUrl;
        });
        const size = 512;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('浏览器不支持导出 PNG 头像');
        ctx.drawImage(img, 0, 0, size, size);
        const pngBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('生成 PNG 图片失败'))),
            'image/png'
          );
        });
        const dlUrl = URL.createObjectURL(pngBlob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = 'Telo-微信头像.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
        onNotify('已下载「Telo-微信头像.png」，可在微信打开助手资料页自行更换头像');
      } finally {
        URL.revokeObjectURL(svgUrl);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '下载 Telo 图标失败', 'error');
    } finally {
      setDownloadingAvatar(false);
    }
  };

  const toggleKbId = (kbId: string) => {
    setSelectedKbIds((prev) =>
      prev.includes(kbId) ? prev.filter((id) => id !== kbId) : [...prev, kbId]
    );
  };

  return (
    <div className="telo-im-panel">
      <div className="telo-im-intro">
        通过微信官方扫码将手机微信连接到当前 Telo 空间，绑定后无需公网地址即可实时收发对话。
      </div>

      <div className="telo-im-divider" />

      {loading ? (
        <div className="telo-loading-row">
          <Loader2 size={16} className="spin" />
          <span>正在加载 IM 助手状态...</span>
        </div>
      ) : (
        <div className="telo-im-list">
          {platforms.map((row) => {
            const isBusy = busyPlatform === row.platform;
            const showHelp = openHelpPlatform === row.platform;
            return (
              <div key={row.platform} className="telo-im-row">
                <div className="telo-im-row-main">
                  <div className="telo-im-row-head">
                    <span className="telo-im-row-title">{row.label}</span>
                    <button
                      type="button"
                      className="telo-im-help-btn"
                      title={row.helpTip}
                      aria-label={`${row.label}绑定说明`}
                      onClick={() =>
                        setOpenHelpPlatform((cur) => (cur === row.platform ? null : row.platform))
                      }
                    >
                      <HelpCircle size={14} />
                    </button>
                    <span className={`telo-im-status ${row.bound ? 'bound' : 'unbound'}`}>
                      {row.bound
                        ? row.pollerActive
                          ? '已绑定 · 实时监听中'
                          : '已绑定'
                        : row.status === 'error'
                          ? '授权已过期'
                          : '未绑定'}
                    </span>
                  </div>
                  <div className="telo-im-row-sub">{row.subtitle}</div>
                  {showHelp && (
                    <div className="telo-im-help-pop">
                      <strong>{row.qrProtocolLabel}：</strong>
                      {row.helpTip}
                    </div>
                  )}
                </div>

                <div className="telo-im-row-actions">
                  {row.bound && (
                    <button
                      type="button"
                      className="telo-im-gear-btn"
                      title="路由设置与推送日志"
                      aria-label={`配置${row.label}`}
                      onClick={() => void openAdvancedConfig(row)}
                    >
                      <Settings2 size={15} />
                    </button>
                  )}
                  {row.bound ? (
                    <button
                      type="button"
                      className="telo-im-unbind-btn"
                      disabled={isBusy}
                      onClick={() => void handleUnbind(row)}
                    >
                      {isBusy ? <Loader2 size={14} className="spin" /> : '解绑'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="telo-im-bind-btn"
                      disabled={isBusy}
                      onClick={() => void handleStartQrBind(row)}
                    >
                      {isBusy ? <Loader2 size={14} className="spin" /> : row.status === 'error' ? '重新扫码' : '绑定'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <div className="telo-im-row telo-im-avatar-row">
            <div className="telo-im-avatar-left">
              <TeloLogo size={38} motion="static" />
              <div className="telo-im-row-main">
                <div className="telo-im-row-head">
                  <span className="telo-im-row-title">Telo 微信助手头像</span>
                </div>
                <div className="telo-im-row-sub">
                  下载 512×512 高清方图，绑定后可在手机微信的助手资料页把默认头像换成 Telo
                </div>
              </div>
            </div>
            <div className="telo-im-row-actions">
              <button
                type="button"
                className="btn sm"
                disabled={downloadingAvatar}
                onClick={() => void handleDownloadTeloAvatar()}
              >
                {downloadingAvatar ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                下载 Telo 图标
              </button>
            </div>
          </div>

          <div
            className="telo-im-footer-note"
            style={{
              marginTop: 14,
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--ds-bg-secondary)',
              border: '1px solid var(--ds-border-subtle)',
              color: 'var(--ds-text-muted)',
              fontSize: 12.2,
              lineHeight: 1.55
            }}
          >
            当前优先开放微信官方扫码通道；飞书、钉钉、企业微信与 QQ 将在微信通道测试稳定后陆续开放。
          </div>
        </div>
      )}

      {/* Real WeChat iLink Official QR Binding Modal (auto-polls scan & confirm status) */}
      {qrData && (
        <div className="modal-backdrop" style={{ zIndex: 120 }} onMouseDown={() => setQrData(null)}>
          <div className="telo-qr-modal" onMouseDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-btn telo-qr-close"
              onClick={() => setQrData(null)}
              aria-label="关闭扫码绑定弹窗"
            >
              <X size={16} />
            </button>

            <h3 className="telo-qr-title">微信扫码绑定</h3>
            <p className="telo-qr-subtitle">
              使用手机{SCAN_APP_NAMES[qrData.platform]}「扫一扫」扫描下方官方二维码
            </p>

            <div className="telo-qr-box" style={{ position: 'relative' }}>
              <div
                className="telo-qr-svg"
                style={{ opacity: qrStatus === 'expired' || qrStatus === 'error' ? 0.25 : 1 }}
                dangerouslySetInnerHTML={{ __html: qrData.qrSvg }}
              />
            </div>

            <div
              className={`telo-qr-live-status ${qrStatus}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 7,
                margin: '10px auto 6px',
                padding: '7px 14px',
                borderRadius: 999,
                fontSize: 12.8,
                fontWeight: 500,
                background:
                  qrStatus === 'confirmed'
                    ? '#ecfdf5'
                    : qrStatus === 'scaned'
                      ? '#eff6ff'
                      : qrStatus === 'expired' || qrStatus === 'error'
                        ? '#fef2f2'
                        : '#f4f4f5',
                color:
                  qrStatus === 'confirmed'
                    ? '#047857'
                    : qrStatus === 'scaned'
                      ? '#1d4ed8'
                      : qrStatus === 'expired' || qrStatus === 'error'
                        ? '#b91c1c'
                        : '#374151'
              }}
            >
              {qrStatus === 'confirmed' ? (
                <CheckCircle2 size={15} />
              ) : qrStatus === 'wait' || qrStatus === 'scaned' ? (
                <Loader2 size={14} className="spin" />
              ) : null}
              <span>{qrStatusMsg || qrData.protocolNote}</span>
            </div>

            <div className="telo-qr-foot-links" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="telo-link-btn"
                disabled={refreshingQr}
                onClick={() => void handleRefreshQr()}
              >
                <RefreshCw size={12} className={refreshingQr ? 'spin' : ''} />
                刷新二维码
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Advanced Config & Logs Modal */}
      {configRow && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 120 }}
          onMouseDown={() => setConfigRow(null)}
        >
          <div
            className="dialog-card"
            style={{ width: 'min(540px, 94vw)', maxHeight: '84vh', overflowY: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="telo-row-between" style={{ marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>{configRow.label} · 高级设置</h3>
                <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--ds-text-muted)' }}>
                  可指定默认承接项目、参考知识库、手动凭证或查看最近推送记录
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setConfigRow(null)}
                aria-label="关闭设置"
              >
                <X size={16} />
              </button>
            </div>

            {configBot && (
              <div className="telo-filter-pills" style={{ marginBottom: 14 }}>
                <button
                  type="button"
                  className={`telo-pill-btn ${configTab === 'settings' ? 'active' : ''}`}
                  onClick={() => setConfigTab('settings')}
                >
                  绑定配置
                </button>
                <button
                  type="button"
                  className={`telo-pill-btn ${configTab === 'logs' ? 'active' : ''}`}
                  onClick={() => setConfigTab('logs')}
                >
                  <History size={12} />
                  消息日志 ({logs.length})
                </button>
              </div>
            )}

            {configTab === 'logs' && configBot ? (
              <div>
                <div className="telo-row-between" style={{ marginBottom: 10 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--ds-text-muted)' }}>
                    最近收发记录（最多展示 20 条）
                  </span>
                  <button
                    type="button"
                    className="btn xs"
                    disabled={testingPush}
                    onClick={() => void handleTestPush()}
                  >
                    {testingPush ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
                    发送测试消息
                  </button>
                </div>
                {loadingLogs ? (
                  <div className="telo-loading-row">
                    <Loader2 size={14} className="spin" />
                    <span>正在加载日志...</span>
                  </div>
                ) : logs.length === 0 ? (
                  <div className="telo-empty-card">暂无消息记录，可点击右上角发送一条测试消息。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {logs.map((lg) => (
                      <div key={lg.id} className="telo-rev-row" style={{ alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 560 }}>
                            {lg.direction === 'inbound' ? '收到消息' : '发出推送'} ·{' '}
                            {lg.sender || '系统'}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--ds-text-muted)', marginTop: 2 }}>
                            {lg.content}
                          </div>
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--ds-text-faint)', flexShrink: 0 }}>
                          {formatRelativeTime(lg.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={handleSaveManual} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {configBot?.inboundWebhookPath && (
                  <div className="telo-config-card" style={{ padding: 10 }}>
                    <div className="telo-row-between">
                      <span style={{ fontSize: 12, fontWeight: 560 }}>回调 Webhook 地址</span>
                      <button type="button" className="btn xs" onClick={() => void handleCopyWebhook()}>
                        {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
                        {copiedWebhook ? '已复制' : '复制'}
                      </button>
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11.5,
                        color: 'var(--ds-text-muted)',
                        marginTop: 4,
                        wordBreak: 'break-all'
                      }}
                    >
                      {window.location.origin}
                      {configBot.inboundWebhookPath}
                    </div>
                  </div>
                )}

                <div>
                  <label className="field-label">助手显示名称</label>
                  <input
                    className="field-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={`Telo ${configRow.label}`}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label className="field-label">{MANUAL_META[configRow.platform].appIdLabel}</label>
                    <input
                      className="field-input"
                      value={appId}
                      onChange={(e) => setAppId(e.target.value)}
                      placeholder="扫码接入可留空"
                    />
                  </div>
                  <div>
                    <label className="field-label">{MANUAL_META[configRow.platform].secretLabel}</label>
                    <input
                      className="field-input"
                      type="password"
                      value={appSecret}
                      onChange={(e) => setAppSecret(e.target.value)}
                      placeholder={configBot?.hasAppSecret ? '已保存（留空保持不变）' : '选填'}
                    />
                  </div>
                </div>

                <div>
                  <label className="field-label">推送 Webhook 地址（选填）</label>
                  <input
                    className="field-input"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={MANUAL_META[configRow.platform].webhookPlaceholder}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label className="field-label">默认承接项目</label>
                    <select
                      className="field-input"
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                    >
                      <option value="">不限定（自动归档）</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">默认回复模型</label>
                    <select
                      className="field-input"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      {llmModels.length === 0 ? (
                        <option value="deepseek-flash">deepseek-flash</option>
                      ) : (
                        llmModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label className="field-label">默认协同角色（选填）</label>
                    <select
                      className="field-input"
                      value={expertId}
                      onChange={(e) => setExpertId(e.target.value)}
                    >
                      <option value="">由 Telo Bot 自动调度</option>
                      {experts.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">访问范围</label>
                    <select
                      className="field-input"
                      value={accessMode}
                      onChange={(e) => setAccessMode(e.target.value as ImAccessMode)}
                    >
                      <option value="owner_only">仅本人可对话</option>
                      <option value="allowlist">白名单成员可用</option>
                      <option value="open">群内成员均可调用</option>
                    </select>
                  </div>
                </div>

                {knowledgeBases.length > 0 && (
                  <div>
                    <label className="field-label">默认关联知识库（选填）</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {knowledgeBases.map((kb) => {
                        const checked = selectedKbIds.includes(kb.id);
                        return (
                          <button
                            key={kb.id}
                            type="button"
                            className={`telo-pill-btn ${checked ? 'active' : ''}`}
                            onClick={() => toggleKbId(kb.id)}
                          >
                            {checked ? '✓ ' : ''}
                            {kb.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="dialog-actions">
                  {configBot && (
                    <button
                      type="button"
                      className="btn sm"
                      style={{ marginRight: 'auto' }}
                      disabled={testingPush}
                      onClick={() => void handleTestPush()}
                    >
                      {testingPush ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
                      测试推送
                    </button>
                  )}
                  <button type="button" className="btn sm" onClick={() => setConfigRow(null)}>
                    取消
                  </button>
                  <button type="submit" className="btn primary sm" disabled={savingManual}>
                    {savingManual && <Loader2 size={13} className="spin" />}
                    保存配置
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
