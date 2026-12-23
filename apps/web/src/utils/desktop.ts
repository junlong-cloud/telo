export interface DesktopRuntimeInfo {
  isDesktop: boolean;
  platform: string;
  version: string;
  dataDir: string;
  remoteServerUrl: string;
  mode: 'local' | 'remote';
  serverUrl: string;
}

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releasedAt: string | null;
  notes: string[];
  installerFile: string | null;
  sizeBytes: number;
  sha256: string | null;
  downloadedBytes: number;
  progressPercent: number;
  downloadedPath: string | null;
  source: string;
  checkedAt: string | null;
  message: string;
  error: string | null;
}

export interface DesktopUpdateConfig {
  updateSource: string;
  effectiveSource: string;
  defaultUpdateSource: string;
  autoCheckUpdates: boolean;
}

export interface TeloDesktopBridge {
  isDesktop: true;
  platform: string;
  version: string;
  openPath: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  showItemInFolder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  pickFolder: (defaultPath?: string) => Promise<{ canceled: boolean; path?: string }>;
  getDesktopInfo: () => Promise<DesktopRuntimeInfo>;
  setRemoteServerUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  openDataDir: () => Promise<{ ok: boolean; error?: string }>;
  openBrowserExtDir?: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  setTheme?: (
    resolvedTheme: 'light' | 'dark',
    themeMode?: 'light' | 'dark' | 'system'
  ) => Promise<{ ok: boolean; error?: string }>;
  getCloseToTray?: () => Promise<{ closeToTray: boolean }>;
  setCloseToTray?: (enabled: boolean) => Promise<{ ok: boolean; closeToTray?: boolean; error?: string }>;
  notify?: (payload: {
    title: string;
    body: string;
    channelId?: string;
    sessionId?: string;
    force?: boolean;
  }) => Promise<{ ok: boolean; skipped?: string }>;
  onNotificationClick?: (
    listener: (payload: { channelId?: string | null; sessionId?: string | null }) => void
  ) => () => void;
  getUpdateState?: () => Promise<DesktopUpdateState>;
  getUpdateConfig?: () => Promise<DesktopUpdateConfig>;
  setUpdateConfig?: (patch: {
    updateSource?: string;
    autoCheckUpdates?: boolean;
  }) => Promise<{ ok: boolean; config?: DesktopUpdateConfig; error?: string }>;
  checkForUpdates?: () => Promise<DesktopUpdateState>;
  downloadUpdate?: () => Promise<DesktopUpdateState>;
  installUpdate?: (options?: { silent?: boolean }) => Promise<{ ok: boolean; error?: string }>;
  onUpdateState?: (listener: (state: DesktopUpdateState) => void) => () => void;
}

export interface ElectronWebviewElement extends HTMLElement {
  src: string;
  partition?: string;
  allowpopups?: string | boolean;
  loadURL: (url: string) => Promise<void> | void;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  getURL: () => string;
  getTitle: () => string;
}

declare global {
  interface Window {
    teloDesktop?: TeloDesktopBridge;
  }
}

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.teloDesktop?.isDesktop);
}

export async function openNativePath(absPath: string): Promise<{ ok: boolean; error?: string }> {
  if (!window.teloDesktop) {
    return { ok: false, error: '当前运行在浏览器模式，不支持调用本机应用打开' };
  }
  return window.teloDesktop.openPath(absPath);
}

export async function showNativeItemInFolder(absPath: string): Promise<boolean> {
  if (!window.teloDesktop) return false;
  const res = await window.teloDesktop.showItemInFolder(absPath);
  return Boolean(res?.ok);
}

export async function pickNativeFolder(defaultPath?: string): Promise<string | null> {
  if (!window.teloDesktop) return null;
  const res = await window.teloDesktop.pickFolder(defaultPath);
  if (!res || res.canceled || !res.path) return null;
  return res.path;
}

export async function getDesktopInfo(): Promise<DesktopRuntimeInfo | null> {
  if (!window.teloDesktop) return null;
  return window.teloDesktop.getDesktopInfo();
}

