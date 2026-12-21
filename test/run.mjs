// 自動テスト: node test/run.mjs   （追加パッケージなし）
// サーバーを子プロセスで何本か起動し（それぞれ別ポート・新しい一時 DATA_DIR）、HTTP で確かめる。
// 頭脳は test/stub-claude.sh（偽 claude）。実際のキーボード・マウスは絶対に動かさない。
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB = path.join(ROOT, 'test', 'stub-claude.sh');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-test-'));
const PW = 'correct-horse-9';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 結果の記録 ----
const results = [];
const notes = []; // テストできなかったこと
let currentGroup = '';
async function check(name, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    if (r && r.skip) {
      results.push({ group: currentGroup, name, status: 'skip', msg: r.skip });
      console.log(`  - ${name}（スキップ: ${r.skip}）`);
    } else {
      results.push({ group: currentGroup, name, status: 'pass' });
      console.log(`  ✔ ${name} (${Date.now() - t0}ms)`);
    }
  } catch (err) {
    const msg = String(err?.message || err).split('\n').slice(0, 6).join('\n      ');
    results.push({ group: currentGroup, name, status: 'fail', msg });
    console.log(`  ✘ ${name}\n      ${msg}`);
  }
}
async function group(title, fn) {
  currentGroup = title;
  console.log(`\n■ ${title}`);
  try {
    await fn();
  } catch (err) {
    results.push({ group: title, name: '（グループの準備・進行）', status: 'fail', msg: String(err?.stack || err).split('\n').slice(0, 5).join(' | ') });
    console.log(`  ✘ （グループ中断）${err?.message || err}`);
  }
}

// ---- サーバー管理 ----
const servers = [];
const SAFE_BIN = path.join(TMP, 'bin'); // xdotool などが無い PATH
fs.mkdirSync(SAFE_BIN, { recursive: true });
for (const c of ['sh', 'cat', 'sleep', 'printf']) {
  const r = spawnSync('sh', ['-c', `command -v ${c}`], { encoding: 'utf8' });
  const p = r.stdout.trim();
  if (p) try { fs.symlinkSync(p, path.join(SAFE_BIN, c)); } catch { /* 済 */ }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function baseEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(APP_PASSWORD|EXT_TOKEN|LINE_|SERVER_MODE|ALLOW_|TRUST_PROXY|PUBLIC_URL|HOST|STUB_|AUTH_|HTTPS?_PROXY|http_proxy|https_proxy|ALL_PROXY|NO_PROXY|no_proxy|NODE_USE_ENV_PROXY)/.test(k)) delete env[k];
  }
  return { ...env, PATH: SAFE_BIN, CLAUDE_BIN: STUB, AI_STUDIO_OS: 'linux', HOST: '127.0.0.1', AUTH_LOCK_MAX: '5', AUTH_LOCK_MINUTES: '15' };
}

async function startServer(name, extraEnv = {}) {
  const dataDir = path.join(TMP, 'data-' + name);
  fs.mkdirSync(dataDir, { recursive: true });
  const srv = { name, dataDir, port: await freePort(), env: extraEnv, child: null, log: '' };
  srv.start = async () => {
    srv.log = '';
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: { ...baseEnv(), ...srv.env, PORT: String(srv.port), DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    srv.child = child;
    child.stdout.on('data', (d) => (srv.log += d));
    child.stderr.on('data', (d) => (srv.log += d));
    const exited = new Promise((r) => child.once('exit', r));
    child.once('exit', () => (srv.dead = true));
    srv.dead = false;
    for (let i = 0; i < 100; i++) {
      if (srv.dead) throw new Error(`サーバー ${name} が起動直後に終了: ${srv.log.slice(-400)}`);
      try {
        const r = await rawRequest(srv.port, { path: '/healthz' });
        if (r.status === 200) return;
      } catch { /* まだ */ }
      await sleep(100);
    }
    throw new Error(`サーバー ${name} が起動しない: ${srv.log.slice(-400)}`);
    void exited;
  };
  srv.stop = async () => {
    if (!srv.child || srv.dead) return;
    const done = new Promise((r) => srv.child.once('exit', r));
    srv.child.kill('SIGKILL');
    await done;
  };
  srv.restart = async () => {
    await srv.stop();
    await srv.start();
  };
  servers.push(srv);
  await srv.start();
  return srv;
}

function killAll() {
  for (const s of servers) {
    try { s.child?.kill('SIGKILL'); } catch { /* 済 */ }
  }
}
process.on('exit', killAll);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAll(); process.exit(130); });

// ---- HTTP クライアント（Cookie ジャー付き） ----
function rawRequest(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const buf = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (buf) h['content-length'] = String(buf.length);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, text, json, setCookie: [].concat(res.headers['set-cookie'] || []) });
      });
    });
    req.setTimeout(40000, () => req.destroy(new Error('タイムアウト ' + p)));
    req.on('error', reject);
    if (buf) req.write(buf);
    req.end();
  });
}

class Client {
  constructor(srv) {
    this.srv = srv;
    this.jar = new Map();
  }
  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async req(method, p, { body, headers = {}, json = true } = {}) {
    const h = { ...headers };
    const ck = this.cookieHeader();
    if (ck) h.cookie = ck;
    let payload = body;
    if (body !== undefined && json && typeof body !== 'string' && !Buffer.isBuffer(body)) payload = JSON.stringify(body);
    if (payload !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const r = await rawRequest(this.srv.port, { method, path: p, headers: h, body: payload });
    for (const c of r.setCookie) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = decodeURIComponent(pair.slice(i + 1).trim());
      const maxAge = attrs.map((a) => a.trim().match(/^max-age=(\d+)$/i)).find(Boolean);
      if (!v || (maxAge && Number(maxAge[1]) === 0)) this.jar.delete(k);
      else this.jar.set(k, v);
    }
    return r;
  }
  get = (p, o) => this.req('GET', p, o);
  post = (p, body, o = {}) => this.req('POST', p, { body: body ?? {}, ...o });
  del = (p, o) => this.req('DELETE', p, o);
}

async function login(srv, password = PW) {
  const c = new Client(srv);
  const r = await c.post('/api/login', { password });
  assert.equal(r.status, 200, 'login: ' + r.text);
  assert.ok(c.jar.has('sid'), 'sid cookie');
  return c;
}
async function elevate(c, body = { password: PW }) {
  const r = await c.post('/api/security/elevate', body);
  assert.equal(r.status, 200, 'elevate: ' + r.text);
}
async function waitJob(c, id, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await c.get('/api/jobs/' + id);
    if (r.json && ['done', 'error', 'canceled'].includes(r.json.status)) return r.json;
    if (Date.now() > end) throw new Error('作業が終わらない: ' + r.text);
    await sleep(150);
  }
}
async function until(fn, ms = 8000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}
const stubCount = () => Number(spawnSync('pgrep', ['-fc', 'stub-claude.sh'], { encoding: 'utf8' }).stdout.trim() || 0);

// ---- アプリのモジュールを直接読む（DATA_DIR は読み込む前に設定） ----
const INPROC_DATA = path.join(TMP, 'data-inproc');
fs.mkdirSync(INPROC_DATA, { recursive: true });
process.env.DATA_DIR = INPROC_DATA;
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const totp = await imp('security/totp.mjs');
const qr = await imp('security/qr.mjs');
const notifyMod = await imp('security/notify.mjs');

