// バックアップ
// - サーバーの data/backups/ に保存する（毎日1回・アップデートの前・「今すぐ保存」）
// - 新しいものから 20 個まで残す
// - 一覧からダウンロード・そのまま戻すことができる
// パスワード・二段階認証の秘密・ログイン情報は入れない。

import { readdir, readFile, writeFile, mkdir, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJson, withLock } from './lib/jsonfile.mjs';

const KEEP = 20;
const NAME_RE = /^backup-\d{8}-\d{6}(-[a-z0-9]+)?\.json$/;

export function createBackups({ dataDir, appName, audit }) {
  const DIR = path.join(dataDir, 'backups');
  const FILES = {
    memos: path.join(dataDir, 'memos.json'),
    rules: path.join(dataDir, 'rules.json'),
    notes: path.join(dataDir, 'notes.json'),
    settings: path.join(dataDir, 'settings.json'),
    glossary: path.join(dataDir, 'glossary.json'),
    autoreplies: path.join(dataDir, 'autoreplies.json'),
    templates: path.join(dataDir, 'templates.json'),
    messages: path.join(dataDir, 'messages.json'),
  };

  async function snapshot(reason = '') {
    const files = {};
    for (const [k, f] of Object.entries(FILES)) files[k] = await readJson(f, null);
    return { app: appName, version: 1, at: new Date().toISOString(), reason: String(reason).slice(0, 40), files };
  }

  function stamp(d = new Date()) {
    // 日本時間で名前をつける（見て分かりやすいように）
    const j = new Date(d.getTime() + 9 * 3600e3).toISOString();
    return j.slice(0, 10).replace(/-/g, '') + '-' + j.slice(11, 19).replace(/:/g, '');
  }

  async function create(reason = '手動') {
    await mkdir(DIR, { recursive: true });
    const data = await snapshot(reason);
    const tag = reason === '手動' ? 'manual' : reason === '毎日' ? 'daily' : 'update';
    let name = `backup-${stamp()}-${tag}.json`;
    // 同じ秒に2つできたとき
    for (let i = 2; await exists(path.join(DIR, name)); i++) name = `backup-${stamp()}-${tag}${i}.json`;
    await writeFile(path.join(DIR, name), JSON.stringify(data, null, 2), { mode: 0o600 });
    await prune();
    audit?.('backup.create', { detail: `${name}（${reason}）` });
    return { name };
  }

  async function exists(f) {
    try {
      await stat(f);
      return true;
    } catch {
      return false;
    }
  }

  async function list() {
    let names = [];
    try {
      names = (await readdir(DIR)).filter((n) => NAME_RE.test(n));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      try {
        const st = await stat(path.join(DIR, name));
        const tag = (name.match(/-([a-z]+)\d*\.json$/) || [])[1] || '';
        out.push({ name, size: st.size, at: st.mtime.toISOString(), reason: { manual: '手動', daily: '毎日', update: 'アップデート前' }[tag] || '' });
      } catch {
        /* 消えた */
      }
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  async function prune() {
    const items = await list();
    for (const x of items.slice(KEEP)) await unlink(path.join(DIR, x.name)).catch(() => {});
  }

  async function read(name) {
    if (!NAME_RE.test(String(name))) throw Object.assign(new Error('名前が正しくありません'), { status: 400 });
    try {
      return JSON.parse(await readFile(path.join(DIR, name), 'utf8'));
    } catch {
      throw Object.assign(new Error('バックアップが見つかりません'), { status: 404 });
    }
  }

  // 形を確かめてから戻す。戻したものの名前を返す
  async function restoreData(b) {
    if (!b || b.version !== 1 || typeof b.files !== 'object' || Array.isArray(b.files)) {
      throw Object.assign(new Error('バックアップの形式が違います'), { status: 400 });
    }
    const restored = [];
    for (const [k, f] of Object.entries(FILES)) {
      const v = b.files[k];
      if (v == null) continue;
      if (k === 'settings') {
        if (typeof v !== 'object' || Array.isArray(v)) continue;
        if (v.features != null && (typeof v.features !== 'object' || Array.isArray(v.features))) continue;
      } else {
        if (!Array.isArray(v)) continue;
        if (v.some((x) => !x || typeof x !== 'object')) continue;
      }
      await withLock(f, () => writeJson(f, v));
      restored.push(k);
    }
    return restored;
  }

  async function restore(name) {
    const data = await read(name);
    // 戻す前の状態も念のため取っておく
    await create('手動').catch(() => {});
    return restoreData(data);
  }

  // 1日1回（いちばん新しい「毎日」から24時間たっていたら）
  async function dailyTick() {
    try {
      const items = await list();
      const last = items.find((x) => x.reason === '毎日');
      if (!last || Date.now() - Date.parse(last.at) > 24 * 3600e3) await create('毎日');
    } catch {
      /* 次の機会に */
    }
  }
  function startDaily() {
    setTimeout(dailyTick, 30e3).unref();
    setInterval(dailyTick, 3600e3).unref();
  }

  return { snapshot, create, list, read, restore, restoreData, startDaily, FILES };
}
