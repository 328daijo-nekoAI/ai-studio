// AIスタジオ: 頭脳を差し替えられる、自分専用チャットサーバー
// 依存パッケージなし / Node 18+（22 推奨）
//
// 起動: node server.mjs  → http://localhost:8787

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, unlink, readdir, stat, copyFile, rename } from 'node:fs/promises';
import path from 'node:path';

import { engines, findEngine, listEngines } from './engines/index.mjs';
import { loadFeatures, featureErrors } from './features/index.mjs';
import { builtinTools, runBuiltin } from './tools/builtin.mjs';
import { loadPlugins } from './plugins/loader.mjs';
import { metaTools, runMeta, isReservedId } from './tools/meta.mjs';
import { learn } from './learn/store.mjs';
import { pcTools, runPc } from './tools/pc.mjs';
import { browserTools, runBrowser, extState, nextCommand, submitResult } from './tools/browser.mjs';
import { ROOT, DATA, PLUGINS, PENDING, LEGACY_PLUGINS, SCRATCH, SHOTS, APP_NAME, ALLOW_PLUGINS } from './paths.mjs';
import * as auth from './auth.mjs';
import { audit, readAudit, exportAudit } from './security/audit.mjs';
import { notify } from './security/notify.mjs';
import { clientIp, parseCookies } from './security/device.mjs';
import { readJson, writeJson, updateJson, withLock, newId } from './lib/jsonfile.mjs';
import { createJobQueue, waitFor } from './jobs.mjs';
import { glossary, autoReplies, templates } from './extras.mjs';
import { createLineHandler, lineStatus, lineEnabled, push as linePush } from './line.mjs';
import { createUpdater, RESTART_CODE } from './updater.mjs';
import { createBackups } from './backups.mjs';

const PUBLIC = path.join(ROOT, 'public');

const PORT = Number(process.env.PORT || 8787);
// alwaysdata などのホスティングは待ち受け先を IP / PORT で渡してくる
const HOST = process.env.HOST || process.env.IP || '127.0.0.1';
const SERVER_MODE = process.env.SERVER_MODE === '1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const MAX_TOOL_STEPS = 3;

// モデルが呼んだとき・ONにするときに「確認」を求める危ないツール
const DANGER = new Set(['mouse', 'keyboard', 'browser_click', 'browser_type', 'browser_open', 'browser_page', 'browser_shot', 'screen', 'create_tool']);
// LINE から来た作業で使えるのは、読むだけの安全なツールだけ
const LINE_EXTRA = new Set((process.env.LINE_ALLOWED_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean));

const FILES = {
  memos: path.join(DATA, 'memos.json'),
  rules: path.join(DATA, 'rules.json'),
  log: path.join(DATA, 'messages.json'),
  settings: path.join(DATA, 'settings.json'),
  notes: path.join(DATA, 'notes.json'),
};

const DEFAULT_SETTINGS = {
  engine: process.env.DEFAULT_ENGINE || 'claude-code',
  features: {},
  learnReplay: false,
  seeScreen: false,
  parallel: 2,
};

// ---------- 保存 ----------

const store = {
  memos: () => readJson(FILES.memos, []),
  rules: () => readJson(FILES.rules, []),

  addMemo({ kind = 'fact', subject = '', one_line }) {
    const line = String(one_line ?? '').trim().slice(0, 500);
    if (!line) return null;
    return updateJson(FILES.memos, [], (memos) => {
      if (memos.some((m) => m.kind === kind && m.subject === subject && m.one_line === line)) return null;
      const memo = { id: newId(), kind, subject: String(subject).slice(0, 60), one_line: line, created_at: new Date().toISOString() };
      memos.push(memo);
      if (memos.length > 2000) memos.splice(0, memos.length - 2000);
      return memo;
    });
  },

  removeMemo: (id) => updateJson(FILES.memos, [], (m) => ({ replace: m.filter((x) => x.id !== id), result: true })),

  addRule({ situation = '', rule }) {
    const body = String(rule ?? '').trim().slice(0, 500);
    if (!body) return null;
    return updateJson(FILES.rules, [], (rules) => {
      const r = { id: newId(), situation: String(situation).trim().slice(0, 100), rule: body, weight: 1, created_at: new Date().toISOString() };
      rules.push(r);
      return r;
    });
  },

  removeRule: (id) => updateJson(FILES.rules, [], (r) => ({ replace: r.filter((x) => x.id !== id), result: true })),

  log: () => readJson(FILES.log, []),

  appendLog: (entry) =>
    updateJson(FILES.log, [], (log) => {
      log.push(entry);
      return { replace: log.slice(-300), result: true };
    }),
};

async function getSettings() {
  const s = await readJson(FILES.settings, {});
  return { ...DEFAULT_SETTINGS, ...s, features: { ...(s.features || {}) } };
}

const updateSettings = (fn) =>
  updateJson(FILES.settings, {}, (s) => {
    s.features = s.features || {};
    return fn(s);
  });

// ---------- 機能・ツール・プラグイン ----------

const features = await loadFeatures();
const noPlugins = () => ({ tools: [], features: [], errors: [], ids: [] });
let plugins = ALLOW_PLUGINS ? await loadPlugins([PLUGINS, LEGACY_PLUGINS]) : noPlugins();
const reloadPlugins = async () => {
  plugins = ALLOW_PLUGINS ? await loadPlugins([PLUGINS, LEGACY_PLUGINS]) : noPlugins();
};

const builtinAsTools = builtinTools.map((t) => ({ ...t, plugin: false }));

const allFeatures = () => [...features, ...plugins.features];
const allTools = () => [
  ...builtinAsTools.map((t) => ({ ...t, run: null })),
  ...(ALLOW_PLUGINS ? metaTools.map((t) => ({ ...t, run: null })) : []),
  ...(SERVER_MODE ? [] : pcTools.map((t) => ({ ...t, run: null }))),
  ...browserTools.map((t) => ({ ...t, run: null })),
  ...plugins.tools,
];

function isEnabled(item, settings) {
  const saved = settings.features[item.id];
  if (saved && typeof saved.enabled === 'boolean') return saved.enabled;
  return !!item.defaultEnabled;
}

function featureValues(feature, settings) {
  const saved = settings.features[feature.id]?.values || {};
  const values = {};
  for (const cfg of feature.config || []) values[cfg.key] = saved[cfg.key] ?? cfg.default;
  return values;
}

