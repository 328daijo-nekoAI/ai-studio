// JSONファイルの読み書き。
// 並列で動く作業が同じファイルを同時に書いても壊れないように、ファイルごとに順番待ちさせる。
// 書き込みは一時ファイル → 置き換え（途中で落ちても中身が半分にならない）。
import { readFile, writeFile, rename, mkdir, appendFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const locks = new Map();

export function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const p = prev.then(fn, fn);
  const tail = p.catch(() => {});
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return p;
}

export async function readJson(file, fallback) {
  const def = () => (typeof fallback === 'function' ? fallback() : structuredClone(fallback));
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return def(); // ファイルが無いだけ
  }
  try {
    return JSON.parse(raw);
  } catch {
    // 壊れていたら、上書きして中身を失わないように退避してから既定値を使う
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await rename(file, `${file}.broken-${stamp}`).catch(() => {});
    return def();
  }
}

export async function writeJson(file, value, { secret = false } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: secret ? 0o600 : 0o644 });
  await rename(tmp, file);
  if (secret) await chmod(file, 0o600).catch(() => {});
}

// data を書き換える関数を渡す。fn の戻り値がそのまま返る。
// 配列を丸ごと入れ替えたいときは { replace: 新しい値, result } を返す。
export function updateJson(file, fallback, fn, opts) {
  return withLock(file, async () => {
    const data = await readJson(file, fallback);
    const out = await fn(data);
    if (out && typeof out === 'object' && 'replace' in out) {
      await writeJson(file, out.replace, opts);
      return out.result;
    }
    await writeJson(file, data, opts);
    return out;
  });
}

export function appendLine(file, obj) {
  return withLock(file, async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, JSON.stringify(obj) + '\n', 'utf8');
  });
}

export const newId = () => crypto.randomBytes(5).toString('hex');
