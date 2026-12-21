// ログインとセキュリティ。
//
// - パスワード: 画面で設定したもの（data/security.json に scrypt で保存）が優先。無ければ APP_PASSWORD。
//   どちらも無ければ、今まで通り認証なし（家の中用）。
// - 二段階認証: 認証アプリの6桁コード（TOTP）+ バックアップコード10個 + 「この端末を30日記憶」
// - ロック: 同じIPから5回続けて失敗すると15分ログインできない（記憶した端末は別枠）
// - セッション: data/sessions.json に保存（再起動してもログインしたまま）。端末一覧と遠隔ログアウト
// - 危ない操作の前の再確認: 確認すると10分間だけ、マウス・キーボード・プラグイン保存などができる
import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

import { DATA, APP_NAME } from './paths.mjs';
import { readJson, writeJson, withLock } from './lib/jsonfile.mjs';
import { generateSecret, verifyCode, otpauthUrl, stepNow } from './security/totp.mjs';
import { qrSvg } from './security/qr.mjs';
import { audit, readAudit } from './security/audit.mjs';
import { notify, configureNotify, NOTIFY_EVENTS } from './security/notify.mjs';
import { parseCookies, clientIp, deviceLabel } from './security/device.mjs';

const scrypt = promisify(crypto.scrypt);

const SEC_FILE = path.join(DATA, 'security.json');
const SES_FILE = path.join(DATA, 'sessions.json');

const ENV_PASSWORD = process.env.APP_PASSWORD || '';
const ENV_EXT_TOKEN = process.env.EXT_TOKEN || '';
const SESSION_MS = Math.max(1, Number(process.env.SESSION_HOURS) || 24) * 3600e3;
const LOCK_MAX = Math.max(1, Number(process.env.AUTH_LOCK_MAX) || 5);
const LOCK_MS = Math.max(1, Number(process.env.AUTH_LOCK_MINUTES) || 15) * 60e3;
const TRUST_MS = 30 * 24 * 3600e3;
const TICKET_MS = 5 * 60e3;
const PENDING_MS = 10 * 60e3;
const BACKUP_COUNT = 10;
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ISSUER = APP_NAME;
const WEAK = new Set(['change-me', 'change-me-too', 'password', 'admin', '1234', '12345678', 'aistudio']);

const DEFAULT_SEC = () => ({
  password: null, // { algo, salt, hash, N, r, p, changedAt }
  totp: null, // { secret, enabledAt, lastStep }
  backupCodes: [], // [{ hash, usedAt }]
  trusted: [], // [{ id, hash, label, ip, createdAt, expiresAt, lastUsed }]
  knownDevices: [], // [sha256(端末ID)]
  extToken: null, // { hash, createdAt }
  lastLoginAt: '',
  stepUp: { enabled: true, minutes: 10 },
  notify: {
    url: '',
    line: false,
    events: { login: false, newDevice: true, lock: true, security: true, jobDone: false },
    jobMinSec: 30,
  },
});

let sec = DEFAULT_SEC();
let sessions = [];
const fails = new Map(); // key -> { count, until, last }
const tickets = new Map(); // ticket -> { exp, ip, tries }
const pendingTotp = new Map(); // sessionId -> { secret, exp }

// ---------- 小道具 ----------

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randomHex = (n) => crypto.randomBytes(n).toString('hex');

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function safeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return safeEqualHex(sha256(a), sha256(b));
}

