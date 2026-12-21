// 便利機能のデータ: 用語集・自動応答・テンプレート
import path from 'node:path';

import { DATA } from './paths.mjs';
import { readJson, updateJson, newId } from './lib/jsonfile.mjs';

const F = {
  glossary: path.join(DATA, 'glossary.json'),
  autoreplies: path.join(DATA, 'autoreplies.json'),
  templates: path.join(DATA, 'templates.json'),
};

const normTerm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

// ---------- 用語集 ----------

async function wikiSummary(term) {
  const get = async (title) => {
    const res = await fetch('https://ja.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title), {
      headers: { 'user-agent': 'ai-studio-local/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const d = await res.json();
    if (d.type === 'disambiguation' || !d.extract) return null;
    return { title: d.title, extract: d.extract, url: d.content_urls?.desktop?.page || '' };
  };

  let hit = await get(term);
  if (!hit) {
    const res = await fetch(
      'https://ja.wikipedia.org/w/api.php?action=query&format=json&utf8=1&srlimit=1&list=search&srsearch=' +
        encodeURIComponent(term),
      { headers: { 'user-agent': 'ai-studio-local/1.0' }, signal: AbortSignal.timeout(10000) }
    );
    if (res.ok) {
      const d = await res.json();
      const t = d?.query?.search?.[0]?.title;
      if (t) hit = await get(t);
    }
  }
  if (!hit) return null;
  // 最初の2文だけ（長すぎるとプロンプトが重くなる）
  const sentences = hit.extract.split(/(?<=。)/).slice(0, 2).join('');
  return { meaning: sentences.slice(0, 220), source: hit.url || 'Wikipedia', title: hit.title };
}

export const glossary = {
  list: () => readJson(F.glossary, []),

  async add({ term, meaning, source = '手入力' }) {
    const t = String(term || '').trim().slice(0, 60);
    const m = String(meaning || '').trim().slice(0, 400);
    if (!t || !m) return null;
    return updateJson(F.glossary, [], (list) => {
      const i = list.findIndex((g) => normTerm(g.term) === normTerm(t));
      const item = { id: i >= 0 ? list[i].id : newId(), term: t, meaning: m, source, updated_at: new Date().toISOString() };
      if (i >= 0) list[i] = item;
      else list.push(item);
      if (list.length > 1000) list.splice(0, list.length - 1000);
      return item;
    });
  },

  remove(id) {
    return updateJson(F.glossary, [], (list) => ({ replace: list.filter((g) => g.id !== id), result: true }));
  },

  async find(term) {
    const n = normTerm(term);
    return (await this.list()).find((g) => normTerm(g.term) === n) || null;
  },

  // 文の中に出てくる用語（長いものから）
  async matchIn(text, limit = 8) {
    const t = String(text || '').toLowerCase();
    return (await this.list())
      .filter((g) => g.term && t.includes(g.term.toLowerCase()))
      .sort((a, b) => b.term.length - a.term.length)
      .slice(0, limit);
  },

  // 用語集 → 無ければ Wikipedia で調べて保存
  async lookup(term, { save = true } = {}) {
    const t = String(term || '').trim().slice(0, 60);
    if (!t) throw new Error('調べる言葉が空です');
    const have = await this.find(t);
    if (have) return { ...have, cached: true };
    const w = await wikiSummary(t);
    if (!w) return null;
    if (!save) return { term: t, ...w };
    return { ...(await this.add({ term: t, meaning: w.meaning, source: w.source })), cached: false };
  },
};

// ---------- 自動応答（これが来たらこう答える。モデルを使わない） ----------

const MATCHES = ['exact', 'contains', 'start', 'regex'];
const normText = (s) => String(s || '').trim().toLowerCase().replace(/[\s　]+/g, ' ').replace(/[。！!？?]+$/, '');

function fill(reply, text) {
  const now = new Date();
  const opt = { timeZone: 'Asia/Tokyo' };
  return String(reply)
    .replace(/\{date\}/g, now.toLocaleDateString('ja-JP', { ...opt, year: 'numeric', month: 'long', day: 'numeric' }))
    .replace(/\{time\}/g, now.toLocaleTimeString('ja-JP', { ...opt, hour: '2-digit', minute: '2-digit' }))
    .replace(/\{weekday\}/g, now.toLocaleDateString('ja-JP', { ...opt, weekday: 'long' }))
    .replace(/\{text\}/g, String(text).slice(0, 500));
}

function matches(rule, text) {
  const p = String(rule.pattern || '');
  if (!p) return false;
  if (rule.match === 'regex') {
    try {
      return new RegExp(p, 'i').test(String(text).slice(0, 2000));
    } catch {
      return false;
    }
  }
  const a = normText(text);
  const b = normText(p);
  if (rule.match === 'exact') return a === b;
  if (rule.match === 'start') return a.startsWith(b);
  return a.includes(b);
}

export const autoReplies = {
  list: () => readJson(F.autoreplies, []),

  async add({ match = 'contains', pattern, reply }) {
    const m = MATCHES.includes(match) ? match : 'contains';
    const p = String(pattern || '').trim().slice(0, 200);
    const r = String(reply || '').trim().slice(0, 2000);
    if (!p || !r) throw new Error('「来た言葉」と「返す言葉」の両方を入れてください');
    if (m === 'regex') {
      try {
        new RegExp(p);
      } catch (err) {
        throw new Error('正規表現が正しくありません: ' + err.message);
      }
    }
    return updateJson(F.autoreplies, [], (list) => {
      const item = { id: newId(), match: m, pattern: p, reply: r, enabled: true, hits: 0, created_at: new Date().toISOString() };
      list.push(item);
      return item;
    });
  },

  update(id, { enabled }) {
    return updateJson(F.autoreplies, [], (list) => {
      const it = list.find((x) => x.id === id);
      if (!it) return null;
      if (typeof enabled === 'boolean') it.enabled = enabled;
      return it;
    });
  },

  remove(id) {
    return updateJson(F.autoreplies, [], (list) => ({ replace: list.filter((x) => x.id !== id), result: true }));
  },

  // 合うものがあれば { rule, reply } を返す
  async find(text) {
    const list = await this.list();
    const rule = list.find((r) => r.enabled !== false && matches(r, text));
    if (!rule) return null;
    await updateJson(F.autoreplies, [], (l) => {
      const it = l.find((x) => x.id === rule.id);
      if (it) it.hits = (it.hits || 0) + 1;
    });
    return { rule, reply: fill(rule.reply, text) };
  },
};

// ---------- テンプレート ----------

export const templates = {
  list: () => readJson(F.templates, []),

  async add({ title, text, pinned = true }) {
    const t = String(title || '').trim().slice(0, 40);
    const body = String(text || '').trim().slice(0, 4000);
    if (!body) throw new Error('本文が空です');
    return updateJson(F.templates, [], (list) => {
      const item = { id: newId(), title: t || body.slice(0, 16), text: body, pinned: !!pinned, uses: 0, created_at: new Date().toISOString() };
      list.push(item);
      return item;
    });
  },

  update(id, patch) {
    return updateJson(F.templates, [], (list) => {
      const it = list.find((x) => x.id === id);
      if (!it) return null;
      if (typeof patch.pinned === 'boolean') it.pinned = patch.pinned;
      if (typeof patch.title === 'string' && patch.title.trim()) it.title = patch.title.trim().slice(0, 40);
      if (typeof patch.text === 'string' && patch.text.trim()) it.text = patch.text.trim().slice(0, 4000);
      if (patch.used) it.uses = (it.uses || 0) + 1;
      return it;
    });
  },

  remove(id) {
    return updateJson(F.templates, [], (list) => ({ replace: list.filter((x) => x.id !== id), result: true }));
  },

  async findByTitle(title) {
    const t = String(title || '').trim().toLowerCase();
    return (await this.list()).find((x) => x.title.toLowerCase() === t) || null;
  },
};
