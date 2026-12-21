// 作業（ジョブ）: 質問を順番待ちに入れて、決めた本数まで同時に動かす。途中で止められる。
// 画面は GET /api/jobs?wait=20&v=番号 で「何か変わるまで待つ」（1本の接続で全部の作業を見張る）。
import crypto from 'node:crypto';

const KEEP_MS = 2 * 3600e3;
const KEEP_MAX = 200;

export function createJobQueue({ runner, concurrency = 2, onFinish }) {
  let limit = clamp(concurrency);
  let seq = 0;
  let version = 0;
  const jobs = new Map(); // id -> job
  const order = []; // 受け付け順の id
  const waiters = new Set();

  function clamp(n) {
    const v = Math.round(Number(n) || 1);
    return Math.max(1, Math.min(4, v));
  }

  function bump() {
    version++;
    for (const w of waiters) w();
    waiters.clear();
  }

  function view(j) {
    const queued = order.filter((id) => jobs.get(id)?.status === 'queued');
    return {
      id: j.id,
      no: j.no,
      text: j.text,
      source: j.source,
      status: j.status,
      position: j.status === 'queued' ? queued.indexOf(j.id) + 1 : 0,
      createdAt: j.createdAt,
      startedAt: j.startedAt,
      endedAt: j.endedAt,
      reply: j.reply,
      engine: j.engine,
      used: j.used,
      error: j.error,
      blocked: j.blocked,
      progress: j.progress,
    };
  }

  const running = () => [...jobs.values()].filter((j) => j.status === 'running').length;

  function pump() {
    while (running() < limit) {
      const id = order.find((x) => jobs.get(x)?.status === 'queued');
      if (!id) break;
      start(jobs.get(id));
    }
  }

  function start(job) {
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.ctrl = new AbortController();
    bump();
    const setProgress = (p) => {
      job.progress = String(p || '').slice(0, 200);
      bump();
    };
    Promise.resolve()
      .then(() => runner(job, job.ctrl.signal, setProgress))
      .then(
        (r) => {
          if (job.status === 'canceled') return;
          job.status = 'done';
          job.reply = r?.reply ?? '';
          job.engine = r?.engine ?? '';
          job.used = r?.used ?? [];
          job.blocked = r?.blocked ?? [];
        },
        (err) => {
          if (job.status === 'canceled' || job.ctrl.signal.aborted) {
            job.status = 'canceled';
            return;
          }
          job.status = 'error';
          job.error = err?.message || String(err);
        }
      )
      .finally(() => {
        job.endedAt = job.endedAt || new Date().toISOString();
        job.progress = '';
        delete job.ctrl;
        bump();
        prune();
        pump();
        try {
          onFinish?.(job);
        } catch {
          /* 通知の失敗で止めない */
        }
      });
  }

  function prune() {
    const now = Date.now();
    const finished = order.filter((id) => {
      const j = jobs.get(id);
      return j && ['done', 'error', 'canceled'].includes(j.status);
    });
    for (const id of finished) {
      const j = jobs.get(id);
      if (now - Date.parse(j.endedAt || j.createdAt) > KEEP_MS || order.length > KEEP_MAX) {
        jobs.delete(id);
        order.splice(order.indexOf(id), 1);
      }
    }
  }

  return {
    submit({ text, source = 'web', session = null, meta = {} }) {
      const job = {
        id: crypto.randomBytes(6).toString('hex'),
        no: ++seq,
        text: String(text),
        source,
        sessionId: session?.id || '',
        meta,
        status: 'queued',
        createdAt: new Date().toISOString(),
        startedAt: '',
        endedAt: '',
        reply: '',
        engine: '',
        used: [],
        error: '',
        blocked: [],
        progress: '',
      };
      jobs.set(job.id, job);
      order.push(job.id);
      bump();
      pump();
      return view(job);
    },

    cancel(id) {
      const j = jobs.get(id);
      if (!j) return false;
      if (j.status === 'queued') {
        j.status = 'canceled';
        j.endedAt = new Date().toISOString();
        bump();
        return true;
      }
      if (j.status === 'running') {
        j.status = 'canceled';
        j.endedAt = new Date().toISOString();
        j.ctrl?.abort(new Error('止めました'));
        bump();
        return true;
      }
      return false;
    },

    get(id) {
      const j = jobs.get(id) || [...jobs.values()].find((x) => String(x.no) === String(id));
      return j ? view(j) : null;
    },

    raw(id) {
      return jobs.get(id) || null;
    },

    list({ limit: n = 50 } = {}) {
      return order
        .slice(-n)
        .map((id) => jobs.get(id))
        .filter(Boolean)
        .map(view)
        .reverse();
    },

    // 何か変わるか、ms が過ぎるまで待つ
    wait(sinceVersion, ms) {
      if (Number(sinceVersion) !== version) return Promise.resolve(version);
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(t);
          resolve(version);
        };
        const t = setTimeout(() => {
          waiters.delete(done);
          resolve(version);
        }, ms);
        waiters.add(done);
      });
    },

    get version() {
      return version;
    },

    stats() {
      const all = [...jobs.values()];
      return {
        limit,
        running: all.filter((j) => j.status === 'running').length,
        queued: all.filter((j) => j.status === 'queued').length,
      };
    },

    setConcurrency(n) {
      limit = clamp(n);
      bump();
      pump();
      return limit;
    },
  };
}

// 待ち時間つきで、作業が終わるまで待つ（/api/chat の互換用・LINE用）
export async function waitFor(queue, id, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const j = queue.get(id);
    if (!j) return null;
    if (['done', 'error', 'canceled'].includes(j.status)) return j;
    const left = end - Date.now();
    if (left <= 0) return j;
    await queue.wait(queue.version, Math.min(left, 20000));
  }
}
