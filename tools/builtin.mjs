// 組み込みツール（APIキー不要のものだけ）
import { updateJson } from '../lib/jsonfile.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';

import { DATA } from '../paths.mjs';
import { glossary } from '../extras.mjs';

const NOTES = path.join(DATA, 'notes.json');

const strip = (s) =>
  s
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

export const builtinTools = [
  {
    id: 'calc',
    name: '計算',
    description: '四則演算を計算する',
    params: { expr: '計算式。例: (3+4)*2' },
    defaultEnabled: false,
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia検索',
    description: 'Wikipedia日本語版で調べる（キー不要）',
    params: { query: '検索語' },
    defaultEnabled: false,
  },
  {
    id: 'fetch_url',
    name: 'ページ読み取り',
    description: 'URLを取得して本文のテキストを返す',
    params: { url: 'http(s)で始まるURL' },
    defaultEnabled: false,
  },
  {
    id: 'weather',
    name: '天気',
    description: 'Open-Meteo で現在と3日分の天気を取る（キー不要）',
    params: { place: '地名。例: 京都' },
    defaultEnabled: false,
  },
  {
    id: 'note',
    name: 'ノート',
    description: '長めのメモをノートに保存する（記憶の一言メモとは別）',
    params: { text: '保存する本文' },
    defaultEnabled: false,
  },
  {
    id: 'lookup_term',
    name: '言葉を調べる',
    description: 'わからない言葉の意味を、用語集 → Wikipedia の順で調べて用語集に保存する（キー不要）',
    params: { term: '調べる言葉' },
    defaultEnabled: true,
  },
];

// fetch_url で家の中のネットワークやサーバー自身（localhost, 192.168.x.x など）を読ませない
function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const s = ip.toLowerCase();
  if (s === '::' || s === '::1') return true;
  if (s.startsWith('::ffff:')) {
    const rest = s.slice(7);
    const hex = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return isPrivateAddress(rest);
  }
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
}

async function assertPublicUrl(u) {
  if (process.env.FETCH_ALLOW_PRIVATE === '1') return;
  const host = new URL(u).hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dnsLookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error('家の中のネットワークやこのサーバー自身のURLは読めません（FETCH_ALLOW_PRIVATE=1 で許可）');
  }
}

async function calc({ expr }) {
  const s = String(expr ?? '').trim();
  if (!s) throw new Error('expr が空です');
  if (!/^[0-9+\-*/%().,\s]+$/.test(s)) throw new Error('計算式に使えない文字があります');
  const value = Function(`"use strict"; return (${s.replace(/,/g, '')})`)();
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('計算できませんでした');
  return String(value);
}

async function wikipedia({ query }) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query が空です');
  const url =
    'https://ja.wikipedia.org/w/api.php?action=query&format=json&utf8=1&srlimit=3&list=search&srsearch=' +
    encodeURIComponent(q);
  const res = await fetch(url, {
    headers: { 'user-agent': 'ai-studio-local/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  const data = await res.json();
  const hits = data?.query?.search || [];
  if (!hits.length) return '見つかりませんでした';
  return hits.map((h, i) => `${i + 1}. ${h.title}: ${strip(h.snippet || '')}`).join('\n');
}

// 大きなページで固まらないよう、最大 limit バイトだけ読む
async function readCapped(res, limit) {
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, limit).toString('utf8');
}

async function fetchUrl({ url }) {
  let u = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('http か https のURLを指定してください');
  // 転送先も毎回たしかめる（外のURLから家の中へ飛ばされないように）
  let res;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicUrl(u);
    res = await fetch(u, {
      headers: { 'user-agent': 'ai-studio-local/1.0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      u = new URL(loc, u).href;
      if (!/^https?:\/\//i.test(u)) throw new Error('転送先が http(s) ではありません');
      continue;
    }
    break;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = strip(await readCapped(res, 1_000_000));
  return text.slice(0, 3000) || '本文が空でした';
}

async function lookupTerm({ term }) {
  const hit = await glossary.lookup(term);
  if (!hit) return `「${term}」は用語集にもWikipediaにも見つかりませんでした`;
  return `${hit.term}: ${hit.meaning}（出典: ${hit.source}${hit.cached ? '・用語集' : '・用語集に保存しました'}）`;
}

async function weather({ place }) {
  const p = String(place ?? '').trim();
  if (!p) throw new Error('place が空です');
  const geoRes = await fetch(
    'https://geocoding-api.open-meteo.com/v1/search?count=1&language=ja&name=' + encodeURIComponent(p),
    { signal: AbortSignal.timeout(10000) }
  );
  if (!geoRes.ok) throw new Error(`geocoding ${geoRes.status}`);
  const geo = await geoRes.json();
  const hit = geo?.results?.[0];
  if (!hit) return `「${p}」の地点が見つかりませんでした`;

  const fRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}` +
      '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=3',
    { signal: AbortSignal.timeout(10000) }
  );
  if (!fRes.ok) throw new Error(`forecast ${fRes.status}`);
  const f = await fRes.json();

  const days = (f.daily?.time || [])
    .map((d, i) => `${d}: 最高${f.daily.temperature_2m_max?.[i]}℃ / 最低${f.daily.temperature_2m_min?.[i]}℃`)
    .join('\n');

  return `${hit.name}（${hit.country || ''}）\n現在: ${f.current?.temperature_2m}℃（コード ${f.current?.weather_code}）\n${days}`;
}

async function note({ text }) {
  const t = String(text ?? '').trim();
  if (!t) throw new Error('text が空です');
  await mkdir(DATA, { recursive: true });
  await updateJson(NOTES, [], (notes) => {
    notes.push({ at: new Date().toISOString(), text: t });
    return { replace: notes.slice(-500), result: true };
  });
  return `ノートに保存しました（${t.length}文字）`;
}

const runners = { calc, wikipedia, fetch_url: fetchUrl, weather, note, lookup_term: lookupTerm };

export async function runBuiltin(id, args) {
  const fn = runners[id];
  if (!fn) throw new Error(`不明なツール: ${id}`);
  return fn(args || {});
}
