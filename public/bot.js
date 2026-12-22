'use strict';
// Aba "Bot das aumentadas" do painel: contas, ajustes e apostas pegas / não pegas.
// O app.js chama window.HeroBot.show() quando a aba abre.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const brl = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
  const odd = (v) => Number(v).toFixed(2).replace('.', ',');
  const when = (ms) => (ms ? new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

  const MARKUP = `
<div class="bot-head">
  <p class="bot-sub">Entra nas suas contas e aposta sozinho nas aumentadas da 99play, BR365, Trunfo, Velvet Spin, Betarobet e Betou.</p>
  <label class="switch" title="Ligar ou desligar o bot">
    <input type="checkbox" id="bot-on" />
    <span class="track"><span class="thumb"></span></span>
    <span class="switch-label" id="bot-on-label">Desligado</span>
  </label>
</div>
<p class="alert" id="bot-err" role="alert" hidden></p>
<div class="bot-grid">
  <div class="bot-main">
    <section class="box" id="bot-terms" hidden>
      <h3>Antes de ligar</h3>
      <ul class="terms">
        <li>O bot aposta dinheiro de verdade, com as suas contas, sem pedir confirmação a cada aposta.</li>
        <li>Apostar por automação pode ir contra os termos da casa e levar a limitação ou bloqueio da conta.</li>
        <li>A senha fica guardada cifrada no servidor, só para o bot entrar. Use uma senha que você não usa em outro lugar.</li>
        <li>Você pode desligar o bot ou apagar a conta a qualquer momento.</li>
      </ul>
      <label class="check"><input type="checkbox" id="bot-terms-ok" /> Entendi e quero usar o bot por minha conta e risco</label>
    </section>
    <section class="box bot-settings">
      <div class="bot-summary" id="bot-summary"></div>
      <div class="bot-issues" id="bot-issues" role="status" hidden></div>
      <span class="targets-label" id="bot-targets-label">Odds aumentadas alvo</span>
      <ul class="targets" id="bot-targets" aria-labelledby="bot-targets-label"></ul>
      <form class="row" id="bot-target-form">
        <label class="field">
          <span>Nova odd alvo</span>
          <input type="text" id="bot-target-odds" inputmode="decimal" placeholder="Ex.: 1,60" autocomplete="off" />
        </label>
        <button type="submit" class="btn" id="bot-save-odds">Adicionar</button>
      </form>
      <p class="hint">Pega as aumentadas com exatamente uma dessas odds, no máximo que a promoção aceitar, até o saldo e o teto da conta.</p>
      <div class="mode">
        <span class="mode-label" id="bot-mode-label">Como o bot escolhe</span>
        <div class="seg" role="radiogroup" aria-labelledby="bot-mode-label">
          <button type="button" role="radio" data-mode="auto" aria-checked="true">Automático</button>
          <button type="button" role="radio" data-mode="manual" aria-checked="false">Manual</button>
        </div>
      </div>
      <p class="hint" id="bot-mode-hint"></p>
      <label class="check" id="bot-filter-row"><input type="checkbox" id="bot-model-filter" /> Só apostar nas que têm valor: ganho esperado de pelo menos <input type="number" id="bot-min-ev" min="0" max="50" step="0.5" inputmode="decimal" style="width:4.5em" aria-label="Ganho esperado mínimo, em %" /> %</label>
    </section>
    <section class="box">
      <div class="box-head">
        <h3>Contas <span class="n" id="bot-acc-count">0</span></h3>
        <div class="box-actions">
          <button type="button" class="btn small ghost" id="bot-refresh-all" title="Entra em todas as contas ativas e atualiza o saldo">Atualizar todas</button>
          <button type="button" class="btn small ghost" id="bot-add-open" aria-expanded="false" aria-controls="bot-add-form">+ Adicionar conta</button>
        </div>
      </div>
      <form id="bot-add-form" class="add-form" autocomplete="off" hidden>
        <label class="field"><span>Site</span><select id="bot-add-site" required></select></label>
        <label class="field"><span>E-mail ou usuário do site</span><input type="text" id="bot-add-login" required maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
        <label class="field"><span>Senha do site</span><input type="password" id="bot-add-pass" required maxlength="200" autocomplete="new-password" /></label>
        <label class="field"><span>Teto por aposta em R$ <em>(opcional)</em></span><input type="number" id="bot-add-max" inputmode="decimal" step="0.01" min="1" placeholder="Sem teto: o máximo da promoção" /></label>
        <div class="add-actions"><button type="submit" class="btn" id="bot-add-submit">Conectar conta</button><button type="button" class="btn ghost" id="bot-add-cancel">Cancelar</button></div>
      </form>
      <div id="bot-accounts"></div>
    </section>
  </div>
  <aside class="bot-side">
    <div class="seg side-switch" role="tablist" aria-label="Painel da direita">
      <button type="button" role="tab" data-view="bets" aria-selected="true" aria-controls="bot-bets-box">Apostas</button>
      <button type="button" role="tab" data-view="live" aria-selected="false" aria-controls="bot-live-box">Ao vivo <span class="n" id="bot-n-live">0</span></button>
      <button type="button" role="tab" data-view="results" aria-selected="false" aria-controls="bot-results-box">Resultados</button>
      <button type="button" role="tab" data-view="rank" aria-selected="false" aria-controls="bot-rank-box">Ranking</button>
      <button type="button" role="tab" data-view="open" aria-selected="false" aria-controls="bot-open-box">Aumentadas <span class="n" id="bot-n-open">0</span></button>
    </div>
    <section class="box" id="bot-open-box" hidden>
      <div class="box-head">
        <h3>Aumentadas abertas</h3>
        <div class="seg" role="tablist" aria-label="Filtrar aumentadas abertas">
          <button type="button" role="tab" data-of="good" aria-selected="true">Boas <span class="n" id="bot-n-good">0</span></button>
          <button type="button" role="tab" data-of="picked" aria-selected="false">Escolhidas <span class="n" id="bot-n-picked">0</span></button>
          <button type="button" role="tab" data-of="all" aria-selected="false">Todas</button>
        </div>
      </div>
      <div class="reasons" id="bot-open-sites" role="group" aria-label="Filtrar por casa"></div>
      <ul class="bets" id="bot-open"></ul>
      <p class="hint">"Apostar" faz o bot apostar essa aumentada em todas as suas contas ativas do site, mesmo no modo manual e fora da odd alvo. Valor = chance × odd aumentada − 1. A chance junta a odd normal sem a margem da casa, as outras casas (quando há) e os jogos recentes. Boa = passa do valor mínimo que você escolheu; sem histórico ou com margem estimada, o mínimo sobe 3 pontos.</p>
    </section>
    <section class="box" id="bot-live-box" hidden>
      <div id="bot-live-body"></div>
    </section>
    <section class="box" id="bot-results-box" hidden>
      <div class="res-controls">
        <div class="seg" role="tablist" aria-label="Período">
          <button type="button" role="tab" data-period="today" aria-selected="false">Hoje</button>
          <button type="button" role="tab" data-period="7" aria-selected="false">7 dias</button>
          <button type="button" role="tab" data-period="30" aria-selected="true">30 dias</button>
          <button type="button" role="tab" data-period="all" aria-selected="false">Tudo</button>
        </div>
        <label class="res-site"><span class="sr">Casa</span><select id="bot-res-site"></select></label>
      </div>
      <div id="bot-res-body"></div>
    </section>
    <section class="box" id="bot-rank-box" hidden>
      <div class="box-head"><h3>Lucro por casa</h3></div>
      <div class="res-controls">
        <div class="seg" role="tablist" aria-label="Período do ranking">
          <button type="button" role="tab" data-rank-period="7" aria-selected="false">7 dias</button>
          <button type="button" role="tab" data-rank-period="30" aria-selected="false">30 dias</button>
          <button type="button" role="tab" data-rank-period="all" aria-selected="true">Tudo</button>
        </div>
        <label class="res-site"><span class="sr">Origem das apostas</span><select id="bot-rank-origin"><option value="">Bot e feitas à mão</option><option value="bot">Só do bot</option><option value="manual">Só feitas à mão</option></select></label>
      </div>
      <div id="bot-rank-body"></div>
    </section>
    <section class="box" id="bot-bets-box">
      <div class="box-head">
        <h3>Apostas</h3>
        <div class="seg" role="tablist" aria-label="Filtrar apostas">
          <button type="button" role="tab" data-f="placed" aria-selected="true">Pegas <span class="n" id="bot-n-placed">0</span></button>
          <button type="button" role="tab" data-f="missed" aria-selected="false">Não pegas <span class="n" id="bot-n-missed">0</span></button>
          <button type="button" role="tab" data-f="all" aria-selected="false">Todas</button>
        </div>
      </div>
      <label class="check closed-toggle" id="bot-closed-wrap" hidden><input type="checkbox" id="bot-show-closed" /> Mostrar pendentes encerradas <span class="n" id="bot-n-closed">0</span></label>
      <p class="totals" id="bot-totals"></p>
      <div class="reasons" id="bot-bet-sites" role="group" aria-label="Filtrar apostas por casa"></div>
      <div class="reasons" id="bot-reasons"></div>
      <ul class="bets" id="bot-bets"></ul>
      <p class="hint">Últimos 7 dias. "Não pegas" mostra as recusadas pela casa, as que ainda vão ser tentadas de novo e as aumentadas abertas agora que ficaram de fora pelo seu ajuste.</p>
    </section>
  </aside>
</div>`;

  let state = null;
  let filter = 'placed';
  /** Mostrar as pendentes cuja aumentada já fechou na casa (o bot não tenta mais) */
  let showClosed = false;
  /** Casa escolhida em "Apostas" (null = todas) */
  let betSite = null;
  let view = null;
  let openFilter = 'good';
  /** Depósito/saque aberto num cartão: { id, kind: 'deposit'|'withdraw', pix, txId, expiresAt, status, needsDocument } */
  let money = null;
  /** Contas com "Configurar" aberto (sobrevive à atualização periódica) */
  const openCfg = new Set();
  /** Filtro de motivo na lista de não pegas */
  let reasonFilter = null;
  /** Casa escolhida em "Aumentadas" (null = todas) */
  let openSite = null;
  /** Painel "Resultados": linhas do servidor, período ('today', '7', '30', 'all') e casa escolhida */
  let results = null;
  /** Painel "Ao vivo": apostas que a casa ainda não fechou, de qualquer data */
  let liveRows = null;
  let liveSeq = 0;
  let resPeriod = '30';
  /** Calendário das encerradas: mês aberto ("2026-12") e dia ("2026-12-21") escolhidos; null = o mais recente */
  let calMonth = null;
  let calDay = null;
  let resSite = null;
  let resChecking = false;
  let resSeq = 0;
  /** Painel "Ranking": linhas do servidor, período ('7', '30', 'all') e origem ('', 'bot', 'manual') */
  let rankRows = null;
  let rankPeriod = 'all';
  let rankOrigin = '';
  let rankSeq = 0;
  let moneyTimer;
  let mounted = false;
  let timer;

  function showMsg(text, ok = false) {
    const el = $('bot-err');
    el.textContent = text;
    el.classList.toggle('ok', ok);
    el.hidden = !text;
    clearTimeout(showMsg.t);
    if (text) showMsg.t = setTimeout(() => (el.hidden = true), ok ? 4000 : 10000);
  }

  async function api(name, body) {
    const res = await fetch(
      `/api/${name}`,
      body === undefined
        ? { credentials: 'same-origin' }
        : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    );
    if (res.status === 401) return void (location.href = '/login');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `erro ${res.status}`);
    return data;
  }

  const siteName = (id) => state?.sites.find((s) => s.id === id)?.name ?? id;
  const siteUrl = (id) => state?.sites.find((s) => s.id === id)?.url ?? '#';
  const icon = (site, size = 20) => `<img class="book-ico" src="/icons/books/${esc(site)}.png" width="${size}" height="${size}" alt="" loading="lazy" />`;

  /**
   * Por que o bot não está apostando: contas com erro ou pausadas e as tentativas que falharam desde a
   * última aposta feita (últimas 24 h), agrupadas por motivo, a mais recente primeiro.
   */
  function botIssues() {
    const out = [];
    for (const a of state.accounts) {
      if (a.status && a.status !== 'ok' && (a.enabled || /pausada/.test(a.status)))
        out.push({ site: a.site, reason: a.status.replace(/^erro: /, ''), where: `conta ${a.login} na ${siteName(a.site)}`, at: a.statusAt ?? null, n: 1 });
    }
    const since = Math.max(Date.now() - 86_400_000, ...state.bets.filter((b) => b.status === 'placed').map((b) => b.at));
    const groups = new Map();
    for (const b of state.bets) {
      if (b.at <= since || !(b.status === 'failed' || (b.status === 'pending' && b.active !== false))) continue;
      const key = `${b.site}|${reasonKey(b)}`;
      const g = groups.get(key);
      if (g) {
        g.n++;
        continue;
      }
      const acc = state.accounts.find((x) => x.id === b.accountId);
      groups.set(key, { site: b.site, reason: b.reason || LABEL[b.status], where: `${b.eventName} · ${siteName(b.site)}${acc ? ` (${acc.login})` : ''}`, at: b.at, n: 1 });
    }
    return [...out, ...[...groups.values()].sort((x, y) => y.at - x.at)].slice(0, 5);
  }

  function renderSettings() {
    const s = state.settings;
    $('bot-on').checked = s.enabled;
    $('bot-on-label').textContent = s.enabled ? 'Ligado' : 'Desligado';
    $('bot-terms').hidden = !!s.termsAt;
    const only = s.targetOdds.length === 1;
    $('bot-targets').innerHTML = s.targetOdds
      .map((t) => {
        const v = odd(t);
        return `<li><strong>${v}</strong><button type="button" data-remove-target="${t}" aria-label="Remover odd ${v}"${only ? ' disabled title="Deixe pelo menos uma odd"' : ''}>×</button></li>`;
      })
      .join('');
    const accs = state.accounts;
    const live = accs.filter((a) => a.enabled && a.status === 'ok').length;
    const total = accs.reduce((sum, a) => sum + balOf(a), 0);
    const issues = botIssues();
    const stuck = s.enabled && issues.length > 0;
    $('bot-summary').innerHTML = `
      <div><small>Status</small><strong class="${stuck ? 'warn' : s.enabled ? 'on' : ''}">${s.enabled ? (stuck ? 'Com falhas' : 'Apostando') : 'Parado'}</strong></div>
      <div><small>Contas ativas</small><strong>${live} de ${accs.length}</strong></div>
      <div><small>Saldo somado</small><strong data-bal="total">${brl(total)}</strong></div>`;
    $('bot-issues').hidden = !issues.length;
    $('bot-issues').innerHTML = issues.length
      ? `<strong>Não deu para apostar</strong><ul>${issues
          .map(
            (i) => `<li>${icon(i.site, 16)}<span><b>${esc(i.reason)}</b>${i.n > 1 ? ` <span class="n">${i.n}x</span>` : ''}<small>${esc(i.where)}${i.at ? ` · ${when(i.at)}` : ''}</small></span></li>`,
          )
          .join('')}</ul>`
      : '';
    for (const b of document.querySelectorAll('#tab-bot [data-mode]')) b.setAttribute('aria-checked', String(b.dataset.mode === s.mode));
    $('tab-bot').classList.toggle('manual', s.mode === 'manual');
    $('bot-mode-hint').textContent =
      s.mode === 'manual'
        ? 'Manual: o bot só aposta nas aumentadas que você escolher em "Aumentadas", sozinho e no máximo da promoção.'
        : 'Automático: o bot aposta nas aumentadas com uma das odds alvo. Você também pode escolher outras à mão.';
    $('bot-filter-row').hidden = s.mode === 'manual' || !state.model;
    $('bot-model-filter').checked = s.modelFilter;
    if (document.activeElement !== $('bot-min-ev')) $('bot-min-ev').value = s.minEv;
    $('bot-min-ev').disabled = !s.modelFilter;
    const sel = $('bot-add-site');
    if (!sel.options.length) sel.innerHTML = state.sites.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  }

  function statusOf(a) {
    if (!a.status) return '<span class="acc-status">ainda não testada</span>';
    if (a.status === 'ok') return '<span class="acc-status ok">conectada</span>';
    return `<span class="acc-status bad">${esc(a.status)}</span>`;
  }

  const DEP_STATUS = { Pending: 'Aguardando o pagamento…', Approved: 'Depósito aprovado. O saldo já foi atualizado.', Expired: 'O PIX expirou. Gere outro.', Refused: 'Depósito recusado pelo site.', Removed: 'Depósito cancelado.' };

  /** SVG do QR gerado pelo servidor (só aceita um <svg> simples, sem script nem eventos). */
  const safeSvg = (svg) => typeof svg === 'string' && /^\s*<svg[\s>]/.test(svg) && !/<script|\son\w+=|javascript:/i.test(svg);

  /** Painel de depósito ou saque dentro do cartão da conta. */
  function moneyPanel(a) {
    if (!money || money.id !== a.id) return '';
    if (money.kind === 'withdraw') {
      return `<div class="bot-money" data-money>
  <p class="bot-money-title">Sacar</p>
  <div class="row">
    <label class="field"><span>Valor (R$)</span><input type="number" step="0.01" min="1" inputmode="decimal" data-w-value value="${a.balance != null && a.balance >= 1 ? Math.floor(a.balance * 100) / 100 : ''}" /></label>
    <button type="button" class="btn" data-act="w-send">Sacar</button>
    <button type="button" class="btn ghost" data-act="money-close">Cancelar</button>
  </div>
  <p class="hint">O PIX vai para o CPF do titular da conta no ${esc(siteName(a.site))}. O bot não aceita outra chave, por segurança.</p>
</div>`;
    }
    if (money.pix) {
      const st = money.status ?? 'Pending';
      const left = Math.max(0, Math.round((money.expiresAt - Date.now()) / 60000));
      return `<div class="bot-money" data-money>
  <p class="bot-money-title">Depósito de ${brl(money.value)}</p>
  ${safeSvg(money.qr) ? `<div class="pix-qr" role="img" aria-label="QR code do PIX de ${brl(money.value)}">${money.qr}</div><p class="hint pix-or">Escaneie no app do banco ou use o copia e cola:</p>` : ''}
  <textarea class="pix" readonly rows="3" aria-label="Código PIX copia e cola">${esc(money.pix)}</textarea>
  <div class="row">
    <button type="button" class="btn" data-act="pix-copy">Copiar código</button>
    <button type="button" class="btn ghost" data-act="money-close">${st === 'Pending' ? 'Fechar' : 'Concluir'}</button>
  </div>
  <p class="hint money-status ${st === 'Approved' ? 'ok' : st === 'Pending' ? '' : 'bad'}" data-dep-status role="status">${DEP_STATUS[st] ?? esc(st)}${st === 'Pending' ? ` Vale por cerca de ${left} min.` : ''}</p>
</div>`;
    }
    return `<div class="bot-money" data-money>
  <p class="bot-money-title">Depositar por PIX</p>
  <div class="row">
    <label class="field"><span>Valor (R$)</span><input type="number" step="0.01" min="1" inputmode="decimal" data-d-value value="${money.value ?? ''}" /></label>
    ${money.needsDocument ? '<label class="field"><span>CPF do titular</span><input type="text" inputmode="numeric" maxlength="14" data-d-doc autocomplete="off" /></label>' : ''}
    <button type="button" class="btn" data-act="d-send">Gerar PIX</button>
    <button type="button" class="btn ghost" data-act="money-close">Cancelar</button>
  </div>
  ${money.needsDocument ? '<p class="hint">O site pede o CPF do titular da conta para o primeiro depósito.</p>' : ''}
</div>`;
  }

  function accountCard(a) {
    const busy = money?.id === a.id;
    return `<li class="acc ${a.enabled ? '' : 'off'}" data-id="${a.id}">
  <div class="acc-top">
    <div class="acc-id"><span class="acc-name">${esc(a.login)}</span>${statusOf(a)}</div>
    <label class="switch" title="Usar esta conta"><input type="checkbox" data-act="toggle" ${a.enabled ? 'checked' : ''} aria-label="Usar a conta ${esc(a.login)}" /><span class="track"><span class="thumb"></span></span></label>
  </div>
  <div class="acc-balance"><small>Saldo</small><strong data-bal="acc-${a.id}">${brl(a.balance == null && !a.pending ? null : balOf(a))}</strong>${a.pending ? `<small class="acc-pending" title="Já bateu no jogo; a casa ainda vai pagar">inclui ${brl(a.pending)} a receber</small>` : ''}<small>Teto por aposta: ${a.maxStake == null ? 'máximo da promoção' : brl(a.maxStake)}</small></div>
  <div class="acc-money-btns">
    <button type="button" class="btn small" data-act="deposit" aria-expanded="${busy && money.kind === 'deposit'}">Depositar</button>
    <button type="button" class="btn small ghost" data-act="withdraw" aria-expanded="${busy && money.kind === 'withdraw'}">Sacar</button>
  </div>
  ${moneyPanel(a)}
  <details class="acc-more" data-cfg ${openCfg.has(a.id) ? 'open' : ''}>
    <summary>Configurar conta</summary>
    <div class="acc-actions">
      <label class="field"><span>Teto por aposta (R$)</span><input type="number" step="0.01" min="1" inputmode="decimal" data-max placeholder="Vazio = sem teto" value="${a.maxStake ?? ''}" /></label>
      <button type="button" class="btn small ghost" data-act="max">Salvar teto</button>
    </div>
    <div class="acc-actions">
      <button type="button" class="btn small ghost" data-act="test">Testar login</button>
      <button type="button" class="btn small ghost" data-act="pass">Trocar senha</button>
      <button type="button" class="btn small danger" data-act="remove">Remover</button>
    </div>
  </details>
</li>`;
  }

  function renderAccounts(force = false) {
    const list = state.accounts;
    $('bot-acc-count').textContent = list.length;
    // Não redesenha com um campo em edição ou um depósito/saque aberto (a atualização periódica apagaria o que foi digitado).
    if (!force && ($('bot-accounts').contains(document.activeElement) || money)) return;
    if (!list.length) {
      $('bot-accounts').innerHTML = '<p class="bot-empty">Nenhuma conta ainda. Toque em "Adicionar conta" para conectar a primeira.</p>';
      return;
    }
    // Uma seção por casa, na ordem da lista de sites.
    const groups = state.sites.map((site) => ({ site, accs: list.filter((a) => a.site === site.id) })).filter((g) => g.accs.length);
    $('bot-accounts').innerHTML = groups
      .map(
        (g) => `<section class="house" aria-label="${esc(g.site.name)}">
  <header class="house-head">${icon(g.site.id, 28)}<strong>${esc(g.site.name)}</strong><span class="n">${g.accs.length}</span>
    <span class="house-bal" data-bal="site-${esc(g.site.id)}">${brl(g.accs.reduce((sum, a) => sum + balOf(a), 0))}</span>
    <a class="house-link" href="${esc(g.site.url)}" target="_blank" rel="noopener">Abrir site</a></header>
  <ul class="accounts">${g.accs.map(accountCard).join('')}</ul>
</section>`,
      )
      .join('');
  }

  /** Pendente cuja aumentada saiu da casa (expirou, o jogo começou ou a casa tirou): o bot não tenta mais. */
  const isClosed = (b) => b.status === 'pending' && b.active === false;

  /** Pega que a casa já fechou (green, red, anulada, cashout): sai de "Apostas" e fica só em "Resultados". */
  /** O ao vivo já decidiu (bateu ou estourou): conta como resolvida antes de a casa pagar. */
  const decidedLive = (b) => b.live?.state === 'won' || b.live?.state === 'lost';
  const isSettled = (b) => b.status === 'placed' && ((b.result != null && b.result !== 'open') || decidedLive(b));
  /** Saldo com o que já bateu e a casa ainda vai pagar. */
  const balOf = (a) => (a.balance || 0) + (a.pending || 0);

  function betItems() {
    const live = state.bets.filter((b) => !isSettled(b));
    const closed = live.filter(isClosed);
    const bets = showClosed ? live : live.filter((b) => !isClosed(b));
    const placed = bets.filter((b) => b.status === 'placed');
    const ignored = state.ignored.map((x) => ({ ...x, status: 'ignored', at: null, stake: null, accountId: null, active: true }));
    const missed = [...bets.filter((b) => b.status !== 'placed'), ...ignored];
    return { placed, missed, all: [...bets, ...ignored], closed };
  }

  const LABEL = { placed: 'Pega', failed: 'Não pega', pending: 'Vai tentar de novo', skipped: 'Não pega', ignored: 'Fora do ajuste' };
  /** Motivo agrupado (sem números variáveis): "odd diferente do alvo (1.50)" -> "odd diferente do alvo" */
  const reasonKey = (b) => String(b.reason ?? LABEL[b.status] ?? '').replace(/\s*\(.*\)\s*$/, '').replace(/^odd [\d.,]+ /, 'odd ');

  function renderBets() {
    const groups = betItems();
    $('bot-closed-wrap').hidden = !groups.closed.length || filter === 'placed';
    $('bot-n-closed').textContent = groups.closed.length;
    $('bot-show-closed').checked = showClosed;
    $('bot-n-placed').textContent = groups.placed.length;
    if (!liveRows) $('bot-n-live').textContent = new Set(groups.placed.map((b) => b.listingId)).size;
    $('bot-n-missed').textContent = groups.missed.length;
    // Filtro por casa (dentro de Pegas/Não pegas/Todas)
    $('bot-bet-sites').innerHTML = siteChips(groups[filter], betSite);
    const inSite = (list) => (betSite ? list.filter((b) => b.site === betSite) : list);
    const placed = inSite(groups.placed);
    const total = placed.reduce((s, b) => s + (b.stake || 0), 0);
    const ret = placed.reduce((s, b) => s + (b.stake || 0) * b.odds, 0);
    $('bot-totals').innerHTML = filter !== 'missed' && placed.length ? `Apostado <b>${brl(total)}</b> · retorno possível <b>${brl(ret)}</b>` : '';
    // Não pegas: resumo por motivo, clicável para filtrar.
    let items = inSite(groups[filter]);
    if (filter === 'missed' && items.length) {
      const counts = new Map();
      for (const b of items) counts.set(reasonKey(b), (counts.get(reasonKey(b)) ?? 0) + 1);
      if (reasonFilter && !counts.has(reasonFilter)) reasonFilter = null;
      $('bot-reasons').innerHTML = [...counts]
        .sort((x, y) => y[1] - x[1])
        .map(([k, n]) => `<button type="button" class="reason" data-reason="${esc(k)}" aria-pressed="${reasonFilter === k}">${esc(k)} <span class="n">${n}</span></button>`)
        .join('');
      if (reasonFilter) items = items.filter((b) => reasonKey(b) === reasonFilter);
    } else $('bot-reasons').innerHTML = '';
    const accName = (id) => state.accounts.find((x) => x.id === id)?.login ?? '';
    const card = (b) => `<li class="bet ${b.status}${isClosed(b) ? ' closed' : ''}">
  <div class="bet-ev"><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.eventName)}</a></div>
  <div class="bet-odds"><strong>${odd(b.odds)}</strong>${b.stake != null && b.status === 'placed' ? `<small>${brl(b.stake)}</small>` : ''}</div>
  <div class="bet-sel">${esc(b.market)} · ${esc(b.selection)}</div>
  <div class="bet-foot">${isClosed(b) ? '<span class="tag closed">Encerrada</span>' : `<span class="tag ${b.status}">${LABEL[b.status] ?? b.status}</span>`}${b.reason ? `<span>${esc(b.reason)}</span>` : ''}${b.accountId ? `<span>${esc(accName(b.accountId))}</span>` : ''}${b.at ? `<span>${when(b.at)}</span>` : b.startTime ? `<span>jogo ${when(b.startTime)}</span>` : ''}</div>
</li>`;
    // Pegas: o título de cada casa traz quanto foi apostado nela.
    const staked = (list) => {
      const v = list.filter((b) => b.status === 'placed').reduce((sum, b) => sum + (b.stake || 0), 0);
      return v ? `<small class="house-sum">${brl(v)}</small>` : '';
    };
    $('bot-bets').innerHTML = items.length
      ? bySiteHtml(items.slice(0, 300), card, staked)
      : betSite
        ? `<li class="bot-empty">Nada na ${esc(siteName(betSite))} neste filtro.</li>`
        : `<li class="bot-empty">${filter === 'placed' ? (state.bets.some(isSettled) ? 'Nenhuma aposta em aberto. As já resolvidas ficam em Resultados.' : 'Nenhuma aposta feita ainda.') : 'Nada por aqui.'}</li>`;
  }

  const pct = (v, digits = 0) => (v == null ? '—' : `${(v * 100).toFixed(digits).replace('.', ',')}%`);
  const VERDICT = { boa: 'Boa', neutra: 'Neutra', fraca: 'Fraca' };

  function analysisHtml(a) {
    if (!a) return '<div class="an pending">Analisando…</div>';
    const form = a.form && (a.form.home || a.form.away) ? `<span class="an-form" title="Últimos 5 jogos, mais recente à esquerda">forma ${esc(a.form.home || '—')} x ${esc(a.form.away || '—')}</span>` : '';
    // Mesma regra do bot automático (`blocked` = por que ele não pega).
    const none = !a.signals;
    const cls = none ? 'none' : a.blocked ? 'fraca' : 'boa';
    const ev = a.ev == null ? '' : `${a.ev >= 0 ? '+' : ''}${pct(a.ev, 1)}`;
    return `<div class="an ${cls}">
  <span class="tag v-${cls}">${none ? 'Sem análise' : a.blocked ? 'Fora da regra' : 'Boa'}</span>
  ${none ? '' : `<span>valor <strong>${ev}</strong> · chance ${pct(a.p)}</span>`}
  <span>${a.pHist == null ? 'sem histórico' : `bateu ${pct(a.pHist)} em ${a.histGames} jogos`}</span>
  ${form}
</div>${a.blocked && !none ? `<p class="an-notes">${esc(a.blocked.replace(/^modelo: /, ''))}</p>` : ''}${a.notes?.length ? `<p class="an-notes">${a.notes.slice(0, 3).map(esc).join(' · ')}</p>` : ''}`;
  }

  function openItems() {
    const all = state.open ?? [];
    return { all, good: all.filter((o) => o.analysis && !o.analysis.blocked), picked: all.filter((o) => o.picked) };
  }

  /** Ordem das casas: a da lista de sites (casas fora da lista no fim) */
  const siteRank = (id) => {
    const i = state.sites.findIndex((x) => x.id === id);
    return i < 0 ? state.sites.length : i;
  };

  /** Botões de filtro por casa ("Todas as casas" + uma por casa, com a contagem). */
  function siteChips(all, selected) {
    const counts = new Map();
    for (const o of all) counts.set(o.site, (counts.get(o.site) ?? 0) + 1);
    if (selected && !counts.has(selected)) counts.set(selected, 0);
    if (!all.length && !selected) return '';
    const chip = (id, label, n) => `<button type="button" class="reason" data-site="${esc(id)}" aria-pressed="${(selected ?? '') === id}">${label} <span class="n">${n}</span></button>`;
    return (
      chip('', 'Todas as casas', all.length) +
      [...counts]
        .sort((x, y) => siteRank(x[0]) - siteRank(y[0]))
        .map(([id, n]) => chip(id, `${icon(id, 16)} ${esc(siteName(id))}`, n))
        .join('')
    );
  }

  /** Lista dividida por casa: um título (ícone, nome, contagem e um extra opcional) e os cartões. */
  function bySiteHtml(items, card, extra = () => '') {
    const groups = new Map();
    for (const o of items) groups.set(o.site, [...(groups.get(o.site) ?? []), o]);
    return [...groups]
      .sort((x, y) => siteRank(x[0]) - siteRank(y[0]))
      .map(
        ([site, list]) => `<li class="bet-house" aria-label="${esc(siteName(site))}">
  <h4>${icon(site, 20)}<span>${esc(siteName(site))}</span><span class="n">${list.length}</span>${extra(list)}</h4>
  <ul class="bets">${list.map(card).join('')}</ul>
</li>`,
      )
      .join('');
  }

  function renderOpen() {
    const g = openItems();
    $('bot-n-open').textContent = g.all.length;
    $('bot-n-good').textContent = g.good.length;
    $('bot-n-picked').textContent = g.picked.length;
    const all = g[openFilter];
    // Filtro por casa: contagem de cada casa dentro do filtro atual (Boas/Escolhidas/Todas).
    $('bot-open-sites').innerHTML = siteChips(all, openSite);
    const items = openSite ? all.filter((o) => o.site === openSite) : all;
    const hasAcc = (site) => state.accounts.some((a) => a.site === site && a.enabled);
    const card = (o) => {
            const btn = o.placed
              ? `<span class="tag placed">Apostada em ${o.placed} de ${o.accounts} conta${o.accounts > 1 ? 's' : ''}</span>`
              : !hasAcc(o.site)
                ? `<span class="muted">Sem conta ativa da ${esc(siteName(o.site))}</span>`
                : o.picked
                  ? '<button type="button" class="btn small ghost" data-pick="off">Escolhida · desfazer</button>'
                  : '<button type="button" class="btn small" data-pick="on">Apostar</button>';
            return `<li class="bet open ${o.picked ? 'picked' : ''}" data-listing="${esc(o.listingId)}">
  <div class="bet-ev"><a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.eventName)}</a></div>
  <div class="bet-odds">${o.baseOdds ? `<small class="was">${odd(o.baseOdds)}</small>` : ''}<strong>${odd(o.odds)}</strong></div>
  <div class="bet-sel">${esc(o.market)} · ${esc(o.selection)}</div>
  <div class="bet-an">${analysisHtml(o.analysis)}</div>
  <div class="bet-foot">${o.startTime ? `<span>jogo ${when(o.startTime)}</span>` : ''}<span class="bet-act">${btn}</span></div>
</li>`;
    };
    $('bot-open').innerHTML = items.length
      ? bySiteHtml(items.slice(0, 200), card)
      : openSite
        ? `<li class="bot-empty">Nada na ${esc(siteName(openSite))} neste filtro agora.</li>`
        : `<li class="bot-empty">${openFilter === 'good' ? 'Nenhuma aumentada aberta com análise boa agora.' : openFilter === 'picked' ? 'Você ainda não escolheu nenhuma.' : 'Nenhuma aumentada aberta nos sites do bot.'}</li>`;
  }

  function setView(v) {
    view = v;
    for (const b of document.querySelectorAll('#tab-bot [data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === v));
    $('bot-open-box').hidden = v !== 'open';
    $('bot-bets-box').hidden = v !== 'bets';
    $('bot-live-box').hidden = v !== 'live';
    $('bot-results-box').hidden = v !== 'results';
    if (v === 'live') loadLive();
    $('bot-rank-box').hidden = v !== 'rank';
    if (v === 'rank') loadRank();
    if (v === 'results') loadResults(!results);
    syncLive();
  }

  function render() {
    renderSettings();
    renderAccounts();
    renderBets();
    renderOpen();
    if (!view) setView('bets');
  }

  async function load() {
    try {
      state = await api('bot');
      if (state) render();
      if (state && view === 'live') loadLive();
      if (state && view === 'results') loadResults(false);
      if (state && view === 'rank') loadRank();
    } catch (err) {
      showMsg(err.message);
    }
  }

  async function act(fn, okText) {
    try {
      const r = await fn();
      if (r?.test && !r.test.ok) showMsg(`Login falhou: ${r.test.message}`);
      else if (okText) {
        const text = typeof okText === 'function' ? okText(r) : okText;
        if (text) showMsg(text, true);
      }
      await load();
      return r;
    } catch (err) {
      showMsg(err.message);
    }
  }

  // ---------------------------------------------------------------- resultados

  const RES = { green: 'Green', red: 'Red', open: 'Em aberto', void: 'Anulada', cashout: 'Cashout', rejected: 'Recusada' };
  const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${brl(Math.abs(v))}`;
  const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const vsName = (s) => s.replace(/\s+vs\.?\s+/i, ' x ');
  const hhmm = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const scoreText = (s) => (s ? s.replace(':', ' x ') : '');

  /** Início do período escolhido (ms; 0 = tudo). "Hoje" começa à meia-noite. */
  function periodStart() {
    if (resPeriod === 'all') return 0;
    if (resPeriod === 'today') return new Date().setHours(0, 0, 0, 0);
    return Date.now() - Number(resPeriod) * 86_400_000;
  }

  /** Busca as pegas do período; `check` pede para o servidor conferir antes na casa (mais lento). */
  async function loadResults(check) {
    const seq = ++resSeq;
    if (check) {
      resChecking = true;
      renderResults();
    }
    try {
      const r = await api('bot-results', { since: periodStart(), check });
      if (seq === resSeq) results = r.rows;
    } catch (err) {
      showMsg(err.message);
    }
    if (check) resChecking = false;
    if (seq === resSeq) renderResults();
  }

  /** Apostas em andamento. Na primeira vez mostra o que já sabe e depois confere na casa (mais lento). */
  async function loadLive() {
    const first = !liveRows;
    const seq = ++liveSeq;
    if (first) renderLive();
    try {
      for (const check of first ? [false, true] : [false]) {
        const r = await api('bot-results', { since: 0, open: true, check });
        if (seq !== liveSeq || !r) return;
        liveRows = r.rows;
        renderLive();
      }
    } catch (err) {
      if (seq !== liveSeq) return;
      showMsg(err.message);
      if (!liveRows) $('bot-live-body').innerHTML = '<p class="bot-empty">Não deu para carregar as apostas em andamento. Tenta de novo em 30 segundos.</p>';
    }
  }

  function renderLive() {
    const body = $('bot-live-body');
    if (!liveRows) {
      body.innerHTML = '<p class="bot-empty">Carregando…</p>';
      return;
    }
    const open = groupBets(liveRows).filter((g) => g.result === 'open');
    $('bot-n-live').textContent = open.length;
    const scroll = body.querySelector('.live-scroll')?.scrollTop ?? 0;
    body.innerHTML = `<div class="live-scroll">${openHtml(open) || '<p class="bot-empty">Nenhuma aposta em andamento agora. As que já terminaram ficam em Resultados.</p>'}</div>`;
    body.querySelector('.live-scroll').scrollTop = scroll;
  }

  /** A mesma aposta em várias contas vira uma linha só, com os valores somados. */
  function groupBets(rows) {
    const map = new Map();
    for (const r of rows) {
      const key = `${r.listingId}|${r.result}`;
      const stake = r.stake || 0;
      const g = map.get(key);
      if (!g) {
        map.set(key, { ...r, stake, ret: stake * r.odds, accounts: [r.account] });
        continue;
      }
      g.stake += stake;
      g.ret += stake * r.odds;
      g.profit = g.profit == null || r.profit == null ? null : g.profit + r.profit;
      g.accounts.push(r.account);
      g.at = Math.max(g.at, r.at);
      g.live ??= r.live;
      g.score ??= r.score;
      g.checkedAt = Math.max(g.checkedAt ?? 0, r.checkedAt ?? 0) || null;
      g.provisional ||= r.provisional;
    }
    return [...map.values()];
  }

  /** Lucro grande, barra de green contra red e o acerto. */
  function summaryHtml(done) {
    if (!done.length) return `<div class="res-sum"><span class="res-k">Lucro</span><p class="res-none">Nenhuma aposta encerrada ${resPeriod === 'today' ? 'hoje' : 'neste período'} ainda.</p></div>`;
    const settled = done.filter((g) => g.profit != null);
    const staked = settled.reduce((s, g) => s + g.stake, 0);
    const profit = settled.reduce((s, g) => s + g.profit, 0);
    const green = done.filter((g) => g.result === 'green').length;
    const red = done.filter((g) => g.result === 'red').length;
    const other = done.length - green - red;
    return `<div class="res-sum">
  <div class="res-sum-top">
    <div><span class="res-k">Lucro</span><strong class="res-big ${tone(profit)}">${signed(profit)}</strong></div>
    ${staked ? `<div class="res-roi"><b class="${tone(profit)}">${profit < 0 ? '−' : profit > 0 ? '+' : ''}${pct(Math.abs(profit) / staked, 1)}</b><span>sobre ${brl(staked)}</span></div>` : ''}
  </div>
  ${green + red ? `<div class="res-split" role="img" aria-label="${green} green e ${red} red"><i class="g" style="flex-grow:${green}"></i><i class="r" style="flex-grow:${red}"></i></div>` : ''}
  <p class="res-counts"><span><b class="up">${green}</b> green</span><span><b class="down">${red}</b> red</span>${green + red ? `<span><b>${pct(green / (green + red))}</b> de acerto</span>` : ''}${other ? `<span>${other} anulada${other > 1 ? 's' : ''} ou cashout</span>` : ''}</p>
</div>`;
  }

  const accountsHtml = (g) => (g.accounts.length > 1 ? ` · <span title="${esc(g.accounts.join(', '))}">${g.accounts.length} contas</span>` : '');

  // ---------------------------------------------------------------- ao vivo em tempo real

  /** Último ao vivo de cada aumentada vindo do websocket: { live, recv } (recv = quando chegou aqui). */
  const liveNow = new Map();
  /** Em andamento na tela: aumentada -> grupo (para trocar só o item quando o ao vivo muda) */
  const openGroups = new Map();
  let liveTick;
  let endTimer;

  /** A aba Ao vivo está na tela: o servidor manda o ao vivo (preferência do websocket). */
  const liveWanted = () => mounted && !$('tab-bot').hidden && view === 'live' && !document.hidden;

  /** Segundos do cronômetro agora (corre a partir de quando o ao vivo chegou). */
  function timerSecs(t, recv) {
    if (!t) return null;
    const run = t.running ? (Date.now() - recv) / 1000 : 0;
    return Math.max(0, t.mode === 'down' ? t.secs - run : t.secs + run);
  }
  const mmss = (secs) => {
    const s = Math.floor(secs);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  /** Selo do jogador de basquete: em quadra (verde, pulsando) ou no banco. */
  const courtHtml = (l) =>
    l?.court ? `<span class="ri-court ${l.court}" role="status"><i aria-hidden="true"></i>${l.court === 'on' ? 'Em quadra' : 'No banco'}</span>` : '';

  /** "Jalen Suggs (ORL) mais 3,5" -> "Jalen Suggs" */
  const playerName = (g) => String(g.selection ?? g.label ?? '').replace(/\s*\(.*$/, '').replace(/\s+(mais|menos)\b.*$/i, '').trim();

  function liveStatusHtml(g, now) {
    const l = g.live;
    if (l && (l.text || l.score)) {
      if (!l.text) return '';
      return `<div class="ri-live ${esc(l.state)}"><span class="ri-live-text">${esc(l.text)}</span>${courtHtml(l)}</div>`;
    }
    const msg =
      g.startTime && g.startTime > now
        ? `Começa ${when(g.startTime)}`
        : g.startTime && now - g.startTime > 4 * 3_600_000
          ? 'Aguardando a casa fechar a aposta'
          : liveWanted()
            ? 'Procurando o jogo ao vivo…'
            : g.checkedAt
              ? 'Sem acompanhamento ao vivo deste mercado'
              : 'Aguardando a primeira conferência';
    return `<div class="ri-live wait"><span>${msg}</span></div>`;
  }

  /** "2º tempo 67:12", com o cronômetro num elemento próprio (corre sozinho). */
  function liveClockHtml(g) {
    const l = g.live;
    const t = l?.timer;
    if (!l?.clock && !t) return '';
    const recv = g.liveRecv ?? Date.now();
    const label = t ? (l.clock ?? '').replace(/\s*\d+'$/, '') : l.clock;
    const clock = t
      ? `<span class="ri-timer${t.running ? ' run' : ''}" data-mode="${t.mode}" data-secs="${t.secs}" data-run="${t.running ? 1 : 0}" data-recv="${recv}">${mmss(timerSecs(t, recv))}</span>`
      : '';
    return `<span class="ri-clock">${esc(label)}${label && clock ? ' ' : ''}${clock}</span>`;
  }

  /** O que vai no meio do anel: [grande, pequeno, quanto do anel encher (0 a 1)]. */
  function ringOf(g, now) {
    const l = g.live;
    if (l?.current != null && l.target != null) {
      // "Menos de": o alvo é o máximo que ainda serve.
      return [l.current, `${l.state === 'ahead' ? 'máx.' : 'de'} ${l.target}`, l.target > 0 ? Math.min(1, l.current / l.target) : l.current > 0 ? 1 : 0];
    }
    if (l?.state === 'won') return ['✓', 'bateu', 1];
    if (l?.state === 'lost') return ['✕', 'não bateu', 1];
    const lead = /^(vencendo|perdendo) por (\d+)/.exec(l?.text ?? '');
    if (lead) return [`${lead[1] === 'vencendo' ? '+' : '−'}${lead[2]}`, lead[1], 0];
    if (l?.text === 'empatado') return ['=', 'empate', 0];
    if (l?.text && l.state === 'ahead') return ['✓', 'por enquanto', 0];
    if (l?.text && l.state === 'behind') return ['…', 'ainda não', 0];
    if (!l && g.startTime > now) {
      const d = new Date(g.startTime);
      return [hhmm(d), d.toDateString() === new Date(now).toDateString() ? 'hoje' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), 0];
    }
    return ['–', '', 0];
  }

  /** Placar do jogo com o anel da aposta no meio: pontos de cada time dos lados, relógio embaixo do anel. */
  function boardHtml(g, now) {
    const [big, small, fill] = ringOf(g, now);
    const text = String(big);
    const ring = `<div class="sb-ring" aria-hidden="true"><svg viewBox="0 0 84 84"><circle cx="42" cy="42" r="37"/><circle class="v" cx="42" cy="42" r="37" pathLength="100" style="stroke-dasharray:${(fill * 100).toFixed(0)} 100"${fill ? '' : ' visibility="hidden"'}/></svg><div><strong class="${text.includes(':') ? 'long' : g.live && g.live.target == null ? 'tone' : ''}">${esc(text)}</strong><small>${esc(small)}</small></div></div>`;
    const mid = `<div class="sb-mid">${ring}${liveClockHtml(g)}</div>`;
    const teams = g.eventName.split(/\s+vs\.?\s+/i);
    const raw = g.live?.score ?? g.score;
    const sc = /^(\d+):(\d+)$/.exec(raw ?? '');
    if (teams.length !== 2) {
      return `<div class="sb solo"><span class="sb-name">${esc(g.eventName)}${raw ? ` · ${esc(scoreText(raw))}` : ''}</span>${mid}</div>`;
    }
    const n = sc ? [Number(sc[1]), Number(sc[2])] : null;
    const side = (i) => `<div class="sb-side${n && n[i] > n[1 - i] ? ' lead' : ''}"><span class="sb-num"><b class="ri-score">${n ? n[i] : '–'}</b></span><span class="sb-name" title="${esc(teams[i])}">${esc(teams[i])}</span></div>`;
    return `<div class="sb ${esc(g.live?.state ?? 'wait')}">${side(0)}${mid}${side(1)}</div>`;
  }

  function openItemHtml(g, now = Date.now()) {
    return `<li class="ri live" data-lid="${esc(g.listingId)}">
  ${boardHtml(g, now)}
  <div class="ri-bet">
    <div class="ri-head"><a class="ri-title" href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.label)}</a><span class="ri-odd">${odd(g.odds)}</span></div>
    ${liveStatusHtml(g, now)}
    <div class="ri-meta">${icon(g.site, 14)} ${esc(siteName(g.site))}${accountsHtml(g)} · ${brl(g.stake)} → ${brl(g.ret)}</div>
  </div>
