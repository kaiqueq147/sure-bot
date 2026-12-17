// Assinatura em cripto: landing (/assinar), cobrança (/pagamento?t=…) e criação de conta (/cadastro?t=…).
// Fluxo portado do herofixed: valor único por cobrança, conferido na blockchain pelo servidor.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const page = document.body.dataset.page;

  async function api(path, body) {
    const opt = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
    const res = await fetch(path, { credentials: 'same-origin', ...opt });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { status: res.status });
    return data;
  }

  // ---------------------------------------------------------------- ícones de moeda e rede (SVG, sem imagem externa)
  const circle = (fill, inner, title, size) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 32 32" role="img" aria-label="${title}"><circle cx="16" cy="16" r="16" fill="${fill}"/>${inner}</svg>`;
  let gid = 0;
  function coinSvg(asset, size = 32) {
    if (asset === 'USDC')
      return circle('#2775CA', '<path d="M12.2 7.3a9.6 9.6 0 0 0 0 17.4M19.8 7.3a9.6 9.6 0 0 1 0 17.4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/><path d="M18.6 13.4c0-1.5-1-2.1-2.6-2.3v-1.6h-1.1v1.6c-1.5.2-2.5 1-2.5 2.3 0 1.5 1 2 2.6 2.3l.9.2c1 .2 1.4.5 1.4 1.1 0 .7-.7 1.1-1.7 1.1-1.1 0-1.9-.5-2-1.3h-1.3c.1 1.4 1.2 2.2 2.6 2.4v1.6h1.1v-1.6c1.6-.2 2.6-1.1 2.6-2.3 0-1.5-1-2-2.6-2.4l-.9-.2c-.9-.2-1.3-.5-1.3-1 0-.7.6-1 1.5-1 1 0 1.6.4 1.7 1.1z" fill="#fff"/>', 'USDC', size);
    if (asset === 'USDT')
      return circle('#26A17B', '<path d="M17.6 17.3c-.1 0-.7.1-1.6.1-.8 0-1.4 0-1.6-.1-3.2-.1-5.5-.7-5.5-1.4s2.3-1.2 5.5-1.4v2.2c.2 0 .8.1 1.6.1 1 0 1.4 0 1.6-.1v-2.2c3.2.2 5.5.7 5.5 1.4s-2.3 1.3-5.5 1.4zm0-3v-2h4.4V9.4H10v2.9h4.4v2c-3.6.2-6.3.9-6.3 1.8s2.7 1.6 6.3 1.8v6.3h3.2v-6.3c3.6-.2 6.3-.9 6.3-1.8s-2.7-1.6-6.3-1.8z" fill="#fff"/>', 'USDT', size);
    if (asset === 'SOL') {
      const id = `solg${++gid}`;
      return circle('#000', `<defs><linearGradient id="${id}" x1="8" y1="24" x2="24" y2="8" gradientUnits="userSpaceOnUse"><stop stop-color="#9945FF"/><stop offset="1" stop-color="#14F195"/></linearGradient></defs><path d="M10.5 19.6h11.6l-2.6 2.6H7.9zM10.5 9.8h11.6l-2.6 2.6H7.9zM19.5 14.7H7.9l2.6 2.6h11.6z" fill="url(#${id})"/>`, 'SOL', size);
    }
    if (asset === 'ETH')
      return circle('#627EEA', '<path d="M16 6v7.4l6.2 2.8z" fill="#fff" fill-opacity=".6"/><path d="M16 6l-6.2 10.2 6.2-2.8z" fill="#fff"/><path d="M16 21v5l6.2-8.6z" fill="#fff" fill-opacity=".6"/><path d="M16 26v-5l-6.2-3.6z" fill="#fff"/><path d="M16 19.8l6.2-3.6-6.2-2.8z" fill="#fff" fill-opacity=".2"/><path d="M9.8 16.2l6.2 3.6v-6.4z" fill="#fff" fill-opacity=".6"/>', 'ETH', size);
    return circle('#555', '', esc(asset), size);
  }
  function chainSvg(chain, size = 16) {
    if (chain === 'solana') return coinSvg('SOL', size);
    if (chain === 'ethereum') return coinSvg('ETH', size);
    const c = {
      base: ['#0052FF', '<path d="M15.9 25.6a9.6 9.6 0 1 0-9.5-10.9h12.7v2.2H6.4a9.6 9.6 0 0 0 9.5 8.7z" fill="#fff"/>', 'Base'],
      polygon: ['#8247E5', '<path d="M20.6 12.8c-.3-.2-.8-.2-1.1 0l-2.6 1.5-1.7 1-2.6 1.5c-.3.2-.8.2-1.1 0l-2-1.2c-.3-.2-.6-.5-.6-.9v-2.3c0-.4.2-.7.6-.9l2-1.1c.3-.2.8-.2 1.1 0l2 1.1c.3.2.6.5.6.9v1.5l1.7-1v-1.5c0-.4-.2-.7-.6-.9l-3.7-2.1c-.3-.2-.8-.2-1.1 0l-3.8 2.2c-.4.2-.6.5-.6.9v4.3c0 .4.2.7.6.9l3.7 2.1c.3.2.8.2 1.1 0l2.6-1.5 1.7-1 2.6-1.5c.3-.2.8-.2 1.1 0l2 1.1c.3.2.6.5.6.9v2.3c0 .4-.2.7-.6.9l-2 1.2c-.3.2-.8.2-1.1 0l-2-1.1c-.3-.2-.6-.5-.6-.9v-1.5l-1.7 1v1.5c0 .4.2.7.6.9l3.7 2.1c.3.2.8.2 1.1 0l3.7-2.1c.3-.2.6-.5.6-.9v-4.3c0-.4-.2-.7-.6-.9z" fill="#fff"/>', 'Polygon'],
      arbitrum: ['#213147', '<path d="M16 5.5l9.1 5.25v10.5L16 26.5l-9.1-5.25v-10.5z" fill="none" stroke="#9DCCED" stroke-width="1.4"/><path d="M17.7 11.2l4.6 8-1.9 1.1-4.6-8zM14.3 11.2l1.2.7-4.4 7.6-1.2-.7z" fill="#28A0F0"/><path d="M12.6 21.6l5.4-9.4 1.9 1.1-4.8 8.3z" fill="#fff"/>', 'Arbitrum'],
      optimism: ['#FF0420', '<text x="16" y="20.5" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="700" font-style="italic" fill="#fff">OP</text>', 'Optimism'],
      bsc: ['#F0B90B', '<path d="M16 8.2l2.4 2.4-4.3 4.3-2.4-2.4zM19.9 12l2.4 2.4-8.2 8.2-2.4-2.4zM12.1 12l2.4 2.4-2.4 2.4-2.4-2.4zM16 19.8l2.4 2.4L16 24.6l-2.4-2.4zM22.3 16l2.4 2.4-2.4 2.4-2.4-2.4z" fill="#fff"/>', 'BNB Chain'],
      avalanche: ['#E84142', '<path d="M19.6 21.9h3.9c.5 0 .8-.6.5-1l-1.9-3.4c-.3-.5-.9-.5-1.2 0l-1.9 3.4c-.2.5.1 1 .6 1zM15.4 8.6c-.3-.5-.9-.5-1.2 0L7.8 20.9c-.3.5.1 1 .6 1h4.3c.5 0 .9-.3 1.2-.7l3.5-6.3c.3-.4.3-1 0-1.4z" fill="#fff"/>', 'Avalanche'],
    }[chain];
    return c ? circle(c[0], c[1], c[2], size) : circle('#555', '', esc(chain), size);
  }
  /** Moeda grande com a rede no canto, como as carteiras mostram. */
  function coinBadge(asset, chain, size = 36) {
    const small = Math.round(size * 0.46);
    const net = chain && !(asset === 'SOL' && chain === 'solana') ? `<span class="coin-badge-net" style="width:${small + 4}px;height:${small + 4}px">${chainSvg(chain, small)}</span>` : '';
    return `<span class="coin-badge" style="width:${size}px;height:${size}px">${coinSvg(asset, size)}${net}</span>`;
  }

  const fmtDate = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });

  // ================================================================ /assinar
  async function initAssinar() {
    const BOOKS = [
      ['stake', 'Stake', 'US$'], ['polymarket', 'Polymarket', 'US$'], ['cloudbet', 'Cloudbet', 'US$'], ['thunderpick', 'Thunderpick', 'US$'],
      ['duel', 'Duel', 'US$'], ['golazo', 'Golazo', 'US$'], ['kalshi', 'Kalshi', 'US$'], ['apexium', 'Apexium', 'US$'], ['play99', '99play', 'R$'], ['br365', 'BR365', 'R$'], ['fut365', 'fut365', 'R$'],
      ['chute', 'Chute da Sorte', 'R$'], ['oddsturbo', 'OddsTurbo', 'R$'], ['bingoemcasa', 'Bingo em Casa', 'R$'], ['trunfo', 'Trunfo', 'R$'],
      ['velvetspin', 'Velvet Spin', 'R$'], ['betarobet', 'Betarobet', 'R$'], ['betou', 'Betou', 'R$'], ['spartans', 'Spartans', 'R$'],
    ];
    $('#book-grid').innerHTML = BOOKS.map(([id, name, cur]) => `<li><img src="/icons/books/${id}.png" width="28" height="28" alt="" loading="lazy" /><span>${esc(name)}</span><small>${cur}</small></li>`).join('');

    const form = $('#pay-form');
    const btn = $('#pay-btn');
    const err = $('#pay-error');
    let opts;
    try {
      opts = await api('/pay/options');
    } catch {
      opts = { ready: false, methods: [], priceUsd: 60, days: 30, me: null };
    }
    const price = `US$ ${opts.priceUsd}`;
    $('#price').textContent = price;
    $('#price-per').textContent = `/ ${opts.days} dias`;
    $('#terms').textContent = `Pagamento único: libera ${opts.days} dias. Sem renovação automática; é só pagar de novo quando acabar. Sures dependem de as odds ainda estarem disponíveis na hora da aposta; aposte com responsabilidade.`;
    document.querySelectorAll('.hero-cta .btn-primary').forEach((a) => (a.textContent = `Assinar por ${price} / ${opts.days} dias`));

    const me = opts.me;
    if (me) {
      $('#email-field').hidden = true;
      $('#alt-login').hidden = true;
      $('#top-login').textContent = 'Abrir o painel';
      $('#top-login').href = '/';
      const note = $('#renew-note');
      note.hidden = false;
      if (me.paidUntil == null) note.textContent = `Você entrou como ${me.email} e sua conta não tem prazo. Não precisa pagar.`;
      else if (me.hasAccess) note.textContent = `Você entrou como ${me.email}. Seu acesso vai até ${fmtDate(me.paidUntil)}; pagar agora soma mais ${opts.days} dias.`;
      else note.textContent = `Você entrou como ${me.email}. Seu acesso venceu em ${fmtDate(me.paidUntil)}; renove para voltar ao painel.`;
      note.classList.toggle('warn', !me.hasAccess);
    }
    if (new URLSearchParams(location.search).has('venceu') && !me) {
      const note = $('#renew-note');
      note.hidden = false;
      note.textContent = 'Seu acesso venceu. Renove abaixo com o mesmo e-mail da conta.';
      note.classList.add('warn');
    }

    if (!opts.ready || !opts.methods.length) {
      form.hidden = true;
      $('#not-ready').hidden = false;
      return;
    }

    // ---- seletor de moeda/rede
    const methods = opts.methods;
    const chains = [];
    for (const m of methods) if (!chains.some((c) => c.chain === m.chain)) chains.push({ chain: m.chain, network: m.network });
    let selected = methods.find((m) => m.key === 'sol-usdc') ?? methods[0];
    let chainFilter = null;
    const dlg = $('#tp-dialog');

    function renderCurrent() {
      $('#tp-open').innerHTML = `${coinBadge(selected.asset, selected.chain, 36)}<span class="tp-cur-txt"><b>${esc(selected.asset)}</b><small>Rede ${esc(selected.network)}</small></span><span class="tp-change">Trocar</span>`;
      const amount = selected.quoted ? `o equivalente a ${price} em SOL (cotação na hora)` : `${selected.amount} ${selected.asset}`;
      $('#pay-summary').innerHTML = `Você vai enviar <b>${esc(amount)}</b> (+ centavos de identificação) pela rede <b>${esc(selected.network)}</b>.${selected.highFee ? ' <span class="warn-txt">A taxa da rede Ethereum costuma passar de US$ 1; prefira Solana, Base ou Arbitrum.</span>' : ''}`;
    }
    function renderPicker() {
      const q = $('#tp-search').value.trim().toLowerCase();
      $('#tp-chains').innerHTML =
        `<li><button type="button" data-chain="" class="${chainFilter ? '' : 'on'}"><span class="all-ico">∗</span>Todas</button></li>` +
        chains.map((c) => `<li><button type="button" data-chain="${c.chain}" class="${chainFilter === c.chain ? 'on' : ''}">${chainSvg(c.chain, 20)}${esc(c.network)}</button></li>`).join('');
      const list = methods.filter((m) => (!chainFilter || m.chain === chainFilter) && (!q || `${m.asset} ${m.network}`.toLowerCase().includes(q)));
      $('#tp-list').innerHTML = list.length
        ? list
            .map(
              (m) =>
                `<li><button type="button" data-key="${m.key}" class="${m.key === selected.key ? 'on' : ''}">${coinBadge(m.asset, m.chain, 34)}<span class="tp-txt"><b>${esc(m.asset)}</b><small>${esc(m.network)}${m.highFee ? ' · taxa alta' : ''}</small></span>${m.key === selected.key ? '<i class="ui" style="--icon: url(/icons/ui/circle-check.svg)"></i>' : ''}</button></li>`,
            )
            .join('')
        : '<li class="tp-empty">Nada encontrado.</li>';
    }
    $('#tp-open').addEventListener('click', () => {
      renderPicker();
      dlg.showModal();
      $('#tp-search').focus();
    });
    $('#tp-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
    $('#tp-search').addEventListener('input', renderPicker);
    $('#tp-chains').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-chain]');
      if (!b) return;
      chainFilter = b.dataset.chain || null;
      renderPicker();
    });
    $('#tp-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-key]');
      if (!b) return;
      selected = methods.find((m) => m.key === b.dataset.key) ?? selected;
      renderCurrent();
      dlg.close();
    });
    renderCurrent();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      const email = $('#email').value.trim();
      if (!me && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        err.textContent = 'Informe um e-mail válido.';
        err.hidden = false;
        $('#email').focus();
        return;
      }
      btn.disabled = true;
      btn.classList.add('loading');
      try {
        const r = await api('/pay/create', { method: selected.key, email });
        location.href = r.url;
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
        btn.disabled = false;
        btn.classList.remove('loading');
      }
    });
  }

  // ================================================================ /pagamento
  function copyField(label, value, mono = true) {
    return `<div class="copy-field"><span class="cf-label">${esc(label)}</span><div class="cf-row"><code class="${mono ? 'mono' : ''}">${esc(value)}</code><button type="button" class="cf-btn" data-copy="${esc(value)}">Copiar</button></div></div>`;
  }
  async function initPagamento() {
    const root = $('#pay-root');
    const brand = root.querySelector('.auth-brand').outerHTML;
    const token = new URLSearchParams(location.search).get('t') ?? '';
    let timer = null;
    let tick = null;
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-copy]');
      if (!b) return;
      try {
        await navigator.clipboard.writeText(b.dataset.copy);
        b.textContent = 'Copiado';
        setTimeout(() => (b.textContent = 'Copiar'), 1500);
      } catch {
        /* sem permissão de área de transferência */
      }
    });
    const fail = (msg) => {
      root.innerHTML = `${brand}<h1>Cobrança não encontrada</h1><p class="auth-lead">${esc(msg)}</p><a class="btn-primary" href="/assinar#plano">Gerar nova cobrança</a>`;
    };
    if (!token) return fail('O link está incompleto. Gere uma nova cobrança.');

    let lastStatus = '';
    async function load() {
      let p;
      try {
        p = (await api(`/pay/status?t=${encodeURIComponent(token)}`)).payment;
      } catch (ex) {
        if (ex.status === 404) return fail('Este link não existe ou já foi apagado.');
        timer = setTimeout(load, 15_000);
        return;
      }
      if (p.status !== lastStatus) render(p);
      lastStatus = p.status;
      if (p.status === 'pending') timer = setTimeout(load, 10_000);
    }

    function steps(n) {
      const s = ['Envie o valor exato', 'Confirmação na blockchain', 'Acesso liberado'];
      return `<ol class="pay-steps">${s.map((t, i) => `<li class="${i < n ? 'done' : i === n ? 'cur' : ''}"><span>${i + 1}</span>${t}</li>`).join('')}</ol>`;
    }

    function render(p) {
      clearInterval(tick);
      const c = p.crypto;
      const head = `${brand}<div class="pay-hero">${coinBadge(c.asset, c.chain, 56)}<div><h1>${p.status === 'paid' ? 'Pagamento confirmado' : p.status === 'expired' ? 'Cobrança expirada' : `Pagar com ${esc(c.asset)}`}</h1><div class="pills"><span class="pill">${coinSvg(c.asset, 14)}${esc(c.asset)}</span><span class="pill">${chainSvg(c.chain, 14)}Rede ${esc(c.network)}</span></div></div></div>`;

      if (p.status === 'paid') {
        const tx = c.tx_url ? `<a class="tx-link" href="${esc(c.tx_url)}" target="_blank" rel="noopener">Ver a transação<i class="ui" style="--icon: url(/icons/ui/external-link.svg)"></i></a>` : '';
        let action;
        if (p.renewal || p.used) action = `<p class="form-ok">${p.renewal ? `Somamos ${p.days} dias ao acesso de ${esc(p.email)}.` : 'Esta cobrança já criou uma conta.'}</p><a class="btn-primary" href="/">Abrir o painel</a>`;
        else action = `<p class="form-ok">Recebemos o pagamento de ${esc(p.email)}. Falta só criar a senha.</p><a class="btn-primary" href="/cadastro?t=${encodeURIComponent(token)}">Criar minha conta</a>`;
        root.innerHTML = `${head}${steps(3)}${action}${tx}`;
        return;
      }
      if (p.status === 'expired') {
        root.innerHTML = `${head}<p class="auth-lead">O prazo para enviar acabou. Se você já enviou, fale com o administrador com o hash da transação; senão, gere uma cobrança nova.</p><a class="btn-primary" href="/assinar#plano">Gerar nova cobrança</a>`;
        return;
      }
      const usd = c.usd ? ` <small class="muted">(≈ US$ ${c.usd})</small>` : '';
      root.innerHTML = `${head}
        ${steps(0)}
        <p class="auth-lead">Envie <b>exatamente</b> o valor abaixo para o endereço, pela rede <b>${esc(c.network)}</b>. Os centavos finais identificam o seu pagamento.</p>
        ${copyField(`Valor em ${c.asset}`, c.amount)}${usd}
        ${copyField(`Endereço de recebimento (${c.network})`, c.address)}
        <div class="pay-links">
          ${c.address_url ? `<a href="${esc(c.address_url)}" target="_blank" rel="noopener">Endereço no explorador<i class="ui" style="--icon: url(/icons/ui/external-link.svg)"></i></a>` : ''}
          ${c.contract_url ? `<a href="${esc(c.contract_url)}" target="_blank" rel="noopener">Contrato do ${esc(c.asset)}<i class="ui" style="--icon: url(/icons/ui/external-link.svg)"></i></a>` : ''}
        </div>
        <div class="pay-warn"><i class="ui" style="--icon: url(/icons/ui/triangle-alert.svg)"></i><span>Use só a rede <b>${esc(c.network)}</b>${c.contract ? ` e o ${esc(c.asset)} oficial` : ''}. Outra rede ou outra moeda não é reconhecida. Se a corretora cobrar a taxa do valor enviado, envie o suficiente para chegar o valor exato.${c.high_fee ? ' A taxa da Ethereum costuma ser alta.' : ''}</span></div>
        <div class="pay-wait"><i class="ui spin" style="--icon: url(/icons/ui/loader.svg)"></i><span>Aguardando o pagamento… conferimos a cada poucos segundos. <b id="countdown"></b></span></div>
        <p class="muted small">Cobrança de ${esc(p.email)} · ${p.days} dias de acesso. Pode fechar esta página: o link continua valendo.</p>`;
      const cd = $('#countdown');
      const upd = () => {
        const left = p.expires_at * 1000 - Date.now();
        if (left <= 0) {
          cd.textContent = 'prazo esgotado';
          return;
        }
        const h = Math.floor(left / 3_600_000);
        const m = Math.floor((left % 3_600_000) / 60_000);
        const s = Math.floor((left % 60_000) / 1000);
        cd.textContent = `Expira em ${h ? `${h}h ` : ''}${String(m).padStart(2, '0')}min ${String(s).padStart(2, '0')}s`;
      };
      upd();
      tick = setInterval(upd, 1000);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && lastStatus === 'pending') {
        clearTimeout(timer);
        load();
      }
    });
    load();
  }

  // ================================================================ /cadastro
  async function initCadastro() {
    const token = new URLSearchParams(location.search).get('t') ?? '';
    const lead = $('#signup-lead');
    const form = $('#signup-form');
    const actions = $('#signup-actions');
    const err = $('#su-error');
    const done = (msg, href, label) => {
      lead.textContent = msg;
      form.hidden = true;
      actions.hidden = false;
      actions.innerHTML = `<a class="btn-primary" href="${href}">${label}</a>`;
    };
    if (!token) return done('O link está incompleto.', '/assinar#plano', 'Ir para a assinatura');
    let p;
    try {
      p = (await api(`/pay/status?t=${encodeURIComponent(token)}`)).payment;
    } catch {
      return done('Não encontramos este pagamento.', '/assinar#plano', 'Ir para a assinatura');
    }
    if (p.status !== 'paid') return done('O pagamento ainda não foi confirmado.', `/pagamento?t=${encodeURIComponent(token)}`, 'Ver o pagamento');
    if (p.used || p.renewal) return done('Este pagamento já foi usado. Entre com seu e-mail e senha.', '/login', 'Entrar');
    lead.textContent = `Pagamento confirmado: ${p.days} dias de acesso. Escolha a senha da sua conta.`;
    $('#su-email').value = p.email;
    form.hidden = false;
    $('#su-name').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      const pass = $('#su-pass').value;
      if (pass.length < 8) {
        err.textContent = 'A senha precisa de pelo menos 8 caracteres.';
        err.hidden = false;
        return;
      }
      if (pass !== $('#su-pass2').value) {
        err.textContent = 'As senhas não batem.';
        err.hidden = false;
        return;
      }
      const btn = $('#su-btn');
      btn.disabled = true;
      btn.classList.add('loading');
      try {
        const r = await api('/pay/register', { t: token, name: $('#su-name').value.trim(), password: pass });
        if (r.existed) done(`Esse e-mail já tinha conta: somamos ${p.days} dias a ela. Entre com a senha que você já usa.`, '/login', 'Entrar');
        else location.href = '/';
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
        btn.disabled = false;
        btn.classList.remove('loading');
      }
    });
  }

  if (page === 'assinar') initAssinar();
  else if (page === 'pagamento') initPagamento();
  else if (page === 'cadastro') initCadastro();
})();
