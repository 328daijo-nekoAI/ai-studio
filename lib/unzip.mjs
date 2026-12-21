// 依存なしの小さな zip 読み取り（保存のみ / deflate のみ対応）。アップデート用。
import zlib from 'node:zlib';

const MAX_TOTAL = 60 * 1024 * 1024; // 展開後の合計の上限（zip爆弾よけ）

export function unzip(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  // 末尾の End of Central Directory を探す
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip ファイルではありません');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip の目次が壊れています');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue; // フォルダ
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('zip の中身が壊れています');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    total += usize;
    if (total > MAX_TOTAL) throw new Error('zip の中身が大きすぎます');
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) + 1024 });
    else throw new Error(`対応していない圧縮方式です（${method}）: ${name}`);
    if (data.length !== usize) throw new Error('zip の中身のサイズが合いません: ' + name);
    out.push({ name, data });
  }
  return out;
}

// "a/b/../c" のような危ない名前を弾いて、安全な相対パスにする
export function safeRelative(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..' || x.includes('\0') || /^[a-zA-Z]:$/.test(x))) return null;
  return parts.join('/');
}
