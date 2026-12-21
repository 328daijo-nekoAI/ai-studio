// 自動アップデートのテスト（偽の GitHub を手元に立てて、本物と同じ流れを確かめる）
//   node test/update-test.mjs
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
const APP = path.join(tmp, 'app');
const DATA = path.join(tmp, 'data');
const PORT = 8840 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const children = [];
let pass = 0;
let fail = 0;

const copyRepo = (to) =>
  cpSync(REPO_DIR, to, { recursive: true, filter: (src) => !/[\\/](data|\.update|node_modules)([\\/]|$)/.test(path.relative(REPO_DIR, src) ? '/' + path.relative(REPO_DIR, src) : '') });

// 版を作って zip にする（GitHub と同じく「持ち主-名前-sha/」が先頭につく）
function makeVersion(sha, edit) {
  const dir = path.join(tmp, 'src-' + sha);
  const top = path.join(dir, 'me-ai-' + sha.slice(0, 7));
  copyRepo(top);
  edit(top);
  const zip = path.join(tmp, sha + '.zip');
  execFileSync('python3', ['-c', 'import shutil,sys; shutil.make_archive(sys.argv[1][:-4], "zip", sys.argv[2])', zip, dir]);
  return readFileSync(zip);
}

let latest = null; // { sha, message, zip }
const gh = createServer((req, res) => {
  if (req.url === '/repos/me/ai/commits/main') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ sha: latest.sha, commit: { message: latest.message, committer: { date: new Date().toISOString() } } }));
  }
  if (req.url === '/repos/me/ai/zipball/' + latest.sha) {
    res.writeHead(200, { 'content-type': 'application/zip' });
    return res.end(latest.zip);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => gh.listen(0, '127.0.0.1', r));
const GH = `http://127.0.0.1:${gh.address().port}`;

async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ✔ ' + name);
  } catch (err) {
    fail++;
    console.log('  ✘ ' + name + '\n      ' + (err?.message || err));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, body) {
  const r = await fetch(BASE + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
async function waitFor(fn, ms, what) {
  const until = Date.now() + ms;
  let last;
  while (Date.now() < until) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      /* 再起動中 */
    }
    await sleep(500);
  }
  throw new Error('時間切れ: ' + what);
}
const served = async (file) => {
  const r = await fetch(BASE + '/' + file);
  return r.ok ? r.text() : null;
};

