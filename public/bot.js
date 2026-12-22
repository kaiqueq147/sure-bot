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
      <div class="hero-top">
        <div class="hero-total" id="bot-summary"></div>
        <label class="switch hero-on" title="Ligar ou desligar o bot">
          <span class="hero-on-text"><b id="bot-on-label">Bot desligado</b><small id="bot-on-sub"></small></span>
          <input type="checkbox" id="bot-on" aria-labelledby="bot-on-label" aria-describedby="bot-on-sub" />
          <span class="track"><span class="thumb"></span></span>
        </label>
      </div>
      <div class="bot-issues" id="bot-issues" role="status" hidden></div>
      <div class="rule-line"><span id="bot-rule-text"></span><button type="button" class="link-btn" id="bot-rule-open" aria-expanded="false" aria-controls="bot-rule">Alterar regra</button></div>
      <div class="rule-edit" id="bot-rule" hidden>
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
      </div>
    </section>
    <section class="box bot-houses">
      <div class="box-head">
        <h3>Casas</h3>
        <div class="box-actions">
          <button type="button" class="btn small ghost" id="bot-refresh-all" title="Entra em todas as contas ativas e atualiza o saldo">Atualizar</button>
          <button type="button" class="btn small ghost" id="bot-add-open" aria-expanded="false" aria-controls="bot-add-form">+ Conta</button>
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
  <aside class="bot-side" id="bot-side">
    <input type="search" id="bot-search" class="bot-search" aria-label="Buscar aposta por time ou jogador" placeholder="Buscar time ou jogador" autocomplete="off" spellcheck="false" enterkeyhint="search" />
    <div class="seg side-switch" role="tablist" aria-label="Painel da direita">
      <button type="button" role="tab" data-view="live" aria-selected="true" aria-controls="bot-live-box">Abertas <span class="n" id="bot-n-live">0</span></button>
      <button type="button" role="tab" data-view="open" aria-selected="false" aria-controls="bot-open-box">Para pegar <span class="n" id="bot-n-open">0</span></button>
      <button type="button" role="tab" data-view="results" aria-selected="false" aria-controls="bot-results-box">Resultados</button>
      <button type="button" role="tab" data-view="rank" aria-selected="false" aria-controls="bot-rank-box">Ranking</button>
    </div>
    <section class="box" id="bot-search-box" aria-label="Resultado da busca" hidden></section>
    <section class="box" id="bot-open-box" hidden>
      <div class="box-head">
        <h3>Apostas para pegar</h3>
        <div class="seg pick-seg" role="tablist" aria-label="Filtrar apostas para pegar">
          <button type="button" role="tab" data-of="good" aria-selected="true">Boas <span class="n" id="bot-n-good">0</span></button>
          <button type="button" role="tab" data-of="picked" aria-selected="false">Escolhidas <span class="n" id="bot-n-picked">0</span></button>
          <button type="button" role="tab" data-of="all" aria-selected="false">Todas</button>
          <button type="button" role="tab" data-of="missed" aria-selected="false">Não pegas <span class="n" id="bot-n-missed">0</span></button>
        </div>
      </div>
      <div id="bot-open-pane">
      <div class="reasons" id="bot-open-sites" role="group" aria-label="Filtrar por casa"></div>
      <ul class="bets" id="bot-open"></ul>
      <p class="hint">"Apostar" faz o bot apostar essa aumentada em todas as suas contas ativas do site, mesmo no modo manual e fora da odd alvo. Valor = chance × odd aumentada − 1. A chance junta a odd normal sem a margem da casa, as outras casas (quando há) e os jogos recentes. Boa = passa do valor mínimo do modelo (15%); sem histórico ou com margem estimada, o mínimo sobe 3 pontos.</p>
      </div>
      <div id="bot-missed-pane" hidden>
        <label class="res-site miss-site"><span class="sr">Casa</span><select id="bot-miss-site"></select></label>
        <div id="bot-missed"></div>
        <p class="hint">As tentativas são dos últimos 7 dias. As que ficaram de fora são as aumentadas abertas agora. A mesma aposta em várias contas aparece uma vez só.</p>
      </div>
    </section>
    <section class="box" id="bot-live-box">
      <div id="bot-live-body"></div>
    </section>
    <section class="box" id="bot-results-box" hidden>
      <div class="res-controls">
        <div class="cal-head" id="bot-cal-head"></div>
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
      </div>
      <div id="bot-rank-body"></div>
    </section>
  </aside>
