import claudeCode from './claude-code.mjs';
import ollama from './ollama.mjs';
import openaiCompat, { makeOpenAiEngine } from './openai-compat.mjs';

// 無料枠のあるクラウドAI（APIキーを入れたものだけ使える。キーが無ければ「未接続」と出る）
// モデル名は変わることがあるので、環境変数で差し替えられる
const groq = makeOpenAiEngine({
  id: 'groq',
  name: 'Groq（無料枠）',
  note: 'クラウド・速い。無料枠あり（回数制限あり）',
  base: 'https://api.groq.com/openai/v1',
  model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  key: process.env.GROQ_API_KEY || '',
  needKey: true,
  keyEnv: 'GROQ_API_KEY',
});

const gemini = makeOpenAiEngine({
  id: 'gemini',
  name: 'Gemini（無料枠）',
  note: 'クラウド・日本語が得意。無料枠の内容はGoogleの改善に使われることがある',
  base: 'https://generativelanguage.googleapis.com/v1beta/openai',
  model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  key: process.env.GEMINI_API_KEY || '',
  needKey: true,
  keyEnv: 'GEMINI_API_KEY',
});

const openrouter = makeOpenAiEngine({
  id: 'openrouter',
  name: 'OpenRouter（無料モデル）',
  note: 'クラウド。名前の最後が :free のモデルは無料（回数制限あり）',
  base: 'https://openrouter.ai/api/v1',
  model: process.env.OPENROUTER_MODEL || 'z-ai/glm-5.3:free',
  key: process.env.OPENROUTER_API_KEY || '',
  needKey: true,
  keyEnv: 'OPENROUTER_API_KEY',
});

export const engines = [claudeCode, ollama, openaiCompat, groq, gemini, openrouter];

export function findEngine(id) {
  return engines.find((e) => e.id === id) || engines[0];
}

// 状態確認は重いので少しキャッシュする
let cache = { at: 0, value: null };

export async function listEngines(cwd) {
  const now = Date.now();
  if (cache.value && now - cache.at < 15000) return cache.value;

  const value = await Promise.all(
    engines.map(async (e) => {
      const slow = new Promise((r) => setTimeout(() => r({ ok: false, detail: '応答なし（1.5秒）' }), 1500).unref());
      const state = await Promise.race([e.available({ cwd }), slow]).catch(() => ({ ok: false, detail: '確認できません' }));
      return {
        id: e.id,
        name: e.name,
        note: e.note,
        ok: !!state.ok,
        detail: state.detail || '',
      };
    })
  );

  cache = { at: now, value };
  return value;
}
