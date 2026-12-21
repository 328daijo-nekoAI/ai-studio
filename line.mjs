// LINE連携（Messaging API）。LINE Notify は終了したので、公式アカウントのボットとしてつなぐ。
//
// 必要な環境変数:
//   LINE_CHANNEL_SECRET        … Webhook の署名を確かめる
//   LINE_CHANNEL_ACCESS_TOKEN  … 返信・送信に使う
//   LINE_OWNER_USER_ID         … 自分のユーザーID（U から始まる）。これ以外の人には返事しない
//                                未設定のあいだは「/id」にだけ答えて、自分のIDを教える（設定用）
// 任意:
//   LINE_PUSH_DAILY_MAX  … 1日に送る「push」の上限（既定 5）。無料プランは月の通数に上限がある
//   LINE_REPLY_WAIT_SEC  … 返信トークンが切れる前に待つ秒数（既定 45）
//
// 返し方: まず「返信（reply）」で返す（無料枠の通数に数えない）。
// 時間がかかったら「受付 #番号」だけ返して、終わったら push（1日の上限あり）か「/結果 番号」で受け取る。
import crypto from 'node:crypto';
import path from 'node:path';

import { DATA } from './paths.mjs';
import { readJson, updateJson } from './lib/jsonfile.mjs';

const SECRET = process.env.LINE_CHANNEL_SECRET || '';
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || '';
const OWNER = process.env.LINE_OWNER_USER_ID || '';
const PUSH_DAILY_MAX = Math.max(0, Number(process.env.LINE_PUSH_DAILY_MAX ?? 5));
const REPLY_WAIT_MS = Math.min(55, Math.max(5, Number(process.env.LINE_REPLY_WAIT_SEC) || 45)) * 1000;
const STATE = path.join(DATA, 'line.json');
const seenEvents = new Map(); // webhookEventId -> 受け取った時刻（LINEの再送で二重に動かないように）
const API = 'https://api.line.me/v2/bot';

export const lineEnabled = () => !!(SECRET && TOKEN);
export const lineStatus = async () => {
  const st = await readJson(STATE, {});
  return {
    enabled: lineEnabled(),
    owner: !!OWNER,
    pushDailyMax: PUSH_DAILY_MAX,
    pushedToday: st.day === today() ? st.dayPushes || 0 : 0,
    pushedThisMonth: st.month === month() ? st.monthPushes || 0 : 0,
  };
};

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
const month = () => today().slice(0, 7);

export function verifySignature(raw, signature) {
  if (!SECRET || !signature) return false;
  const expect = crypto.createHmac('sha256', SECRET).update(raw).digest();
  let given;
  try {
    given = Buffer.from(String(signature), 'base64');
  } catch {
    return false;
  }
  return given.length === expect.length && crypto.timingSafeEqual(given, expect);
}

