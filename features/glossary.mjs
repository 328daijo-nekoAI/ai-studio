// 用語集: 質問に出てきた言葉の意味を、プロンプトに渡す（このアプリ専用の言葉もAIに伝わる）
import { glossary } from '../extras.mjs';

export default {
  id: 'glossary',
  name: '用語集',
  description: '質問に出てきた言葉の意味（用語集）をAIに渡す',
  defaultEnabled: true,
  config: [],

  async context({ text }) {
    const hits = await glossary.matchIn(text, 8);
    if (!hits.length) return '';
    return (
      '## 用語集（この意味で使う。ここに無い意味を足さない）\n' +
      hits.map((g) => `- ${g.term}: ${g.meaning}`).join('\n')
    );
  },
};
