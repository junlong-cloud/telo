// Telo Browser Bridge (MV3 Service Worker)
// Connects to local Telo desktop loopback server via Bearer-authenticated SSE stream
// and only interacts with tabs explicitly handed over by the user.

const STORAGE_KEY = 'teloExtConfig';
const DEFAULT_SCAN_PORTS = [3180, 3181, 3182, 3183, 3184, 3185, 3100];

let config = { serverUrl: '', token: '' };
let connected = false;
let streamAbort = null;
let reconnectTimer = null;
/** @type {Map<number, { tabId: number, url: string, title: string, authorizedAt: string }>} */
const authorizedTabs = new Map();
let activeTabId = null;

async function loadConfig() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  const saved = res[STORAGE_KEY] || {};
  config = {
    serverUrl: typeof saved.serverUrl === 'string' ? saved.serverUrl.replace(/\/+$/, '') : '',
    token: typeof saved.token === 'string' ? saved.token : ''
  };
}

async function saveConfig(next) {
  config = {
    serverUrl: (next.serverUrl || '').replace(/\/+$/, ''),
    token: next.token || ''
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: config });
}

function updateBadge() {
  const count = authorizedTabs.size;
  if (!config.token) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  if (!connected) {
    chrome.action.setBadgeBackgroundColor({ color: '#9ca3af' });
    chrome.action.setBadgeText({ text: '!' });
    return;
  }
  if (count > 0) {
    chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    chrome.action.setBadgeText({ text: String(count) });
  } else {
    chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
    chrome.action.setBadgeText({ text: 'ON' });
  }
}

async function syncTabsToServer() {
  if (!config.serverUrl || !config.token || !connected) return;
  try {
    await fetch(`${config.serverUrl}/api/browser-ext/tabs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.token}`
      },
      body: JSON.stringify({
        tabs: Array.from(authorizedTabs.values()),
        activeTabId
      })
    });
  } catch {
    // will resync on reconnect
  }
}