</li>`;
  }

  /** Em andamento: ao vivo primeiro, depois as que esperam a casa e por fim as que não começaram. */
  function openHtml(items) {
    openGroups.clear();
    if (!items.length) return '';
    const now = Date.now();
    for (const g of items) {
      const ln = liveNow.get(g.listingId);
      if (ln) {
        g.live = ln.live;
        g.liveRecv = ln.recv;
      }
      openGroups.set(g.listingId, g);
    }
    const rank = (g) => (g.live ? 0 : g.startTime && g.startTime > now ? 2 : 1);
    items.sort((a, b) => rank(a) - rank(b) || (a.startTime ?? 0) - (b.startTime ?? 0));
    const inPlay = items.reduce((s, g) => s + g.stake, 0);
    const realtime = liveWanted() && liveNow.size > 0;
    const last = Math.max(0, ...items.map((g) => g.checkedAt ?? 0));
    const note = realtime ? '<span class="live-dot">ao vivo</span>' : last ? ` · atualizado ${hhmm(last)}` : '';
    return `<section class="res-sec" aria-label="Em andamento">
  <div class="res-sec-head"><h4>Em andamento <span class="n">${items.length}</span></h4><span class="res-note">${brl(inPlay)} em jogo${realtime ? ' · ' : ''}${note}</span></div>
  <ul class="res-list">${items.map((g) => openItemHtml(g, now)).join('')}</ul>
