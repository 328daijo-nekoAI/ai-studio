// プラグインを読む。置き場所は複数（自作は DATA/plugins、昔の ROOT/plugins も読む）。
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadPlugins(dirs) {
  const list = Array.isArray(dirs) ? dirs : [dirs];
  const result = { tools: [], features: [], errors: [], ids: [] };
  const seen = new Set();

  for (const dir of list) {
    let files = [];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.mjs') && f !== 'loader.mjs');
    } catch {
      continue;
    }
    for (const file of files) {
      const id = file.replace(/\.mjs$/, '');
      if (seen.has(id)) continue;
      seen.add(id);
      try {
        const mod = await import(pathToFileURL(path.join(dir, file)).href + '?v=' + Date.now());
        const p = mod.default;
        if (!p || typeof p.id !== 'string') throw new Error('default export に id がありません');
        if (p.id !== id) throw new Error(`ファイル名(${id})と id(${p.id}) が違います`);

        if (typeof p.run === 'function') {
          result.tools.push({
            id: p.id,
            name: p.name || p.id,
            description: p.description || '',
            params: p.params && typeof p.params === 'object' ? p.params : {},
            defaultEnabled: false, // プラグインは必ずOFFから。画面でONにしたときだけ動く
            plugin: true,
            run: p.run,
          });
        }
        if (typeof p.context === 'function' || typeof p.afterReply === 'function') {
          result.features.push({ ...p, defaultEnabled: false, plugin: true });
        }
        result.ids.push(id);
      } catch (err) {
        result.errors.push({ file, error: err?.message || String(err) });
      }
    }
  }
  return result;
}
