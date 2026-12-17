'use strict';
// Bot das aumentadas: contas, ajustes e lista de apostas pegas / não pegas.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const brl = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
  const odd = (v) => Number(v).toFixed(2).replace('.', ',');
  const when = (ms) => (ms ? new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

  let state = null;
  let filter = 'placed';

  function showMsg(text, ok = false) {
    const el = $('err');
    el.textContent = text;
    el.classList.toggle('ok', ok);
    el.hidden = !text;
    if (text) clearTimeout(showMsg.t), (showMsg.t = setTimeout(() => (el.hidden = true), ok ? 4000 : 10000));
  }

  async function api(name, body) {
    const res = await fetch(`/api/${name}`, body === undefined ? { credentials: 'same-origin' } : {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) return void (location.href = '/login?next=/bot');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `erro ${res.status}`);
    return data;
  }

  const siteName = (id) => state?.sites.find((s) => s.id === id)?.name ?? id;

  function renderSettings() {
    const s = state.settings;
    $('bot-on').checked = s.enabled;
    $('bot-on-label').textContent = s.enabled ? 'Ligado' : 'Desligado';
    $('terms').hidden = !!s.termsAt;
    if (document.activeElement !== $('min-odds')) $('min-odds').value = s.minOdds.toFixed(2);
    $('min-odds').min = state.floorOdds;
    const sel = $('add-site');
    if (!sel.options.length) sel.innerHTML = state.sites.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  }

  function statusOf(a) {
    if (!a.status) return '<span class="acc-status">ainda não testada</span>';
    if (a.status === 'ok') return `<span class="acc-status ok">conectada</span>`;
    return `<span class="acc-status bad">${esc(a.status)}</span>`;
  }

  function renderAccounts() {
    const list = state.accounts;
    $('acc-count').textContent = list.length;
    $('accounts').innerHTML = list.length
      ? list
          .map(
            (a) => `<li class="acc" data-id="${a.id}">
  <div class="acc-top">
    <div><div class="acc-name">${esc(a.login)}</div><div class="acc-site">${esc(siteName(a.site))}</div></div>
    <label class="switch" title="Usar esta conta"><input type="checkbox" data-act="toggle" ${a.enabled ? 'checked' : ''} aria-label="Usar a conta ${esc(a.login)}" /><span class="track"><span class="thumb"></span></span></label>
  </div>
  <div class="acc-meta"><span>${statusOf(a)}</span><span>Saldo <b>${brl(a.balance)}</b></span><span>Teto <b>${a.maxStake == null ? 'máximo da promoção' : brl(a.maxStake)}</b></span></div>
  <div class="acc-actions">
    <label class="field"><span class="sr">Teto por aposta (R$)</span><input type="number" step="0.01" min="1" inputmode="decimal" data-max placeholder="Teto R$ (vazio = sem)" value="${a.maxStake ?? ''}" aria-label="Teto por aposta da conta ${esc(a.login)}" /></label>
    <button type="button" class="btn small ghost" data-act="max">Salvar teto</button>
    <button type="button" class="btn small ghost" data-act="test">Testar login</button>
    <button type="button" class="btn small ghost" data-act="pass">Trocar senha</button>
    <button type="button" class="btn small danger" data-act="remove">Remover</button>
  </div>
</li>`,
          )
          .join('')
      : '<li class="empty">Nenhuma conta ainda. Adicione uma conta de um dos sites abaixo.</li>';
  }

  function betItems() {
    const placed = state.bets.filter((b) => b.status === 'placed');
    const missed = [
      ...state.bets.filter((b) => b.status !== 'placed'),
      ...state.ignored.map((x) => ({ ...x, status: 'ignored', at: null, stake: null, accountId: null })),
    ];
    return { placed, missed, all: [...state.bets, ...missed.filter((b) => b.status === 'ignored')] };
  }

  const LABEL = { placed: 'Pega', failed: 'Não pega', pending: 'Vai tentar de novo', skipped: 'Não pega', ignored: 'Fora do ajuste' };

  function renderBets() {
    const groups = betItems();
    $('n-placed').textContent = groups.placed.length;
    $('n-missed').textContent = groups.missed.length;
    const total = groups.placed.reduce((s, b) => s + (b.stake || 0), 0);
    const ret = groups.placed.reduce((s, b) => s + (b.stake || 0) * b.odds, 0);
    $('totals').innerHTML = groups.placed.length ? `Apostado <b>${brl(total)}</b> · retorno possível <b>${brl(ret)}</b>` : '';
    const items = groups[filter];
    const accName = (id) => {
      const a = state.accounts.find((x) => x.id === id);
      return a ? `${a.login} · ${siteName(a.site)}` : '';
    };
    $('bets').innerHTML = items.length
      ? items
          .map(
            (b) => `<li class="bet">
  <div class="bet-ev"><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.eventName)}</a></div>
  <div class="bet-odds"><strong>${odd(b.odds)}</strong>${b.stake != null && b.status === 'placed' ? `<small>${brl(b.stake)}</small>` : ''}</div>
  <div class="bet-sel">${esc(b.market)} · ${esc(b.selection)}</div>
  <div class="bet-foot"><span class="tag ${b.status}">${LABEL[b.status] ?? b.status}</span>${b.reason ? `<span>${esc(b.reason)}</span>` : ''}<span>${esc(b.accountId ? accName(b.accountId) : siteName(b.site))}</span>${b.at ? `<span>${when(b.at)}</span>` : ''}</div>
</li>`,
          )
          .join('')
      : `<li class="empty">${filter === 'placed' ? 'Nenhuma aposta feita ainda.' : 'Nada por aqui.'}</li>`;
  }

  function render() {
    renderSettings();
    renderAccounts();
    renderBets();
  }

  async function load() {
    try {
      state = await api('bot');
      render();
    } catch (err) {
      showMsg(err.message);
    }
  }

  async function act(fn, okText) {
    try {
      const r = await fn();
      if (r?.test && !r.test.ok) showMsg(`Login falhou: ${r.test.message}`);
      else if (okText) showMsg(typeof okText === 'function' ? okText(r) : okText, true);
      await load();
      return r;
    } catch (err) {
      showMsg(err.message);
    }
  }

  $('bot-on').addEventListener('change', async (e) => {
    const on = e.target.checked;
    if (on && !state.settings.termsAt && !$('terms-ok').checked) {
      e.target.checked = false;
      $('terms').hidden = false;
      $('terms-ok').focus();
      return showMsg('Leia e aceite os termos para ligar o bot.');
    }
    await act(() => api('bot-settings', { enabled: on, ...(on ? { acceptTerms: true } : {}) }), on ? 'Bot ligado.' : 'Bot desligado.');
  });

  $('save-odds').addEventListener('click', () => act(() => api('bot-settings', { minOdds: Number(String($('min-odds').value).replace(',', '.')) }), 'Odd mínima salva.'));

  $('add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('add-submit');
    btn.disabled = true;
    btn.textContent = 'Conectando…';
    const r = await act(
      () => api('bot-account-add', { site: $('add-site').value, login: $('add-login').value, password: $('add-pass').value, maxStake: $('add-max').value || null }),
      (r) => (r.test?.ok ? `Conta conectada${r.test.balance != null ? `, saldo ${brl(r.test.balance)}` : ''}.` : ''),
    );
    btn.disabled = false;
    btn.textContent = 'Conectar conta';
    if (r?.ok) {
      $('add-form').reset();
      $('add-box').open = false;
    }
  });

  $('accounts').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const li = btn.closest('.acc');
    const id = Number(li.dataset.id);
    const a = state.accounts.find((x) => x.id === id);
    const kind = btn.dataset.act;
    if (kind === 'remove') {
      if (!confirm(`Remover a conta ${a.login}? O histórico de apostas fica.`)) return;
      return act(() => api('bot-account-remove', { id }), 'Conta removida.');
    }
    btn.disabled = true;
    if (kind === 'test') await act(() => api('bot-account-test', { id }), (r) => (r.test?.ok ? `Login ok${r.test.balance != null ? `, saldo ${brl(r.test.balance)}` : ''}.` : ''));
    if (kind === 'max') await act(() => api('bot-account-update', { id, maxStake: li.querySelector('[data-max]').value || null }), 'Teto salvo.');
    if (kind === 'pass') {
      const pass = prompt(`Nova senha de ${a.login}:`);
      if (pass) await act(() => api('bot-account-update', { id, password: pass }), (r) => (r.test?.ok ? 'Senha trocada, login ok.' : ''));
    }
    btn.disabled = false;
  });

  $('accounts').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'toggle') return;
    const id = Number(e.target.closest('.acc').dataset.id);
    act(() => api('bot-account-update', { id, enabled: e.target.checked }), e.target.checked ? 'Conta ativada.' : 'Conta pausada.');
  });

  for (const b of document.querySelectorAll('.seg button')) {
    b.addEventListener('click', () => {
      filter = b.dataset.f;
      for (const x of document.querySelectorAll('.seg button')) x.setAttribute('aria-selected', String(x === b));
      if (state) renderBets();
    });
  }

  load();
  setInterval(() => {
    if (!document.hidden) load();
  }, 30_000);
})();
