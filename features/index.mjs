// features/ フォルダの .mjs を全部読み込む。ファイルを足せば機能が増える。
// 1つ壊れていても、ほかは動く（エラーは errors に入れて画面に出す）。
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
export const featureErrors = [];

export async function loadFeatures() {
  const files = (await readdir(DIR)).filter((f) => f.endsWith('.mjs') && f !== 'index.mjs');
  const list = [];
  for (const f of files.sort()) {
    try {
      const mod = await import(pathToFileURL(path.join(DIR, f)).href);
      const feat = mod.default;
      if (
        feat &&
        typeof feat.id === 'string' &&
        (typeof feat.context === 'function' || typeof feat.afterReply === 'function')
      ) {
        list.push(feat);
      }
    } catch (err) {
      featureErrors.push({ file: 'features/' + f, error: err?.message || String(err) });
    }
  }
  return list;
}
