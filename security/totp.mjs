// 認証アプリ（Google Authenticator など）の6桁コード。RFC 6238（TOTP / SHA-1 / 30秒）。
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const PERIOD = 30;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const s = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of s) {
    const idx = ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('base32 ではない文字があります');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export const stepNow = (now = Date.now()) => Math.floor(now / 1000 / PERIOD);

export function codeAt(secret, step, digits = 6, algo = 'sha1') {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac(algo, key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// 一致したら、その時間枠（step）を返す。だめなら -1。
// lastStep 以前の枠は使えない（同じコードの使い回し防止）。前後1枠（±30秒）のズレは許す。
export function verifyCode(secret, code, { lastStep = -1, now = Date.now(), window = 1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const cur = stepNow(now);
  for (let d = -window; d <= window; d++) {
    const st = cur + d;
    if (st <= lastStep) continue;
    const expect = codeAt(secret, st);
    if (crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(c))) return st;
  }
  return -1;
}

export function otpauthUrl({ secret, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: String(PERIOD) });
  return `otpauth://totp/${label}?${q.toString()}`;
}
