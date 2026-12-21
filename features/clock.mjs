// 現在時刻を渡す（ローカルモデルは日付を知らないため）
export default {
  id: 'clock',
  name: '時計',
  description: '現在の日時をプロンプトに渡す',
  defaultEnabled: true,
  config: [],

  async context() {
    const now = new Date();
    const fmt = new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
    return `## 現在時刻\n${fmt.format(now)}（Asia/Tokyo）`;
  },
};
