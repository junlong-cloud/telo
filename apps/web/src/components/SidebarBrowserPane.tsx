import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BrowserStateDTO,
  ProjectDTO,
  ProjectFileDTO,
  WebPageAnnotationItemDTO
} from '@teachcub/shared';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CornerDownLeft,
  Crop,
  ExternalLink,
  FileCode,
  Globe,
  Loader2,
  MessageSquarePlus,
  Plus,
  Power,
  RotateCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserX,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { isDesktopApp, type ElectronWebviewElement } from '../utils/desktop';

interface DesktopWebviewTab {
  id: string;
  initialUrl: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface SidebarBrowserPaneProps {
  project: ProjectDTO | null;
  projectFiles: ProjectFileDTO[];
  externalState: BrowserStateDTO | null;
  requestedHtmlFile?: { projectId: string; fileId: string; tick: number } | null;
  onStateChange?: (state: BrowserStateDTO) => void;
  onSummarizePage?: (info: { url: string; title: string }) => void;
  onSubmitAnnotations?: (promptText: string, items: WebPageAnnotationItemDTO[]) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

interface HtmlPreviewTab {
  id: string;
  projectId: string;
  fileId: string;
  fileName: string;
  updatedAt: string;
  reloadNonce: number;
}

interface PickedRect {
  x: number;
  y: number;
  width: number;
  height: number;
  pageX: number;
  pageY: number;
  viewportWidth: number;
  viewportHeight: number;
}

interface QueuedHtmlAnnotation {
  item: WebPageAnnotationItemDTO;
  pinRect?: PickedRect;
}

interface PendingHtmlPick {
  mode: 'element' | 'region';
  selector?: string;
  tagName?: string;
  elementText?: string;
  rect: PickedRect;
}

interface CanvasNormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MAX_EXTERNAL_TABS = 5;

const QUICK_SITES: Array<{ label: string; url: string }> = [
  { label: '教育部官网', url: 'https://www.moe.gov.cn' },
  { label: '国家自然科学基金委', url: 'https://www.nsfc.gov.cn' },
  { label: '中国大学 MOOC', url: 'https://www.icourse163.org' },
  { label: '百度学术', url: 'https://xueshu.baidu.com' }
];

const CIRCLED_DIGITS = [
  '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'
];

function formatCircledIndex(n: number): string {
  return CIRCLED_DIGITS[n - 1] || `(${n})`;
}

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  if (/^(file|javascript|data|vbscript|about|chrome):/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function buildHtmlAnnotationsPrompt(fileName: string, items: WebPageAnnotationItemDTO[]): string {
  const lines = items.map((item) => {
    const idx = formatCircledIndex(item.index);
    const metaParts: string[] = [];
    if (item.mode === 'element') {
      metaParts.push(`元素 <${item.tagName || 'element'}>`);
      if (item.selector) metaParts.push(`选择器：${item.selector}`);
    } else {
      metaParts.push('框选区域');
    }
    if (item.rectSummary) metaParts.push(`区域：${item.rectSummary}`);
    if (item.elementText) metaParts.push(`原文字：「${item.elementText}」`);
    return `${idx} [${metaParts.join('｜')}]\n修改意见：${item.comment}`;
  });
  return `请根据我在项目网页「${fileName}」上标注的 ${items.length} 条修改意见，直接修改该文件并保持其余部分风格与功能不变：\n\n${lines.join('\n\n')}`;
}

function buildCanvasRegionPrompt(
  title: string,
  url: string,
  rectSummary: string,
  question: string
): string {
  return `针对右侧浏览器当前页面「${title || url}」（${url}）中我框选的区域（${rectSummary}），请帮我解答：\n${question}`;
}

export const SidebarBrowserPane: React.FC<SidebarBrowserPaneProps> = ({
  project,
  projectFiles,
  externalState,
  requestedHtmlFile,
  onStateChange,
  onSummarizePage,
  onSubmitAnnotations,
  onNotify
}) => {
  const [browserState, setBrowserState] = useState<BrowserStateDTO | null>(externalState);
  const [urlInput, setUrlInput] = useState(externalState?.url || '');
  const [urlFocused, setUrlFocused] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [clickRipple, setClickRipple] = useState<{ xPct: number; yPct: number; id: number } | null>(null);
  const [confirmClearProfile, setConfirmClearProfile] = useState(false);

  // Dual-mode state: 'external' (Playwright tabs / Desktop native webview / empty home) vs 'html' (native same-origin iframe tabs)
  const desktopNative = isDesktopApp();
  const [viewMode, setViewMode] = useState<'external' | 'html'>('external');
  const [nativeTabs, setNativeTabs] = useState<DesktopWebviewTab[]>([]);
  const [activeNativeTabId, setActiveNativeTabId] = useState<string | null>(null);
  const [useAiBrowserView, setUseAiBrowserView] = useState(false);
  const webviewRefs = useRef<Map<string, ElectronWebviewElement>>(new Map());
  const webviewBoundRef = useRef<WeakSet<ElectronWebviewElement>>(new WeakSet());
  const [htmlTabs, setHtmlTabs] = useState<HtmlPreviewTab[]>([]);
  const [activeHtmlTabId, setActiveHtmlTabId] = useState<string | null>(null);
  const [htmlUpdatedBanner, setHtmlUpdatedBanner] = useState<string | null>(null);

  // Mode A: Project HTML live annotation state (persisted per HTML tab id)
  const [annotateEnabled, setAnnotateEnabled] = useState(false);
  const [htmlAnnotationsByTab, setHtmlAnnotationsByTab] = useState<Record<string, QueuedHtmlAnnotation[]>>({});
  const [pendingHtmlPick, setPendingHtmlPick] = useState<PendingHtmlPick | null>(null);
  const [htmlCommentDraft, setHtmlCommentDraft] = useState('');

  // Mode B: External canvas region question state
  const [canvasRegionMode, setCanvasRegionMode] = useState(false);
  const [canvasDragOrigin, setCanvasDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [canvasDragBox, setCanvasDragBox] = useState<CanvasNormalizedBox | null>(null);
  const [pendingCanvasRegion, setPendingCanvasRegion] = useState<CanvasNormalizedBox | null>(null);
  const [canvasQuestionDraft, setCanvasQuestionDraft] = useState('');

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeStageRef = useRef<HTMLDivElement | null>(null);
  const canvasStageRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef(0);
  const wheelTimerRef = useRef<number | null>(null);
  const updatedBannerTimerRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const lastExternalStampRef = useRef<string | null>(externalState?.updatedAt ?? null);
  const lastRequestedHtmlTickRef = useRef<number>(0);

  const activeHtmlTab = useMemo(
    () => (activeHtmlTabId ? htmlTabs.find((t) => t.id === activeHtmlTabId) ?? null : null),
    [htmlTabs, activeHtmlTabId]
  );

  const activeNativeTab = useMemo(
    () => (activeNativeTabId ? nativeTabs.find((t) => t.id === activeNativeTabId) ?? null : null),
    [nativeTabs, activeNativeTabId]
  );

  const isHtmlMode = viewMode === 'html' && Boolean(activeHtmlTab);
  const isNativeWebviewMode =
    desktopNative && !isHtmlMode && !useAiBrowserView && Boolean(activeNativeTab);

  const currentHtmlAnnotations = useMemo(
    () => (activeHtmlTab ? htmlAnnotationsByTab[activeHtmlTab.id] || [] : []),
    [activeHtmlTab, htmlAnnotationsByTab]
  );

  const htmlProjectFiles = useMemo(
    () =>
      projectFiles.filter((f) => {
        const ext = (f.ext || '').toLowerCase().replace(/^\./, '');
        return ext === 'html' || ext === 'htm' || /\.html?$/i.test(f.name);
      }),
    [projectFiles]
  );

  const externalTabs = useMemo(() => {
    if (!browserState?.active) return [];
    if (Array.isArray(browserState.tabs) && browserState.tabs.length > 0) {
      return browserState.tabs;
    }
    return [
      {
        id: browserState.activeTabId || 'tab-1',
        title: browserState.title || browserState.url || '网页',
        url: browserState.url || '',
        active: true,
        loading: browserState.loading
      }
    ];
  }, [browserState]);

  const applyState = useCallback(
    (next: BrowserStateDTO) => {
      setBrowserState(next);
      setErrorMsg(next.error || null);
      if (!urlFocused) {
        setUrlInput(next.url || '');
      }
      onStateChange?.(next);
    },
    [onStateChange, urlFocused]
  );

  const postToHtmlBridge = useCallback((payload: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(payload, window.location.origin);
    } catch {
      // ignore cross-frame race during reload
    }
  }, []);

  const syncPinsToIframe = useCallback(
    (list: QueuedHtmlAnnotation[]) => {
      postToHtmlBridge({
        type: 'telo:render-pins',
        pins: list.map((entry) => ({
          id: entry.item.id,
          index: entry.item.index,
          mode: entry.item.mode,
          selector: entry.item.selector,
          comment: entry.item.comment,
          rect: entry.pinRect
        }))
      });
    },
    [postToHtmlBridge]
  );

  // Sync incoming SSE state pushed by AI browser_* tools -> focus external tab automatically
  useEffect(() => {
    if (!externalState) return;
    setBrowserState(externalState);
    if (!urlFocused) {
      setUrlInput(externalState.url || '');
    }
    if (externalState.updatedAt && externalState.updatedAt !== lastExternalStampRef.current) {
      lastExternalStampRef.current = externalState.updatedAt;
      if (externalState.active) {
        setViewMode('external');
        if (desktopNative) {
          setUseAiBrowserView(true);
        }
      }
    }
  }, [externalState, urlFocused, desktopNative]);

  useEffect(() => {
    if (isNativeWebviewMode && activeNativeTab && !urlFocused) {
      setUrlInput(activeNativeTab.url || '');
    }
  }, [isNativeWebviewMode, activeNativeTab, urlFocused]);

  const attachWebviewEvents = useCallback((tabId: string, el: ElectronWebviewElement | null) => {
    if (!el) {
      webviewRefs.current.delete(tabId);
      return;
    }
    webviewRefs.current.set(tabId, el);
    if (webviewBoundRef.current.has(el)) return;
    webviewBoundRef.current.add(el);

    const syncNav = () => {
      setNativeTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                url: typeof el.getURL === 'function' ? el.getURL() || t.url : t.url,
                canGoBack: typeof el.canGoBack === 'function' ? el.canGoBack() : false,
                canGoForward: typeof el.canGoForward === 'function' ? el.canGoForward() : false
              }
            : t
        )
      );
    };

    el.addEventListener('did-start-loading', () => {
      setNativeTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, loading: true } : t)));
    });
    el.addEventListener('did-stop-loading', () => {
      setNativeTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, loading: false } : t)));
      syncNav();
    });
    el.addEventListener('did-navigate', (ev: Event) => {
      const nextUrl = (ev as Event & { url?: string }).url;
      setNativeTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, url: nextUrl || t.url } : t))
      );
      syncNav();
    });
    el.addEventListener('did-navigate-in-page', (ev: Event) => {
      const nextUrl = (ev as Event & { url?: string }).url;
      setNativeTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, url: nextUrl || t.url } : t))
      );
      syncNav();
    });
    el.addEventListener('page-title-updated', (ev: Event) => {
      const nextTitle = (ev as Event & { title?: string }).title;
      if (nextTitle) {
        setNativeTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, title: nextTitle } : t)));
      }
    });
    el.addEventListener('did-fail-load', (ev: Event) => {
      const detail = ev as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };
      if (detail.isMainFrame && detail.errorCode !== -3) {
        setErrorMsg(`页面加载失败：${detail.errorDescription || '请检查网络连接或网址'}`);
      }
      setNativeTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, loading: false } : t)));
    });
  }, []);

  // Hydrate existing user browser session on first mount
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    if (externalState) return;
    void api
      .browserGetState()
      .then((res) => {
        if (res.state) {
          setBrowserState(res.state);
          if (res.state.url) setUrlInput(res.state.url);
          onStateChange?.(res.state);
        }
      })
      .catch(() => {});
  }, [externalState, onStateChange]);

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
      if (updatedBannerTimerRef.current !== null) window.clearTimeout(updatedBannerTimerRef.current);
    };
  }, []);

  const openProjectHtmlTab = useCallback(
    (file: ProjectFileDTO, targetProjectId?: string) => {
      const pid = targetProjectId || file.projectId || project?.id;
      if (!pid) return;
      const tabId = `html:${pid}:${file.id}`;
      setHtmlTabs((prev) => {
        const exists = prev.find((t) => t.id === tabId);
        if (exists) {
          return prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  fileName: file.name,
                  updatedAt: file.updatedAt,
                  reloadNonce: t.updatedAt !== file.updatedAt ? Date.now() : t.reloadNonce
                }
              : t
          );
        }
        return [
          ...prev,
          {
            id: tabId,
            projectId: pid,
            fileId: file.id,
            fileName: file.name,
            updatedAt: file.updatedAt,
            reloadNonce: Date.now()
          }
        ];
      });
      setActiveHtmlTabId(tabId);
      setViewMode('html');
      setPendingHtmlPick(null);
      setHtmlCommentDraft('');
      setErrorMsg(null);
    },
    [project?.id]
  );

  // Open requested HTML file from FileManagerPanel click
  useEffect(() => {
    if (!requestedHtmlFile || !requestedHtmlFile.tick) return;
    if (requestedHtmlFile.tick === lastRequestedHtmlTickRef.current) return;
    lastRequestedHtmlTickRef.current = requestedHtmlFile.tick;
    const found = projectFiles.find((f) => f.id === requestedHtmlFile.fileId);
    if (found) {
      openProjectHtmlTab(found, requestedHtmlFile.projectId);
    }
  }, [requestedHtmlFile, projectFiles, openProjectHtmlTab]);

  // Auto-refresh live HTML iframe whenever matching project file's updatedAt changes (e.g. after AI edits file)
  useEffect(() => {
    if (htmlTabs.length === 0 || projectFiles.length === 0) return;
    let activeChangedName: string | null = null;
    let changed = false;
    const nextTabs = htmlTabs.map((tab) => {
      const matched = projectFiles.find((f) => f.id === tab.fileId && f.projectId === tab.projectId);
      if (matched && matched.updatedAt !== tab.updatedAt) {
        changed = true;
        if (tab.id === activeHtmlTabId && viewMode === 'html') {
          activeChangedName = matched.name;
        }
        return {
          ...tab,
          fileName: matched.name,
          updatedAt: matched.updatedAt,
          reloadNonce: Date.now()
        };
      }
      return tab;
    });
    if (changed) {
      setHtmlTabs(nextTabs);
      if (activeChangedName) {
        setHtmlUpdatedBanner(`「${activeChangedName}」网页已更新`);
        if (updatedBannerTimerRef.current !== null) {
          window.clearTimeout(updatedBannerTimerRef.current);
        }
        updatedBannerTimerRef.current = window.setTimeout(() => {
          setHtmlUpdatedBanner(null);
        }, 3400);
        onNotify(`网页已更新：${activeChangedName}`);
      }
    }
  }, [projectFiles, htmlTabs, activeHtmlTabId, viewMode, onNotify]);

  // Sync annotateEnabled + pins to iframe whenever state or active HTML tab changes
  useEffect(() => {
    if (!isHtmlMode) return;
    postToHtmlBridge({ type: 'telo:set-annotate', enabled: annotateEnabled });
  }, [isHtmlMode, annotateEnabled, activeHtmlTab?.id, postToHtmlBridge]);

  useEffect(() => {
    if (!isHtmlMode) return;
    syncPinsToIframe(currentHtmlAnnotations);
  }, [isHtmlMode, currentHtmlAnnotations, activeHtmlTab?.id, syncPinsToIframe]);

  // Listen to postMessage events from same-origin TeloAnnotateBridge inside iframe
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'telo:bridge-ready') {
        postToHtmlBridge({ type: 'telo:set-annotate', enabled: annotateEnabled });
        syncPinsToIframe(currentHtmlAnnotations);
        return;
      }

      if (msg.type === 'telo:element-picked' && msg.rect) {
        setPendingHtmlPick({
          mode: 'element',
          selector: typeof msg.selector === 'string' ? msg.selector : undefined,
          tagName: typeof msg.tagName === 'string' ? msg.tagName : undefined,
          elementText: typeof msg.elementText === 'string' ? msg.elementText : '',
          rect: msg.rect as PickedRect
        });
        setHtmlCommentDraft('');
        return;
      }

      if (msg.type === 'telo:region-picked' && msg.rect) {
        setPendingHtmlPick({
          mode: 'region',
          elementText: typeof msg.elementText === 'string' ? msg.elementText : '',
          rect: msg.rect as PickedRect
        });
        setHtmlCommentDraft('');
        return;
      }

      if (msg.type === 'telo:annotate-escape') {
        if (pendingHtmlPick) {
          setPendingHtmlPick(null);
          setHtmlCommentDraft('');
        } else {
          setAnnotateEnabled(false);
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [annotateEnabled, currentHtmlAnnotations, pendingHtmlPick, postToHtmlBridge, syncPinsToIframe]);

  const handleOpenUrl = useCallback(
    async (rawUrl: string) => {
      const target = normalizeInputUrl(rawUrl);
      if (!target) return;
      if (desktopNative && !useAiBrowserView) {
        if (!/^https?:\/\//i.test(target)) {
          setErrorMsg('仅支持访问 http:// 或 https:// 网页地址');
          return;
        }
        setErrorMsg(null);
        setViewMode('external');
        setUrlInput(target);
        if (activeNativeTabId) {
          const el = webviewRefs.current.get(activeNativeTabId);
          setNativeTabs((prev) =>
            prev.map((t) =>
              t.id === activeNativeTabId ? { ...t, url: target, loading: true } : t
            )
          );
          if (el && typeof el.loadURL === 'function') {
            void el.loadURL(target);
          }
          return;
        }
        const newId = `nat_${Date.now()}`;
        setNativeTabs((prev) => [
          ...prev.slice(-(MAX_EXTERNAL_TABS - 1)),
          {
            id: newId,
            initialUrl: target,
            url: target,
            title: target.replace(/^https?:\/\//i, '').slice(0, 28),
            loading: true,
            canGoBack: false,
            canGoForward: false
          }
        ]);
        setActiveNativeTabId(newId);
        return;
      }

      setViewMode('external');
      setUrlInput(target);
      setBusy(true);
      setBusyLabel('正在打开网页…');
      setErrorMsg(null);
      setConfirmClearProfile(false);
      try {
        const res = await api.browserOpen({ url: target });
        applyState(res.state);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : '打开网页失败，请检查网址或网络连接';
        setErrorMsg(msg);
        onNotify(msg, 'error');
      } finally {
        setBusy(false);
        setBusyLabel('');
      }
    },
    [applyState, onNotify, desktopNative, useAiBrowserView, activeNativeTabId]
  );

  const runAction = useCallback(
    async (payload: Parameters<typeof api.browserAction>[0], label: string) => {
      setBusy(true);
      setBusyLabel(label);
      setErrorMsg(null);
      setConfirmClearProfile(false);
      try {
        const res = await api.browserAction(payload);
        applyState(res.state);
        if (payload.action === 'close' || payload.action === 'clear_profile') {
          setUrlInput('');
          setTypeInput('');
          setCanvasRegionMode(false);
          setPendingCanvasRegion(null);
          if (payload.action === 'clear_profile') {
            onNotify('已清除当前账号的浏览器登录态与 Cookie');
          }
        }
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : '浏览器操作失败';
        setErrorMsg(msg);
        onNotify(msg, 'error');
      } finally {
        setBusy(false);
        setBusyLabel('');
      }
    },
    [applyState, onNotify]
  );

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleOpenUrl(urlInput);
  };

  const handleCloseHtmlTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setHtmlTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (activeHtmlTabId === tabId) {
        if (next.length > 0) {
          setActiveHtmlTabId(next[next.length - 1]!.id);
        } else {
          setActiveHtmlTabId(null);
          setViewMode('external');
          setAnnotateEnabled(false);
          setPendingHtmlPick(null);
        }
      }
      return next;
    });
  };

  const handleConfirmHtmlAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeHtmlTab || !pendingHtmlPick) return;
    const comment = htmlCommentDraft.trim();
    if (!comment) return;

    const r = pendingHtmlPick.rect;
    const rectSummary = `${r.width}×${r.height} @ (${r.x}, ${r.y})`;
    setHtmlAnnotationsByTab((prev) => {
      const existing = prev[activeHtmlTab.id] || [];
      const nextIndex = existing.length + 1;
      const item: WebPageAnnotationItemDTO = {
        id: `wpann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        index: nextIndex,
        mode: pendingHtmlPick.mode,
        comment,
        fileName: activeHtmlTab.fileName,
        tagName: pendingHtmlPick.tagName,
        selector: pendingHtmlPick.selector,
        elementText: pendingHtmlPick.elementText || undefined,
        rectSummary
      };
      return {
        ...prev,
        [activeHtmlTab.id]: [...existing, { item, pinRect: r }]
      };
    });
    setPendingHtmlPick(null);
    setHtmlCommentDraft('');
  };

  const handleDeleteHtmlAnnotation = (annId: string) => {
    if (!activeHtmlTab) return;
    setHtmlAnnotationsByTab((prev) => {
      const list = (prev[activeHtmlTab.id] || []).filter((entry) => entry.item.id !== annId);
      const reindexed = list.map((entry, idx) => ({
        ...entry,
        item: { ...entry.item, index: idx + 1 }
      }));
      return { ...prev, [activeHtmlTab.id]: reindexed };
    });
  };

  const handleClearHtmlAnnotations = () => {
    if (!activeHtmlTab) return;
    setHtmlAnnotationsByTab((prev) => ({ ...prev, [activeHtmlTab.id]: [] }));
    setPendingHtmlPick(null);
    setHtmlCommentDraft('');
  };

  const handleSubmitHtmlAnnotations = () => {
    if (!activeHtmlTab || currentHtmlAnnotations.length === 0) return;
    const items = currentHtmlAnnotations.map((entry) => entry.item);
    const promptText = buildHtmlAnnotationsPrompt(activeHtmlTab.fileName, items);
    onSubmitAnnotations?.(promptText, items);
    setHtmlAnnotationsByTab((prev) => ({ ...prev, [activeHtmlTab.id]: [] }));
    setPendingHtmlPick(null);
    setHtmlCommentDraft('');
    setAnnotateEnabled(false);
    onNotify(`已将 ${items.length} 条网页修改意见填入输入框，可直接发送或补充说明`);
  };

  // Mode B: External canvas interactions (click OR region drag question)
  const handleCanvasClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (canvasRegionMode || busy || !browserState?.active) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const rippleId = Date.now();
    setClickRipple({ xPct: nx * 100, yPct: ny * 100, id: rippleId });
    window.setTimeout(() => {
      setClickRipple((cur) => (cur?.id === rippleId ? null : cur));
    }, 480);
    void runAction({ action: 'click', x: nx, y: ny, normalized: true }, '正在响应点击…');
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canvasRegionMode || e.button !== 0 || !canvasStageRef.current) return;
    const rect = canvasStageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setPendingCanvasRegion(null);
    setCanvasDragOrigin({ x: nx, y: ny });
    setCanvasDragBox({ x: nx, y: ny, w: 0, h: 0 });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canvasRegionMode || !canvasDragOrigin || !canvasStageRef.current) return;
    const rect = canvasStageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setCanvasDragBox({
      x: Math.min(canvasDragOrigin.x, nx),
      y: Math.min(canvasDragOrigin.y, ny),
      w: Math.abs(nx - canvasDragOrigin.x),
      h: Math.abs(ny - canvasDragOrigin.y)
    });
  };

  const handleCanvasMouseUp = () => {
    if (!canvasRegionMode || !canvasDragOrigin) return;
    const box = canvasDragBox;
    setCanvasDragOrigin(null);
    if (box && box.w >= 0.025 && box.h >= 0.025) {
      setPendingCanvasRegion(box);
      setCanvasQuestionDraft('');
    } else {
      setCanvasDragBox(null);
    }
  };

  const handleSubmitCanvasRegionQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    if (!browserState || !pendingCanvasRegion) return;
    const q = canvasQuestionDraft.trim();
    if (!q) return;
    const rectSummary = `位置 (${Math.round(pendingCanvasRegion.x * 100)}%, ${Math.round(
      pendingCanvasRegion.y * 100
    )}%) · 区域 ${Math.round(pendingCanvasRegion.w * 100)}%×${Math.round(
      pendingCanvasRegion.h * 100
    )}%`;
    const item: WebPageAnnotationItemDTO = {
      id: `extq_${Date.now()}`,
      index: 1,
      mode: 'region',
      comment: q,
      url: browserState.url,
      rectSummary
    };
    const promptText = buildCanvasRegionPrompt(browserState.title, browserState.url, rectSummary, q);
    onSubmitAnnotations?.(promptText, [item]);
    setPendingCanvasRegion(null);
    setCanvasDragBox(null);
    setCanvasQuestionDraft('');
    setCanvasRegionMode(false);
    onNotify('已将外部网页框选提问填入对话输入框');
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!browserState?.active || canvasRegionMode) return;
    e.preventDefault();
    wheelAccumRef.current += e.deltaY;
    if (wheelTimerRef.current !== null) {
      window.clearTimeout(wheelTimerRef.current);
    }
    wheelTimerRef.current = window.setTimeout(() => {
      const delta = Math.round(wheelAccumRef.current);
      wheelAccumRef.current = 0;
      wheelTimerRef.current = null;
      if (delta !== 0 && !busy) {
        void runAction({ action: 'scroll', deltaY: delta }, '正在滚动页面…');
      }
    }, 170);
  };

  const handleQuickTypeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = typeInput;
    if (!text.trim() || !browserState?.active || busy) return;
    setTypeInput('');
    void runAction({ action: 'type', text, pressEnter: true }, '正在输入并提交…');
  };

  const handleCloseNativeTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    webviewRefs.current.delete(tabId);
    setNativeTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (activeNativeTabId === tabId) {
        setActiveNativeTabId(next.length > 0 ? next[next.length - 1]!.id : null);
      }
      return next;
    });
  };

  const active = Boolean(browserState?.active);
  const currentExternalUrl = isNativeWebviewMode ? activeNativeTab?.url || '' : browserState?.url || '';
  const canExternalOpen =
    (isNativeWebviewMode || active) && /^https?:\/\//i.test(currentExternalUrl);
  const showTabStrip = htmlTabs.length > 0 || externalTabs.length > 0 || nativeTabs.length > 0;
  const canCreateExternalTab =
    (desktopNative && !useAiBrowserView
      ? nativeTabs.length < MAX_EXTERNAL_TABS
      : externalTabs.length < MAX_EXTERNAL_TABS) && !busy;

  // Compute clamped popover position for HTML annotation
  const htmlPopoverStyle = useMemo<React.CSSProperties>(() => {
    if (!pendingHtmlPick) return {};
    const stageW = iframeStageRef.current?.clientWidth || 440;
    const stageH = iframeStageRef.current?.clientHeight || 480;
    const popW = Math.min(310, Math.max(240, stageW - 24));
    const popH = 186;
    const desiredLeft = pendingHtmlPick.rect.x + 8;
    const desiredTop = pendingHtmlPick.rect.y + pendingHtmlPick.rect.height + 10;
    const left = Math.max(10, Math.min(stageW - popW - 10, desiredLeft));
    const top =
      desiredTop + popH <= stageH - 10
        ? Math.max(10, desiredTop)
        : Math.max(10, Math.min(stageH - popH - 10, pendingHtmlPick.rect.y - popH - 10));
    return { left, top, width: popW };
  }, [pendingHtmlPick]);

  return (
    <div className="sb-root">
      {/* Compact Coexisting Multi-Tab Strip (Project HTML Tabs + External Web Tabs) */}
      {showTabStrip && (
        <div className="sb-tabstrip" role="tablist" aria-label="浏览器标签页">
          <div className="sb-tabstrip-scroll">
            {htmlTabs.map((tab) => {
              const isCurrent = isHtmlMode && activeHtmlTab?.id === tab.id;
              const annCount = (htmlAnnotationsByTab[tab.id] || []).length;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isCurrent}
                  className={`sb-tab-pill is-html ${isCurrent ? 'active' : ''}`}
                  title={`项目网页预览：${tab.fileName}`}
                  onClick={() => {
                    setActiveHtmlTabId(tab.id);
                    setViewMode('html');
                    setPendingHtmlPick(null);
                  }}
                >
                  <FileCode size={12} className="sb-tab-ico" />
                  <span className="sb-tab-label">{tab.fileName}</span>
                  {annCount > 0 && <span className="sb-tab-badge">{annCount}</span>}
                  <button
                    type="button"
                    className="sb-tab-close"
                    aria-label={`关闭 ${tab.fileName}`}
                    onClick={(e) => handleCloseHtmlTab(tab.id, e)}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}

            {nativeTabs.map((tab) => {
              const isCurrent = isNativeWebviewMode && activeNativeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isCurrent}
                  className={`sb-tab-pill is-web ${isCurrent ? 'active' : ''}`}
                  title={tab.url ? `${tab.title}\n${tab.url}` : tab.title}
                  onClick={() => {
                    setViewMode('external');
                    setUseAiBrowserView(false);
                    setActiveNativeTabId(tab.id);
                    setUrlInput(tab.url || '');
                  }}
                >
                  {tab.loading ? (
                    <Loader2 size={11} className="spin sb-tab-ico" />
                  ) : (
                    <Globe size={11} className="sb-tab-ico" />
                  )}
                  <span className="sb-tab-label">{tab.title || '新标签页'}</span>
                  <button
                    type="button"
                    className="sb-tab-close"
                    aria-label={`关闭标签页 ${tab.title}`}
                    onClick={(e) => handleCloseNativeTab(tab.id, e)}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}

            {externalTabs.map((tab) => {
              const isCurrent = !isHtmlMode && !isNativeWebviewMode && tab.active;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isCurrent}
                  className={`sb-tab-pill is-web ${isCurrent ? 'active' : ''}`}
                  title={tab.url ? `${tab.title}\n${tab.url}` : tab.title}
                  onClick={() => {
                    setViewMode('external');
                    if (desktopNative) setUseAiBrowserView(true);
                    if (!tab.active && !busy) {
                      void runAction({ action: 'switch_tab', tabId: tab.id }, '正在切换标签页…');
                    }
                  }}
                >
                  {tab.loading ? (
                    <Loader2 size={11} className="spin sb-tab-ico" />
                  ) : (
                    <Globe size={11} className="sb-tab-ico" />
                  )}
                  <span className="sb-tab-label">{tab.title || '新标签页'}</span>
                  <button
                    type="button"
                    className="sb-tab-close"
                    aria-label={`关闭标签页 ${tab.title}`}
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void runAction({ action: 'close_tab', tabId: tab.id }, '正在关闭标签页…');
                    }}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="icon-btn sb-tab-add-btn"
            disabled={!canCreateExternalTab}
            title={
              externalTabs.length >= MAX_EXTERNAL_TABS
                ? `最多同时打开 ${MAX_EXTERNAL_TABS} 个外部网页标签页`
                : '新建外部网页标签页'
            }
            aria-label="新建标签页"
            onClick={() => {
              setViewMode('external');
              if (desktopNative && !useAiBrowserView) {
                const newId = `nat_${Date.now()}`;
                setNativeTabs((prev) => [
                  ...prev.slice(-(MAX_EXTERNAL_TABS - 1)),
                  {
                    id: newId,
                    initialUrl: 'https://www.moe.gov.cn',
                    url: 'https://www.moe.gov.cn',
                    title: '教育部官网',
                    loading: true,
                    canGoBack: false,
                    canGoForward: false
                  }
                ]);
                setActiveNativeTabId(newId);
                setUrlInput('https://www.moe.gov.cn');
              } else {
                void runAction({ action: 'new_tab' }, '正在新建标签页…');
              }
            }}
          >
            <Plus size={13} />
          </button>
        </div>
      )}

      {/* Top Toolbar: Mode A (Project HTML) vs Mode B (External Browser) */}
      {isHtmlMode && activeHtmlTab ? (
        <div className="sb-toolbar sb-html-toolbar">
          <button
            type="button"
            className="icon-btn sb-icon-btn"
            title="重新加载当前项目网页"
            aria-label="刷新项目网页"
            onClick={() => {
              setHtmlTabs((prev) =>
                prev.map((t) => (t.id === activeHtmlTab.id ? { ...t, reloadNonce: Date.now() } : t))
              );
            }}
          >
            <RotateCw size={13} />
          </button>

          <div className="sb-html-addr" title={`实时同源预览 · ${activeHtmlTab.fileName}`}>
            <FileCode size={13} className="sb-html-addr-ico" />
            <span className="sb-html-addr-name">{activeHtmlTab.fileName}</span>
            <span className="sb-html-live-tag">实时预览</span>
          </div>

          <button
            type="button"
            className={`btn xs sb-annotate-toggle ${annotateEnabled ? 'active' : ''}`}
            title={annotateEnabled ? '退出网页标注模式（恢复页面原生交互）' : '开启点选元素/框选区域标注评论'}
            onClick={() => {
              setAnnotateEnabled((v) => {
                const next = !v;
                if (!next) {
                  setPendingHtmlPick(null);
                  setHtmlCommentDraft('');
                }
                return next;
              });
            }}
          >
            <MessageSquarePlus size={12} />
            <span>标注评论</span>
            {currentHtmlAnnotations.length > 0 && (
              <span className="sb-annotate-count">{currentHtmlAnnotations.length}</span>
            )}
          </button>

          <button
            type="button"
            className="icon-btn sb-icon-btn"
            title="在新窗口打开此网页预览"
            aria-label="新窗口打开网页"
            onClick={() => {
              window.open(
                api.getProjectFileRawPreviewUrl(activeHtmlTab.projectId, activeHtmlTab.fileId, activeHtmlTab.reloadNonce),
                '_blank',
                'noopener,noreferrer'
              );
            }}
          >
            <ExternalLink size={13} />
          </button>
        </div>
      ) : (
        <div className="sb-toolbar">
          <div className="sb-nav-btns">
            <button
              type="button"
              className="icon-btn sb-icon-btn"
              disabled={
                isNativeWebviewMode
                  ? !activeNativeTab?.canGoBack
                  : !active || !browserState?.canGoBack || busy
              }
              title="后退"
              aria-label="后退"
              onClick={() => {
                if (isNativeWebviewMode && activeNativeTab) {
                  webviewRefs.current.get(activeNativeTab.id)?.goBack();
                } else {
                  void runAction({ action: 'back' }, '正在后退…');
                }
              }}
            >
              <ArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="icon-btn sb-icon-btn"
              disabled={
                isNativeWebviewMode
                  ? !activeNativeTab?.canGoForward
                  : !active || !browserState?.canGoForward || busy
              }
              title="前进"
              aria-label="前进"
              onClick={() => {
                if (isNativeWebviewMode && activeNativeTab) {
                  webviewRefs.current.get(activeNativeTab.id)?.goForward();
                } else {
                  void runAction({ action: 'forward' }, '正在前进…');
                }
              }}
            >
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              className="icon-btn sb-icon-btn"
              disabled={isNativeWebviewMode ? !activeNativeTab : !active || busy}
              title="刷新页面"
              aria-label="刷新页面"
              onClick={() => {
                if (isNativeWebviewMode && activeNativeTab) {
                  webviewRefs.current.get(activeNativeTab.id)?.reload();
                } else {
                  void runAction({ action: 'reload' }, '正在刷新…');
                }
              }}
            >
              <RotateCw size={13} className={busy || activeNativeTab?.loading ? 'spin' : ''} />
            </button>
          </div>

          <form className="sb-url-form" onSubmit={handleAddressSubmit}>
            <Globe size={13} className="sb-url-ico" />
            <input
              type="text"
              className="sb-url-input"
              value={urlInput}
              onFocus={() => setUrlFocused(true)}
              onBlur={() => setUrlFocused(false)}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="输入网址并回车直达（自动补 https://）"
              aria-label="浏览器地址栏"
            />
          </form>

          <div className="sb-nav-btns">
            <button
              type="button"
              className="icon-btn sb-icon-btn"
              disabled={!canExternalOpen}
              title="在新标签页打开当前网址"
              aria-label="外部打开"
              onClick={() => {
                if (canExternalOpen && currentExternalUrl) {
                  window.open(currentExternalUrl, '_blank', 'noopener,noreferrer');
                }
              }}
            >
              <ExternalLink size={13} />
            </button>
            <button
              type="button"
              className={`icon-btn sb-icon-btn ${confirmClearProfile ? 'active' : ''}`}
              disabled={busy}
              title="清除本账号持久登录态与 Cookie"
              aria-label="清除登录态"
              onClick={() => setConfirmClearProfile((v) => !v)}
            >
              <UserX size={13} />
            </button>
            <button
              type="button"
              className="icon-btn danger sb-icon-btn"
              disabled={!active || busy}
              title="关闭浏览器会话并释放内存"
              aria-label="关闭浏览器会话"
              onClick={() => void runAction({ action: 'close' }, '正在关闭浏览器…')}
            >
              <Power size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Confirm Clear Profile Inline Strip */}
      {confirmClearProfile && !isHtmlMode && (
        <div className="sb-confirm-bar" role="status">
          <span className="sb-confirm-text">确定清除当前账号的浏览器持久登录态与网站 Cookie？</span>
          <div className="sb-confirm-actions">
            <button
              type="button"
              className="btn xs danger"
              disabled={busy}
              onClick={() => void runAction({ action: 'clear_profile' }, '正在清除登录态…')}
            >
              确认清除
            </button>
            <button
              type="button"
              className="btn xs ghost"
              onClick={() => setConfirmClearProfile(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Inline Error Banner */}
      {errorMsg && (
        <div className="sb-error-bar" role="alert">
          <AlertCircle size={13} style={{ flexShrink: 0 }} />
          <span className="sb-error-text">{errorMsg}</span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            onClick={() => setErrorMsg(null)}
            aria-label="关闭提示"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE A: Project HTML Native Live Iframe + Visual Annotator        */}
      {/* ================================================================= */}
      {isHtmlMode && activeHtmlTab ? (
        <div className="sb-active-body">
          {annotateEnabled && (
            <div className="sb-annotate-tip-bar">
              <span>标注模式已开启：单击任意元素，或按住鼠标拖拽框选区域即可添加修改意见</span>
              <button
                type="button"
                className="btn xs ghost"
                onClick={() => {
                  setAnnotateEnabled(false);
                  setPendingHtmlPick(null);
                }}
              >
                完成
              </button>
            </div>
          )}

          {htmlUpdatedBanner && (
            <div className="sb-updated-banner" role="status">
              <Check size={13} />
              <span>{htmlUpdatedBanner}</span>
            </div>
          )}

          <div className="sb-iframe-stage" ref={iframeStageRef}>
            <iframe
              key={activeHtmlTab.id}
              ref={iframeRef}
              src={api.getProjectFileRawPreviewUrl(
                activeHtmlTab.projectId,
                activeHtmlTab.fileId,
                activeHtmlTab.reloadNonce
              )}
              title={`项目网页预览：${activeHtmlTab.fileName}`}
              className="sb-html-iframe"
            />

            {/* In-Place Comment Popover after picking element or region */}
            {pendingHtmlPick && (
              <form
                className="sb-annotate-popover"
                style={htmlPopoverStyle}
                onSubmit={handleConfirmHtmlAnnotation}
              >
                <div className="sb-annotate-pop-head">
                  <span className="sb-annotate-pop-tag">
                    {pendingHtmlPick.mode === 'element'
                      ? `元素 <${pendingHtmlPick.tagName || 'el'}>`
                      : `框选区域 ${pendingHtmlPick.rect.width}×${pendingHtmlPick.rect.height}`}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() => {
                      setPendingHtmlPick(null);
                      setHtmlCommentDraft('');
                    }}
                    aria-label="取消评论"
                  >
                    <X size={12} />
                  </button>
                </div>

                {pendingHtmlPick.selector && (
                  <div className="sb-annotate-pop-meta" title={pendingHtmlPick.selector}>
                    {pendingHtmlPick.selector}
                  </div>
                )}
                {pendingHtmlPick.elementText && (
                  <div className="sb-annotate-pop-quote">「{pendingHtmlPick.elementText}」</div>
                )}

                <textarea
                  className="sb-annotate-pop-input"
                  rows={2}
                  autoFocus
                  value={htmlCommentDraft}
                  onChange={(e) => setHtmlCommentDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setPendingHtmlPick(null);
                      setHtmlCommentDraft('');
                    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                      e.preventDefault();
                      if (htmlCommentDraft.trim()) {
                        handleConfirmHtmlAnnotation(e);
                      }
                    }
                  }}
                  placeholder="输入修改意见，回车添加（如：增大字号、改成暖金色按钮）"
                />

                <div className="sb-annotate-pop-foot">
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => {
                      setPendingHtmlPick(null);
                      setHtmlCommentDraft('');
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn xs primary"
                    disabled={!htmlCommentDraft.trim()}
                  >
                    添加评论 {formatCircledIndex(currentHtmlAnnotations.length + 1)}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Queued Annotations Dock + Submit to AI */}
          {currentHtmlAnnotations.length > 0 ? (
            <div className="sb-ann-dock">
              <div className="sb-ann-dock-head">
                <span className="sb-ann-dock-title">
                  已标注 {currentHtmlAnnotations.length} 条修改意见
                </span>
                <button
                  type="button"
                  className="btn xs ghost"
                  onClick={handleClearHtmlAnnotations}
                >
                  清空
                </button>
              </div>
              <div className="sb-ann-list">
                {currentHtmlAnnotations.map(({ item }) => (
                  <div key={item.id} className="sb-ann-row">
                    <span className="sb-ann-num">{item.index}</span>
                    <div className="sb-ann-body">
                      <div className="sb-ann-target">
                        {item.mode === 'element'
                          ? `<${item.tagName || 'el'}> ${item.selector || ''}`
                          : `框选区域 ${item.rectSummary || ''}`}
                      </div>
                      <div className="sb-ann-comment">{item.comment}</div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn danger"
                      style={{ width: 22, height: 22 }}
                      title="删除此条评论"
                      aria-label="删除评论"
                      onClick={() => handleDeleteHtmlAnnotation(item.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="sb-ann-dock-foot">
                <button
                  type="button"
                  className="btn sm primary sb-ann-submit-btn"
                  onClick={handleSubmitHtmlAnnotations}
                >
                  <Send size={12} />
                  打包发给 AI 修改（{currentHtmlAnnotations.length} 条）
                </button>
              </div>
            </div>
          ) : (
            <div className="sb-html-footer">
              <span className="sb-html-footer-tip">
                原生同源渲染 · AI 修改文件后自动热刷新
              </span>
              <div className="sb-html-footer-actions">
                <button
                  type="button"
                  className="btn xs"
                  onClick={() =>
                    onSummarizePage?.({
                      url: `telo://project/${activeHtmlTab.fileName}`,
                      title: activeHtmlTab.fileName
                    })
                  }
                >
                  <Sparkles size={11} />
                  让 AI 评审此页
                </button>
                {htmlProjectFiles.length > 1 && (
                  <select
                    className="sb-html-select"
                    value={activeHtmlTab.fileId}
                    onChange={(e) => {
                      const f = htmlProjectFiles.find((item) => item.id === e.target.value);
                      if (f) openProjectHtmlTab(f);
                    }}
                    aria-label="切换预览项目 HTML 文件"
                  >
                    {htmlProjectFiles.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}
        </div>
      ) : isNativeWebviewMode && activeNativeTab ? (
        /* ================================================================= */
        /* MODE B (DESKTOP): Native Smooth Electron <webview> Multi-Tab      */
        /* ================================================================= */
        <div className="sb-active-body">
          <div className="sb-page-meta">
            <span className="sb-live-dot" title="桌面原生 Chromium 引擎运行中" />
            <span className="sb-page-title" title={activeNativeTab.title || activeNativeTab.url}>
              {activeNativeTab.title || activeNativeTab.url || '新标签页'}
            </span>
            <span className="sb-page-badge is-profile" title="独立持久态登录 Cookie（persist:telo-browser）">
              原生丝滑
            </span>
          </div>

          <div className="sb-native-webview-stage">
            {nativeTabs.map((tab) => (
              <webview
                key={tab.id}
                ref={(el) => attachWebviewEvents(tab.id, el as unknown as ElectronWebviewElement | null)}
                src={tab.initialUrl}
                partition="persist:telo-browser"
                allowpopups={true}
                className="sb-native-webview"
                style={{ display: tab.id === activeNativeTab.id ? 'flex' : 'none' }}
              />
            ))}
          </div>

          <div className="sb-html-footer">
            <span className="sb-html-footer-tip">桌面原生视图 · 持久登录态</span>
            <div className="sb-html-footer-actions">
              <button
                type="button"
                className="btn xs primary"
                onClick={() =>
                  onSummarizePage?.({
                    url: activeNativeTab.url,
                    title: activeNativeTab.title || activeNativeTab.url
                  })
                }
              >
                <Sparkles size={11} />
                让 AI 总结此页
              </button>
            </div>
          </div>
        </div>
      ) : active && browserState?.screenshotDataUrl ? (
        /* ================================================================= */
        /* MODE B: External Webpage Real Chromium Canvas + Region Question   */
        /* ================================================================= */
        <div className="sb-active-body">
          <div className="sb-page-meta">
            <span className="sb-live-dot" title="实时 Chromium 会话运行中" />
            <span className="sb-page-title" title={browserState.title || browserState.url}>
              {browserState.title || browserState.url || '新标签页'}
            </span>
            {browserState.persistentProfile && (
              <span className="sb-page-badge is-profile" title="本账号独立持久化 Cookie 与登录态">
                持久态
              </span>
            )}
            {browserState.elements.length > 0 && (
              <span className="sb-page-badge" title="支持 e1~e40 短编号精准操控">
                e1~e{browserState.elements.length}
              </span>
            )}
            <button
              type="button"
              className={`btn xs sb-region-btn ${canvasRegionMode ? 'active' : ''}`}
              title={canvasRegionMode ? '退出框选提问模式' : '框选画面区域并向 AI 提问'}
              onClick={() => {
                setCanvasRegionMode((v) => {
                  const next = !v;
                  if (!next) {
                    setCanvasDragOrigin(null);
                    setCanvasDragBox(null);
                    setPendingCanvasRegion(null);
                  }
                  return next;
                });
              }}
            >
              <Crop size={11} />
              <span>框选提问</span>
            </button>
          </div>

          {/* Human Takeover Alert Banner (Login / CAPTCHA / Security Verification) */}
          {browserState.needsHumanTakeover && (
            <div className="sb-takeover-bar" role="alert">
              <ShieldAlert size={15} className="sb-takeover-ico" />
              <div className="sb-takeover-body">
                <div className="sb-takeover-title">需要您亲自操作以完成登录或验证</div>
                <div className="sb-takeover-desc">
                  {browserState.humanTakeoverReason ||
                    '检测到登录框或安全人机校验，请直接在下方画面中点击并输入完成操作，完成后可继续交给 AI。'}
                </div>
              </div>
            </div>
          )}

          {browserState.lastActionHint && !browserState.needsHumanTakeover && (
            <div className="sb-action-hint">{browserState.lastActionHint}</div>
          )}

          <div
            className="sb-viewport-wrap"
            onWheel={handleStageWheel}
            title={
              canvasRegionMode
                ? '按住鼠标拖拽框选画面区域向 AI 提问'
                : '点击画面可交互，滚轮可上下滚动页面'
            }
          >
            <div
              ref={canvasStageRef}
              className={`sb-viewport-stage ${canvasRegionMode ? 'is-region-mode' : ''}`}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
            >
              <img
                src={browserState.screenshotDataUrl}
                alt={browserState.title || '浏览器实时画面'}
                className="sb-viewport-img"
                draggable={false}
                onClick={handleCanvasClick}
              />

              {clickRipple && (
                <span
                  key={clickRipple.id}
                  className="sb-click-ripple"
                  style={{ left: `${clickRipple.xPct}%`, top: `${clickRipple.yPct}%` }}
                />
              )}

              {(canvasDragBox || pendingCanvasRegion) && (
                <div
                  className="sb-region-box"
                  style={{
                    left: `${(pendingCanvasRegion || canvasDragBox)!.x * 100}%`,
                    top: `${(pendingCanvasRegion || canvasDragBox)!.y * 100}%`,
                    width: `${(pendingCanvasRegion || canvasDragBox)!.w * 100}%`,
                    height: `${(pendingCanvasRegion || canvasDragBox)!.h * 100}%`
                  }}
                />
              )}

              {busy && (
                <div className="sb-loading-pill">
                  <Loader2 size={12} className="spin" />
                  <span>{busyLabel || '正在同步画面…'}</span>
                </div>
              )}
            </div>

            {pendingCanvasRegion && (
              <form className="sb-canvas-q-card" onSubmit={handleSubmitCanvasRegionQuestion}>
                <div className="sb-annotate-pop-head">
                  <span className="sb-annotate-pop-tag">
                    已框选区域 ({Math.round(pendingCanvasRegion.x * 100)}%,{' '}
                    {Math.round(pendingCanvasRegion.y * 100)}%) ·{' '}
                    {Math.round(pendingCanvasRegion.w * 100)}%×
                    {Math.round(pendingCanvasRegion.h * 100)}%
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() => {
                      setPendingCanvasRegion(null);
                      setCanvasDragBox(null);
                    }}
                    aria-label="取消框选提问"
                  >
                    <X size={12} />
                  </button>
                </div>
                <textarea
                  className="sb-annotate-pop-input"
                  rows={2}
                  autoFocus
                  value={canvasQuestionDraft}
                  onChange={(e) => setCanvasQuestionDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setPendingCanvasRegion(null);
                      setCanvasDragBox(null);
                    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                      e.preventDefault();
                      if (canvasQuestionDraft.trim()) handleSubmitCanvasRegionQuestion(e);
                    }
                  }}
                  placeholder="输入针对该区域的问题（如：帮我解读这里的数据或步骤）"
                />
                <div className="sb-annotate-pop-foot">
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => {
                      setPendingCanvasRegion(null);
                      setCanvasDragBox(null);
                    }}
                  >
                    重选
                  </button>
                  <button
                    type="submit"
                    className="btn xs primary"
                    disabled={!canvasQuestionDraft.trim()}
                  >
                    <Send size={11} />
                    填入对话提问
                  </button>
                </div>
              </form>
            )}

            <div className="sb-viewport-hint">
              {canvasRegionMode
                ? '在画面上按住拖拽框选任意区域，松开后写下问题一键发回对话'
                : '直接点击画面按钮或输入框即可操作 · 支持滚轮上下滚动与多标签切换'}
            </div>
          </div>

          {/* Bottom Quick Input + AI Summarize + HTML Switcher */}
          <div className="sb-bottom-bar">
            <form className="sb-type-form" onSubmit={handleQuickTypeSubmit}>
              <input
                type="text"
                className="sb-type-input"
                value={typeInput}
                disabled={busy}
                onChange={(e) => setTypeInput(e.target.value)}
                placeholder="点中网页输入框后，在此键入文字并回车发送…"
                aria-label="向网页输入文字"
              />
              <button
                type="submit"
                className="btn xs sb-type-send"
                disabled={!typeInput.trim() || busy}
                title="发送文字并回车"
              >
                <CornerDownLeft size={12} />
                输入
              </button>
            </form>

            <div className="sb-quick-footer">
              <button
                type="button"
                className="btn xs primary sb-summarize-btn"
                onClick={() =>
                  onSummarizePage?.({
                    url: browserState.url,
                    title: browserState.title || browserState.url
                  })
                }
              >
                <Sparkles size={12} />
                让 AI 总结此页
              </button>
              {htmlProjectFiles.length > 0 && (
                <select
                  className="sb-html-select"
                  value=""
                  onChange={(e) => {
                    const f = htmlProjectFiles.find((item) => item.id === e.target.value);
                    if (f) openProjectHtmlTab(f);
                  }}
                  aria-label="预览项目 HTML 文件"
                >
                  <option value="">预览项目网页…</option>
                  {htmlProjectFiles.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ================================================================= */
        /* EMPTY GUIDE: Quick Sites + Native Project HTML Preview Cards      */
        /* ================================================================= */
        <div className="sb-empty-wrap">
          <div className="sb-empty-hero">
            <div className="sb-empty-icon">
              {busy ? <Loader2 size={22} className="spin" /> : <Globe size={22} />}
            </div>
            <h4 className="sb-empty-title">{busy ? busyLabel || '正在启动浏览器…' : '内嵌两用浏览器'}</h4>
            <p className="sb-empty-desc">
              支持原生实时预览并标注修改项目 HTML 网页，也可访问外部网站（支持多标签、持久登录态与 AI 精准操控）。
            </p>
          </div>

          <div className="sb-section">
            <div className="sb-section-label">
              项目网页实时预览与标注改稿{project ? ` · ${project.name}` : ''}
            </div>
            {htmlProjectFiles.length > 0 ? (
              <div className="sb-html-list">
                {htmlProjectFiles.map((file) => (
                  <button
                    key={file.id}
                    type="button"
                    className="sb-html-card"
                    onClick={() => openProjectHtmlTab(file)}
                  >
                    <FileCode size={15} className="sb-html-ico" />
                    <span className="sb-html-name" title={file.name}>
                      {file.name}
                    </span>
                    <span className="sb-html-action">实时预览</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="sb-html-empty">
                {project
                  ? '当前项目暂无 .html 产物文件，生成网页或原型后可直接在此原生实时预览并点选元素标注修改。'
                  : '绑定含 .html 网页产物的项目后，可在此原生实时渲染预览并与对话联动改稿。'}
              </div>
            )}
          </div>

          <div className="sb-section">
            <div className="sb-section-label">高校常用入口</div>
            <div className="sb-quick-pills">
              {QUICK_SITES.map((site) => (
                <button
                  key={site.url}
                  type="button"
                  className="sb-quick-pill"
                  disabled={busy}
                  onClick={() => void handleOpenUrl(site.url)}
                >
                  <Globe size={12} />
                  <span>{site.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
