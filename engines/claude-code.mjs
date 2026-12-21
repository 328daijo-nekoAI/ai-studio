// Claude Code CLI を頭脳にする（サブスクの範囲、APIキー不要）
import { spawn } from 'node:child_process';
import { writeFile, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const BIN = process.env.CLAUDE_BIN || 'claude';
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 180000);
const EXTRA_ARGS = (process.env.CLAUDE_EXTRA_ARGS || '').split(' ').filter(Boolean);

function run(args, cwd, signal, input) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('止めました'));
      return;
    }
    // ANTHROPIC_API_KEY が入っていると従量課金のAPIに切り替わるので、子プロセスには渡さない
    const env = { ...process.env };
    if (process.env.CLAUDE_ALLOW_API_KEY !== '1') {
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
    }
    const child = spawn(BIN, args, { cwd, env, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], signal });
    if (input != null) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`時間切れ（${Math.round(TIMEOUT_MS / 1000)}秒）`));
    }, TIMEOUT_MS);

    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      if (e.name === 'AbortError') reject(new Error('止めました'));
      else reject(new Error(`claude を起動できません（${e.message}）`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((err || out || `終了コード ${code}`).trim().slice(0, 1500)));
        return;
      }
      resolve(parse(out));
    });
  });
}

function parse(stdout) {
  const t = stdout.trim();
  if (!t) return '';
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t);
      if (typeof o.result === 'string') return o.result.trim();
      if (typeof o.text === 'string') return o.text.trim();
    } catch {
      /* JSONでなければそのまま */
    }
  }
  return t;
}

export default {
  id: 'claude-code',
  name: 'Claude Code',
  note: 'サブスクの範囲で動く。API課金なし',

  async available({ cwd }) {
    try {
      await run(['--version'], cwd);
      return { ok: true, detail: BIN };
    } catch (e) {
      return { ok: false, detail: e.message };
    }
  },

  async chat({ system, messages, cwd, signal }) {
    // 長い文を引数で渡すと OS の上限（E2BIG）に当たるので、質問は stdin、
    // システムプロンプトと履歴はファイルで渡す。履歴は合計 MAX_HISTORY 文字まで。
    const MAX_HISTORY = 20000;
    const history = messages.slice(0, -1);
    const last = String(messages[messages.length - 1]?.content ?? '');
    let used = 0;
    const kept = [];
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i];
      const line = `${m.role === 'user' ? 'ユーザー' : 'アシスタント'}: ${String(m.content).slice(0, 6000)}`;
      if (used + line.length > MAX_HISTORY) break;
      used += line.length;
      kept.unshift(line);
    }
    const systemBlock = kept.length ? `${system}\n\n## これまでの会話\n${kept.join('\n')}` : system;

    await mkdir(cwd, { recursive: true });
    const file = path.join(cwd, `.sys-${crypto.randomBytes(6).toString('hex')}.txt`);
    await writeFile(file, systemBlock, { encoding: 'utf8', mode: 0o600 });
    try {
      const args = ['-p', '--append-system-prompt-file', file, ...EXTRA_ARGS];
      return await run(args, cwd, signal, last || '(空)');
    } finally {
      await unlink(file).catch(() => {});
    }
  },
};
