// OpenAI形式のAPIにつなぐ頭脳。
// - LM Studio / llama.cpp などのローカルサーバー（OPENAI_BASE_URL）
// - 無料枠のあるクラウドAI（Groq / Gemini / OpenRouter）も同じ形でつなげる
import { withTimeout } from '../lib/signal.mjs';

export function makeOpenAiEngine({ id, name, note, base, model, key, needKey = false, keyEnv = '' }) {
  const BASE = String(base).replace(/\/+$/, '');
  const headers = () => ({
    'content-type': 'application/json',
    authorization: `Bearer ${key || 'local'}`,
  });

  return {
    id,
    name,
    note,
    model,

    async available() {
      if (needKey && !key) return { ok: false, detail: `APIキー未設定（${keyEnv} を設定）` };
      try {
        const res = await fetch(`${BASE}/models`, { headers: headers(), signal: AbortSignal.timeout(4000) });
        if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
        const data = await res.json();
        const ids = (data.data || []).map((m) => m.id);
        return { ok: true, detail: model || ids.slice(0, 3).join(', ') || BASE, models: ids };
      } catch {
        return { ok: false, detail: '接続できません（URLやネットを確認）' };
      }
    },

    async chat({ system, messages, signal }) {
      if (needKey && !key) throw new Error(`${name} のAPIキーがありません（${keyEnv}）`);
      const res = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: system }, ...messages.map((m) => ({ role: m.role, content: m.content }))],
          temperature: 0.7,
        }),
        signal: withTimeout(signal, 180000),
      });
      if (res.status === 429) throw new Error(`${name} の無料枠の回数制限に当たりました。少し待つか、別の頭脳に切り替えてください`);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = await res.json();
      return (data.choices?.[0]?.message?.content || '').trim();
    },
  };
}

export default makeOpenAiEngine({
  id: 'openai-compat',
  name: 'LM Studio / 互換',
  note: 'OpenAI形式のローカルサーバーに接続',
  base: process.env.OPENAI_BASE_URL || 'http://127.0.0.1:1234/v1',
  model: process.env.OPENAI_MODEL || 'local-model',
  key: process.env.OPENAI_API_KEY || 'local',
});
