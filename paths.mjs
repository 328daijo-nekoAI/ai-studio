// 置き場所の一元管理。DATA_DIR を変えればデータだけ別ボリュームに置ける。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
export const SHOTS = path.join(DATA, 'screens');
// 自作プラグインはデータ側（Dockerのボリューム）に置く。作り直しても消えない。
export const PLUGINS = path.join(DATA, 'plugins');
export const PENDING = path.join(DATA, 'plugins', 'pending');
// 昔の置き場所（読むだけ）
export const LEGACY_PLUGINS = path.join(ROOT, 'plugins');
export const SCRATCH = path.join(DATA, 'scratch');
export const APP_NAME = process.env.APP_NAME || 'AIスタジオ';
// サーバーモードでは、プラグインと create_tool は既定で無効（ALLOW_PLUGINS=1 で有効）
export const ALLOW_PLUGINS = process.env.ALLOW_PLUGINS
  ? process.env.ALLOW_PLUGINS === '1'
  : process.env.SERVER_MODE !== '1';
