// 操作ログ: いつ・どこから・何をしたかを data/audit.jsonl に1行ずつ残す。
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { DATA } from '../paths.mjs';
import { appendLine, withLock } from '../lib/jsonfile.mjs';
import { clientIp, deviceLabel } from './device.mjs';

export const AUDIT_FILE = path.join(DATA, 'audit.jsonl');
const MAX_LINES = 5000;
let sinceTrim = 0;

// 画面に出す日本語の名前
export const EVENT_LABELS = {
  'auth.login': 'ログイン',
  'auth.login_fail': 'ログイン失敗',
  'auth.code_fail': '確認コード失敗',
  'auth.locked': 'ロックされた',
  'auth.logout': 'ログアウト',
  'auth.new_device': '新しい端末',
  'auth.backup_used': 'バックアップコード使用',
  'security.password': 'パスワード変更',
  'security.totp_on': '二段階認証オン',
  'security.totp_off': '二段階認証オフ',
  'security.backup_regen': 'バックアップコード作り直し',
  'security.session_revoke': '端末をログアウト',
  'security.trusted_remove': '記憶した端末を解除',
  'security.elevate': '操作の確認',
  'security.elevate_fail': '操作の確認失敗',
  'security.stepup': '確認の設定',
  'security.notify': '通知の設定',
  'security.ext_token': '拡張トークン',
  'tool.run': 'ツール実行',
  'tool.blocked': 'ツールを止めた',
  'tool.toggle': 'ツールのON/OFF',
  'feature.toggle': '機能のON/OFF',
  'plugin.save': 'プラグイン保存',
  'plugin.delete': 'プラグイン削除',
  'engine.change': '頭脳の切り替え',
  'screen.capture': '画面を取った',
  'settings.change': '設定の変更',
  'job.cancel': '作業を止めた',
  'notify.fail': '通知の失敗',
  'update.apply': 'アップデート',
  'update.fail': 'アップデート失敗',
  'update.rollback': '前の版に戻した',
  'backup.create': 'バックアップ保存',
};

export const categoryOf = (event) => String(event).split('.')[0];

export async function audit(event, { req, session, detail, ok = true } = {}) {
  const entry = {
    at: new Date().toISOString(),
    event,
    ok: !!ok,
    ip: req ? clientIp(req) : '',
    sid: session?.id || '',
    device: req ? deviceLabel(req.headers['user-agent']) : session?.label || '',
    detail: detail == null ? '' : String(detail).slice(0, 300),
  };
  try {
    await appendLine(AUDIT_FILE, entry);
    if (++sinceTrim >= 200) {
      sinceTrim = 0;
      await trim();
    }
  } catch {
    /* ログが書けなくても本体は止めない */
  }
  return entry;
}

function trim() {
  return withLock(AUDIT_FILE, async () => {
    try {
      const lines = (await readFile(AUDIT_FILE, 'utf8')).split('\n').filter(Boolean);
      if (lines.length > MAX_LINES) await writeFile(AUDIT_FILE, lines.slice(-MAX_LINES).join('\n') + '\n', 'utf8');
    } catch {
      /* まだ無い */
    }
  });
}

export async function readAudit({ limit = 100, category = '', since = '' } = {}) {
  let lines = [];
  try {
    lines = (await readFile(AUDIT_FILE, 'utf8')).split('\n').filter(Boolean);
  } catch {
    return [];
  }
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    let e;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (since && e.at <= since) break;
    if (category && categoryOf(e.event) !== category) continue;
    out.push({ ...e, label: EVENT_LABELS[e.event] || e.event });
  }
  return out;
}

export async function exportAudit() {
  try {
    return await readFile(AUDIT_FILE, 'utf8');
  } catch {
    return '';
  }
}