</div>`;

  let state = null;
  /** Casa escolhida em "Não pegas" (null = todas) */
  let betSite = null;
  let view = null;
  let openFilter = 'good';
  /** Depósito/saque aberto num cartão: { id, kind: 'deposit'|'withdraw', pix, txId, expiresAt, status, needsDocument } */
  let money = null;
  /** Contas com "Configurar" aberto (sobrevive à atualização periódica) */
  const openCfg = new Set();
  /** Casas abertas na lista (null = ainda não escolheu: abre a primeira) */
  let openHouses = null;
  /** "Não pegas": grupos abertos e listas mostradas inteiras (sobrevivem à atualização periódica) */
  const missOpen = new Set(['modelo']);
  const missAll = new Set();
  /** Busca por time ou jogador: palavras sem acento (vazio = sem busca) e seções mostradas inteiras */
  let query = [];
  const searchAll = new Set();
  /** Resultados já conferidos na casa nesta visita (a busca carrega só o que o servidor já sabe) */
  let resFull = false;
  /** Casa escolhida em "Para pegar" (null = todas) */
  let openSite = null;
  /** Painel "Resultados": linhas do servidor (todo o histórico) e casa escolhida */
  let results = null;
  /** Painel "Abertas": apostas que a casa ainda não fechou, de qualquer data */
  let liveRows = null;
  let liveSeq = 0;
  /** Calendário das encerradas: mês aberto ("2026-12") e dia ("2026-12-21") escolhidos; null = o mais recente */
  let calMonth = null;
  let calDay = null;
  let resSite = null;
  let resSeq = 0;
  /** Painel "Ranking": linhas do servidor e período ('7', '30', 'all') */
  let rankRows = null;
  let rankPeriod = 'all';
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
      if (a.status && a.status !== 'ok' && !noBalance(a) && (a.enabled || /pausada/.test(a.status)))
        out.push({ site: a.site, reason: a.status.replace(/^erro: /, ''), where: `conta ${a.login} na ${siteName(a.site)}`, at: a.statusAt ?? null, n: 1 });
    }
    const since = Math.max(Date.now() - 86_400_000, ...state.bets.filter((b) => b.status === 'placed').map((b) => b.at));
    const groups = new Map();
    for (const b of state.bets) {
      // Sem saldo já aparece no aviso das contas, com o estado de agora.
      if (/^saldo insuficiente/.test(b.reason ?? '')) continue;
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

  const noBalance = (a) => /^saldo insuficiente/.test(a.status ?? '');
  const listText = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} e ${xs.at(-1)}` : (xs[0] ?? ''));

  /** Contas por casa, do maior saldo para o menor. */
  function houses() {
    return state.sites
      .map((site) => {
        const accs = state.accounts.filter((a) => a.site === site.id);
        return { site, accs, bal: accs.reduce((sum, a) => sum + balOf(a), 0) };
      })
      .filter((g) => g.accs.length)
      .sort((x, y) => y.bal - x.bal);
  }

  function renderSettings() {
    const s = state.settings;
    $('bot-on').checked = s.enabled;
    $('bot-on-label').textContent = s.enabled ? 'Bot ligado' : 'Bot desligado';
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
    $('bot-on-sub').textContent = accs.length ? `${live} de ${accs.length} conta${accs.length > 1 ? 's' : ''} ${s.enabled ? 'em uso' : `pronta${accs.length > 1 ? 's' : ''}`}` : 'Nenhuma conta ainda';
    $('bot-summary').innerHTML = `<small>Saldo somado</small><strong data-bal="total">${brl(total)}</strong>`;
    const odds = `odd${s.targetOdds.length > 1 ? 's' : ''} <b>${listText(s.targetOdds.map(odd))}</b>`;
    $('bot-rule-text').innerHTML = s.mode === 'manual' ? '<b>Manual</b> · só as que você escolher' : `<b>Automático</b> · ${odds}`;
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
        ? 'Manual: o bot só aposta nas aumentadas que você escolher em "Para pegar", sozinho e no máximo da promoção.'
        : `Automático: o bot aposta nas aumentadas com uma das odds alvo${state.model ? ', e só quando o modelo vê folga suficiente na odd. O corte é definido pelo modelo' : ''}. Você também pode escolher outras à mão.`;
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
    const cfg = openCfg.has(a.id);
    // "Conectada" é o normal e o sem saldo já está no valor: só fala do estado quando há algo a resolver.
    const status = a.status === 'ok' || noBalance(a) ? '' : statusOf(a);
    return `<li class="acc ${a.enabled ? '' : 'off'}" data-id="${a.id}">
  <div class="acc-line">
    <div class="acc-id"><strong class="acc-bal${noBalance(a) ? ' low' : ''}" data-bal="acc-${a.id}">${brl(a.balance == null && !a.pending ? null : balOf(a))}</strong>
      <small>${esc(a.login)}${a.maxStake == null ? '' : ` · Teto ${brl(a.maxStake)}`}</small>${a.pending ? `<small class="acc-pending" title="Já bateu no jogo; a casa ainda vai pagar">inclui ${brl(a.pending)} a receber</small>` : ''}${status}${a.enabled ? '' : '<small>Pausada, o bot não usa</small>'}</div>
    <div class="acc-money-btns">
      <button type="button" class="btn small" data-act="deposit" aria-expanded="${busy && money.kind === 'deposit'}">Depositar</button>
      <button type="button" class="btn small ghost" data-act="withdraw" aria-expanded="${busy && money.kind === 'withdraw'}">Sacar</button>
      <button type="button" class="btn small ghost acc-dots" data-act="cfg" aria-expanded="${cfg}" aria-label="Configurar a conta ${esc(a.login)}" title="Teto, login e senha">•••</button>
    </div>
    <label class="switch" title="Usar esta conta"><input type="checkbox" data-act="toggle" ${a.enabled ? 'checked' : ''} aria-label="Usar a conta ${esc(a.login)}" /><span class="track"><span class="thumb"></span></span></label>
  </div>
  ${moneyPanel(a)}
  <div class="acc-more" data-cfg ${cfg ? '' : 'hidden'}>
    <div class="acc-actions">
      <label class="field"><span>Teto por aposta (R$)</span><input type="number" step="0.01" min="1" inputmode="decimal" data-max placeholder="Vazio = sem teto" value="${a.maxStake ?? ''}" /></label>
      <button type="button" class="btn small ghost" data-act="max">Salvar teto</button>
    </div>
    <div class="acc-actions">
      <button type="button" class="btn small ghost" data-act="test">Testar login</button>
      <button type="button" class="btn small ghost" data-act="pass">Trocar senha</button>
      <button type="button" class="btn small danger" data-act="remove">Remover</button>
    </div>
  </div>
</li>`;
  }

  /** Uma faixa por casa: a cor de dentro é a parte do saldo somado que está nela. */
  function houseHtml(g, total) {
    const id = g.site.id;
    const open = openHouses.has(id);
    const bad = g.accs.filter((a) => a.status && a.status !== 'ok' && !noBalance(a)).length;
    const off = g.accs.filter((a) => !a.enabled).length;
    const dry = g.accs.filter((a) => a.enabled && noBalance(a));
    const known = g.accs.some((a) => a.balance != null || a.pending);
    const empty = known && g.bal < 1;
    const skipped = !dry.length ? '' : empty ? 'o bot pula até você depositar' : `${dry.length} sem saldo`;
    const notes = [g.accs.length > 1 ? `${g.accs.length} contas` : '', bad ? `<b class="house-bad">${bad} com erro</b>` : '', off ? `${off} pausada${off > 1 ? 's' : ''}` : '', skipped].filter(Boolean).join(' · ');
    const bal = !known ? '<span class="house-bal">—</span>' : empty ? '<span class="house-bal low">sem saldo</span>' : `<span class="house-bal" data-bal="site-${esc(id)}">${brl(g.bal)}</span>`;
    const share = total > 0 ? (g.bal / total) * 100 : 0;
    return `<section class="house" aria-label="${esc(g.site.name)}">
  <div class="house-row"${share ? ` title="${Math.round(share)}% do saldo somado"` : ''}>
    ${share ? `<i class="house-fill" style="width:${share.toFixed(2)}%"></i>` : ''}
    <button type="button" class="house-head" data-house="${esc(id)}" aria-expanded="${open}">${icon(id, 30)}<span class="house-name"><strong>${esc(g.site.name)}</strong>${notes ? `<small>${notes}</small>` : ''}</span>${bal}</button>
    ${empty && dry.length ? `<button type="button" class="btn small house-dep" data-house-dep="${dry[0].id}" aria-label="Depositar na ${esc(g.site.name)}">Depositar</button>` : ''}
  </div>
  <div class="house-body" ${open ? '' : 'hidden'}>
    <ul class="accounts">${g.accs.map(accountCard).join('')}</ul>
    <a class="house-link" href="${esc(g.site.url)}" target="_blank" rel="noopener">Abrir o site da ${esc(g.site.name)}</a>
  </div>
</section>`;
  }

  function renderAccounts(force = false) {
    const box = $('bot-accounts');
    const active = box.contains(document.activeElement) ? document.activeElement : null;
    // Não redesenha com um campo em edição ou um depósito/saque aberto (a atualização periódica apagaria o que foi digitado).
    if (!force && (active?.matches('input:not([type="checkbox"]), textarea') || money)) return;
    if (!state.accounts.length) {
      box.innerHTML = '<p class="bot-empty">Nenhuma conta ainda. Toque em "+ Conta" para conectar a primeira.</p>';
      return;
    }
    const groups = houses();
    const total = groups.reduce((sum, g) => sum + g.bal, 0);
    openHouses ??= new Set([groups[0]?.site.id]);
    // Redesenhar tira o foco do botão: devolve para o mesmo depois.
    const at = active?.dataset.house ? `[data-house="${active.dataset.house}"]` : active?.dataset.act && active.closest('.acc') ? `.acc[data-id="${active.closest('.acc').dataset.id}"] [data-act="${active.dataset.act}"]` : null;
    box.innerHTML = groups.map((g) => houseHtml(g, total)).join('');
    if (at) box.querySelector(at)?.focus({ preventScroll: true });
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
    const bets = live.filter((b) => !isClosed(b));
    const placed = live.filter((b) => b.status === 'placed');
    const ignored = state.ignored.map((x) => ({ ...x, status: 'ignored', at: null, stake: null, accountId: null, active: true }));
    const missed = [...bets.filter((b) => b.status !== 'placed'), ...ignored];
    return { placed, missed, closed };
  }

  const LABEL = { placed: 'Pega', failed: 'Não pega', pending: 'Vai tentar de novo', skipped: 'Não pega', ignored: 'Fora do ajuste' };
  /** Motivo agrupado (sem números variáveis): "odd diferente do alvo (1.50)" -> "odd diferente do alvo" */
  const reasonKey = (b) => String(b.reason ?? LABEL[b.status] ?? '').replace(/\s*\(.*\)\s*$/, '').replace(/^odd [\d.,]+ /, 'odd ');

  /** Grupos de "ficaram de fora": o primeiro que casa com o motivo leva; o resto cai em "Outros motivos". */
  const RULES = [
    { key: 'modelo', re: /^modelo: /, title: 'O modelo não aprovou', desc: () => 'A odd é a do seu alvo, mas a chance não compensa' },
    { key: 'analise', re: /^modelo ainda/, title: 'Ainda em análise', desc: () => 'O modelo ainda está calculando a chance' },
    { key: 'odd', re: /^odd /, title: 'Odd fora do alvo', desc: () => `Diferente de ${state.settings.targetOdds.map(odd).join(' e ')}` },
    { key: 'criar', re: /^"Criar aposta"/, title: '"Criar aposta" com várias seleções', desc: () => 'O bot ainda não monta esse tipo' },
    { key: 'pausada', re: /^conta pausada/, title: 'Conta pausada', desc: () => 'Ative a conta para o bot apostar' },
    { key: 'desligado', re: /^bot desligado/, title: 'Bot desligado', desc: () => 'Ligue o bot para ele apostar' },
    { key: 'outros', re: /^/, title: 'Outros motivos', desc: () => '' },
  ];

  /** Motivo em frase. No corte do modelo, a chance que faltava: (1 + ganho mínimo) ÷ odd. */
  function missReason(b) {
    const raw = String(b.reason ?? '').replace(/^modelo: /, '');
    const m = /^valor de .*\(chance de (\d+)%\), abaixo do mínimo de (\d+)%/.exec(raw);
    const need = m ? Math.ceil((100 + Number(m[2])) / b.odds - 1e-9) : 0;
    if (m && need > Number(m[1])) return `Chance de ${m[1]}%, precisa de ${need}%`;
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  /** Junta a mesma aposta com o mesmo motivo em várias contas numa linha só, com a contagem de contas. */
  function mergeAccounts(items) {
    const by = new Map();
    for (const b of items) {
      const key = `${b.listingId}|${reasonKey(b)}|${isClosed(b)}`;
      const g = by.get(key) ?? { ...b, ids: new Set() };
      if (b.accountId) g.ids.add(b.accountId);
      if (b.at > g.at) Object.assign(g, b);
      by.set(key, g);
    }
    return [...by.values()];
  }

  function missRow(b, showWhy) {
    const ignored = b.status === 'ignored';
    const why = [showWhy ? missReason(b) : '', b.ids.size > 1 ? `${b.ids.size} contas` : ''].filter(Boolean).join(' · ');
    // Só as que o bot não tentou podem ser escolhidas à mão; "Criar aposta" ele não monta.
    const builder = /^Criar aposta/i.test(b.market) || b.selection.includes(' + ');
    const canPick = ignored && !builder && state.accounts.some((a) => a.site === b.site && a.enabled);
    const act = canPick
      ? '<button type="button" class="btn small ghost" data-pick="on">Apostar</button>'
      : `<span class="miss-st">${ignored || b.status === 'skipped' ? '' : b.active === false ? 'Encerrada' : LABEL[b.status]}</span>`;
    const time = b.at && b.status !== 'skipped' ? when(b.at) : b.startTime ? `jogo ${when(b.startTime)}` : when(b.at);
    return `<li class="miss" data-listing="${esc(b.listingId)}">
  <div class="miss-main"><strong>${esc(b.selection)}</strong><small>${esc(b.market)}</small>
    <small>${icon(b.site, 16)} <a href="${esc(b.url)}" target="_blank" rel="noopener" title="Abrir na ${esc(siteName(b.site))}">${esc(b.eventName)}</a>${time ? ` · ${time}` : ''}</small>${why ? `<small class="miss-why">${esc(why)}</small>` : ''}</div>
  <strong class="miss-odd">${odd(b.odds)}</strong>
  ${act}
</li>`;
  }

  /** Lista curta com "Ver mais" (a lista inteira só entra na página quando pedida). */
  function missList(key, items, showWhy, max) {
    const shown = missAll.has(key) ? items : items.slice(0, max);
    const more = items.length > max ? `<li class="miss-more"><button type="button" data-miss-all="${key}">${missAll.has(key) ? 'Ver menos' : `Ver mais ${items.length - max}`}</button></li>` : '';
    return `<ul class="miss-list">${shown.map((b) => missRow(b, showWhy)).join('')}${more}</ul>`;
  }

  function missFold(key, title, desc, items, showWhy) {
    const open = missOpen.has(key);
    return `<section class="miss-fold">
  <button type="button" class="miss-head" data-miss-fold="${key}" aria-expanded="${open}"><span class="miss-title"><strong>${esc(title)}</strong>${desc ? `<small>${esc(desc)}</small>` : ''}</span><span class="n">${items.length}</span></button>
  ${open ? missList(key, items, showWhy, 10) : ''}
</section>`;
  }

  /** "Não pegas", dentro de "Para pegar": primeiro o que o bot tentou, depois o que ficou de fora pela regra. */
  function renderBets() {
    const groups = betItems();
    if (!liveRows) $('bot-n-live').textContent = new Set(groups.placed.map((b) => b.listingId)).size;
    const missed = mergeAccounts(groups.missed);
    const closed = mergeAccounts(groups.closed);
    $('bot-n-missed').textContent = missed.length;

    const counts = new Map();
    for (const b of missed) counts.set(b.site, (counts.get(b.site) ?? 0) + 1);
    for (const b of closed) if (!counts.has(b.site)) counts.set(b.site, 0);
    if (betSite && !counts.has(betSite)) counts.set(betSite, 0);
    const sel = $('bot-miss-site');
    // Aberto pelo usuário: não redesenha as opções embaixo do dedo.
    if (document.activeElement !== sel || !sel.options.length) {
      sel.innerHTML =
        `<option value="">Todas as casas (${missed.length})</option>` +
        [...counts].sort((x, y) => siteRank(x[0]) - siteRank(y[0])).map(([id, n]) => `<option value="${esc(id)}">${esc(siteName(id))} (${n})</option>`).join('');
      sel.value = betSite ?? '';
    }
    sel.parentElement.hidden = !counts.size;

    const here = (b) => !betSite || b.site === betSite;
    const newest = (x, y) => (y.at ?? 0) - (x.at ?? 0);
    const tried = missed.filter((b) => here(b) && (b.status === 'failed' || b.status === 'pending')).sort(newest);
    const gone = closed.filter(here).sort(newest);
    const rules = new Map(RULES.map((r) => [r, []]));
    for (const b of missed) if (here(b) && (b.status === 'ignored' || b.status === 'skipped')) rules.get(RULES.find((r) => r.re.test(b.reason ?? ''))).push(b);
    const out = [...rules].filter(([, l]) => l.length);
    const outN = out.reduce((n, [, l]) => n + l.length, 0);
    const soon = (x, y) => (x.startTime ?? Infinity) - (y.startTime ?? Infinity) || 0;

    const title = (t, n) => `<h4 class="miss-h">${t} <span class="n">${n}</span></h4>`;
    $('bot-missed').innerHTML =
      tried.length || gone.length || outN
        ? title('O bot tentou e não conseguiu', tried.length) +
          (tried.length ? `<div class="miss-box">${missList('tentou', tried, true, 3)}</div>` : '<p class="miss-none">Nenhuma tentativa falhou nos últimos 7 dias.</p>') +
          (gone.length ? missFold('encerradas', 'Tentou até a aumentada encerrar', 'A aumentada saiu da casa e o bot parou de tentar', gone, true) : '') +
          (outN ? title('Ficaram de fora pela sua regra', outN) + out.map(([r, l]) => missFold(r.key, r.title, r.desc(), l.sort(soon), r.key === 'modelo' || r.key === 'outros')).join('') : '')
        : `<p class="bot-empty">${betSite ? `Nada na ${esc(siteName(betSite))} agora.` : 'Nada ficou de fora nos últimos 7 dias.'}</p>`;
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
    // Boas: passam na regra e ainda falta conta para apostar; a de maior valor primeiro.
    const good = all.filter((o) => o.analysis && !o.analysis.blocked && !(o.placed && o.placed >= o.accounts)).sort((a, b) => (b.analysis.ev ?? 0) - (a.analysis.ev ?? 0));
    return { all, good, picked: all.filter((o) => o.picked) };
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
    $('bot-n-open').textContent = g.good.length;
    $('bot-n-good').textContent = g.good.length;
    $('bot-n-picked').textContent = g.picked.length;
    $('bot-open-pane').hidden = openFilter === 'missed';
    $('bot-missed-pane').hidden = openFilter !== 'missed';
    if (openFilter === 'missed') return;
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
        : `<li class="bot-empty">${openFilter === 'good' ? 'Nenhuma boa para pegar agora. Veja "Todas" para as outras aumentadas.' : openFilter === 'picked' ? 'Você ainda não escolheu nenhuma.' : 'Nenhuma aumentada aberta nos sites do bot.'}</li>`;
  }

  // ---------------------------------------------------------------- busca

  const plain = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  /** Todas as palavras precisam aparecer no jogo ou na aposta, em qualquer ordem. */
  const matches = (b) => {
    const text = plain(`${b.eventName} ${b.label ?? ''} ${b.market} ${b.selection}`);
    return query.every((w) => text.includes(w));
  };

  function searchRow(b, { title, sub, why = '', side }) {
    return `<li class="miss" data-listing="${esc(b.listingId)}">
  <div class="miss-main"><strong>${esc(title)}</strong>${sub}${why ? `<small class="miss-why">${esc(why)}</small>` : ''}</div>
  <strong class="miss-odd">${odd(b.odds)}</strong>
  ${side}
</li>`;
  }

  const searchGame = (b, tail) =>
    `<small>${icon(b.site, 16)} <a href="${esc(b.url)}" target="_blank" rel="noopener" title="Abrir na ${esc(siteName(b.site))}">${esc(vsName(b.eventName))}</a>${tail ? ` · ${tail}` : ''}</small>`;

  /** Aposta feita (aberta ou encerrada). */
  function searchBet(g) {
    const live = g.result === 'open' ? (liveNow.get(g.listingId)?.live ?? g.live) : null;
    const flat = g.result === 'void' || g.result === 'rejected' || g.profit == null;
    const side =
      g.result === 'open'
        ? `<span class="miss-st">${brl(g.stake)}<br> volta ${brl(g.ret)}</span>`
        : `<span class="miss-st"><b class="${flat ? '' : tone(g.profit)}">${flat ? (RES[g.result] ?? esc(g.result)) : signed(g.profit)}</b><br>${brl(g.stake)}</span>`;
    const score = scoreText(live?.score ?? g.score);
    return searchRow(g, { title: g.label, sub: searchGame(g, [esc(score), when(g.startTime ?? g.at)].filter(Boolean).join(' · ') + accountsHtml(g)), why: live?.text ?? '', side });
  }

  /** Aumentada aberta para pegar. */
  function searchOpen(o) {
    const a = o.analysis;
    const side = o.placed
      ? `<span class="miss-st">Apostada em ${o.placed} de ${o.accounts}</span>`
      : !state.accounts.some((x) => x.site === o.site && x.enabled)
        ? '<span class="miss-st">Sem conta ativa</span>'
        : `<button type="button" class="btn small ghost" data-pick="${o.picked ? 'off' : 'on'}">${o.picked ? 'Desfazer' : 'Apostar'}</button>`;
    const why = !a ? 'Analisando…' : !a.signals ? 'Sem análise' : a.blocked ? missReason({ reason: a.blocked, odds: o.odds }) : `Boa: chance de ${pct(a.p)}`;
    return searchRow(o, { title: o.selection, sub: `<small>${esc(o.market)}</small>${searchGame(o, o.startTime ? `jogo ${when(o.startTime)}` : '')}`, why, side });
  }

  /** Resultado da busca: junta Abertas, Para pegar, Não pegas e Resultados, no lugar do painel da aba. */
  function renderSearch() {
    const on = query.length > 0;
    const box = $('bot-search-box');
    $('bot-side').classList.toggle('searching', on);
    box.hidden = !on;
    if (!on || !state) return;
    const groups = betItems();
    const open = (state.open ?? []).filter(matches);
    const openIds = new Set(open.map((o) => o.listingId));
    // A que está em "Para pegar" não repete em "Não pegas", a não ser que o bot tenha tentado.
    const missed = mergeAccounts([...groups.missed, ...groups.closed].filter((b) => matches(b) && !(b.status === 'ignored' && openIds.has(b.listingId))));
    const live = liveRows && groupBets(liveRows.filter((r) => r.result === 'open' && matches(r)));
    const done = results && groupBets(results.filter((r) => r.result !== 'open' && matches(r))).sort((x, y) => (y.startTime ?? y.at) - (x.startTime ?? x.at));
    const sections = [
      ['live', 'Abertas', live ?? [], searchBet],
      ['open', 'Para pegar', open, searchOpen],
      ['missed', 'Não pegas', missed.sort((x, y) => (y.at ?? 0) - (x.at ?? 0)), (b) => missRow(b, true)],
      ['done', 'Resultados', done ?? [], searchBet],
    ].filter(([, , list]) => list.length);
    const max = 10;
    const loading = !live || !done;
    const html =
      sections
        .map(([key, title, list, row]) => {
          const all = searchAll.has(key);
          const more = list.length > max ? `<li class="miss-more"><button type="button" data-search-all="${key}">${all ? 'Ver menos' : `Ver mais ${list.length - max}`}</button></li>` : '';
          return `<h4 class="miss-h">${title} <span class="n">${list.length}</span></h4><div class="miss-box"><ul class="miss-list">${(all ? list : list.slice(0, max)).map(row).join('')}${more}</ul></div>`;
        })
        .join('') +
      (loading
        ? '<p class="bot-empty" role="status">Buscando nas apostas feitas…</p>'
        : sections.length
          ? ''
          : `<p class="bot-empty" role="status">Nenhuma aposta com "${esc($('bot-search').value.trim())}". Confira o nome ou tente só uma parte dele.</p>`);
    // Igual ao que está na tela: não redesenha (não tira o foco nem o toque de um botão).
    if (renderSearch.html === html) return;
    renderSearch.html = html;
    box.innerHTML = html;
  }

  function setQuery(text) {
    const was = query.length > 0;
    query = plain(text).split(/\s+/).filter(Boolean);
    searchAll.clear();
    renderSearch();
    if (query.length && !was && state) {
      loadLive();
      if (!results) loadResults(false);
    }
  }

  function setView(v) {
    // Trocar de aba sai da busca.
    clearTimeout(setQuery.t);
    if (query.length || $('bot-search').value) {
      $('bot-search').value = '';
      setQuery('');
    }
    view = v;
    for (const b of document.querySelectorAll('#tab-bot [data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === v));
    $('bot-open-box').hidden = v !== 'open';
    $('bot-live-box').hidden = v !== 'live';
    $('bot-results-box').hidden = v !== 'results';
    if (v === 'live') loadLive();
    $('bot-rank-box').hidden = v !== 'rank';
    if (v === 'rank') loadRank();
    if (v === 'results') loadResults(!results || !resFull);
    syncLive();
  }

  function render() {
    renderSettings();
    renderAccounts();
    renderBets();
    renderOpen();
    if (!view) setView('live');
    renderSearch();
  }

  async function load() {
    try {
      state = await api('bot');
      if (state) render();
      if (state && (view === 'live' || query.length)) loadLive();
      if (state && (view === 'results' || query.length)) loadResults(false);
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

  /**
   * Busca as apostas de todo o histórico. Na primeira vez mostra o que o servidor já sabe e depois
   * pede para ele conferir na casa (mais lento).
   */
  async function loadResults(first) {
    const seq = ++resSeq;
    if (first) {
      resFull = true;
      renderResults();
    }
    try {
      for (const check of first ? [false, true] : [false]) {
        const r = await api('bot-results', { since: 0, check });
        if (seq !== resSeq || !r) return;
        results = r.rows;
        renderResults();
        renderSearch();
      }
    } catch (err) {
      if (seq !== resSeq) return;
      showMsg(err.message);
      if (!results) $('bot-res-body').innerHTML = '<p class="bot-empty">Não deu para carregar os resultados. Tenta de novo em 30 segundos.</p>';
    }
  }

  /** Apostas em andamento (o servidor confere na casa sozinho e avisa quando fecha). */
  async function loadLive() {
    const seq = ++liveSeq;
    if (!liveRows) renderLive();
    try {
      const r = await api('bot-results', { since: 0, open: true });
      if (seq !== liveSeq || !r) return;
      liveRows = r.rows;
      renderLive();
      renderSearch();
    } catch (err) {
      if (seq !== liveSeq) return;
      showMsg(err.message);
      if (!liveRows) $('bot-live-body').innerHTML = '<p class="bot-empty">Não deu para carregar as apostas abertas. Tenta de novo em 30 segundos.</p>';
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
    body.innerHTML = `<div class="live-scroll">${openHtml(open) || '<p class="bot-empty">Nenhuma aposta aberta agora. As que já terminaram ficam em Resultados.</p>'}</div>`;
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
  function summaryHtml(done, label = 'Lucro') {
    const settled = done.filter((g) => g.profit != null);
    const staked = settled.reduce((s, g) => s + g.stake, 0);
    const profit = settled.reduce((s, g) => s + g.profit, 0);
    const green = done.filter((g) => g.result === 'green').length;
    const red = done.filter((g) => g.result === 'red').length;
    const other = done.length - green - red;
    return `<div class="res-sum">
  <div class="res-sum-top">
    <div><span class="res-k">${esc(label)}</span><strong class="res-big ${tone(profit)}">${signed(profit)}</strong></div>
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

  /** A aba Abertas está na tela: o servidor manda o ao vivo (preferência do websocket). */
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

  /** Mais de uma conta na casa: diz em qual delas a aposta está. */
  const oneAccount = (g) => (g.accounts[0] && state.accounts.filter((a) => a.site === g.site).length > 1 ? ` · ${esc(g.accounts[0])}` : '');

  function openItemHtml(g, now = Date.now()) {
    return `<li class="ri live" data-lid="${esc(g.listingId)}">
  ${boardHtml(g, now)}
  <div class="ri-bet">
    <div class="ri-head"><a class="ri-title" href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.label)}</a><span class="ri-odd">${odd(g.odds)}</span></div>
    ${liveStatusHtml(g, now)}
    <div class="ri-meta">${icon(g.site, 14)} ${esc(siteName(g.site))}${accountsHtml(g) || oneAccount(g)} · ${brl(g.stake)} → ${brl(g.ret)}</div>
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
    return `<section class="res-sec" aria-label="Apostas abertas">
  <div class="res-sec-head"><h4>Apostas abertas <span class="n">${items.length}</span></h4><span class="res-note">${brl(inPlay)} em jogo, pode voltar ${brl(items.reduce((s, g) => s + g.ret, 0))}${realtime ? ' · ' : ''}${note}</span></div>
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
    if (query.length) renderSearch();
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
    // Abertas, Não pegas e Resultados: troca só as linhas destas apostas.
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
      renderSearch();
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

  /** Um dia: lucro e green/red no topo e as apostas separadas por casa, cada casa com o seu lucro. */
  function dayHtml(k, list) {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const date = keyDate(k).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    const name = k === dayKey(today) ? 'Hoje' : k === dayKey(yesterday) ? 'Ontem' : keyDate(k).toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', '');
    const count = (l) => `${l.filter((g) => g.result === 'green').length} green · ${l.filter((g) => g.result === 'red').length} red`;
    const p = profitOf(list);
    const item = (g) => {
      const mark = g.result === 'green' ? ['green', '✓'] : g.result === 'red' ? ['red', '✕'] : ['', '–'];
      const flat = g.result === 'void' || g.result === 'rejected' || g.profit == null;
      const note = g.provisional ? ' · <span class="ri-prov">a casa ainda vai pagar</span>' : g.result === 'cashout' ? ' · cashout' : '';
      return `<li class="ri done" data-lid="${esc(g.listingId)}">
  <span class="ri-mark ${mark[0]}" role="img" aria-label="${RES[g.result] ?? esc(g.result)}">${mark[1]}</span>
  <div class="ri-what"><a class="ri-title" href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.label)}</a><span class="ri-sub">${finalScore(g)}${note}</span></div>
  <div class="ri-money"><strong class="${flat ? 'flat' : tone(g.profit)}">${flat ? (RES[g.result] ?? esc(g.result)) : signed(g.profit)}</strong><small>${brl(g.stake)} · ${odd(g.odds)}${accountsHtml(g)}</small></div>
</li>`;
    };
    const houses = new Map();
    for (const g of list) houses.set(g.site, [...(houses.get(g.site) ?? []), g]);
    const house = ([site, l]) => {
      const hp = profitOf(l);
      return `<section class="res-house" aria-label="${esc(siteName(site))}"><div class="res-house-head">${icon(site, 20)}<b>${esc(siteName(site))}</b><span>${count(l)}</span><strong class="${tone(hp)}">${signed(hp)}</strong></div><ul class="res-list">${l.map(item).join('')}</ul></section>`;
    };
    const body = [...houses].sort((x, y) => siteRank(x[0]) - siteRank(y[0])).map(house).join('');
    return `<section class="res-day" aria-label="Apostas de ${date}"><header><b>${name}, ${date}</b><span>${count(list)}</span><strong class="${tone(p)}">${signed(p)}</strong></header>${body}</section>`;
  }

  /** "Flamengo 2 x 1 Palmeiras" (sem placar, só os times). */
  function finalScore(g) {
    const teams = g.eventName.split(/\s+vs\.?\s+/i);
    const sc = /^(\d+):(\d+)$/.exec(g.score ?? '');
    if (teams.length === 2 && sc) return `${esc(teams[0])} <b>${sc[1]} x ${sc[2]}</b> ${esc(teams[1])}`;
    return [vsName(g.eventName), scoreText(g.score)].filter(Boolean).map(esc).join(' · ');
  }

  const monthName = (month) => {
    const [y, m] = month.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', ...(y === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  };

  /** Encerradas por dia do jogo ("2026-12-21" -> apostas, a mais nova primeiro). */
  function byDay(items) {
    const day = (g) => g.startTime ?? g.at;
    const days = new Map();
    for (const g of items.sort((a, b) => day(b) - day(a) || b.at - a.at)) {
      const k = dayKey(day(g));
      days.set(k, [...(days.get(k) ?? []), g]);
    }
    return days;
  }

  /** Mês com as setas para os outros meses que têm aposta encerrada. */
  function calHeadHtml(months, month) {
    const at = months.indexOf(month);
    const nav = (to, label, sign) => `<button type="button" class="cal-nav" data-cal-month="${to ?? ''}" aria-label="${label}"${to ? '' : ' disabled'}>${sign}</button>`;
    return `${nav(months[at - 1], 'Mês anterior', '‹')}<b aria-live="polite">${monthName(month)}</b>${nav(months[at + 1], 'Próximo mês', '›')}`;
  }

  /** Calendário do mês com o lucro de cada dia e as apostas do dia escolhido. */
  function calendarHtml(days, month, inMonth) {
    const sel = inMonth.includes(calDay) ? calDay : inMonth.at(-1);
    const [y, m] = month.split('-').map(Number);
    const today = dayKey(Date.now());
    const cells = [];
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
      const k = `${month}-${String(d).padStart(2, '0')}`;
      const list = days.get(k);
      if (!list) {
        cells.push(`<span class="cal-day${k > today ? ' off' : ''}"><small>${d}</small></span>`);
        continue;
      }
      const p = profitOf(list);
      cells.push(
        `<button type="button" class="cal-day ${tone(p)}" data-cal-day="${k}" aria-pressed="${k === sel}" aria-label="Dia ${d}: ${signed(p)} em ${list.length} aposta${list.length > 1 ? 's' : ''}"><small>${d}</small><b>${shortMoney(p)}</b></button>`,
      );
    }
    const sums = inMonth.map((k) => profitOf(days.get(k)));
    const up = sums.filter((p) => p > 0).length;
    const down = sums.filter((p) => p < 0).length;
    return `<div class="cal" style="--start:${((new Date(y, m - 1, 1).getDay() + 6) % 7) + 1}">${['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((w) => `<em aria-hidden="true">${w}</em>`).join('')}${cells.join('')}</div>
<p class="cal-note">${up} dia${up === 1 ? '' : 's'} no lucro, ${down} no prejuízo</p>
${dayHtml(sel, days.get(sel))}`;
  }

  function renderResults() {
    const body = $('bot-res-body');
    const sel = $('bot-res-site');
    if (!results) {
      body.innerHTML = '<p class="bot-empty">Carregando…</p>';
      return;
    }
    // Casas no seletor (só remonta quando a lista muda, para não fechar o seletor aberto).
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
      $('bot-cal-head').innerHTML = '';
      body.innerHTML = `<p class="bot-empty">Nenhuma aposta encerrada${resSite ? ` na ${esc(siteName(resSite))}` : ''} ainda.</p>`;
      return;
    }
    const days = byDay(groupBets(rows));
    const keys = [...days.keys()].sort();
    const months = [...new Set(keys.map((k) => k.slice(0, 7)))];
    // Mês escolhido que não existe para esta casa: volta para o mais recente.
    const month = months.includes(calMonth) ? calMonth : months.at(-1);
    const inMonth = keys.filter((k) => k.startsWith(month));
    const scroll = body.querySelector('.res-scroll')?.scrollTop ?? 0;
    const focus = $('bot-results-box').contains(document.activeElement) ? document.activeElement.dataset : {};
    $('bot-cal-head').innerHTML = calHeadHtml(months, month);
    body.innerHTML = `${summaryHtml(inMonth.flatMap((k) => days.get(k)), `Lucro em ${monthName(month)}`)}<div class="res-scroll">${calendarHtml(days, month, inMonth)}</div>
<div class="res-foot"><button type="button" class="link-btn" data-res-act="export">Baixar planilha</button><span>Só apostas feitas pelo bot, com o resultado lido na própria casa. A planilha traz todos os meses e as apostas em andamento.</span></div>`;
    body.querySelector('.res-scroll').scrollTop = scroll;
    // Redesenhou com o foco no calendário: devolve para o mesmo dia (ou para o dia aberto, se trocou o mês).
    if (focus.calDay) body.querySelector(`[data-cal-day="${focus.calDay}"]`)?.focus({ preventScroll: true });
    else if (focus.calMonth != null) body.querySelector('.cal-day[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  /** Planilha de todo o histórico da casa escolhida (confere antes as que estão sem resultado). */
  async function exportResults(btn) {
    btn.disabled = true;
    btn.textContent = 'Gerando…';
    try {
      const { rows } = await api('bot-results', { since: 0, check: true });
      const list = resSite ? rows.filter((r) => r.site === resSite) : rows;
      if (!list.length) showMsg('Nenhuma aposta para baixar.');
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
    const done = groupBets(rankRows).filter((g) => g.result !== 'open' && g.profit != null);
    if (!done.length) {
      body.innerHTML = '<p class="bot-empty">Nenhuma aposta do bot encerrada neste período.</p>';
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
<p class="hint">Só as apostas feitas pelo bot e já encerradas. A mesma aposta em várias contas conta como uma, com os valores somados. Com poucas apostas, a posição da casa ainda pode mudar bastante.</p>`;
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
    $('bot-rule-open').addEventListener('click', (e) => {
      const open = $('bot-rule').hidden;
      $('bot-rule').hidden = !open;
      e.currentTarget.setAttribute('aria-expanded', String(open));
      e.currentTarget.textContent = open ? 'Fechar' : 'Alterar regra';
    });
    // Abrir e fechar mexe só na casa tocada: um depósito em preenchimento continua como está.
    $('bot-accounts').addEventListener('click', (e) => {
      const dep = e.target.closest('[data-house-dep]');
      if (dep) {
        const id = Number(dep.dataset.houseDep);
        openHouses.add(state.accounts.find((a) => a.id === id).site);
        // Já aberto nesta conta (casa só recolhida): mostra de novo em vez de fechar.
        if (money?.id === id && money.kind === 'deposit') renderAccounts(true);
        else openMoney(id, 'deposit');
        return;
      }
      const head = e.target.closest('[data-house]');
      if (!head) return;
      const id = head.dataset.house;
      if (!openHouses.delete(id)) openHouses.add(id);
      head.setAttribute('aria-expanded', String(openHouses.has(id)));
      head.closest('.house').querySelector('.house-body').hidden = !openHouses.has(id);
    });
    $('bot-miss-site').addEventListener('change', (e) => {
      betSite = e.target.value || null;
      renderBets();
    });
    $('bot-missed').addEventListener('click', (e) => {
      const b = e.target.closest('[data-miss-fold], [data-miss-all]');
      if (!b) return;
      const attr = b.dataset.missFold ? 'miss-fold' : 'miss-all';
      const key = b.dataset.missFold ?? b.dataset.missAll;
      const set = b.dataset.missFold ? missOpen : missAll;
      if (!set.delete(key)) set.add(key);
      renderBets();
      // A lista foi redesenhada: devolve o foco para quem usa teclado.
      $('bot-missed').querySelector(`[data-${attr}="${key}"]`)?.focus({ preventScroll: true });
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
      openHouses?.add($('bot-add-site').value);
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
      btn.textContent = 'Atualizar';
    });
    $('bot-accounts').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const li = btn.closest('.acc');
      const id = Number(li.dataset.id);
      const a = state.accounts.find((x) => x.id === id);
      const kind = btn.dataset.act;
      if (kind === 'cfg') {
        if (!openCfg.delete(id)) openCfg.add(id);
        btn.setAttribute('aria-expanded', String(openCfg.has(id)));
        li.querySelector('[data-cfg]').hidden = !openCfg.has(id);
        return;
      }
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
        await act(() => api('bot-settings', { mode: b.dataset.mode }), b.dataset.mode === 'manual' ? 'Modo manual: escolha as aumentadas em "Para pegar".' : 'Modo automático.');
      });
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
    const onPick = async (e) => {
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
    };
    $('bot-open').addEventListener('click', onPick);
    $('bot-missed').addEventListener('click', onPick);
    $('bot-search-box').addEventListener('click', onPick);
    $('bot-search-box').addEventListener('click', (e) => {
      const key = e.target.closest('[data-search-all]')?.dataset.searchAll;
      if (!key) return;
      if (!searchAll.delete(key)) searchAll.add(key);
      renderSearch();
      $('bot-search-box').querySelector(`[data-search-all="${key}"]`)?.focus({ preventScroll: true });
    });
    $('bot-search').addEventListener('input', (e) => {
      clearTimeout(setQuery.t);
      const text = e.target.value;
      // Limpar responde na hora; digitando, espera a pausa entre as teclas.
      if (!text.trim()) setQuery('');
      else setQuery.t = setTimeout(() => setQuery(text), 150);
    });

    $('bot-res-site').addEventListener('change', (e) => {
      resSite = e.target.value || null;
      renderResults();
    });
    $('bot-results-box').addEventListener('click', (e) => {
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
