// 記憶: 一言メモと返答ルールをプロンプトに差し込む
function score(memo, text) {
  let s = 0;
  if (memo.subject && text.includes(memo.subject)) s += 3;
  const grams = new Set();
  for (let i = 0; i < text.length - 1; i++) grams.add(text.slice(i, i + 2));
  for (const g of grams) if (memo.one_line.includes(g)) s += 0.2;
  return s;
}

export default {
  id: 'memory',
  name: '記憶',
  description: '一言メモと返答ルールを毎回プロンプトに差し込む',
  defaultEnabled: true,
  config: [],

  async context({ text, store }) {
    const [memos, rules] = await Promise.all([store.memos(), store.rules()]);

    const picked = memos
      .map((m) => ({ m, s: score(m, text) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 20)
      .map((x) => x.m);

    const useMemos = picked.length ? picked : memos.slice(-10);

    const parts = [];
    if (rules.length) {
      const top = [...rules].sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1)).slice(0, 8);
      parts.push('## 返答のしかた（守ること）\n' + top.map((r) => `- 場面「${r.situation}」→ ${r.rule}`).join('\n'));
    }
    if (useMemos.length) {
      parts.push(
        '## 覚えていること（事実として使う。無い情報を足さない）\n' +
          useMemos.map((m) => `- [${m.kind}] ${m.subject}: ${m.one_line}`).join('\n')
      );
    }
    return parts.join('\n\n');
  },
};
