'use strict';
/* AIスタジオ 画面。フレームワークなし。サーバーや利用者の文字は textContent だけで表示する（innerHTML は使わない）。 */

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function fmtTime(iso, withSec) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: withSec ? '2-digit' : undefined,
    hour12: false,
  });
}
function fmtDay(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' });
}

/* ---------- 小さなお知らせ ---------- */

let toastTimer = null;
function toast(msg, kind) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (kind ? ' ' + kind : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), kind === 'err' ? 6000 : 4500);
}
const showError = (msg) => msg && toast(String(msg), 'err');
const failWith = (err) => {
  if (err && err.cancelled) return;
  showError(err?.message || String(err));
};

/* ---------- 通信（確認が必要なら🔒の画面を出して、やり直す） ---------- */

async function api(path, options, retried) {
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error('サーバーにつながりません');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) {
    location.href = '/login';
    throw Object.assign(new Error('ログインが必要です'), { cancelled: true });
  }
  if (res.status === 403 && data.needElevate && !retried) {
    const ok = await askElevate();
    if (ok) return api(path, options, true);
    throw Object.assign(new Error('確認をやめました'), { cancelled: true });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data, status: res.status });
  return data;
}

const post = (path, body) =>
  api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
const del = (path) => api(path, { method: 'DELETE' });

/* ---------- 入力のモーダル ---------- */

let modalBusy = false;
function askInput(opts) {
  return new Promise((resolve) => {
    if (modalBusy) return resolve(null);
    modalBusy = true;
    const modal = $('modal');
    const input = $('modalInput');
    const msg = $('modalMsg');
    const ok = $('modalOk');
    const extra = $('modalExtra');
    const cancel = $('modalCancel');
    const returnTo = document.activeElement;

    $('modalTitle').textContent = opts.title || '';
    $('modalHelp').textContent = opts.help || '';
    $('modalHelp').hidden = !opts.help;
    msg.textContent = '';
    ok.textContent = opts.okText || 'OK';
    ok.disabled = false;
    cancel.textContent = opts.cancelText || 'やめる';
    cancel.hidden = opts.noCancel === true;

    if (opts.input) {
      input.hidden = false;
      input.type = opts.input.type || 'text';
      input.value = opts.input.value || '';
      input.placeholder = opts.input.placeholder || '';
      input.maxLength = opts.input.maxlength || 200;
      input.setAttribute('inputmode', opts.input.inputmode || 'text');
      input.setAttribute('autocomplete', opts.input.autocomplete || 'off');
      input.setAttribute('aria-label', opts.title || '入力');
    } else {
      input.hidden = true;
      input.value = '';
    }
    if (opts.extra) {
      extra.hidden = false;
      extra.textContent = opts.extra.text;
    } else {
      extra.hidden = true;
    }

    const finish = (value) => {
      modal.hidden = true;
      modalBusy = false;
      modal.removeEventListener('keydown', onKey);
      $('modalBox').onsubmit = null;
      cancel.onclick = null;
      extra.onclick = null;
      modal.onclick = null;
      input.value = '';
      try {
        returnTo?.focus?.();
      } catch {
        /* 無視 */
      }
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(null);
    };
    modal.addEventListener('keydown', onKey);
    cancel.onclick = () => finish(null);
    modal.onclick = (e) => {
      if (e.target === modal && !opts.noCancel) finish(null);
    };
    extra.onclick = async () => {
      extra.disabled = true;
      try {
        await opts.extra.run();
        finish({ extra: true });
      } catch (err) {
        msg.textContent = err.message;
        extra.disabled = false;
      }
    };
    $('modalBox').onsubmit = async (e) => {
      e.preventDefault();
      const value = opts.input ? input.value.trim() : '';
      if (opts.input && !value && !opts.allowEmpty) {
        msg.textContent = '入力してください';
        input.focus();
        return;
      }
      ok.disabled = true;
      msg.textContent = '';
      try {
        const result = opts.submit ? await opts.submit(value) : value;
        finish({ value: result });
      } catch (err) {
        if (err.cancelled) return finish(null);
        msg.textContent = err.message || '失敗しました';
        ok.disabled = false;
        if (opts.input) {
          input.select();
          input.focus();
        }
      }
    };
    modal.hidden = false;
    (opts.input ? input : ok).focus();
  });
}

/* ---------- 状態 ---------- */

let state = { appName: 'AIスタジオ', engine: '', engines: [], features: [], tools: [], pluginErrors: [], auth: false };
let sec = null; // /api/security/status
let elevatedUntil = 0;

async function loadState() {
  state = await api('/api/state');
  const name = state.appName || 'AIスタジオ';
  document.title = unseen ? `(${unseen}) ${name}` : name;
  $('brandName').textContent = name;
  renderEngines();
  refreshMeta();
  renderItems(state.features, $('featureList'), false);
  renderItems(state.tools, $('toolList'), true);
  if (state.parallel) $('parallel').value = String(state.parallel);
  $('logoutBtn').hidden = !state.auth;
  updateLock();
}

/* ---------- 頭脳 ---------- */

function engineName(id) {
  if (id === 'auto') return '自動応答';
  if (id === 'replay') return '学習した手順';
  const e = state.engines.find((x) => x.id === id);
  return e ? e.name : id || '';
}

function renderEngines() {
  const sel = $('engine');
  sel.replaceChildren();
  for (const e of state.engines) sel.append(h('option', { value: e.id, text: e.name + (e.ok ? '' : '（未接続）') }));
  sel.value = state.engine;
  sel.onchange = async () => {
    try {
      await post('/api/engine', { id: sel.value });
      await loadState();
    } catch (err) {
      failWith(err);
      sel.value = state.engine;
    }
  };

  const current = state.engines.find((e) => e.id === state.engine);
  $('engineName').textContent = current ? current.name : state.appName || 'AIスタジオ';
  $('engineDot').className = 'dot ' + (current && current.ok ? 'ok' : 'ng');

  const list = $('engineList');
  list.replaceChildren();
  for (const e of state.engines) {
    list.append(
      h(
        'div',
        { class: 'engine-item' },
        h('span', { class: 'dot ' + (e.ok ? 'ok' : 'ng') }),
        h('div', null, h('span', { class: 'name', text: e.name }), h('span', { class: 'note', text: e.ok ? e.note || '' : e.detail || '未接続' }))
      )
    );
  }
}

/* ---------- 機能 / ツール ---------- */

function renderItems(items, wrap, isTool) {
  wrap.replaceChildren();
  for (const item of items) {
    const input = h('input', { type: 'checkbox', checked: !!item.enabled, 'aria-label': item.name + ' のON/OFF' });
    const card = h('div', { class: 'feature' });
    input.onchange = async () => {
      const want = input.checked;
      try {
        await post('/api/features/' + encodeURIComponent(item.id), { enabled: want });
        item.enabled = want;
        card.querySelectorAll('select.field').forEach((s) => (s.disabled = !want));
      } catch (err) {
        input.checked = !want;
        failWith(err);
      }
    };
    const head = h(
      'div',
      { class: 'feature-head' },
      h('span', { class: 'feature-name' }, item.name + (item.plugin ? '（自作）' : ''), item.danger ? h('span', { class: 'badge', text: '⚠要確認' }) : null),
      h('label', { class: 'switch' }, input, h('span'))
    );
    let desc = item.description || '';
    if (isTool && item.params?.length) desc += `（引数: ${item.params.join(', ')}）`;
    card.append(head, h('p', { class: 'feature-desc', text: desc }));

    for (const cfg of item.config || []) {
      if (cfg.type !== 'select') continue;
      const sel = h('select', { class: 'field' });
      for (const o of cfg.options || []) sel.append(h('option', { value: o.value, text: o.label }));
      sel.value = item.values?.[cfg.key] ?? cfg.default;
      sel.disabled = !item.enabled;
      sel.onchange = async () => {
        try {
          await post('/api/features/' + encodeURIComponent(item.id), { values: { [cfg.key]: sel.value } });
        } catch (err) {
          failWith(err);
        }
      };
      card.append(sel);
    }
    wrap.append(card);
  }
}

/* ---------- プラグイン ---------- */

