// 通知: Slack / Discord / ntfy / LINE / ふつうのWebhook に短い文を送る。
// 送り先は画面の「セキュリティ」→「通知」で設定（data/security.json に保存）。
// 送り先が未設定なら何もしない（外に何も出ない）。

let getConfig = () => ({});
let lineSender = null;
let auditFn = null;

export function configureNotify({ config, line, audit }) {
  if (config) getConfig = config;
  if (line) lineSender = line;
  if (audit) auditFn = audit;
}

export const NOTIFY_EVENTS = {
  login: 'ログインしたとき',
  newDevice: '新しい端末からログインしたとき',
  lock: 'ログイン失敗でロックされたとき',
  security: 'パスワードや二段階認証を変えたとき',
  jobDone: '時間のかかる作業が終わったとき',
};

export function kindOf(url) {
  const u = String(url || '');
  if (/^https:\/\/hooks\.slack\.com\//i.test(u)) return 'slack';
  if (/^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(u)) return 'discord';
  if (/ntfy/i.test(u)) return 'ntfy';
  return 'json';
}

async function postWebhook(url, text, title) {
  const kind = kindOf(url);
  let init;
  if (kind === 'slack') init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) };
  else if (kind === 'discord')
    init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900) }) };
  else if (kind === 'ntfy')
    // ntfy のヘッダーは ASCII だけなので、題名は本文の1行目に入れる
    init = { headers: { 'content-type': 'text/plain; charset=utf-8', Tags: 'robot' }, body: text };
  else init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, text }) };

  const res = await fetch(url, { method: 'POST', ...init, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

// event は NOTIFY_EVENTS のキー。force=true はテスト送信。
export async function notify(event, text, { force = false } = {}) {
  const cfg = getConfig() || {};
  const on = force || (cfg.events || {})[event];
  if (!on) return { sent: false, reason: 'off' };

  const title = process.env.APP_NAME || 'AIスタジオ';
  const body = `【${title}】${text}`;
  const results = [];

  if (cfg.url) {
    try {
      await postWebhook(cfg.url, body, title);
      results.push('webhook');
    } catch (err) {
      auditFn?.('notify.fail', { detail: `webhook: ${err.message}`, ok: false });
    }
  }
  if (cfg.line && lineSender) {
    try {
      const ok = await lineSender(body);
      if (ok) results.push('line');
    } catch (err) {
      auditFn?.('notify.fail', { detail: `LINE: ${err.message}`, ok: false });
    }
  }
  return { sent: results.length > 0, to: results };
}
