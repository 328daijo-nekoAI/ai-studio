// わからない単語を自動で調べる: 返答のあと、むずかしそうな言葉をAIに選ばせて、
// Wikipedia で調べて用語集にためる。次からは「用語集」機能でAIに意味が渡る。
import { glossary } from '../extras.mjs';

const PROMPT = `次のやりとりに出てきた言葉のうち、ふつうの人が意味を知らなそうな専門用語・略語・固有名詞を選んでください。

条件:
- 最大 {N} 個。無ければ空配列。
- 一般的な言葉（今日、パソコン、ゲーム など）は入れない。
- 文に書かれている形のまま、言葉だけを書く。

出力はJSON配列だけ。例: ["NeoForge","DataStore"]`;

function extractArray(s) {
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a === -1 || b < a) return null;
  try {
    const v = JSON.parse(s.slice(a, b + 1));
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export default {
  id: 'autolookup',
  name: 'わからない単語を自動で調べる',
  description: '返答のあと、むずかしい言葉を選んでWikipediaで調べ、用語集にためる（モデルをもう1回呼ぶ）',
  defaultEnabled: false,
  config: [
    {
      key: 'count',
      label: '1回に調べる数',
      type: 'select',
      default: '2',
      options: [
        { value: '1', label: '1つ' },
        { value: '2', label: '2つ' },
        { value: '3', label: '3つ' },
      ],
    },
    {
      key: 'fallback',
      label: 'Wikipediaに無いとき',
      type: 'select',
      default: 'skip',
      options: [
        { value: 'skip', label: '何もしない' },
        { value: 'ai', label: 'AIに短く説明させる（要確認の印つき）' },
      ],
    },
  ],

  async afterReply({ text, reply, values, llm }) {
    const n = Number(values.count) || 2;
    const raw = await llm({
      system: 'あなたは用語の抽出器です。指示されたJSONだけを返します。',
      user: PROMPT.replace('{N}', String(n)) + `\n\n---\nユーザー: ${text}\nアシスタント: ${String(reply).slice(0, 3000)}`,
    });
    const terms = (extractArray(raw) || [])
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t.length <= 40)
      .slice(0, n);

    for (const term of terms) {
      if (await glossary.find(term)) continue;
      let hit = null;
      try {
        hit = await glossary.lookup(term);
      } catch {
        hit = null;
      }
      if (!hit && values.fallback === 'ai') {
        const meaning = await llm({
          system: '用語を1〜2文で、やさしい日本語で説明します。わからなければ「不明」とだけ書きます。',
          user: `「${term}」とは？（文脈: ${String(text).slice(0, 300)}）`,
        });
        const m = String(meaning || '').trim();
        if (m && m !== '不明' && m.length < 400) await glossary.add({ term, meaning: m, source: 'AIの説明（要確認）' });
      }
    }
  },
};