async function hashPassword(pw) {
  const salt = randomHex(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const hash = (await scrypt(String(pw), salt, 64, { N, r, p })).toString('hex');
  return { algo: 'scrypt', salt, hash, N, r, p, changedAt: new Date().toISOString() };
}

async function verifyHash(pw, rec) {
  if (!rec || rec.algo !== 'scrypt') return false;
  const got = (await scrypt(String(pw), rec.salt, 64, { N: rec.N, r: rec.r, p: rec.p })).toString('hex');
  return safeEqualHex(got, rec.hash);
}

async function saveSec() {
  await withLock(SEC_FILE, () => writeJson(SEC_FILE, sec, { secret: true }));
}

let sesTimer = null;
function saveSessions(now = false) {
  const doSave = () =>
    withLock(SES_FILE, () => writeJson(SES_FILE, sessions, { secret: true })).catch(() => {});
  if (now) {
    clearTimeout(sesTimer);
    sesTimer = null;
    return doSave();
  }
  if (!sesTimer) {
    sesTimer = setTimeout(() => {
      sesTimer = null;
      doSave();
    }, 3000);
  }
  return Promise.resolve();
}

function cookie(name, value, req, maxAgeSec) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = req.socket?.encrypted || proto === 'https' ? '; Secure' : '';
  const v = value == null ? '' : encodeURIComponent(value);
  return `${name}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

export function addCookie(res, str) {
  const prev = res.getHeader('set-cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  list.push(str);
  res.setHeader('set-cookie', list);
}

// ---------- 起動 ----------

export async function initAuth() {
  const saved = await readJson(SEC_FILE, null);
  const base = DEFAULT_SEC();
  sec = saved
    ? {
        ...base,
        ...saved,
        stepUp: { ...base.stepUp, ...(saved.stepUp || {}) },
        notify: { ...base.notify, ...(saved.notify || {}), events: { ...base.notify.events, ...(saved.notify?.events || {}) } },
      }
    : base;
  const list = await readJson(SES_FILE, []);
  const now = Date.now();
  sessions = Array.isArray(list) ? list.filter((s) => s && s.hash && s.expiresAt > now) : [];
  sec.trusted = (sec.trusted || []).filter((t) => t.expiresAt > now);
  configureNotify({
    config: () => sec.notify,
    audit: (event, o) => audit(event, o),
  });
  setInterval(cleanup, 60e3).unref();
}

function cleanup() {
  const now = Date.now();
  const before = sessions.length;
  sessions = sessions.filter((s) => s.expiresAt > now);
  if (sessions.length !== before) saveSessions();
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
  for (const [k, v] of pendingTotp) if (v.exp < now) pendingTotp.delete(k);
  for (const [k, v] of fails) if (v.until < now && now - v.last > LOCK_MS) fails.delete(k);
}

// ---------- 状態 ----------

export const passwordSource = () => (sec.password ? 'stored' : ENV_PASSWORD ? 'env' : 'none');
export const authEnabled = () => passwordSource() !== 'none';
export const totpEnabled = () => !!sec.totp;
export const notifyConfig = () => sec.notify;

function passwordIsWeak() {
  if (sec.password) return false;
  return !!ENV_PASSWORD && (WEAK.has(ENV_PASSWORD.toLowerCase()) || ENV_PASSWORD.length < 8);
}

export const passwordWeak = () => passwordIsWeak();

async function checkPassword(pw) {
  if (typeof pw !== 'string' || !pw) return false;
  const s = pw;
  if (sec.password) return verifyHash(s, sec.password);
  if (ENV_PASSWORD) return safeEqualStr(s, ENV_PASSWORD);
  return false;
}

// ---------- 端末ID（新しい端末の判定用） ----------

export function ensureDeviceId(req, res) {
  const c = parseCookies(req);
  let did = c.did;
  if (!did || !/^[a-f0-9]{32}$/.test(did)) {
    did = randomHex(16);
    addCookie(res, cookie('did', did, req, 2 * 365 * 24 * 3600));
  }
  req.deviceId = did;
  return did;
}

// ---------- ロック ----------

function lockInfo(key) {
  const f = fails.get(key);
  if (!f) return { locked: false, count: 0 };
  if (f.until > Date.now()) return { locked: true, retryAfter: Math.ceil((f.until - Date.now()) / 1000), count: f.count };
  return { locked: false, count: f.count };
}

async function recordFail(key, req, event, detail) {
  const now = Date.now();
  const f = fails.get(key) || { count: 0, until: 0, last: 0 };
  if (f.until && f.until <= now) f.count = 0;
  f.count++;
  f.last = now;
  let lockedNow = false;
  if (f.count >= LOCK_MAX) {
    f.until = now + LOCK_MS;
    f.count = 0;
    lockedNow = true;
  }
  fails.set(key, f);
  await audit(event, { req, detail, ok: false });
  if (lockedNow) {
    const mins = Math.round(LOCK_MS / 60e3);
    await audit('auth.locked', { req, detail: `${LOCK_MAX}回失敗したので${mins}分ロック`, ok: false });
    notify('lock', `ログインに${LOCK_MAX}回失敗したので${mins}分ロックしました（${clientIp(req)} / ${deviceLabel(req.headers['user-agent'])}）`);
  }
  return { lockedNow, left: lockedNow ? 0 : LOCK_MAX - f.count, retryAfter: lockedNow ? Math.ceil(LOCK_MS / 1000) : 0 };
}

const clearFails = (key) => fails.delete(key);

// ---------- 記憶した端末 ----------

function trustedFromReq(req) {
  const t = parseCookies(req).tdev;
  if (!t || !/^[a-f0-9]{64}$/.test(t)) return null;
  const h = sha256(t);
  const now = Date.now();
  return sec.trusted.find((x) => x.expiresAt > now && safeEqualHex(x.hash, h)) || null;
}

async function addTrusted(req) {
  const token = randomHex(32);
  const rec = {
    id: randomHex(4),
    hash: sha256(token),
    label: deviceLabel(req.headers['user-agent']),
    ip: clientIp(req),
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + TRUST_MS,
    lastUsed: new Date().toISOString(),
  };
  sec.trusted = [...sec.trusted.filter((t) => t.expiresAt > Date.now()), rec].slice(-20);
  await saveSec();
  return token;
}

export const trustedCookie = (token, req) => cookie('tdev', token, req, Math.floor(TRUST_MS / 1000));

// ---------- セッション ----------

export const sessionCookie = (token, req) => cookie('sid', token, req, Math.floor(SESSION_MS / 1000));
export const clearCookie = (name, req) => cookie(name, '', req, 0);

async function securityNoticeSince(since) {
  if (!since) return null;
  const items = await readAudit({ limit: 500, category: 'auth', since });
  const n = { fails: 0, locks: 0, newDevices: 0 };
  for (const e of items) {
    if (e.event === 'auth.login_fail' || e.event === 'auth.code_fail') n.fails++;
    else if (e.event === 'auth.locked') n.locks++;
    else if (e.event === 'auth.new_device') n.newDevices++;
  }
  return n.fails || n.locks || n.newDevices ? { ...n, since } : null;
}

async function createSession(req, method) {
  const token = randomHex(32);
  const now = Date.now();
  const did = req.deviceId || '';
  const didHash = did ? sha256(did) : '';
  const label = deviceLabel(req.headers['user-agent']);
  const s = {
    id: randomHex(4),
    hash: sha256(token),
    createdAt: new Date(now).toISOString(),
    lastSeen: new Date(now).toISOString(),
    expiresAt: now + SESSION_MS,
    ip: clientIp(req),
    label,
    method,
    elevatedUntil: 0,
    notice: await securityNoticeSince(sec.lastLoginAt),
  };
  sessions.push(s);
  sessions = sessions.slice(-50);
  saveSessions(true);

  const firstEver = sec.knownDevices.length === 0;
  const isNew = didHash && !sec.knownDevices.includes(didHash);
  if (isNew) sec.knownDevices = [...sec.knownDevices, didHash].slice(-100);
  sec.lastLoginAt = s.createdAt;
  await saveSec();

  await audit('auth.login', { req, session: s, detail: method });
  if (isNew && !firstEver) {
    await audit('auth.new_device', { req, session: s, detail: label });
    notify('newDevice', `新しい端末からログインがありました: ${label}（${s.ip}）。心当たりがなければ「セキュリティ」→「ログイン中の端末」からログアウトさせて、パスワードを変えてください。`);
  }
  notify('login', `ログインしました: ${label}（${s.ip}）`);
  return { token, session: s };
}

export function getSession(req) {
  if (req._session !== undefined) return req._session;
  const t = parseCookies(req).sid;
  let found = null;
  if (t && /^[a-f0-9]{64}$/.test(t)) {
    const h = sha256(t);
    const now = Date.now();
    found = sessions.find((s) => safeEqualHex(s.hash, h)) || null;
    if (found && found.expiresAt <= now) {
      sessions = sessions.filter((s) => s !== found);
      saveSessions();
      found = null;
    }
    if (found && now - Date.parse(found.lastSeen) > 60e3) {
      found.lastSeen = new Date(now).toISOString();
      found.ip = clientIp(req);
      saveSessions();
    }
  }
  req._session = found;
  return found;
}

export function sessionById(id) {
  return sessions.find((s) => s.id === id && s.expiresAt > Date.now()) || null;
}

export function check(req) {
  if (!authEnabled()) return true;
  return !!getSession(req);
}

// 拡張は Cookie を持てないので、ヘッダーのトークンでも通す
export async function checkExt(req) {
  const given = String(req.headers['x-ext-token'] || '');
  if (given && given.length > 200) return false;
  if (given) {
    const ip = clientIp(req);
    if (lockInfo('ext:' + ip).locked) return false;
    if (ENV_EXT_TOKEN && safeEqualStr(given, ENV_EXT_TOKEN)) return true;
    if (sec.extToken && safeEqualHex(sha256(given), sec.extToken.hash)) return true;
    await recordFail('ext:' + ip, req, 'auth.login_fail', '拡張トークンが違う');
    return false;
  }
  return check(req);
}

export async function logout(req) {
  const s = getSession(req);
  if (s) {
    sessions = sessions.filter((x) => x !== s);
    await saveSessions(true);
    await audit('auth.logout', { req, session: s });
  }
}

// ---------- ログイン（2段階） ----------

export async function loginStart({ password, req }) {
  if (!authEnabled()) return { status: 'no-auth' };
  const ip = clientIp(req);
  const trusted = trustedFromReq(req);
  const key = trusted ? 'tdev:' + trusted.id : 'ip:' + ip;
  const lock = lockInfo(key);
  if (lock.locked) return { status: 'locked', retryAfter: lock.retryAfter };

  if (!(await checkPassword(password))) {
    const r = await recordFail(key, req, 'auth.login_fail', 'パスワードが違う');
    return r.lockedNow ? { status: 'locked', retryAfter: r.retryAfter } : { status: 'bad', left: r.left };
  }

  if (sec.totp && !trusted) {
    const ticket = randomHex(24);
    tickets.set(ticket, { exp: Date.now() + TICKET_MS, ip, tries: 0 });
    return { status: '2fa', ticket };
  }

  clearFails(key);
  if (trusted) {
    trusted.lastUsed = new Date().toISOString();
    await saveSec();
  }
  const method = sec.totp ? 'パスワード＋記憶した端末' : 'パスワード';
  const { token, session } = await createSession(req, method);
  return { status: 'ok', token, session };
}

async function verifySecondFactor(code, req, session) {
  const raw = String(code ?? '').trim();
  if (!sec.totp) return { ok: false };
  const digits = raw.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const st = verifyCode(sec.totp.secret, digits, { lastStep: sec.totp.lastStep ?? -1 });
    if (st < 0) return { ok: false };
    sec.totp.lastStep = st;
    await saveSec();
    return { ok: true, method: '認証アプリ' };
  }
  const norm = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (norm.length !== 8) return { ok: false };
  const h = sha256(norm);
  const hit = sec.backupCodes.find((b) => !b.usedAt && safeEqualHex(b.hash, h));
  if (!hit) return { ok: false };
  hit.usedAt = new Date().toISOString();
  await saveSec();
  const remaining = sec.backupCodes.filter((b) => !b.usedAt).length;
  await audit('auth.backup_used', { req, session, detail: `残り${remaining}個` });
  if (remaining <= 2) notify('security', `バックアップコードの残りが${remaining}個です。「セキュリティ」で作り直してください。`);
  return { ok: true, method: 'バックアップコード', remaining };
}

export async function loginVerify({ ticket, code, remember, req }) {
  const t = tickets.get(String(ticket || ''));
  if (!t || t.exp < Date.now()) {
    tickets.delete(String(ticket || ''));
    return { status: 'expired' };
  }
  const ip = clientIp(req);
  if (t.ip !== ip) {
    tickets.delete(String(ticket));
    return { status: 'expired' };
  }
  const key = 'ip:' + ip;
  const lock = lockInfo(key);
  if (lock.locked) return { status: 'locked', retryAfter: lock.retryAfter };

  const v = await verifySecondFactor(code, req, null);
  if (!v.ok) {
    t.tries++;
    if (t.tries >= LOCK_MAX) tickets.delete(String(ticket));
    const r = await recordFail(key, req, 'auth.code_fail', '確認コードが違う');
    if (r.lockedNow) return { status: 'locked', retryAfter: r.retryAfter };
    return { status: 'bad', left: r.left, expired: !tickets.has(String(ticket)) };
  }
  tickets.delete(String(ticket));
  clearFails(key);
  const { token, session } = await createSession(req, `パスワード＋${v.method}`);
  const trustedToken = remember ? await addTrusted(req) : null;
  return { status: 'ok', token, trustedToken, session, backupRemaining: v.remaining };
}

// ---------- 危ない操作の前の再確認 ----------

export function isElevated(session) {
  if (!authEnabled()) return true;
  if (!sec.stepUp.enabled) return true;
  return !!session && session.elevatedUntil > Date.now();
}

export const stepUpEnabled = () => authEnabled() && !!sec.stepUp.enabled;

export async function elevate(req, { code, password }) {
  const session = getSession(req);
  if (!authEnabled()) return { ok: true, until: 0 };
  if (!session) return { ok: false, error: 'ログインが必要です' };
  const key = 'ip:' + clientIp(req);
  const lock = lockInfo(key);
  if (lock.locked) return { ok: false, error: `ロック中です。${Math.ceil(lock.retryAfter / 60)}分後に試してください` };

  let ok;
  if (sec.totp) ok = (await verifySecondFactor(code, req, session)).ok;
  else ok = await checkPassword(password);

  if (!ok) {
    const r = await recordFail(key, req, 'security.elevate_fail', sec.totp ? 'コードが違う' : 'パスワードが違う');
    return { ok: false, error: r.lockedNow ? 'ロックしました。しばらく待ってください' : `違います（あと${r.left}回でロック）` };
  }
  clearFails(key);
  session.elevatedUntil = Date.now() + sec.stepUp.minutes * 60e3;
  saveSessions(true);
  await audit('security.elevate', { req, session, detail: `${sec.stepUp.minutes}分` });
  return { ok: true, until: session.elevatedUntil };
}

export async function dropElevation(req) {
  const s = getSession(req);
  if (s) {
    s.elevatedUntil = 0;
    saveSessions(true);
  }
}

// ---------- 画面用の状態 ----------

export async function securityStatus(req) {
  const s = getSession(req);
  const now = Date.now();
  return {
    auth: authEnabled(),
    passwordSource: passwordSource(),
    passwordWeak: passwordIsWeak(),
    totp: !!sec.totp,
    totpSince: sec.totp?.enabledAt || '',
    backupRemaining: sec.backupCodes.filter((b) => !b.usedAt).length,
    trusted: sec.trusted
      .filter((t) => t.expiresAt > now)
      .map((t) => ({ id: t.id, label: t.label, ip: t.ip, createdAt: t.createdAt, expiresAt: new Date(t.expiresAt).toISOString(), lastUsed: t.lastUsed })),
    thisDeviceTrusted: !!trustedFromReq(req),
    stepUp: { ...sec.stepUp },
    elevatedUntil: s?.elevatedUntil > now ? s.elevatedUntil : 0,
    notify: {
      url: sec.notify.url ? sec.notify.url.replace(/^(https?:\/\/[^/]+\/).{0,6}.*$/, '$1…') : '',
      hasUrl: !!sec.notify.url,
      line: !!sec.notify.line,
      events: { ...sec.notify.events },
      jobMinSec: sec.notify.jobMinSec,
      labels: NOTIFY_EVENTS,
    },
    extToken: { env: !!ENV_EXT_TOKEN, saved: !!sec.extToken, createdAt: sec.extToken?.createdAt || '' },
    session: s ? { id: s.id, method: s.method, createdAt: s.createdAt } : null,
    notice: s?.notice || null,
    lock: { max: LOCK_MAX, minutes: Math.round(LOCK_MS / 60e3) },
    sessionHours: Math.round(SESSION_MS / 3600e3),
  };
}

export function dismissNotice(req) {
  const s = getSession(req);
  if (s && s.notice) {
    s.notice = null;
    saveSessions();
  }
}

// ---------- パスワード ----------

export async function setPassword(req, { current, next }) {
  if (typeof next !== 'string' || (current != null && typeof current !== 'string')) return { ok: false, error: 'パスワードの形が正しくありません' };
  const pw = next;
  if (pw.length < 8) return { ok: false, error: '8文字以上にしてください' };
  if (pw.length > 200) return { ok: false, error: '長すぎます（200文字まで）' };
  if (WEAK.has(pw.toLowerCase())) return { ok: false, error: 'よく使われるパスワードなので別のものにしてください' };

  const wasEnabled = authEnabled();
  if (wasEnabled) {
    const key = 'ip:' + clientIp(req);
    if (lockInfo(key).locked) return { ok: false, error: 'ロック中です' };
    if (!(await checkPassword(current))) {
      const r = await recordFail(key, req, 'auth.login_fail', 'パスワード変更: 今のパスワードが違う');
      return { ok: false, error: r.lockedNow ? 'ロックしました' : `今のパスワードが違います（あと${r.left}回でロック）` };
    }
    if (safeEqualStr(pw, current)) return { ok: false, error: '今と同じパスワードです' };
  }

  sec.password = await hashPassword(pw);
  await saveSec();

  const me = getSession(req);
  const before = sessions.length;
  sessions = sessions.filter((s) => s === me);
  if (sessions.length !== before) saveSessions(true);

  await audit('security.password', { req, session: me, detail: wasEnabled ? '変更（ほかの端末はログアウト）' : '新しく設定（ログインあり になった）' });
  notify('security', wasEnabled ? 'パスワードが変更されました。' : 'パスワードが設定され、ログインが必要になりました。');

  if (!wasEnabled) {
    const { token } = await createSession(req, 'パスワード（設定直後）');
    return { ok: true, token };
  }
  return { ok: true };
}

// ---------- 二段階認証 ----------

export function totpBegin(req) {
  const s = getSession(req);
  if (!authEnabled() || !s) return { ok: false, error: '先にパスワードを設定してログインしてください' };
  if (sec.totp) return { ok: false, error: 'すでにオンです' };
  const secret = generateSecret();
  pendingTotp.set(s.id, { secret, exp: Date.now() + PENDING_MS });
  const url = otpauthUrl({ secret, account: 'owner', issuer: ISSUER });
  return { ok: true, secret: secret.match(/.{1,4}/g).join(' '), otpauth: url, svg: qrSvg(url) };
}

function makeBackupCodes() {
  const plain = [];
  for (let i = 0; i < BACKUP_COUNT; i++) {
    let s = '';
    const bytes = crypto.randomBytes(8);
    for (const b of bytes) s += BACKUP_ALPHABET[b % BACKUP_ALPHABET.length];
    plain.push(s.slice(0, 4) + '-' + s.slice(4));
  }
  return {
    plain,
    stored: plain.map((p) => ({ hash: sha256(p.replace('-', '')), usedAt: '' })),
  };
}

export async function totpConfirm(req, { code }) {
  const s = getSession(req);
  const p = s && pendingTotp.get(s.id);
  if (!p || p.exp < Date.now()) return { ok: false, error: '時間切れです。もう一度「オンにする」から始めてください' };
  const st = verifyCode(p.secret, code, { window: 1 });
  if (st < 0) return { ok: false, error: 'コードが違います。アプリに出ている6桁を入れてください（時計がずれていると合いません）' };
  pendingTotp.delete(s.id);
  const codes = makeBackupCodes();
  sec.totp = { secret: p.secret, enabledAt: new Date().toISOString(), lastStep: st };
  sec.backupCodes = codes.stored;
  sec.trusted = [];
  await saveSec();
  await audit('security.totp_on', { req, session: s });
  notify('security', '二段階認証がオンになりました。');
  return { ok: true, codes: codes.plain };
}

export async function totpDisable(req, { code }) {
  const s = getSession(req);
  if (!sec.totp) return { ok: false, error: 'オフになっています' };
  const key = 'ip:' + clientIp(req);
  if (lockInfo(key).locked) return { ok: false, error: 'ロック中です' };
  const v = await verifySecondFactor(code, req, s);
  if (!v.ok) {
    const r = await recordFail(key, req, 'auth.code_fail', '二段階認証オフ: コードが違う');
    return { ok: false, error: r.lockedNow ? 'ロックしました' : `コードが違います（あと${r.left}回でロック）` };
  }
  sec.totp = null;
  sec.backupCodes = [];
  sec.trusted = [];
  await saveSec();
  await audit('security.totp_off', { req, session: s });
  notify('security', '二段階認証がオフになりました。心当たりがなければすぐパスワードを変えてください。');
  return { ok: true };
}

export async function backupRegenerate(req, { code }) {
  const s = getSession(req);
  if (!sec.totp) return { ok: false, error: '二段階認証がオフです' };
  const key = 'ip:' + clientIp(req);
  if (lockInfo(key).locked) return { ok: false, error: 'ロック中です' };
  const digits = String(code ?? '').replace(/\s/g, '');
  const st = /^\d{6}$/.test(digits) ? verifyCode(sec.totp.secret, digits, { lastStep: sec.totp.lastStep ?? -1 }) : -1;
  if (st < 0) {
    const r = await recordFail(key, req, 'auth.code_fail', 'バックアップ作り直し: コードが違う');
    return { ok: false, error: r.lockedNow ? 'ロックしました' : `認証アプリのコードが違います（あと${r.left}回でロック）` };
  }
  sec.totp.lastStep = st;
  const codes = makeBackupCodes();
  sec.backupCodes = codes.stored;
  await saveSec();
  await audit('security.backup_regen', { req, session: s });
  return { ok: true, codes: codes.plain };
}

// ---------- 端末 ----------

export function listSessions(req) {
  const me = getSession(req);
  return sessions
    .filter((s) => s.expiresAt > Date.now())
    .map((s) => ({
      id: s.id,
      label: s.label,
      ip: s.ip,
      method: s.method,
      createdAt: s.createdAt,
      lastSeen: s.lastSeen,
      current: s === me,
    }))
    .reverse();
}

export async function revokeSession(req, id) {
  const me = getSession(req);
  const target = sessions.find((s) => s.id === id);
  if (!target) return { ok: false, error: '見つかりません' };
  sessions = sessions.filter((s) => s !== target);
  await saveSessions(true);
  await audit('security.session_revoke', { req, session: me, detail: `${target.label}（${target.ip}）` });
  return { ok: true, self: target === me };
}

export async function revokeOthers(req) {
  const me = getSession(req);
  const n = sessions.filter((s) => s !== me).length;
  sessions = sessions.filter((s) => s === me);
  await saveSessions(true);
  await audit('security.session_revoke', { req, session: me, detail: `ほかの${n}台` });
  return { ok: true, count: n };
}

export async function removeTrusted(req, id) {
  const before = sec.trusted.length;
  sec.trusted = id === 'all' ? [] : sec.trusted.filter((t) => t.id !== id);
  if (sec.trusted.length === before) return { ok: false, error: '見つかりません' };
  await saveSec();
  await audit('security.trusted_remove', { req, session: getSession(req), detail: id === 'all' ? 'すべて' : id });
  return { ok: true };
}

// ---------- 設定 ----------

export async function setStepUp(req, { enabled, minutes }) {
  if (typeof enabled === 'boolean') sec.stepUp.enabled = enabled;
  const m = Number(minutes);
  if ([5, 10, 30, 60].includes(m)) sec.stepUp.minutes = m;
  await saveSec();
  await audit('security.stepup', {
    req,
    session: getSession(req),
    detail: `${sec.stepUp.enabled ? 'オン' : 'オフ'} / ${sec.stepUp.minutes}分`,
  });
  return { ok: true, stepUp: { ...sec.stepUp } };
}

export async function setNotify(req, { url, line, events, jobMinSec }) {
  if (typeof url === 'string') {
    const u = url.trim();
    if (u && !/^https?:\/\/[^\s]+$/i.test(u)) return { ok: false, error: 'http(s):// で始まるURLにしてください' };
    sec.notify.url = u;
  }
  if (typeof line === 'boolean') sec.notify.line = line;
  if (events && typeof events === 'object') {
    for (const k of Object.keys(NOTIFY_EVENTS)) if (typeof events[k] === 'boolean') sec.notify.events[k] = events[k];
  }
  const j = Number(jobMinSec);
  if (Number.isFinite(j) && j >= 0 && j <= 3600) sec.notify.jobMinSec = Math.round(j);
  await saveSec();
  await audit('security.notify', { req, session: getSession(req), detail: sec.notify.url ? 'Webhookあり' : 'Webhookなし' });
  return { ok: true };
}

export async function regenerateExtToken(req) {
  const token = randomHex(20);
  sec.extToken = { hash: sha256(token), createdAt: new Date().toISOString() };
  await saveSec();
  await audit('security.ext_token', { req, session: getSession(req), detail: '作り直し' });
  return { ok: true, token };
}

export function configureLineNotify(sender) {
  configureNotify({ line: sender });
}

// ---------- ログイン画面 ----------

export function loginPage() {
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>ログイン - ${ISSUER}</title>
<link rel="stylesheet" href="/login.css">
</head>
<body>
<main class="box">
  <h1>${ISSUER}</h1>
  <form id="step1">
    <label for="pw">パスワード</label>
    <input id="pw" type="password" autocomplete="current-password" autofocus required>
    <button type="submit">次へ</button>
  </form>
  <form id="step2" hidden>
    <label for="code">確認コード</label>
    <p class="help">認証アプリの6桁のコード、またはバックアップコード（XXXX-XXXX）を入れてください。</p>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="123456">
    <label class="check"><input id="remember" type="checkbox"> この端末を30日間記憶する</label>
    <button type="submit">ログイン</button>
    <button type="button" class="link" id="back">パスワードからやり直す</button>
  </form>
  <p id="msg" role="alert"></p>
</main>
<script src="/login.js"></script>
</body></html>`;
}
