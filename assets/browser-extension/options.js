const statusBox = document.getElementById('statusBox');
const serverInput = document.getElementById('serverInput');
const codeInput = document.getElementById('codeInput');
const detectBtn = document.getElementById('detectBtn');
const pairBtn = document.getElementById('pairBtn');
const unpairBtn = document.getElementById('unpairBtn');

function setStatus(text, kind = '') {
  statusBox.textContent = text;
  statusBox.className = kind ? `status ${kind}` : 'status';
}

async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: 'get-state' });
  if (!state?.ok) return;
  if (state.serverUrl) serverInput.value = state.serverUrl;
  if (state.paired) {
    setStatus(
      state.connected
        ? `已连接至本机 Telo（${state.serverUrl}）。现在点击任意网页右上角的 Telo 扩展图标即可授权标签页。`
        : `已配对（${state.serverUrl}），等待本机 Telo 桌面端启动后自动重连。`,
      state.connected ? 'ok' : ''
    );
    unpairBtn.style.display = 'inline-block';
  } else {
    setStatus('尚未配对。请在 Telo「设置 → 外部连接」中生成配对码后填入下方。');
    unpairBtn.style.display = 'none';
  }
}

detectBtn.addEventListener('click', async () => {
  setStatus('正在扫描本机 Telo 服务…');
  const res = await chrome.runtime.sendMessage({ type: 'detect-server' });
  if (res?.serverUrl) {
    serverInput.value = res.serverUrl;
    setStatus(`已自动发现本机 Telo：${res.serverUrl}`, 'ok');
  } else {
    setStatus('未探测到正在运行的 Telo 桌面端，请先打开 Telo 或手动粘贴连接地址。', 'err');
  }
});

pairBtn.addEventListener('click', async () => {
  const code = codeInput.value.trim();
  if (!code) {
    setStatus('请先输入 6 位配对码。', 'err');
    return;
  }
  pairBtn.disabled = true;
  setStatus('正在配对…');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'pair',
      serverUrl: serverInput.value.trim(),
      code
    });
    if (!res?.ok) {
      setStatus(res?.error || '配对失败', 'err');
    } else {
      codeInput.value = '';
      setStatus(`配对成功（${res.serverUrl}）！打开任意网页点击扩展图标即可交给 Telo 操作。`, 'ok');
      await refresh();
    }
  } finally {
    pairBtn.disabled = false;
  }
});

unpairBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'unpair' });
  setStatus('已解除配对。');
  await refresh();
});

void refresh();
