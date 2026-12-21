// リクエストから、相手のIP・端末の名前・Cookie を取り出す小道具。
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

// リバースプロキシ（Caddy など）の後ろでは TRUST_PROXY=1 にすると、本当の相手のIPを使う
export function clientIp(req) {
  if (TRUST_PROXY) {
    // 右端 = 手前のプロキシが実際に見た相手。左側は相手が偽装できる
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (xff) return xff.slice(0, 64);
    const real = String(req.headers['x-real-ip'] || '').trim();
    if (real) return real.slice(0, 64);
  }
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
}

export function isHttps(req) {
  if (req.socket?.encrypted) return true;
  return TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

export function deviceLabel(ua) {
  const s = String(ua || '');
  if (!s) return '不明な端末';
  let os = 'その他';
  if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPod/i.test(s)) os = 'iPhone';
  else if (/iPad/i.test(s)) os = 'iPad';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'Mac';
  else if (/CrOS/i.test(s)) os = 'Chromebook';
  else if (/Linux/i.test(s)) os = 'Linux';
  else if (/curl|node|python|okhttp|axios/i.test(s)) os = 'プログラム';

  let br = '';
  if (/Edg\//.test(s)) br = 'Edge';
  else if (/OPR\//.test(s)) br = 'Opera';
  else if (/SamsungBrowser/.test(s)) br = 'Samsung Internet';
  else if (/Line\//.test(s)) br = 'LINE';
  else if (/Firefox\//.test(s)) br = 'Firefox';
  else if (/Chrome\//.test(s)) br = 'Chrome';
  else if (/Safari\//.test(s)) br = 'Safari';
  return br ? `${os}・${br}` : os;
}