const BASE_SYSTEM = ['## 共通', '- 日本語で答える', '- わからないことは「わからない」と言う。推測で断定しない', '- 短く答える'].join('\n');

async function buildSystem(text, settings) {
  const blocks = [];
  for (const f of allFeatures()) {
    if (!isEnabled(f, settings)) continue;
    if (typeof f.context !== 'function') continue;
    try {
      const block = await f.context({ text, values: featureValues(f, settings), store });
      if (block) blocks.push(block);
    } catch {
      /* 壊れても会話は続ける */
    }
  }
  return [BASE_SYSTEM, ...blocks].join('\n\n');
}

function toolPrompt(tools) {
  const lines = tools.map((t) => `- ${t.id}(${Object.keys(t.params || {}).join(', ')}): ${t.description || ''}`);
  return [
    '## 使えるツール',
    ...lines,
    '',
    'ツールを使うときは、次の形式のJSONだけを出力し、前後に文を書かない:',
    '{"tool":"ツール名","args":{"キー":"値"}}',
    '1回に1つだけ。結果が返ってきたら、それを使って最終的な答えを書く。ツールが不要なら普通に答える。',
  ].join('\n');
}

function parseToolCall(text, tools) {
  const ids = new Set(tools.map((t) => t.id));
  const tryParse = (s) => {
    try {
      const o = JSON.parse(s);
      if (o && typeof o.tool === 'string' && ids.has(o.tool)) {
        return { tool: o.tool, args: o.args && typeof o.args === 'object' ? o.args : {} };
      }
    } catch {
      /* JSONでない */
    }
    return null;
  };
  const direct = tryParse(String(text).trim());
  if (direct) return direct;
  const s = String(text);
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start !== -1 && end > start) return tryParse(s.slice(start, end + 1));
  return null;
}

// ---------- 会話の実行 ----------

function recentMessages(log, text) {
  let from = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].reset) {
      from = i + 1;
      break;
    }
  }
  const messages = [];
  for (const e of log.slice(from).slice(-6)) {
    if (e.user) messages.push({ role: 'user', content: e.user });
    if (e.assistant) messages.push({ role: 'assistant', content: e.assistant });
  }
  messages.push({ role: 'user', content: text });
  return messages;
}

async function runTool(tool, args, signal) {
  const exec = async () => {
    if (tool.meta) return String(await runMeta(tool.id, args)).slice(0, 3000);
    if (tool.pc) return String(await runPc(tool.id, args)).slice(0, 1000);
    if (tool.browser) return String(await runBrowser(tool.id, args)).slice(0, 4000);
    if (tool.plugin && typeof tool.run === 'function') {
      return String(await tool.run(args, { store, dataDir: DATA, signal })).slice(0, 3000);
    }
    return String(await runBuiltin(tool.id, args)).slice(0, 3000);
  };
  // 画面・マウス・キーボード・ブラウザは、並列の作業が同時に触らないよう1本ずつ
  return tool.pc || tool.browser ? withLock('pc-browser', exec) : exec();
}

async function listShots() {
  try {
    const files = (await readdir(SHOTS)).filter((f) => f.endsWith('.png'));
    const items = [];
    for (const f of files) {
      try {
        const st = await stat(path.join(SHOTS, f));
        items.push({ name: f, size: st.size, at: st.mtime.toISOString() });
      } catch {
        /* 消えた */
      }
    }
    items.sort((a, b) => b.at.localeCompare(a.at));
    return items.slice(0, 30);
  } catch {
    return [];
  }
}

async function pickEngine(settings) {
  const chosen = findEngine(settings.engine);
  try {
    const list = await listEngines(SCRATCH);
    const me = list.find((e) => e.id === chosen.id);
    if (me && !me.ok) {
      const alt = list.find((e) => e.ok);
      if (alt) return findEngine(alt.id);
    }
  } catch {
    /* 確認できなくても、選んだものを使う */
  }
  return chosen;
}

const BLOCKED_TEXT = 'この操作には確認が必要です。画面上部の🔒で確認してから、もう一度頼んでください。';
const afterKey = 'after-reply';

