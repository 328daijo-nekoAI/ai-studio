// PC操作ツール: 画面の取得、マウス、キーボード。
// すべて既定OFF。ONにしたときだけ、このPCの上で実行される。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { ROOT, SHOTS } from '../paths.mjs';

const pexec = promisify(execFile);

const OS =
  process.env.AI_STUDIO_OS ||
  (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux');

const run = async (cmd, args, opts = {}) => {
  const { stdout } = await pexec(cmd, args, {
    timeout: 25000,
    maxBuffer: 12 * 1024 * 1024,
    windowsHide: true,
    ...opts,
  });
  return stdout || '';
};

const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);

async function shotPath() {
  await mkdir(SHOTS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(SHOTS, `shot-${stamp}.png`);
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

// ---------- 画面 ----------

async function screenInfo() {
  if (OS === 'mac') {
    const out = await run('system_profiler', ['SPDisplaysDataType']);
    const lines = out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /Resolution|Display Type|Main Display|UI Looks like/i.test(l));
    return lines.length ? lines.join('\n') : 'ディスプレイ情報を読めませんでした';
  }
  if (OS === 'win') {
    const out = await ps(
      'Add-Type -AssemblyName System.Windows.Forms; ' +
        '[System.Windows.Forms.Screen]::AllScreens | ForEach-Object { ' +
        '"$($_.DeviceName) $($_.Bounds.Width)x$($_.Bounds.Height) primary=$($_.Primary)" }'
    );
    return out.trim() || 'ディスプレイ情報を読めませんでした';
  }
  try {
    const out = await run('xrandr', ['--query']);
    const lines = out
      .split('\n')
      .filter((l) => / connected/i.test(l))
      .map((l) => l.trim());
    return lines.length ? lines.join('\n') : 'ディスプレイ情報を読めませんでした';
  } catch {
    throw new Error('xrandr が見つかりません（Linux では X11 のツールが必要）');
  }
}

async function screenShot({ display } = {}) {
  const file = await shotPath();
  const n = Number(display);

  if (OS === 'mac') {
    const args = ['-x'];
    if (Number.isFinite(n) && n > 0) args.push('-D', String(Math.trunc(n)));
    args.push(file);
    await run('screencapture', args);
    return `画面を保存しました: ${rel(file)}`;
  }

  if (OS === 'win') {
    const idx = Number.isFinite(n) && n > 0 ? Math.trunc(n) - 1 : -1;
    const pick =
      idx >= 0
        ? `$b=[System.Windows.Forms.Screen]::AllScreens[${idx}].Bounds`
        : '$b=[System.Windows.Forms.SystemInformation]::VirtualScreen';
    const script =
      'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ' +
      `${pick}; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; ` +
      '$g=[Drawing.Graphics]::FromImage($bmp); ' +
      '$g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); ' +
      `$bmp.Save('${file.replace(/'/g, "''")}',[Drawing.Imaging.ImageFormat]::Png); ` +
      '$g.Dispose(); $bmp.Dispose()';
    await ps(script);
    return `画面を保存しました: ${rel(file)}`;
  }

  const tries = [
    ['grim', ['-o', file]],
    ['gnome-screenshot', ['-f', file]],
    ['import', ['-window', 'root', file]],
    ['scrot', ['-o', file]],
  ];
  const errors = [];
  for (const [cmd, args] of tries) {
    try {
      await run(cmd, args);
      return `画面を保存しました: ${rel(file)}`;
    } catch (err) {
      errors.push(`${cmd}: ${err?.code || err?.message || '失敗'}`);
    }
  }
  throw new Error(
    '画面を取るコマンドがありません。grim / gnome-screenshot / ImageMagick(import) / scrot のどれかを入れてください'
  );
}

// ---------- マウス ----------

function point({ x, y }) {
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error('x と y が必要です');
  return { px: Math.round(px), py: Math.round(py) };
}

async function mouse(args = {}) {
  const action = String(args.action || 'click');
  const { px, py } = point(args);

  if (OS === 'win') {
    const flags = { click: 0x0002, right: 0x0008, double: 0x0002 };
    const down = { click: 0x0002, right: 0x0008, double: 0x0002 }[action];
    const up = { click: 0x0004, right: 0x0010, double: 0x0004 }[action];
    const script =
      'Add-Type -Name U -Namespace W -MemberDefinition \'' +
      '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);' +
      '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, int e);\' ; ' +
      `[W.U]::SetCursorPos(${px},${py}); `;

    if (action === 'move') {
      await ps(script);
      return `マウスを ${px},${py} に移動しました`;
    }
    if (action === 'scroll') {
      const dy = Math.round(Number(args.dy) || -3);
      const amount = Math.abs(dy) * 120;
      const flag = dy < 0 ? 0x0800 : 0x0800;
      const sign = dy < 0 ? -amount : amount;
      await ps(
        script +
          `[W.U]::mouse_event(${flag},0,0,${sign},0);`
      );
      return `スクロールしました（${dy}）`;
    }
    if (!down || !up) throw new Error('action は move / click / double / right / scroll のどれか');
    await ps(
      script +
        `[W.U]::mouse_event(${down},0,0,0,0); [W.U]::mouse_event(${up},0,0,0,0);` +
        (action === 'double' ? ` [W.U]::mouse_event(${down},0,0,0,0); [W.U]::mouse_event(${up},0,0,0,0);` : '')
    );
    return `${action} しました（${px},${py}）`;
  }

  if (OS === 'mac') {
    const cliclick = {
      move: `m:${px},${py}`,
      click: `c:${px},${py}`,
      double: `dc:${px},${py}`,
      right: `rc:${px},${py}`,
    }[action];
    if (action === 'scroll') throw new Error('mac のスクロールは未対応です（cliclick の w: は座標依存）');
    if (!cliclick) throw new Error('action は move / click / double / right のどれか');
    try {
      await run('cliclick', [cliclick]);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error('mac のマウス操作には cliclick が必要です（brew install cliclick）');
      }
      throw err;
    }
    return `${action} しました（${px},${py}）`;
  }

  // Linux
  const xd = async (args2) => {
    try {
      await run('xdotool', args2);
    } catch (err) {
      if (err?.code === 'ENOENT') throw new Error('Linux の操作には xdotool が必要です（sudo apt install xdotool）');
      throw err;
    }
  };
  await xd(['mousemove', String(px), String(py)]);
  if (action === 'move') return `マウスを ${px},${py} に移動しました`;
  if (action === 'click') await xd(['click', '1']);
  else if (action === 'double') await xd(['click', '--repeat', '2', '1']);
  else if (action === 'right') await xd(['click', '3']);
  else if (action === 'scroll') {
    const dy = Math.round(Number(args.dy) || -3);
    const button = dy < 0 ? '4' : '5';
    for (let i = 0; i < Math.abs(dy); i++) await xd(['click', button]);
  } else throw new Error('action は move / click / double / right / scroll のどれか');
  return `${action} しました（${px},${py}）`;
}

