// ブラウザ拡張（Chrome）経由で、いま開いているタブを読む・操作する。
// 拡張が GET /api/ext/next を取りに来て、結果を POST /api/ext/result で返す。
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { ROOT, SHOTS } from '../paths.mjs';
const WAIT = Number(process.env.BROWSER_WAIT_MS || 15000);
const MAX_QUEUE = 20;

const queue = [];
const waiters = new Set();
const pending = new Map();
let seq = 0;
let lastSeen = 0;
let lastPage = null;

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

export const extState = {
  status() {
    return {
      connected: Date.now() - lastSeen < 8000,
      lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
      lastPage: lastPage ? { url: lastPage.url, title: lastPage.title, at: lastPage.at } : null,
      queued: queue.length,
    };
  },
  touch() {
    lastSeen = Date.now();
  },
  setPage(p) {
    lastPage = {
      url: String(p?.url || '').slice(0, 500),
      title: String(p?.title || '').slice(0, 300),
      text: String(p?.text || '').slice(0, 8000),
      at: new Date().toISOString(),
    };
  },
  getPage() {
    return lastPage;
  },
};

function deliver() {
  while (queue.length && waiters.size) {
    const [waiter] = waiters;
    waiters.delete(waiter);
    waiter(queue.shift());
  }
}

// 拡張が取りに来るまで最大 waitMs 待つ。拡張が切れたら（signal）待ち手を外す
export function nextCommand(waitMs = 20000, signal) {
  extState.touch();
  if (queue.length) return Promise.resolve(queue.shift());
  return new Promise((resolve) => {
    let done;
    const cleanup = () => {
      clearTimeout(timer);
      waiters.delete(done);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      resolve(null);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, waitMs);
    done = (cmd) => {
      cleanup();
      resolve(cmd || null);
    };
    waiters.add(done);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function enqueue(type, args) {
  const id = 'c' + ++seq;
  const cmd = { id, type, args: args || {} };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      const i = queue.findIndex((c) => c.id === id);
      if (i >= 0) queue.splice(i, 1);
      reject(new Error('ブラウザ拡張が応答しません。拡張を入れて、ポップアップで接続を確認してください'));
    }, WAIT);
    pending.set(id, { resolve, reject, timer });
    if (queue.length >= MAX_QUEUE) {
      const old = queue.shift();
      const p = pending.get(old.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(old.id);
        p.reject(new Error('命令が多すぎて捨てられました'));
      }
    }
    queue.push(cmd);
    deliver();
  });
}

export function submitResult({ id, ok, result, error }) {
  const p = pending.get(String(id || ''));
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  if (ok) p.resolve(String(result ?? ''));
  else p.reject(new Error(error || '拡張の操作に失敗しました'));
  return true;
}

export const browserTools = [
  {
    id: 'browser_page',
    name: 'ページを読む',
    description: 'Chrome拡張がつながっているとき、いま開いているタブの本文を読む。',
    params: {},
    defaultEnabled: false,
    browser: true,
  },
  {
    id: 'browser_click',
    name: 'ページをクリック',
    description: 'いまのタブの要素をCSSセレクタで指定してクリックする。',
    params: { selector: 'CSSセレクタ（例: button.submit）' },
    defaultEnabled: false,
    browser: true,
  },
  {
    id: 'browser_type',
    name: 'ページに入力',
    description: 'いまのタブの入力欄に文字を入れる。',
    params: { selector: 'CSSセレクタ', text: '入力する文字' },
    defaultEnabled: false,
    browser: true,
  },
  {
    id: 'browser_open',
    name: 'ページを開く',
    description: '新しいタブでURLを開く（http/https のみ）。',
    params: { url: 'URL' },
    defaultEnabled: false,
    browser: true,
  },
  {
    id: 'browser_shot',
    name: 'ページの画面',
    description: 'いまのタブの見えている範囲をPNGで保存する。',
    params: {},
    defaultEnabled: false,
    browser: true,
  },
];

export async function runBrowser(id, args = {}) {
  if (id === 'browser_page') {
    const text = await enqueue('page_text');
    return text.slice(0, 4000);
  }

  if (id === 'browser_click') {
    const selector = String(args.selector || '').trim();
    if (!selector) throw new Error('selector が必要です');
    return enqueue('click', { selector });
  }

  if (id === 'browser_type') {
    const selector = String(args.selector || '').trim();
    if (!selector) throw new Error('selector が必要です');
    return enqueue('type', { selector, text: String(args.text ?? '') });
  }

  if (id === 'browser_open') {
    const url = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('http:// か https:// のURLだけ開けます');
    return enqueue('open', { url });
  }

  if (id === 'browser_shot') {
    const dataUrl = await enqueue('shot');
    const b64 = dataUrl.replace(/^data:image\/[a-z+]+;base64,/i, '');
    await mkdir(SHOTS, { recursive: true });
    const file = path.join(SHOTS, `web-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    await writeFile(file, Buffer.from(b64, 'base64'));
    return `ページの画面を保存しました: ${rel(file)}`;
  }

  throw new Error('不明なブラウザツール: ' + id);
}