const TEMPLATE = `export default {
  id: 'my-tool',
  name: 'マイツール',
  description: '何をするか（AIが読む説明）',
  params: { text: '入力テキスト' },
  defaultEnabled: false,

  // AIから呼ばれる本体。文字列を返す。
  async run(args, ctx) {
    const t = String(args.text || '');
    return '受け取った: ' + t;
  },
};
`;

async function loadPlugins() {
  const d = await api('/api/plugins');
  const allowed = d.allowed !== false;
  $('pluginOff').hidden = allowed;
  $('pluginTools').hidden = !allowed;
  const list = $('pluginList');
  list.replaceChildren();
  const pend = $('pluginPending');
  pend.replaceChildren();

  if (allowed) {
    for (const p of d.items || []) {
      list.append(
        h(
          'div',
          { class: 'plugin-item' },
          h('span', { class: 'name', text: p.id }),
          h('button', { text: '編集', onclick: () => openEditor(p.id, p.code) }),
          h('button', {
            class: 'del',
            text: '削除',
            onclick: async () => {
              if (!confirm(`プラグイン「${p.id}」を削除しますか？`)) return;
              try {
                await del('/api/plugins/' + encodeURIComponent(p.id));
                await loadPlugins();
                await loadState();
              } catch (err) {
                failWith(err);
              }
            },
          })
        )
      );
    }
    if ((d.pending || []).length) {
      pend.append(h('div', { class: 'sub-title', text: '承認待ち' }));
      for (const p of d.pending) {
        pend.append(
          h(
            'div',
            { class: 'pending-item' },
            h('div', { class: 'feature-name', text: p.id }),
            h('p', { class: 'hint', text: 'AIが作ったコードです。中身を読んでから承認してください（サーバーで実行されます）。' }),
            h('pre', { class: 'pre-code', text: p.code }),
            h(
              'div',
              { class: 'row', style: 'margin-top:8px' },
              h('button', {
                class: 'btn primary',
                text: '承認',
                onclick: async () => {
                  try {
                    await post('/api/plugins/pending/' + encodeURIComponent(p.id) + '/approve');
                    toast('承認しました', 'ok');
                    await loadPlugins();
                    await loadState();
                  } catch (err) {
                    failWith(err);
                  }
                },
              }),
              h('button', {
                class: 'btn ghost danger',
                text: '却下',
                onclick: async () => {
                  try {
                    await del('/api/plugins/pending/' + encodeURIComponent(p.id));
                    await loadPlugins();
                  } catch (err) {
                    failWith(err);
                  }
                },
              })
            )
          )
        );
      }
    }
  }

  const err = $('pluginErrors');
  err.replaceChildren();
  for (const e of d.errors || state.pluginErrors || []) err.append(h('div', { text: `${e.file}: ${e.error}` }));
}

function openEditor(id, code) {
  $('pluginId').value = id || '';
  $('pluginId').readOnly = !!id;
  $('pluginCode').value = code || TEMPLATE;
  $('pluginEditor').hidden = false;
  $('pluginCode').focus();
}
$('pluginNew').onclick = () => openEditor(null, TEMPLATE);
$('pluginCancel').onclick = () => {
  $('pluginEditor').hidden = true;
};
$('pluginSave').onclick = async () => {
  const id = $('pluginId').value.trim();
  const code = $('pluginCode').value;
  try {
    await post('/api/plugins', { id, code });
    $('pluginEditor').hidden = true;
    toast('保存しました', 'ok');
    await loadPlugins();
    await loadState();
  } catch (err) {
    failWith(err);
  }
};

/* ---------- 画面・拡張 ---------- */

async function loadScreens() {
  const [d, ext] = await Promise.all([api('/api/screens'), api('/api/ext/status', { headers: { 'x-ai-studio': '1' } }).catch(() => ({}))]);
  const latest = d.items[0];
  const img = $('shotImg');
  if (latest) {
    img.src = '/api/screens/file?name=' + encodeURIComponent(latest.name) + '&t=' + Date.now();
    img.style.display = 'block';
    $('shotInfo').textContent = `${fmtTime(latest.at, true)} の画面（${Math.max(1, Math.round(latest.size / 1024))}KB）`;
  } else {
    img.style.display = 'none';
    $('shotInfo').textContent = 'まだ画面がありません';
  }
  $('seeScreen').checked = !!d.seeScreen;
  if (state.serverMode) {
    $('shotTake').disabled = true;
    $('shotTake').textContent = 'サーバーでは使えません';
  }
  $('extStatus').textContent = ext.connected ? 'Chrome拡張: 接続中' : 'Chrome拡張: 未接続';
}
$('shotTake').onclick = async () => {
  try {
    await post('/api/screens/capture', {});
    await loadScreens();
  } catch (err) {
    failWith(err);
  }
};
$('seeScreen').onchange = async () => {
  try {
    await post('/api/settings', { seeScreen: $('seeScreen').checked });
  } catch (err) {
    $('seeScreen').checked = !$('seeScreen').checked;
    failWith(err);
  }
};

/* ---------- 学習 ---------- */

