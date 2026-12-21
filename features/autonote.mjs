// 返答のあとに、覚えておく価値のあることを一言メモへ自動で足す
const PROMPT = `次のやりとりから、長く覚えておく価値がある事実だけを抜き出してください。

条件:
- 1行1事実。短く。
- 相手の属性・好み・予定・決めたこと だけ。
- 一時的な話題や、その場限りの雑談は入れない。
- 推測は入れない。書かれていないことは作らない。
- 無ければ空配列。

出力はJSON配列だけ。説明文は書かない。
形式: [{"kind":"person|fact|preference","subject":"対象","one_line":"1行の事実"}]`;

function extractArray(s) {
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const v = JSON.parse(s.slice(start, end + 1));
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export default {
  id: 'autonote',
  name: 'メモ自動抽出',
  description: '返答のあとに一言メモを自動で追加（モデルをもう1回呼ぶ）',
  defaultEnabled: false,
  config: [],

  async afterReply({ text, reply, llm, store }) {
    if (!reply) return;
    const raw = await llm({
      system: 'あなたは記憶の抽出器です。指示されたJSONだけを返します。',
      user: `${PROMPT}\n\n---\nユーザー: ${text}\nアシスタント: ${reply}`,
    });
    const items = extractArray(raw);
    if (!items) return;

    for (const it of items.slice(0, 5)) {
      if (!it || typeof it.one_line !== 'string' || !it.one_line.trim()) continue;
      await store.addMemo({
        kind: ['person', 'fact', 'preference'].includes(it.kind) ? it.kind : 'fact',
        subject: typeof it.subject === 'string' ? it.subject.trim() : '',
        one_line: it.one_line.trim(),
      });
    }
  },
};
