const serverEl = document.getElementById('server');
const statusEl = document.getElementById('status');

const tokenEl = document.getElementById('token');

async function refresh() {
  const st = await chrome.storage.local.get(['serverUrl', 'extToken']);
  const base = String(st.serverUrl || 'http://localhost:8787');
  serverEl.value = base;
  tokenEl.value = String(st.extToken || '');
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/api/ext/status', {
      cache: 'no-store',
      headers: { 'x-ai-studio': '1', ...(tokenEl.value ? { 'x-ext-token': tokenEl.value } : {}) },
    });
    if (res.status === 401) throw Object.assign(new Error('auth'), { auth: true });
    const d = await res.json();
    statusEl.textContent = d.connected ? '接続中（サーバーが見えています）' : '未接続（サーバーは動いているが、まだ命令が来ていません）';
    statusEl.className = 'status ' + (d.connected ? 'ok' : 'ng');
  } catch (e) {
    if (e && e.auth) {
      statusEl.textContent = '拡張トークンが違います。AIスタジオの「セキュリティ」でトークンを作り直して貼り付けてください';
      statusEl.className = 'status ng';
      return;
    }
    statusEl.textContent = 'サーバーにつながりません（node server.mjs が動いているか確認）';
    statusEl.className = 'status ng';
  }
}

document.getElementById('save').onclick = async () => {
  const url = serverEl.value.trim() || 'http://localhost:8787';
  await chrome.storage.local.set({ serverUrl: url, extToken: tokenEl.value.trim() });
  await refresh();
};

refresh();
