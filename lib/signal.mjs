// 「止める」と「時間切れ」をまとめた中断シグナル（Node 18 でも動くように自前で合成）
export function withTimeout(signal, ms) {
  const t = AbortSignal.timeout(ms);
  if (!signal) return t;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, t]);
  const c = new AbortController();
  const stop = (s) => () => c.abort(s.reason);
  if (signal.aborted) c.abort(signal.reason);
  signal.addEventListener('abort', stop(signal), { once: true });
  t.addEventListener('abort', stop(t), { once: true });
  return c.signal;
}