async function runChat(job, signal, setProgress) {
  const text = job.text;
  const isLine = job.source === 'line';
  const session = job.sessionId ? auth.sessionById(job.sessionId) : null;
  const logBase = { at: new Date().toISOString(), user: text, source: job.source };

  // 1) 自動応答（モデルを使わない）
  const auto = await autoReplies.find(text);
  if (auto) {
    await store.appendLog({ ...logBase, assistant: auto.reply, engine: 'auto', used: [] });
    return { reply: auto.reply, engine: 'auto', used: [], blocked: [] };
  }

  const settings = await getSettings();
  const engine = await pickEngine(settings);

  let tools = allTools().filter((t) => isEnabled(t, settings));
  if (isLine) {
    tools = tools.filter((t) => !DANGER.has(t.id) && !t.pc && !t.browser && !t.meta && (!t.plugin || LINE_EXTRA.has(t.id)));
  }

  // 2) 学習した手順どおりに、モデルなしで実行（読むだけのツールの、同じ質問だけ）
  if (settings.learnReplay === true) {
    const learned = await learn.exact(text);
    const map = new Map(tools.map((t) => [t.id, t]));
    const steps = learned?.steps || [];
    if (steps.length && steps.every((st) => map.has(st.tool))) {
      const results = [];
      for (const st of steps.slice(0, MAX_TOOL_STEPS)) {
        if (signal.aborted) throw new Error('止めました');
        let out;
        try {
          out = await runTool(map.get(st.tool), st.args || {}, signal);
        } catch (err) {
          out = 'エラー: ' + (err?.message || String(err));
        }
        results.push({ tool: st.tool, out });
      }
      const reply = [
        '（学習した手順で、モデルを使わずに実行しました）',
        ...results.map((r, i) => `${i + 1}. ${r.tool}: ${String(r.out).slice(0, 800)}`),
      ].join('\n');
      await store.appendLog({ ...logBase, assistant: reply, engine: 'replay', used: steps });
      return { reply, engine: 'replay', used: steps, blocked: [] };
    }
  }

  // 3) ふつうの会話（ツールを最大3回まで）
  let system = await buildSystem(text, settings);
  if (tools.length) system += '\n\n' + toolPrompt(tools);

  const hints = await learn.suggest(text);
  if (hints.length) {
    system +=
      '\n\n## 学習した手順（過去にうまくいった例）\n' +
      hints.map((h) => `- 質問「${h.text}」→ ツール ${h.tools.join(' → ')}`).join('\n') +
      '\n似た依頼なら、この順番を参考にする。';
  }

  let messages = recentMessages(await store.log(), text);

  if (settings.seeScreen && !isLine) {
    const shots = await listShots();
    if (shots[0]) {
      const full = path.join(SHOTS, shots[0].name);
      if (engine.id === 'ollama') {
        const b64 = (await readFile(full)).toString('base64');
        messages = [...messages.slice(0, -1), { role: 'user', content: '（最新の画面）', images: [b64] }, messages[messages.length - 1]];
      } else {
        // 作業フォルダの中にコピーして、そのファイル名を伝える
        await mkdir(SCRATCH, { recursive: true });
        await copyFile(full, path.join(SCRATCH, 'latest-screen.png')).catch(() => {});
        system += '\n\n## 画面\n最新のスクリーンショット: latest-screen.png（画像を見る必要があるときはこのファイルを読む）';
      }
    }
  }

  let reply = '';
  const used = [];
  const blocked = [];
  let failed = false;
  const needStepUp = !isLine && auth.stepUpEnabled() && !auth.isElevated(session);

  for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
    if (signal.aborted) throw new Error('止めました');
    const isLast = step === MAX_TOOL_STEPS;
    const stepSystem = isLast ? system + '\n\nツールはもう使わない。これまでの結果だけで答える。' : system;
    setProgress(step === 0 ? '考え中' : `考え中（ツール結果 ${step}件）`);
    const out = await engine.chat({ system: stepSystem, messages, cwd: SCRATCH, signal });

    const call = !isLast && tools.length ? parseToolCall(out, tools) : null;
    if (!call) {
      reply = out;
      break;
    }

    const tool = tools.find((t) => t.id === call.tool);
    let resultText;
    if (DANGER.has(tool.id) && needStepUp) {
      blocked.push({ tool: tool.id });
      resultText = BLOCKED_TEXT;
      failed = true;
      audit('tool.blocked', { session, detail: `${tool.id}（確認が必要）`, ok: false });
    } else {
      setProgress(`ツール ${tool.id} を実行中`);
      const quiet = tool.id === 'keyboard' || tool.id === 'browser_type';
      audit('tool.run', {
        session,
        detail: quiet || tool.plugin ? `${tool.id}（引数は記録しません）` : `${tool.id} ${JSON.stringify(call.args).slice(0, 120)}`,
      });
      try {
        resultText = await runTool(tool, call.args, signal);
      } catch (err) {
        resultText = 'エラー: ' + (err?.message || String(err));
        failed = true;
      }
    }

    used.push({ tool: call.tool, args: call.args });
    messages = [
      ...messages,
      { role: 'assistant', content: out },
      {
        role: 'user',
        content: `ツール結果（${call.tool}）:\n${resultText}\n\nこの結果を使って最終回答を書いてください。さらにツールが必要なら同じJSON形式で1つだけ出力。`,
      },
    ];
  }

  if (!reply) reply = '（返答を作れませんでした）';

  await store.appendLog({ ...logBase, assistant: reply, engine: engine.id, used });
  await learn.record({ text, reply, used, engine: engine.id, failed });

  const after = allFeatures().filter((f) => typeof f.afterReply === 'function' && isEnabled(f, settings));
  if (after.length) {
    void withLock(afterKey, async () => {
      for (const f of after) {
        try {
          await f.afterReply({
            text,
            reply,
            values: featureValues(f, settings),
            store,
            llm: (a) => engine.chat({ system: a.system, messages: [{ role: 'user', content: a.user }], cwd: SCRATCH }),
          });
        } catch {
          /* 失敗しても会話は壊さない */
        }
      }
    });
  }
  return { reply, engine: engine.id, used, blocked };
}

// ---------- 作業（ジョブ） ----------

let line = null;