// ---------- キーボード ----------

const MAC_KEYCODES = {
  enter: 36, return: 36, tab: 48, space: 49, delete: 51, escape: 53, esc: 53,
  left: 123, right: 124, down: 125, up: 126,
};

async function keyboard(args = {}) {
  const text = args.text == null ? '' : String(args.text);
  const keys = args.keys == null ? '' : String(args.keys).trim();
  if (!text && !keys) throw new Error('text か keys が必要です');

  if (OS === 'mac') {
    if (text) {
      const esc = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
      await run('osascript', ['-e', `tell application "System Events" to keystroke "${esc}"`]);
    }
    if (keys) {
      const parts = keys.split('+').map((s) => s.trim().toLowerCase());
      const key = parts.pop();
      const mods = parts
        .map((m) => ({ cmd: 'command down', command: 'command down', ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down' }[m]))
        .filter(Boolean);
      const using = mods.length ? ` using {${mods.join(', ')}}` : '';
      const code = MAC_KEYCODES[key];
      const script =
        code != null
          ? `tell application "System Events" to key code ${code}${using}`
          : `tell application "System Events" to keystroke "${String(key).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ')}"${using}`;
      await run('osascript', ['-e', script]);
    }
    return 'キーを送りました';
  }

  if (OS === 'win') {
    const map = { enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', space: ' ', delete: '{DELETE}', escape: '{ESC}', esc: '{ESC}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}' };
    const escSend = (s) => s.replace(/[+^%~()[\]{}]/g, (c) => `{${c}}`);
    const out = [];
    if (text) {
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const script =
        'Add-Type -AssemblyName System.Windows.Forms; ' +
        `$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); ` +
        '[Windows.Forms.Clipboard]::SetText($t); Start-Sleep -Milliseconds 80; ' +
        "[Windows.Forms.SendKeys]::SendWait('^v')";
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script]);
      out.push('文字を貼り付けました（クリップボードを使用）');
    }
    if (keys) {
      const parts = keys.split('+').map((s) => s.trim().toLowerCase());
      const key = parts.pop();
      const mods = parts.map((m) => ({ ctrl: '^', control: '^', alt: '%', shift: '+', cmd: '^' }[m]) || '').join('');
      const body = map[key] || escSend(key);
      const sendArg = `${mods}${body}`.replace(/'/g, "''");
      await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${sendArg}')`);
      out.push('キーを送りました');
    }
    return out.join(' / ');
  }

  // Linux
  if (text) {
    try {
      await run('xdotool', ['type', '--clearmodifiers', '--delay', '15', '--', text]);
    } catch (err) {
      if (err?.code === 'ENOENT') throw new Error('Linux の操作には xdotool が必要です（sudo apt install xdotool）');
      throw err;
    }
  }
  if (keys) {
    const map = { cmd: 'super', command: 'super', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', space: 'space', tab: 'Tab', up: 'Up', down: 'Down', left: 'Left', right: 'Right', delete: 'BackSpace' };
    const combo = keys
      .split('+')
      .map((s) => map[s.trim().toLowerCase()] || s.trim())
      .join('+');
    try {
      await run('xdotool', ['key', '--clearmodifiers', combo]);
    } catch (err) {
      if (err?.code === 'ENOENT') throw new Error('Linux の操作には xdotool が必要です（sudo apt install xdotool）');
      throw err;
    }
  }
  return 'キーを送りました';
}

// ---------- 公開 ----------

export const pcTools = [
  {
    id: 'screen',
    name: '画面を取る',
    description: 'いまのPC画面をPNGで保存する。display を指定するとその画面だけ（1始まり）。',
    params: { display: 'ディスプレイ番号（省略で全体）' },
    defaultEnabled: false,
    pc: true,
  },
  {
    id: 'screen_info',
    name: '画面の構成',
    description: 'ディスプレイの数と解像度を調べる。',
    params: {},
    defaultEnabled: false,
    pc: true,
  },
  {
    id: 'mouse',
    name: 'マウス操作',
    description: 'マウスを動かす・クリックする・スクロールする。',
    params: { action: 'move / click / double / right / scroll', x: 'X座標', y: 'Y座標', dy: 'スクロール量（負で下）' },
    defaultEnabled: false,
    pc: true,
  },
  {
    id: 'keyboard',
    name: 'キーボード操作',
    description: '文字を入力する、ショートカットキーを送る（例: ctrl+s）。',
    params: { text: '入力する文字', keys: 'ショートカット（例: ctrl+s）' },
    defaultEnabled: false,
    pc: true,
  },
];

export async function runPc(id, args) {
  if (id === 'screen') return screenShot(args || {});
  if (id === 'screen_info') return screenInfo();
  if (id === 'mouse') return mouse(args || {});
  if (id === 'keyboard') return keyboard(args || {});
  throw new Error('不明なPCツール: ' + id);
}
