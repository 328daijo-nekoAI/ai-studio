// ログインできなくなったときの復旧用。サーバーを止めてから実行する。
//   node reset-security.mjs            → 二段階認証・記憶した端末・ログイン中の端末を全部リセット（パスワードは残す）
//   node reset-security.mjs --password → さらに保存済みパスワードも消す（APP_PASSWORD か、画面で再設定）
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DATA } from './paths.mjs';

const file = path.join(DATA, 'security.json');
let sec;
try {
  sec = JSON.parse(await readFile(file, 'utf8'));
} catch {
  console.log('security.json がありません（まだ何も設定されていません）。');
  process.exit(0);
}
sec.totp = null;
sec.backupCodes = [];
sec.trusted = [];
sec.knownDevices = [];
if (process.argv.includes('--password')) sec.password = null;

const tmp = file + '.tmp';
await writeFile(tmp, JSON.stringify(sec, null, 2), { mode: 0o600 });
await rename(tmp, file);
await unlink(path.join(DATA, 'sessions.json')).catch(() => {});
console.log('リセットしました: 二段階認証オフ / 記憶した端末なし / 全員ログアウト' + (process.argv.includes('--password') ? ' / パスワード削除' : ''));
console.log('サーバーを起動して、ログインし直してください。');