async function loadLearn() {
  const d = await api('/api/learn');
  $('learnStats').textContent = `手順 ${d.procedures.length}件 / 記録 ${d.records}件`;
  $('learnReplay').checked = !!d.replay;
  $('learnClear').disabled = !d.procedures.length && !d.records;
  const ul = $('learnList');
  ul.replaceChildren();
  for (const p of d.procedures.slice(0, 20)) {
    const text = p.text.length > 22 ? p.text.slice(0, 22) + '…' : p.text;
    ul.append(
      h(
        'li',
        null,
        h('span', { class: 'body', text: `「${text}」→ ${p.tools.join(' → ')}（${p.count}回）` }),
        h('button', {
          text: '×',
          title: '消す',
          'aria-label': 'この手順を消す',
          onclick: async () => {
            try {
              await del('/api/learn/' + encodeURIComponent(p.id));
              await loadLearn();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}
$('learnReplay').onchange = async () => {
  try {
    await post('/api/learn', { replay: $('learnReplay').checked });
  } catch (err) {
    $('learnReplay').checked = !$('learnReplay').checked;
    failWith(err);
  }
};
$('learnClear').onclick = async () => {
  if (!confirm('学習した手順と記録を、全部消します。元に戻せません。よろしいですか？')) return;
  try {
    await del('/api/learn');
    toast('学習データを消しました', 'ok');
    await loadLearn();
  } catch (err) {
    failWith(err);
  }
};

/* ---------- 記憶・返答ルール・ノート ---------- */

function emptyLi(text) {
  return h('li', { style: 'color:var(--muted)' }, text);
}

async function loadMemos() {
  const memos = await api('/api/memos');
  const list = $('memoList');
  list.replaceChildren();
  if (!memos.length) list.append(emptyLi('まだありません'));
  for (const m of memos.slice().reverse()) {
    list.append(
      h(
        'li',
        null,
        h('span', { class: 'body' }, h('span', { class: 'tag', text: m.kind + (m.subject ? ' ' + m.subject : '') }), m.one_line),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/memos/' + encodeURIComponent(m.id));
              loadMemos();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}

async function loadRules() {
  const rules = await api('/api/rules');
  const list = $('ruleList');
  list.replaceChildren();
  if (!rules.length) list.append(emptyLi('まだありません'));
  for (const r of rules.slice().reverse()) {
    list.append(
      h(
        'li',
        null,
        h('span', { class: 'body', text: (r.situation ? r.situation + ' → ' : '') + r.rule }),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/rules/' + encodeURIComponent(r.id));
              loadRules();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}

async function loadNotes() {
  const notes = await api('/api/notes');
  const list = $('noteList');
  list.replaceChildren();
  if (!notes.length) list.append(emptyLi('まだありません'));
  for (const n of notes) {
    list.append(
      h(
        'li',
        null,
        h('span', { class: 'body' }, h('span', { class: 'tag', text: fmtTime(n.at) }), n.text),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/notes?at=' + encodeURIComponent(n.at));
              loadNotes();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}

$('memoAdd').onclick = async () => {
  const one_line = $('memoLine').value.trim();
  if (!one_line) return;
  try {
    await post('/api/memos', { kind: $('memoKind').value, subject: $('memoSubject').value.trim(), one_line });
    $('memoLine').value = '';
    loadMemos();
  } catch (err) {
    failWith(err);
  }
};
$('ruleAdd').onclick = async () => {
  const rule = $('ruleBody').value.trim();
  if (!rule) return;
  try {
    await post('/api/rules', { situation: $('ruleSituation').value.trim(), rule });
    $('ruleBody').value = '';
    loadRules();
  } catch (err) {
    failWith(err);
  }
};

/* ---------- 用語集 ---------- */

async function loadGlossary() {
  const items = await api('/api/glossary');
  const ul = $('glList');
  ul.replaceChildren();
  if (!items.length) ul.append(emptyLi('まだありません'));
  for (const g of items) {
    ul.append(
      h(
        'li',
        null,
        h('span', { class: 'body' }, h('b', { text: g.term }), '：' + g.meaning, h('span', { class: 'tag', style: 'display:block;margin-top:2px;text-transform:none', text: g.source || '' })),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/glossary/' + encodeURIComponent(g.id));
              loadGlossary();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}
$('glAdd').onclick = async () => {
  const term = $('glTerm').value.trim();
  const meaning = $('glMeaning').value.trim();
  if (!term || !meaning) return toast('言葉と意味の両方を入れてください', 'err');
  try {
    await post('/api/glossary', { term, meaning });
    $('glTerm').value = '';
    $('glMeaning').value = '';
    $('glResult').textContent = '';
    loadGlossary();
  } catch (err) {
    failWith(err);
  }
};
$('glLookup').onclick = async () => {
  const term = $('glTerm').value.trim();
  if (!term) return toast('調べる言葉を入れてください', 'err');
  const btn = $('glLookup');
  btn.disabled = true;
  $('glResult').textContent = '調べています…';
  try {
    const r = await post('/api/glossary/lookup', { term });
    $('glResult').textContent = `${r.term}：${r.meaning}${r.cached ? '（用語集にありました）' : '（用語集に入れました）'}`;
    $('glTerm').value = '';
    loadGlossary();
  } catch (err) {
    $('glResult').textContent = err.message || '見つかりませんでした';
  } finally {
    btn.disabled = false;
  }
};

/* ---------- 自動応答 ---------- */

const MATCH_LABEL = { exact: 'ぴったり', contains: '含む', start: '始まる', regex: '正規表現' };

async function loadAutoReplies() {
  const items = await api('/api/autoreplies');
  const ul = $('arList');
  ul.replaceChildren();
  if (!items.length) ul.append(emptyLi('まだありません'));
  for (const r of items) {
    const sw = h('input', { type: 'checkbox', checked: r.enabled !== false, 'aria-label': 'ON/OFF' });
    sw.onchange = async () => {
      try {
        await post('/api/autoreplies/' + encodeURIComponent(r.id), { enabled: sw.checked });
      } catch (err) {
        sw.checked = !sw.checked;
        failWith(err);
      }
    };
    ul.append(
      h(
        'li',
        { class: 'ar-item' },
        h(
          'span',
          { class: 'body' },
          h('span', { class: 'tag', style: 'text-transform:none', text: MATCH_LABEL[r.match] || r.match }),
          h('span', { class: 'pat', text: r.pattern }),
          ' → ' + r.reply,
          h('span', { class: 'tag', style: 'display:block;text-transform:none', text: `${r.hits || 0}回使われました` })
        ),
        h('label', { class: 'switch' }, sw, h('span')),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/autoreplies/' + encodeURIComponent(r.id));
              loadAutoReplies();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}
$('arAdd').onclick = async () => {
  const pattern = $('arPattern').value.trim();
  const reply = $('arReply').value.trim();
  if (!pattern || !reply) return toast('「来た言葉」と「返す言葉」の両方を入れてください', 'err');
  try {
    await post('/api/autoreplies', { match: $('arMatch').value, pattern, reply });
    $('arPattern').value = '';
    $('arReply').value = '';
    loadAutoReplies();
  } catch (err) {
    failWith(err);
  }
};

/* ---------- テンプレート ---------- */

let templates = [];

async function loadTemplates() {
  templates = await api('/api/templates');
  renderTemplateChips();
  renderTemplateList();
}

function renderTemplateChips() {
  const box = $('tplChips');
  box.replaceChildren();
  const pinned = templates.filter((t) => t.pinned);
  box.hidden = !pinned.length;
  for (const t of pinned) {
    box.append(
      h('button', {
        type: 'button',
        class: 'chip',
        text: t.title,
        title: t.text,
        onclick: () => {
          const cur = $('input').value;
          $('input').value = cur.trim() ? cur.replace(/\s+$/, '') + '\n' + t.text : t.text;
          autoGrow();
          $('input').focus();
          post('/api/templates/' + encodeURIComponent(t.id), { used: true }).catch(() => {});
        },
      })
    );
  }
}

function renderTemplateList() {
  const ul = $('tpList');
  ul.replaceChildren();
  if (!templates.length) ul.append(emptyLi('まだありません'));
  for (const t of templates.slice().reverse()) {
    ul.append(
      h(
        'li',
        null,
        h(
          'span',
          { class: 'body' },
          h('b', { text: t.title }),
          h('span', { style: 'display:block;color:var(--muted)', text: t.text.length > 80 ? t.text.slice(0, 80) + '…' : t.text }),
          h('span', { class: 'tag', style: 'text-transform:none', text: `${t.uses || 0}回使いました` })
        ),
        h('button', {
          text: t.pinned ? '★' : '☆',
          title: t.pinned ? '入力欄の上から外す' : '入力欄の上に出す',
          'aria-label': t.pinned ? '入力欄の上から外す' : '入力欄の上に出す',
          style: t.pinned ? 'color:var(--warn)' : '',
          onclick: async () => {
            try {
              await post('/api/templates/' + encodeURIComponent(t.id), { pinned: !t.pinned });
              loadTemplates();
            } catch (err) {
              failWith(err);
            }
          },
        }),
        h('button', {
          text: '×',
          title: '削除',
          'aria-label': '削除',
          onclick: async () => {
            try {
              await del('/api/templates/' + encodeURIComponent(t.id));
              loadTemplates();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}

$('tpAdd').onclick = async () => {
  const text = $('tpText').value.trim();
  if (!text) return toast('本文を入れてください', 'err');
  try {
    await post('/api/templates', { title: $('tpTitle').value.trim(), text, pinned: true });
    $('tpTitle').value = '';
    $('tpText').value = '';
    loadTemplates();
  } catch (err) {
    failWith(err);
  }
};

$('tplSave').onclick = async () => {
  const text = $('input').value.trim();
  if (!text) return toast('入力欄が空です。保存したい文を書いてから★を押してください', 'err');
  const r = await askInput({
    title: 'テンプレートに保存',
    help: 'この題名で、入力欄の上に並びます。',
    input: { value: text.replace(/\s+/g, ' ').slice(0, 16), maxlength: 40, placeholder: '題名' },
    okText: '保存',
    submit: (title) => post('/api/templates', { title, text, pinned: true }),
  });
  if (r) {
    toast('テンプレートに保存しました', 'ok');
    loadTemplates();
  }
};

/* ---------- 🔒 確認（step-up） ---------- */

function secondsLeft() {
  return Math.max(0, Math.ceil((elevatedUntil - Date.now()) / 1000));
}
function leftText(s) {
  return s >= 60 ? `あと${Math.ceil(s / 60)}分` : `あと${s}秒`;
}

function updateLock() {
  const b = $('lockBtn');
  const stepOn = sec ? !!sec.stepUp?.enabled : !!state.stepUp;
  const show = !!state.auth && stepOn;
  b.hidden = !show;
  if (!show) return;
  const s = secondsLeft();
  b.replaceChildren();
  if (s > 0) {
    b.classList.add('on');
    b.append('🔓 ', h('span', { class: 'lock-long', text: '確認済み ' }), leftText(s));
  } else {
    b.classList.remove('on');
    b.append('🔒 確認する');
  }
}
setInterval(() => {
  if (elevatedUntil) {
    if (secondsLeft() === 0) elevatedUntil = 0;
    updateLock();
  }
}, 1000);

let elevPromise = null;
function askElevate() {
  if (elevPromise) return elevPromise;
  elevPromise = (async () => {
    let totp = !!state.totp;
    try {
      const s = await api('/api/security/status');
      applySecurity(s);
      totp = !!s.totp;
    } catch {
      /* 前の値で続ける */
    }
    const r = await askInput({
      title: '🔒 確認します',
      help: totp ? '認証アプリの6桁のコード（またはバックアップコード）を入れてください。' : 'ログインのパスワードをもう一度入れてください。',
      input: totp
        ? { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: 12 }
        : { type: 'password', autocomplete: 'current-password', placeholder: 'パスワード' },
      okText: '確認する',
      submit: (v) => api('/api/security/elevate', jsonInit(totp ? { code: v } : { password: v })),
    });
    if (r) {
      elevatedUntil = r.value.until || 0;
      updateLock();
      toast('確認しました。しばらくは危ない操作もできます', 'ok');
      return true;
    }
    return false;
  })().finally(() => (elevPromise = null));
  return elevPromise;
}
const jsonInit = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

$('lockBtn').onclick = async () => {
  if (secondsLeft() > 0) {
    await askInput({
      title: '🔓 確認済みです',
      help: `${leftText(secondsLeft())}は、危ない操作ができます。`,
      okText: '閉じる',
      noCancel: true,
      extra: {
        text: '確認をやめる',
        run: async () => {
          await post('/api/security/elevate/drop');
          elevatedUntil = 0;
          updateLock();
          toast('確認をやめました');
        },
      },
    });
    return;
  }
  askElevate();
};

// 危ない操作の前に、先に確認を済ませる（コードの使い回し防止に引っかからないように）
async function ensureElevated() {
  const need = (sec ? sec.stepUp?.enabled : state.stepUp) && secondsLeft() === 0;
  if (!need) return true;
  return askElevate();
}

/* ---------- セキュリティ ---------- */

let totpSetup = null; // {secret, svg}
let shownCodes = null; // バックアップコード（一度だけ）
let shownToken = ''; // 拡張用トークン（一度だけ）
let sessions = [];

function applySecurity(s) {
  sec = s;
  elevatedUntil = s.elevatedUntil || 0;
  updateLock();
  renderBanners();
}

async function loadSecurity() {
  try {
    applySecurity(await api('/api/security/status'));
  } catch (err) {
    failWith(err);
  }
  try {
    if (state.auth) sessions = await api('/api/security/sessions');
  } catch {
    sessions = [];
  }
  renderSecurity();
}

function renderBanners() {
  const box = $('banners');
  box.replaceChildren();
  if (!sec) return;
  const n = sec.notice;
  if (n) {
    box.append(
      h(
        'div',
        { class: 'banner info' },
        h('span', { class: 'msg-text', text: `前回のログインのあと、ログイン失敗 ${n.fails || 0}回 / ロック ${n.locks || 0}回 / 新しい端末 ${n.newDevices || 0}台` }),
        h('button', {
          class: 'btn',
          text: '閉じる',
          onclick: async () => {
            try {
              await post('/api/security/notice/dismiss');
              sec.notice = null;
              renderBanners();
              renderSecurity();
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
  if (sec.passwordWeak || sec.auth === false) {
    box.append(
      h(
        'div',
        { class: 'banner' },
        h('span', { class: 'msg-text', text: sec.auth === false ? 'パスワードが設定されていません。インターネットにつなぐ前に、必ず設定してください。' : 'パスワードが弱いです。長めのものに変えてください。' }),
        h('button', {
          class: 'btn',
          text: '設定する',
          onclick: () => {
            $('card-security').open = true;
            openSidebar();
            $('card-security').scrollIntoView({ block: 'start' });
          },
        })
      )
    );
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { value: text, style: 'position:fixed;left:-9999px;top:0' });
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function runAction(btn, fn) {
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    failWith(err);
  } finally {
    btn.disabled = false;
  }
}

function secBlock(title, ...kids) {
  return h('div', { class: 'sec-block' }, title ? h('div', { class: 'sub-title', text: title }) : null, ...kids);
}

/* --- パスワード --- */
function passwordBlock() {
  const none = sec.passwordSource === 'none';
  const cur = h('input', { class: 'field', type: 'password', placeholder: '今のパスワード', autocomplete: 'current-password', 'aria-label': '今のパスワード' });
  const next = h('input', { class: 'field', type: 'password', placeholder: '新しいパスワード（8文字以上）', autocomplete: 'new-password', 'aria-label': '新しいパスワード' });
  const btn = h('button', { class: 'btn primary', text: none ? '設定する' : '変更する' });
  btn.onclick = () =>
    runAction(btn, async () => {
      if (next.value.length < 8) return toast('8文字以上にしてください', 'err');
      await post('/api/security/password', { current: none ? '' : cur.value, next: next.value });
      toast(none ? 'パスワードを設定しました。これからはログインが必要です' : 'パスワードを変えました', 'ok');
      await loadState();
      await loadSecurity();
    });
  return secBlock(
    'パスワード',
    none ? h('p', { class: 'warn-text', text: 'パスワード未設定' }) : h('p', { class: 'ok-text', text: '設定済み' + (sec.passwordSource === 'env' ? '（サーバーの設定で決まっています）' : '') }),
    sec.passwordWeak ? h('p', { class: 'warn-text', text: '⚠ このパスワードは弱いです。変えてください。' }) : null,
    h('div', { class: 'stack' }, none ? null : cur, next, btn),
    h('p', { class: 'hint', text: none ? '設定すると、ログインが必要になります。' : '変えると、この端末以外はログアウトされます。' })
  );
}

/* --- 二段階認証 --- */
function codesBox() {
  const codes = shownCodes;
  const text = codes.join('\n') + '\n';
  return h(
    'div',
    { class: 'codes-box', id: 'codesBox' },
    h('p', { class: 'danger-text', text: 'バックアップコード（1回ずつ使えます）' }),
    h('p', { class: 'danger-text', text: 'この画面を閉じると二度と見られません。' }),
    h('div', { class: 'codes' }, codes.map((c) => h('span', { text: c }))),
    h(
      'div',
      { class: 'row' },
      h('button', {
        class: 'btn',
        text: 'コピー',
        onclick: async () => toast((await copyText(text)) ? 'コピーしました' : 'コピーできませんでした。長押しで選んでください', 'ok'),
      }),
      h('button', {
        class: 'btn',
        text: 'ダウンロード(.txt)',
        onclick: () => downloadText('backup-codes.txt', `${state.appName || 'AIスタジオ'} バックアップコード\n\n${text}`),
      }),
      h('button', {
        class: 'btn primary',
        text: '保存しました（閉じる）',
        onclick: () => {
          shownCodes = null;
          renderSecurity();
        },
      })
    )
  );
}

function totpBlock() {
  if (!sec.totp) {
    if (totpSetup) {
      const code = h('input', { class: 'field', inputmode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, placeholder: '6桁のコード', 'aria-label': '6桁のコード' });
      const ok = h('button', { class: 'btn primary', text: '有効にする' });
      ok.onclick = () =>
        runAction(ok, async () => {
          const d = await post('/api/security/totp/confirm', { code: code.value.trim() });
          shownCodes = d.codes;
          totpSetup = null;
          toast('二段階認証をオンにしました', 'ok');
          await loadState();
          await loadSecurity();
          $('codesBox')?.scrollIntoView({ block: 'center' });
        });
      return secBlock(
        '二段階認証',
        h('p', { class: 'hint', text: '1. 認証アプリ（Google Authenticator など）で、このQRコードを読み取ってください。' }),
        h('div', { class: 'qr-box' }, h('img', { alt: '二段階認証のQRコード', src: 'data:image/svg+xml;utf8,' + encodeURIComponent(totpSetup.svg) })),
        h('p', { class: 'hint', text: '読み取れないときは、この文字を入れてください:' }),
        h('div', { class: 'secret-text', text: totpSetup.secret }),
        h('p', { class: 'hint', text: '2. アプリに出た6桁のコードを入れてください。' }),
        h('div', { class: 'stack' }, code, ok, h('button', { class: 'btn ghost', text: 'やめる', onclick: () => ((totpSetup = null), renderSecurity()) }))
      );
    }
    const begin = h('button', { class: 'btn primary', text: 'オンにする', disabled: !sec.auth });
    begin.onclick = () =>
      runAction(begin, async () => {
        if (!(await ensureElevated())) return;
        const d = await post('/api/security/totp/begin');
        totpSetup = { secret: d.secret, svg: d.svg };
        renderSecurity();
      });
    return secBlock(
      '二段階認証',
      h('p', { class: 'hint', text: 'オフです。オンにすると、ログインのときに認証アプリの6桁のコードも必要になります。' }),
      sec.auth ? null : h('p', { class: 'warn-text', text: '先にパスワードを設定してください。' }),
      begin
    );
  }

  const regen = h('button', { class: 'btn', text: 'バックアップコードを作り直す' });
  regen.onclick = () =>
    runAction(regen, async () => {
      if (!(await ensureElevated())) return;
      const r = await askInput({
        title: 'バックアップコードを作り直す',
        help: '認証アプリの6桁のコードを入れてください。今あるバックアップコードは使えなくなります。直前に確認で使ったコードは、次のコードに変わるまで使えません。',
        input: { inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: 12 },
        okText: '作り直す',
        submit: (code) => post('/api/security/backup/regenerate', { code }),
      });
      if (r) {
        shownCodes = r.value.codes;
        await loadSecurity();
        $('codesBox')?.scrollIntoView({ block: 'center' });
      }
    });
  const off = h('button', { class: 'btn ghost danger', text: 'オフにする' });
  off.onclick = () =>
    runAction(off, async () => {
      if (!(await ensureElevated())) return;
      const r = await askInput({
        title: '二段階認証をオフにする',
        help: '認証アプリの6桁のコード（またはバックアップコード）を入れてください。直前に確認で使ったコードは、次のコードに変わるまで使えません。',
        input: { inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: 12 },
        okText: 'オフにする',
        submit: (code) => post('/api/security/totp/disable', { code }),
      });
      if (r) {
        toast('二段階認証をオフにしました', 'ok');
        await loadState();
        await loadSecurity();
      }
    });
  return secBlock(
    '二段階認証',
    h('p', { class: 'ok-text', text: `オンです${sec.totpSince ? '（' + fmtDay(sec.totpSince) + 'から）' : ''}` }),
    h('p', { class: 'hint', text: `バックアップコードの残り: ${sec.backupRemaining}個` }),
    sec.backupRemaining <= 2 ? h('p', { class: 'warn-text', text: 'バックアップコードが少なくなっています。作り直してください。' }) : null,
    h('div', { class: 'stack' }, regen, off)
  );
}

/* --- 記憶した端末 / ログイン中の端末 --- */
function trustedBlock() {
  const list = sec.trusted || [];
  return secBlock(
    '記憶した端末',
    list.length
      ? h(
          'div',
          { class: 'dev-list' },
          list.map((t) =>
            h(
              'div',
              { class: 'dev-item' },
              h('div', { class: 'body' }, t.label || '不明な端末', h('span', { class: 'sub', text: `${t.ip || ''} / ${fmtDay(t.createdAt)}に記憶 / ${fmtDay(t.expiresAt)}まで` })),
              h('button', {
                class: 'btn',
                text: '解除',
                onclick: async () => {
                  try {
                    await del('/api/security/trusted/' + encodeURIComponent(t.id));
                    await loadSecurity();
                  } catch (err) {
                    failWith(err);
                  }
                },
              })
            )
          )
        )
      : h('p', { class: 'hint', text: 'ありません。ログインのときに「この端末を記憶する」を選ぶと、ここに出ます。' })
  );
}

function sessionsBlock() {
  const others = sessions.filter((s) => !s.current).length;
  return secBlock(
    'ログイン中の端末',
    sessions.length
      ? h(
          'div',
          { class: 'dev-list' },
          sessions.map((s) =>
            h(
              'div',
              { class: 'dev-item' },
              h(
                'div',
                { class: 'body' },
                (s.label || '不明な端末') + ' ',
                s.current ? h('span', { class: 'pill cur', text: 'この端末' }) : null,
                h('span', { class: 'sub', text: `${s.ip || ''} / ${s.method || ''} / 最後 ${fmtTime(s.lastSeen)}` })
              ),
              h('button', {
                class: 'btn',
                text: 'ログアウト',
                onclick: async () => {
                  if (s.current && !confirm('この端末をログアウトします。よろしいですか？')) return;
                  try {
                    await del('/api/security/sessions/' + encodeURIComponent(s.id));
                    if (s.current) location.href = '/login';
                    else await loadSecurity();
                  } catch (err) {
                    failWith(err);
                  }
                },
              })
            )
          )
        )
      : h('p', { class: 'hint', text: 'ログインなしで使っています。' }),
    others
      ? h('button', {
          class: 'btn',
          style: 'margin-top:8px;width:100%',
          text: 'この端末以外をすべてログアウト',
          onclick: async () => {
            if (!confirm('この端末以外を、すべてログアウトします。')) return;
            try {
              await post('/api/security/sessions/revoke-others');
              toast('ほかの端末をログアウトしました', 'ok');
              await loadSecurity();
            } catch (err) {
              failWith(err);
            }
          },
        })
      : null
  );
}

/* --- 危ない操作の確認 --- */
function stepUpBlock() {
  const sw = h('input', { type: 'checkbox', checked: !!sec.stepUp.enabled, 'aria-label': '危ない操作の前に確認する' });
  const sel = h('select', { class: 'field tiny', style: 'width:auto', 'aria-label': '確認の有効時間' });
  for (const m of [5, 10, 30, 60]) sel.append(h('option', { value: String(m), text: `${m}分` }));
  sel.value = String(sec.stepUp.minutes);
  const save = async () => {
    try {
      await post('/api/security/stepup', { enabled: sw.checked, minutes: Number(sel.value) });
      await loadState();
      await loadSecurity();
    } catch (err) {
      failWith(err);
      await loadSecurity();
    }
  };
  sw.onchange = save;
  sel.onchange = save;
  return secBlock(
    '危ない操作の確認',
    h('label', { class: 'switch-row' }, h('span', { text: '危ない操作の前に🔒で確認する' }), h('span', { class: 'switch' }, sw, h('span'))),
    h('label', { class: 'switch-row' }, h('span', { text: '確認が続く時間' }), sel),
    h('p', { class: 'hint', text: 'プラグイン、PC操作、設定の変更などの前に、パスワード（または6桁のコード）をもう一度聞きます。' })
  );
}

/* --- 通知 --- */
function notifyBlock() {
  const n = sec.notify;
  const url = h('input', { class: 'field', type: 'url', inputmode: 'url', placeholder: n.hasUrl ? '設定済み（見えません）' : 'https://…', autocomplete: 'off', 'aria-label': '通知のURL' });
  const line = h('input', { type: 'checkbox', checked: !!n.line, 'aria-label': 'LINEにも送る' });
  const evBoxes = {};
  const checks = h('div', { class: 'checks' });
  for (const [key, label] of Object.entries(n.labels || {})) {
    const cb = h('input', { type: 'checkbox', checked: !!n.events[key] });
    evBoxes[key] = cb;
    checks.append(h('label', null, cb, label));
  }
  const sec_ = h('input', { class: 'field', type: 'number', min: '0', max: '3600', value: String(n.jobMinSec ?? 30), inputmode: 'numeric', 'aria-label': '作業が長いとみなす秒数' });
  const save = h('button', { class: 'btn primary', text: '保存' });
  save.onclick = () =>
    runAction(save, async () => {
      const events = {};
      for (const [k, cb] of Object.entries(evBoxes)) events[k] = cb.checked;
      const body = { line: line.checked, events, jobMinSec: Number(sec_.value) };
      if (url.value.trim()) body.url = url.value.trim();
      await post('/api/security/notify', body);
      toast('通知の設定を保存しました', 'ok');
      await loadSecurity();
    });
  const test = h('button', { class: 'btn', text: 'テスト送信' });
  test.onclick = () =>
    runAction(test, async () => {
      const r = await post('/api/security/notify/test');
      if (r.ok) toast('送りました', 'ok');
      else toast(r.error || '送れませんでした', 'err');
    });
  const clear = n.hasUrl
    ? h('button', {
        class: 'btn ghost danger',
        text: 'URLを消す',
        onclick: async () => {
          if (!confirm('通知のURLを消します。')) return;
          try {
            await post('/api/security/notify', { url: '' });
            await loadSecurity();
          } catch (err) {
            failWith(err);
          }
        },
      })
    : null;
  return secBlock(
    '通知',
    url,
    h('p', { class: 'hint', text: 'Slack/Discord/ntfy のURLを入れられます。' }),
    h('label', { class: 'switch-row' }, h('span', { text: 'LINEにも送る' }), h('span', { class: 'switch' }, line, h('span'))),
    h('div', { class: 'sub-title', text: '知らせるとき' }),
    checks,
    h('label', { class: 'inline-field', style: 'margin-top:8px' }, sec_, '秒以上かかった作業だけ知らせる'),
    h('div', { class: 'row', style: 'margin-top:10px' }, save, test, clear)
  );
}

/* --- 拡張トークン --- */
function extBlock() {
  const btn = h('button', { class: 'btn', text: '作り直す' });
  btn.onclick = () =>
    runAction(btn, async () => {
      if (!confirm('今のトークンは使えなくなります。作り直しますか？')) return;
      const d = await post('/api/security/ext-token');
      shownToken = d.token;
      renderSecurity();
    });
  return secBlock(
    '拡張用トークン',
    h('p', { class: 'hint', text: sec.extToken?.saved ? `作成日: ${fmtDay(sec.extToken.createdAt)}` : sec.extToken?.env ? 'サーバーの設定で決まっています。' : 'まだありません。' }),
    shownToken
      ? h(
          'div',
          { class: 'stack' },
          h('div', { class: 'token-box', text: shownToken }),
          h('p', { class: 'warn-text', text: 'この画面を閉じると二度と見られません。Chrome拡張に入れてください。' }),
          h(
            'div',
            { class: 'row' },
            h('button', { class: 'btn', text: 'コピー', onclick: async () => toast((await copyText(shownToken)) ? 'コピーしました' : 'コピーできませんでした', 'ok') }),
            h('button', { class: 'btn primary', text: '保存しました（閉じる）', onclick: () => ((shownToken = ''), renderSecurity()) })
          )
        )
      : btn
  );
}

function renderSecurity() {
  const body = $('secBody');
  if (!sec) return;
  const keep = body.scrollTop;
  body.replaceChildren();
  if (shownCodes) body.append(codesBox());
  body.append(passwordBlock(), totpBlock());
  if (sec.auth) body.append(trustedBlock(), sessionsBlock());
  body.append(stepUpBlock(), notifyBlock(), extBlock());
  body.scrollTop = keep;
}

/* ---------- 操作ログ ---------- */

async function loadAudit() {
  const box = $('auditList');
  try {
    const items = await api('/api/audit?limit=50&category=' + encodeURIComponent($('auditCat').value));
    box.replaceChildren();
    if (!items.length) box.append(h('p', { class: 'hint', text: 'まだありません' }));
    for (const e of items) {
      const detail = [e.detail, e.device, e.ip].filter(Boolean).join(' / ');
      box.append(
        h('div', { class: 'audit-row' + (e.ok === false ? ' ng' : '') }, h('span', { class: 't', text: fmtTime(e.at, true) }), (e.label || e.event) + (e.ok === false ? '（失敗）' : ''), detail ? h('span', { class: 'd', text: detail }) : null)
      );
    }
  } catch (err) {
    failWith(err);
  }
}
$('auditCat').onchange = loadAudit;
$('auditReload').onclick = loadAudit;

/* ---------- バックアップ ---------- */

$('backupBtn').onclick = async () => {
  try {
    const data = await api('/api/backup');
    downloadText(`backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2));
  } catch (err) {
    failWith(err);
  }
};

/* ---------- アップデート ---------- */

let updatePoll = null;
function shortSha(v) {
  return v?.sha ? v.sha.slice(0, 7) : '';
}
function verText(v) {
  if (!v?.sha) return '不明（最初の更新で記録されます）';
  return `${v.message || shortSha(v)}（${shortSha(v)}${v.date ? '・' + fmtTime(v.date) : ''}）`;
}
async function loadUpdate() {
  const box = $('updateBox');
  const st = await api('/api/update');
  box.replaceChildren();
  if (!st.enabled) {
    box.append(
      h('p', { class: 'hint', text: 'まだ設定されていません。GitHubに置いた新しい版を、自動で取り込めるようにできます。' }),
      h('p', { class: 'hint', text: '設定のしかたは DEPLOY.md の「自動アップデート」を見てください（UPDATE_REPO を設定）。' })
    );
    return;
  }
  const rows = [
    ['取り先', `${st.repo}（${st.branch}）${st.private ? '・非公開' : ''}`],
    ['いまの版', verText(st.current)],
    ['最新の版', st.latest ? verText(st.latest) : 'まだ確認していません'],
    ['最後の確認', st.lastCheck ? fmtTime(st.lastCheck) : '—'],
  ];
  for (const [k, v] of rows) box.append(h('div', { class: 'kv' }, h('span', { class: 'k', text: k }), h('span', { class: 'v', text: v })));
  if (st.busy) box.append(h('p', { class: 'hint', text: '⏳ ' + st.busy }));
  if (st.restartNeeded) box.append(h('p', { class: 'warn-text', text: '入れ替えました。サーバーを起動し直すと新しい版になります（start.mjs で起動すると自動）。' }));
  if (st.lastError) box.append(h('p', { class: 'warn-text', text: st.lastError }));
  if (st.latest && !st.available && !st.busy) box.append(h('p', { class: 'hint', text: '最後に確認したときは最新でした。' }));

  const row = h('div', { class: 'row' });
  row.append(
    h('button', {
      class: 'btn primary',
      text: st.busy ? '更新中…' : 'アップデート',
      disabled: !!st.busy,
      onclick: async () => {
        // 押したときに GitHub を確認する
        let now;
        try {
          now = await post('/api/update/check');
        } catch (err) {
          loadUpdate().catch(() => {});
          return failWith(err);
        }
        if (!now.available) {
          toast('いまの版が最新です', 'ok');
          return loadUpdate().catch(failWith);
        }
        const what = now.latest?.message ? `「${now.latest.message}」` : '新しい版';
        if (!confirm(`${what}があります。更新しますか？\n\n先にデータのバックアップを取り、動いている作業が終わってから入れ替えます（数十秒つながりません）。`)) return loadUpdate().catch(failWith);
        try {
          await post('/api/update/apply');
          toast('更新を始めました。終わると自動でつながり直します', 'ok');
          watchUpdate();
        } catch (err) {
          failWith(err);
        }
      },
    })
  );
  if (st.canRollback && !st.busy) {
    row.append(
      h('button', {
        class: 'btn ghost',
        text: '前の版に戻す',
        onclick: async () => {
          if (!confirm('ひとつ前の版に戻します。よろしいですか？')) return;
          try {
            await post('/api/update/rollback');
            toast('前の版に戻しています', 'ok');
            watchUpdate();
          } catch (err) {
            failWith(err);
          }
        },
      })
    );
  }
  box.append(row);

  box.append(h('p', { class: 'hint', text: 'ボタンを押したときだけ GitHub を見に行きます。更新の前にバックアップを取り、新しい版を別の場所で試しに起動して確かめます。起動しなかったら自動で前の版に戻します。データは消えません。' }));
  if (st.history?.length) {
    const list = h('div', { class: 'audit-list' });
    for (const x of st.history) list.append(h('div', { class: 'audit-row', text: `${fmtTime(x.at)}  ${x.message || x.to?.slice(0, 7) || ''}` }));
    box.append(h('p', { class: 'hint', text: '更新の記録' }), list);
  }
}

// 更新中は、サーバーが戻ってくるまで様子を見る
function watchUpdate() {
  clearInterval(updatePoll);
  let seenDown = false;
  const started = Date.now();
  updatePoll = setInterval(async () => {
    try {
      const r = await fetch('/healthz', { cache: 'no-store' });
      if (!r.ok) throw new Error();
      await loadUpdate();
      const st = await api('/api/update');
      if (!st.busy || st.restartNeeded) {
        clearInterval(updatePoll);
        if (seenDown) {
          toast('新しい版で動いています。画面を読み込み直します', 'ok');
          setTimeout(() => location.reload(), 1500);
        }
      }
    } catch {
      seenDown = true;
    }
    if (Date.now() - started > 15 * 60e3) clearInterval(updatePoll);
  }, 3000);
}

async function loadBackups() {
  const box = $('backupList');
  const items = await api('/api/backups');
  box.replaceChildren();
  if (!items.length) {
    box.append(h('li', { style: 'color:var(--muted)' }, 'まだありません（1日1回とアップデートの前に自動で保存されます）'));
    return;
  }
  for (const b of items) {
    box.append(
      h(
        'li',
        null,
        h('span', { class: 'body' }, h('span', { class: 'tag', text: b.reason || '' }), fmtTime(b.at) + `（${Math.max(1, Math.round(b.size / 1024))}KB）`),
        h('button', {
          text: '⬇',
          title: 'ダウンロード',
          'aria-label': 'ダウンロード',
          onclick: async () => {
            try {
              const data = await api('/api/backups/file?name=' + encodeURIComponent(b.name));
              downloadText(b.name, JSON.stringify(data, null, 2));
            } catch (err) {
              failWith(err);
            }
          },
        }),
        h('button', {
          text: '↩',
          title: 'この状態に戻す',
          'aria-label': 'この状態に戻す',
          onclick: async () => {
            if (!confirm(`${fmtTime(b.at)} の状態に戻します。いまの状態も念のため保存してから戻します。よろしいですか？`)) return;
            try {
              const r = await post('/api/backups/restore', { name: b.name });
              toast(`戻しました（${(r.restored || []).join('、')}）`, 'ok');
              await Promise.all([loadState(), loadMemos(), loadRules(), loadNotes(), loadTemplates(), loadLearn(), loadBackups()]);
            } catch (err) {
              failWith(err);
            }
          },
        })
      )
    );
  }
}
$('backupNow').onclick = async () => {
  try {
    await post('/api/backups');
    toast('バックアップを保存しました', 'ok');
    await loadBackups();
  } catch (err) {
    failWith(err);
  }
};

$('restoreBtn').onclick = () => $('restoreFile').click();
$('restoreFile').onchange = async () => {
  const file = $('restoreFile').files[0];
  $('restoreFile').value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== 'object' || !data.files) throw new Error('バックアップのファイルではありません');
    const keys = Object.keys(data.files).join('、');
    if (!confirm(`「${file.name}」から戻します。今ある ${keys} は上書きされます。よろしいですか？`)) return;
    const r = await post('/api/backup/restore', data);
    toast(`戻しました（${(r.restored || []).join('、')}）`, 'ok');
    await Promise.all([loadState(), loadMemos(), loadRules(), loadNotes(), loadTemplates(), loadLearn(), loadBackups()]);
  } catch (err) {
    if (err instanceof SyntaxError) showError('JSONとして読めませんでした');
    else failWith(err);
  }
};

/* ---------- 会話の表示 ---------- */

const chat = $('chat');
const emptyTemplate = $('empty').cloneNode(true);
const hiddenJobs = new Set(); // 「会話を消す」で隠した作業
const jobEls = new Map(); // id -> {pair, bubble, sig, status, job}

function nearBottom() {
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120;
}
function scrollDown() {
  chat.scrollTop = chat.scrollHeight;
}
function removeEmpty() {
  $('empty')?.remove();
}
function showEmptyIfNone() {
  if (!chat.querySelector('.pair') && !$('empty')) chat.append(emptyTemplate.cloneNode(true));
}

function makeMsg(role, bubble) {
  return h('div', { class: 'msg ' + role }, h('div', { class: 'avatar', text: role === 'user' ? 'YOU' : 'AI' }), bubble);
}

function toolNames(used) {
  return (used || []).map((u) => u.tool).filter(Boolean);
}

function metaText(engine, tools) {
  const parts = [];
  if (engine) parts.push('頭脳: ' + engineName(engine));
  if (tools.length) parts.push('使ったツール: ' + tools.join(', '));
  return parts.join(' / ');
}

function metaLine(engine, used) {
  const tools = toolNames(used);
  if (!engine && !tools.length) return null;
  const el = h('span', { class: 'meta-line', text: metaText(engine, tools) });
  el.dataset.engine = engine || '';
  el.dataset.tools = JSON.stringify(tools);
  return el;
}

// 頭脳の名前は状態を読み込んだあとにわかるので、あとから直す
function refreshMeta() {
  for (const el of document.querySelectorAll('.meta-line')) {
    el.textContent = metaText(el.dataset.engine, JSON.parse(el.dataset.tools || '[]'));
  }
}

function addHistoryPair(e) {
  const pair = h('div', { class: 'pair' });
  if (e.user) pair.append(makeMsg('user', h('div', { class: 'bubble', text: e.user })));
  if (e.assistant) pair.append(makeMsg('assistant', h('div', { class: 'bubble' }, e.assistant, metaLine(e.engine, e.used))));
  chat.append(pair);
}

async function cancelJob(id, btn) {
  btn.disabled = true;
  try {
    await post('/api/jobs/' + encodeURIComponent(id) + '/cancel');
  } catch (err) {
    btn.disabled = false;
    failWith(err);
  }
}

function renderJobBubble(rec, job) {
  const b = rec.bubble;
  b.className = 'bubble is-' + job.status;
  b.replaceChildren();
  const stop = () => h('button', { class: 'btn', text: '⏹止める', onclick: (e) => cancelJob(job.id, e.currentTarget) });

  if (job.status === 'queued') {
    b.append(h('div', { class: 'job-state' }, h('span', { class: 'tag-q', text: `⏳ 順番待ち ${job.position || 1}番目` })), h('div', { class: 'job-actions' }, stop()));
  } else if (job.status === 'running') {
    b.append(
      h('div', { class: 'job-state' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')), h('span', { class: 'tag-r', text: '実行中' + (job.progress ? '：' + job.progress : '') })),
      h('div', { class: 'job-actions' }, stop())
    );
  } else if (job.status === 'done') {
    b.append(job.reply || '（空の返答）', metaLine(job.engine, job.used));
  } else if (job.status === 'error') {
    b.append(h('div', { class: 'job-state' }, h('span', { class: 'tag-ng', text: '失敗しました' })), job.error ? h('div', { text: job.error }) : null);
  } else if (job.status === 'canceled') {
    b.append(h('div', { class: 'job-state' }, h('span', { text: '⏹ 中止しました' })));
  }

  if (job.blocked && job.blocked.length) {
    const names = [...new Set(job.blocked.map((x) => x.tool))].join(', ');
    b.append(
      h(
        'div',
        { class: 'blocked-note' },
        '🔒確認が必要な操作を止めました' + (names ? `（${names}）` : ''),
        h(
          'div',
          { class: 'job-actions' },
          h('button', {
            class: 'btn',
            text: '🔒 確認する',
            onclick: async () => {
              if (await askElevate()) toast('確認しました。「もう一度送る」を押してください', 'ok');
            },
          }),
          h('button', {
            class: 'btn',
            text: 'もう一度送る',
            onclick: (e) => {
              e.currentTarget.disabled = true;
              sendTexts([job.text]);
            },
          })
        )
      )
    );
  }
}

function upsertJob(job) {
  if (hiddenJobs.has(job.id)) return null;
  let rec = jobEls.get(job.id);
  const stick = nearBottom();
  let isNew = false;
  if (!rec) {
    isNew = true;
    removeEmpty();
    const bubble = h('div', { class: 'bubble' });
    const userBubble = h('div', { class: 'bubble' }, job.text);
    if (job.source === 'line') userBubble.append(' ', h('span', { class: 'src-tag', text: 'LINE' }));
    const pair = h('div', { class: 'pair' }, makeMsg('user', userBubble), makeMsg('assistant', bubble));
    rec = { pair, bubble, sig: '', status: '', job };
    jobEls.set(job.id, rec);
    chat.append(pair);
  }
  const sig = JSON.stringify([job.status, job.position, job.progress, job.reply, job.error, job.engine, job.used, job.blocked]);
  if (sig !== rec.sig) {
    rec.sig = sig;
    renderJobBubble(rec, job);
  }
  const before = rec.status;
  rec.status = job.status;
  rec.job = job;
  if (stick || isNew) scrollDown();
  return { before, now: job.status };
}

/* ---------- 作業の見張り（長い待ち受け） ---------- */

let jobVersion = 0;
let unseen = 0;

function applyJobs(d, quiet) {
  if (d.stats) {
    $('jobStats').textContent = `動いている ${d.stats.running} / 順番待ち ${d.stats.queued}（同時に ${d.stats.limit} 本まで）`;
    if (d.stats.limit) $('parallel').value = String(d.stats.limit);
  }
  for (const job of (d.jobs || []).slice().sort((a, b) => a.no - b.no)) {
    const t = upsertJob(job);
    if (!quiet && t && (t.before === 'queued' || t.before === 'running') && (t.now === 'done' || t.now === 'error')) onJobFinished(job);
  }
}

function onJobFinished(job) {
  if (!document.hidden) return;
  unseen++;
  document.title = `(${unseen}) ${state.appName || 'AIスタジオ'}`;
  const head = String(job.text).replace(/\s+/g, ' ').slice(0, 40);
  notifyViaSW(state.appName || 'AIスタジオ', (job.status === 'done' ? '終わりました: ' : '失敗しました: ') + head);
}

async function notifyViaSW(title, body) {
  try {
    if (!('serviceWorker' in navigator) || !('Notification' in window) || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    reg.active?.postMessage({ type: 'notify', title, body });
  } catch {
    /* 通知できなくても困らない */
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    unseen = 0;
    document.title = state.appName || 'AIスタジオ';
    if (sec) api('/api/security/status').then(applySecurity).catch(() => {});
  }
});

async function pollLoop() {
  for (;;) {
    try {
      const d = await api('/api/jobs?wait=20&v=' + jobVersion);
      jobVersion = d.version;
      applyJobs(d);
    } catch (err) {
      await sleep(3000);
    }
  }
}

/* ---------- 会話の初期表示（再読み込みしても続きが見える） ---------- */

async function loadConversation() {
  let history = [];
  let first = { version: 0, jobs: [], stats: null };
  try {
    [history, first] = await Promise.all([api('/api/history'), api('/api/jobs')]);
  } catch (err) {
    failWith(err);
  }
  const doneJobs = (first.jobs || []).filter((j) => j.status === 'done');
  const covered = (e) => doneJobs.some((j) => j.text === e.user && e.at >= j.createdAt && e.at <= new Date(Date.parse(j.endedAt || j.createdAt) + 15000).toISOString());
  const shown = history.filter((e) => !covered(e));
  if (shown.length) {
    removeEmpty();
    for (const e of shown) addHistoryPair(e);
  }
  applyJobs(first, true);
  jobVersion = first.version || 0;
  scrollDown();
}

/* ---------- 送信 ---------- */

let sending = false;

async function sendTexts(texts) {
  if (sending || !texts.length) return false;
  sending = true;
  $('send').disabled = true;
  try {
    const body = texts.length > 1 ? { texts } : { text: texts[0] };
    const d = await post('/api/jobs', body);
    for (const j of d.jobs || []) upsertJob(j);
    return true;
  } catch (err) {
    failWith(err);
    return false;
  } finally {
    sending = false;
    $('send').disabled = false;
  }
}

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending) return;
  const raw = $('input').value;
  let texts;
  if ($('multi').checked) {
    texts = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (texts.length > 20) return toast('一度に送れるのは20行までです', 'err');
  } else {
    texts = raw.trim() ? [raw.trim()] : [];
  }
  if (!texts.length) return;
  const ok = await sendTexts(texts);
  if (ok) {
    $('input').value = '';
    autoGrow();
  }
  $('input').focus();
});

$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

function autoGrow() {
  const el = $('input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
}
$('input').addEventListener('input', autoGrow);

chat.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip || !chip.dataset.fill) return;
  const toolId = chip.dataset.tool;
  const tool = toolId && state.tools.find((t) => t.id === toolId);
  if (tool && !tool.enabled) toast('このツールはOFFです（左の「ツール」でONにできます）', 'err');
  $('input').value = chip.dataset.fill;
  autoGrow();
  $('input').focus();
});

$('clearChat').onclick = async () => {
  if (!confirm('会話を消しますか？（記憶やルールは消えません）')) return;
  try {
    await post('/api/chat/reset');
    try {
      const d = await api('/api/jobs');
      for (const j of d.jobs) hiddenJobs.add(j.id);
    } catch {
      /* 無視 */
    }
    for (const id of jobEls.keys()) hiddenJobs.add(id);
    jobEls.clear();
    chat.replaceChildren(emptyTemplate.cloneNode(true));
  } catch (err) {
    failWith(err);
  }
};

/* ---------- 作業のカード・通知の許可 ---------- */

$('parallel').onchange = async () => {
  try {
    await post('/api/jobs/parallel', { n: Number($('parallel').value) });
  } catch (err) {
    failWith(err);
  }
};

function refreshNotifyUi() {
  const b = $('notifyAllow');
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    b.hidden = true;
    $('notifyHint').textContent = 'この画面（アドレス）では、通知は使えません。https:// か localhost で開くと使えます。';
    return;
  }
  if (Notification.permission === 'granted') {
    b.disabled = true;
    b.textContent = '通知は許可ずみ';
  } else if (Notification.permission === 'denied') {
    b.disabled = true;
    b.textContent = '通知はブロック中';
    $('notifyHint').textContent = 'ブラウザの設定で、このサイトの通知を許可してください。';
  }
}
$('notifyAllow').onclick = async () => {
  try {
    const p = await Notification.requestPermission();
    refreshNotifyUi();
    if (p === 'granted') toast('通知を許可しました', 'ok');
  } catch (err) {
    failWith(err);
  }
};

/* ---------- サイドバー・カード ---------- */

function openSidebar() {
  $('sidebar').classList.add('open');
  $('scrim').classList.add('show');
}
function closeSidebar() {
  $('sidebar').classList.remove('open');
  $('scrim').classList.remove('show');
}
$('openSidebar').onclick = openSidebar;
$('closeSidebar').onclick = closeSidebar;
$('scrim').onclick = closeSidebar;

// 開いたときに読み込むカード
const lazyCards = {
  'card-security': loadSecurity,
  'card-audit': loadAudit,
  'card-glossary': loadGlossary,
  'card-auto': loadAutoReplies,
  'card-notes': loadNotes,
  'card-screen': loadScreens,
  'card-update': loadUpdate,
  'card-backup': loadBackups,
};
for (const [id, fn] of Object.entries(lazyCards)) {
  $(id).addEventListener('toggle', () => {
    if ($(id).open) fn().catch(failWith);
  });
}

$('logoutBtn').onclick = async () => {
  try {
    await post('/api/logout');
  } catch {
    /* ログアウトできなくても移動する */
  }
  location.href = '/login';
};

/* ---------- 起動 ---------- */

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
refreshNotifyUi();
if (window.matchMedia && matchMedia('(pointer: coarse)').matches) $('input').placeholder = 'メッセージを入力';
$('engine').append(h('option', { text: '読み込み中…' }));

(async () => {
  // 状態の読み込みは遅いことがあるので、会話の表示とは並べて動かす
  loadState().catch(failWith);
  [loadSecurity(), loadTemplates(), loadMemos(), loadRules(), loadLearn(), loadPlugins()].forEach((p) => p.catch(failWith));
  await loadConversation();
  pollLoop();
  $('input').focus({ preventScroll: true });
})();