</section>`;
  }

  /** Reinicia a animação (a classe sai e volta). */
  function pulse(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  /** Ao vivo do websocket: troca só o item que mudou e anima placar, estatística, barra e virada. */
  function live(msg) {
    const now = Date.now();
    let ended = false;
    let fresh = false;
    for (const it of msg.items ?? []) {
      const prev = liveNow.get(it.listingId)?.live ?? openGroups.get(it.listingId)?.live ?? null;
      if (!liveNow.has(it.listingId)) fresh = true;
      liveNow.set(it.listingId, { live: it.live, recv: now });
      const g = openGroups.get(it.listingId);
      const li = g && document.querySelector(`#bot-live-body li.ri[data-lid="${CSS.escape(it.listingId)}"]`);
      if (!g || !li) continue;
      g.live = it.live;
      g.liveRecv = now;
      const tpl = document.createElement('template');
      tpl.innerHTML = openItemHtml(g, now).trim();
      const el = tpl.content.firstElementChild;
      const l = it.live;
      // Anel: começa no arco antigo e cresce até o novo.
      const oldArc = li.querySelector('.sb-ring .v')?.style.strokeDasharray;
      const newArc = el.querySelector('.sb-ring .v');
      if (oldArc && newArc && oldArc !== newArc.style.strokeDasharray) {
        const to = newArc.style.strokeDasharray;
        newArc.style.strokeDasharray = oldArc;
        requestAnimationFrame(() => requestAnimationFrame(() => (newArc.style.strokeDasharray = to)));
      }
      li.replaceWith(el);
      if (!prev || !l) continue;
      if (prev.score !== l.score) {
        const d = scoreDelta(prev.score, l.score);
        el.querySelectorAll('.ri-score').forEach((num, i) => {
          if (!d?.[i]) return;
          pulse(num, 'bump');
          popDelta(num, d[i]);
        });
      }
      if (l.current != null && prev.current != null && l.current !== prev.current) {
        pulse(el.querySelector('.sb-ring strong'), 'bump');
        popDelta(el.querySelector('.ri-live-text'), l.current - prev.current);
      }
      // Jogador entrou ou saiu da quadra: pisca o selo e avisa na tela.
      if (prev.court && l.court && prev.court !== l.court) {
        pulse(el.querySelector('.ri-court'), 'swap');
        pulse(el, l.court === 'on' ? 'flash-good' : 'flash-bad');
        window.HeroToast?.({
          good: l.court === 'on',
          icon: l.court === 'on' ? 'activity' : 'arrow-left-right',
          title: `${playerName(g)} ${l.court === 'on' ? 'entrou em quadra' : 'foi para o banco'}`,
          body: `${g.label} · ${vsName(g.eventName)}${l.score ? ` · ${scoreText(l.score)}` : ''}`,
          badge: l.court === 'on' ? 'Em quadra' : 'No banco',
          sound: false,
        });
      }
      if (prev.state !== l.state) {
        if (l.state === 'won' || (l.state === 'ahead' && prev.state !== 'won')) pulse(el, 'flash-good');
        else if (l.state === 'lost' || l.state === 'behind') pulse(el, 'flash-bad');
      }
      if (/Encerrado/.test(l.clock ?? '') && !/Encerrado/.test(prev.clock ?? '')) ended = true;
    }
    // Primeira vez com ao vivo: redesenha para o selo "ao vivo" e a ordem.
    if (fresh && msg.full !== true && liveRows) renderLive();
    // Jogo acabou: o servidor confere na casa sozinho e avisa (bot-settled); aqui só recarrega por garantia.
    if (ended && !endTimer) endTimer = setTimeout(() => ((endTimer = undefined), loadLive()), 90_000);
  }

  /** Quanto cada time subiu no placar ("98:95" -> "100:95" = [2, 0]). */
  function scoreDelta(a, b) {
    const pa = String(a ?? '').split(':').map(Number);
    const pb = String(b ?? '').split(':').map(Number);
    if (pa.length !== 2 || pb.length !== 2 || [...pa, ...pb].some((x) => !Number.isFinite(x))) return null;
    return [pb[0] - pa[0], pb[1] - pa[1]];
  }

  /** "+2" que sobe e some ao lado do número que mudou. */
  function popDelta(el, d) {
    if (!el || d == null || d === 0) return;
    const pop = document.createElement('span');
    pop.className = `ri-pop${d < 0 ? ' down' : ''}`;
    pop.textContent = `${d > 0 ? '+' : ''}${d}`;
    pop.setAttribute('aria-hidden', 'true');
    el.after(pop);
    setTimeout(() => pop.remove(), 1600);
  }

  /** Número em reais que conta do valor antigo até o novo (e pisca verde ou vermelho). */
  function countTo(el, from, to) {
    if (!el || from == null || to == null || Math.abs(to - from) < 0.005) return;
    const t0 = performance.now();
    const dur = 1100;
    el.classList.remove('bal-up', 'bal-down');
    void el.offsetWidth;
    el.classList.add(to > from ? 'bal-up' : 'bal-down');
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = brl(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Lê os saldos na tela agora (para animar do antigo ao novo). */
  function balancesNow() {
    const accs = state?.accounts ?? [];
    const out = { total: accs.reduce((s, a) => s + balOf(a), 0) };
    for (const a of accs) {
      out[`acc-${a.id}`] = balOf(a);
      out[`site-${a.site}`] = (out[`site-${a.site}`] ?? 0) + balOf(a);
    }
    return out;
  }

  /**
   * Green/red pelo websocket, de dois jeitos: `provisional` quando o ao vivo decidiu (bateu ou
   * estourou; a casa ainda vai pagar) e o da casa (com o saldo lido nela). A aposta sai de Em
   * andamento na hora, o saldo conta até o valor novo e nada é pedido de novo ao servidor.
   */
  function settled(msg) {
    const bets = msg.bets ?? [];
    // Mesma aposta em várias contas: um aviso só, com o lucro somado.
    const byListing = new Map();
    for (const b of bets) {
      const g = byListing.get(b.listingId) ?? { ...b, profit: 0, n: 0 };
      g.profit = g.profit == null || b.profit == null ? null : g.profit + b.profit;
      g.n++;
      byListing.set(b.listingId, g);
    }
    for (const g of byListing.values()) {
      const good = g.result === 'green' || (g.profit ?? 0) > 0;
      // A casa só confirmou o que o ao vivo já tinha mostrado: sem aviso repetido.
      const confirmed = !g.provisional && ((g.was === 'won' && g.result === 'green') || (g.was === 'lost' && g.result === 'red'));
      if (!confirmed)
        window.HeroToast?.({
          good,
          title: `${g.provisional ? (good ? 'Bateu' : 'Estourou') : (RES[g.result] ?? g.result)}${g.profit != null ? ` · ${signed(g.profit)}` : ''}`,
          body: `${g.selection} @ ${odd(g.odds)} · ${vsName(g.eventName)}${g.n > 1 ? ` · ${g.n} contas` : ''}${g.provisional && good ? ' · a casa ainda vai pagar' : ''}`,
          badge: g.provisional ? (good ? 'Green' : 'Red') : (RES[g.result] ?? g.result),
        });
      const li = mounted && document.querySelector(`#bot-live-body li.ri[data-lid="${CSS.escape(g.listingId)}"]`);
      if (li && !confirmed) pulse(li, good ? 'flash-good' : 'flash-bad');
    }
    if (!state) return;
    const before = balancesNow();
    for (const a of msg.accounts ?? []) {
      const acc = state.accounts.find((x) => x.id === a.id);
      if (!acc) continue;
      if (a.balance != null) acc.balance = a.balance;
      acc.pending = a.pending ?? 0;
    }
    const after = balancesNow();
    // Apostas (aba Apostas) e Resultados: troca só as linhas destas apostas.
    for (const b of bets) {
      const sb = state.bets.find((x) => x.id === b.id);
      if (sb) {
        if (b.provisional) sb.live = { ...(sb.live ?? {}), state: b.result === 'green' ? 'won' : 'lost' };
        else sb.result = b.result;
      }
      const sc = liveNow.get(b.listingId)?.live?.score;
      for (const row of [results?.find((r) => r.id === b.id), liveRows?.find((r) => r.id === b.id)]) if (row) Object.assign(row, { result: b.result, payout: b.payout, profit: b.profit, provisional: !!b.provisional }, sc ? { score: sc } : {});
      liveNow.delete(b.listingId);
    }
    if (!mounted) return;
    renderSettings();
    renderAccounts();
    renderBets();
    for (const el of document.querySelectorAll('#tab-bot [data-bal]')) countTo(el, before[el.dataset.bal], after[el.dataset.bal]);
    // Dá tempo de ver o cartão piscar antes de ele ir para as encerradas.
    clearTimeout(settled.t);
    settled.t = setTimeout(() => {
      if (liveRows) renderLive();
      if (results) renderResults();
    }, 900);
  }

  /** Cronômetros correndo: atualiza o texto a cada segundo enquanto a aba está na tela. */
  function tickTimers() {
    if (!liveWanted()) return;
    for (const el of document.querySelectorAll('#bot-live-body .ri-timer.run')) {
      const secs = timerSecs({ mode: el.dataset.mode, secs: Number(el.dataset.secs), running: true }, Number(el.dataset.recv));
      el.textContent = mmss(secs);
    }
  }

  /** Avisa o websocket (abre/fecha o ao vivo) e liga o relógio da tela. */
  function syncLive() {
    window.HeroPrefs?.();
    clearInterval(liveTick);
    if (liveWanted()) liveTick = setInterval(tickTimers, 1000);
  }

  /** Dia local "2026-12-21" (ordena como texto). */
  const dayKey = (ms) => new Date(ms).toLocaleDateString('sv-SE');
  const keyDate = (k) => new Date(`${k}T12:00`);
  const profitOf = (list) => list.reduce((s, g) => s + (g.profit ?? 0), 0);

  /** Valor curto para caber no dia: "+28", "−50", "+1,2k". */
  function shortMoney(v) {
    const n = Math.round(Math.abs(v));
    const t = n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}k` : String(n);
    return `${n === 0 ? '' : v > 0 ? '+' : '−'}${t}`;
  }

  /** Um dia: lucro e green/red no topo, uma linha por aposta. */
  function dayHtml(k, list) {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const date = keyDate(k).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    const name = k === dayKey(today) ? 'Hoje' : k === dayKey(yesterday) ? 'Ontem' : keyDate(k).toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', '');
    const green = list.filter((g) => g.result === 'green').length;
    const red = list.filter((g) => g.result === 'red').length;
    const p = profitOf(list);
    const item = (g) => {
      const mark = g.result === 'green' ? ['green', '✓'] : g.result === 'red' ? ['red', '✕'] : ['', '–'];
      const flat = g.result === 'void' || g.result === 'rejected' || g.profit == null;
      const note = g.provisional ? ' · <span class="ri-prov">a casa ainda vai pagar</span>' : g.result === 'cashout' ? ' · cashout' : '';
      return `<li class="ri done" data-lid="${esc(g.listingId)}">
  <span class="ri-mark ${mark[0]}" role="img" aria-label="${RES[g.result] ?? esc(g.result)}">${mark[1]}</span>
  <div class="ri-what"><a class="ri-title" href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.label)}</a><span class="ri-sub">${finalScore(g)}${note}</span></div>
  <div class="ri-money"><strong class="${flat ? 'flat' : tone(g.profit)}">${flat ? (RES[g.result] ?? esc(g.result)) : signed(g.profit)}</strong><small>${icon(g.site, 14)} ${brl(g.stake)} · ${odd(g.odds)}${accountsHtml(g)}</small></div>
