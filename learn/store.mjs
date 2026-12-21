// サーバー側の学習: うまくいった「ツールの使い方」と会話の記録を貯める。
// モデルの重みを変えるのではなく、次回のプロンプトに手順を渡す + 同じ質問は手順だけで実行する。
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

import { DATA } from '../paths.mjs';
import { withLock, readJson, writeJson } from '../lib/jsonfile.mjs';

// 再生（モデルなしで同じ手順を実行）してよいのは、読むだけで副作用のないツールだけ
export const REPLAY_SAFE = new Set(['calc', 'wikipedia', 'weather', 'lookup_term']);

const DIR = path.join(DATA, 'learn');
const PROCS = path.join(DIR, 'procedures.json');
const TRAIN = path.join(DIR, 'train.jsonl');
const MAX_PROCS = 300;
const MAX_TRAIN = 5000;

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[\s、。,.!?！？「」『』（）()\[\]{}・:：;；'"’”`~〜\-—–_/\\|]/g, '');

// 日本語は空白で切れないので、文字2つ組で似ているかを見る
function tokens(s) {
  const t = norm(s);
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  for (const w of String(s || '').toLowerCase().match(/[a-z0-9_]{2,}/g) || []) out.add(w);
  return [...out];
}

// 小さい方に対する重なり具合（短い質問が長い記録に含まれる場合も拾う）
function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / Math.min(a.size, b.size);
}

async function readProcs() {
  const list = await readJson(PROCS, []);
  return Array.isArray(list) ? list : [];
}

async function writeProcs(list) {
  await writeJson(PROCS, list.slice(-MAX_PROCS));
}

async function trimTrain() {
  try {
    const lines = (await readFile(TRAIN, 'utf8')).split('\n').filter(Boolean);
    if (lines.length > MAX_TRAIN) {
      await writeFile(TRAIN, lines.slice(-MAX_TRAIN).join('\n') + '\n', 'utf8');
    }
  } catch {
    /* まだ無い */
  }
}

const newId = () => Math.random().toString(36).slice(2, 10);

export const learn = {
  // 1往復を記録。ツールを使った往復は「手順」としても貯める。
  // failed=true のとき（ツールがエラーを返した往復）は、手順として覚えない
  async record({ text, reply, used, engine, failed = false }) {
    const t = String(text || '').trim();
    if (!t) return;
    await mkdir(DIR, { recursive: true });
    const steps = (used || []).map((u) => ({ tool: u.tool, args: u.args || {} }));
    await appendFile(
      TRAIN,
      JSON.stringify({
        at: new Date().toISOString(),
        text: t,
        tools: steps.map((s) => s.tool),
        tool_calls: steps,
        reply: String(reply || '').slice(0, 4000),
        engine,
      }) + '\n',
      'utf8'
    );
    await trimTrain();
    if (!steps.length || failed) return;
    await withLock(PROCS, () => this._saveProc(t, steps, engine));
  },

  async _saveProc(t, steps, engine) {
    const list = await readProcs();
    const tk = tokens(t);
    const sig = steps.map((s) => s.tool).join('>');
    const hit = list.find((p) => p.sig === sig && overlap(new Set(p.tokens), new Set(tk)) >= 0.75);

    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.at = new Date().toISOString();
      hit.text = t;
      hit.tokens = tk;
      hit.steps = steps;
      hit.engine = engine;
    } else {
      list.push({
        id: newId(),
        text: t,
        tokens: tk,
        sig,
        steps,
        engine,
        count: 1,
        at: new Date().toISOString(),
      });
    }
    await writeProcs(list);
  },

  // 似た手順をプロンプトに入れる候補として返す
  async suggest(text, limit = 3) {
    const tk = new Set(tokens(text));
    const list = await readProcs();
    return list
      .map((p) => ({
        text: p.text,
        tools: (p.steps || []).map((s) => s.tool),
        count: p.count || 1,
        score: overlap(new Set(p.tokens || []), tk),
      }))
      .filter((p) => p.score >= 0.4)
      .sort((a, b) => b.score - a.score || b.count - a.count)
      .slice(0, limit);
  },

  // まったく同じ質問のときだけ、手順をそのまま使う
  async exact(text) {
    const n = norm(text);
    const list = await readProcs();
    return (
      list
        .filter((p) => norm(p.text) === n && (p.steps || []).length && p.steps.every((st) => REPLAY_SAFE.has(st.tool)))
        .sort((a, b) => (b.count || 1) - (a.count || 1))[0] || null
    );
  },

  async stats() {
    const list = await readProcs();
    let records = 0;
    try {
      records = (await readFile(TRAIN, 'utf8')).split('\n').filter(Boolean).length;
    } catch {
      records = 0;
    }
    return {
      procedures: list
        .slice()
        .reverse()
        .map((p) => ({
          id: p.id,
          text: p.text,
          tools: (p.steps || []).map((s) => s.tool),
          count: p.count || 1,
          at: p.at,
        })),
      records,
    };
  },

  async exportText() {
    try {
      return await readFile(TRAIN, 'utf8');
    } catch {
      return '';
    }
  },

  async removeProc(id) {
    return withLock(PROCS, async () => {
      const list = await readProcs();
      await writeProcs(list.filter((p) => p.id !== id));
      return true;
    });
  },

  async clearAll() {
    await withLock(PROCS, () => writeProcs([]));
    await withLock(TRAIN, async () => {
      await mkdir(DIR, { recursive: true });
      await writeFile(TRAIN, '', 'utf8');
    });
  },
};