export async function setDesktopRemoteServerUrl(url: string): Promise<{ ok: boolean; error?: string }> {
  if (!window.teloDesktop) {
    return { ok: false, error: '仅 Telo 桌面端支持切换服务端地址' };
  }
  return window.teloDesktop.setRemoteServerUrl(url);
}

export async function openDesktopDataDir(): Promise<boolean> {
  if (!window.teloDesktop) return false;
  const res = await window.teloDesktop.openDataDir();
  return Boolean(res?.ok);
}

export async function openDesktopBrowserExtDir(): Promise<{ ok: boolean; error?: string }> {
  if (!window.teloDesktop?.openBrowserExtDir) {
    return { ok: false, error: '仅 Telo 桌面端支持直接打开扩展目录' };
  }
  return window.teloDesktop.openBrowserExtDir();
}

export async function setDesktopTheme(
  resolvedTheme: 'light' | 'dark',
  themeMode?: 'light' | 'dark' | 'system'
): Promise<boolean> {
  if (!window.teloDesktop?.setTheme) return false;
  try {
    const res = await window.teloDesktop.setTheme(resolvedTheme, themeMode);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function setDesktopCloseToTray(enabled: boolean): Promise<boolean> {
  if (!window.teloDesktop?.setCloseToTray) return false;
  try {
    const res = await window.teloDesktop.setCloseToTray(enabled);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function notifyDesktop(payload: {
  title: string;
  body: string;
  channelId?: string;
  sessionId?: string;
  force?: boolean;
}): Promise<boolean> {
  if (window.teloDesktop?.notify) {
    try {
      const res = await window.teloDesktop.notify(payload);
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }
  // Web browser fallback when page is in background and Notification permission is already granted
  if (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    document.visibilityState === 'hidden' &&
    Notification.permission === 'granted'
  ) {
    try {
      new Notification(payload.title, { body: payload.body });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function onDesktopNotificationClick(
  listener: (payload: { channelId?: string | null; sessionId?: string | null }) => void
): () => void {
  if (!window.teloDesktop?.onNotificationClick) return () => {};
  return window.teloDesktop.onNotificationClick(listener);
}

export async function getDesktopUpdateState(): Promise<DesktopUpdateState | null> {
  if (!window.teloDesktop?.getUpdateState) return null;
  return window.teloDesktop.getUpdateState();
}

export async function getDesktopUpdateConfig(): Promise<DesktopUpdateConfig | null> {
  if (!window.teloDesktop?.getUpdateConfig) return null;
  return window.teloDesktop.getUpdateConfig();
}

export async function setDesktopUpdateConfig(patch: {
  updateSource?: string;
  autoCheckUpdates?: boolean;
}): Promise<{ ok: boolean; config?: DesktopUpdateConfig; error?: string }> {
  if (!window.teloDesktop?.setUpdateConfig) {
    return { ok: false, error: '仅 Telo 桌面端支持版本更新配置' };
  }
  return window.teloDesktop.setUpdateConfig(patch);
}

export async function checkDesktopUpdates(): Promise<DesktopUpdateState | null> {
  if (!window.teloDesktop?.checkForUpdates) return null;
  return window.teloDesktop.checkForUpdates();
}

export async function downloadDesktopUpdate(): Promise<DesktopUpdateState | null> {
  if (!window.teloDesktop?.downloadUpdate) return null;
  return window.teloDesktop.downloadUpdate();
}

export async function installDesktopUpdate(
  silent = true
): Promise<{ ok: boolean; error?: string }> {
  if (!window.teloDesktop?.installUpdate) {
    return { ok: false, error: '仅 Telo 桌面端支持原地升级' };
  }
  return window.teloDesktop.installUpdate({ silent });
}

export function subscribeDesktopUpdateState(
  listener: (state: DesktopUpdateState) => void
): () => void {
  if (!window.teloDesktop?.onUpdateState) return () => {};
  return window.teloDesktop.onUpdateState(listener);
}