const jobs = createJobQueue({
  runner: runChat,
  concurrency: DEFAULT_SETTINGS.parallel,
  onFinish(job) {
    line?.onJobFinish(job);
    if (job.source === 'web' && job.startedAt && job.status !== 'canceled') {
      const sec = (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000;
      if (sec >= (auth.notifyConfig().jobMinSec ?? 30)) {
        const head = String(job.text).slice(0, 30);
        notify('jobDone', job.status === 'done' ? `作業 #${job.no} が終わりました（${head}）` : `作業 #${job.no} が失敗しました（${head}）`);
      }
    }
  },
});
jobs.setConcurrency((await getSettings()).parallel);

// ---------- LINE ----------

async function resetChat() {
  await store.appendLog({ at: new Date().toISOString(), reset: true });
}

line = createLineHandler({
  jobs,
  waitFor,
  store,
  templates,
  resetChat,
  audit,
  engineIds: () => engines.map((e) => e.id),
  async setEngine(id) {
    if (!engines.some((e) => e.id === id)) return false;
    await updateSettings((s) => {
      s.engine = id;
    });
    audit('engine.change', { detail: `LINE → ${id}` });
    return true;
  },
});
if (lineEnabled()) auth.configureLineNotify((text) => linePush(text));

// ---------- アップデート ----------

const backups = createBackups({ dataDir: DATA, appName: APP_NAME, audit: (event, o) => audit(event, o) });

const LAUNCHER = process.env.AI_STUDIO_LAUNCHER === '1';
let restartNeeded = false;
const updater = createUpdater({
  root: ROOT,
  dataDir: DATA,
  launcher: LAUNCHER,
  backup: (reason) => backups.create(reason),
  isIdle: () => {
    const st = jobs.stats();
    return !st.running && !st.queued;
  },
  audit: (event, o) => audit(event, o),
  notify: (event, text) => notify(event, text),
  restart() {
    if (!LAUNCHER) {
      restartNeeded = true; // start.mjs で動かしていないときは、手で起動し直してもらう
      return;
    }
    setTimeout(() => {
      server.close();
      process.exit(RESTART_CODE);
    }, 800);
  },
});
const updateStatus = async () => ({ ...(await updater.status()), restartNeeded });

// ---------- HTTP ----------

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readRaw(req, limit = 2_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('送られたデータが大きすぎます'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req, limit) {
  const raw = await readRaw(req, limit);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSONの形が正しくありません'), { status: 400 });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

// 認証なしでも見せてよい静的ファイル（ログイン画面・アプリのアイコン・通知用の sw.js）
const OPEN_STATIC = new Set(['/login.js', '/login.css', '/icon.svg', '/manifest.webmanifest', '/sw.js']);

async function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  const file = path.resolve(PUBLIC, rel);
  const within = path.relative(PUBLIC, file);
  if (within.startsWith('..') || path.isAbsolute(within)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}

const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

// 認証なしで動かしているとき、Host が自分のもの以外なら断る（DNS rebinding 対策）
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
for (const h of String(process.env.ALLOWED_HOSTS || '').split(',')) if (h.trim()) ALLOWED_HOSTS.add(h.trim().toLowerCase());
if (process.env.PUBLIC_URL) {
  try {
    ALLOWED_HOSTS.add(new URL(process.env.PUBLIC_URL).hostname.toLowerCase());
  } catch {
    /* 無視 */
  }
}
const hostOf = (v) => String(v || '').toLowerCase().replace(/:\d+$/, '');

function hostHeader(req) {
  return (TRUST_PROXY && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
}

// 別のサイトから勝手に送られた要求を断る
function crossSite(req) {
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() !== hostHeader(req).toLowerCase();
    } catch {
      return true;
    }
  }
  return String(req.headers['sec-fetch-site'] || '') === 'cross-site';
}

function needElevate(req, res) {
  if (!auth.stepUpEnabled()) return false;
  if (auth.isElevated(auth.getSession(req))) return false;
  json(res, 403, { error: 'この操作は確認が必要です。画面上部の🔒で確認してください', needElevate: true });
  return true;
}

const reservedPluginId = (id) => /^(__proto__|constructor|prototype)$/.test(String(id)) || isReservedId(id) || builtinAsTools.some((t) => t.id === id) || pcTools.some((t) => t.id === id) || browserTools.some((t) => t.id === id) || allFeatures().some((f) => !f.plugin && f.id === id);

const sessionOf = (req) => auth.getSession(req);

const server = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);

  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const method = req.method;
    auth.ensureDeviceId(req, res);

    if (p === '/healthz') return json(res, 200, { ok: true });

    // LINE の Webhook（署名で確かめる。Cookie は使わない）
    if (p === '/line/webhook' && method === 'POST') {
      const raw = await readRaw(req, 1_000_000);
      const r = await line.handle(raw, String(req.headers['x-line-signature'] || ''));
      res.writeHead(r.status);
      res.end(r.status === 200 ? 'ok' : '');
      return;
    }

    const isExt = p.startsWith('/api/ext/');
    const isApi = p.startsWith('/api/');

    // 認証なしのとき: 自分のPC以外の名前でのアクセスは断る
    if (!auth.authEnabled() && !ALLOWED_HOSTS.has(hostOf(hostHeader(req)))) {
      res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('このアドレスでは使えません。パスワードを設定するか、ALLOWED_HOSTS / PUBLIC_URL にこの名前を入れてください。');
      return;
    }

    // 変更を伴う要求: 別サイトから・JSON以外の形での送信を断る
    if (isApi && !isExt && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      if (crossSite(req)) return json(res, 403, { error: '別のサイトからの要求は受け付けません' });
      const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
      if (hasBody && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
        return json(res, 415, { error: 'content-type は application/json にしてください' });
      }
    }

    // ---- ログイン前に使えるもの ----
    if (p === '/login' && method === 'GET') {
      if (!auth.authEnabled()) {
        res.writeHead(302, { location: '/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(auth.loginPage());
      return;
    }

    if (p === '/api/login' && method === 'POST') {
      const body = await readBody(req);
      const r = await auth.loginStart({ password: body.password, req });
      if (r.status === 'ok') {
        auth.addCookie(res, auth.sessionCookie(r.token, req));
        return json(res, 200, { ok: true });
      }
      if (r.status === 'no-auth') return json(res, 200, { ok: true, auth: false });
      if (r.status === '2fa') return json(res, 200, { need2fa: true, ticket: r.ticket });
      if (r.status === 'locked') return json(res, 429, { error: `ログインに失敗しすぎました。${Math.ceil(r.retryAfter / 60)}分後にもう一度`, retryAfter: r.retryAfter });
      return json(res, 401, { error: 'パスワードが違います', left: r.left });
    }

    if (p === '/api/login/verify' && method === 'POST') {
      const body = await readBody(req);
      const r = await auth.loginVerify({ ticket: body.ticket, code: body.code, remember: !!body.remember, req });
      if (r.status === 'ok') {
        auth.addCookie(res, auth.sessionCookie(r.token, req));
        if (r.trustedToken) auth.addCookie(res, auth.trustedCookie(r.trustedToken, req));
        return json(res, 200, { ok: true, backupRemaining: r.backupRemaining ?? null });
      }
      if (r.status === 'expired') return json(res, 401, { error: '時間切れです。パスワードからやり直してください', expired: true });
      if (r.status === 'locked') return json(res, 429, { error: `失敗しすぎました。${Math.ceil(r.retryAfter / 60)}分後にもう一度`, retryAfter: r.retryAfter });
      return json(res, 401, { error: 'コードが違います', left: r.left, expired: !!r.expired });
    }

    if (p === '/api/logout' && method === 'POST') {
      await auth.logout(req);
      auth.addCookie(res, auth.clearCookie('sid', req));
      return json(res, 200, { ok: true });
    }

    // 拡張用: 別サイトから触れないよう、独自ヘッダー（プリフライトが必要になる）を必須にする。CORSは許可しない
    if (isExt) {
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.headers['x-ai-studio'] !== '1') return json(res, 403, { error: '拡張からの要求ではありません' });
    }

    if (!isApi && OPEN_STATIC.has(p)) return serveStatic(res, p);

    // ---- ここから先はログインが必要 ----
    if (auth.authEnabled()) {
      const ok = isExt ? await auth.checkExt(req) : auth.check(req);
      if (!ok) {
        if (isApi) return json(res, 401, { error: 'ログインが必要です', login: true });
        res.writeHead(302, { location: '/login' });
        res.end();
        return;
      }
    }
    const session = sessionOf(req);

    // ---- 拡張 ----
    if (p === '/api/ext/next' && method === 'GET') {
      const ac = new AbortController();
      res.on('close', () => ac.abort());
      const cmd = await nextCommand(20000, ac.signal);
      if (res.writableEnded || res.destroyed) {
        if (cmd) submitResult({ id: cmd.id, ok: false, error: '拡張との接続が切れました。もう一度試してください' });
        return;
      }
      return json(res, 200, { cmd: cmd || null });
    }
    if (p === '/api/ext/result' && method === 'POST') {
      const b = await readBody(req, 12_000_000);
      extState.touch();
      return json(res, 200, { ok: submitResult(b) });
    }
    if (p === '/api/ext/page' && method === 'POST') {
      const b = await readBody(req);
      extState.touch();
      extState.setPage(b);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/ext/status' && method === 'GET') return json(res, 200, extState.status());

    // ---- 状態 ----
    if (p === '/api/state') {
      const settings = await getSettings();
      return json(res, 200, {
        appName: APP_NAME,
        serverMode: SERVER_MODE,
        allowPlugins: ALLOW_PLUGINS,
        auth: auth.authEnabled(),
        totp: auth.totpEnabled(),
        stepUp: auth.stepUpEnabled(),
        engine: settings.engine,
        engines: await listEngines(SCRATCH),
        parallel: settings.parallel,
        line: await lineStatus(),
        features: allFeatures().map((f) => ({
          id: f.id,
          name: f.name,
          description: f.description || '',
          enabled: isEnabled(f, settings),
          values: featureValues(f, settings),
          config: f.config || [],
          plugin: !!f.plugin,
        })),
        tools: allTools().map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description || '',
          params: Object.keys(t.params || {}),
          enabled: isEnabled(t, settings),
          plugin: !!t.plugin,
          danger: DANGER.has(t.id) || !!t.plugin,
        })),
        pluginErrors: [...plugins.errors, ...featureErrors],
      });
    }

    if (p === '/api/engine' && method === 'POST') {
      const { id } = await readBody(req);
      if (!engines.some((e) => e.id === id)) return json(res, 400, { error: '不明なエンジンです' });
      await updateSettings((s) => {
        s.engine = id;
      });
      audit('engine.change', { req, session, detail: id });
      return json(res, 200, { ok: true });
    }

    if (p.startsWith('/api/features/') && method === 'POST') {
      const id = decodeURIComponent(p.split('/').pop());
      const item = [...allFeatures(), ...allTools()].find((f) => f.id === id);
      if (!item) return json(res, 404, { error: '不明な機能です' });
      const body = await readBody(req);
      const isTool = allTools().some((t) => t.id === id);
      if (body.enabled === true && (DANGER.has(id) || item.plugin) && needElevate(req, res)) return;

      await updateSettings((s) => {
        const current = s.features[id] || {};
        if (typeof body.enabled === 'boolean') current.enabled = body.enabled;
        if (body.values && typeof body.values === 'object') current.values = { ...(current.values || {}), ...body.values };
        s.features[id] = current;
      });
      if (typeof body.enabled === 'boolean') {
        audit(isTool ? 'tool.toggle' : 'feature.toggle', { req, session, detail: `${id} → ${body.enabled ? 'ON' : 'OFF'}` });
      }
      return json(res, 200, { ok: true, enabled: isEnabled(item, await getSettings()) });
    }

    // ---- プラグイン ----
    if (p === '/api/plugins' && method === 'GET') {
      const items = [];
      const pending = [];
      try {
        for (const f of await readdir(PLUGINS)) {
          if (!f.endsWith('.mjs')) continue;
          items.push({ id: f.replace(/\.mjs$/, ''), code: await readFile(path.join(PLUGINS, f), 'utf8') });
        }
      } catch {
        /* ディレクトリなし */
      }
      try {
        for (const f of await readdir(PENDING)) {
          if (!f.endsWith('.txt')) continue;
          pending.push({ id: f.replace(/\.txt$/, ''), code: await readFile(path.join(PENDING, f), 'utf8') });
        }
      } catch {
        /* なし */
      }
      return json(res, 200, { items, pending, errors: [...plugins.errors, ...featureErrors], allowed: ALLOW_PLUGINS });
    }

    if (p === '/api/plugins' && method === 'POST') {
      if (!ALLOW_PLUGINS) return json(res, 403, { error: 'このサーバーではプラグインが無効です（ALLOW_PLUGINS=1 で有効）' });
      if (needElevate(req, res)) return;
      const { id, code } = await readBody(req);
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(String(id || ''))) return json(res, 400, { error: 'id は英数字と - _ だけ（40文字まで）' });
      if (reservedPluginId(id)) return json(res, 400, { error: `id「${id}」は予約されています。別の名前にしてください` });
      if (typeof code !== 'string' || !code.trim()) return json(res, 400, { error: 'code が空です' });
      if (code.length > 50000) return json(res, 400, { error: 'code が長すぎます（50000文字まで）' });
      await mkdir(PLUGINS, { recursive: true });
      await writeFile(path.join(PLUGINS, `${id}.mjs`), code, 'utf8');
      await reloadPlugins();
      audit('plugin.save', { req, session, detail: id });
      return json(res, 200, { ok: true, errors: plugins.errors });
    }

    let m;
    if ((m = p.match(/^\/api\/plugins\/pending\/([a-z][a-z0-9_-]{1,29})\/approve$/)) && method === 'POST') {
      if (!ALLOW_PLUGINS) return json(res, 403, { error: 'プラグインが無効です' });
      if (needElevate(req, res)) return;
      const id = m[1];
      if (reservedPluginId(id)) return json(res, 400, { error: '予約されたidです' });
      const from = path.join(PENDING, `${id}.txt`);
      const to = path.join(PLUGINS, `${id}.mjs`);
      let code;
      try {
        code = await readFile(from, 'utf8');
      } catch {
        return json(res, 404, { error: '承認待ちに見つかりません' });
      }
      try {
        await stat(to);
        return json(res, 409, { error: 'すでに同じidのプラグインがあります' });
      } catch {
        /* 無ければOK */
      }
      await mkdir(PLUGINS, { recursive: true });
      await writeFile(to, code, 'utf8');
      await unlink(from).catch(() => {});
      await reloadPlugins();
      audit('plugin.save', { req, session, detail: `${id}（承認）` });
      return json(res, 200, { ok: true, errors: plugins.errors });
    }
    if ((m = p.match(/^\/api\/plugins\/pending\/([a-z][a-z0-9_-]{1,29})$/)) && method === 'DELETE') {
      await unlink(path.join(PENDING, `${m[1]}.txt`)).catch(() => {});
      audit('plugin.delete', { req, session, detail: `${m[1]}（承認待ちを却下）` });
      return json(res, 200, { ok: true });
    }

    if (p.startsWith('/api/plugins/') && method === 'DELETE') {
      if (needElevate(req, res)) return;
      const id = decodeURIComponent(p.split('/').pop());
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id) || id === 'loader' || reservedPluginId(id)) return json(res, 400, { error: '不正なid' });
      await unlink(path.join(PLUGINS, `${id}.mjs`)).catch(() => {});
      await reloadPlugins();
      await updateSettings((s) => {
        delete s.features[id];
      });
      audit('plugin.delete', { req, session, detail: id });
      return json(res, 200, { ok: true });
    }

    // ---- 画面 ----
    if (p === '/api/screens' && method === 'GET') {
      const settings = await getSettings();
      return json(res, 200, { items: await listShots(), seeScreen: !!settings.seeScreen });
    }
    if (p === '/api/screens/capture' && method === 'POST') {
      if (SERVER_MODE) return json(res, 400, { error: 'サーバーモードではサーバー機の画面は取りません（ブラウザ拡張の画面は使えます）' });
      const b = await readBody(req).catch(() => ({}));
      try {
        await runPc('screen', { display: b.display });
      } catch (err) {
        return json(res, 500, { error: err?.message || String(err) });
      }
      audit('screen.capture', { req, session });
      return json(res, 200, { items: await listShots() });
    }
    if (p === '/api/screens/file' && method === 'GET') {
      const name = url.searchParams.get('name') || '';
      if (!/^[A-Za-z0-9._-]+\.png$/.test(name)) return json(res, 400, { error: 'bad name' });
      try {
        const body = await readFile(path.join(SHOTS, name));
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
      return;
    }

    if (p === '/api/settings' && method === 'POST') {
      const b = await readBody(req);
      if (b.seeScreen === true && needElevate(req, res)) return;
      if (typeof b.seeScreen === 'boolean') {
        await updateSettings((s) => {
          s.seeScreen = b.seeScreen;
        });
        audit('settings.change', { req, session, detail: `画面をモデルに渡す → ${b.seeScreen ? 'ON' : 'OFF'}` });
      }
      return json(res, 200, { ok: true, seeScreen: !!(await getSettings()).seeScreen });
    }

    // ---- 学習 ----
    if (p === '/api/learn' && method === 'GET') {
      const settings = await getSettings();
      return json(res, 200, { ...(await learn.stats()), replay: settings.learnReplay === true });
    }
    if (p === '/api/learn' && method === 'POST') {
      const b = await readBody(req);
      if (typeof b.replay !== 'boolean') return json(res, 400, { error: 'replay が必要です' });
      await updateSettings((s) => {
        s.learnReplay = b.replay;
      });
      return json(res, 200, { ok: true, replay: b.replay });
    }
    if (p === '/api/learn' && method === 'DELETE') {
      await learn.clearAll();
      audit('settings.change', { req, session, detail: '学習データを全部消した' });
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/learn\/([A-Za-z0-9]+)$/)) && method === 'DELETE') {
      await learn.removeProc(m[1]);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/learn/export') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'content-disposition': 'attachment; filename="train.jsonl"' });
      res.end((await learn.exportText()) || '');
      return;
    }

    // ---- 記憶・ルール・ノート ----
    if (p === '/api/memos' && method === 'GET') return json(res, 200, await store.memos());
    if (p === '/api/memos' && method === 'POST') {
      const b = await readBody(req);
      if (!b.one_line) return json(res, 400, { error: 'one_line が必要です' });
      return json(res, 200, (await store.addMemo(b)) || { duplicate: true });
    }
    if (p.startsWith('/api/memos/') && method === 'DELETE') {
      await store.removeMemo(p.split('/').pop());
      return json(res, 200, { ok: true });
    }
    if (p === '/api/rules' && method === 'GET') return json(res, 200, await store.rules());
    if (p === '/api/rules' && method === 'POST') {
      const b = await readBody(req);
      if (!b.rule) return json(res, 400, { error: 'rule が必要です' });
      return json(res, 200, await store.addRule(b));
    }
    if (p.startsWith('/api/rules/') && method === 'DELETE') {
      await store.removeRule(p.split('/').pop());
      return json(res, 200, { ok: true });
    }
    if (p === '/api/notes' && method === 'GET') return json(res, 200, (await readJson(FILES.notes, [])).slice().reverse());
    if (p === '/api/notes' && method === 'DELETE') {
      const at = url.searchParams.get('at') || '';
      await updateJson(FILES.notes, [], (n) => ({ replace: n.filter((x) => x.at !== at), result: true }));
      return json(res, 200, { ok: true });
    }

    // ---- 用語集・自動応答・テンプレート ----
    if (p === '/api/glossary' && method === 'GET') return json(res, 200, (await glossary.list()).slice().reverse());
    if (p === '/api/glossary' && method === 'POST') {
      const b = await readBody(req);
      const item = await glossary.add(b);
      return item ? json(res, 200, item) : json(res, 400, { error: '言葉と意味の両方が必要です' });
    }
    if (p === '/api/glossary/lookup' && method === 'POST') {
      const b = await readBody(req);
      try {
        const hit = await glossary.lookup(b.term);
        return hit ? json(res, 200, hit) : json(res, 404, { error: '見つかりませんでした' });
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }
    if (p.startsWith('/api/glossary/') && method === 'DELETE') {
      await glossary.remove(p.split('/').pop());
      return json(res, 200, { ok: true });
    }

    if (p === '/api/autoreplies' && method === 'GET') return json(res, 200, await autoReplies.list());
    if (p === '/api/autoreplies' && method === 'POST') {
      try {
        return json(res, 200, await autoReplies.add(await readBody(req)));
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }
    if (p.startsWith('/api/autoreplies/') && method === 'POST') {
      const b = await readBody(req);
      return json(res, 200, (await autoReplies.update(p.split('/').pop(), b)) || { error: '見つかりません' });
    }
    if (p.startsWith('/api/autoreplies/') && method === 'DELETE') {
      await autoReplies.remove(p.split('/').pop());
      return json(res, 200, { ok: true });
    }

    if (p === '/api/templates' && method === 'GET') return json(res, 200, await templates.list());
    if (p === '/api/templates' && method === 'POST') {
      try {
        return json(res, 200, await templates.add(await readBody(req)));
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }
    if (p.startsWith('/api/templates/') && method === 'POST') {
      const b = await readBody(req);
      return json(res, 200, (await templates.update(p.split('/').pop(), b)) || { error: '見つかりません' });
    }
    if (p.startsWith('/api/templates/') && method === 'DELETE') {
      await templates.remove(p.split('/').pop());
      return json(res, 200, { ok: true });
    }

    // ---- 作業 ----
    if (p === '/api/jobs' && method === 'POST') {
      const b = await readBody(req);
      const texts = (Array.isArray(b.texts) ? b.texts : [b.text])
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => t.trim().slice(0, 20000))
        .slice(0, 20);
      if (!texts.length) return json(res, 400, { error: 'text が必要です' });
      const made = texts.map((text) => jobs.submit({ text, source: 'web', session }));
      return json(res, 200, { jobs: made });
    }
    if (p === '/api/jobs' && method === 'GET') {
      const wait = Math.min(25, Math.max(0, Number(url.searchParams.get('wait')) || 0));
      if (wait > 0) await jobs.wait(Number(url.searchParams.get('v')), wait * 1000);
      return json(res, 200, { version: jobs.version, jobs: jobs.list(), stats: jobs.stats() });
    }
    if (p === '/api/jobs/parallel' && method === 'POST') {
      const b = await readBody(req);
      const n = jobs.setConcurrency(b.n);
      await updateSettings((s) => {
        s.parallel = n;
      });
      return json(res, 200, { ok: true, parallel: n });
    }
    if ((m = p.match(/^\/api\/jobs\/([a-f0-9]+)\/cancel$/)) && method === 'POST') {
      const ok = jobs.cancel(m[1]);
      if (ok) audit('job.cancel', { req, session, detail: `#${jobs.get(m[1])?.no}` });
      return json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '止められません' });
    }
    if ((m = p.match(/^\/api\/jobs\/([a-f0-9]+)$/)) && method === 'GET') {
      const j = jobs.get(m[1]);
      return j ? json(res, 200, j) : json(res, 404, { error: '見つかりません' });
    }

    // 古い画面・プログラム用: 質問して答えが出るまで待つ
    if (p === '/api/chat' && method === 'POST') {
      const { text } = await readBody(req);
      if (!text || typeof text !== 'string') return json(res, 400, { error: 'text が必要です' });
      const job = jobs.submit({ text, source: 'web', session });
      const done = await waitFor(jobs, job.id, 600000);
      if (!done || done.status === 'error') return json(res, 502, { error: done?.error || '失敗しました' });
      if (done.status !== 'done') return json(res, 504, { error: '終わらなかったか、止められました' });
      return json(res, 200, { reply: done.reply, engine: done.engine, used: done.used });
    }
    if (p === '/api/chat/reset' && method === 'POST') {
      await resetChat();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/history' && method === 'GET') {
      const log = await store.log();
      let from = 0;
      for (let i = log.length - 1; i >= 0; i--) {
        if (log[i].reset) {
          from = i + 1;
          break;
        }
      }
      return json(res, 200, log.slice(from).slice(-40).map((e) => ({ at: e.at, user: e.user, assistant: e.assistant, engine: e.engine, used: e.used || [] })));
    }

    // ---- セキュリティ ----
    if (p === '/api/security/status' && method === 'GET') return json(res, 200, await auth.securityStatus(req));

    if (p === '/api/security/password' && method === 'POST') {
      const b = await readBody(req);
      const r = await auth.setPassword(req, { current: b.current, next: b.next });
      if (!r.ok) return json(res, 400, { error: r.error });
      if (r.token) auth.addCookie(res, auth.sessionCookie(r.token, req));
      return json(res, 200, { ok: true });
    }
    if (p === '/api/security/totp/begin' && method === 'POST') {
      if (needElevate(req, res)) return;
      const r = auth.totpBegin(req);
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, secret: r.secret, otpauth: r.otpauth, svg: r.svg } : { error: r.error });
    }
    if (p === '/api/security/totp/confirm' && method === 'POST') {
      const b = await readBody(req);
      const r = await auth.totpConfirm(req, { code: b.code });
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, codes: r.codes } : { error: r.error });
    }
    if (p === '/api/security/totp/disable' && method === 'POST') {
      if (needElevate(req, res)) return;
      const b = await readBody(req);
      const r = await auth.totpDisable(req, { code: b.code });
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true } : { error: r.error });
    }
    if (p === '/api/security/backup/regenerate' && method === 'POST') {
      if (needElevate(req, res)) return;
      const b = await readBody(req);
      const r = await auth.backupRegenerate(req, { code: b.code });
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, codes: r.codes } : { error: r.error });
    }
    if (p === '/api/security/sessions' && method === 'GET') return json(res, 200, auth.listSessions(req));
    if (p === '/api/security/sessions/revoke-others' && method === 'POST') return json(res, 200, await auth.revokeOthers(req));
    if ((m = p.match(/^\/api\/security\/sessions\/([a-f0-9]+)$/)) && method === 'DELETE') {
      const r = await auth.revokeSession(req, m[1]);
      if (r.self) auth.addCookie(res, auth.clearCookie('sid', req));
      return json(res, r.ok ? 200 : 404, r.ok ? r : { error: r.error });
    }
    if ((m = p.match(/^\/api\/security\/trusted\/([a-z0-9]+)$/)) && method === 'DELETE') {
      const r = await auth.removeTrusted(req, m[1]);
      return json(res, r.ok ? 200 : 404, r.ok ? r : { error: r.error });
    }
    if (p === '/api/security/stepup' && method === 'POST') {
      if (needElevate(req, res)) return;
      return json(res, 200, await auth.setStepUp(req, await readBody(req)));
    }
    if (p === '/api/security/notify' && method === 'POST') {
      if (needElevate(req, res)) return;
      const r = await auth.setNotify(req, await readBody(req));
      return json(res, r.ok ? 200 : 400, r.ok ? r : { error: r.error });
    }
    if (p === '/api/security/notify/test' && method === 'POST') {
      const r = await notify('login', 'テスト通知です。これが届いていれば設定はOKです。', { force: true });
      return json(res, 200, { ok: r.sent, to: r.to || [], error: r.sent ? '' : '送り先が設定されていないか、送れませんでした' });
    }
    if (p === '/api/security/ext-token' && method === 'POST') {
      if (needElevate(req, res)) return;
      return json(res, 200, await auth.regenerateExtToken(req));
    }
    if (p === '/api/security/elevate' && method === 'POST') {
      const b = await readBody(req);
      const r = await auth.elevate(req, { code: b.code, password: b.password });
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, until: r.until } : { error: r.error });
    }
    if (p === '/api/security/elevate/drop' && method === 'POST') {
      await auth.dropElevation(req);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/security/notice/dismiss' && method === 'POST') {
      auth.dismissNotice(req);
      return json(res, 200, { ok: true });
    }

    // ---- アップデート ----
    if (p === '/api/update' && method === 'GET') return json(res, 200, await updateStatus());
    if (p === '/api/update/check' && method === 'POST') {
      try {
        await updater.check();
      } catch (err) {
        return json(res, 400, { error: err.message, status: await updateStatus() });
      }
      return json(res, 200, await updateStatus());
    }
    if (p === '/api/update/apply' && method === 'POST') {
      if (needElevate(req, res)) return;
      // 押したときに GitHub を確認し、新しい版があれば入れる。時間がかかるので裏で進めてすぐ返す
      updater.apply({ by: 'button' }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      return json(res, 200, await updateStatus());
    }
    if (p === '/api/update/rollback' && method === 'POST') {
      if (needElevate(req, res)) return;
      try {
        await updater.rollback();
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      return json(res, 200, await updateStatus());
    }
    // ---- 操作ログ ----
    if (p === '/api/audit' && method === 'GET') {
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      return json(res, 200, await readAudit({ limit, category: url.searchParams.get('category') || '' }));
    }
    if (p === '/api/audit/export' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'content-disposition': 'attachment; filename="audit.jsonl"' });
      res.end(await exportAudit());
      return;
    }

    // ---- バックアップ（パスワードや二段階認証の秘密は入れない） ----
    if (p === '/api/backup' && method === 'GET') {
      if (needElevate(req, res)) return;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(await backups.snapshot('ダウンロード'), null, 2));
      return;
    }
    if (p === '/api/backup/restore' && method === 'POST') {
      if (needElevate(req, res)) return;
      const b = await readBody(req, 12_000_000);
      await backups.create('手動').catch(() => {}); // 戻す前の状態を取っておく
      const restored = await backups.restoreData(b);
      audit('settings.change', { req, session, detail: `ファイルから戻した: ${restored.join(', ')}` });
      return json(res, 200, { ok: true, restored });
    }
    if (p === '/api/backups' && method === 'GET') return json(res, 200, await backups.list());
    if (p === '/api/backups' && method === 'POST') return json(res, 200, { ok: true, ...(await backups.create('手動')), items: await backups.list() });
    if (p === '/api/backups/file' && method === 'GET') {
      if (needElevate(req, res)) return;
      const data = await backups.read(url.searchParams.get('name') || '');
      return json(res, 200, data);
    }
    if (p === '/api/backups/restore' && method === 'POST') {
      if (needElevate(req, res)) return;
      const b = await readBody(req);
      const restored = await backups.restore(String(b.name || ''));
      audit('settings.change', { req, session, detail: `サーバーのバックアップ ${b.name} から戻した: ${restored.join(', ')}` });
      return json(res, 200, { ok: true, restored });
    }

    if (isApi) return json(res, 404, { error: 'not found' });
    return serveStatic(res, p);
  } catch (err) {
    if (res.headersSent) return res.end();
    return json(res, err?.status || 500, { error: err?.message || String(err) });
  }
});

