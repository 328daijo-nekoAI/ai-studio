// サーバーの /api/ext/next を取りに行き、来た操作をいまのタブで実行して結果を返す。
let server = 'http://localhost:8787';
let token = '';
let running = false;

const headers = () => ({ 'x-ai-studio': '1', ...(token ? { 'x-ext-token': token } : {}) });
let lastError = '';

async function loadServer() {
  const st = await chrome.storage.local.get(['serverUrl', 'extToken']);
  server = String(st.serverUrl || server).replace(/\/+$/, '');
  token = String(st.extToken || '');
  return server;
}

// 操作するタブ。AIスタジオ自身の画面（サーバーのURL）は、誤操作を防ぐため対象にしない
async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true });
  const own = (t) => t.url && t.url.startsWith(server);
  const focused = tabs.filter((t) => t.windowId !== undefined);
  const pick = focused.find((t) => !own(t));
  if (!pick) throw new Error('操作できるタブがありません（AIスタジオ自身の画面は操作しません。別のタブを前に出してください）');
  return pick;
}

async function execute(cmd) {
  if (cmd.type === 'open') {
    const url = String(cmd.args.url || '');
    if (!/^https?:\/\//i.test(url)) throw new Error('http(s) のURLだけ開けます');
    await chrome.tabs.create({ url });
    return url + ' を開きました';
  }

  if (cmd.type === 'shot') {
    const tab = await activeTab();
    if (!tab) throw new Error('タブがありません');
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  }

  const tab = await activeTab();
  if (!tab || !tab.id) throw new Error('タブがありません');

  if (cmd.type === 'page_text') {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        url: location.href,
        title: document.title,
        text: (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 8000),
      }),
    });
    const v = r.result || {};
    await fetch(server + '/api/ext/page', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers() },
      body: JSON.stringify(v),
    }).catch(() => {});
    return 'URL: ' + v.url + '\nタイトル: ' + v.title + '\n\n' + (v.text || '');
  }

  if (cmd.type === 'click') {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [String(cmd.args.selector || '')],
      func: (sel) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, error: '要素が見つかりません: ' + sel };
        el.scrollIntoView({ block: 'center' });
        el.click();
        return { ok: true };
      },
    });
    if (!r.result || !r.result.ok) throw new Error((r.result && r.result.error) || 'クリックできません');
    return 'クリックしました: ' + cmd.args.selector;
  }

  if (cmd.type === 'type') {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [String(cmd.args.selector || ''), String(cmd.args.text == null ? '' : cmd.args.text)],
      func: (sel, text) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, error: '要素が見つかりません: ' + sel };
        el.focus();
        if ('value' in el) {
          const d = Object.getOwnPropertyDescriptor(el.__proto__, 'value');
          if (d && d.set) d.set.call(el, text);
          else el.value = text;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          el.textContent = text;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return { ok: true };
      },
    });
    if (!r.result || !r.result.ok) throw new Error((r.result && r.result.error) || '入力できません');
    return '入力しました: ' + cmd.args.selector;
  }

  throw new Error('不明な操作: ' + cmd.type);
}

async function loop() {
  if (running) return;
  running = true;
  while (true) {
    try {
      await loadServer();
      const res = await fetch(server + '/api/ext/next', { cache: 'no-store', headers: headers() });
      if (res.status === 401) lastError = '拡張トークンが違うか、ログインが必要です';
      else if (res.status === 403) lastError = 'サーバーに断られました（トークンを確認）';
      else lastError = '';
      await chrome.storage.local.set({ lastError });
      if (!res.ok) throw new Error('server ' + res.status);
      const data = await res.json();
      const cmd = data.cmd;
      if (!cmd) continue;

      let payload;
      try {
        const out = await execute(cmd);
        payload = { id: cmd.id, ok: true, result: out };
      } catch (err) {
        payload = { id: cmd.id, ok: false, error: (err && err.message) || String(err) };
      }
      await fetch(server + '/api/ext/result', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers() },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

chrome.runtime.onInstalled.addListener(loop);
chrome.runtime.onStartup.addListener(loop);
// サービスワーカーが眠っても、1分ごとに起こしてつなぎ直す
chrome.alarms.create('keepalive', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => loop());
loop();
