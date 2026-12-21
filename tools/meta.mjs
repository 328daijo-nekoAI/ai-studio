// メタツール: モデル自身が新しいツールを追加するための道具。
// 追加したツールは必ずOFFで保存され、画面でONにしたときだけ動く（勝手にコードが走らないようにするため）。
import { writeFile, mkdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { PLUGINS, PENDING, ALLOW_PLUGINS } from '../paths.mjs';

const pexec = promisify(execFile);

export const metaTools = [
  {
    id: 'create_tool',
    name: 'ツールを追加',
    description:
      '足りない道具を自分で作って保存する。まず wikipedia や fetch_url で調べ、必要な処理をJavaScriptで書く。保存しても「承認待ち」になるだけで、人が画面で承認するまで動かない。',
    params: {
      id: '英小文字で始まるid（a-z 0-9 _ -）',
      code: 'export default { id, name, description, params, async run(args){ return "文字列" } } のコード',
    },
    defaultEnabled: false,
    meta: true,
  },
];

const RESERVED = new Set(['loader', 'calc', 'wikipedia', 'fetch_url', 'weather', 'note', 'lookup_term', 'create_tool', 'screen', 'screen_info', 'mouse', 'keyboard', 'browser_page', 'browser_click', 'browser_type', 'browser_open', 'browser_shot', 'memory', 'clock', 'persona', 'autonote', 'glossary', 'autolookup']);
export const isReservedId = (id) => RESERVED.has(String(id));

// モデルが書いたコードは「承認待ち」に置くだけ。import しない（import すると冒頭のコードが走るため）。
// 人が画面で中身を見て「承認」したときだけ plugins に移して読み込む。
async function createTool({ id, code }) {
  if (!ALLOW_PLUGINS) throw new Error('このサーバーではプラグインが無効です（ALLOW_PLUGINS=1 で有効）');
  const pid = String(id || '').trim();
  if (!/^[a-z][a-z0-9_-]{1,29}$/.test(pid)) {
    throw new Error('id は英小文字で始まる2〜30文字（a-z 0-9 _ -）にしてください');
  }
  if (isReservedId(pid)) throw new Error(`id「${pid}」は予約されています。別の名前にしてください`);
  const src = String(code || '');
  if (src.length < 20) throw new Error('code が短すぎます');
  if (src.length > 20000) throw new Error('code が長すぎます（20000文字まで）');
  if (!/export\s+default/.test(src)) throw new Error('export default が必要です');
  if (existsSync(path.join(PLUGINS, pid + '.mjs'))) throw new Error(`「${pid}」はもうあります。別のidにしてください`);

  await mkdir(PENDING, { recursive: true });
  if (existsSync(path.join(PENDING, pid + '.txt'))) throw new Error(`「${pid}」はすでに承認待ちです。別のidにするか、画面で却下してからにしてください`);
  const tmp = path.join(PENDING, pid + '.check.mjs');
  await writeFile(tmp, src, 'utf8');
  try {
    // 文法だけ別プロセスで確かめる（実行はしない）
    await pexec(process.execPath, ['--check', tmp], { timeout: 10000 });
  } catch (err) {
    throw new Error('コードの文法が正しくありません: ' + String(err?.stderr || err?.message || err).split('\n').slice(0, 4).join(' '));
  } finally {
    await unlink(tmp).catch(() => {});
  }
  await writeFile(path.join(PENDING, pid + '.txt'), src, 'utf8');
  return `ツール ${pid} を「承認待ち」に保存しました。まだ動きません。画面の「プラグイン」→「承認待ち」で中身を読んで、安全なら承認してください。`;
}

export async function runMeta(id, args) {
  if (id === 'create_tool') return createTool(args || {});
  throw new Error('不明なメタツール: ' + id);
}