process.on('unhandledRejection', (err) => console.error('未処理のエラー:', err));
process.on('uncaughtException', (err) => console.error('未処理の例外:', err));

// ---------- 起動 ----------

await mkdir(DATA, { recursive: true });
await mkdir(SCRATCH, { recursive: true });
await mkdir(PLUGINS, { recursive: true });
await auth.initAuth();

const loopback = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
// 127.0.0.1 で待ち受けていても、前に中継（Serv00 の proxy、Caddy など）があれば外から届く
const exposed = !loopback || TRUST_PROXY || !!process.env.PUBLIC_URL || !!process.env.ALLOWED_HOSTS;
if (exposed && process.env.ALLOW_NO_AUTH !== '1') {
  if (!auth.authEnabled()) {
    console.error('外から届くアドレス（HOST=' + HOST + '）なのにパスワードがありません。APP_PASSWORD を設定してください。\n家の中だけで使うなら ALLOW_NO_AUTH=1 で起動できます。');
    process.exit(1);
  }
  if (auth.passwordWeak()) {
    console.error('パスワードが弱い（8文字未満、または change-me など）ので起動しません。APP_PASSWORD を強いものに変えてください。');
    process.exit(1);
  }
}

if (!auth.authEnabled() && process.env.ALLOW_NO_AUTH !== '1' && (TRUST_PROXY || process.env.PUBLIC_URL || process.env.ALLOWED_HOSTS)) {
  console.error('インターネットに公開する設定（TRUST_PROXY / PUBLIC_URL / ALLOWED_HOSTS）なのに、パスワードがありません。\n先に APP_PASSWORD を設定して起動してください（最初の人がパスワードを決められてしまうため）。');
  process.exit(1);
}