async function call(pathname, body) {
  const res = await fetch(API + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`LINE ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

// 長い文は 5000文字ずつ、最大5つの吹き出しに分ける
function toMessages(text) {
  const s = String(text || '（空の返答）');
  const out = [];
  for (let i = 0; i < s.length && out.length < 5; i += 4900) out.push({ type: 'text', text: s.slice(i, i + 4900) });
  if (s.length > 4900 * 5) out[4].text = out[4].text.slice(0, 4800) + '\n…（続きはWeb画面で）';
  return out;
}

async function reply(replyToken, text) {
  await call('/message/reply', { replyToken, messages: toMessages(text) });
}

async function loading(userId) {
  try {
    await call('/chat/loading/start', { chatId: userId, loadingSeconds: 60 });
  } catch {
    /* 表示できなくても続ける */
  }
}

// 上限つきの push。送れたら true
export async function push(text, { to = OWNER } = {}) {
  if (!lineEnabled() || !to) return false;
  const ok = await updateJson(STATE, {}, (st) => {
    if (st.day !== today()) {
      st.day = today();
      st.dayPushes = 0;
    }
    if (st.month !== month()) {
      st.month = month();
      st.monthPushes = 0;
    }
    if (st.dayPushes >= PUSH_DAILY_MAX) return false;
    st.dayPushes++;
    st.monthPushes++;
    return true;
  });
  if (!ok) return false;
  await call('/message/push', { to, messages: toMessages(text) });
  return true;
}

const HELP = [
  'つかい方',
  '・ふつうに話しかける → AIが答えます',
  '/状態 … 作業の一覧と、今日のpush数',
  '/結果 番号 … 終わった作業の答え',
  '/止める 番号 … 作業を止める',
  '/脳 名前 … 頭脳を切り替え（例: /脳 groq）',
  '/テンプレ 名前 … テンプレートを実行',
  '/メモ 内容 … 一言メモに追加',
  '/新規 … 会話の流れをリセット',
  '※ LINEからはPC操作などの危ないツールは使えません',
].join('\n');

// app: server.mjs から渡す道具 { jobs, waitFor, setEngine, engineIds, templates, store, resetChat, audit }
export function createLineHandler(app) {
  async function onText(ev, text) {
    const userId = ev.source?.userId || '';
    const t = text.trim();

    if (!OWNER) {
      if (t === '/id') await reply(ev.replyToken, `あなたのユーザーIDです。サーバーの LINE_OWNER_USER_ID に設定してください:\n${userId}`);
      return;
    }
    if (userId !== OWNER) return; // 自分以外には何も返さない

    if (t === '/ヘルプ' || t === '/help') return reply(ev.replyToken, HELP);
    if (t === '/id') return reply(ev.replyToken, userId);

    if (t === '/状態') {
      const list = app.jobs.list({ limit: 8 });
      const st = await lineStatus();
      const lines = list.map((j) => `#${j.no} ${STATUS[j.status] || j.status} ${j.text.slice(0, 20)}`);
      return reply(
        ev.replyToken,
        (lines.length ? lines.join('\n') : '作業はありません') + `\n\n今日のpush: ${st.pushedToday}/${st.pushDailyMax}`
      );
    }

    let m;
    if ((m = t.match(/^\/結果\s*#?(\d+)/))) {
      const j = app.jobs.get(m[1]);
      if (!j) return reply(ev.replyToken, `#${m[1]} は見つかりません（2時間で消えます）`);
      if (j.status === 'done') return reply(ev.replyToken, `#${j.no}\n${j.reply}`);
      if (j.status === 'error') return reply(ev.replyToken, `#${j.no} は失敗しました: ${j.error}`);
      return reply(ev.replyToken, `#${j.no} は ${STATUS[j.status] || j.status} です`);
    }
    if ((m = t.match(/^\/止める\s*#?(\d+)/))) {
      const j = app.jobs.get(m[1]);
      const ok = j && app.jobs.cancel(j.id);
      return reply(ev.replyToken, ok ? `#${m[1]} を止めました` : `#${m[1]} は止められません`);
    }
    if ((m = t.match(/^\/脳\s+(\S+)/))) {
      const ok = await app.setEngine(m[1]);
      return reply(ev.replyToken, ok ? `頭脳を ${m[1]} にしました` : `使える名前: ${app.engineIds().join(', ')}`);
    }
    if ((m = t.match(/^\/メモ\s+([\s\S]+)/))) {
      await app.store.addMemo({ kind: 'fact', subject: '', one_line: m[1].trim().slice(0, 300) });
      return reply(ev.replyToken, 'メモしました');
    }
    if (t === '/新規') {
      await app.resetChat();
      return reply(ev.replyToken, '会話の流れをリセットしました');
    }

    let question = t;
    if ((m = t.match(/^\/テンプレ\s+(.+)/))) {
      const tpl = await app.templates.findByTitle(m[1]);
      if (!tpl) return reply(ev.replyToken, `「${m[1]}」というテンプレートはありません`);
      question = tpl.text;
    }

    const job = app.jobs.submit({ text: question, source: 'line', meta: { lineUser: userId } });
    loading(userId);
    const done = await app.waitFor(app.jobs, job.id, REPLY_WAIT_MS);
    if (done && done.status === 'done') return reply(ev.replyToken, done.reply);
    if (done && done.status === 'error') return reply(ev.replyToken, `うまくいきませんでした: ${done.error}`);
    const raw = app.jobs.raw(job.id);
    if (raw) raw.meta.linePushOnDone = true;
    return reply(
      ev.replyToken,
      `⏳ #${job.no} を受け付けました。終わったらお知らせします（push は1日${PUSH_DAILY_MAX}通まで）。\n「/結果 ${job.no}」でも見られます。`
    );
  }

  return {
    // 署名を確かめたあと、すぐ 200 を返して、裏で処理する
    async handle(raw, signature) {
      if (!lineEnabled()) return { status: 404 };
      if (!verifySignature(raw, signature)) return { status: 401 };
      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return { status: 400 };
      }
      const nowMs = Date.now();
      for (const [k, t] of seenEvents) if (nowMs - t > 10 * 60e3) seenEvents.delete(k);
      for (const ev of body.events || []) {
        if (ev.timestamp && Math.abs(nowMs - Number(ev.timestamp)) > 5 * 60e3) continue; // 古い（再送された）本文は受け付けない
        if (ev.webhookEventId) {
          if (seenEvents.has(ev.webhookEventId)) continue;
          seenEvents.set(ev.webhookEventId, nowMs);
        }
        (async () => {
          try {
            if (ev.type === 'join' && ev.source?.type !== 'user') {
              const id = ev.source.groupId || ev.source.roomId;
              const kind = ev.source.groupId ? 'group' : 'room';
              await call(`/${kind}/${id}/leave`, {});
              return;
            }
            if (ev.type !== 'message' || ev.source?.type !== 'user') return;
            if (ev.message?.type === 'text') await onText(ev, ev.message.text || '');
            else if (OWNER && ev.source.userId === OWNER) await reply(ev.replyToken, 'いまは文字だけに対応しています');
          } catch (err) {
            app.audit?.('notify.fail', { detail: 'LINE: ' + (err?.message || String(err)), ok: false });
          }
        })();
      }
      return { status: 200 };
    },

    // 作業が終わったとき（LINEから来た作業で、返信に間に合わなかったもの）
    async onJobFinish(job) {
      if (job.source !== 'line' || !job.meta?.linePushOnDone) return;
      const text =
        job.status === 'done'
          ? `#${job.no} できました\n${job.reply}`
          : job.status === 'error'
            ? `#${job.no} は失敗しました: ${job.error}`
            : `#${job.no} は止めました`;
      const sent = await push(text, { to: job.meta.lineUser }).catch(() => false);
      if (!sent) job.meta.linePushSkipped = true;
    },
  };
}

const STATUS = { queued: '順番待ち', running: '実行中', done: '完了', error: '失敗', canceled: '中止' };