</li>`;
    };
    return `<section class="res-day" aria-label="Apostas de ${date}"><header><b>${name}, ${date}</b><span>${green} green · ${red} red</span><strong class="${tone(p)}">${signed(p)}</strong></header><ul class="res-list">${list.map(item).join('')}</ul></section>`;
  }

  /** "Flamengo 2 x 1 Palmeiras" (sem placar, só os times). */
  function finalScore(g) {
    const teams = g.eventName.split(/\s+vs\.?\s+/i);
    const sc = /^(\d+):(\d+)$/.exec(g.score ?? '');
    if (teams.length === 2 && sc) return `${esc(teams[0])} <b>${sc[1]} x ${sc[2]}</b> ${esc(teams[1])}`;
    return [vsName(g.eventName), scoreText(g.score)].filter(Boolean).map(esc).join(' · ');
  }

  /** Encerradas: calendário com o lucro de cada dia e as apostas do dia escolhido ("Hoje" mostra só a lista). */
  function doneHtml(items) {
    if (!items.length) return '';
    const day = (g) => g.startTime ?? g.at;
    const days = new Map();
    for (const g of items.sort((a, b) => day(b) - day(a) || b.at - a.at)) {
      const k = dayKey(day(g));
      days.set(k, [...(days.get(k) ?? []), g]);
    }
    const body = resPeriod === 'today' ? [...days].map(([k, list]) => dayHtml(k, list)).join('') : calendarHtml(days);
    return `<section class="res-sec" aria-label="Encerradas"><div class="res-sec-head"><h4>Encerradas <span class="n">${items.length}</span></h4></div>${body}</section>`;
  }

  function calendarHtml(days) {
    const keys = [...days.keys()].sort();
    const months = [...new Set(keys.map((k) => k.slice(0, 7)))];
    // Escolha que saiu do filtro (outra casa ou período): volta para o mais recente.
    const month = months.includes(calMonth) ? calMonth : months.at(-1);
    const inMonth = keys.filter((k) => k.startsWith(month));
    const sel = inMonth.includes(calDay) ? calDay : inMonth.at(-1);
    const at = months.indexOf(month);
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const today = dayKey(Date.now());
    const from = periodStart() ? dayKey(periodStart()) : '';
    const cells = [];
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
      const k = `${month}-${String(d).padStart(2, '0')}`;
      const list = days.get(k);
      if (!list) {
        cells.push(`<span class="cal-day${k > today || k < from ? ' off' : ''}"><small>${d}</small></span>`);
        continue;
      }
      const p = profitOf(list);
      cells.push(
        `<button type="button" class="cal-day ${tone(p)}" data-cal-day="${k}" aria-pressed="${k === sel}" aria-label="Dia ${d}: ${signed(p)} em ${list.length} aposta${list.length > 1 ? 's' : ''}"><small>${d}</small><b>${shortMoney(p)}</b></button>`,
      );
    }
    const sums = inMonth.map((k) => profitOf(days.get(k)));
    const total = sums.reduce((s, p) => s + p, 0);
    const up = sums.filter((p) => p > 0).length;
    const down = sums.filter((p) => p < 0).length;
    const nav = (to, label, sign) => `<button type="button" class="cal-nav" data-cal-month="${to ?? ''}" aria-label="${label}"${to ? '' : ' disabled'}>${sign}</button>`;
    const title = first.toLocaleDateString('pt-BR', y === new Date().getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
    const cut = from.slice(0, 7) === month && !from.endsWith('-01') ? ` · conta a partir de ${keyDate(from).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` : '';
    return `<div class="cal-head">${nav(months[at - 1], 'Mês anterior', '‹')}<b>${title}</b>${nav(months[at + 1], 'Próximo mês', '›')}<strong class="${tone(total)}">${signed(total)}</strong></div>
<div class="cal" style="--start:${((first.getDay() + 6) % 7) + 1}">${['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((w) => `<em aria-hidden="true">${w}</em>`).join('')}${cells.join('')}</div>
<p class="cal-note">${up} dia${up === 1 ? '' : 's'} no lucro, ${down} no prejuízo${cut}</p>
${dayHtml(sel, days.get(sel))}`;
  }

  function renderResults() {
    const body = $('bot-res-body');
    const sel = $('bot-res-site');
    if (!results) {
      body.innerHTML = '<p class="bot-empty">Carregando…</p>';
      return;
    }
    // Casas do período no seletor (só remonta quando a lista muda, para não fechar o seletor aberto).
    const closed = results.filter((r) => r.result !== 'open');
    const counts = new Map();
    for (const r of closed) counts.set(r.site, (counts.get(r.site) ?? 0) + 1);
    if (resSite && !counts.has(resSite)) counts.set(resSite, 0);
    const opts = [...counts].sort((x, y) => siteRank(x[0]) - siteRank(y[0]));
    const key = JSON.stringify([resSite, opts]);
    if (sel.dataset.key !== key) {
      sel.dataset.key = key;
      sel.innerHTML = `<option value="">Todas as casas</option>${opts.map(([id, n]) => `<option value="${esc(id)}"${id === resSite ? ' selected' : ''}>${esc(siteName(id))} (${n})</option>`).join('')}`;
    }
    sel.closest('.res-site').hidden = opts.length < 2 && !resSite;
    const rows = resSite ? closed.filter((r) => r.site === resSite) : closed;
    if (!rows.length) {
      body.innerHTML = `<p class="bot-empty">${resSite ? `Nenhuma aposta encerrada na ${esc(siteName(resSite))} neste período.` : resPeriod === 'all' ? 'Nenhuma aposta encerrada ainda.' : `Nenhuma aposta encerrada ${resPeriod === 'today' ? 'hoje' : 'neste período'}.`}</p>`;
      return;
    }
    const done = groupBets(rows);
    const scroll = body.querySelector('.res-scroll')?.scrollTop ?? 0;
    const focus = body.contains(document.activeElement) ? document.activeElement.dataset : {};
    body.innerHTML = `${summaryHtml(done)}<div class="res-scroll">${doneHtml(done)}</div>
<div class="res-foot"><button type="button" class="link-btn" data-res-act="export">Baixar planilha</button><span>Resultado lido na própria casa. A planilha inclui as apostas em andamento.</span></div>`;
    body.querySelector('.res-scroll').scrollTop = scroll;
    // Redesenhou com o foco no calendário: devolve para o mesmo dia (ou para o dia aberto, se trocou o mês).
    if (focus.calDay) body.querySelector(`[data-cal-day="${focus.calDay}"]`)?.focus({ preventScroll: true });
    else if (focus.calMonth != null) body.querySelector('.cal-day[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  /** Planilha do período e da casa escolhidos (confere antes as que estão sem resultado). */
  async function exportResults(btn) {
    btn.disabled = true;
    btn.textContent = 'Gerando…';
    try {
      const { rows } = await api('bot-results', { since: periodStart(), check: true });
      const list = resSite ? rows.filter((r) => r.site === resSite) : rows;
      if (!list.length) showMsg('Nenhuma aposta pega neste período.');
      else {
        downloadSheet(list);
        const done = list.filter((r) => r.profit != null);
        showMsg(`Planilha com ${list.length} aposta${list.length > 1 ? 's' : ''}: ${done.length} com resultado, lucro ${signed(done.reduce((s, r) => s + r.profit, 0))}.`, true);
      }
    } catch (err) {
      showMsg(err.message);
    }
    btn.disabled = false;
    btn.textContent = 'Baixar planilha';
  }

  // ---------------------------------------------------------------- ranking por casa

  async function loadRank() {
    const seq = ++rankSeq;
    if (!rankRows) renderRank();
    try {
      const r = await api('bot-results', { since: rankPeriod === 'all' ? 0 : Date.now() - Number(rankPeriod) * 86_400_000 });
      if (seq !== rankSeq || !r) return;
      rankRows = r.rows;
      renderRank();
    } catch (err) {
      if (seq !== rankSeq) return;
      showMsg(err.message);
      if (!rankRows) $('bot-rank-body').innerHTML = '<p class="bot-empty">Não deu para carregar o ranking. Ele tenta de novo em 30 segundos.</p>';
    }
  }

  /** Casas da mais lucrativa para a menos, só com apostas encerradas (mesma conta da aba Resultados). */
  function renderRank() {
    const body = $('bot-rank-body');
    if (!rankRows) {
      body.innerHTML = '<p class="bot-empty">Carregando…</p>';
      return;
    }
    const isManual = (r) => r.listingId.startsWith('manual:');
    const rows = rankOrigin ? rankRows.filter((r) => isManual(r) === (rankOrigin === 'manual')) : rankRows;
    const done = groupBets(rows).filter((g) => g.result !== 'open' && g.profit != null);
    if (!done.length) {
      body.innerHTML = '<p class="bot-empty">Nenhuma aposta encerrada com esses filtros.</p>';
      return;
    }
    const houses = new Map();
    for (const g of done) {
      const h = houses.get(g.site) ?? { site: g.site, n: 0, green: 0, red: 0, stake: 0, profit: 0 };
      h.n++;
      if (g.result === 'green') h.green++;
      if (g.result === 'red') h.red++;
      h.stake += g.stake;
      h.profit += g.profit;
      houses.set(g.site, h);
    }
    const list = [...houses.values()].sort((a, b) => b.profit - a.profit);
    const roi = (h) => (h.stake ? `${h.profit < 0 ? '−' : h.profit > 0 ? '+' : ''}${pct(Math.abs(h.profit) / h.stake, 1)}` : '—');
    const item = (h, i) => `<li class="rank">
  <span class="rank-pos">${i + 1}º</span>
  ${icon(h.site, 28)}
  <div class="rank-id"><strong>${esc(siteName(h.site))}</strong><small>${h.n} aposta${h.n > 1 ? 's' : ''} · ${h.green} green · ${h.red} red</small></div>
  <div class="rank-money"><strong class="${tone(h.profit)}">${signed(h.profit)}</strong><small>${roi(h)} sobre ${brl(h.stake)}</small></div>
</li>`;
    body.innerHTML = `${summaryHtml(done)}<ol class="res-list">${list.map(item).join('')}</ol>
<p class="hint">Só as apostas encerradas das suas contas. A mesma aposta em várias contas conta como uma, com os valores somados. Com poucas apostas, a posição da casa ainda pode mudar bastante.</p>`;
  }

  // ---------------------------------------------------------------- planilha

  /**
   * Baixa as apostas como CSV no formato do Excel em português: separador ";", vírgula decimal e BOM
   * (sem ele o Excel lê os acentos errado). Última linha: os totais.
   */
  function downloadSheet(rows) {
    const num = (v) => (v == null ? '' : v.toFixed(2).replace('.', ','));
    const date = (ms) => (ms ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).replace(',', '') : '');
    const cell = (v) => {
      let t = String(v ?? '');
      if (/^[=+@]/.test(t)) t = `'${t}`; // não vira fórmula no Excel
      return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const head = ['Data da aposta', 'Casa', 'Conta', 'Jogo', 'Início do jogo', 'Aposta', 'Mercado', 'Seleção', 'Odd', 'Valor (R$)', 'Retorno possível (R$)', 'Resultado', 'Placar', 'Pago pela casa (R$)', 'Lucro (R$)', 'Nota do histórico', 'Bateu no histórico', 'ID da aposta', 'Link'];
    const lines = rows.map((r) => [
      date(r.at),
      siteName(r.site),
      r.account,
      r.eventName,
      date(r.startTime),
      r.label ?? '',
      r.market,
      r.selection,
      num(r.odds),
      num(r.stake),
      num(r.stake == null ? null : r.stake * r.odds),
      RES[r.result] ?? r.result,
      r.score?.replace(':', ' x ') ?? '', // "2:1" o Excel lê como hora
      num(r.payout),
      num(r.profit),
      VERDICT[r.verdict] ?? '',
      r.pHist == null ? '' : `${pct(r.pHist)} em ${r.histGames} jogos`,
      r.betId ?? '',
      r.url,
    ]);
    const sum = (f) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
    const greens = rows.filter((r) => r.result === 'green').length;
    const reds = rows.filter((r) => r.result === 'red').length;
    lines.push(['Total', '', '', `${rows.length} apostas`, '', '', '', '', '', num(sum((r) => r.stake)), num(sum((r) => (r.stake ?? 0) * r.odds)), `${greens} green, ${reds} red`, '', num(sum((r) => r.payout)), num(sum((r) => r.profit)), '', '', '', '']);
    const csv = '\ufeff' + [head, ...lines].map((l) => l.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const today = new Date().toLocaleDateString('sv-SE');
    a.download = `apostas-bot${resSite ? `-${resSite}` : ''}-${today}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- depósito e saque

  function stopPoll() {
    clearInterval(moneyTimer);
    moneyTimer = undefined;
  }

  function openMoney(id, kind) {
    stopPoll();
    money = money && money.id === id && money.kind === kind ? null : { id, kind };
    renderAccounts(true);
    $('bot-accounts').querySelector('[data-money] input')?.focus();
  }

  function closeMoney() {
    stopPoll();
    money = null;
    renderAccounts(true);
    load();
  }

  function updateDepStatus() {
    const el = $('bot-accounts').querySelector('[data-dep-status]');
    if (!el || !money) return;
    renderAccounts(true);
  }

  function pollDeposit() {
    stopPoll();
    moneyTimer = setInterval(async () => {
      if (!money?.txId) return stopPoll();
      if (document.hidden) return;
      try {
        const r = await api('bot-deposit-status', { id: money.id, txId: money.txId });
        if (!money || !r.ok || !r.status) return;
        money.status = r.status;
        if (r.status !== 'Pending') {
          stopPoll();
          if (r.status === 'Approved') {
            state = (await api('bot')) ?? state;
            showMsg('Depósito aprovado.', true);
          }
        }
        updateDepStatus();
      } catch {
        /* tenta de novo no próximo ciclo */
      }
    }, 10_000);
  }

  async function sendDeposit(li, btn) {
    const value = Number(String(li.querySelector('[data-d-value]')?.value ?? '').replace(',', '.'));
    if (!(value >= 1)) return showMsg('Informe um valor de pelo menos R$ 1.');
    const doc = li.querySelector('[data-d-doc]')?.value || undefined;
    btn.disabled = true;
    btn.textContent = 'Gerando…';
    try {
      const r = await api('bot-deposit', { id: money.id, value, document: doc });
      if (r.ok) {
        Object.assign(money, { pix: r.pix, qr: r.qr, txId: r.txId, expiresAt: r.expiresAt, value: r.value, status: 'Pending' });
        renderAccounts(true);
        pollDeposit();
      } else {
        money.value = value;
        if (r.needsDocument) money.needsDocument = true;
        renderAccounts(true);
        showMsg(`Depósito não gerado: ${r.message}`);
        $('bot-accounts').querySelector(r.needsDocument ? '[data-d-doc]' : '[data-d-value]')?.focus();
      }
    } catch (err) {
      showMsg(err.message);
      btn.disabled = false;
      btn.textContent = 'Gerar PIX';
    }
  }

  async function copyPix(li) {
    const ta = li.querySelector('.pix');
    try {
      await navigator.clipboard.writeText(ta.value);
    } catch {
      ta.select();
      document.execCommand('copy');
    }
    showMsg('Código PIX copiado. Cole no app do seu banco.', true);
  }

  async function sendWithdraw(li, btn, a) {
    const value = Number(String(li.querySelector('[data-w-value]')?.value ?? '').replace(',', '.'));
    if (!(value >= 1)) return showMsg('Informe um valor de pelo menos R$ 1.');
    if (!confirm(`Sacar ${brl(value)} da conta ${a.login} (${siteName(a.site)}) para o CPF do titular?`)) return;
    btn.disabled = true;
    btn.textContent = 'Sacando…';
    try {
      const r = await api('bot-withdraw', { id: a.id, value });
      if (r.ok) {
        showMsg(`Saque de ${brl(value)} solicitado. ${r.message && r.message !== 'saque solicitado' ? r.message : ''}`.trim(), true);
        closeMoney();
        return;
      }
      showMsg(`Saque não feito: ${r.message}`);
    } catch (err) {
      showMsg(err.message);
    }
    btn.disabled = false;
    btn.textContent = 'Sacar';
  }

  function bind() {
    const addOpen = (open) => {
      $('bot-add-form').hidden = !open;
      $('bot-add-open').setAttribute('aria-expanded', String(open));
      if (open) $('bot-add-site').focus();
    };
    $('bot-add-open').addEventListener('click', () => addOpen($('bot-add-form').hidden));
    $('bot-add-cancel').addEventListener('click', () => addOpen(false));
    $('bot-accounts').addEventListener('toggle', (e) => {
      if (!e.target.matches?.('[data-cfg]')) return;
      const id = Number(e.target.closest('.acc').dataset.id);
      if (e.target.open) openCfg.add(id);
      else openCfg.delete(id);
    }, true);
    $('bot-bet-sites').addEventListener('click', (e) => {
      const b = e.target.closest('[data-site]');
      if (!b) return;
      betSite = b.dataset.site || null;
      renderBets();
    });
    $('bot-show-closed').addEventListener('change', (e) => {
      showClosed = e.target.checked;
      renderBets();
    });
    $('bot-reasons').addEventListener('click', (e) => {
      const b = e.target.closest('[data-reason]');
      if (!b) return;
      reasonFilter = reasonFilter === b.dataset.reason ? null : b.dataset.reason;
      renderBets();
    });
    $('bot-on').addEventListener('change', async (e) => {
      const on = e.target.checked;
      if (on && !state.settings.termsAt && !$('bot-terms-ok').checked) {
        e.target.checked = false;
        $('bot-terms').hidden = false;
        $('bot-terms-ok').focus();
        return showMsg('Leia e aceite os termos para ligar o bot.');
      }
      await act(() => api('bot-settings', { enabled: on, ...(on ? { acceptTerms: true } : {}) }), on ? 'Bot ligado.' : 'Bot desligado.');
    });

    const saveTargets = (list, okText) => act(() => api('bot-settings', { targetOdds: list }), okText);
    $('bot-target-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = Math.round(Number(String($('bot-target-odds').value).replace(',', '.')) * 100) / 100;
      if (!Number.isFinite(v) || v < state.floorOdds) return showMsg(`Digite uma odd a partir de ${odd(state.floorOdds)}.`);
      if (state.settings.targetOdds.some((t) => Math.abs(t - v) < 0.005)) return showMsg(`A odd ${odd(v)} já está na lista.`);
      const r = await saveTargets([...state.settings.targetOdds, v], `Odd ${odd(v)} adicionada.`);
      if (r?.ok) $('bot-target-odds').value = '';
    });
    $('bot-targets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-remove-target]');
      if (!b || b.disabled) return;
      const v = Number(b.dataset.removeTarget);
      saveTargets(state.settings.targetOdds.filter((t) => t !== v), `Odd ${odd(v)} removida.`);
    });

    $('bot-add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('bot-add-submit');
      btn.disabled = true;
      btn.textContent = 'Conectando…';
      const r = await act(
        () => api('bot-account-add', { site: $('bot-add-site').value, login: $('bot-add-login').value, password: $('bot-add-pass').value, maxStake: $('bot-add-max').value || null }),
        (r) => (r.test?.ok ? `Conta conectada${r.test.balance != null ? `, saldo ${brl(r.test.balance)}` : ''}.` : ''),
      );
      btn.disabled = false;
      btn.textContent = 'Conectar conta';
      if (r?.ok) {
        $('bot-add-form').reset();
        $('bot-add-form').hidden = true;
        $('bot-add-open').setAttribute('aria-expanded', 'false');
      }
    });

    $('bot-refresh-all').addEventListener('click', async () => {
      const btn = $('bot-refresh-all');
      if (!state?.accounts.some((a) => a.enabled)) return showMsg('Nenhuma conta ativa para atualizar.');
      btn.disabled = true;
      btn.textContent = 'Atualizando…';
      await act(
        () => api('bot-accounts-refresh', {}),
        (r) => {
          const bad = r.results.filter((x) => !x.ok);
          const total = r.results.reduce((s, x) => s + (x.balance || 0), 0);
          const head = `${r.results.length - bad.length} de ${r.results.length} conta${r.results.length > 1 ? 's' : ''} ok, saldo somado ${brl(total)}`;
          if (!bad.length) return `${head}.`;
          // Com falha: mostra como erro (fica mais tempo na tela).
          showMsg(`${head}. Falharam: ${bad.map((x) => `${x.login} na ${siteName(x.site)} (${x.message})`).join('; ')}.`);
          return '';
        },
      );
      btn.disabled = false;
      btn.textContent = 'Atualizar todas';
    });
    $('bot-accounts').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const li = btn.closest('.acc');
      const id = Number(li.dataset.id);
      const a = state.accounts.find((x) => x.id === id);
      const kind = btn.dataset.act;
      if (kind === 'deposit' || kind === 'withdraw') return openMoney(id, kind);
      if (kind === 'money-close') return closeMoney();
      if (kind === 'pix-copy') return copyPix(li);
      if (kind === 'd-send') return sendDeposit(li, btn);
      if (kind === 'w-send') return sendWithdraw(li, btn, a);
      if (kind === 'remove') {
        if (!confirm(`Remover a conta ${a.login}? O histórico de apostas fica.`)) return;
        return act(() => api('bot-account-remove', { id }), 'Conta removida.');
      }
      btn.disabled = true;
      if (kind === 'test') await act(() => api('bot-account-test', { id }), (r) => (r.test?.ok ? `Login ok${r.test.balance != null ? `, saldo ${brl(r.test.balance)}` : ''}.` : ''));
      if (kind === 'max') {
        const value = li.querySelector('[data-max]').value || null;
        btn.blur();
        await act(() => api('bot-account-update', { id, maxStake: value }), 'Teto salvo.');
      }
      if (kind === 'pass') {
        const pass = prompt(`Nova senha de ${a.login}:`);
        if (pass) await act(() => api('bot-account-update', { id, password: pass }), (r) => (r.test?.ok ? 'Senha trocada, login ok.' : ''));
      }
      btn.disabled = false;
    });

    $('bot-accounts').addEventListener('change', (e) => {
      if (e.target.dataset.act !== 'toggle') return;
      const id = Number(e.target.closest('.acc').dataset.id);
      e.target.blur();
      act(() => api('bot-account-update', { id, enabled: e.target.checked }), e.target.checked ? 'Conta ativada.' : 'Conta pausada.');
    });

    for (const b of document.querySelectorAll('#tab-bot [data-mode]'))
      b.addEventListener('click', async () => {
        if (b.dataset.mode === state.settings.mode) return;
        await act(() => api('bot-settings', { mode: b.dataset.mode }), b.dataset.mode === 'manual' ? 'Modo manual: escolha as aumentadas em "Aumentadas".' : 'Modo automático.');
      });
    $('bot-model-filter').addEventListener('change', (e) =>
      act(() => api('bot-settings', { modelFilter: e.target.checked }), e.target.checked ? 'O bot só vai apostar nas aumentadas com valor.' : 'Filtro de valor desligado.'),
    );
    $('bot-min-ev').addEventListener('change', (e) => act(() => api('bot-settings', { minEv: e.target.value }), `Valor mínimo: ${e.target.value}%.`));
    for (const b of document.querySelectorAll('#tab-bot [data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
    const openSegs = document.querySelectorAll('#tab-bot [data-of]');
    for (const b of openSegs)
      b.addEventListener('click', () => {
        openFilter = b.dataset.of;
        for (const x of openSegs) x.setAttribute('aria-selected', String(x === b));
        if (state) renderOpen();
      });
    $('bot-open-sites').addEventListener('click', (e) => {
      const b = e.target.closest('[data-site]');
      if (!b) return;
      openSite = b.dataset.site || null;
      renderOpen();
    });
    $('bot-open').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-pick]');
      if (!btn) return;
      const listingId = btn.closest('[data-listing]').dataset.listing;
      const on = btn.dataset.pick === 'on';
      btn.disabled = true;
      await act(
        () => api('bot-pick', { listingId, on }),
        (r) => (!on ? 'Escolha desfeita.' : r.botOff ? 'Escolhida. Ligue o bot para ele apostar.' : 'Escolhida. O bot aposta em instantes.'),
      );
      btn.disabled = false;
    });

    const periodSegs = document.querySelectorAll('#tab-bot [data-period]');
    for (const b of periodSegs) {
      b.addEventListener('click', () => {
        if (resPeriod === b.dataset.period) return;
        resPeriod = b.dataset.period;
        for (const x of periodSegs) x.setAttribute('aria-selected', String(x === b));
        results = null;
        renderResults();
        loadResults(false);
      });
    }
    $('bot-res-site').addEventListener('change', (e) => {
      resSite = e.target.value || null;
      renderResults();
    });
    $('bot-res-body').addEventListener('click', (e) => {
      const cal = e.target.closest('button[data-cal-day], button[data-cal-month]');
      if (cal) {
        if (cal.dataset.calDay) {
          calDay = cal.dataset.calDay;
          calMonth = calDay.slice(0, 7);
        } else {
          calMonth = cal.dataset.calMonth;
          calDay = null;
        }
        return renderResults();
      }
      const b = e.target.closest('button[data-res-act]');
      if (!b || b.disabled) return;
      exportResults(b);
    });

    const rankSegs = document.querySelectorAll('#tab-bot [data-rank-period]');
    for (const b of rankSegs) {
      b.addEventListener('click', () => {
        if (rankPeriod === b.dataset.rankPeriod) return;
        rankPeriod = b.dataset.rankPeriod;
        for (const x of rankSegs) x.setAttribute('aria-selected', String(x === b));
        rankRows = null;
        loadRank();
      });
    }
    $('bot-rank-origin').addEventListener('change', (e) => {
      rankOrigin = e.target.value;
      renderRank();
    });

    const segs = document.querySelectorAll('#tab-bot [data-f]');
    for (const b of segs) {
      b.addEventListener('click', () => {
        filter = b.dataset.f;
        for (const x of segs) x.setAttribute('aria-selected', String(x === b));
        if (state) renderBets();
      });
    }
  }

  /** Aba aberta: monta na primeira vez, carrega e atualiza a cada 30 s enquanto ela estiver na tela. */
  function show() {
    const root = $('tab-bot');
    if (!root) return;
    if (!mounted) {
      root.innerHTML = MARKUP;
      bind();
      mounted = true;
    }
    load();
    syncLive();
    clearInterval(timer);
    timer = setInterval(() => {
      if (root.hidden) return void clearInterval(timer);
      if (!document.hidden) load();
    }, 30_000);
  }

  document.addEventListener('visibilitychange', () => mounted && syncLive());
  window.HeroBot = { show, live, liveWanted, settled };
})();
