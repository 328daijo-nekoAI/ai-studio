// 口調の切り替え（設定UI付きの機能の見本）
const TONES = {
  normal: 'ふつうの丁寧さで、簡潔に答える。',
  kind: 'やさしく、相手を励ます言い方で答える。',
  plain: '結論だけを短く答える。前置きを書かない。',
  teacher: '理由と例を1つずつ添えて、教えるように答える。',
};

export default {
  id: 'persona',
  name: '口調',
  description: '返し方のトーンを選ぶ',
  defaultEnabled: true,
  config: [
    {
      key: 'tone',
      label: 'トーン',
      type: 'select',
      default: 'normal',
      options: [
        { value: 'normal', label: 'ふつう' },
        { value: 'kind', label: 'やさしい' },
        { value: 'plain', label: '簡潔' },
        { value: 'teacher', label: '先生' },
      ],
    },
  ],

  async context({ values }) {
    const tone = TONES[values.tone] || TONES.normal;
    return `## 話し方\n${tone}`;
  },
};
