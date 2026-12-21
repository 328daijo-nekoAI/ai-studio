// Ollama（ローカルモデル）を頭脳にする
import { withTimeout } from '../lib/signal.mjs';

const BASE = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const MODEL = process.env.OLLAMA_MODEL || '';

async function tags() {
  const res = await fetch(`${BASE}/api/tags`, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error(`Ollama ${res.status}`);
  const data = await res.json();
  return (data.models || []).map((m) => m.name);
}

export default {
  id: 'ollama',
  name: 'Ollama',
  note: 'ローカルの無料モデル。何度呼んでも追加料金なし',

  async available() {
    try {
      const models = await tags();
      return { ok: true, detail: models.length ? models.slice(0, 3).join(', ') : 'モデル未取得', models };
    } catch (e) {
      return { ok: false, detail: 'Ollama に接続できません（起動しているか確認）' };
    }
  },

  async chat({ system, messages, signal }) {
    let model = MODEL;
    if (!model) {
      try {
        const models = await tags();
        model = models[0] || '';
      } catch {
        /* 下でエラーにする */
      }
    }
    if (!model) throw new Error('モデルがありません。`ollama pull qwen3` などで取得してください');

    const res = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: 'system', content: system }, ...messages],
      }),
      signal: withTimeout(signal, 180000),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    return (data.message?.content || '').trim();
  },
};