try {
  copyRepo(APP);
  const log = [];
  const launcher = spawn(process.execPath, ['start.mjs'], {
    cwd: APP,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DATA, UPDATE_REPO: 'me/ai', UPDATE_API_BASE: GH, CLAUDE_BIN: path.join(REPO_DIR, 'test/stub-claude.sh'), APP_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(launcher);
  launcher.stdout.on('data', (d) => log.push(String(d)));
  launcher.stderr.on('data', (d) => log.push(String(d)));
  await waitFor(async () => (await fetch(BASE + '/healthz')).ok, 15000, '起動');

  console.log('自動アップデート');
  const firstStatus = (await api('/api/update')).json;
  await api('/api/memos', { one_line: '更新しても消えないメモ' });

  latest = { sha: 'b'.repeat(40), message: 'v2: 新しいファイル', zip: makeVersion('b'.repeat(40), (d) => writeFileSync(path.join(d, 'public/v2.txt'), 'version2')) };

  await check('確認すると「新しい版があります」になる', async () => {
    const r = await api('/api/update/check', {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.available, true);
    assert.equal(r.json.launcher, true);
  });

  await check('更新すると、入れ替わって自動で起動し直す（データは残る）', async () => {
    const r = await api('/api/update/apply', {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await waitFor(async () => (await served('v2.txt')) === 'version2', 60000, '新しい版が出る');
    const st = await waitFor(async () => {
      const s = (await api('/api/update')).json;
      return s.current?.sha === latest.sha && !s.busy ? s : null;
    }, 20000, '状態');
    assert.equal(st.available, false);
    assert.equal(st.canRollback, true);
    const memos = (await api('/api/memos')).json;
    assert.ok(memos.some((m) => m.one_line === '更新しても消えないメモ'), 'メモが消えた');
    assert.ok(!existsSync(path.join(APP, '.update/stage')), '作業用フォルダが残っている');
  });

  await check('文法が壊れた版は入れない（いまの版のまま）', async () => {
    latest = { sha: 'c'.repeat(40), message: 'v3: 壊れた', zip: makeVersion('c'.repeat(40), (d) => writeFileSync(path.join(d, 'jobs.mjs'), 'export const = ;')) };
    await api('/api/update/apply', {});
    const st = await waitFor(async () => {
      const s = (await api('/api/update')).json;
      return !s.busy && s.lastError ? s : null;
    }, 30000, '失敗の記録');
    assert.match(st.lastError, /文法エラー/);
    assert.equal(st.current.sha, 'b'.repeat(40));
    assert.equal(await served('v2.txt'), 'version2');
  });

  await check('起動しない版は、試しの起動で見つけて入れない', async () => {
    latest = { sha: 'd'.repeat(40), message: 'v4: 起動しない', zip: makeVersion('d'.repeat(40), (d) => writeFileSync(path.join(d, 'paths.mjs'), readFileSync(path.join(d, 'paths.mjs'), 'utf8') + "\nthrow new Error('boom');\n")) };
    await api('/api/update/apply', {});
    const st = await waitFor(async () => {
      const s = (await api('/api/update')).json;
      return !s.busy && s.lastError ? s : null;
    }, 40000, '失敗の記録');
    assert.match(st.lastError, /試しに起動/);
    assert.equal(st.current.sha, 'b'.repeat(40));
  });

  await check('本番でだけ落ちる版は、起動役が自動で前の版に戻す', async () => {
    latest = {
      sha: 'e'.repeat(40),
      message: 'v5: 本番で落ちる',
      zip: makeVersion('e'.repeat(40), (d) => {
        writeFileSync(path.join(d, 'public/v5.txt'), 'version5');
        const f = path.join(d, 'paths.mjs');
        writeFileSync(f, readFileSync(f, 'utf8') + "\nif (process.env.UPDATE_REPO) throw new Error('本番だけで落ちる');\n");
      }),
    };
    await api('/api/update/apply', {});
    const st = await waitFor(async () => {
      const s = (await api('/api/update')).json;
      return s.current?.sha === 'b'.repeat(40) && /戻しました/.test(s.lastError || '') ? s : null;
    }, 90000, '自動で戻る');
    assert.equal(await served('v2.txt'), 'version2');
    assert.equal(await served('v5.txt'), null, '新しい版のファイルが残っている');
  });

  await check('「前の版に戻す」ボタンで戻せる', async () => {
    latest = { sha: 'f'.repeat(40), message: 'v6: ふつう', zip: makeVersion('f'.repeat(40), (d) => writeFileSync(path.join(d, 'public/v6.txt'), 'version6')) };
    await api('/api/update/apply', {});
    await waitFor(async () => (await served('v6.txt')) === 'version6', 60000, 'v6');
    await waitFor(async () => !(await api('/api/update')).json.busy, 20000, '落ち着く');
    const r = await api('/api/update/rollback', {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await waitFor(async () => (await served('v6.txt')) === null && (await served('v2.txt')) === 'version2', 30000, '戻る');
    const s = (await api('/api/update')).json;
    assert.equal(s.current.sha, 'b'.repeat(40));
  });

  await check('起動しただけでは GitHub を見に行かない（ボタン式）', async () => {
    // 起動直後の状態で lastCheck が空だったことを、最初のテストの前に記録してある
    assert.equal(firstStatus.lastCheck, '');
    assert.equal(firstStatus.latest, null);
  });

  await check('アップデートの前に、データのバックアップが自動で取られる', async () => {
    const list = (await api('/api/backups')).json;
    assert.ok(list.some((b) => b.reason === 'アップデート前'), JSON.stringify(list));
  });

  await check('バックアップ: 今すぐ保存 → 一覧 → 中身を取れる → その状態に戻せる', async () => {
    const r = await api('/api/backups', {});
    assert.equal(r.status, 200);
    const name = r.json.name;
    assert.match(name, /^backup-\d{8}-\d{6}-manual/);
    const data = (await api('/api/backups/file?name=' + name)).json;
    assert.ok(data.files.memos.some((m) => m.one_line === '更新しても消えないメモ'));
    assert.ok(!JSON.stringify(data).includes('scrypt'));
    await api('/api/memos', { one_line: 'あとで足したメモ' });
    const back = await api('/api/backups/restore', { name });
    assert.equal(back.status, 200, JSON.stringify(back.json));
    const memos = (await api('/api/memos')).json;
    assert.ok(!memos.some((m) => m.one_line === 'あとで足したメモ'), '戻っていない');
    assert.ok(memos.some((m) => m.one_line === '更新しても消えないメモ'));
  });

  await check('バックアップ: 変な名前は断る（../ など）', async () => {
    assert.equal((await api('/api/backups/file?name=' + encodeURIComponent('../security.json'))).status, 400);
    assert.equal((await api('/api/backups/restore', { name: '../../x.json' })).status, 400);
    assert.equal((await api('/api/backups/file?name=backup-20990101-000000-manual.json')).status, 404);
  });

  await check('操作ログにアップデートの記録が残る', async () => {
    const a = (await api('/api/audit?limit=100')).json;
    const events = new Set(a.map((x) => x.event));
    for (const e of ['update.apply', 'update.fail', 'update.rollback']) assert.ok(events.has(e), e + ' がない');
  });

  if (fail) console.log('\n--- 起動役のログ（最後）---\n' + log.join('').slice(-3000));
} finally {
  for (const c of children) c.kill('SIGTERM');
  await sleep(500);
  gh.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n合計: ✔ ${pass} / ✘ ${fail}`);
process.exit(fail ? 1 : 0);