server.on('error', (err) => {
  console.error(`${HOST}:${PORT} で待ち受けできませんでした: ${err.code || err.message}（ポートが使用中、またはアドレスが使えません）`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`${APP_NAME}: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}（待受 ${HOST}:${PORT}）`);
  console.log(`モード: ${SERVER_MODE ? 'サーバー' : 'ローカル'} / ログイン: ${auth.authEnabled() ? 'あり' : 'なし'} / 二段階認証: ${auth.totpEnabled() ? 'あり' : 'なし'} / プラグイン: ${ALLOW_PLUGINS ? '有効' : '無効'}`);
  console.log(`LINE: ${lineEnabled() ? 'つながっています' : '未設定'}`);
  console.log(`データ: ${DATA}`);
  console.log(`機能: ${allFeatures().map((f) => f.id).join(', ')}`);
  console.log(`ツール: ${allTools().map((t) => t.id).join(', ')}`);
  for (const e of [...plugins.errors, ...featureErrors]) console.log(`読み込みエラー: ${e.file}: ${e.error}`);
  console.log(`アップデート: ${updater.enabled ? process.env.UPDATE_REPO + '（画面のボタンで確認・更新' + (LAUNCHER ? '）' : '。start.mjs で起動すると自動で起動し直せます）') : '未設定'}`);
  backups.startDaily();
  updater.start().catch((err) => console.error('アップデートの準備に失敗:', err?.message || err));
});