async function postCommandResult(requestId, ok, data, error) {
  if (!config.serverUrl || !config.token) return;
  try {
    await fetch(`${config.serverUrl}/api/browser-ext/result`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.token}`
      },
      body: JSON.stringify({ requestId, ok, data, error })
    });
  } catch {
    // ignore network race on shutdown
  }
}

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (!config.serverUrl || !config.token) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectStream();
  }, delayMs);
}

async function connectStream() {
  if (streamAbort) {
    try {
      streamAbort.abort();
    } catch {
      // ignore
    }
    streamAbort = null;
  }
  if (!config.serverUrl || !config.token) {
    connected = false;
    updateBadge();
    return;
  }

  const controller = new AbortController();
  streamAbort = controller;
  try {
    const resp = await fetch(`${config.serverUrl}/api/browser-ext/stream`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: 'text/event-stream'
      },
      signal: controller.signal
    });
    if (resp.status === 401 || resp.status === 403) {
      connected = false;
      updateBadge();
      return;
    }
    if (!resp.ok || !resp.body) {
      connected = false;
      updateBadge();
      scheduleReconnect(4000);
      return;
    }

    connected = true;
    updateBadge();
    void syncTabsToServer();

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let eventName = 'message';
    let dataLines = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line === '') {
          if (dataLines.length > 0) {
            const payloadStr = dataLines.join('\n');
            const ev = eventName;
            eventName = 'message';
            dataLines = [];
            if (ev === 'command') {
              try {
                const cmd = JSON.parse(payloadStr);
                void handleBridgeCommand(cmd);
              } catch {
                // ignore malformed payload
              }
            }
          } else {
            eventName = 'message';
          }
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
    }
  } catch {
    // stream dropped or aborted
  } finally {
    if (streamAbort === controller) {
      streamAbort = null;
      connected = false;
      updateBadge();
      scheduleReconnect(3000);
    }
  }
}

function isRestrictedUrl(url) {
  return !url || !/^https?:\/\//i.test(url);
}

// Executed inside the authorized web page via chrome.scripting.executeScript
function pageSnapshotAndAction(op, params) {
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function collectSnapshot() {
    const candidates = Array.from(
      document.querySelectorAll(
        'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="tab"], [contenteditable="true"]'
      )
    ).filter(isVisible);
    const elements = [];
    let idx = 1;
    for (const el of candidates) {
      if (idx > 48) break;
      const ref = `e${idx++}`;
      try {
        el.setAttribute('data-telo-ref', ref);
      } catch {
        // ignore readonly nodes
      }
      const tag = (el.tagName || '').toLowerCase();
      const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);
      elements.push({
        ref,
        tag,
        role: el.getAttribute('role') || '',
        text,
        placeholder: el.getAttribute('placeholder') || undefined,
        href: tag === 'a' ? el.href || undefined : undefined,
        inputType: tag === 'input' ? el.type || 'text' : undefined,
        valuePreview:
          tag === 'input' || tag === 'textarea' || tag === 'select'
            ? String(el.value || '').slice(0, 60)
            : undefined
      });
    }
    const rawText = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    return {
      url: location.href,
      title: document.title || location.href,
      content: rawText.slice(0, 24000),
      elements
    };
  }

  function findTarget(p) {
    if (p && p.ref) {
      const byRef = document.querySelector(`[data-telo-ref="${CSS.escape(String(p.ref).trim().toLowerCase())}"]`);
      if (byRef) return byRef;
    }
    if (p && p.selector) {
      const bySel = document.querySelector(String(p.selector));
      if (bySel) return bySel;
    }
    if (p && p.text) {
      const needle = String(p.text).trim().toLowerCase();
      const all = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"], [role="tab"], label, span, div'));
      for (const el of all) {
        if (!isVisible(el)) continue;
        const t = (el.innerText || '').trim().toLowerCase();
        if (t === needle || (t.length <= 60 && t.includes(needle))) return el;
      }
    }
    return null;
  }

  if (op === 'click') {
    const target = findTarget(params);
    if (!target) {
      return { __err: '未在当前页面找到要点击的目标元素，请先重新读取页面元素编号' };
    }
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    target.click();
    return collectSnapshot();
  }

  if (op === 'type') {
    let target = findTarget(params);
    if (!target) {
      const active = document.activeElement;
      if (active && (/^(INPUT|TEXTAREA)$/.test(active.tagName) || active.isContentEditable)) {
        target = active;
      } else {
        target = document.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea');
      }
    }
    if (!target) {
      return { __err: '未在当前页面找到可输入的输入框' };
    }
    target.focus();
    const text = String(params?.text ?? '');
    if (target.isContentEditable) {
      target.textContent = text;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    } else {
      const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(target, text);
      else target.value = text;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (params?.pressEnter) {
      const evInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      target.dispatchEvent(new KeyboardEvent('keydown', evInit));
      target.dispatchEvent(new KeyboardEvent('keypress', evInit));
      target.dispatchEvent(new KeyboardEvent('keyup', evInit));
      if (target.form && typeof target.form.requestSubmit === 'function') {
        try {
          target.form.requestSubmit();
        } catch {
          // ignore
        }
      }
    }
    return collectSnapshot();
  }

  if (op === 'scroll') {
    const dy = Number(params?.deltaY) || 420;
    window.scrollBy({ top: dy, behavior: 'instant' });
    return collectSnapshot();
  }

  return collectSnapshot();
}

async function waitTabComplete(tabId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);
    function listener(updatedId, info) {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function captureTabScreenshot(tab) {
  try {
    if (!tab || !tab.active) return null;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 72 });
    return dataUrl || null;
  } catch {
    return null;
  }
}

async function handleBridgeCommand(cmd) {
  const { requestId, tabId, op, params } = cmd || {};
  if (!requestId || !tabId) return;
  if (!authorizedTabs.has(tabId)) {
    await postCommandResult(requestId, false, null, '该标签页尚未授权或已被收回控制权');
    return;
  }

  try {
    let tab = await chrome.tabs.get(tabId);
    if (!tab) {
      authorizedTabs.delete(tabId);
      await syncTabsToServer();
      await postCommandResult(requestId, false, null, '目标标签页已关闭');
      return;
    }

    if (op === 'navigate' && params?.url) {
      await chrome.tabs.update(tabId, { url: String(params.url) });
      await waitTabComplete(tabId, 14000);
      tab = await chrome.tabs.get(tabId);
    } else if (op === 'back') {
      await chrome.tabs.goBack(tabId);
      await waitTabComplete(tabId, 8000);
      tab = await chrome.tabs.get(tabId);
    } else if (op === 'forward') {
      await chrome.tabs.goForward(tabId);
      await waitTabComplete(tabId, 8000);
      tab = await chrome.tabs.get(tabId);
    } else if (op === 'reload') {
      await chrome.tabs.reload(tabId);
      await waitTabComplete(tabId, 10000);
      tab = await chrome.tabs.get(tabId);
    }

    if (isRestrictedUrl(tab.url)) {
      await postCommandResult(requestId, false, null, '无法操作浏览器内置受限页面（如 chrome:// 或扩展页）');
      return;
    }

    const scriptOp = op === 'click' || op === 'type' || op === 'scroll' ? op : 'read';
    const execResults = await chrome.scripting.executeScript({
      target: { tabId },
      func: pageSnapshotAndAction,
      args: [scriptOp, params || {}]
    });
    const out = execResults?.[0]?.result || {};
    if (out.__err) {
      await postCommandResult(requestId, false, null, String(out.__err));
      return;
    }

    const screenshotDataUrl = await captureTabScreenshot(tab);
    const updatedTab = {
      tabId,
      url: out.url || tab.url || '',
      title: out.title || tab.title || '',
      authorizedAt: authorizedTabs.get(tabId)?.authorizedAt || new Date().toISOString()
    };
    authorizedTabs.set(tabId, updatedTab);
    void syncTabsToServer();

    await postCommandResult(requestId, true, {
      ...out,
      screenshotDataUrl
    });
  } catch (err) {
    await postCommandResult(
      requestId,
      false,
      null,
      err instanceof Error ? err.message : '执行页面操作失败'
    );
  }
}

async function detectLocalTeloServer() {
  for (const port of DEFAULT_SCAN_PORTS) {
    const candidate = `http://127.0.0.1:${port}`;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 900);
      const r = await fetch(`${candidate}/api/browser-ext/ping`, { signal: ctrl.signal });
      clearTimeout(t);
      if (r.ok) {
        const j = await r.json();
        if (j?.brand === 'Telo' && j?.extBridge) {
          return candidate;
        }
      }
    } catch {
      // try next port
    }
  }
  return '';
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (authorizedTabs.delete(tabId)) {
    if (activeTabId === tabId) {
      activeTabId = Array.from(authorizedTabs.keys())[0] ?? null;
    }
    updateBadge();
    void syncTabsToServer();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!authorizedTabs.has(tabId)) return;
  if (changeInfo.title || changeInfo.url) {
    const prev = authorizedTabs.get(tabId);
    authorizedTabs.set(tabId, {
      tabId,
      url: tab.url || prev.url,
      title: tab.title || prev.title,
      authorizedAt: prev.authorizedAt
    });
    void syncTabsToServer();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (!config.serverUrl && !config.token) {
      await loadConfig();
    }
    if (msg?.type === 'get-state') {
      sendResponse({
        ok: true,
        serverUrl: config.serverUrl,
        paired: Boolean(config.token),
        connected,
        activeTabId,
        tabs: Array.from(authorizedTabs.values())
      });
      return;
    }
    if (msg?.type === 'detect-server') {
      const detected = await detectLocalTeloServer();
      sendResponse({ ok: true, serverUrl: detected });
      return;
    }
    if (msg?.type === 'pair') {
      let serverUrl = String(msg.serverUrl || '').trim().replace(/\/+$/, '');
      if (!serverUrl) {
        serverUrl = await detectLocalTeloServer();
      }
      if (!serverUrl) {
        sendResponse({ ok: false, error: '未自动探测到本机 Telo 服务，请粘贴 Telo 设置页显示的本机连接地址' });
        return;
      }
      const resp = await fetch(`${serverUrl}/api/browser-ext/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: String(msg.code || '').trim(),
          clientName: navigator.userAgent.includes('Edg/') ? 'Microsoft Edge 扩展' : 'Google Chrome 扩展'
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.token) {
        sendResponse({ ok: false, error: data.error || '配对失败，请核对配对码' });
        return;
      }
      await saveConfig({ serverUrl, token: data.token });
      void connectStream();
      sendResponse({ ok: true, serverUrl });
      return;
    }
    if (msg?.type === 'unpair') {
      await saveConfig({ serverUrl: config.serverUrl, token: '' });
      authorizedTabs.clear();
      activeTabId = null;
      if (streamAbort) {
        try {
          streamAbort.abort();
        } catch {
          // ignore
        }
        streamAbort = null;
      }
      connected = false;
      updateBadge();
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === 'toggle-tab') {
      const tab = msg.tab;
      if (!tab || !tab.id) {
        sendResponse({ ok: false, error: '未获取到当前标签页' });
        return;
      }
      if (authorizedTabs.has(tab.id)) {
        authorizedTabs.delete(tab.id);
        if (activeTabId === tab.id) {
          activeTabId = Array.from(authorizedTabs.keys())[0] ?? null;
        }
      } else {
        if (isRestrictedUrl(tab.url)) {
          sendResponse({ ok: false, error: '浏览器内置设置页不支持授权，请切换到普通网页（http/https）' });
          return;
        }
        authorizedTabs.set(tab.id, {
          tabId: tab.id,
          url: tab.url || '',
          title: tab.title || tab.url || `标签页 ${tab.id}`,
          authorizedAt: new Date().toISOString()
        });
        activeTabId = tab.id;
      }
      updateBadge();
      if (!connected && config.token) {
        void connectStream();
      } else {
        await syncTabsToServer();
      }
      sendResponse({
        ok: true,
        authorized: authorizedTabs.has(tab.id),
        tabs: Array.from(authorizedTabs.values())
      });
      return;
    }
    sendResponse({ ok: false, error: '未知消息类型' });
  })().catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : '操作失败' });
  });
  return true;
});

void loadConfig().then(() => {
  updateBadge();
  if (config.serverUrl && config.token) {
    void connectStream();
  }
});
