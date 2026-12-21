(() => {
  const $ = (id) => document.getElementById(id);
  const step1 = $('step1');
  const step2 = $('step2');
  const msg = $('msg');
  let ticket = '';
  let busy = false;
  let lockTimer = null;

  function say(text, ok) {
    msg.textContent = text || '';
    msg.className = ok ? 'ok' : '';
  }

  function setBusy(on) {
    busy = on;
    for (const b of document.querySelectorAll('button')) b.disabled = on;
  }

  function stopLockTimer() {
    if (lockTimer) clearInterval(lockTimer);
    lockTimer = null;
  }

  // ロック中: 残り時間を数えて表示（終わったら文を消す）
  function showLock(seconds, form) {
    stopLockTimer();
    let left = Math.max(1, Math.ceil(Number(seconds) || 60));
    const btn = form.querySelector('button[type="submit"]');
    const tick = () => {
      const m = Math.floor(left / 60);
      const s = left % 60;
      say(`ログインに失敗しすぎました。あと${m}分${String(s).padStart(2, '0')}秒待ってください`);
      if (btn) btn.disabled = true;
      if (left-- <= 0) {
        stopLockTimer();
        say('もう一度ためせます');
        if (btn) btn.disabled = false;
      }
    };
    tick();
    lockTimer = setInterval(tick, 1000);
  }

  async function postJson(url, body) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      return { status: 0, data: { error: 'サーバーにつながりません。ネットワークを確かめてください' } };
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  function goStep1() {
    ticket = '';
    stopLockTimer();
    step2.hidden = true;
    step1.hidden = false;
    $('code').value = '';
    $('pw').focus();
    $('pw').select();
  }

  function goStep2() {
    step1.hidden = true;
    step2.hidden = false;
    say('');
    $('code').value = '';
    $('code').focus();
  }

  step1.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const password = $('pw').value;
    if (!password) {
      say('パスワードを入れてください');
      return;
    }
    stopLockTimer();
    say('確認しています…', true);
    setBusy(true);
    const { status, data } = await postJson('/api/login', { password });
    setBusy(false);
    if (status === 200 && data.ok) {
      location.href = '/';
      return;
    }
    if (status === 200 && data.need2fa) {
      ticket = data.ticket;
      $('pw').value = '';
      goStep2();
      return;
    }
    if (status === 429) {
      showLock(data.retryAfter, step1);
      return;
    }
    if (status === 401) {
      const left = Number.isFinite(data.left) ? `（あと${data.left}回まちがえるとロックされます）` : '';
      say((data.error || 'パスワードが違います') + left);
      $('pw').select();
      $('pw').focus();
      return;
    }
    say(data.error || 'うまくいきませんでした。もう一度ためしてください');
  });

  step2.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const code = $('code').value.trim();
    if (!code) {
      say('コードを入れてください');
      return;
    }
    stopLockTimer();
    say('確認しています…', true);
    setBusy(true);
    const { status, data } = await postJson('/api/login/verify', { ticket, code, remember: $('remember').checked });
    setBusy(false);
    if (status === 200 && data.ok) {
      location.href = '/';
      return;
    }
    if (status === 429) {
      showLock(data.retryAfter, step2);
      return;
    }
    if (status === 401) {
      if (data.expired) {
        goStep1();
        say(data.error || '時間切れです。パスワードからやり直してください');
        return;
      }
      const left = Number.isFinite(data.left) ? `（あと${data.left}回まちがえるとロックされます）` : '';
      say((data.error || 'コードが違います') + left);
      $('code').select();
      $('code').focus();
      return;
    }
    say(data.error || 'うまくいきませんでした。もう一度ためしてください');
  });

  // 6桁は数字だけ、バックアップコードは XXXX-XXXX に整える
  $('code').addEventListener('input', () => {
    const el = $('code');
    let v = el.value.replace(/[\s　]/g, '').toUpperCase();
    v = v.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (/^\d{0,6}$/.test(v)) {
      el.value = v;
      return;
    }
    v = v.replace(/[^0-9A-Z]/g, '');
    if (v.length > 4) v = v.slice(0, 4) + '-' + v.slice(4, 8);
    el.value = v.slice(0, 9);
  });

  $('back').addEventListener('click', () => {
    goStep1();
    say('');
  });

  $('pw').focus();
})();
