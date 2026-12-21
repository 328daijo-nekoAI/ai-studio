// AIスタジオの起動役。これで起動すると、アップデートのあと自動で起動し直す。
//   node start.mjs
// - server.mjs を子プロセスとして動かす
// - 終了コード 75（アップデート完了）なら、すぐに起動し直す
// - アップデート直後の新しい版が30秒以内に落ちたら、前の版（.update/prev）に戻して起動し直す
// - それ以外で落ちたら、少し待って起動し直す（すぐ落ち続けるときは待ち時間をのばす）
// このファイル自体はなるべく変えない（アップデートで入れ替わっても、次の起動から効く）。

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, unlinkSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const UPD = path.join(ROOT, '.update');
const PREV = path.join(UPD, 'prev');
const MARK = path.join(UPD, 'just-updated.json');
const RESTART_CODE = 75;

// data/config.env があれば、そこに書いた設定（APP_PASSWORD=… など）を読み込む。
// 設定画面のないサーバー（Serv00 など）用。すでに環境変数にあるものはそちらが優先。
function loadConfigEnv() {
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
  const file = path.join(dataDir, 'config.env');
  if (!existsSync(file)) return;
  let n = 0;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) {
      process.env[m[1]] = v;
      n++;
    }
  }
  console.log(`[起動役] ${file} から ${n} 個の設定を読みました`);
}
loadConfigEnv();

let child = null;
let stopping = false;
let delay = 1000;

function safeRel(rel) {
  const parts = String(rel).replace(/\\/g, '/').split('/').filter((x) => x && x !== '.');
  return parts.length && !parts.includes('..') ? parts.join('/') : null;
}

function rollback() {
  const manFile = path.join(PREV, '.manifest.json');
  if (!existsSync(manFile)) return false;
  try {
    const man = JSON.parse(readFileSync(manFile, 'utf8'));
    const mark = existsSync(MARK) ? JSON.parse(readFileSync(MARK, 'utf8')) : {};
    const oldList = (man.old || []).map(safeRel).filter(Boolean);
    if (!oldList.includes('server.mjs')) return false;
    for (const rel of oldList) {
      const from = path.join(PREV, rel);
      if (!existsSync(from)) continue;
      const to = path.join(ROOT, rel);
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
    const keep = new Set(oldList);
    for (const rel of (man.new || []).map(safeRel).filter(Boolean)) {
      if (!keep.has(rel)) {
        try {
          unlinkSync(path.join(ROOT, rel));
        } catch {
          /* 無い */
        }
      }
    }
    writeFileSync(
      path.join(UPD, 'rolled-back.json'),
      JSON.stringify({ at: new Date().toISOString(), from: mark.sha || '', to: man.oldVersion?.sha || '', toVersion: man.oldVersion || null, files: oldList })
    );
    rmSync(PREV, { recursive: true, force: true });
    console.error('[起動役] 新しい版が起動しなかったので、前の版に戻しました。');
    return true;
  } catch (err) {
    console.error('[起動役] 前の版に戻せませんでした:', err?.message || err);
    return false;
  } finally {
    try {
      unlinkSync(MARK);
    } catch {
      /* 無い */
    }
  }
}

function run() {
  const startedAt = Date.now();
  const fresh = existsSync(MARK); // アップデート直後の起動か
  child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, AI_STUDIO_LAUNCHER: '1' },
  });
  let okTimer = null;
  if (fresh) {
    // 30秒動き続けたら、新しい版は合格
    okTimer = setTimeout(() => {
      try {
        unlinkSync(MARK);
      } catch {
        /* 無い */
      }
    }, 30000);
  }
  child.on('exit', (code, signal) => {
    clearTimeout(okTimer);
    child = null;
    if (stopping) process.exit(code ?? 0);
    if (code === RESTART_CODE) {
      delay = 1000;
      console.log('[起動役] アップデートのため起動し直します');
      return run();
    }
    const quick = Date.now() - startedAt < 30000;
    if (fresh && quick && rollback()) {
      delay = 1000;
      return setTimeout(run, delay);
    }
    delay = quick ? Math.min(delay * 2, 60000) : 1000;
    console.error(`[起動役] サーバーが止まりました（${signal || 'コード ' + code}）。${Math.round(delay / 1000)}秒後に起動し直します`);
    setTimeout(run, delay);
  });
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    stopping = true;
    if (child) child.kill(sig);
    else process.exit(0);
  });
}

run();
