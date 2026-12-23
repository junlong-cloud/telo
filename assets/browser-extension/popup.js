const statusBadge = document.getElementById('statusBadge');
const tabTitleEl = document.getElementById('tabTitle');
const tabUrlEl = document.getElementById('tabUrl');
const toggleBtn = document.getElementById('toggleBtn');
const msgEl = document.getElementById('msg');
const countText = document.getElementById('countText');
const optionsBtn = document.getElementById('optionsBtn');

let currentTab = null;

function showMsg(text) {
  if (!text) {
    msgEl.style.display = 'none';
    return;
  }
  msgEl.textContent = text;
  msgEl.style.display = 'block';
}

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;
  tabTitleEl.textContent = currentTab?.title || '未检测到网页标签';
  tabUrlEl.textContent = currentTab?.url || '';

  const state = await chrome.runtime.sendMessage({ type: 'get-state' });
  if (!state?.ok) return;

  if (!state.paired) {
    statusBadge.textContent = '未配对';
    statusBadge.className = 'badge';
    toggleBtn.textContent = '去配对本机 Telo';
    toggleBtn.className = 'btn primary';
    countText.textContent = '尚未配对';
    return;
  }

  statusBadge.textContent = state.connected ? '已连接' : '待重连';
  statusBadge.className = state.connected ? 'badge on' : 'badge';
  countText.textContent = `已授权 ${(state.tabs || []).length} 个标签页`;

  const isAuth = Boolean(currentTab && (state.tabs || []).some((t) => t.tabId === currentTab.id));
  if (isAuth) {
    toggleBtn.textContent = '收回 Telo 控制权';
    toggleBtn.className = 'btn danger';
  } else {
    toggleBtn.textContent = '将当前标签页交给 Telo';
    toggleBtn.className = 'btn primary';
  }
}

toggleBtn.addEventListener('click', async () => {
  showMsg('');
  const state = await chrome.runtime.sendMessage({ type: 'get-state' });
  if (!state?.paired) {
    chrome.runtime.openOptionsPage();
    return;
  }
  const res = await chrome.runtime.sendMessage({ type: 'toggle-tab', tab: currentTab });
  if (!res?.ok) {
    showMsg(res?.error || '操作失败');
    return;
  }
  await refresh();
});

optionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

void refresh();
