// 自動アップデート
//
// 画面の「アップデート」ボタンを押すと、GitHub のリポジトリ（UPDATE_REPO=持ち主/名前）を見に行き、
// 新しい版があれば（勝手に見に行くことはしない）
//   0. データのバックアップを取る
//   1. 取ってくる（zip）
//   2. 全ファイルの文法を確かめる
//   3. 別の場所で試しに起動して、ちゃんと動くか確かめる
//   4. 作業が止まっているときに入れ替える（古い版は .update/prev に残す）
//   5. 起動し直す（start.mjs が面倒を見る）
// 新しい版が起動直後に落ちたら、start.mjs が古い版に戻す。
//
// どこから取ってくるかは環境変数だけで決まる（画面からは変えられない）。

import { mkdir, readFile, writeFile, rm, readdir, copyFile, unlink, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { unzip, safeRelative } from './lib/unzip.mjs';
import { readJson, writeJson, withLock } from './lib/jsonfile.mjs';

const pexec = promisify(execFile);

export const RESTART_CODE = 75;
const REPO = String(process.env.UPDATE_REPO || '').trim();
const BRANCH = String(process.env.UPDATE_BRANCH || 'main').trim();
const TOKEN = String(process.env.UPDATE_TOKEN || '').trim();
const API = String(process.env.UPDATE_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
const MAX_ZIP = 25 * 1024 * 1024;

// 入れ替えないもの（データ・作業場所・開発用）
const SKIP = [/^data\//, /^\.update\//, /^\.git\//, /^node_modules\//, /^\.github\//, /\.tmp$/, /\.broken-/];

export function createUpdater({ root, dataDir, isIdle, audit, notify, restart, launcher, backup }) {
  const UPD = path.join(root, '.update');
  const PREV = path.join(UPD, 'prev');
  const STATE = path.join(dataDir, 'update.json');
  const MARK = path.join(UPD, 'just-updated.json');
  const enabled = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(REPO);
  let busy = '';

  const relData = path.relative(root, dataDir).replace(/\\/g, '/');
  const skip = (rel) => SKIP.some((r) => r.test(rel)) || (relData && !relData.startsWith('..') && (rel === relData || rel.startsWith(relData + '/')));

  const defaults = () => ({ current: null, latest: null, lastCheck: '', lastError: '', files: null, history: [] });
  const load = async () => ({ ...defaults(), ...(await readJson(STATE, {})) });
  const save = (s) => withLock(STATE, () => writeJson(STATE, s));

  function headers() {
    const h = { accept: 'application/vnd.github+json', 'user-agent': 'ai-studio-updater', 'x-github-api-version': '2022-11-28' };
    if (TOKEN) h.authorization = 'Bearer ' + TOKEN;
    return h;
  }

  async function check() {
    if (!enabled) throw new Error('アップデートの取り先（UPDATE_REPO）が設定されていません');
    const s = await load();
    try {
      const res = await fetch(`${API}/repos/${REPO}/commits/${encodeURIComponent(BRANCH)}`, { headers: headers(), signal: AbortSignal.timeout(15000) });
      if (res.status === 404) throw new Error('リポジトリが見つかりません（名前か、非公開ならUPDATE_TOKENを確認）');
      if (res.status === 401 || res.status === 403) throw new Error(`GitHub に断られました（${res.status}。トークンか回数制限）`);
      if (!res.ok) throw new Error('GitHub ' + res.status);
      const c = await res.json();
      s.latest = {
        sha: String(c.sha || ''),
        date: String(c.commit?.committer?.date || c.commit?.author?.date || ''),
        message: String(c.commit?.message || '').split('\n')[0].slice(0, 200),
      };
      s.lastError = '';
    } catch (err) {
      const m = err?.message || String(err);
      s.lastError = /fetch failed|timeout|aborted/i.test(m) ? 'GitHub につながりませんでした（ネットか、しばらくしてもう一度）' : m;
    }
    s.lastCheck = new Date().toISOString();
    await save(s);
    if (s.lastError) throw new Error(s.lastError);
    return status();
  }

  async function status() {
    const s = await load();
    return {
      enabled,
      repo: enabled ? REPO : '',
      branch: BRANCH,
      private: !!TOKEN,
      launcher: !!launcher,
      current: s.current,
      latest: s.latest,
      available: !!(s.latest?.sha && s.latest.sha !== s.current?.sha),
      lastCheck: s.lastCheck,
      lastError: s.lastError,
      busy,
      canRollback: existsSync(path.join(PREV, '.manifest.json')),
      history: (s.history || []).slice(-10).reverse(),
    };
  }

  // ---- 取ってくる・確かめる ----

  async function download(sha) {
    const res = await fetch(`${API}/repos/${REPO}/zipball/${sha}`, { headers: headers(), redirect: 'follow', signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error('ダウンロードに失敗しました（' + res.status + '）');
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_ZIP) throw new Error('ダウンロードが大きすぎます');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_ZIP) throw new Error('ダウンロードが大きすぎます');
    return buf;
  }

  // zip の中身 → { 相対パス: Buffer }（先頭の「持ち主-名前-sha」フォルダは外す）
  function filesFromZip(buf) {
    const entries = unzip(buf);
    const tops = new Set(entries.map((e) => e.name.split('/')[0]));
    const strip = tops.size === 1 && entries.every((e) => e.name.includes('/'));
    const files = new Map();
    for (const e of entries) {
      let rel = safeRelative(strip ? e.name.split('/').slice(1).join('/') : e.name);
      if (!rel) continue;
      // zip がフォルダごと入っている形（claude-bridge/…）にも対応
      files.set(rel, e.data);
    }
    if (!files.has('server.mjs')) {
      // 1段深いところに server.mjs があれば、そこを根にする
      const inner = [...files.keys()].find((k) => /^[^/]+\/server\.mjs$/.test(k));
      if (!inner) throw new Error('新しい版に server.mjs がありません');
      const pre = inner.split('/')[0] + '/';
      const moved = new Map();
      for (const [k, v] of files) if (k.startsWith(pre)) moved.set(k.slice(pre.length), v);
      return [...moved].filter(([k]) => !skip(k));
    }
    return [...files].filter(([k]) => !skip(k));
  }

  async function writeTree(dir, files) {
    await rm(dir, { recursive: true, force: true });
    for (const [rel, data] of files) {
      const to = path.join(dir, rel);
      await mkdir(path.dirname(to), { recursive: true });
      await writeFile(to, data);
    }
  }

  async function syntaxCheck(dir, files) {
    for (const [rel] of files) {
      if (!/\.(mjs|js|cjs)$/.test(rel) || rel.startsWith('test/')) continue;
      try {
        await pexec(process.execPath, ['--check', path.join(dir, rel)], { timeout: 20000 });
      } catch (err) {
        throw new Error(`文法エラー: ${rel}: ${String(err.stderr || err.message).split('\n').filter(Boolean).slice(0, 3).join(' ')}`);
      }
    }
  }

  const freePort = () =>
    new Promise((resolve, reject) => {
      const s = net.createServer();
      s.unref();
      s.on('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });

  // 別のデータ置き場・別のポートで、試しに起動してみる
  async function smokeTest(dir) {
    // Serv00 など、決めたポートしか使えない所では UPDATE_TEST_PORT に予約したポートを入れる
    const port = Number(process.env.UPDATE_TEST_PORT) || (await freePort());
    const tmpData = path.join(os.tmpdir(), 'ai-studio-try-' + crypto.randomBytes(4).toString('hex'));
    const env = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpData,
      SERVER_MODE: '1',
      ALLOW_PLUGINS: '0',
      APP_PASSWORD: 'try-' + crypto.randomBytes(12).toString('hex'),
      CLAUDE_BIN: path.join(tmpData, 'no-claude'),
      UPDATE_REPO: '',
    };
    const child = spawn(process.execPath, ['server.mjs'], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    let exited = null;
    child.on('exit', (code) => (exited = code));
    try {
      const until = Date.now() + 25000;
      while (Date.now() < until) {
        if (exited !== null) throw new Error('試しに起動したら止まりました: ' + (err.trim().split('\n').slice(-3).join(' ') || `終了コード ${exited}`));
        try {
          const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
          if (r.ok) return;
        } catch {
          /* まだ */
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error('試しに起動したけれど、25秒たっても応答がありませんでした');
    } finally {
      child.kill('SIGKILL');
      await rm(tmpData, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 入れ替え ----

  async function listTree(dir, base = dir, out = []) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(base, full).replace(/\\/g, '/');
      if (skip(rel) || skip(rel + '/')) continue;
      if (ent.isDirectory()) await listTree(full, base, out);
      else if (ent.isFile()) out.push(rel);
    }
    return out;
  }

  // newFiles（相対パス→Buffer）で root を置き換える。古い版は PREV に丸ごと残す
  async function install(newFiles, oldList, meta) {
    await rm(PREV, { recursive: true, force: true });
    await mkdir(PREV, { recursive: true });
    for (const rel of oldList) {
      const from = path.join(root, rel);
      if (!existsSync(from)) continue;
      const to = path.join(PREV, rel);
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(from, to);
    }
    const newList = newFiles.map(([k]) => k);
    await writeFile(path.join(PREV, '.manifest.json'), JSON.stringify({ old: oldList, new: newList, oldVersion: meta.oldVersion, at: new Date().toISOString() }, null, 2));

    for (const [rel, data] of newFiles) {
      const to = path.join(root, rel);
      await mkdir(path.dirname(to), { recursive: true });
      const tmp = to + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
      await writeFile(tmp, data);
      await rename(tmp, to);
    }
    const keep = new Set(newList);
    for (const rel of oldList) if (!keep.has(rel)) await unlink(path.join(root, rel)).catch(() => {});
    return newList;
  }

  async function waitIdle(ms) {
    const until = Date.now() + ms;
    while (!isIdle()) {
      if (Date.now() > until) return false;
      busy = '作業が終わるのを待っています';
      await new Promise((r) => setTimeout(r, 2000));
    }
    return true;
  }

  async function apply({ by = 'manual' } = {}) {
    if (!enabled) throw new Error('アップデートの取り先（UPDATE_REPO）が設定されていません');
    if (busy) throw new Error('いま別の更新をしています: ' + busy);
    try {
      busy = '新しい版を確認中';
      await check();
      const s = await load();
      const target = s.latest;
      if (!target?.sha) throw new Error('新しい版が見つかりません');
      if (target.sha === s.current?.sha) return { ok: true, already: true, status: await status() };

      if (backup) {
        busy = 'データのバックアップを取っています';
        await backup('アップデート前');
      }
      busy = 'ダウンロード中';
      const files = filesFromZip(await download(target.sha));
      const stage = path.join(UPD, 'stage');
      busy = '中身を確かめています';
      await writeTree(stage, files);
      await syntaxCheck(stage, files);
      busy = '試しに起動しています';
      await smokeTest(stage);

      busy = '作業が終わるのを待っています';
      if (!(await waitIdle(10 * 60e3))) throw new Error('作業が終わらないので、更新をやめました（あとでもう一度）');

      busy = '入れ替え中';
      const oldList = Array.isArray(s.files) && s.files.length ? s.files : await listTree(root);
      const newList = await install(files, oldList, { oldVersion: s.current });
      await rm(stage, { recursive: true, force: true });

      const s2 = await load();
      s2.history = [...(s2.history || []), { at: new Date().toISOString(), from: s.current?.sha || '', to: target.sha, message: target.message, by }].slice(-30);
      s2.current = target;
      s2.files = newList;
      s2.lastError = '';
      await save(s2);
      await writeFile(MARK, JSON.stringify({ sha: target.sha, at: new Date().toISOString() }));

      audit('update.apply', { detail: `${(s.current?.sha || '不明').slice(0, 7)} → ${target.sha.slice(0, 7)}（${target.message}）` });
      notify?.('security', `アップデートしました: ${target.message || target.sha.slice(0, 7)}`);
      busy = '起動し直しています';
      restart();
      return { ok: true, restarting: true, status: await status() };
    } catch (err) {
      const s = await load();
      s.lastError = err?.message || String(err);
      await save(s);
      audit('update.fail', { detail: s.lastError, ok: false });
      busy = '';
      throw err;
    } finally {
      if (busy !== '起動し直しています') busy = '';
    }
  }

  // ひとつ前の版に戻す
  async function rollback() {
    if (busy) throw new Error('いま別の更新をしています: ' + busy);
    const manFile = path.join(PREV, '.manifest.json');
    if (!existsSync(manFile)) throw new Error('戻せる前の版がありません');
    busy = '前の版に戻しています';
    try {
      const man = JSON.parse(await readFile(manFile, 'utf8'));
      const files = [];
      for (const rel of man.old || []) {
        const safe = safeRelative(rel);
        if (!safe) continue;
        try {
          files.push([safe, await readFile(path.join(PREV, safe))]);
        } catch {
          /* 無いものは飛ばす */
        }
      }
      if (!files.some(([k]) => k === 'server.mjs')) throw new Error('前の版が壊れています');
      const s = await load();
      const current = man.new || (await listTree(root));
      // install は PREV を作り直すので、先に中身を読み込んでおいた
      await install(files, current, { oldVersion: s.current });
      s.history = [...(s.history || []), { at: new Date().toISOString(), from: s.current?.sha || '', to: man.oldVersion?.sha || '', message: '前の版に戻した', by: 'rollback' }].slice(-30);
      s.current = man.oldVersion || null;
      s.files = files.map(([k]) => k);
      await save(s);
      await unlink(MARK).catch(() => {});
      audit('update.rollback', { detail: `前の版（${(man.oldVersion?.sha || '不明').slice(0, 7)}）に戻した` });
      busy = '起動し直しています';
      restart();
      return { ok: true, restarting: true };
    } catch (err) {
      busy = '';
      throw err;
    }
  }

  // 起動のたびに: 更新直後なら記録を整理する（GitHub を見に行くのはボタンを押したときだけ）
  async function start() {
    // start.mjs が戻した場合の記録
    const rb = path.join(UPD, 'rolled-back.json');
    if (existsSync(rb)) {
      try {
        const info = JSON.parse(await readFile(rb, 'utf8'));
        const s = await load();
        s.history = [...(s.history || []), { at: info.at, from: info.from || '', to: info.to || '', message: '新しい版が起動しなかったので自動で戻した', by: 'auto-rollback' }].slice(-30);
        s.current = info.toVersion || null;
        s.files = info.files || null;
        s.lastError = '新しい版が起動しなかったので、前の版に戻しました';
        await save(s);
        audit('update.rollback', { detail: s.lastError, ok: false });
        notify?.('security', s.lastError);
      } catch {
        /* 読めなくても続ける */
      }
      await unlink(rb).catch(() => {});
    }
    if (!launcher && existsSync(MARK)) setTimeout(() => unlink(MARK).catch(() => {}), 30000).unref();
  }

  return { enabled, status, check, apply, rollback, start };
}