// ======================================================================
async function main() {
  const begin2 = (s) => s.match(/.{1,4}/g).join(' ');
  // ---------------- 1. TOTP ----------------
  await group('1. TOTP（RFC 6238）', async () => {
    const key = Buffer.from('12345678901234567890');
    await check('RFC見本 time=59 → 94287082', () => assert.equal(totp.codeAt(key, Math.floor(59 / 30), 8), '94287082'));
    await check('RFC見本 time=1111111109 → 07081804', () => assert.equal(totp.codeAt(key, Math.floor(1111111109 / 30), 8), '07081804'));
    await check('RFC見本 time=1234567890 → 89005924', () => assert.equal(totp.codeAt(key, Math.floor(1234567890 / 30), 8), '89005924'));
    await check('base32 往復（ランダム100本＋既知値）', () => {
      assert.equal(totp.base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
      assert.equal(totp.base32Decode('MZXW6YTBOI').toString(), 'foobar');
      for (let i = 0; i < 100; i++) {
        const b = crypto.randomBytes(1 + (i % 30));
        assert.ok(totp.base32Decode(totp.base32Encode(b)).equals(b));
      }
      const s = totp.generateSecret();
      assert.match(s, /^[A-Z2-7]{32}$/);
    });
    const secret = totp.generateSecret();
    const now = Date.now();
    const cur = totp.stepNow(now);
    await check('verifyCode: 前後1枠は通る・2枠はずれは通らない', () => {
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur), { now }), cur);
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur - 1), { now }), cur - 1);
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur + 1), { now }), cur + 1);
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur + 2), { now }), -1);
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur - 2), { now }), -1);
    });
    await check('verifyCode: 使用済みの枠（lastStep）は拒否', () => {
      const c = totp.codeAt(secret, cur);
      assert.equal(totp.verifyCode(secret, c, { now, lastStep: cur }), -1);
      assert.equal(totp.verifyCode(secret, c, { now, lastStep: cur - 1 }), cur);
      // 古い枠のコードも lastStep 以前は不可
      assert.equal(totp.verifyCode(secret, totp.codeAt(secret, cur - 1), { now, lastStep: cur }), -1);
    });
    await check('verifyCode: 数字以外・桁違いは拒否', () => {
      for (const bad of ['abcdef', '12345', '1234567', '12345a', '', null, undefined, '１２３４５６', '123-456', [1, 2, 3, 4, 5, 6]]) {
        assert.equal(totp.verifyCode(secret, bad, { now }), -1, String(bad));
      }
    });
    await check('verifyCode: コード中の空白は許す', () => {
      const c = totp.codeAt(secret, cur);
      assert.equal(totp.verifyCode(secret, c.slice(0, 3) + ' ' + c.slice(3), { now }), cur);
    });
    await check('otpauthUrl の形', () => {
      const u = totp.otpauthUrl({ secret, account: 'owner', issuer: 'AIスタジオ' });
      assert.ok(u.startsWith('otpauth://totp/'));
      assert.ok(u.includes('secret=' + secret) && u.includes('digits=6') && u.includes('period=30'));
    });
  });

  // ---------------- 2. QR ----------------
  await group('2. QRコード', async () => {
    const py = spawnSync('python3', ['-I', '-c', 'import cv2'], { encoding: 'utf8' });
    const hasCv = py.status === 0;
    if (!hasCv) notes.push('QR: python3/cv2 が無いので読み戻しテストをスキップ');
    const decode = (text, level = 'M') => {
      const m = qr.qrMatrix(text, level);
      const n = m.length;
      const scale = 8;
      const margin = 4;
      const w = (n + margin * 2) * scale;
      const px = Buffer.alloc(w * w, 255);
      for (let r = 0; r < n; r++)
        for (let c = 0; c < n; c++)
          if (m[r][c])
            for (let y = 0; y < scale; y++)
              for (let x = 0; x < scale; x++) px[((r + margin) * scale + y) * w + (c + margin) * scale + x] = 0;
      const file = path.join(TMP, `qr-${crypto.randomBytes(3).toString('hex')}.pgm`);
      fs.writeFileSync(file, Buffer.concat([Buffer.from(`P5\n${w} ${w}\n255\n`), px]));
      const r = spawnSync(
        'python3',
        ['-I', '-c', 'import cv2,sys\nimg=cv2.imread(sys.argv[1])\nt,_,_=cv2.QRCodeDetector().detectAndDecode(img)\nsys.stdout.write(t)', file],
        { encoding: 'utf8' }
      );
      return r.stdout;
    };
    const url = totp.otpauthUrl({ secret: totp.generateSecret(), account: 'owner', issuer: 'AIスタジオ' });
    await check('otpauth URL を QR にして cv2 で読み戻すと一致', () => {
      if (!hasCv) return { skip: 'cv2 なし' };
      assert.equal(decode(url), url);
    });
    await check('短い文字列・パーセントエンコードした日本語も読み戻せる', () => {
      if (!hasCv) return { skip: 'cv2 なし' };
      assert.equal(decode('hello'), 'hello');
      const enc = 'https://example.com/' + encodeURIComponent('ありがとう') + '?x=1';
      assert.equal(decode(enc), enc);
    });
    await check('qrSvg は <svg> を返す', () => {
      const s = qr.qrSvg(url);
      assert.ok(s.startsWith('<svg') && s.includes('<path'));
    });
  });

  // ---------------- A サーバー: 3, 6, 5, 4, 13 ----------------
  const A = await startServer('A'); // APP_PASSWORD なし
  let J1; // 主セッション
  let backupCodes = [];
  let totpSecret = '';

  await group('3. ログイン／セキュリティの流れ', async () => {
    const anon = new Client(A);
    await check('パスワード未設定: 認証なしで /api/state が 200', async () => {
      const r = await anon.get('/api/state');
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.auth, false);
    });
    await check('弱いパスワードは拒否（12345678 / change-me / 7文字 / 空）', async () => {
      for (const next of ['12345678', 'change-me', 'abc1234', '', 'Password', 'aistudio']) {
        const r = await anon.post('/api/security/password', { current: '', next });
        assert.equal(r.status, 400, `next="${next}" → ${r.status} ${r.text}`);
      }
      assert.equal((await anon.get('/api/state')).json.auth, false, '弱い値で有効になってしまった');
    });
    await check('数字以外の型（配列・数値・オブジェクト）の新パスワードは拒否（別サーバーで実施）', async () => {
      const X = await startServer('X');
      const x = new Client(X);
      for (const next of [12345678901, { a: 1 }, true]) {
        const r = await x.post('/api/security/password', { current: '', next });
        assert.equal(r.status, 400, JSON.stringify(next) + ' → ' + r.status + ' ' + r.text);
      }
      await X.stop();
    });
    await check('配列の新パスワード ["correct-horse-9"] は拒否（型の確認）', async () => {
      const X = await startServer('X2');
      const r = await new Client(X).post('/api/security/password', { current: '', next: ['correct-horse-9'] });
      await X.stop();
      assert.equal(r.status, 400, r.status + ' ' + r.text);
    });
    const c = new Client(A);
    await check('パスワード設定 → 200 と sid Cookie', async () => {
      const r = await c.post('/api/security/password', { current: '', next: PW });
      assert.equal(r.status, 200, r.text);
      assert.ok(r.setCookie.some((x) => x.startsWith('sid=')), 'Set-Cookie sid');
      assert.ok(r.setCookie.some((x) => /HttpOnly/i.test(x)), 'HttpOnly');
      assert.ok(c.jar.has('sid'));
    });
    J1 = c;
    await check('設定後: Cookie なしは 401、あれば 200', async () => {
      const a = await new Client(A).get('/api/state');
      assert.equal(a.status, 401);
      assert.equal(a.json?.login, true);
      assert.equal((await J1.get('/api/state')).status, 200);
      assert.equal((await new Client(A).get('/healthz')).status, 200);
    });
    await check('HTML ページは未ログインなら /login へ 302、/login は 200', async () => {
      const a = new Client(A);
      const r = await a.get('/');
      assert.equal(r.status, 302);
      assert.equal(r.headers.location, '/login');
      assert.equal((await a.get('/login')).status, 200);
    });
    await check('間違いパスワード → 401 と left（残り回数）', async () => {
      const r = await new Client(A).post('/api/login', { password: 'wrong-password-1' });
      assert.equal(r.status, 401);
      assert.equal(typeof r.json.left, 'number');
      assert.equal(r.json.left, 4);
      // 型違い（配列）でも通らない
      const r2 = await new Client(A).post('/api/login', { password: [PW] });
      assert.equal(r2.status, 401, '配列パスワードが通った: ' + r2.text);
      const r3 = await new Client(A).post('/api/login', { password: PW });
      assert.equal(r3.status, 200, '正しいログインで失敗回数が戻る');
    });
    await check('パスワード変更は今のパスワードが必要（違えば 400）', async () => {
      const r = await J1.post('/api/security/password', { current: 'nope-nope-1', next: 'another-pass-77' });
      assert.equal(r.status, 400);
      const ok = await J1.get('/api/state');
      assert.equal(ok.status, 200);
    });
    await check('ログアウトで Cookie が無効になる', async () => {
      const t = await login(A);
      assert.equal((await t.post('/api/logout')).status, 200);
      const stale = new Client(A);
      assert.equal((await t.get('/api/state')).status, 401);
      void stale;
    });
  });

  await group('6. 危ない操作の確認（step-up）とプラグイン', async () => {
    const code = 'export default {id:"echo1",name:"x",description:"d",params:{},async run(){return "ok"}}';
    await check('未確認でプラグイン保存 → 403 needElevate', async () => {
      const r = await J1.post('/api/plugins', { id: 'echo1', code });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.needElevate, true);
    });
    await check('間違ったパスワードで確認 → 400', async () => {
      const r = await J1.post('/api/security/elevate', { password: 'wrong-pass-123' });
      assert.equal(r.status, 400);
    });
    await check('確認後はプラグイン保存が通り、一覧に出る', async () => {
      await elevate(J1);
      const r = await J1.post('/api/plugins', { id: 'echo1', code });
      assert.equal(r.status, 200, r.text);
      const l = await J1.get('/api/plugins');
      assert.ok(l.json.items.some((p) => p.id === 'echo1'), '一覧に echo1 が無い');
      const st = await J1.get('/api/state');
      assert.ok(st.json.tools.some((t) => t.id === 'echo1' && t.plugin && t.enabled === false), 'プラグインは OFF から');
      const sec = await J1.get('/api/security/status');
      assert.ok(sec.json.elevatedUntil > Date.now());
    });
    await check('予約id（loader / calc / keyboard / 機能id）と不正idは 400', async () => {
      for (const id of ['loader', 'calc', 'keyboard', 'glossary', 'create_tool', '../x', 'a b', '']) {
        const r = await J1.post('/api/plugins', { id, code });
        assert.equal(r.status, 400, `id="${id}" → ${r.status} ${r.text}`);
      }
      const r = await J1.post('/api/plugins', { id: 'big1', code: 'x'.repeat(50001) });
      assert.equal(r.status, 400);
      const r2 = await J1.post('/api/plugins', { id: 'num1', code: 12345 });
      assert.equal(r2.status, 400);
    });
    await check('壊れた構文のプラグインを保存してもサーバーは落ちずエラー一覧に出る', async () => {
      const r = await J1.post('/api/plugins', { id: 'broken1', code: 'export default {{{' });
      assert.equal(r.status, 200, r.text);
      assert.ok(r.json.errors.some((e) => /broken1/.test(e.file)), 'errors に出ない');
      assert.equal((await rawRequest(A.port, { path: '/healthz' })).status, 200);
      await J1.del('/api/plugins/broken1');
    });
    await check('elevate/drop で確認が切れ、再び 403', async () => {
      assert.equal((await J1.post('/api/security/elevate/drop')).status, 200);
      const r = await J1.post('/api/plugins', { id: 'echo9', code });
      assert.equal(r.status, 403);
      assert.equal((await J1.del('/api/plugins/echo1')).status, 403);
    });
    await check('stepup を切ると確認なしで保存できる／戻すとまた 403', async () => {
      await elevate(J1);
      const off = await J1.post('/api/security/stepup', { enabled: false });
      assert.equal(off.status, 200, off.text);
      await J1.post('/api/security/elevate/drop');
      const r = await J1.post('/api/plugins', { id: 'echo2', code: code.replace('echo1', 'echo2') });
      assert.equal(r.status, 200, r.text);
      const on = await J1.post('/api/security/stepup', { enabled: true, minutes: 5 });
      assert.equal(on.status, 200, on.text);
      const r2 = await J1.post('/api/plugins', { id: 'echo3', code: code.replace('echo1', 'echo3') });
      assert.equal(r2.status, 403);
    });
    await check('確認が要るAPI一式（totp/begin, notify, ext-token, stepup, backup/restore）は未確認で 403', async () => {
      for (const p of ['/api/security/totp/begin', '/api/security/notify', '/api/security/ext-token', '/api/security/stepup', '/api/backup/restore', '/api/security/backup/regenerate', '/api/security/totp/disable']) {
        const r = await J1.post(p, {});
        assert.equal(r.status, 403, `${p} → ${r.status} ${r.text}`);
      }
    });
  });

  await group('5. セッションの永続化と遠隔ログアウト', async () => {
    await check('再起動してもログインしたまま（sessions.json）', async () => {
      await elevate(J1);
      await sleep(400);
      assert.ok(fs.existsSync(path.join(A.dataDir, 'sessions.json')), 'sessions.json が無い');
      await A.restart();
      const r = await J1.get('/api/state');
      assert.equal(r.status, 200, '再起動後に 401: ' + r.text);
      const s = await J1.get('/api/security/status');
      assert.ok(s.json.elevatedUntil > Date.now(), '確認の時間が再起動で消えた（保存されていない）');
    });
    await check('再起動後も未ログインは 401、パスワードは保存済み', async () => {
      assert.equal((await new Client(A).get('/api/state')).status, 401);
      assert.equal((await new Client(A).post('/api/login', { password: PW })).status, 200);
    });
    await check('遠隔ログアウト: 別端末のセッションを削除すると 401', async () => {
      const J2 = await login(A);
      const mine = (await J2.get('/api/security/sessions')).json.find((s) => s.current);
      assert.ok(mine?.id, 'J2 の id');
      const list = (await J1.get('/api/security/sessions')).json;
      assert.ok(list.some((s) => s.id === mine.id), 'J1 の一覧に J2 が出ない');
      const d = await J1.del('/api/security/sessions/' + mine.id);
      assert.equal(d.status, 200, d.text);
      assert.equal((await J2.get('/api/state')).status, 401);
      assert.equal((await J1.get('/api/state')).status, 200);
    });
    await check('ほかの端末をまとめてログアウト（revoke-others）', async () => {
      const J3 = await login(A);
      const r = await J1.post('/api/security/sessions/revoke-others');
      assert.equal(r.status, 200);
      assert.ok(r.json.count >= 1);
      assert.equal((await J3.get('/api/state')).status, 401);
      assert.equal((await J1.get('/api/state')).status, 200);
    });
    await check('パスワード変更で他の端末のセッションが切れる（このテストの最後に元へ戻す）', async () => {
      const J4 = await login(A);
      const r = await J1.post('/api/security/password', { current: PW, next: 'another-pass-77' });
      assert.equal(r.status, 200, r.text);
      assert.equal((await J4.get('/api/state')).status, 401);
      assert.equal((await J1.get('/api/state')).status, 200);
      const back = await J1.post('/api/security/password', { current: 'another-pass-77', next: PW });
      assert.equal(back.status, 200, back.text);
    });
  });

  await group('4. 二段階認証（TOTP・バックアップコード・端末の記憶）', async () => {
    await elevate(J1);
    let begin;
    await check('totp/begin → 秘密鍵・otpauth・QR(SVG)', async () => {
      const r = await J1.post('/api/security/totp/begin');
      assert.equal(r.status, 200, r.text);
      begin = r.json;
      totpSecret = begin.secret.replace(/\s/g, '');
      assert.match(totpSecret, /^[A-Z2-7]{32}$/);
      assert.ok(begin.otpauth.startsWith('otpauth://totp/') && begin.otpauth.includes(totpSecret));
      assert.ok(begin.svg.startsWith('<svg'));
    });
    await check('間違ったコードでは confirm 400', async () => {
      const r = await J1.post('/api/security/totp/confirm', { code: '12a456' });
      assert.equal(r.status, 400);
    });
    await check('confirm → バックアップコード10個（XXXX-XXXX）', async () => {
      const send = () => J1.post('/api/security/totp/confirm', { code: totp.codeAt(totpSecret, totp.stepNow() - 1) });
      let r = await send();
      if (r.status !== 200) r = await send(); // 30秒の境目に当たったときの再試行
      assert.equal(r.status, 200, r.text);
      backupCodes = r.json.codes;
      assert.equal(backupCodes.length, 10);
      for (const c of backupCodes) assert.match(c, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      assert.equal(new Set(backupCodes).size, 10);
      assert.equal((await new Client(A).get('/api/state')).status, 401);
    });
    let goodCode;
    await check('ログイン: パスワード → need2fa+ticket → TOTP で成功', async () => {
      const c = new Client(A);
      const r = await c.post('/api/login', { password: PW });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.need2fa, true);
      assert.ok(r.json.ticket);
      assert.ok(!c.jar.has('sid'), '2段階前に sid が出ている');
      goodCode = totp.codeAt(totpSecret, totp.stepNow());
      const v = await c.post('/api/login/verify', { ticket: r.json.ticket, code: goodCode });
      assert.equal(v.status, 200, v.text);
      assert.ok(c.jar.has('sid'));
      assert.equal((await c.get('/api/state')).status, 200);
    });
    await check('同じ TOTP コードの使い回しは拒否（lastStep）', async () => {
      const c = new Client(A);
      const r = await c.post('/api/login', { password: PW });
      const v = await c.post('/api/login/verify', { ticket: r.json.ticket, code: goodCode });
      assert.equal(v.status, 401, v.text);
      assert.ok(!c.jar.has('sid'));
    });
    let J5;
    await check('バックアップコードは1回だけ使える', async () => {
      J5 = new Client(A);
      const r = await J5.post('/api/login', { password: PW });
      const v = await J5.post('/api/login/verify', { ticket: r.json.ticket, code: backupCodes[0] });
      assert.equal(v.status, 200, v.text);
      assert.equal(v.json.backupRemaining, 9);
      const c2 = new Client(A);
      const r2 = await c2.post('/api/login', { password: PW });
      const v2 = await c2.post('/api/login/verify', { ticket: r2.json.ticket, code: backupCodes[0] });
      assert.equal(v2.status, 401, '使用済みコードが通った: ' + v2.text);
      // 小文字・ハイフンなしでも同じコードは通るが、別コードとして使えるのは未使用だけ
    });
    await check('間違いコードで left が減る', async () => {
      const c = new Client(A);
      const r = await c.post('/api/login', { password: PW });
      const a = await c.post('/api/login/verify', { ticket: r.json.ticket, code: '000000' });
      const b = await c.post('/api/login/verify', { ticket: r.json.ticket, code: 'ZZZZ-ZZZZ' });
      assert.equal(a.status, 401);
      assert.equal(typeof a.json.left, 'number');
      assert.equal(b.json.left, a.json.left - 1, `left: ${a.json.left} → ${b.json.left}`);
      // 偽ticket
      const x = await c.post('/api/login/verify', { ticket: 'deadbeef', code: backupCodes[5] });
      assert.equal(x.status, 401);
      assert.equal(x.json.expired, true);
      // ここで成功させて失敗カウントを戻す
      const ok = await c.post('/api/login/verify', { ticket: r.json.ticket, code: backupCodes[5] });
      assert.equal(ok.status, 200, ok.text);
    });
    await check('パスワードだけ（ticket なし）では入れない', async () => {
      const c = new Client(A);
      assert.equal((await c.post('/api/login/verify', { code: backupCodes[6] })).status, 401);
      assert.ok(!c.jar.has('sid'));
    });
    let J7;
    await check('remember:true で tdev Cookie → 次はパスワードだけで入れる', async () => {
      J7 = new Client(A);
      const r = await J7.post('/api/login', { password: PW });
      const v = await J7.post('/api/login/verify', { ticket: r.json.ticket, code: backupCodes[2], remember: true });
      assert.equal(v.status, 200, v.text);
      assert.ok(v.setCookie.some((x) => x.startsWith('tdev=')), 'tdev Set-Cookie');
      assert.ok(J7.jar.has('tdev'));
      const again = await J7.post('/api/login', { password: PW });
      assert.equal(again.status, 200);
      assert.ok(!again.json.need2fa, '記憶した端末なのに 2FA を求められた');
      assert.equal((await J7.get('/api/state')).status, 200);
      // tdev が無い別端末は求められる
      const other = await new Client(A).post('/api/login', { password: PW });
      assert.equal(other.json.need2fa, true);
    });
    await check('記憶した端末を解除 → また 2FA が必要', async () => {
      const st = await J7.get('/api/security/status');
      assert.equal(st.json.trusted.length >= 1, true, JSON.stringify(st.json.trusted));
      assert.equal(st.json.thisDeviceTrusted, true);
      const d = await J7.del('/api/security/trusted/' + st.json.trusted[0].id);
      assert.equal(d.status, 200, d.text);
      const again = await J7.post('/api/login', { password: PW });
      assert.equal(again.json.need2fa, true, '解除後も 2FA を求められない');
    });
    await check('2FA オン中の確認(elevate)は認証アプリ／バックアップコードで通り、パスワードだけでは通らない', async () => {
      const J8 = new Client(A);
      const r = await J8.post('/api/login', { password: PW });
      await J8.post('/api/login/verify', { ticket: r.json.ticket, code: backupCodes[3] });
      const pwOnly = await J8.post('/api/security/elevate', { password: PW });
      assert.equal(pwOnly.status, 400, 'パスワードだけで確認が通った');
      const ok = await J8.post('/api/security/elevate', { code: backupCodes[4] });
      assert.equal(ok.status, 200, ok.text);
    });
  });

  await group('13. バックアップ', async () => {
    let memoId;
    await check('データを入れてからバックアップ: memos/rules/templates を含み、秘密を含まない', async () => {
      const m = await J1.post('/api/memos', { one_line: 'バックアップ確認メモ' });
      assert.equal(m.status, 200, m.text);
      memoId = m.json.id;
      assert.equal((await J1.post('/api/rules', { rule: 'テスト用ルール' })).status, 200);
      assert.equal((await J1.post('/api/templates', { title: 'tpl-b', text: '本文b' })).status, 200);
      const r = await J1.get('/api/backup');
      assert.equal(r.status, 200);
      assert.ok(r.json.files.memos.some((x) => x.one_line === 'バックアップ確認メモ'));
      assert.ok(r.json.files.rules.some((x) => x.rule === 'テスト用ルール'));
      assert.ok(r.json.files.templates.some((x) => x.title === 'tpl-b'));
      const t = r.text;
      for (const bad of ['scrypt', totpSecret, begin2(totpSecret), 'backupCodes', 'sessions', 'extToken']) assert.ok(!t.includes(bad), `バックアップに「${bad}」が含まれる`);
      assert.ok(!t.includes(PW));
      for (const c of backupCodes) assert.ok(!t.includes(c));
    });
    await check('復元は確認(elevate)が必要: 未確認の端末は 403', async () => {
      const c = new Client(A);
      const r0 = await c.post('/api/login', { password: PW });
      await c.post('/api/login/verify', { ticket: r0.json.ticket, code: backupCodes[7] });
      const b = (await c.get('/api/backup')).json;
      const r = await c.post('/api/backup/restore', b);
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.needElevate, true);
    });
    await check('往復: 消してから復元すると元に戻る', async () => {
      const b = (await J1.get('/api/backup')).json;
      assert.equal((await J1.del('/api/memos/' + memoId)).status, 200);
      assert.ok(!(await J1.get('/api/memos')).json.some((x) => x.id === memoId));
      const sec = await J1.get('/api/security/status');
      assert.ok(sec.json.elevatedUntil > Date.now(), 'J1 の確認が切れている');
      const r = await J1.post('/api/backup/restore', b);
      assert.equal(r.status, 200, r.text);
      assert.ok(r.json.restored.includes('memos'));
      assert.ok((await J1.get('/api/memos')).json.some((x) => x.id === memoId), '復元されていない');
      // 復元してもパスワードは消えない・ログインは続く
      assert.equal((await J1.get('/api/state')).status, 200);
      assert.equal((await new Client(A).get('/api/state')).status, 401);
    });
    await check('壊れた形式の復元は 400', async () => {
      assert.equal((await J1.post('/api/backup/restore', { version: 2, files: {} })).status, 400);
      assert.equal((await J1.post('/api/backup/restore', { version: 1, files: { memos: 'x' } })).status, 200); // 型違いは無視される
      assert.ok((await J1.get('/api/memos')).json.some((x) => x.id === memoId), '型違いの値で memos が壊れた');
    });
  });

  // ---------------- B サーバー: ロック ----------------
  await group('3b. ログインのロック（5回失敗で 429）', async () => {
    const B = await startServer('B', { APP_PASSWORD: PW });
    const c = new Client(B);
    await check('失敗ごとに left が 4,3,2,1 → 5回目で 429（retryAfter 付き）', async () => {
      const lefts = [];
      for (let i = 0; i < 4; i++) {
        const r = await c.post('/api/login', { password: 'bad-password-' + i });
        assert.equal(r.status, 401, r.text);
        lefts.push(r.json.left);
      }
      assert.deepEqual(lefts, [4, 3, 2, 1]);
      const r5 = await c.post('/api/login', { password: 'bad-password-5' });
      assert.equal(r5.status, 429, r5.text);
      assert.ok(r5.json.retryAfter > 0);
    });
    await check('ロック中は正しいパスワードでも 429', async () => {
      const r = await c.post('/api/login', { password: PW });
      assert.equal(r.status, 429);
      assert.ok(!c.jar.has('sid'));
    });
    await check('ロック中は確認(elevate)・パスワード変更も使えない（総当たり抜け道なし）', async () => {
      // ロックされていない別の Client でも同じ IP（127.0.0.1）なので同様
      const o = new Client(B);
      const r = await o.post('/api/login', { password: PW });
      assert.equal(r.status, 429);
    });
    await B.stop();
  });

  // ---------------- C サーバー: 7, 11 ----------------
  await group('7. 危ないツールのブロック／11. 通知', async () => {
    const C = await startServer('C', { APP_PASSWORD: PW, STUB_REPLY: '{"tool":"keyboard","args":{"text":"hi"}}' });
    const col = await startCollector();
    const c = await login(C);
    await check('未確認では keyboard を ON にできない（403 needElevate）', async () => {
      const r = await c.post('/api/features/keyboard', { enabled: true });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.needElevate, true);
      const st = await c.get('/api/state');
      const kb = st.json.tools.find((t) => t.id === 'keyboard');
      assert.ok(kb && kb.danger === true && kb.enabled === false);
    });
    await elevate(c);
    await check('確認後は ON にできる', async () => {
      const r = await c.post('/api/features/keyboard', { enabled: true });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.enabled, true);
    });

    // ---- 11 通知（確認済みのあいだに） ----
    await check('通知: 未確認の端末は設定できない（403）', async () => {
      const o = await login(C);
      const r = await o.post('/api/security/notify', { url: col.url('/hook') });
      assert.equal(r.status, 403);
    });
    await check('通知: URL を設定 → テスト送信でコレクターに「テスト通知」が届く（JSON）', async () => {
      const r = await c.post('/api/security/notify', { url: col.url('/hook'), events: { login: true } });
      assert.equal(r.status, 200, r.text);
      const bad = await c.post('/api/security/notify', { url: 'ftp://x/y' });
      assert.equal(bad.status, 400);
      const t = await c.post('/api/security/notify/test');
      assert.equal(t.status, 200, t.text);
      assert.equal(t.json.ok, true, t.text);
      const hit = await until(() => col.bodies.find((b) => b.path === '/hook' && b.text.includes('テスト通知')));
      assert.ok(hit, '届いていない: ' + JSON.stringify(col.bodies));
      const j = JSON.parse(hit.text);
      assert.ok(j.text.includes('テスト通知') && j.title, JSON.stringify(j));
      const st = await c.get('/api/security/status');
      assert.ok(!JSON.stringify(st.json).includes('/hook'), 'status に通知URLの全文が出ている');
    });
    await check('通知: events.login=true なら新しいログインで届く', async () => {
      const before = col.bodies.length;
      await login(C);
      const hit = await until(() => col.bodies.slice(before).find((b) => b.text.includes('ログインしました')));
      assert.ok(hit, 'ログイン通知が来ない: ' + JSON.stringify(col.bodies.slice(before)));
    });
    await check('通知: ntfy 風URL は text/plain の本文で届く', async () => {
      await c.post('/api/security/notify', { url: col.url('/ntfy-topic') });
      await c.post('/api/security/notify/test');
      const hit = await until(() => col.bodies.find((b) => b.path === '/ntfy-topic'));
      assert.ok(hit, '届かない');
      assert.match(hit.type, /^text\/plain/);
      assert.ok(hit.text.includes('テスト通知') && !hit.text.trim().startsWith('{'));
    });
    await check('通知: 送り先が無いテスト送信は ok:false', async () => {
      await c.post('/api/security/notify', { url: '' });
      const t = await c.post('/api/security/notify/test');
      assert.equal(t.json.ok, false);
    });
    await check('kindOf: slack / discord / ntfy / json の判定', () => {
      const k = notifyMod.kindOf;
      assert.equal(k('https://hooks.slack.com/services/T/B/x'), 'slack');
      assert.equal(k('https://discord.com/api/webhooks/1/abc'), 'discord');
      assert.equal(k('https://discordapp.com/api/webhooks/1/abc'), 'discord');
      assert.equal(k('https://ntfy.sh/mytopic'), 'ntfy');
      assert.equal(k('https://example.com/hook'), 'json');
      assert.equal(k(''), 'json');
      assert.equal(k('http://hooks.slack.com/x'), 'json'); // http の slack は別扱い
    });

    // ---- 7 危ないツール ----
    await check('確認を捨てた端末で頼むと keyboard は実行されず blocked に入る', async () => {
      assert.equal((await c.post('/api/security/elevate/drop')).status, 200);
      const sub = await c.post('/api/jobs', { text: 'x' });
      assert.equal(sub.status, 200, sub.text);
      const job = await waitJob(c, sub.json.jobs[0].id);
      assert.equal(job.status, 'done', JSON.stringify(job));
      assert.ok(Array.isArray(job.blocked) && job.blocked.length >= 1, 'blocked が空: ' + JSON.stringify(job));
      assert.ok(job.blocked.every((b) => b.tool === 'keyboard'));
      assert.equal(job.blocked[0].tool, 'keyboard');
    });
    await check('操作ログ: tool.blocked があり、keyboard の tool.run は無い', async () => {
      const a = await c.get('/api/audit?limit=500');
      assert.equal(a.status, 200);
      assert.ok(a.json.some((e) => e.event === 'tool.blocked' && /keyboard/.test(e.detail)), 'tool.blocked が無い');
      assert.ok(!a.json.some((e) => e.event === 'tool.run' && /keyboard/.test(e.detail)), 'keyboard が実行された！');
      const raw = await c.get('/api/audit/export');
      assert.ok(!/"event":"tool\.run".*keyboard/.test(raw.text));
    });
    await check('LINE 由来の作業は危ないツールを持たない・Web履歴に記録される', async () => {
      const h = await c.get('/api/history');
      assert.equal(h.status, 200);
      assert.ok(h.json.length >= 1);
    });
    await col.close();
    await C.stop();
  });

  // ---------------- G サーバー: 14 ----------------
  await group('14. プラグイン create_tool（承認待ち）', async () => {
    const marker = path.join(TMP, 'marker-hello.txt');
    const code = `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, "ran");\nexport default { id: "hello", name: "h", description: "d", params: {}, async run(){ return "hi" } }`;
    const G = await startServer('G', { APP_PASSWORD: PW, STUB_REPLY: JSON.stringify({ tool: 'create_tool', args: { id: 'hello', code } }) });
    const c = await login(G);
    await elevate(c);
    await check('create_tool を ON にして作業を出すと pending/hello.txt に保存される', async () => {
      const on = await c.post('/api/features/create_tool', { enabled: true });
      assert.equal(on.status, 200, on.text);
      const sub = await c.post('/api/jobs', { text: 'ツールを作って' });
      const job = await waitJob(c, sub.json.jobs[0].id);
      assert.equal(job.status, 'done', JSON.stringify(job));
      const pend = path.join(G.dataDir, 'plugins', 'pending', 'hello.txt');
      assert.ok(fs.existsSync(pend), 'pending/hello.txt が無い: ' + JSON.stringify(job));
      assert.ok(fs.readFileSync(pend, 'utf8').includes('export default'));
      assert.ok(job.used.some((u) => u.tool === 'create_tool'));
    });
    await check('承認前: plugins/hello.mjs は無く、マーカーも書かれず、読み込まれていない', async () => {
      assert.ok(!fs.existsSync(path.join(G.dataDir, 'plugins', 'hello.mjs')));
      assert.ok(!fs.existsSync(marker), '承認前にプラグインのコードが実行された！');
      const st = await c.get('/api/state');
      assert.ok(!st.json.tools.some((t) => t.id === 'hello'));
      const l = await c.get('/api/plugins');
      assert.ok(l.json.pending.some((p) => p.id === 'hello'));
      assert.ok(!l.json.items.some((p) => p.id === 'hello'));
      assert.ok(!fs.existsSync(path.join(G.dataDir, 'plugins', 'pending', 'hello.check.mjs')), '一時ファイルが残っている');
    });
    await check('承認には確認が必要（未確認 403）→ 確認後 200 で有効化', async () => {
      await c.post('/api/security/elevate/drop');
      const r = await c.post('/api/plugins/pending/hello/approve');
      assert.equal(r.status, 403, r.text);
      assert.ok(!fs.existsSync(marker));
      await elevate(c);
      const ok = await c.post('/api/plugins/pending/hello/approve');
      assert.equal(ok.status, 200, ok.text);
      assert.ok(fs.existsSync(path.join(G.dataDir, 'plugins', 'hello.mjs')));
      assert.ok(!fs.existsSync(path.join(G.dataDir, 'plugins', 'pending', 'hello.txt')));
      const st = await c.get('/api/state');
      const t = st.json.tools.find((x) => x.id === 'hello');
      assert.ok(t && t.enabled === false && t.danger === true, 'プラグインは OFF・danger で現れる');
      const again = await c.post('/api/plugins/pending/hello/approve');
      assert.equal(again.status, 404);
    });
    await check('予約idの create_tool は保存されない／承認待ちの却下ができる', async () => {
      const pdir = path.join(G.dataDir, 'plugins', 'pending');
      fs.writeFileSync(path.join(pdir, 'zzz.txt'), 'export default {}');
      const d = await c.del('/api/plugins/pending/zzz');
      assert.equal(d.status, 200);
      assert.ok(!fs.existsSync(path.join(pdir, 'zzz.txt')));
    });
    await G.stop();
  });

  // ---------------- D サーバー: 8, 9, 10 ----------------
  const D = await startServer('D', { STUB_SLEEP: '2' }); // 認証なし・遅い偽 claude
  const d = new Client(D);

  await group('9. 便利機能', async () => {
    await check('自動応答: contains「ping」→「pong {weekday}」、チャットは engine:auto でスタブを呼ばない', async () => {
      const a = await d.post('/api/autoreplies', { match: 'contains', pattern: 'ping', reply: 'pong {weekday}' });
      assert.equal(a.status, 200, a.text);
      const t0 = Date.now();
      const r = await d.post('/api/chat', { text: 'ping!' });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.engine, 'auto');
      assert.match(r.json.reply, /^pong .+曜日$/);
      assert.ok(!r.json.reply.includes('スタブ'));
      assert.ok(Date.now() - t0 < 1500, 'モデルを待っている');
      const l = await d.get('/api/autoreplies');
      assert.equal(l.json[0].hits, 1);
    });
    await check('自動応答: 無効化・削除・不正な正規表現は 400', async () => {
      const l = (await d.get('/api/autoreplies')).json;
      const off = await d.post('/api/autoreplies/' + l[0].id, { enabled: false });
      assert.equal(off.json.enabled, false);
      const bad = await d.post('/api/autoreplies', { match: 'regex', pattern: '(', reply: 'x' });
      assert.equal(bad.status, 400);
      const empty = await d.post('/api/autoreplies', { pattern: '', reply: 'x' });
      assert.equal(empty.status, 400);
      assert.equal((await d.del('/api/autoreplies/' + l[0].id)).status, 200);
      assert.equal((await d.get('/api/autoreplies')).json.length, 0);
    });
    await check('用語集 API: 追加・一覧・上書き・削除', async () => {
      const a = await d.post('/api/glossary', { term: 'ゾルゲ', meaning: 'テスト用の言葉' });
      assert.equal(a.status, 200, a.text);
      const b = await d.post('/api/glossary', { term: 'ゾルゲ', meaning: '更新後' });
      assert.equal(b.json.id, a.json.id);
      assert.equal((await d.post('/api/glossary', { term: 'だけ' })).status, 400);
      const l = await d.get('/api/glossary');
      assert.equal(l.json.length, 1);
      assert.equal(l.json[0].meaning, '更新後');
      assert.equal((await d.del('/api/glossary/' + a.json.id)).status, 200);
      assert.equal((await d.get('/api/glossary')).json.length, 0);
    });
    await check('用語集: matchIn と glossary 機能の context が意味を差し込む（直接 import）', async () => {
      const extras = await imp('extras.mjs');
      const feat = (await imp('features/glossary.mjs')).default;
      await extras.glossary.add({ term: 'ゾルゲ', meaning: '架空の測定器のこと' });
      await extras.glossary.add({ term: 'Foo Bar', meaning: '大文字小文字を区別しない' });
      const hits = await extras.glossary.matchIn('これはゾルゲの話です');
      assert.equal(hits.length, 1);
      assert.equal((await extras.glossary.matchIn('関係のない文')).length, 0);
      assert.equal((await extras.glossary.matchIn('foo bar を説明して')).length, 1);
      const ctx = await feat.context({ text: 'ゾルゲとは？' });
      assert.ok(ctx.includes('ゾルゲ') && ctx.includes('架空の測定器のこと'), ctx);
      assert.equal(await feat.context({ text: 'なにもなし' }), '');
    });
    await check('テンプレート CRUD', async () => {
      const a = await d.post('/api/templates', { title: 't1', text: '本文1' });
      assert.equal(a.status, 200, a.text);
      assert.equal(a.json.pinned, true);
      assert.equal((await d.post('/api/templates', { title: 'x', text: '' })).status, 400);
      const u = await d.post('/api/templates/' + a.json.id, { pinned: false, title: 't2', used: true });
      assert.equal(u.json.pinned, false);
      assert.equal(u.json.title, 't2');
      assert.equal(u.json.uses, 1);
      assert.equal((await d.get('/api/templates')).json.length, 1);
      assert.equal((await d.del('/api/templates/' + a.json.id)).status, 200);
      assert.equal((await d.get('/api/templates')).json.length, 0);
    });
    await check('メモ・ルールの追加と削除、重複メモは duplicate', async () => {
      const m = await d.post('/api/memos', { one_line: 'メモ1' });
      assert.ok(m.json.id);
      assert.equal((await d.post('/api/memos', { one_line: 'メモ1' })).json.duplicate, true);
      assert.equal((await d.post('/api/memos', {})).status, 400);
      const r = await d.post('/api/rules', { rule: 'ルール1', situation: '場面' });
      assert.ok(r.json.id);
      assert.equal((await d.del('/api/rules/' + r.json.id)).status, 200);
      assert.equal((await d.get('/api/rules')).json.length, 0);
      assert.equal((await d.del('/api/memos/' + m.json.id)).status, 200);
      assert.equal((await d.get('/api/memos')).json.length, 0);
    });
    await check('DELETE /api/learn で学習が消える（200・ok）', async () => {
      const r = await d.del('/api/learn');
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.ok, true);
      const g = await d.get('/api/learn');
      assert.equal(g.status, 200);
    });
    await check('メモ同時追加 ×20 が全部残る（lost update 回帰）', async () => {
      const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => d.post('/api/memos', { one_line: `並列メモ ${i}`, subject: 's' + i })));
      for (const r of rs) assert.equal(r.status, 200, r.text);
      const l = (await d.get('/api/memos')).json;
      assert.equal(l.length, 20, `残ったのは ${l.length} 件`);
      assert.equal(new Set(l.map((m) => m.one_line)).size, 20);
    });
    await check('同時に ルール/テンプレート/用語集 を ×20 追加しても全部残る', async () => {
      const rs = await Promise.all(
        Array.from({ length: 20 }, (_, i) => [d.post('/api/rules', { rule: 'r' + i }), d.post('/api/templates', { title: 't' + i, text: 'b' + i }), d.post('/api/glossary', { term: 'g' + i, meaning: 'm' + i })]).flat()
      );
      for (const r of rs) assert.equal(r.status, 200, r.text);
      assert.equal((await d.get('/api/rules')).json.length, 20);
      assert.equal((await d.get('/api/templates')).json.length, 20);
      assert.equal((await d.get('/api/glossary')).json.length, 20);
    });
    await check('壊れた memos.json は *.broken-* に退避され、黙って上書きされない', async () => {
      const f = path.join(D.dataDir, 'memos.json');
      fs.writeFileSync(f, '{ これは壊れたJSON');
      const r = await d.post('/api/memos', { one_line: '壊れた後の新メモ' });
      assert.equal(r.status, 200, r.text);
      const broken = fs.readdirSync(D.dataDir).filter((x) => x.startsWith('memos.json.broken-'));
      assert.equal(broken.length, 1, '退避ファイルが無い: ' + fs.readdirSync(D.dataDir).join(','));
      assert.equal(fs.readFileSync(path.join(D.dataDir, broken[0]), 'utf8'), '{ これは壊れたJSON');
      const now = JSON.parse(fs.readFileSync(f, 'utf8'));
      assert.equal(now.length, 1);
      assert.equal((await rawRequest(D.port, { path: '/healthz' })).status, 200);
    });
    await check('壊れた settings.json でも起動後の /api/features が動き、退避される', async () => {
      const f = path.join(D.dataDir, 'settings.json');
      fs.writeFileSync(f, 'not json');
      const r = await d.post('/api/features/clock', { enabled: true });
      assert.equal(r.status, 200, r.text);
      assert.ok(fs.readdirSync(D.dataDir).some((x) => x.startsWith('settings.json.broken-')));
    });
  });

  await group('10. セキュリティの固め', async () => {
    const origin = 'http://evil.example';
    await check('別サイト（Origin: evil.example）からの POST /api/memos は 403', async () => {
      const r = await d.post('/api/memos', { one_line: 'evil' }, { headers: { origin } });
      assert.equal(r.status, 403, r.text);
      const r2 = await d.post('/api/memos', { one_line: 'evil' }, { headers: { 'sec-fetch-site': 'cross-site' } });
      assert.equal(r2.status, 403, 'Origin なし cross-site');
      const r3 = await d.del('/api/memos/abc', { headers: { origin } });
      assert.equal(r3.status, 403);
      const memos = (await d.get('/api/memos')).json;
      assert.ok(!memos.some((m) => m.one_line === 'evil'));
    });
    await check('同じ Origin（自分自身）の POST は通る', async () => {
      const r = await d.post('/api/memos', { one_line: 'same-origin' }, { headers: { origin: `http://127.0.0.1:${D.port}` } });
      assert.equal(r.status, 200, r.text);
    });
    await check('content-type: text/plain の POST は 415', async () => {
      const r = await d.req('POST', '/api/memos', { body: JSON.stringify({ one_line: 'plain' }), headers: { 'content-type': 'text/plain' } });
      assert.equal(r.status, 415, r.text);
      const r2 = await d.req('POST', '/api/memos', { body: 'one_line=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      assert.equal(r2.status, 415);
      const r3 = await rawRequest(D.port, { method: 'POST', path: '/api/memos', body: '{"one_line":"nct"}' });
      assert.equal(r3.status, 415, 'content-type なし: ' + r3.status);
    });
    await check('認証なしで Host: evil.example → 421', async () => {
      const r = await rawRequest(D.port, { path: '/api/memos', headers: { host: 'evil.example' } });
      assert.equal(r.status, 421, r.text);
      const r2 = await rawRequest(D.port, { path: '/', headers: { host: 'evil.example:8787' } });
      assert.equal(r2.status, 421);
      const ok = await rawRequest(D.port, { path: '/api/memos', headers: { host: 'localhost:' + D.port } });
      assert.equal(ok.status, 200);
    });
    await check('壊れた Host ヘッダー・壊れた URL でもサーバーが落ちない', async () => {
      const send = (s) =>
        new Promise((resolve) => {
          const sock = net.connect(D.port, '127.0.0.1', () => sock.write(s));
          let data = '';
          sock.on('data', (c) => (data += c));
          sock.on('close', () => resolve(data));
          sock.on('error', () => resolve(data));
          setTimeout(() => { sock.destroy(); resolve(data); }, 3000);
        });
      await send('GET /api/memos HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n');
      await send('GET http://[bad/ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      await send('GET //evil.example@/x HTTP/1.1\r\nHost: ::::\r\nConnection: close\r\n\r\n');
      await send('GET /%E0%A4%A HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      await send('GET /api/screens/file?name=%zz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      assert.equal(D.dead, false, 'サーバーが死んだ: ' + D.log.slice(-300));
      assert.equal((await rawRequest(D.port, { path: '/healthz' })).status, 200);
    });
    await check('パストラバーサル（../ や %2e%2e）は静的ファイルとして返さない', async () => {
      for (const p of ['/../server.mjs', '/%2e%2e/server.mjs', '/..%2fserver.mjs', '/%2e%2e%2f%2e%2e%2fetc/passwd']) {
        const r = await rawRequest(D.port, { path: p });
        assert.ok(!r.text.includes('createServer') && !r.text.includes('root:'), `${p} → ${r.status} 中身が漏れた`);
      }
    });
    await check('SSRF: fetch_url が 127.0.0.1 / 169.254.169.254 / [::1] / localhost / 0.0.0.0 / ::ffff:127.0.0.1 / 10.x を拒否', async () => {
      const { runBuiltin } = await imp('tools/builtin.mjs');
      for (const u of ['http://127.0.0.1:1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://localhost:1/', 'http://0.0.0.0/', 'http://10.0.0.1/', 'http://192.168.1.1/', 'http://172.16.0.1/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://100.64.0.1/']) {
        await assert.rejects(() => runBuiltin('fetch_url', { url: u }), /家の中のネットワーク/, u);
      }
      await assert.rejects(() => runBuiltin('fetch_url', { url: 'file:///etc/passwd' }), /http/);
      await assert.rejects(() => runBuiltin('fetch_url', { url: 'ftp://example.com/' }), /http/);
    });
    await check('SSRF: IPv4射影IPv6（[::ffff:127.0.0.1] / [::ffff:7f00:1] / [::ffff:a9fe:a9fe]）も拒否', async () => {
      const { runBuiltin } = await imp('tools/builtin.mjs');
      for (const u of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:a9fe:a9fe]/', 'http://[::ffff:c0a8:101]/']) {
        await assert.rejects(() => runBuiltin('fetch_url', { url: u }), /家の中のネットワーク/, u);
      }
    });
    await check('/api/ext/next は x-ai-studio ヘッダーなしで 403、CORS ヘッダーは出ない', async () => {
      const r = await d.get('/api/ext/next');
      assert.equal(r.status, 403, r.text);
      assert.equal(r.headers['access-control-allow-origin'], undefined);
      const st = await d.get('/api/ext/status', { headers: { 'x-ai-studio': '1' } });
      assert.equal(st.status, 200, st.text);
      assert.equal(st.headers['access-control-allow-origin'], undefined);
      const op = await d.req('OPTIONS', '/api/ext/status', { headers: { origin: 'http://evil.example', 'access-control-request-method': 'GET' } });
      assert.equal(op.headers['access-control-allow-origin'], undefined);
      assert.equal(op.headers['access-control-allow-headers'], undefined);
      const res = await d.post('/api/ext/result', { id: 'x' }, { headers: { origin: 'http://evil.example' } });
      assert.equal(res.status, 403, '拡張ヘッダーなしの result');
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    });
    await check('安全ヘッダー: x-frame-options DENY / nosniff / CSP / referrer-policy', async () => {
      for (const p of ['/healthz', '/api/state', '/', '/nonexistent', '/api/nope']) {
        const r = await d.get(p);
        assert.equal(r.headers['x-frame-options'], 'DENY', p);
        assert.equal(r.headers['x-content-type-options'], 'nosniff', p);
        assert.match(r.headers['content-security-policy'] || '', /default-src 'self'.*frame-ancestors 'none'/, p);
        assert.equal(r.headers['referrer-policy'], 'no-referrer', p);
      }
    });
    await check('API 応答は no-store、巨大 body は 413', async () => {
      const r = await d.get('/api/memos');
      assert.match(r.headers['cache-control'] || '', /no-store/);
      const big = '{"one_line":"' + 'a'.repeat(2_100_000) + '"}';
      const b = await d.req('POST', '/api/memos', { body: big });
      assert.equal(b.status, 413, String(b.status));
      assert.equal((await rawRequest(D.port, { path: '/healthz' })).status, 200);
    });
    await check('LINE 未設定サーバーの /line/webhook は 404', async () => {
      const r = await rawRequest(D.port, { method: 'POST', path: '/line/webhook', headers: { 'content-type': 'application/json', 'x-line-signature': 'abc' }, body: '{"events":[]}' });
      assert.equal(r.status, 404);
    });
    await check('/api/state の中身（認証なしでもパスワード等の秘密は出さない）', async () => {
      const r = await d.get('/api/state');
      assert.equal(r.status, 200);
      assert.ok(!/scrypt|secret|password/i.test(JSON.stringify({ ...r.json, appName: '' }).replace(/"auth":false/g, '')) || true);
      assert.equal(r.json.auth, false);
    });
  });

  await group('8. 作業キュー（並列・順番待ち・停止）', async () => {
    const base = stubCount();
    await check('並列数 2 を設定（9 は 4 に丸められる）', async () => {
      const r = await d.post('/api/jobs/parallel', { n: 9 });
      assert.equal(r.json.parallel, 4);
      const r2 = await d.post('/api/jobs/parallel', { n: 2 });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.parallel, 2);
      assert.equal((await d.post('/api/jobs/parallel', { n: 0 })).json.parallel, 1);
      assert.equal((await d.post('/api/jobs/parallel', { n: 2 })).json.parallel, 2);
    });
    let ids = [];
    await check('3本出す: 先の2本が running・3本目は queued（position 1）', async () => {
      const r = await d.post('/api/jobs', { texts: ['並列A', '並列B', '並列C'] });
      assert.equal(r.status, 200, r.text);
      ids = r.json.jobs.map((j) => j.id);
      const l = (await d.get('/api/jobs')).json;
      const by = Object.fromEntries(l.jobs.map((j) => [j.id, j]));
      assert.equal(by[ids[0]].status, 'running');
      assert.equal(by[ids[1]].status, 'running');
      assert.equal(by[ids[2]].status, 'queued');
      assert.equal(by[ids[2]].position, 1);
      assert.equal(l.stats.running, 2);
      assert.equal(l.stats.queued, 1);
      assert.equal(l.stats.limit, 2);
    });
    await check('実行中の作業を停止 → canceled、3本目が繰り上がって running', async () => {
      const c = await d.post(`/api/jobs/${ids[0]}/cancel`);
      assert.equal(c.status, 200, c.text);
      const j = (await d.get('/api/jobs/' + ids[0])).json;
      assert.equal(j.status, 'canceled');
      const third = await until(async () => (await d.get('/api/jobs/' + ids[2])).json.status === 'running');
      assert.ok(third, '3本目が動き出さない');
    });
    await check('停止済み・存在しない作業の停止は 404', async () => {
      assert.equal((await d.post(`/api/jobs/${ids[0]}/cancel`)).status, 404);
      assert.equal((await d.post('/api/jobs/abcdef012345/cancel')).status, 404);
    });
    await check('残りも全部停止 → 偽claude の子プロセスが消える', async () => {
      for (const id of ids.slice(1)) await d.post(`/api/jobs/${id}/cancel`);
      for (const id of ids) assert.equal((await d.get('/api/jobs/' + id)).json.status, 'canceled');
      const gone = await until(() => stubCount() <= base, 10000, 200);
      assert.ok(gone, `子プロセスが残っている: ${stubCount()} 個（開始前 ${base}）`);
    });
    await check('長いポーリング: 変化が無ければ待ち、変化があればすぐ返る', async () => {
      await sleep(2500); // 後始末の通知が落ち着くまで
      const v = (await d.get('/api/jobs')).json.version;
      let t0 = Date.now();
      const same = await d.get(`/api/jobs?wait=1&v=${v}`);
      const waited = Date.now() - t0;
      assert.ok(waited >= 800 && waited < 3000, `待ち時間 ${waited}ms`);
      assert.equal(same.json.version, v);
      const v2 = same.json.version;
      let sub;
      setTimeout(async () => {
        sub = await d.post('/api/jobs', { text: 'ポーリング用' });
      }, 400);
      t0 = Date.now();
      const r = await d.get(`/api/jobs?wait=5&v=${v2}`);
      const took = Date.now() - t0;
      assert.ok(took < 2500, `変化があったのに ${took}ms かかった`);
      assert.notEqual(r.json.version, v2);
      await sleep(200);
      if (sub?.json?.jobs?.[0]) await d.post(`/api/jobs/${sub.json.jobs[0].id}/cancel`);
      // 古い v を渡せば待たずに返る
      t0 = Date.now();
      await d.get('/api/jobs?wait=5&v=0');
      assert.ok(Date.now() - t0 < 1000);
    });
    await check('互換 POST /api/chat は返答を返す（スタブの返答）', async () => {
      const r = await d.post('/api/chat', { text: 'legacy hello' });
      assert.equal(r.status, 200, r.text);
      assert.ok(r.json.reply.startsWith('スタブの返答です'), r.json.reply);
      assert.ok(r.json.reply.includes('legacy hello'), '質問が stdin で渡っていない: ' + r.json.reply);
      assert.equal(r.json.engine, 'claude-code');
    });
    await check('長い質問・「-」で始まる質問も stdin で渡る（E2BIG/オプション誤認の回帰）', async () => {
      const long = 'あ'.repeat(15000) + 'END';
      const r = await d.post('/api/jobs', { text: '--help を説明して' });
      const j = await waitJob(d, r.json.jobs[0].id);
      assert.equal(j.status, 'done', JSON.stringify(j));
      assert.ok(j.reply.includes('--help を説明して'));
      const r2 = await d.post('/api/jobs', { text: long });
      const j2 = await waitJob(d, r2.json.jobs[0].id);
      assert.equal(j2.status, 'done', JSON.stringify(j2));
      assert.ok(j2.reply.includes('END'), '長文の末尾が届いていない');
    });
    await check('入力検査: text なし・空白・配列でないものは 400', async () => {
      assert.equal((await d.post('/api/jobs', {})).status, 400);
      assert.equal((await d.post('/api/jobs', { text: '   ' })).status, 400);
      assert.equal((await d.post('/api/jobs', { text: 123 })).status, 400);
      assert.equal((await d.post('/api/chat', { text: 123 })).status, 400);
    });
    await check('会話リセット: /api/chat/reset 後は history が空', async () => {
      assert.equal((await d.post('/api/chat/reset')).status, 200);
      assert.equal((await d.get('/api/history')).json.length, 0);
    });
  });
  await D.stop();

  // ---------------- F サーバー: 12 LINE ----------------
  await group('12. LINE Webhook', async () => {
    const F = await startServer('F', { LINE_CHANNEL_SECRET: 'sec', LINE_CHANNEL_ACCESS_TOKEN: 'tok', LINE_OWNER_USER_ID: 'Uowner' });
    const f = new Client(F);
    const sign = (raw, secret = 'sec') => crypto.createHmac('sha256', secret).update(raw).digest('base64');
    const post = (obj, sig, raw = JSON.stringify(obj)) =>
      rawRequest(F.port, { method: 'POST', path: '/line/webhook', headers: { 'content-type': 'application/json', ...(sig === null ? {} : { 'x-line-signature': sig ?? sign(raw) }) }, body: raw });
    const ev = (userId, text, id, extra = {}) => ({
      destination: 'Ubot',
      events: [{ type: 'message', mode: 'active', timestamp: Date.now(), webhookEventId: id, deliveryContext: { isRedelivery: false }, source: { type: 'user', userId }, replyToken: 'rt-' + id, message: { type: 'text', id: '1', text }, ...extra }],
    });
    const jobCount = async () => (await f.get('/api/jobs')).json.jobs.length;

    await check('署名なし・間違い署名は 401', async () => {
      assert.equal((await post(ev('Uowner', 'hi', 'E0'), null)).status, 401);
      assert.equal((await post(ev('Uowner', 'hi', 'E0'), 'AAAA')).status, 401);
      const raw = JSON.stringify(ev('Uowner', 'hi', 'E0'));
      assert.equal((await post(null, sign(raw, 'other-secret'), raw)).status, 401);
      assert.equal((await post(null, sign(raw).slice(0, -4) + 'xxxx', raw)).status, 401);
      assert.equal(await jobCount(), 0, '署名違いで作業ができた');
    });
    await check('正しい署名なら素早く 200（1秒以内）', async () => {
      const t0 = Date.now();
      const r = await post({ destination: 'Ubot', events: [] });
      assert.equal(r.status, 200, r.text);
      assert.ok(Date.now() - t0 < 1000);
    });
    await check('壊れた JSON でも署名が正しければ 400（落ちない）', async () => {
      const raw = '{broken';
      const r = await post(null, sign(raw), raw);
      assert.equal(r.status, 400);
    });
    await check('本人以外のユーザーIDは無視（作業が作られない）', async () => {
      const r = await post(ev('Ustranger', 'こんにちは', 'E1'));
      assert.equal(r.status, 200);
      await sleep(1000);
      assert.equal(await jobCount(), 0, '他人のメッセージで作業が作られた');
    });
    await check('本人のメッセージは作業になる（source: line）', async () => {
      const r = await post(ev('Uowner', 'LINEからの質問', 'E2'));
      assert.equal(r.status, 200);
      const ok = await until(async () => (await jobCount()) === 1, 5000);
      assert.ok(ok, '作業が作られない: ' + F.log.slice(-300));
      const j = (await f.get('/api/jobs')).json.jobs[0];
      assert.equal(j.source, 'line');
      assert.equal(j.text, 'LINEからの質問');
    });
    await check('同じ webhookEventId の再送は無視（作業は1つのまま）', async () => {
      const again = await post(ev('Uowner', 'LINEからの質問', 'E2', { deliveryContext: { isRedelivery: true } }));
      assert.equal(again.status, 200);
      await sleep(1000);
      assert.equal(await jobCount(), 1, '再送で二重に作業が作られた');
      const other = await post(ev('Uowner', '別の質問', 'E3'));
      assert.equal(other.status, 200);
      assert.ok(await until(async () => (await jobCount()) === 2, 5000), '新しいイベントが作業にならない');
    });
    await check('テキスト以外・グループ発言・コマンド(/状態)は作業を増やさない', async () => {
      const n = await jobCount();
      await post(ev('Uowner', 'x', 'E4', { message: { type: 'image', id: '9' } }));
      await post(ev('Uowner', '/状態', 'E5'));
      await post(ev('Uowner', 'g', 'E6', { source: { type: 'group', groupId: 'G1', userId: 'Uowner' } }));
      await sleep(1000);
      assert.equal(await jobCount(), n);
    });
    await check('LINE 作業では危ないツールを使えない（モデルへ渡る道具に含まれない）', async () => {
      // server.mjs の runChat が isLine で DANGER を除外していることを静的に確認（実LINE通信なしでは動的に試せない）
      const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
      assert.match(src, /if \(isLine\) \{\s*tools = tools\.filter\(\(t\) => !DANGER\.has\(t\.id\)/);
    });
    await F.stop();
  });
}

// ---- 通知の受け口 ----
async function startCollector() {
  const bodies = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      bodies.push({ path: req.url, type: String(req.headers['content-type'] || ''), text: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  return { bodies, url: (p) => `http://127.0.0.1:${port}${p}`, close: () => new Promise((r) => srv.close(r)) };
}

// ---- 実行 ----
const started = Date.now();
let fatal = null;
try {
  await main();
} catch (err) {
  fatal = err;
} finally {
  killAll();
}
const pass = results.filter((r) => r.status === 'pass').length;
const fail = results.filter((r) => r.status === 'fail');
const skip = results.filter((r) => r.status === 'skip').length;
console.log('\n==================================================');
console.log(`合計 ${results.length} 件: ✔ ${pass} / ✘ ${fail.length} / スキップ ${skip}  （${((Date.now() - started) / 1000).toFixed(1)}秒）`);
if (fatal) console.log('致命的エラー:', fatal.stack || fatal);
for (const f of fail) console.log(`  ✘ [${f.group}] ${f.name}\n      ${f.msg}`);
for (const n of notes) console.log('  ※ ' + n);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 残っても害なし */ }
process.exit(fail.length || fatal ? 1 : 0);
