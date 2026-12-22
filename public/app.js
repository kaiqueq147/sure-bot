const BOOKS = {
  polymarket: { label: 'Polymarket', color: '#2d6cf6' },
  thunderpick: { label: 'Thunderpick', color: '#a855f7' },
  duel: { label: 'Duel', color: '#f97316' },
  cloudbet: { label: 'Cloudbet', color: '#10b981' },
  golazo: { label: 'Golazo', color: '#16a34a' },
  stake: { label: 'Stake', color: '#1475e1' },
  stake_boost: { label: 'Stake (aumentadas)', color: '#f5b400' },
  bingoemcasa_boost: { label: 'Bingo em Casa (aumentadas)', color: '#f2793d' },
  play99: { label: '99play', color: '#e11d74' },
  br365: { label: 'BR365', color: '#0ea5a4' },
  fut365: { label: 'fut365', color: '#84cc16' },
  chute: { label: 'Chute da Sorte', color: '#facc15' },
  oddsturbo: { label: 'OddsTurbo', color: '#f4511e' },
  bingoemcasa: { label: 'Bingo em Casa', color: '#f2793d' },
  altenar: { label: 'Altenar', color: '#22b8cf' },
  trunfo: { label: 'Trunfo', color: '#ef2b2b' },
  velvetspin: { label: 'Velvet Spin', color: '#50e258' },
  betarobet: { label: 'Betarobet', color: '#7c3aed' },
  betou: { label: 'Betou', color: '#fe8e00' },
  spartans: { label: 'Spartans', color: '#b91c1c' },
  apexium: { label: 'Apexium', color: '#b750fb' },
  kalshi: { label: 'Kalshi', color: '#01cd8e' },
  jugabet: { label: 'Jugabet', color: '#b9e113' },
  pimba: { label: 'Pimba', color: '#5ff67a' },
  simulator: { label: 'Simulador', color: '#64748b' },
};
/** Ícone da casa (favicon oficial guardado em /icons/books); a variante "_boost" usa o da casa. */
const BOOK_LOGOS = new Set(['polymarket', 'thunderpick', 'duel', 'cloudbet', 'golazo', 'stake', 'play99', 'br365', 'fut365', 'chute', 'oddsturbo', 'bingoemcasa', 'altenar', 'trunfo', 'velvetspin', 'betarobet', 'betou', 'spartans', 'apexium', 'kalshi', 'jugabet', 'pimba']);

const bookLogo = (book) => {
  const b = (book ?? '').replace(/_boost$/, '');
  return BOOK_LOGOS.has(b) ? `/icons/books/${b}.png` : null;
};
/**
 * Casas que este painel não mostra: as exclusivas que o usuário não vê e as removidas no admin.
 * O servidor já não manda nada delas; aqui elas só saem dos filtros. Vem no snapshot e fica
 * guardada para montar os filtros.
 */
const HIDDEN_BOOKS = new Set([
  ...JSON.parse(localStorage.getItem('hiddenBooks') || '[]'),
  ...JSON.parse(localStorage.getItem('disabledBooks') || '[]'),
]);
const BOOK_LABEL = Object.fromEntries(Object.entries(BOOKS).map(([k, v]) => [k, v.label]));

const GAMES = {
  cs2: { label: 'CS2', color: '#f5c518' },
  dota2: { label: 'Dota 2', color: '#e0442f' },
  lol: { label: 'League of Legends', color: '#c89b3c' },
  valorant: { label: 'Valorant', color: '#ff4655' },
  r6: { label: 'Rainbow Six', color: '#3d8bfd' },
  overwatch: { label: 'Overwatch', color: '#fa9c1e' },
  sc2: { label: 'StarCraft II', color: '#00b4d8' },
  mlbb: { label: 'Mobile Legends', color: '#7b61ff' },
  hok: { label: 'Honor of Kings', color: '#e05297' },
  aov: { label: 'Arena of Valor', color: '#20c997' },
  rl: { label: 'Rocket League', color: '#4361ee' },
  cod: { label: 'Call of Duty', color: '#84cc16' },
  other: { label: 'eSports', color: '#8a96ad' },
  soccer: { label: 'Futebol', color: '#22c55e' },
  basketball: { label: 'Basquete', color: '#fb923c' },
  baseball: { label: 'Beisebol', color: '#ef4444' },
  tennis: { label: 'Tênis', color: '#c6d93a' },
  american_football: { label: 'Futebol americano', color: '#b45309' },
  boxing: { label: 'Boxe', color: '#e11d48' },
  mma: { label: 'MMA', color: '#dc2626' },
};
const gameMeta = (g) => GAMES[g] ?? GAMES.other;

/** Esportes tradicionais (aba "Esportes"); o resto é eSports. Igual a SPORT_GAMES do servidor. */
const SPORT_GAMES = new Set(['soccer', 'basketball', 'baseball', 'tennis', 'american_football', 'boxing', 'mma']);
const isSport = (g) => SPORT_GAMES.has(g);

function gameBadge(el, game) {
  const meta = gameMeta(game);
  el.style.setProperty('--g', meta.color);
  el.style.setProperty('--icon', `url(/icons/${GAMES[game] ? game : 'other'}.svg)`);
  $('.glabel', el).textContent = meta.label;
}
const CLOSED_REASON = {
  odds_moved: 'Encerrada: odds mudaram',
  stale: 'Encerrada: odds desatualizadas',
  unmatched: 'Encerrada: evento saiu do mapeamento',
};
const CLOSED_TTL_MS = 12_000;

const $ = (sel, root = document) => root.querySelector(sel);
const fmtMoney = (v) => `$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Casas que operam em reais: o valor da aposta aparece em R$ (convertido da banca em dólar). */
const BOOK_CURRENCY = { play99: 'BRL', br365: 'BRL', fut365: 'BRL', chute: 'BRL', oddsturbo: 'BRL', bingoemcasa: 'BRL', altenar: 'BRL', trunfo: 'BRL', velvetspin: 'BRL', betarobet: 'BRL', betou: 'BRL', spartans: 'BRL', jugabet: 'BRL', pimba: 'BRL' };
const fmtBRL = (v) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Valor (em dólar, como a banca) na moeda da casa. */
const fmtBookMoney = (book, usd) => (BOOK_CURRENCY[book] === 'BRL' ? fmtBRL(usd * state.usdBrl) : fmtMoney(usd));
const fmtOdds = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const uiIcon = (name) => `url(/icons/ui/${name}.svg)`;
const fmtAge = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}min` : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
};
const STATE_ICON = { confirmed: 'circle-check', pending: 'loader', closed: 'circle-x' };
const FILTER_FIELDS = {
  arb: { minProfit: ['min-profit', 0], maxLoss: ['max-loss', 1] },
  ev: {
    minEv: ['min-ev', 0],
    minDiff: ['min-diff', 0.3],
    maxBaseOdds: ['max-base-odds', 4],
    maxTopOdds: ['max-top-odds', 0],
    onlyPrematch: ['only-prematch', false],
  },
};
const searchable = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Casas escolhidas no filtro Casas (localStorage); ausente = todas. */
function readAlertBooks() {
  try {
    const raw = localStorage.getItem('alertBooks');
    return raw == null ? null : new Set(JSON.parse(raw));
  } catch {
    return null;
  }
}

const state = {
  /** Cotação do dólar (vem do servidor); usada para mostrar em R$ as apostas das casas brasileiras */
  usdBrl: 5.6,
  opps: new Map(), // id -> { opp, el, closed }
  bankroll: Number(localStorage.getItem('bankroll')) || 1000,
  minProfit: Number(localStorage.getItem('minProfit')) || 0,
  /** Sure perdendo: também mostra operações com perda de até `maxLoss` % da banca */
  lossMode: localStorage.getItem('lossMode') === '1',
  /** Casa fixa: só operações com uma perna nela, mesmo sem a melhor odd ('' = nenhuma) */
  focusBook: localStorage.getItem('focusBook') ?? '',
  maxLoss: Number(localStorage.getItem('maxLoss')) || 1,
  /** Perda máxima que o servidor calcula (MAX_LOSS_PCT); null = ainda sem snapshot */
  serverMaxLoss: null,
  game: 'all',
  search: [],
  /** Categoria: esports ou sports (esportes tradicionais); cada uma tem as mesmas abas */
  universe: savedUniverse(),
  /** Aba: arb | ev | hist */
  tab: savedTab(),
  /** Aumentadas: "all" (padrão, sem as de novos usuários) ou "new" (só as de 10,00/20,00 e boas-vindas) */
  boostScope: 'all',
  /** Cards renderizados por lista (o resto fica atrás do "mostrar mais") */
  limit: { arb: 60, ev: 60 },
  taken: new Set(),
  ev: new Map(), // id -> { bet, el }
  minEv: Number(localStorage.getItem('minEv') || 0),
  minDiff: Number(localStorage.getItem('minDiff') ?? 0.3),
  /** Teto para a menor odd entre as casas na aba EV (0 = sem limite): descarta azarões */
  maxBaseOdds: Number(localStorage.getItem('maxBaseOdds') ?? 4),
  /** Teto para a maior odd entre as casas na aba EV (0 = sem limite) */
  maxTopOdds: Number(localStorage.getItem('maxTopOdds') ?? 0),
  onlyPrematch: false,
  /** Som geral dos alertas (cada aba escolhe o seu toque) */
  sound: localStorage.getItem('sound') === '1',
  volume: Number(localStorage.getItem('notifyVolume') ?? 60) / 100,
  /** Alertas por aba: liga/desliga, toque, aviso na tela, notificação do sistema e valor mínimo */
  notify: readNotify(),
  /** Filtro Casas: só sures com todas as pernas nestas casas aparecem e alertam (null = todas) */
  alertBooks: readAlertBooks(),
  /** Idade das odds das pernas: chave do quote → [visto em, preço mudou em] */
  ages: {},
  /** Aposta máxima aceita por casa (casa → $); casa ausente = sem limite */
  bookCaps: readCaps(),
  /** Pares marcados como "par errado" (vindos do servidor) */
  blocked: [],
  /** Lista de EV pedida ao servidor (a aba EV já abriu nesta sessão) */
  evSub: savedTab() === 'ev',
  /** Lista de EV recebida; antes disso o número da aba vem de `evCounts` */
  evReady: false,
  /** Apostas de valor por modalidade, contadas pelo servidor com os filtros deste painel */
  evCounts: {},
};

/** O que a tela mostra agora: arb | ev | hist. */
const view = () => (state.tab === 'boost' || state.tab === 'live' ? 'arb' : state.tab);
/** Abas fora do fluxo de cards de arbitragem/EV (sem ordenação, limite de página e filtros do topo). */
const isPanelTab = (v) => v === 'hist' || v === 'promo' || v === 'calc' || v === 'bot';
/** Sure com odd aumentada (vai para a aba "Aumentadas", não para "Arbitragem"). */
const isBoostOpp = (opp) => !!opp.boost;
/** Jogo já começou (mesmo critério do motor de EV: horário de início no passado). */
function isLiveOpp(opp, now = Date.now()) {
  return !!opp.startTime && opp.startTime <= now;
}
/** A aba atual de arbitragem mostra este sure? Arbitragem = pré-jogo; Ao vivo = jogo já começou; Aumentadas = com boost. (Arbitragem = normais; Aumentadas = com boost) */
const inArbTab = (opp) => (isBoostOpp(opp) ? state.tab === 'boost' : state.tab === (isLiveOpp(opp) ? 'live' : 'arb'));
/** O item pertence à categoria escolhida (eSports ou esportes)? */
const inCategory = (game) => isSport(game) === (state.universe === 'sports');
/** Na aba Aumentadas não há eSports x Esportes: todas as aumentadas aparecem juntas. */
const inArbCategory = (game) => state.tab === 'boost' || inCategory(game);
/**
 * Aumentadas que valem só para novos usuários: as de odd fixa 10,00 e 20,00 das casas Altenar
 * (`isCappedOdds` em src/sources/play99Boosts.ts, "Novos jogadores") e as marcadas como
 * boas-vindas. Ficam numa aba separada dentro de Aumentadas; a padrão não as mostra.
 */
const NEW_USER_ODDS = [10, 20];
const isNewUserOdds = (odds) => NEW_USER_ODDS.some((c) => Math.round(odds * 100) === c * 100);
const isNewUserBoost = (opp) => !!opp.boost && (!!opp.boost.welcome || isNewUserOdds(opp.boost.boostedOdds));
/** Filtro da aba Aumentadas: "all" (padrão) = sem as de novos usuários; "new" = só elas. */
const inBoostScope = (opp) => state.tab !== 'boost' || (state.boostScope === 'new') === isNewUserBoost(opp);

/** Versões antigas guardavam a aba "sports" + sportsView; migra para categoria + aba. */
function savedUniverse() {
  const u = localStorage.getItem('universe');
  if (u === 'sports' || u === 'esports') return u;
  return localStorage.getItem('tab') === 'sports' ? 'sports' : 'esports';
}
function savedTab() {
  const t = localStorage.getItem('tab');
  if (t === 'sports') return localStorage.getItem('sportsView') === 'ev' ? 'ev' : 'arb';
  return t === 'ev' || t === 'hist' || t === 'boost' || t === 'promo' || t === 'live' || t === 'calc' || t === 'bot' ? t : 'arb';
}
/** Cards por "página" de cada lista. */
const PAGE = 60;

function readCaps() {
  try {
    const raw = JSON.parse(localStorage.getItem('bookCaps') ?? '{}');
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  } catch {
    return {};
  }
}

// ------------------------------------------------------------------ cálculos

/** Stakes que igualam o retorno em todas as pernas: cada uma proporcional a 1/odd. */
function splitStakes(bankroll, odds) {
  const margin = odds.reduce((m, o) => m + 1 / o, 0);
  const stakes = odds.map((o) => bankroll / o / margin);
  return { stakes, payout: bankroll / margin, profit: bankroll / margin - bankroll };
}

const applyCommission = (odds, pct) => (pct ? 1 + (odds - 1) * (1 - pct / 100) : odds);

/** Odd média ao apostar `usd` percorrendo o livro (Polymarket); casas sem livro usam a odd cotada. */
function legExec(leg, usd) {
  if (!leg.depth?.length || usd <= 0) {
    return { odds: leg.effectiveOdds, filled: leg.maxStake != null ? Math.min(usd, leg.maxStake) : usd };
  }
  const fee = leg.takerFeeRate ?? 0;
  let remaining = usd;
  let shares = 0;
  for (const [p, size] of leg.depth) {
    if (remaining <= 1e-9) break;
    const unit = p * (1 + fee * (1 - p));
    const take = Math.min(remaining, unit * size);
    shares += take / unit;
    remaining -= take;
  }
  const filled = usd - remaining;
  return { odds: filled > 0 ? applyCommission(shares / filled, leg.commissionPct ?? 0) : leg.effectiveOdds, filled };
}

/**
 * Divide a banca usando a odd executável de cada perna: a odd depende da stake e a stake
 * depende da odd, então algumas iterações bastam para convergir.
 */
function planArb(opp, bankroll) {
  let odds = opp.legs.map((l) => l.effectiveOdds);
  let short = false;
  for (let i = 0; i < 4; i++) {
    const { stakes } = splitStakes(bankroll, odds);
    const execs = opp.legs.map((leg, j) => legExec(leg, stakes[j]));
    odds = execs.map((e) => e.odds);
    short = execs.some((e, j) => e.filled < stakes[j] - 0.01);
  }
  return { ...splitStakes(bankroll, odds), odds, short };
}

const MAX_SEARCH_BANKROLL = 100_000;
const viable = (opp, bankroll) => {
  const p = planArb(opp, bankroll);
  return !p.short && p.profit > 0;
};

/** Maior banca em que a arbitragem ainda dá lucro com a liquidez do livro (null = sem dados de livro). */
function maxBankroll(opp) {
  if (!opp.legs.some((l) => l.depth?.length || l.maxStake != null)) return null;
  if (viable(opp, MAX_SEARCH_BANKROLL)) return Infinity;
  let lo = 0;
  let hi = MAX_SEARCH_BANKROLL;
  if (!viable(opp, 1)) return 0;
  for (let i = 0; i < 30 && hi - lo > 1; i++) {
    const mid = (lo + hi) / 2;
    if (viable(opp, mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Plano respeitando o limite de aposta de cada casa: se uma perna passa do máximo, a banca
 * inteira encolhe na mesma proporção (todas as pernas continuam cobrindo o mesmo retorno).
 */
function planCapped(opp, bankroll) {
  let used = bankroll;
  let plan = planArb(opp, used);
  /** rótulo -> texto do limite (casa com limite do usuário ou aumentada com aposta máxima) */
  const limited = new Map();
  // Com livro (Polymarket) a odd depende da stake: algumas voltas para convergir.
  for (let i = 0; i < 4; i++) {
    let f = 1;
    opp.legs.forEach((leg, j) => {
      // Limite digitado na moeda da casa (99play e br365 em R$); o cálculo é em dólar, como a banca.
      const rawCap = state.bookCaps[leg.book];
      const userCap = rawCap && BOOK_CURRENCY[leg.book] === 'BRL' ? rawCap / state.usdBrl : rawCap;
      // Limite da aumentada vem na moeda da casa (R$ nas brasileiras); o cálculo é em dólar.
      const boostCap = leg.stakeCap && BOOK_CURRENCY[leg.book] === 'BRL' ? leg.stakeCap / state.usdBrl : leg.stakeCap;
      const cap = Math.min(userCap || Infinity, boostCap || Infinity);
      const stake = plan.stakes[j];
      if (cap < Infinity && stake > cap + 0.005) {
        f = Math.min(f, cap / stake);
        const boost = boostCap && boostCap <= (userCap || Infinity);
        limited.set(boost ? 'boost' : leg.book, boost
          ? `aposta máxima da aumentada (${fmtBookMoney(leg.book, boostCap)})`
          : `máximo da ${BOOK_LABEL[leg.book] ?? leg.book} (${fmtBookMoney(leg.book, userCap)})`);
      }
    });
    if (f >= 1) break;
    used *= f;
    plan = planArb(opp, used);
  }
  return { ...plan, bankroll: used, capped: used < bankroll - 0.005, limited: [...limited.values()] };
}

// ------------------------------------------------------------------ sessão

/** Sessão expirada ou encerrada pelo admin: volta para o login. */
function toLogin() {
  location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
}
{
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await nativeFetch(...args);
    if (res.status === 401) toLogin();
    return res;
  };
}

async function loadMe() {
  const res = await fetch('/api/me', { headers: { accept: 'application/json' } }).catch(() => null);
  // 404: servidor com login desligado (AUTH_ENABLED=false) — sem menu de conta, tudo liberado.
  if (res?.status === 404) document.body.dataset.role = 'admin';
  if (!res?.ok) return;
  const me = await res.json();
  document.body.dataset.role = me.role;
  $('#user-name').textContent = me.name || me.email;
  $('#admin-link').hidden = me.role !== 'admin';
  $('#account-link').hidden = me.role !== 'admin';
  $('#user-menu').hidden = false;
}
$('#logout-btn')?.addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  location.replace('/login');
});
loadMe();

// ------------------------------------------------------------------ websocket

let ws;
let retry = 0;

/**
 * O que este painel mostra (perda, casa fixa, casas, EV): o servidor manda só isso. Sem perda e
 * casa fixa ligadas, as milhares de operações com perda nem saem do servidor; a lista de EV só
 * vem quando a aba EV abre (antes, só a contagem).
 */
function wirePrefs() {
  return {
    v: '2',
    loss: String(lossLimit()),
    focus: state.focusBook,
    books: state.alertBooks ? [...state.alertBooks].join(',') || '-' : '*',
    ev: state.evSub ? '1' : '0',
    // Aba Resultados do bot na tela: o servidor manda o ao vivo em tempo real.
    botLive: window.HeroBot?.liveWanted?.() ? '1' : '0',
    evMin: String(state.minEv),
    evDiff: String(state.minDiff),
    evBase: String(state.maxBaseOdds),
    evTop: String(state.maxTopOdds),
    evPre: state.onlyPrematch ? '1' : '0',
    q: state.search.join(' '),
  };
}
let sentPrefs = '';
let prefsTimer;
/** Manda as preferências quando mudam (agrupa as mudanças de ~250 ms, como digitar na busca). */
function sendPrefs(delay = 250) {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    const prefs = wirePrefs();
    const sig = JSON.stringify(prefs);
    if (sig === sentPrefs) return;
    sentPrefs = sig;
    quiet();
    ws.send(JSON.stringify({ type: 'prefs', prefs }));
  }, delay);
}

// O bot.js avisa quando a aba Resultados abre ou fecha (muda a preferência `botLive`).
window.HeroPrefs = () => sendPrefs(0);
/** Aviso do bot (green/red de aposta pega): toque de moedas no green e o aviso na tela, que abre a aba do bot. */
window.HeroToast = ({ good, title, body, badge, icon, sound = true }) => {
  if (state.sound && good && sound) playSound('cash');
  showToast({ label: 'Bot', icon: icon ?? (good ? 'circle-check' : 'circle-x'), color: good ? '#70ddb4' : '#ff8f9b' }, { title, body, badge, go: () => state.tab !== 'bot' && setTab('bot') });
};

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const prefs = wirePrefs();
  sentPrefs = JSON.stringify(prefs);
  ws = new WebSocket(`${proto}://${location.host}/ws?${new URLSearchParams(prefs)}`);
  setConn('warn', 'Conectando…');

  ws.onopen = () => {
    retry = 0;
    lastWatch = null;
    setConn('ok', 'Painel conectado');
    // Algo mudou enquanto conectava: a URL levou as preferências antigas.
    sendPrefs(0);
  };
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
  ws.onclose = () => {
    // O WebSocket não mostra o status HTTP: se a sessão caiu, /api/me responde 401 e o fetch leva ao login.
    if (retry > 0) fetch('/api/me', { headers: { accept: 'application/json' } }).catch(() => {});
    const delay = Math.min(15_000, 500 * 2 ** retry++);
    setConn('bad', `Desconectado, reconectando em ${Math.round(delay / 1000)}s`);
    // Sem conexão as odds exibidas podem estar velhas: marca tudo como encerrado até o próximo snapshot.
    for (const [id] of state.opps) markClosed(id, 'stale');
    setTimeout(connect, delay);
  };
  ws.onerror = () => ws.close();
}

function setConn(kind, text) {
  const pill = $('#conn-pill');
  pill.className = `pill ${kind}`;
  pill.lastChild.textContent = text;
}

function handle(msg) {
  apply(msg);
  updateEmpty();
}

/** Aplica uma mensagem do servidor. `batch` = várias mensagens agrupadas numa janela de ~200 ms. */
function apply(msg) {
  switch (msg.type) {
    case 'batch':
      msg.items.forEach(apply);
      break;
    case 'build': {
      // Deploy novo: esta aba roda o app.js/hero.css antigos. Recarrega uma vez por versão.
      const mine = {
        app: new URL(import.meta.url).searchParams.get('v'),
        css: new URL(document.querySelector('link[href*="hero.css"]')?.href ?? location.href).searchParams.get('v'),
      };
      const stale = (mine.app && msg.app && mine.app !== msg.app) || (mine.css && msg.css && mine.css !== msg.css);
      const key = `${msg.app}:${msg.css}`;
      if (stale && sessionStorage.getItem('reloadedFor') !== key) {
        sessionStorage.setItem('reloadedFor', key);
        location.reload();
      }
      break;
    }
    case 'snapshot': {
      // Acesso às casas exclusivas ou a lista de casas removidas mudou: guarda e recarrega para
      // remontar os filtros (casas removidas não aparecem nem como opção).
      const reloadIfChanged = (key, list) => {
        if (!Array.isArray(list)) return false;
        const next = [...new Set(list)].sort();
        const cur = JSON.parse(localStorage.getItem(key) || '[]');
        if (next.join(',') === [...cur].sort().join(',')) return false;
        localStorage.setItem(key, JSON.stringify(next));
        location.reload();
        return true;
      };
      if (reloadIfChanged('hiddenBooks', msg.hiddenBooks) || reloadIfChanged('disabledBooks', msg.disabledBooks)) return;
      quiet();
      const ids = new Set(msg.opportunities.map((o) => o.id));
      for (const [id, entry] of state.opps) if (!ids.has(id)) removeCard(id, entry);
      state.taken = new Set(msg.taken ?? []);
      renderBlocked(msg.blocked ?? []);
      msg.opportunities.forEach(upsert);
      renderEv(msg.ev ?? [], { silent: true });
      state.evReady = !!msg.ev;
      if (msg.evCounts) state.evCounts = msg.evCounts;
      renderSources(msg.sources, msg.pairs);
      renderHealth(msg.health);
      setPromos(msg.promos ?? []);
      setFx(msg.fx);
      setServerMaxLoss(msg.maxLossPct);
      break;
    }
    case 'promos':
      setPromos(msg.promos);
      break;
    case 'ev':
      // Lista inteira ao abrir a aba EV: o que já existia não alerta.
      renderEv(msg.items, { silent: true });
      state.evReady = true;
      break;
    case 'ev-counts':
      state.evCounts = msg.counts;
      break;
    case 'ev-delta': {
      // Logo depois de mudar filtro, o que entra é o que o filtro novo revelou: sem alerta.
      const silent = Date.now() < quietUntil;
      msg.remove.forEach(removeEv);
      msg.upsert.forEach((bet) => upsertEv(bet, { silent }));
      updateEmpty();
      break;
    }
    case 'opportunity':
      upsert(msg.opportunity);
      break;
    case 'closed':
      // `hidden`: saiu do filtro deste painel (preferência mudou), não encerrou: some na hora.
      if (msg.reason === 'hidden') {
        const entry = state.opps.get(msg.id);
        if (entry) removeCard(msg.id, entry);
      } else markClosed(msg.id, msg.reason);
      break;
    case 'taken':
      markLocalTaken(msg.id);
      break;
    case 'blocked':
      renderBlocked(msg.items);
      break;
    case 'taken-cleared':
      clearLocalTaken();
      break;
    case 'bot-live':
      window.HeroBot?.live?.(msg);
      break;
    case 'bot-settled':
      window.HeroBot?.settled?.(msg);
      break;
    case 'sources':
      if (msg.ages) state.ages = msg.ages;
      if (msg.evCounts) state.evCounts = msg.evCounts;
      setFx(msg.fx);
      renderSources(msg.sources, msg.pairs);
      renderHealth(msg.health);
      break;
  }
}

// ------------------------------------------------------------------ status

function renderSources(sources, pairs) {
  // Status das fontes: só administradores recebem.
  if (!sources) return;
  const box = $('#status');
  box.querySelectorAll('.pill.src').forEach((p) => p.remove());
  for (const s of sources) {
    const kind = s.state === 'connected' ? 'ok' : s.state === 'connecting' || s.state === 'degraded' ? 'warn' : 'bad';
    const pill = document.createElement('span');
    pill.className = `pill src ${kind}`;
    pill.title = s.detail ?? '';
    pill.style.setProperty('--book', BOOKS[s.book]?.color ?? '#64748b');
    pill.innerHTML = '<i></i>';
    const waitingForQuota = s.state === 'degraded' && /\bHTTP 429\b/.test(s.detail ?? '');
    const count = `${s.quotes} ${s.quotes === 1 ? 'mercado' : 'mercados'}`;
    pill.append(`${BOOK_LABEL[s.book] ?? s.book} · ${waitingForQuota ? 'aguardando cota da API' : count}`);
    if (waitingForQuota) pill.title = `${count} recebidos. Nova tentativa automática após a pausa da API. ${s.detail}`;
    box.append(pill);
  }
  $('#pair-total').textContent = pairs ?? 0;
  $('#online-total').textContent = `${sources.filter(s => s.state === 'connected').length} / ${sources.length}`;
}

const STATE_LABEL = {
  connected: 'Conectada',
  connecting: 'Conectando',
  degraded: 'Degradada',
  disconnected: 'Desconectada',
  error: 'Erro',
  idle: 'Parada',
};

function row(cells) {
  const tr = document.createElement('tr');
  for (const c of cells) {
    const td = document.createElement('td');
    const [text, cls] = Array.isArray(c) ? c : [c];
    if (text instanceof Node) td.append(text);
    else td.textContent = text ?? '';
    if (cls) td.className = cls;
    tr.append(td);
  }
  return tr;
}

function renderHealth(list) {
  if (!list) return;
  const now = Date.now();
  let worst = 'ok';
  const rows = list.map((h) => {
    const kind = h.state === 'connected' ? 'ok' : h.state === 'connecting' || h.state === 'degraded' ? 'warn' : 'bad';
    const lastAge = h.lastMessageAt ? now - h.lastMessageAt : null;
    // Sem dado há mais de 30s com a fonte "conectada" também é sinal de problema.
    const stale = lastAge != null && lastAge > 30_000;
    if (kind === 'bad' || (stale && worst === 'ok')) worst = kind === 'bad' ? 'bad' : 'warn';
    else if (kind === 'warn' && worst === 'ok') worst = 'warn';
    const book = document.createElement('span');
    book.className = 'bk';
    book.style.setProperty('--book', BOOKS[h.book]?.color ?? '#8a96ad');
    book.textContent = BOOK_LABEL[h.book] ?? h.book;
    const st = document.createElement('span');
    st.className = `health-state ${kind}`;
    st.textContent = STATE_LABEL[h.state] ?? h.state;
    const lat = h.latencyMs == null ? '—' : h.latencyMs < 1000 ? `${Math.round(h.latencyMs)} ms` : `${(h.latencyMs / 1000).toFixed(1).replace('.', ',')} s`;
    const blocked = h.blockedPerMin ?? null;
    const limited = h.rateLimitedPerMin ?? null;
    const throttled = (blocked ?? 0) + (limited ?? 0) > 0;
    if (throttled && worst === 'ok') worst = 'warn';
    const blockCell = blocked == null && limited == null ? '—' : `${blocked ?? 0} · ${limited ?? 0}`;
    return row([
      book,
      st,
      [String(h.quotes), 'num'],
      [String(h.updatesPerMin), 'num'],
      [lastAge == null ? '—' : `há ${fmtAge(lastAge)}`, `num${stale ? ' warn' : ''}`],
      [lat, `num${h.latencyMs > 3000 ? ' warn' : ''}`],
      [`${h.uptimePct.toFixed(1).replace('.', ',')}%`, `num${h.uptimePct < 95 ? ' warn' : ''}`],
      [h.disconnects ? `${h.disconnects} (última há ${fmtAge(now - h.lastDisconnectAt)})` : '0', 'num'],
      [blockCell, `num${throttled ? ' warn' : ''}`],
      [throttled ? `${h.detail ? `${h.detail} · ` : ''}bloqueios/rate limit: aumente o intervalo de consulta` : (h.detail ?? ''), 'detail'],
    ]);
  });
  $('#health-panel tbody').replaceChildren(...rows);
  $('#health-btn').dataset.kind = worst;
}

// ------------------------------------------------------------------ histórico (relatório)

let reportTimer;
let reportRequest;
async function loadReport() {
  clearTimeout(reportTimer);
  reportRequest?.abort();
  if (state.tab !== 'hist' || document.hidden) return;
  const request = new AbortController();
  reportRequest = request;
  $('#hist-status').hidden = false;
  const hours = $('#hist-period').value;
  let data;
  try {
    const res = await fetch(`/api/report?hours=${hours}`, { signal: request.signal });
    const text = await res.text();
    data = text ? JSON.parse(text) : { error: `servidor respondeu vazio (HTTP ${res.status})` };
    if (!res.ok && !data.error) data = { error: data.error ?? `HTTP ${res.status}` };
  } catch (err) {
    data = { error: `falha ao buscar o relatório: ${err}` };
  }
  if (request.signal.aborted) return;
  $('#hist-status').hidden = true;
  reportTimer = setTimeout(loadReport, 60_000);
  $('#hist-empty').hidden = !data.error;
  $('#hist-body').hidden = !!data.error;
  if (data.error) return void ($('#hist-error').textContent = data.error);
  renderReport(data);
}

const fmtWhen = (t) => new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
/** Oferta vencida: o prazo (`endsAt`) já passou. Sem prazo informado = válida. */
const offerExpired = (endsAt, now = Date.now()) => !!endsAt && endsAt <= now;
/** Tempo restante curto: "2d 3h", "4h 05min", "12min", "45s". */
function fmtLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}min`;
  if (m) return `${m}min`;
  return `${s}s`;
}
/** Validade da oferta para exibir: "válida até 07/12 18:30 · expira em 2h 05min". */
function fmtValidity(endsAt, now = Date.now()) {
  if (!endsAt) return 'validade não informada';
  if (offerExpired(endsAt, now)) return 'expirada';
  return `válida até ${fmtDay(endsAt)} · expira em ${fmtLeft(endsAt - now)}`;
}
/** Menos de 15 minutos de validade: destaca o aviso. */

function groupTable(el, groups, labelOf, valueLabel = 'Lucro médio') {
  const head = document.createElement('tr');
  head.innerHTML = `<th></th><th class="num">Qtd.</th><th class="num">${valueLabel}</th><th class="num">Máx.</th>`;
  el.replaceChildren(
    head,
    ...(groups.length
      ? groups.map((g) => row([labelOf(g.key), [String(g.count), 'num'], [pct(g.avgProfit, 2), 'num money'], [pct(g.maxProfit, 2), 'num']]))
      : [row([['Nada no período', 'muted']])]),
  );
}

function renderReport(r) {
  $('#h-arb-count').textContent = r.count;
  $('#h-arb-total').textContent = r.count ? 'só as que você marcou' : 'nada marcado neste período';
  $('#h-arb-avg').textContent = r.count ? pct(r.avgProfitPct, 2) : '—';
  $('#h-arb-sum').textContent = r.count ? fmtMoney(r.totalProfit) : '—';
  $('#h-arb-bank').textContent = r.count ? fmtMoney(r.totalBankroll) : '—';

  groupTable($('#h-by-game'), r.byGame, (k) => gameMeta(k).label);
  groupTable($('#h-by-books'), r.byBooks, booksLabel);
  groupTable($('#h-by-market'), r.byMarket, (k) => k);

  const max = Math.max(1, ...r.byHour);
  $('#h-by-hour').replaceChildren(
    ...r.byHour.map((n, h) => {
      const bar = document.createElement('div');
      bar.className = 'hour-bar';
      bar.title = `${String(h).padStart(2, '0')}h: ${n}`;
      bar.style.setProperty('--h', `${(n / max) * 100}%`);
      const label = document.createElement('small');
      label.textContent = h % 3 === 0 ? String(h) : '';
      bar.append(document.createElement('i'), label);
      return bar;
    }),
  );

  renderDetected(r.detected);

  const arbHead = document.createElement('tr');
  arbHead.innerHTML = '<th>Quando</th><th>Jogo</th><th>Mercado</th><th>Pernas</th><th class="num">Banca</th><th class="num">Lucro</th>';
  $('#h-arb-items').replaceChildren(
    arbHead,
    ...(r.items.length
      ? r.items.map((o) => {
          const legs = (o.legs ?? []).map((l) => `${BOOK_LABEL[l.book] ?? l.book}: ${l.selection} @ ${fmtOdds(l.odds)} · ${fmtMoney(l.stake)}`).join(' · ');
          return row([
            fmtWhen(o.takenAt),
            `${gameMeta(o.game).label} · ${o.eventName}`,
            o.marketLabel,
            legs,
            [fmtMoney(o.bankroll), 'num'],
            [`${pct(o.profitPct, 2)} · ${fmtMoney(o.profit)}`, 'num money'],
          ]);
        })
      : [row([['Nenhuma arbitragem marcada como feita neste período', 'muted']])]),
  );
}

const DURATION_LABELS = ['Menos de 5s', '5 a 30s', '30s a 2min', '2 a 10min', 'Mais de 10min'];
const fmtDuration = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : fmtAge(ms));
const booksLabel = (k) => k.split('×').map((b) => BOOK_LABEL[b] ?? b).join(' × ');

function renderDetected(d) {
  if (!d) return;
  $('#h-det-count').textContent = d.count;
  $('#h-det-closed').textContent = d.count ? `${d.closed} já fecharam` : 'nada detectado neste período';
  $('#h-det-avg').textContent = d.count ? pct(d.avgProfitPct, 2) : '—';
  $('#h-det-median').textContent = fmtDuration(d.medianDurationMs);
  $('#h-det-p90').textContent = fmtDuration(d.p90DurationMs);

  const head = (...cols) => {
    const tr = document.createElement('tr');
    tr.innerHTML = cols.map((c, i) => `<th${i ? ' class="num"' : ''}>${c}</th>`).join('');
    return tr;
  };
  const empty = [row([['Nada no período', 'muted']])];
  $('#h-det-books').replaceChildren(
    head('', 'Qtd.', 'Lucro médio', 'Máx.', 'Duração média'),
    ...(d.byBooks.length
      ? d.byBooks.map((g) => row([booksLabel(g.key), [String(g.count), 'num'], [pct(g.avgProfit, 2), 'num money'], [pct(g.maxProfit, 2), 'num'], [fmtDuration(g.avgDurationMs), 'num']]))
      : empty),
  );
  $('#h-det-game').replaceChildren(
    head('', 'Qtd.', 'Lucro médio', 'Duração média'),
    ...(d.byGame.length
      ? d.byGame.map((g) => row([gameMeta(g.key).label, [String(g.count), 'num'], [pct(g.avgProfit, 2), 'num money'], [fmtDuration(g.avgDurationMs), 'num']]))
      : empty),
  );
  const closed = Math.max(1, d.closed);
  $('#h-det-duration').replaceChildren(
    head('', 'Qtd.', '% das fechadas'),
    ...(d.closed
      ? d.durationBuckets.map((n, i) => row([DURATION_LABELS[i], [String(n), 'num'], [`${Math.round((n / closed) * 100)}%`, 'num']]))
      : empty),
  );
  $('#h-det-reason').replaceChildren(
    head('', 'Qtd.'),
    ...(d.byReason.length ? d.byReason.map((g) => row([CLOSED_REASON[g.key] ?? g.key, [String(g.count), 'num']])) : empty),
  );
}

// ------------------------------------------------------------------ cards

/**
 * Só guarda o dado e marca o card como sujo: a renderização (cara: plano da banca, livro) sai no
 * próximo quadro e só para os cards visíveis da aba atual (ver layoutFeeds).
 */
function upsert(opp) {
  let entry = state.opps.get(opp.id);
  const isNew = !entry;
  if (!entry) {
    // O card (DOM) só nasce quando a operação entra na página visível (layoutFeeds).
    entry = { opp, el: null, closed: false };
    state.opps.set(opp.id, entry);
  }
  const wasConfirmed = !isNew && entry.opp.status === 'confirmed';
  entry.opp = opp;
  if (entry.closed) {
    clearTimeout(entry.removeTimer);
    entry.closed = false;
  }
  entry.dirty = true;
  applyFilter(entry);
  scheduleSort();
  if (isNew) scheduleHistory();

  if (Date.now() >= quietUntil && opp.status === 'confirmed' && !wasConfirmed && passesFilter(opp) && oppAlertable(opp) && shouldAlert(opp.id)) alertUser(opp);
}

/** Uma oportunidade que pisca (some e volta) só alerta de novo depois de ALERT_REPEAT_MS. */
const ALERT_REPEAT_MS = 10 * 60_000;
/**
 * Sem alertas logo depois de conectar ou de mudar filtros: chegam de uma vez as operações que já
 * existiam (e, ligando perda ou casa fixa, as que o servidor passa a montar). Antes, abrir o
 * painel disparava um alerta por operação do snapshot.
 */
const QUIET_MS = 5_000;
let quietUntil = 0;
const quiet = () => (quietUntil = Date.now() + QUIET_MS);
const alertedAt = new Map();
function shouldAlert(id) {
  const now = Date.now();
  const last = alertedAt.get(id);
  if (last && now - last < ALERT_REPEAT_MS) return false;
  alertedAt.set(id, now);
  return true;
}

function renderMarketTag(el, item) {
  const tag = $('.market-tag', el);
  const derived = item.market && item.market.type !== 'winner';
  tag.classList.toggle('derived', !!derived);
  $('.market-text', tag).textContent = item.marketLabel ?? 'Vencedor da partida';
  const boostTag = $('.boost-tag', el);
  if (!boostTag) return;
  const b = item.boost;
  boostTag.hidden = !b;
  el.classList.toggle('is-boost', !!b);
  if (!b) return;
  const parts = [b.kind === 'fixed' ? `Aumentada para ${fmtOdds(b.boostedOdds)}` : `Aumentada +${b.value}%`];
  if (b.maxStake != null) parts.push(`aposta máx. ${b.currency === 'BRL' ? fmtBRL(b.maxStake) : fmtMoney(b.maxStake)}`);
  if (b.welcome) parts.push(b.welcomeSince ? `boas-vindas (contas desde ${fmtWhen(b.welcomeSince)})` : 'boas-vindas');
  else if (isNewUserOdds(b.boostedOdds)) parts.push('novos usuários');
  if (b.betsLimit && b.betsUsed != null) parts.push(`restam ${Math.max(0, b.betsLimit - b.betsUsed)} de ${b.betsLimit} apostas`);
  else if (b.betsUsed != null) parts.push(`${b.betsUsed} apostas feitas`);
  parts.push(fmtValidity(b.endsAt));
  if (b.claimed) parts.push('já usada');
  $('.boost-text', boostTag).textContent = parts.join(' · ');
  boostTag.classList.toggle('claimed', !!b.claimed);
  boostTag.title = `${b.name}${b.termsUrl ? ` · regras: ${b.termsUrl}` : ''}`;
}

// ------------------------------------------------------------------ ordenação

const SORTS = {
  arb: [
    ['profit', 'Maior lucro'],
    ['start', 'Início do jogo'],
    ['liquidity', 'Maior liquidez'],
    ['recent', 'Mais recentes'],
  ],
  ev: [
    ['ev', 'Maior EV'],
    ['diff', 'Maior diferença de odd'],
    ['start', 'Início do jogo'],
    ['liquidity', 'Maior liquidez'],
    ['recent', 'Mais recentes'],
  ],
};
state.sort = {
  arb: localStorage.getItem('sort-arb') ?? 'profit',
  ev: localStorage.getItem('sort-ev') ?? 'ev',
};

const legLiquidity = (legs) => {
  const known = legs.map((l) => l.maxStake).filter((v) => v != null);
  return known.length ? Math.min(...known) : -1;
};

/** Valor de ordenação: maior primeiro. */
function sortValue(kind, item) {
  const mode = state.sort[kind];
  if (mode === 'start') return -(item.startTime ?? Number.MAX_SAFE_INTEGER);
  if (mode === 'recent') return item.firstSeen;
  if (kind === 'arb') return mode === 'liquidity' ? legLiquidity(item.legs) : item.profitPct;
  if (mode === 'liquidity') return item.books[0]?.maxStake ?? -1;
  return mode === 'diff' ? item.oddsDiff : item.evPct;
}

let sortQueued = false;
function scheduleSort() {
  if (sortQueued) return;
  sortQueued = true;
  requestAnimationFrame(() => {
    sortQueued = false;
    layoutFeeds();
  });
}

/**
 * Ordena cada lista e renderiza só a "página" visível da aba atual: com os esportes são
 * milhares de oportunidades/EVs e renderizar todas a cada tick travaria o painel.
 * O card (DOM) só é criado quando o item entra na página; fora dela (`beyond`) fica escondido
 * e sujo até voltar. Antes, cada item recebido virava um card (centenas de milhares de nós).
 */
function layoutFeeds() {
  const v = view();
  const lists = [
    ['arb', state.opps, (e) => e.opp, (e) => renderCard(e, e.rendered ?? null), (e) => createCard(e.opp.id), '#feed'],
    ['ev', state.ev, (e) => e.bet, (e) => renderEvCard(e, e.rendered ?? null), () => $('#ev-tpl').content.firstElementChild.cloneNode(true), '#ev-feed'],
  ];
  for (const [kind, map, pick, render, make, feedSel] of lists) {
    const shown = [];
    // Encerrada que nunca apareceu não ganha card (sumiria em 12s sem ninguém ver).
    for (const e of map.values()) if (e.visible && (e.el || !e.closed)) shown.push([e, sortValue(kind, pick(e))]);
    shown.sort((x, y) => y[1] - x[1]);
    let feed;
    shown.forEach(([e], i) => {
      const off = i >= state.limit[kind];
      e.beyond = off || kind !== v;
      if (!e.el) {
        if (e.beyond) return;
        e.el = make(e);
        e.order = undefined;
        (feed ??= $(feedSel)).append(e.el);
      }
      if (e.order !== i) {
        e.order = i;
        e.el.style.order = String(i);
      }
      e.el.classList.toggle('beyond', off);
      if (!e.beyond && e.dirty) render(e);
    });
    const more = $(`#${kind}-more`);
    const rest = shown.length - state.limit[kind];
    more.hidden = rest <= 0;
    if (rest > 0) more.textContent = `Mostrar mais ${Math.min(rest, PAGE)} (de ${rest} restantes)`;
  }
  sendWatch();
}

/**
 * Diz ao servidor quais quotes estão na tela: as idades das odds (a cada 2s) vêm só dessas
 * chaves em vez de todas as pernas e linhas de EV abertas.
 */
let lastWatch = null;
function sendWatch() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const keys = new Set();
  const v = view();
  if (v === 'arb') for (const e of state.opps.values()) if (e.visible && !e.beyond) for (const l of e.opp.legs) keys.add(l.key);
  if (v === 'ev') for (const e of state.ev.values()) if (e.visible && !e.beyond) for (const b of e.bet.books) keys.add(b.key);
  const list = [...keys].sort();
  const sig = list.join(',');
  if (sig === lastWatch) return;
  lastWatch = sig;
  ws.send(JSON.stringify({ type: 'watch', keys: list }));
}

function renderSortOptions() {
  const select = $('#sort');
  select.replaceChildren(
    ...SORTS[view()].map(([value, label]) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      return o;
    }),
  );
  select.value = state.sort[view()];
}

/**
 * Abre a página de cada casa da operação. O navegador só libera UMA aba nova por clique (as
 * demais são bloqueadas como pop-up): as que forem bloqueadas ficam pendentes e o botão vira
 * "Abrir próxima: <casa>", abrindo uma por clique. Liberando pop-ups para o site, abre todas de uma vez.
 */
function openLegs(id, el) {
  const entry = state.opps.get(id);
  if (!entry) return;
  const all = [];
  for (const l of entry.opp.legs) if (!all.some((x) => x.url === l.url)) all.push({ url: l.url, book: l.book });
  const queue = el._pendingOpen?.length ? el._pendingOpen : all;
  const left = [];
  for (const item of queue) {
    // Sem 'noopener' para saber se a aba abriu (com ele, window.open sempre devolve null).
    const w = left.length ? null : window.open(item.url, '_blank');
    if (w) w.opener = null;
    else left.push(item);
  }
  el._pendingOpen = left;
  clearTimeout(el._pendingTimer);
  if (left.length) el._pendingTimer = setTimeout(() => { el._pendingOpen = []; renderOpenBoth(el, entry.opp); }, 60_000);
  renderOpenBoth(el, entry.opp);
}

/** Texto do botão de abrir: pendências de abertura têm prioridade. */
function renderOpenBoth(el, opp) {
  const btn = $('.open-both', el);
  const pending = el._pendingOpen ?? [];
  if (pending.length) {
    $('.open-both-text', el).textContent = `Abrir próxima: ${BOOK_LABEL[pending[0].book] ?? pending[0].book}`;
    btn.title = 'O navegador bloqueou a outra aba como pop-up. Clique para abrir, ou permita pop-ups para este site (ícone na barra de endereço) e todas abrem juntas.';
    btn.classList.add('pending');
    return;
  }
  const urls = new Set(opp.legs.map((l) => l.url)).size;
  $('.open-both-text', el).textContent = urls === 1 ? 'Abrir partida' : urls === 2 ? 'Abrir as duas' : 'Abrir as três';
  btn.title = '';
  btn.classList.remove('pending');
}

function createCard(id) {
  const el = $('#card-tpl').content.firstElementChild.cloneNode(true);
  for (let i = 0; i < 3; i++) {
    $('.bet-lines', el).append($('#leg-tpl').content.firstElementChild.cloneNode(true));
    $('.quote-audit', el).append($('#audit-tpl').content.firstElementChild.cloneNode(true));
  }
  el.dataset.id = id;
  $('.open-both', el).addEventListener('click', () => openLegs(id, el));
  $('.take', el).addEventListener('click', () => takeOpportunity(id));
  $('.to-calc', el).addEventListener('click', () => openInCalc(id));
  $('.wrong-pair', el).addEventListener('click', () => {
    const { opp } = state.opps.get(id);
    const [a, b] = opp.pairEvents;
    const label = `${opp.eventName} — ${opp.legs.map((l) => BOOK_LABEL[l.book] ?? l.book).join(' × ')}`;
    blockPair(a, b, label, $('.wrong-pair', el));
  });
  return el;
}

function markLocalTaken(id) {
  state.taken.add(id);
  const entry = state.opps.get(id);
  if (entry?.el) renderTake(entry.el, id);
}

function clearLocalTaken() {
  state.taken.clear();
  for (const entry of state.opps.values()) if (entry.el) renderTake(entry.el, entry.opp.id);
  if (state.tab === 'hist') loadReport();
}

function renderTake(el, id) {
  const done = state.taken.has(id);
  el.classList.toggle('taken', done);
  const btn = $('.take', el);
  btn.disabled = done;
  $('.take-text', btn).textContent = done ? 'Registrada' : 'Marcar como feita';
}

async function takeOpportunity(id) {
  if (state.taken.has(id)) return;
  const entry = state.opps.get(id);
  if (!entry) return;
  const { opp } = entry;
  const plan = planCapped(opp, state.bankroll);
  const btn = $('.take', entry.el);
  btn.disabled = true;
  try {
    const res = await fetch('/api/taken', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        oppId: opp.id,
        game: opp.game,
        eventName: opp.eventName,
        marketLabel: opp.marketLabel,
        league: opp.league,
        startTime: opp.startTime,
        profitPct: plan.bankroll > 0 ? (plan.profit / plan.bankroll) * 100 : opp.profitPct,
        bankroll: plan.bankroll,
        // A stake do empate (3ª perna do 1X2) vai só em `legs`.
        stakeA: plan.stakes[0],
        stakeB: plan.stakes[1],
        payout: plan.payout,
        profit: plan.profit,
        legs: opp.legs.map((leg, i) => ({
          book: leg.book,
          selection: leg.selection,
          odds: plan.odds[i],
          effectiveOdds: plan.odds[i],
          stake: plan.stakes[i],
          url: leg.url,
        })),
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    markLocalTaken(id);
  } catch (err) {
    btn.disabled = false;
    $('.take-text', btn).textContent = 'Tentar de novo';
    console.warn('falha ao marcar arbitragem', err);
  }
}

/** Nome do jogo que algumas casas põem antes dos times ("Counter-Strike: A vs B"): o selo já diz isso. */
const GAME_NAME = 'counter[- ]?strike(?: 2|: global offensive)?|cs ?2|cs:go|dota ?2|lol|league of legends|valorant|rainbow six(?: siege)?|overwatch(?: 2)?|starcraft(?: ii| 2)?|mobile legends(?:: bang bang)?|honor of kings|arena of valor|rocket league|call of duty';
const GAME_PREFIX = new RegExp(`^(?:${GAME_NAME})\\s*:\\s*`, 'i');
const ONLY_GAME = new RegExp(`^(?:${GAME_NAME})$`, 'i');

/** "Counter-Strike: A vs B (BO3) - Torneio" -> times, série e torneio separados. */
function splitEvent(item) {
  let name = item.eventName;
  const suffix = ` - ${item.league}`;
  if (item.league && name.endsWith(suffix)) name = name.slice(0, -suffix.length);
  name = name.replace(GAME_PREFIX, '');
  const m = /^(.+?)\s*\((BO\d+)\)\s*(?:[-–]\s*(.+))?$/i.exec(name);
  return m ? { name: m[1], series: m[2].toUpperCase(), tour: m[3] ?? '' } : { name, series: '', tour: '' };
}

/** "hoje, 06:00", "amanhã, 03:00" ou "25/12, 16:00". */
function fmtDay(ms) {
  const d = new Date(ms);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 86_400_000);
  const name = diff === 0 ? 'hoje' : diff === 1 ? 'amanhã' : diff === -1 ? 'ontem' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  return `${name}, ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Título ("A x B"), série e a linha de baixo (quando, pareamento, campeonato) de um card. */
function renderEventName(el, item, extra = []) {
  const { name, series, tour } = splitEvent(item);
  const title = $('.event', el);
  const teams = name.split(/\s+vs\.?\s+/i);
  if (teams.length === 2) {
    const x = document.createElement('span');
    x.className = 'vs';
    x.textContent = ' x ';
    title.replaceChildren(teams[0], x, teams[1]);
  } else title.textContent = name;
  title.title = item.eventName;
  const tag = $('.series', el);
  if (tag) {
    tag.hidden = !series;
    tag.textContent = series;
  }
  // O horário vem primeiro: se a linha não couber, o que corta é o campeonato.
  const league = item.league && !ONLY_GAME.test(item.league) ? item.league : '';
  const sub = $('.sub', el);
  sub.textContent = [item.startTime ? fmtDay(item.startTime) : '', ...extra, league, tour && tour !== league ? tour : ''].filter(Boolean).join(' · ');
  sub.title = sub.textContent;
}

/** "lay (Não)" / "dupla chance": no card vai ao lado da seleção; no modo lista, ao lado da casa. */
function legNote(kind) {
  const s = document.createElement('span');
  s.className = 'leg-note';
  s.textContent = ` · ${kind}`;
  return s;
}

/** Ícone da casa na linha da aposta (casa sem ícone: a inicial na cor dela). */
function renderLegLogo(box, book) {
  if (box.dataset.book === book) return;
  box.dataset.book = book;
  box.style.setProperty('--book', BOOKS[book]?.color ?? '#3b82f6');
  const logo = bookLogo(book);
  if (!logo) return box.replaceChildren((BOOK_LABEL[book] ?? book).charAt(0).toUpperCase());
  const img = document.createElement('img');
  img.src = logo;
  img.alt = '';
  img.width = img.height = 28;
  box.replaceChildren(img);
}

function renderCard(entry, prev) {
  const { opp, el } = entry;
  entry.dirty = false;
  entry.rendered = opp;
  el.classList.toggle('confirmed', opp.status === 'confirmed' && !entry.closed);
  el.classList.toggle('closed', entry.closed);
  scheduleSort();

  gameBadge($('.game', el), opp.game);
  renderMarketTag(el, opp);
  el.style.setProperty('--g', gameMeta(opp.game).color);
  const st = $('.state', el);
  const stKind = entry.closed ? 'closed' : opp.status;
  st.className = `state ${stKind}`;
  $('.ui', st).style.setProperty('--icon', uiIcon(STATE_ICON[stKind] ?? 'loader'));
  $('.state-text', st).textContent = entry.closed
    ? CLOSED_REASON[entry.reason] ?? 'Encerrada'
    : opp.status === 'confirmed' ? 'Confirmada' : 'Validando…';
  $('.profit-pct', el).textContent = pct(opp.profitPct, 2);
  el.classList.toggle('loss', opp.profitPct <= 0);
  renderEventName(el, opp, opp.matchScore < 0.9 ? [`Pareamento ${Math.round(opp.matchScore * 100)}%`] : []);
  $('.match-confidence', el).textContent = `Correspondência entre os eventos: ${Math.round(opp.matchScore * 100)}%`;

  const rows = $('.bet-lines', el).tBodies;
  const audit = $('.quote-audit', el).children;
  for (let i = 0; i < rows.length; i++) rows[i].hidden = audit[i].hidden = i >= opp.legs.length;
  renderOpenBoth(el, opp);
  opp.legs.forEach((leg, i) => {
    const box = rows[i];
    box.style.setProperty('--book', BOOKS[leg.book]?.color ?? '#3b82f6');
    renderLegLogo($('.leg-logo', box), leg.book);
    // Lay: o "Não" da seleção (Polymarket, Golazo): ganha com qualquer outro resultado.
    const kind = leg.doubleChance ? 'dupla chance' : leg.lay ? 'lay (Não)' : '';
    $('.book', box).textContent = BOOK_LABEL[leg.book] ?? leg.book;
    if (kind) $('.book', box).append(legNote(kind));
    box.classList.toggle('lay', !!leg.lay);
    const oddsBox = $('.quote-price', box);
    $('.odds', box).textContent = fmtOdds(leg.odds);
    const base = $('.base-odds', box);
    base.hidden = !leg.baseOdds;
    base.textContent = leg.baseOdds ? fmtOdds(leg.baseOdds) : '';
    box.classList.toggle('boosted', !!leg.baseOdds);
    $('.prob', audit[i]).textContent = `Probabilidade implícita ${fmtPct(1 / leg.odds)}`;
    const before = prev?.legs[i]?.odds;
    if (before && before !== leg.odds) {
      const dir = leg.odds > before ? 'up' : 'down';
      oddsBox.classList.remove('up', 'down');
      oddsBox.classList.add(dir);
      $('.trend', box).style.setProperty('--icon', uiIcon(`arrow-${dir}`));
    }
    const selText = leg.selection || (leg.side === 'D' ? 'Empate' : '');
    $('.selection', box).textContent = selText;
    if (kind) $('.selection', box).append(legNote(kind));
    // Nome longo é cortado (caixa de tamanho fixo): o inteiro fica no title.
    $('.selection', box).title = selText;
    const link = $('.book-link', box);
    link.href = leg.url;
    link.setAttribute('aria-label', `Abrir ${leg.selection} em ${BOOK_LABEL[leg.book] ?? leg.book}`);
    $('.audit-name', audit[i]).textContent = `${leg.selection} · ${BOOK_LABEL[leg.book] ?? leg.book}`;
  });

  const warnings = $('.warnings', el);
  warnings.replaceChildren(
    ...opp.warnings.map((w) => {
      const li = document.createElement('li');
      const icon = document.createElement('i');
      icon.className = 'ui';
      icon.style.setProperty('--icon', uiIcon('triangle-alert'));
      const text = document.createElement('span');
      text.textContent = li.title = w;
      li.append(icon, text);
      return li;
    }),
  );
  warnings.title = opp.warnings.length === 1 ? opp.warnings[0] : '';

  // Par de eventos de casas diferentes; SIM+NÃO da própria Polymarket não tem par para desfazer.
  const [ea, eb] = opp.pairEvents ?? [];
  $('.wrong-pair', el).hidden = entry.closed || opp.id.startsWith('self:') || !ea || !eb || ea === eb;

  renderCalc(entry);
  renderLegAges(entry);
  renderTake(el, opp.id);
  applyFilter(entry);
}

/** Dado sem atualização da casa há mais que isso: a odd pode já ter mudado lá. */
const ODDS_STALE_MS = 10_000;
/** Odds da casa numa aumentada: pré-jogo, consultadas a cada 90s (Stake) ou 3 min (99play, br365) pelo navegador. */
const BOOST_STALE_MS = 8 * 60_000;
/** Casas consultadas em rodízio (um esporte por vez): o dado chega a cada ~15s, não a cada segundo. */
const BOOK_STALE_MS = { golazo: 40_000 };

function renderLegAges(entry, now = Date.now()) {
  entry.opp.legs.forEach((leg, i) => {
    const box = $('.bet-lines', entry.el).tBodies[i];
    const [seenAt, changedAt] = state.ages[leg.key] ?? [leg.updatedAt, leg.changedAt ?? leg.updatedAt];
    const seen = now - seenAt;
    const staleMs = entry.opp.boost && leg.book === entry.opp.boost.book ? BOOST_STALE_MS : (BOOK_STALE_MS[leg.book] ?? ODDS_STALE_MS);
    const stale = !entry.closed && seen > staleMs;
    // Odd parada com o jogo ao vivo enquanto a outra casa se mexe (marcado pelo motor).
    const frozen = !entry.closed && leg.frozenMs != null;
    const age = $('.odds-age', box);
    age.classList.toggle('stale', stale || frozen);
    const detail = `Último dado da casa há ${fmtAge(seen)} · odd igual há ${fmtAge(now - changedAt)}`;
    age.title = frozen
      ? `Odd parada há ${fmtAge(now - changedAt)} com o jogo ao vivo: pode estar congelada. ${detail}`
      : stale ? `Dado velho. ${detail}` : detail;
    if ($('.card-detail', entry.el).open)
      $('.audit-age', $('.quote-audit', entry.el).children[i]).textContent = age.title;
    // Texto curto (selo no canto da caixa); a explicação completa fica no title.
    $('.odds-age-text', age).textContent = frozen
      ? `parada ${fmtAge(now - changedAt)}`
      : stale
        ? `há ${fmtAge(seen)}`
        : `dado há ${fmtAge(seen)} · odd há ${fmtAge(now - changedAt)}`;
  });
}

/** Avisa quando o lucro anunciado (melhor odd do livro) encolhe com o valor que a pessoa vai apostar. */
function renderDrop(el, opp, plan, real) {
  const note = $('.drop-note', el);
  $('.theory-note', el).textContent = `Lucro teórico, na melhor odd e sem contar o tamanho do livro: ${pct(opp.profitPct, 2)}`;
  // Queda que muda a decisão: pelo menos 0,2 ponto e um quarto do anunciado.
  const drop = real === null ? 0 : opp.profitPct - real;
  note.hidden = !(drop >= 0.2 && drop >= Math.abs(opp.profitPct) * 0.25);
  if (note.hidden) return;
  const books = [...new Set(opp.legs.filter((l, i) => l.depth?.length && l.effectiveOdds - plan.odds[i] > 0.0005).map((l) => BOOK_LABEL[l.book] ?? l.book))];
  const who = books.length ? `${books.join(' e ')}: pouco dinheiro na melhor odd. ` : '';
  $('.drop-text', note).textContent = `${who}Os ${pct(opp.profitPct, 2).replace(/^\+/, '')} viram ${pct(real, 2).replace(/^\+/, '')} com a sua banca.`;
}

function renderCalc(entry) {
  const { opp, el } = entry;
  const plan = planCapped(opp, state.bankroll);
  const bankroll = plan.bankroll;
  $('.bank-value', el).textContent = fmtMoney(bankroll);
  const capNote = $('.cap-note', el);
  capNote.hidden = !plan.capped;
  if (plan.capped) {
    $('.cap-text', capNote).textContent = `Limitado pela ${plan.limited.join(' e ')}: banca usada ${fmtMoney(bankroll)} de ${fmtMoney(state.bankroll)}`;
  }
  plan.stakes.forEach((stake, i) => {
    const box = $('.bet-lines', el).tBodies[i];
    const audit = $('.quote-audit', el).children[i];
    const leg = opp.legs[i];
    const exec = plan.odds[i];
    const stakeEl = $('.stake', box);
    stakeEl.textContent = fmtBookMoney(leg.book, stake);
    // Casa em reais: o equivalente em dólar (moeda da banca) fica na dica.
    stakeEl.title = BOOK_CURRENCY[leg.book] === 'BRL' ? `≈ ${fmtMoney(stake)} · dólar a ${fmtBRL(state.usdBrl)}` : '';
    $('.leg-return', audit).textContent = fmtBookMoney(leg.book, stake * exec);
    // Odd que sobra depois da taxa e do que o livro aguenta nesse valor.
    const net = $('.net-odds', box);
    net.hidden = !(leg.odds - exec >= 0.005);
    net.textContent = net.hidden ? '' : `líquida ${exec.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    net.title = 'Odd que você recebe de verdade, com a taxa da casa e o dinheiro disponível no livro';
    const eff = [];
    if (Math.abs(leg.effectiveOdds - leg.odds) > 0.0005) eff.push(`Líquida de taxa: ${fmtOdds(leg.effectiveOdds)}`);
    if (leg.depth?.length && Math.abs(exec - leg.effectiveOdds) > 0.0005) eff.push(`Com a banca: ${fmtOdds(exec)}`);
    $('.eff', audit).textContent = eff.join(' · ');
    const liq = $('.liq', box);
    if (leg.maxStake != null) {
      const low = stake > leg.maxStake;
      liq.hidden = !low;
      // Selo curto (valor inteiro, para caber ao lado do "há 2min"); o valor exato fica no title.
      $('.liq-text', liq).textContent = low ? `máx $ ${Math.floor(leg.maxStake).toLocaleString('pt-BR')}` : '';
      liq.title = low ? `Liquidez insuficiente: o livro aceita até ${fmtMoney(leg.maxStake)}` : '';
      $('.audit-liquidity', audit).textContent = `Liquidez no livro: ${fmtMoney(leg.maxStake)}`;
    } else {
      liq.hidden = true;
      $('.audit-liquidity', audit).textContent = '';
      $('.liq-text', liq).textContent = '';
    }
  });
  $('.payout', el).textContent = fmtMoney(plan.payout);
  // Lucro em dólar (a banca) e em real, pela cotação atual do dólar.
  const sign = plan.profit >= 0 ? '+' : '−';
  const usd = `${sign}${fmtMoney(Math.abs(plan.profit))}`;
  const brl = `${sign}${fmtBRL(Math.abs(plan.profit) * state.usdBrl)}`;
  const fxNote = `Dólar a ${fmtBRL(state.usdBrl)}${state.fxSource === 'config' ? ' (cotação de reserva)' : state.fxAt ? ` · cotação de ${new Date(state.fxAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}`;
  const gain = $('.gain-value', el);
  gain.textContent = `${usd} · ${brl}`;
  gain.title = fxNote;
  gain.classList.toggle('negative', plan.profit < 0);
  const cardGain = $('.card-gain', el);
  // Lucro real (com a banca, as taxas e o livro) em destaque; o % teórico fica em Detalhes.
  const real = bankroll > 0 ? (plan.profit / bankroll) * 100 : null;
  const usdEl = document.createElement('span');
  usdEl.className = 'gain-usd';
  usdEl.textContent = usd;
  const info = document.createElement('span');
  info.className = 'gain-info';
  const realEl = document.createElement('b');
  realEl.textContent = real === null ? pct(opp.profitPct, 2) : pct(real, 2).replace(/^\+/, '');
  const line = document.createElement('span');
  const bank = bankroll.toLocaleString('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(bankroll) ? 0 : 2 });
  line.append(realEl, real === null ? ' sem banca definida' : ` sobre $ ${bank}`);
  const brlEl = document.createElement('span');
  brlEl.className = 'gain-brl';
  brlEl.textContent = brl;
  info.append(line, brlEl);
  cardGain.replaceChildren(usdEl, info);
  cardGain.title = `Lucro com a banca atual · ${fxNote}`;
  cardGain.classList.toggle('negative', plan.profit < 0);
  renderDrop(el, opp, plan, real);

  const max = maxBankroll(opp);
  const note = $('.exec-note', el);
  note.hidden = max === null;
  if (max !== null) {
    const ok = !plan.short && plan.profit > 0;
    note.classList.toggle('bad', !ok);
    const pctReal = bankroll > 0 ? (plan.profit / bankroll) * 100 : 0;
    $('.exec-text', note).textContent =
      max === Infinity
        ? `Lucro pelo livro: ${pct(pctReal, 2)} · liquidez sobra para bancas acima de ${fmtMoney(MAX_SEARCH_BANKROLL)}`
        : max <= 0
          ? 'O livro não sustenta essa arbitragem nem com $ 1'
          : ok
            ? `Lucro pelo livro: ${pct(pctReal, 2)} · vale até ${fmtMoney(max)} de banca`
            : `Com essa banca o livro não sustenta a arbitragem: vale até ${fmtMoney(max)}`;
  }
}

function markClosed(id, reason) {
  const entry = state.opps.get(id);
  if (!entry || entry.closed) return;
  entry.closed = true;
  entry.reason = reason;
  entry.dirty = true;
  scheduleSort();
  entry.removeTimer = setTimeout(() => removeCard(id, entry), CLOSED_TTL_MS);
  updateEmpty();
}

function removeCard(id, entry) {
  clearTimeout(entry.removeTimer);
  entry.el?.remove();
  state.opps.delete(id);
  scheduleSort();
  updateEmpty();
}

// ------------------------------------------------------------------ EV+

const pct = (v, digits = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(digits).replace('.', ',')}%`;

/** Lista completa (snapshot): remove o que sumiu e atualiza o resto. */
function renderEv(items, { silent = false } = {}) {
  const ids = new Set(items.map((b) => b.id));
  for (const id of [...state.ev.keys()]) if (!ids.has(id)) removeEv(id);
  for (const bet of items) upsertEv(bet, { silent });
  updateEmpty();
}

function removeEv(id) {
  const entry = state.ev.get(id);
  if (!entry) return;
  entry.el?.remove();
  state.ev.delete(id);
  scheduleSort();
}

function upsertEv(bet, { silent = false } = {}) {
  let entry = state.ev.get(bet.id);
  const isNew = !entry;
  if (!entry) {
    // Como na arbitragem: o card só nasce quando entra na página visível.
    entry = { bet, el: null };
    state.ev.set(bet.id, entry);
  }
  entry.bet = bet;
  entry.dirty = true;
  applyEvFilter(entry);
  scheduleSort();
  if (isNew) scheduleHistory();
  if (isNew && !silent && passesEvFilter(bet) && alertOn(bet.books[0]?.book) && shouldAlert(bet.id)) alertEv(bet);
}

const FROZEN_RE = /há \d+s/;

/** Mesma leitura das pernas da arbitragem: quando chegou o último dado e quando a odd mudou. */
function renderEvAges(entry, now = Date.now()) {
  for (const b of entry.bet.books) {
    const tr = entry.el.querySelector(`tr[data-key="${CSS.escape(b.key)}"]`);
    if (!tr) continue;
    const [seenAt, changedAt] = state.ages[b.key] ?? [b.updatedAt, b.updatedAt];
    const seen = now - seenAt;
    const stale = seen > (BOOK_STALE_MS[b.book] ?? ODDS_STALE_MS);
    const age = $('.row-age', tr);
    age.classList.toggle('stale', stale);
    age.textContent = stale ? `Dado velho: há ${fmtAge(seen)}` : `dado há ${fmtAge(seen)} · odd há ${fmtAge(now - changedAt)}`;
  }
}

function tickFrozenWarning(entry, now) {
  if (entry.frozenSince == null) return;
  const span = entry.el.querySelector('.warnings [data-frozen]');
  if (span) span.textContent = span.dataset.frozen.replace(FROZEN_RE, `há ${Math.round((now - entry.frozenSince) / 1000)}s`);
}

function renderEvCard(entry, prev) {
  const { bet, el } = entry;
  entry.dirty = false;
  entry.rendered = bet;
  scheduleSort();
  el.style.setProperty('--g', gameMeta(bet.game).color);
  gameBadge($('.game', el), bet.game);
  renderMarketTag(el, bet);

  const when = $('.when', el);
  when.className = `when${bet.live ? ' live' : ''}`;
  $('.ui', when).style.setProperty('--icon', uiIcon(bet.live ? 'radio' : 'calendar-clock'));
  $('.when-text', when).textContent = bet.live ? 'Ao vivo' : 'Pré-jogo';

  $('.ev-pct', el).textContent = pct(bet.evPct);
  renderEventName(el, bet);

  const best = bet.books[0];
  $('.ev-selection', el).textContent = bet.selection;
  $('.ev-vs', el).textContent = `contra ${bet.opponent}`;
  const bestBox = $('.ev-best', el);
  bestBox.style.setProperty('--book', BOOKS[best.book]?.color);
  renderLegLogo($('.value-pick .leg-logo', el), best.book);
  $('.odds-label', el).textContent = BOOK_LABEL[best.book];
  $('.ev-fair', bestBox).textContent = `justa ${fmtOdds(bet.fairOdds)}`;
  $('.ev-per', el).textContent = `${bet.evPct >= 0 ? '+' : '−'}${fmtMoney(Math.abs(bet.evPct))} a cada $ 100`;
  $('.odds', bestBox).textContent = fmtOdds(best.odds);
  $('.prob', bestBox).textContent = `${fmtPct(1 / best.odds)} implícitos`;
  const before = prev?.books.find((b) => b.book === best.book)?.odds;
  bestBox.classList.remove('up', 'down');
  if (before && before !== best.odds) bestBox.classList.add(best.odds > before ? 'up' : 'down');

  const worst = bet.books[bet.books.length - 1];
  $('tbody', el).replaceChildren(
    ...bet.books.map((b) => {
      const tr = document.createElement('tr');
      tr.dataset.key = b.key;
      tr.style.setProperty('--book', BOOKS[b.book]?.color);
      if (b === best) tr.className = 'best';
      else if (b === worst) tr.className = 'worst';
      if (b !== best && !b.inConsensus) tr.classList.add('excluded');
      const move = b.openingOdds ? (b.odds / b.openingOdds - 1) * 100 : 0;
      const moveCls = Math.abs(move) < 0.05 ? 'flat' : move > 0 ? 'up' : 'down';
      tr.innerHTML = `
        <td><span class="book-dot"></span><span class="bk"></span><span class="tag"></span><small class="row-age"></small><small class="row-match"></small></td>
        <td class="num odd"></td>
        <td class="num muted"></td>
        <td class="num muted"></td>
        <td class="num opening ${moveCls}"></td>
        <td><a class="row-link" target="_blank" rel="noopener noreferrer" title="Abrir"><i class="ui" style="--icon: ${uiIcon('external-link')}"></i></a></td>`;
      const cells = tr.children;
      $('.bk', cells[0]).textContent = BOOK_LABEL[b.book];
      $('.tag', cells[0]).textContent =
        b === best ? 'maior' : !b.inConsensus ? 'margem alta' : b === worst ? 'menor' : '';
      cells[1].textContent = fmtOdds(b.odds);
      // Pisca a linha de qualquer casa cuja odd mudou desde a última versão, não só a melhor.
      const was = prev?.books.find((p) => p.key === b.key)?.odds;
      if (was && was !== b.odds) cells[1].classList.add(b.odds > was ? 'flash-up' : 'flash-down');
      cells[2].textContent = fmtPct(1 / b.odds);
      if (b.maxStake != null) cells[1].title = `Liquidez no melhor preço: ${fmtMoney(b.maxStake)}`;
      cells[3].textContent = `${b.overroundPct.toFixed(1).replace('.', ',')}%`;
      if (!b.inConsensus) cells[3].title = 'Margem alta: fora do cálculo da odd justa';
      cells[4].textContent = b.openingOdds
        ? `${fmtOdds(b.openingOdds)}${moveCls === 'flat' ? '' : ` ${moveCls === 'up' ? '▲' : '▼'} ${pct(move)}`}`
        : '—';
      $('.row-link', tr).href = b.url;
      // Pareamento direto com a casa da melhor odd: score baixo é sinal de jogo errado.
      const match = $('.row-match', tr);
      if (b !== best && b.matchScore != null) {
        match.textContent = `match ${(b.matchScore * 100).toFixed(0)}% com ${BOOK_LABEL[best.book]}`;
        match.classList.toggle('low', b.matchScore < 0.9);
      }
      if (b !== best && b.eventKey && best.eventKey && b.eventKey !== best.eventKey) {
        const wrong = document.createElement('button');
        wrong.type = 'button';
        wrong.className = 'row-wrong';
        wrong.title = `Par errado: ${BOOK_LABEL[b.book]} não é o mesmo jogo da ${BOOK_LABEL[best.book]}`;
        wrong.innerHTML = `<i class="ui" style="--icon: ${uiIcon('circle-x')}"></i>`;
        wrong.addEventListener('click', () =>
          blockPair(best.eventKey, b.eventKey, `${bet.eventName} — ${BOOK_LABEL[best.book]} × ${BOOK_LABEL[b.book]}`, wrong),
        );
        tr.lastElementChild.append(wrong);
      }
      return tr;
    }),
  );

  $('.fair-odds', el).textContent = fmtOdds(bet.fairOdds);
  $('.disparity', el).textContent = `+${fmtOdds(bet.oddsDiff)} (${pct(bet.disparityPct)})`;
  $('.ev-money', el).textContent = `+${fmtMoney(bet.evPct)}`;

  renderEvAges(entry);

  // O servidor só reenvia a aposta quando ela muda: os segundos de odd parada correm aqui.
  const frozenMs = bet.books.find((b) => b.frozenMs != null)?.frozenMs;
  entry.frozenSince = frozenMs == null ? null : Date.now() - frozenMs;
  $('.warnings', el).title = bet.warnings.length === 1 ? bet.warnings[0] : '';
  $('.warnings', el).replaceChildren(
    ...bet.warnings.map((w) => {
      const li = document.createElement('li');
      const icon = document.createElement('i');
      icon.className = 'ui';
      icon.style.setProperty('--icon', uiIcon('triangle-alert'));
      const text = document.createElement('span');
      text.textContent = li.title = w;
      if (FROZEN_RE.test(w)) text.dataset.frozen = w;
      li.append(icon, text);
      return li;
    }),
  );

  const link = $('.open-best', el);
  link.href = best.url;
  $('span', link).textContent = `Abrir ${BOOK_LABEL[best.book]}`;
  $('.age-text', el).textContent = '';
  applyEvFilter(entry);
}

/**
 * Filtro guardado no item: `ok` = passa nos filtros (sem o chip de modalidade), `visible` = aparece
 * na aba agora. Contadores e chips leem daqui em vez de refazer o filtro a cada quadro.
 */
function applyEvFilter(entry) {
  const { bet } = entry;
  entry.ok = passesEvFilter(bet, false) && matchesSearch(bet);
  entry.visible = entry.ok && inCategory(bet.game) && (state.game === 'all' || bet.game === state.game);
  if (entry.el) entry.el.hidden = !entry.visible;
}

function passesEvFilter(bet, matchGame = true) {
  return (
    bet.evPct >= state.minEv &&
    bet.oddsDiff >= state.minDiff - 1e-9 &&
    (!state.maxBaseOdds || Math.min(...bet.books.map((b) => b.odds)) <= state.maxBaseOdds + 1e-9) &&
    (!state.maxTopOdds || Math.max(...bet.books.map((b) => b.odds)) <= state.maxTopOdds + 1e-9) &&
    (!matchGame || state.game === 'all' || bet.game === state.game) &&
    (!state.onlyPrematch || !bet.live)
  );
}

function alertEv(bet) {
  const best = bet.books[0];
  notify('ev', {
    title: `${bet.selection} @ ${fmtOdds(best.odds)}`,
    body: `${BOOK_LABEL[best.book]} · odd justa ${fmtOdds(bet.fairOdds)}\n${bet.eventName}`,
    value: bet.evPct,
    tag: bet.id,
    game: bet.game,
    open: () => state.ev.get(bet.id)?.el,
  });
}

// ------------------------------------------------------------------ calculadora

/**
 * Calculadora de surebet (no modelo da do surebet.com):
 * - 2, 3 ou mais resultados; fórmulas 1-2, 1-X2, 1X-2, handicap asiático e mais/menos (com linhas)
 * - lay (aposta contra): odd equivalente odd/(odd-1); mostra responsabilidade e aposta a favor
 * - comissão: negativa = sobre a aposta (odd × (1 - c)); positiva = sobre o lucro (1 + (odd-1)(1 - c))
 * - D: resultados que recebem o lucro (os desmarcados só empatam); F: valor fixo (total ou uma aposta)
 * - moeda por linha (R$/US$), câmbio próprio e arredondamento
 * O botão de calculadora dos cards traz casas, odds e taxas; a odd do card fica como "era".
 */
const CALC_KEY = 'calc2';
const CALC_TYPES = {
  2: [
    ['12', '1 - 2'],
    ['1-x2', '1 - X2'],
    ['1x-2', '1X - 2'],
    ['ah', 'H1 ( ) - H2 ( )  · handicap asiático'],
    ['ou', 'Mais de ( ) - Menos de ( )'],
  ],
  3: [['1x2', '1 - X - 2']],
  4: [['n', 'Vários resultados']],
};
const CALC_LABELS = { '12': ['1', '2'], '1-x2': ['1', 'X2'], '1x-2': ['1X', '2'], ah: ['H1', 'H2'], ou: ['Mais', 'Menos'], '1x2': ['1', 'X', '2'] };
const calcEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function calcLeg(o = {}) {
  return { name: '', odd: '', fee: '', lay: false, line: '', cur: null, d: true, stake: '', orig: null, ...o };
}
function calcDefault() {
  return { v: 2, n: 2, type: '12', cur: 'BRL', total: '100', fixed: 'total', showFee: false, ownRate: false, rate: '', round: false, step: '1', roundFx: false, legs: [calcLeg(), calcLeg()], source: null };
}
const calc = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(CALC_KEY) ?? 'null');
    if (s?.v === 2 && Array.isArray(s.legs) && s.legs.length >= 2) return s;
  } catch {
    /* estado ilegível: começa do zero */
  }
  return calcDefault();
})();
const saveCalc = () => localStorage.setItem(CALC_KEY, JSON.stringify(calc));
const calcNum = (v) => {
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  return String(v ?? '').trim() === '' || !Number.isFinite(n) ? NaN : n;
};
const calcRate = () => (calc.ownRate && calcNum(calc.rate) > 0 ? calcNum(calc.rate) : state.usdBrl);
const legCur = (leg) => leg.cur ?? calc.cur;
/** Converte entre R$ e US$ pelo câmbio da calculadora. */
const calcConv = (v, from, to) => (from === to ? v : from === 'USD' ? v * calcRate() : v / calcRate());
const calcSym = (cur) => (cur === 'BRL' ? 'R$' : 'US$');
const fmtCur = (v, cur) => `${calcSym(cur)} ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtCurSigned = (v, cur) => `${v >= 0 ? '+' : '−'}${fmtCur(Math.abs(v), cur)}`;
const fmt2 = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Odd efetiva (back equivalente, já com a comissão). */
function calcEff(leg) {
  const o = calcNum(leg.odd);
  if (!(o > 1)) return NaN;
  const base = leg.lay ? o / (o - 1) : o;
  const c = calcNum(leg.fee);
  if (!(Math.abs(c) < 100)) return base;
  return c < 0 ? base * (1 + c / 100) : 1 + (base - 1) * (1 - c / 100);
}

function solveCalc() {
  const legs = calc.legs;
  const effs = legs.map(calcEff);
  if (effs.some((e) => !(e > 1))) return { effs, ok: false };
  const B = calc.cur;
  const inC = legs.map((l) => l.d);
  if (!inC.some(Boolean)) inC.fill(true);
  const SU = effs.reduce((a, e, i) => a + (inC[i] ? 0 : 1 / e), 0);
  const SC = effs.reduce((a, e, i) => a + (inC[i] ? 1 / e : 0), 0);
  if (SU >= 1) return { effs, ok: false, err: 'Os resultados sem D já passam de 100%: marque D em mais resultados.' };
  let T;
  let R;
  const k = calc.fixed === 'total' ? null : Number(calc.fixed);
  if (k == null || !(k < legs.length)) {
    T = calcNum(calc.total);
    if (!(T > 0)) return { effs, ok: false, err: 'Informe a aposta total.' };
    R = (T * (1 - SU)) / SC;
  } else {
    const S = calcConv(calcNum(legs[k].stake), legCur(legs[k]), B);
    if (!(S > 0)) return { effs, ok: false, err: 'Informe a aposta fixa.' };
    if (inC[k]) {
      R = S * effs[k];
      T = (R * SC) / (1 - SU);
    } else {
      T = S * effs[k];
      R = (T * (1 - SU)) / SC;
    }
  }
  // aposta de cada resultado (na moeda base)
  let stakes = effs.map((e, i) => (inC[i] ? R / e : T / e));
  if (k != null && k < legs.length) stakes[k] = calcConv(calcNum(legs[k].stake), legCur(legs[k]), B);
  if (calc.round && calcNum(calc.step) > 0) {
    const step = calcNum(calc.step);
    stakes = stakes.map((s, i) => {
      if (i === k) return s;
      if (!calc.roundFx) return Math.max(step, Math.round(s / step) * step);
      const cur = legCur(legs[i]);
      const local = calcConv(s, B, cur);
      return calcConv(Math.max(step, Math.round(local / step) * step), cur, B);
    });
  }
  // aposta real é em centavos: arredonda cada uma na moeda dela (a fixa fica como foi digitada)
  stakes = stakes.map((s, i) => {
    if (i === k) return s;
    const cur = legCur(legs[i]);
    return calcConv(Math.round(calcConv(s, B, cur) * 100) / 100, cur, B);
  });
  const spent = stakes.reduce((a, s) => a + s, 0);
  const returns = stakes.map((s, i) => s * effs[i]);
  const profits = returns.map((r) => r - spent);
  return { ok: true, effs, stakes, spent, returns, profits, margin: effs.reduce((a, e) => a + 1 / e, 0), k };
}

/**
 * Como no surebet.com, as apostas digitadas ficam como estão: a sure só é refeita (`rebalanceCalc`)
 * quando muda uma odd/comissão/D, quando se clica num F ou quando se edita o valor que está no F.
 */
function rebalanceCalc() {
  const r = solveCalc();
  if (!r.ok) return r;
  calc.legs.forEach((l, i) => {
    if (i !== r.k) l.stake = (Math.round(calcConv(r.stakes[i], calc.cur, legCur(l)) * 100) / 100).toFixed(2);
  });
  return r;
}
/** Resultado das apostas que estão na tela (balanceadas ou não). */
function evaluateCalc() {
  const legs = calc.legs;
  const effs = legs.map(calcEff);
  if (effs.some((e) => !(e > 1))) return { effs, ok: false };
  const stakes = legs.map((l) => calcConv(calcNum(l.stake), legCur(l), calc.cur));
  if (stakes.some((x) => !(x >= 0))) {
    const r = solveCalc();
    return r.ok ? { ...r, ok: false, err: 'Informe o valor das apostas.' } : r;
  }
  const spent = stakes.reduce((a, x) => a + x, 0);
  if (!(spent > 0)) return { effs, ok: false, err: 'Informe a aposta total.' };
  const returns = stakes.map((x, i) => x * effs[i]);
  return { ok: true, effs, stakes, spent, returns, profits: returns.map((x) => x - spent), margin: effs.reduce((a, e) => a + 1 / e, 0) };
}

/** Linha de handicap/total dividida em meias (linha de quarto: metade em cada lado). */
function halves(line) {
  const q = Math.round(line * 4);
  return Math.abs(q % 2) === 1 ? [line - 0.25, line + 0.25] : [line];
}
/** Quanto volta uma aposta com valor `v` = placar ajustado pela linha (ganha > 0, devolve = 0). */
function settle(stake, eff, parts) {
  const each = stake / parts.length;
  return parts.reduce((a, v) => a + (v > 1e-9 ? each * eff : Math.abs(v) <= 1e-9 ? each : 0), 0);
}
/** Cenários de placar para handicap asiático e mais/menos. */
function calcScenarios(r) {
  if (!r.ok || (calc.type !== 'ah' && calc.type !== 'ou')) return null;
  const [a, b] = calc.legs.map((l) => calcNum(l.line));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { err: 'Informe a linha dos dois lados.' };
  const xs = [];
  let lo;
  let hi;
  if (calc.type === 'ah') {
    lo = Math.floor(Math.min(-a, b)) - 1;
    hi = Math.ceil(Math.max(-a, b)) + 1;
  } else {
    lo = Math.max(0, Math.floor(Math.min(a, b)) - 1);
    hi = Math.ceil(Math.max(a, b)) + 1;
  }
  for (let x = lo; x <= hi; x++) xs.push(x);
  return xs.map((x, i) => {
    const v1 = calc.type === 'ah' ? halves(a).map((h) => x + h) : halves(a).map((h) => x - h);
    const v2 = calc.type === 'ah' ? halves(b).map((h) => -x + h) : halves(b).map((h) => h - x);
    const ret = settle(r.stakes[0], r.effs[0], v1) + settle(r.stakes[1], r.effs[1], v2);
    const edge = i === 0 ? (calc.type === 'ou' && x === 0 ? '' : ' ou menos') : i === xs.length - 1 ? ' ou mais' : '';
    const label = calc.type === 'ah' ? `Saldo de gols ${x > 0 ? '+' : ''}${x}${edge}` : `${x} gol${x === 1 ? '' : 's'}${edge}`;
    return { label, profit: ret - r.spent };
  });
}

function calcTypeOptions() {
  const key = calc.n >= 4 ? 4 : calc.n;
  return CALC_TYPES[key];
}
function legLabel(i) {
  return CALC_LABELS[calc.type]?.[i] ?? String(i + 1);
}

function renderCalcTab() {
  const root = $('#tab-calc');
  const lined = calc.type === 'ah' || calc.type === 'ou';
  root.innerHTML = `
    <div class="calc-head">
      <div class="calc-head-l">
        <label class="calc-field"><span>Resultados</span>
          <select id="calc-n"><option value="2">2</option><option value="3">3</option><option value="4">4 ou mais</option></select></label>
        <label class="calc-field calc-type"><span>Tipo (fórmula)</span>
          <select id="calc-type">${calcTypeOptions().map(([v, t]) => `<option value="${v}">${calcEsc(t)}</option>`).join('')}</select></label>
      </div>
      <div class="calc-pct" id="calc-pct"><small>Lucro da sure</small><strong>—</strong><em></em></div>
    </div>
    ${calc.source ? `<p class="calc-source"><i class="ui" style="--icon: url(/icons/ui/history.svg)"></i><span>Trazido do card: <strong>${calcEsc(calc.source)}</strong>. Troque as odds pelas que as casas mostram agora; a do card fica embaixo ("era").</span></p>` : ''}
    <div class="calc-table with-fee ${lined ? 'with-line' : ''}" role="table" aria-label="Calculadora">
      <div class="calc-row calc-th" role="row">
        <span></span><span>Odd</span><span class="c-line">Linha</span><span class="c-fee">Comissão <abbr title="Negativa: comissão sobre a aposta. Positiva: comissão sobre o lucro (ex.: exchange 6,5).">?</abbr></span><span class="c-eff">Odd efetiva</span><span>Aposta</span>
        <span class="c-df"><abbr title="D: resultados que recebem o lucro (os desmarcados só empatam)">D</abbr></span><span class="c-df"><abbr title="F: valor fixo; as outras apostas se ajustam a ele">F</abbr></span><span class="c-profit">Lucro</span>
      </div>
      ${calc.legs
        .map(
          (l, i) => `
      <div class="calc-row calc-leg ${l.lay ? 'lay' : ''}" role="row" data-i="${i}">
        <span class="c-n">
          <button type="button" class="calc-lay" title="${l.lay ? 'Voltar para aposta a favor' : 'Aposta contra (lay) em exchange'}" aria-pressed="${l.lay}">${l.lay ? '−' : '+'}</button>
          <b>${calcEsc(legLabel(i))}</b>
          ${l.name ? `<small class="c-book" title="${calcEsc(l.name)}">${calcEsc(l.name)}</small>` : ''}
          ${calc.n >= 4 && calc.legs.length > 2 ? '<button type="button" class="calc-del" title="Remover" aria-label="Remover resultado">×</button>' : ''}
        </span>
        <span class="c-odd">
          <input class="ci-odd" inputmode="decimal" value="${calcEsc(l.odd)}" placeholder="2,00" aria-label="Odd ${i + 1}" />
          <small class="calc-was"></small>
          ${l.lay ? '<small class="c-sub">Odd contra (lay)</small>' : ''}
        </span>
        <span class="c-line"><input class="ci-line" inputmode="decimal" value="${calcEsc(l.line)}" placeholder="${calc.type === 'ah' ? (i ? '+0,5' : '-0,5') : '2,5'}" aria-label="Linha ${i + 1}" /></span>
        <span class="c-fee"><span class="calc-adorn"><input class="ci-fee" inputmode="decimal" value="${calcEsc(l.fee)}" placeholder="0" aria-label="Comissão ${i + 1}" />%</span></span>
        <span class="c-eff ce-eff">—</span>
        <span class="c-stake">
          <span class="calc-stake-row">
            <input class="ci-stake" inputmode="decimal" aria-label="Aposta ${i + 1}" />
            <select class="ci-cur" aria-label="Moeda ${i + 1}"><option value="BRL">R$</option><option value="USD">US$</option></select>
          </span>
          ${l.lay ? '<small class="c-sub">Responsabilidade</small><span class="calc-backer"><b class="ce-backer">—</b><small class="c-sub">Aposta a favor (stake do lay)</small></span>' : ''}
        </span>
        <span class="c-df c-d"><input type="checkbox" class="ci-d" ${l.d ? 'checked' : ''} aria-label="Distribuir lucro em ${i + 1}" /></span>
        <span class="c-df c-f"><input type="radio" name="calc-fixed" class="ci-f" value="${i}" ${String(calc.fixed) === String(i) ? 'checked' : ''} aria-label="Fixar aposta ${i + 1}" /></span>
        <span class="c-profit ce-profit">—</span>
      </div>`,
        )
        .join('')}
      <div class="calc-row calc-total-row" role="row">
        <span class="c-total-label">Aposta total</span>
        <span class="c-stake">
          <span class="calc-stake-row">
            <input id="calc-total" inputmode="decimal" aria-label="Aposta total" />
            <select id="calc-cur" aria-label="Moeda do total"><option value="BRL">R$</option><option value="USD">US$</option></select>
          </span>
        </span>
        <span class="c-df c-d"><input type="checkbox" id="calc-d-all" aria-label="Distribuir em todos" /></span>
        <span class="c-df c-f"><input type="radio" name="calc-fixed" class="ci-f" value="total" ${calc.fixed === 'total' ? 'checked' : ''} aria-label="Fixar aposta total" /></span>
        <span class="c-profit" id="calc-total-profit"></span>
      </div>
    </div>
    ${calc.n >= 4 ? `<div class="calc-actions"><button type="button" id="calc-add" ${calc.legs.length >= 10 ? 'disabled' : ''}><i class="ui" style="--icon: url(/icons/ui/plus.svg)"></i>Adicionar resultado</button></div>` : ''}
    <div class="calc-msg" id="calc-msg" hidden></div>
    <div class="calc-scen" id="calc-scen" hidden></div>
    <div class="calc-options">
      <label class="check"><input type="checkbox" id="calc-ownrate" ${calc.ownRate ? 'checked' : ''} /> Usar câmbio próprio
        <span class="calc-adorn calc-rate">US$ 1 = R$ <input id="calc-rate" inputmode="decimal" value="${calcEsc(calc.rate || fmt2(state.usdBrl))}" ${calc.ownRate ? '' : 'disabled'} /></span></label>
      <label class="check"><input type="checkbox" id="calc-round" ${calc.round ? 'checked' : ''} /> Arredondar apostas até
        <span class="calc-adorn"><input id="calc-step" inputmode="decimal" value="${calcEsc(calc.step)}" ${calc.round ? '' : 'disabled'} /></span></label>
      <label class="check ${calc.round ? '' : 'off'}"><input type="checkbox" id="calc-roundfx" ${calc.roundFx ? 'checked' : ''} ${calc.round ? '' : 'disabled'} /> Arredondar na moeda de cada aposta</label>
      <button type="button" id="calc-reset"><i class="ui" style="--icon: url(/icons/ui/circle-x.svg)"></i>Limpar</button>
    </div>
`;
  $('#calc-n').value = String(Math.min(calc.n, 4));
  $('#calc-type').value = calc.type;
  $('#calc-cur').value = calc.cur;
  for (const row of root.querySelectorAll('.calc-leg')) $('.ci-cur', row).value = legCur(calc.legs[Number(row.dataset.i)]);
  updateCalc();
}

/** Atualiza só os números (o campo em foco não é sobrescrito). */
function updateCalc() {
  const root = $('#tab-calc');
  if (!root || root.hidden || !$('#calc-total')) return;
  const r = evaluateCalc();
  const B = calc.cur;
  const focus = document.activeElement;
  const put = (el, v) => {
    if (el !== focus) el.value = v;
  };
  calc.legs.forEach((l, i) => {
    const row = root.querySelector(`.calc-leg[data-i="${i}"]`);
    if (!row) return;
    const e = r.effs[i];
    $('.ce-eff', row).textContent = e > 1 ? fmtOdds(Math.round(e * 1000) / 1000) : '—';
    const was = $('.calc-was', row);
    const now = calcNum(l.odd);
    if (l.orig && now > 1 && Math.abs(now - l.orig) > 1e-9) {
      was.textContent = `era ${fmtOdds(l.orig)} ${now > l.orig ? '↑' : '↓'}`;
      was.className = `calc-was ${now > l.orig ? 'up' : 'down'}`;
    } else {
      was.textContent = l.orig ? `era ${fmtOdds(l.orig)}` : '';
      was.className = 'calc-was';
    }
    const cur = legCur(l);
    const st = $('.ci-stake', row);
    put(st, calcNum(l.stake) >= 0 ? fmt2(calcNum(l.stake)).replace(/\./g, '') : '');
    st.classList.toggle('fixed', String(calc.fixed) === String(i));
    const backer = $('.ce-backer', row);
    if (backer) backer.textContent = calcNum(l.stake) >= 0 && calcNum(l.odd) > 1 ? fmtCur(calcNum(l.stake) / (calcNum(l.odd) - 1), cur) : '—';
    const p = $('.ce-profit', row);
    p.textContent = r.ok ? fmtCurSigned(r.profits[i], B) : '—';
    p.className = `c-profit ce-profit ${r.ok ? (r.profits[i] >= -0.015 ? 'pos' : 'neg') : ''}`;
  });
  // com F no total, o campo mostra o total escolhido; senão, a soma das apostas
  if (calc.fixed === 'total') put($('#calc-total'), calcNum(calc.total) > 0 ? fmt2(calcNum(calc.total)).replace(/\./g, '') : calc.total);
  else put($('#calc-total'), r.ok ? fmt2(r.spent).replace(/\./g, '') : '');
  $('#calc-total').classList.toggle('fixed', calc.fixed === 'total');
  const allD = calc.legs.every((l) => l.d);
  $('#calc-d-all').checked = allD;
  $('#calc-d-all').indeterminate = !allD && calc.legs.some((l) => l.d);
  const pctEl = $('#calc-pct');
  const msg = $('#calc-msg');
  if (!r.ok) {
    pctEl.className = 'calc-pct';
    $('strong', pctEl).textContent = '—';
    $('em', pctEl).textContent = '';
    msg.hidden = false;
    msg.textContent = r.err ?? 'Preencha a odd de todos os resultados (maior que 1).';
  } else {
    const min = Math.min(...r.profits);
    // como no surebet.com: o número grande é o lucro teórico da sure; embaixo, o pior caso destas apostas
    const theo = (1 / r.margin - 1) * 100;
    pctEl.className = `calc-pct ${theo >= 0 ? 'good' : 'bad'}`;
    $('strong', pctEl).textContent = pct(theo, 2);
    $('em', pctEl).textContent = `pior caso ${fmtCurSigned(min, B)} (${pct((min / r.spent) * 100, 2)})`;
    $('em', pctEl).className = min >= -0.015 ? 'pos' : 'neg';
    msg.hidden = min >= -0.015;
    msg.className = 'calc-msg bad';
    msg.textContent = Math.max(...r.profits) < 0 ? 'Perde em qualquer resultado com essas odds.' : 'Não cobre todos os resultados: algum lado dá prejuízo.';
  }
  $('#calc-total-profit').textContent = r.ok ? `apostado ${fmtCur(r.spent, B)} · ${calcSym(B === 'BRL' ? 'USD' : 'BRL')} ${fmt2(calcConv(r.spent, B, B === 'BRL' ? 'USD' : 'BRL'))}` : '';
  // cenários de placar (handicap asiático e mais/menos)
  const sc = calcScenarios(r);
  const box = $('#calc-scen');
  box.hidden = !sc;
  if (sc?.err) box.innerHTML = `<p class="muted">${calcEsc(sc.err)}</p>`;
  else if (sc)
    box.innerHTML = `<h3>Resultado por placar</h3><div class="calc-scen-list">${sc
      .map((s) => `<div><span>${calcEsc(s.label)}</span><b class="${s.profit >= -0.015 ? 'pos' : 'neg'}">${fmtCurSigned(s.profit, B)}</b></div>`)
      .join('')}</div>`;
}

/** Leva um card de sure para a calculadora, com as odds dele como "era". */
function openInCalc(id) {
  const entry = state.opps.get(id);
  if (!entry) return;
  const { opp } = entry;
  const fresh = calcDefault();
  Object.assign(fresh, { cur: calc.cur, showFee: calc.showFee, ownRate: calc.ownRate, rate: calc.rate, round: calc.round, step: calc.step, roundFx: calc.roundFx });
  fresh.n = opp.legs.length;
  fresh.type = opp.legs.length === 2 ? '12' : opp.legs.length === 3 ? '1x2' : 'n';
  fresh.legs = opp.legs.map((l) => {
    const sel = l.selection || (l.side === 'D' ? 'Empate' : '');
    const o = Number(l.odds);
    // taxa equivalente: o que separa a odd cotada da efetiva (comissão/taxa da exchange)
    const eff = Number(l.effectiveOdds ?? o);
    const fee = o > 1 && eff < o - 1e-9 ? String(Math.round((1 - (eff - 1) / (o - 1)) * 1000) / 10) : '';
    if (fee) fresh.showFee = true;
    return calcLeg({ name: `${BOOK_LABEL[l.book] ?? l.book}${sel ? ` · ${sel}` : ''}`, odd: String(o).replace('.', ','), fee, cur: BOOK_CURRENCY[String(l.book).replace(/_boost$/, '')] === 'BRL' ? 'BRL' : 'USD', orig: o });
  });
  fresh.total = String(Math.round(calcConv(state.bankroll, 'USD', fresh.cur)));
  fresh.source = `${opp.eventName}${opp.marketLabel ? ` · ${opp.marketLabel}` : ''}`;
  Object.assign(calc, fresh);
  rebalanceCalc();
  saveCalc();
  setTab('calc');
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function setCalcCount(n) {
  calc.n = n;
  const want = n >= 4 ? Math.max(4, calc.legs.length) : n;
  while (calc.legs.length < want) calc.legs.push(calcLeg());
  if (calc.legs.length > want) calc.legs.length = want;
  calc.type = calcTypeOptions()[0][0];
  if (calc.fixed !== 'total' && Number(calc.fixed) >= calc.legs.length) calc.fixed = 'total';
}

function initCalc() {
  const root = $('#tab-calc');
  const leg = (el) => calc.legs[Number(el.closest('.calc-leg')?.dataset.i)];
  /** rebalance = refaz a sure em volta do valor do F; rerender = refaz a tabela */
  const done = ({ rebalance = true, rerender = false } = {}) => {
    if (rebalance) rebalanceCalc();
    saveCalc();
    if (rerender) renderCalcTab();
    else updateCalc();
  };
  const markF = () => {
    for (const f of root.querySelectorAll('.ci-f')) f.checked = f.value === String(calc.fixed);
  };
  root.addEventListener('input', (e) => {
    const t = e.target;
    const l = t.closest('.calc-leg') ? leg(t) : null;
    if (t.classList.contains('ci-odd')) l.odd = t.value;
    else if (t.classList.contains('ci-fee')) l.fee = t.value;
    else if (t.classList.contains('ci-line')) l.line = t.value;
    else if (t.classList.contains('ci-stake')) {
      // aposta comum: muda só ela (a sure fica desbalanceada); a aposta do F refaz as outras
      l.stake = t.value;
      const isF = String(calc.fixed) === t.closest('.calc-leg').dataset.i;
      if (!isF && calc.fixed === 'total') {
        // como no surebet.com: o total passa a ser a soma das apostas
        const r = evaluateCalc();
        if (r.ok) calc.total = (Math.round(r.spent * 100) / 100).toFixed(2);
      }
      return done({ rebalance: isF });
    } else if (t.id === 'calc-total') {
      calc.total = t.value;
      calc.fixed = 'total';
      markF();
    } else if (t.id === 'calc-rate') calc.rate = t.value;
    else if (t.id === 'calc-step') calc.step = t.value;
    else return;
    done();
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'calc-n') {
      setCalcCount(Number(t.value));
      return done({ rerender: true });
    }
    if (t.id === 'calc-type') {
      calc.type = t.value;
      return done({ rerender: true });
    }
    if (t.classList.contains('ci-d')) {
      leg(t).d = t.checked;
      return done();
    }
    if (t.id === 'calc-d-all') {
      for (const l of calc.legs) l.d = t.checked;
      return done({ rerender: true });
    }
    if (t.classList.contains('ci-f')) {
      // apertar o F refaz a sure em volta do valor que está nele agora
      if (t.value === 'total') {
        const r = evaluateCalc();
        if (r.ok) calc.total = (Math.round(r.spent * 100) / 100).toFixed(2);
      }
      calc.fixed = t.value;
      return done();
    }
    if (t.classList.contains('ci-cur')) {
      const l = leg(t);
      if (calcNum(l.stake) > 0) l.stake = (Math.round(calcConv(calcNum(l.stake), legCur(l), t.value) * 100) / 100).toFixed(2);
      l.cur = t.value;
      return done();
    }
    if (t.id === 'calc-cur') {
      if (calcNum(calc.total) > 0) calc.total = (Math.round(calcConv(calcNum(calc.total), calc.cur, t.value) * 100) / 100).toFixed(2);
      calc.cur = t.value;
      return done();
    }
    if (t.id === 'calc-ownrate') {
      calc.ownRate = t.checked;
      if (t.checked && !(calcNum(calc.rate) > 0)) calc.rate = fmt2(state.usdBrl);
    } else if (t.id === 'calc-round') calc.round = t.checked;
    else if (t.id === 'calc-roundfx') calc.roundFx = t.checked;
    else return;
    done({ rerender: true });
  });
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.classList.contains('calc-lay')) {
      const l = leg(t);
      l.lay = !l.lay;
      if (l.lay) calc.showFee = true;
      return done({ rerender: true });
    }
    if (t.classList.contains('calc-del')) {
      const i = Number(t.closest('.calc-leg').dataset.i);
      calc.legs.splice(i, 1);
      if (calc.fixed !== 'total' && Number(calc.fixed) >= i) calc.fixed = 'total';
      return done({ rerender: true });
    }
    if (t.id === 'calc-add') {
      if (calc.legs.length < 10) calc.legs.push(calcLeg());
      return done({ rerender: true });
    }
    if (t.id === 'calc-reset') {
      Object.assign(calc, calcDefault());
      return done({ rerender: true });
    }
  });
}

// Modo lista é uma tabela de odds: em Promoções não há o que alinhar, então lá valem sempre os cards.
function applyCompact() {
  document.body.classList.toggle('compact', $('#compact').checked && view() !== 'promo');
}

function setTab(tab) {
  state.tab = tab;
  localStorage.setItem('tab', tab);
  const v = view();
  document.body.dataset.tab = v;
  document.body.dataset.subtab = tab;
  document.body.dataset.universe = state.universe;
  applyCompact();
  $('#panel-title').textContent = { arb: 'Arbitragens', live: 'Arbitragens ao vivo', boost: 'Sures com aumentadas', promo: 'Promoções das casas', ev: 'Apostas de valor', hist: 'Histórico', calc: 'Calculadora', bot: 'Bot das aumentadas' }[tab];
  for (const b of document.querySelectorAll('#universe .uni')) b.setAttribute('aria-pressed', String(b.dataset.universe === state.universe));
  $('#tab-arb').hidden = v !== 'arb';
  $('#tab-ev').hidden = v !== 'ev';
  $('#tab-hist').hidden = v !== 'hist';
  $('#tab-promo').hidden = v !== 'promo';
  $('#tab-calc').hidden = v !== 'calc';
  $('#tab-bot').hidden = v !== 'bot';
  sendPrefs(0);
  paintFilters();
  syncBoostScope();
  clearTabAlert(tab);
  for (const b of document.querySelectorAll('.tab[data-tab]')) {
    b.classList.toggle('active', b.dataset.tab === tab);
    b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  }
  // "Mais" (barra do celular) fica ativo quando a aba está dentro dele.
  $('#tab-more').classList.toggle('active', ['ev', 'hist', 'calc', 'bot'].includes(tab));
  // Chip de modalidade da outra categoria não existe aqui.
  if (state.game !== 'all' && !inArbCategory(state.game)) state.game = 'all';
  // Primeira vez na aba EV: pede a lista ao servidor (fica assinada até fechar a página).
  const subscribe = v === 'ev' && !state.evSub;
  if (subscribe) state.evSub = true;
  state.limit = { arb: PAGE, ev: PAGE };
  chipsSig = '';
  if (tab === 'hist') return void loadReport();
  if (tab === 'promo') return void renderPromos();
  if (tab === 'bot') return void window.HeroBot?.show();
  if (tab === 'calc') {
    if (!calc.ownRate && calc.legs.some((l) => legCur(l) !== calc.cur)) rebalanceCalc();
    return void renderCalcTab();
  }
  reportRequest?.abort();
  clearTimeout(reportTimer);
  renderSortOptions();
  refreshAll();
  if (subscribe) sendPrefs(0);
  scheduleHistory();
}

// ------------------------------------------------------------------ filtros

let chipsSig = '';
function renderChips() {
  const counts = {};
  if (view() === 'ev') {
    if (state.evReady) {
      for (const e of state.ev.values()) if (e.ok && inCategory(e.bet.game)) counts[e.bet.game] = (counts[e.bet.game] ?? 0) + 1;
    } else {
      for (const [g, n] of Object.entries(state.evCounts)) if (inCategory(g)) counts[g] = n;
    }
  } else {
    for (const e of state.opps.values()) if (!e.closed && e.ok && inArbTab(e.opp) && inArbCategory(e.opp.game))
      counts[e.opp.game] = (counts[e.opp.game] ?? 0) + 1;
  }
  const sig = `${state.game}|${JSON.stringify(counts)}`;
  if (sig === chipsSig) return;
  chipsSig = sig;
  const box = $('#game-chips');
  $('#picked-sport').textContent = GAMES[state.game]?.label ?? 'Todas';
  const focusedGame = box.contains(document.activeElement) ? document.activeElement.dataset.game : null;
  const chips = [['all', { label: 'Todas', color: '#e6ebf5' }], ...Object.entries(GAMES).filter(([g]) => (view() === 'ev' ? inCategory(g) : inArbCategory(g)))];
  box.replaceChildren(
    ...chips.map(([id, meta]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `chip${state.game === id ? ' active' : ''}${id !== 'all' && !counts[id] ? ' idle' : ''}`;
      chip.dataset.game = id;
      chip.setAttribute('aria-pressed', String(state.game === id));
      chip.style.setProperty('--g', meta.color);
      if (id !== 'all') {
        chip.style.setProperty('--icon', `url(/icons/${id}.svg)`);
        chip.innerHTML = '<i class="gicon"></i>';
      }
      chip.append(meta.label);
      const n = id === 'all' ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[id];
      if (n) {
        const badge = document.createElement('span');
        badge.className = 'count';
        badge.textContent = n;
        chip.append(badge);
      }
      return chip;
    }),
  );
  if (focusedGame) box.querySelector(`[data-game="${CSS.escape(focusedGame)}"]`)?.focus({ preventScroll: true });
}

function matchesSearch(item) {
  if (!state.search.length) return true;
  const text = searchable([item.eventName, item.teamA, item.teamB, item.league].filter(Boolean).join(' '));
  return state.search.every(term => text.includes(term));
}

/**
 * Dá lucro de verdade com a banca atual? O % teórico pode ser positivo e o lucro calculado negativo
 * (livro raso, limite da casa ou aposta máxima): esses cards não aparecem.
 */
function profitable(opp) {
  const loss = lossLimit();
  if (!(state.bankroll > 0)) return loss ? opp.profitPct >= -loss : opp.profitPct > 0;
  const plan = planCapped(opp, state.bankroll);
  if (!loss) return plan.profit > 0.005;
  return plan.bankroll > 0.005 && plan.profit >= -(plan.bankroll * loss) / 100 - 0.005;
}

/** Perda aceita (%) com o filtro Sure perdendo ligado; 0 = só lucro. */
const lossLimit = () => (state.lossMode ? state.maxLoss : 0);

/** Lucro acima do mínimo, ou (Sure perdendo) perda dentro do limite. */
const profitInRange = (opp) => (opp.profitPct > 0 ? opp.profitPct >= state.minProfit : opp.profitPct >= -lossLimit() && lossLimit() > 0);

function passesFilter(opp, matchGame = true) {
  return (
    !offerExpired(opp.boost?.endsAt) &&
    profitInRange(opp) &&
    oppInBooks(opp) &&
    focusOk(opp) &&
    profitable(opp) &&
    (!matchGame || state.game === 'all' || opp.game === state.game) &&
    // Só confirmadas: a pendente (ainda validando a odd) entra na tela quando o servidor a confirma.
    opp.status === 'confirmed'
  );
}

/**
 * Filtro guardado no item (o plano da banca é caro): `ok` = passa nos filtros, sem o chip de
 * modalidade; `visible` = aparece na aba atual.
 */
function applyFilter(entry) {
  const { opp } = entry;
  entry.live = isLiveOpp(opp);
  entry.ok = passesFilter(opp, false) && matchesSearch(opp);
  entry.visible = entry.ok && inArbTab(opp) && inArbCategory(opp.game) && inBoostScope(opp) && (state.game === 'all' || opp.game === state.game);
  if (entry.el) entry.el.hidden = !entry.visible;
}

/** Contadores e estados vazios: um por quadro (chegam dezenas de mensagens por segundo). */
let emptyQueued = false;
function updateEmpty() {
  if (emptyQueued) return;
  emptyQueued = true;
  requestAnimationFrame(() => {
    emptyQueued = false;
    renderCounts();
  });
}

function renderCounts() {
  const n = { arb: [0, 0], live: [0, 0], boost: [0, 0], ev: [0, 0] }; // [eSports, esportes]
  const now = Date.now();
  let arbShown = 0;
  let nBoostNew = 0;
  // Chip de modalidade vale só dentro da categoria escolhida (a outra conta tudo).
  const gameOk = (g, inCat) => !inCat || state.game === 'all' || g === state.game;
  for (const e of state.opps.values()) {
    if (e.visible && (e.el || !e.closed)) arbShown++;
    if (e.closed || !e.ok || !gameOk(e.opp.game, inArbCategory(e.opp.game))) continue;
    n[isBoostOpp(e.opp) ? 'boost' : isLiveOpp(e.opp, now) ? 'live' : 'arb'][isSport(e.opp.game) ? 1 : 0]++;
    if (isNewUserBoost(e.opp)) nBoostNew++;
  }
  let evShown = 0;
  if (state.evReady) {
    for (const e of state.ev.values()) {
      if (e.visible) evShown++;
      if (e.ok && gameOk(e.bet.game, inCategory(e.bet.game))) n.ev[isSport(e.bet.game) ? 1 : 0]++;
    }
  } else {
    // Lista de EV ainda não pedida/recebida: o servidor conta com os filtros deste painel.
    for (const [g, c] of Object.entries(state.evCounts)) if (gameOk(g, inCategory(g))) n.ev[isSport(g) ? 1 : 0] += c;
  }
  $('#empty').hidden = arbShown > 0;
  $('#ev-empty').hidden = evShown > 0;
  const u = state.universe === 'sports' ? 1 : 0;
  $('#arb-count').textContent = n.arb[u];
  $('#live-count').textContent = n.live[u];
  $('#ev-count').textContent = n.ev[u];
  const nBoost = n.boost[0] + n.boost[1];
  // A aba Aumentadas mostra as comuns ("Aumentadas") por padrão; as de novos usuários têm filtro próprio.
  const nBoostAll = nBoost - nBoostNew;
  $('#boost-count').textContent = nBoost;
  const allCount = $('#boost-all-count');
  if (allCount) allCount.textContent = nBoostAll;
  const newCount = $('#boost-new-count');
  if (newCount) newCount.textContent = nBoostNew;
  for (const b of $('#boost-scope')?.querySelectorAll('button[data-value]') ?? []) {
    const nSeg = b.dataset.value === 'new' ? nBoostNew : nBoostAll;
    b.classList.toggle('empty', nSeg === 0);
  }
  const nPromo = countOffers(goodPromos());
  $('#promo-count').textContent = nPromo;
  refreshPromosIfChanged();
  for (const el of document.querySelectorAll('.tab-rail-count')) {
    const k = el.dataset.for;
    if (k === 'arb') el.textContent = n.arb[u];
    else if (k === 'live') el.textContent = n.live[u];
    else if (k === 'boost') el.textContent = nBoost;
    else if (k === 'promo') el.textContent = nPromo;
    else if (k === 'ev') el.textContent = n.ev[u];
  }
  const kind = view();
  if (!isPanelTab(kind)) {
    const nk = state.tab === 'boost' ? n.boost : state.tab === 'live' ? n.live : n[kind];
    $('#esports-count').textContent = nk[0];
    $('#sports-count').textContent = nk[1];
    const count = state.tab === 'boost' ? (state.boostScope === 'new' ? nBoostNew : nBoostAll) : nk[u];
    $('#result-count').textContent = `${count} ${count === 1 ? 'resultado' : 'resultados'}`;
    const changed = Object.entries(FILTER_FIELDS[kind]).filter(([key, [, initial]]) => state[key] !== initial).length;
    $('#filter-count').textContent = changed;
    $('#filter-count').hidden = changed === 0;
    const empty = kind === 'arb' ? $('#empty') : $('#ev-empty');
    const filtered = changed > 0 || state.game !== 'all' || state.search.length > 0;
    $('p', empty).textContent = kind === 'ev' && !state.evReady ? 'Carregando apostas de valor…' : filtered ? 'Nenhum resultado para os filtros atuais' :
      state.tab === 'boost' ? (state.boostScope === 'new' ? 'Nenhum sure com aumentada para novos usuários no momento' : 'Nenhum sure com aumentada no momento') : state.tab === 'live' ? 'Nenhuma arbitragem ao vivo no momento' : kind === 'arb' ? 'Nenhuma arbitragem no momento' : 'Nenhuma aposta de valor no momento';
    $('small', empty).hidden = filtered;
    $('.reset-filters', empty).hidden = !filtered;
  }
  renderChips();
}

const phoneBar = matchMedia('(max-width: 760px)');
phoneBar.addEventListener('change', () => paintFilters());

/** Barra de filtros: acende o que foi alterado e conta, em "Mais", o que está ativo mas escondido. */
function paintFilters() {
  const kind = view();
  if (isPanelTab(kind)) return;
  const on = {
    'match-search': state.search.length > 0,
    'books-filter': state.alertBooks !== null,
    'focus-book': state.focusBook !== '',
    'loss-mode': state.lossMode,
    caps: Object.keys(state.bookCaps).length > 0,
  };
  for (const fields of Object.values(FILTER_FIELDS)) {
    for (const [key, [id, initial]] of Object.entries(fields)) on[id] = state[key] !== initial;
  }
  for (const [id, active] of Object.entries(on)) {
    document.getElementById(id).closest('.fchip, .match-search').classList.toggle('on', active);
  }
  // A perda máxima faz parte da Sure perdendo: não conta duas vezes.
  // No celular todos os filtros ficam atrás do botão; no computador, só os extras.
  const extra = phoneBar.matches ? '' : '.extra';
  const hidden = document.querySelectorAll(`.filter-bar > .${kind}-only.on${extra}:not(.loss-only)`).length;
  $('#filters-on').textContent = hidden;
  $('#filters-on').hidden = hidden === 0;
}

/** Filtros ou banca mudaram: reaplica a visibilidade e marca tudo para re-renderizar. */
function refreshAll() {
  for (const entry of state.opps.values()) {
    applyFilter(entry);
    entry.dirty = true;
  }
  for (const entry of state.ev.values()) {
    applyEvFilter(entry);
    entry.dirty = true;
  }
  scheduleSort();
  updateEmpty();
  paintFilters();
  // Filtro que o servidor também aplica (perda, casa fixa, casas, EV): avisa.
  sendPrefs();
}

// ------------------------------------------------------------------ histórico de odds

const history = new Map(); // chave do quote -> [[t, oddA, oddB], ...]
const HISTORY_POLL_MS = 15_000;
let historyTimer;
let historyLoading = false;
const historyFetched = new Map();

function scheduleHistory(delay = 400) {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(refreshHistory, delay);
}

async function refreshHistory() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(refreshHistory, HISTORY_POLL_MS);
  if (document.hidden || state.tab === 'hist') return;
  const entries = view() === 'ev' ? [...state.ev.values()] : [...state.opps.values()];
  const visible = entries.filter((e) => e.el && e.visible && !e.beyond && !e.dirty && e.el.querySelector('.card-detail').open);
  const keys = new Set();
  for (const e of visible) {
    for (const x of e.opp ? e.opp.legs : e.bet.books) if (x.key) keys.add(x.key);
  }
  if (historyLoading) return;
  for (const key of historyFetched.keys()) {
    if (!keys.has(key)) {
      historyFetched.delete(key);
      history.delete(key);
    }
  }
  const list = [...keys].filter(key => Date.now() - (historyFetched.get(key) ?? 0) >= HISTORY_POLL_MS);
  historyLoading = true;
  try {
    for (let i = 0; i < list.length; i += 100) {
      const res = await fetch(`/api/history?keys=${encodeURIComponent(list.slice(i, i + 100).join(','))}`);
      if (!res.ok) return;
      for (const [k, v] of Object.entries(await res.json())) {
        history.set(k, v);
        historyFetched.set(k, Date.now());
      }
    }
  } catch {
    return;
  } finally {
    historyLoading = false;
    if (list.length) scheduleHistory(HISTORY_POLL_MS);
  }
  for (const e of visible) (e.opp ? drawArbChart : drawEvChart)(e);
}

/** Odd vigente de um lado do quote no instante `t` (série em degraus). */
function oddsAt(samples, side, t) {
  let v = null;
  for (const s of samples) {
    if (s[0] > t) break;
    // Amostra [t, oddA, oddB, oddEmpate?]; o empate só existe no 1X2.
    v = side === 'B' ? s[2] : side === 'D' ? (s[3] ?? null) : s[1];
  }
  return v;
}

const CHART_W = 300;
const CHART_H = 70;

function chartScale(t0, t1, values) {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.15, 0.005);
  lo -= pad;
  hi += pad;
  return {
    x: (t) => ((t - t0) / Math.max(1, t1 - t0)) * CHART_W,
    y: (v) => CHART_H - ((v - lo) / (hi - lo)) * CHART_H,
  };
}

function stepPath(points, sc) {
  let d = '';
  let pen = false;
  for (const [t, v] of points) {
    if (v == null) {
      pen = false;
      continue;
    }
    const X = sc.x(t).toFixed(1);
    const Y = sc.y(v).toFixed(1);
    d += pen ? `H${X}V${Y}` : `M${X} ${Y}`;
    pen = true;
  }
  return d;
}

function chartEmpty(el, text) {
  $('.spark', el).innerHTML = '';
  $('.chart-legend', el).textContent = text;
}

const fmtPct = (v) => `${(v * 100).toFixed(1).replace('.', ',')}%`;

function drawArbChart(entry) {
  const { opp, el } = entry;
  // O histórico guarda só as odds de back: a margem de uma operação com lay sairia errada.
  if (opp.legs.some((l) => l.lay)) return chartEmpty(el, 'histórico indisponível para operações com lay');
  const series = opp.legs.map((l) => history.get(l.key) ?? []);
  const now = Date.now();
  const times = [...new Set(series.flat().map((s) => s[0]))].sort((x, y) => x - y);
  const points = times.map((t) => {
    const odds = opp.legs.map((l, i) => oddsAt(series[i], l.side, t));
    return [t, odds.every((o) => o) ? odds.reduce((m, o) => m + 1 / o, 0) : null];
  });
  const vals = points.map((p) => p[1]).filter((v) => v != null);
  if (!vals.length) return chartEmpty(el, 'coletando histórico…');
  points.push([now, points[points.length - 1][1]]);
  const sc = chartScale(times[0], now, [...vals, 1]);
  const y100 = sc.y(1).toFixed(1);
  $('.spark', el).innerHTML = `
    <rect x="0" y="${y100}" width="${CHART_W}" height="${Math.max(0, CHART_H - y100)}" class="arb-zone" />
    <line x1="0" x2="${CHART_W}" y1="${y100}" y2="${y100}" class="ref" vector-effect="non-scaling-stroke" />
    <path d="${stepPath(points, sc)}" class="line money-line" vector-effect="non-scaling-stroke" />`;
  $('.chart-legend', el).textContent =
    `agora ${fmtPct(vals[vals.length - 1])} · mín ${fmtPct(Math.min(...vals))} · desde ${fmtAge(now - times[0])}`;
}

function drawEvChart(entry) {
  const { bet, el } = entry;
  const now = Date.now();
  const series = bet.books.map((b) => {
    const s = history.get(b.key) ?? [];
    return { b, points: s.map((x) => [x[0], b.side === 'B' ? x[2] : x[1]]) };
  });
  const vals = series.flatMap((s) => s.points.map((p) => p[1])).filter((v) => v != null);
  const t0 = Math.min(...series.flatMap((s) => s.points.map((p) => p[0])));
  if (!vals.length || !Number.isFinite(t0)) return chartEmpty(el, 'coletando histórico…');
  const sc = chartScale(t0, now, vals);
  $('.spark', el).innerHTML = series
    .filter((s) => s.points.length)
    .map((s) => {
      const pts = [...s.points, [now, s.points[s.points.length - 1][1]]];
      return `<path d="${stepPath(pts, sc)}" class="line" style="stroke:${BOOKS[s.b.book]?.color ?? '#8a96ad'}" vector-effect="non-scaling-stroke" />`;
    })
    .join('');
  $('.chart-legend', el).textContent = `${fmtOdds(Math.min(...vals))} – ${fmtOdds(Math.max(...vals))} · desde ${fmtAge(now - t0)}`;
}

// ------------------------------------------------------------------ câmbio

function setFx(fx) {
  const rate = Number(fx?.usdBrl);
  if (!(rate > 1) || Math.abs(rate - state.usdBrl) < 0.0005) return;
  state.usdBrl = rate;
  state.fxAt = Number(fx.at) || undefined;
  state.fxSource = fx.source;
  // Todo card muda: o lucro aparece também em reais (e o limite em R$ entra no filtro de lucro).
  for (const e of state.opps.values()) {
    if (e.opp.legs.some((l) => BOOK_CURRENCY[l.book])) applyFilter(e);
    e.dirty = true;
  }
  scheduleSort();
  updateEmpty();
  // calculadora com moedas misturadas: refaz com a cotação nova (a menos que use câmbio próprio)
  if (state.tab === 'calc' && !calc.ownRate && calc.legs.some((l) => legCur(l) !== calc.cur)) {
    rebalanceCalc();
    saveCalc();
    updateCalc();
  }
}

// ------------------------------------------------------------------ promoções

state.promos = [];
state.promoBook = 'all';
state.promoKind = 'all';
/** Promoções: "all" (padrão, sem as de boas-vindas) ou "welcome" (só ofertas para contas novas) */
state.promoScope = 'all';
state.promoSureOnly = false;
state.promoSearch = '';
/** Só mostra aumentadas que sobem a odd pelo menos isso (%); Super Odds não têm odd normal e sempre entram. */
state.promoMinBoost = Number(localStorage.getItem('promoMinBoost') ?? 10) || 0;
/**
 * Alvos de Super Odd: `odd` = odd aumentada igual ao valor; `mult` = odd aumentada ÷ odd normal igual ao valor (2 casas)
 * (2 = a odd dobrou). `book` 'all' ou a casa. Cada alvo batido gera um alerta próprio ("target").
 */
state.targets = (() => {
  try {
    const list = JSON.parse(localStorage.getItem('superTargets') || '[]');
    return Array.isArray(list) ? list.filter((t) => (t.kind === 'odd' || t.kind === 'mult') && t.value > 1) : [];
  } catch {
    return [];
  }
})();
state.targetOnly = localStorage.getItem('targetOnly') === '1';
/** Alvos que a promoção bate agora (casa e valor). */
function targetHits(p) {
  return state.targets.filter((t) => {
    if (t.book !== 'all' && p.book.replace(/_boost$/, '') !== t.book) return false;
    // Exato, em 2 casas: alvo 1,50 casa só com odd 1,50 (não com 1,55).
    const same = (a) => Math.round(a * 100) === Math.round(t.value * 100);
    if (t.kind === 'odd') return same(p.odds);
    return !!p.baseOdds && same(p.odds / p.baseOdds);
  });
}
const targetLabel = (t) => (t.kind === 'odd' ? `odd ${fmtOdds(t.value)}` : `aumento de ${t.value.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}x`);
/** Promoção + odd já avisadas por alvo (a odd subir de novo avisa de novo). */
const targetSeen = new Set();
let targetReady = false;

/** Promoções já vistas (a primeira lista recebida não alerta: só o que aparecer depois). */
let promoSeen = null;
function setPromos(list) {
  state.promos = list;
  const fresh = promoSeen ? list.filter((p) => !promoSeen.has(p.id)) : [];
  promoSeen = new Set([...(promoSeen ?? []), ...list.map((p) => p.id)]);
  const targeted = checkTargets(list);
  if (state.notify.promo.on && fresh.length) {
    const good = new Set(goodPromos().map((p) => p.id));
    for (const p of fresh) if (!targeted.has(p.id) && good.has(p.id) && alertOn(p.book) && shouldAlert(`promo:${p.id}`)) alertPromo(p);
  }
  updateTargetCount();
  if (state.tab === 'promo') renderPromos();
  updateEmpty();
}

const norm = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Aumentadas que fecham sure agora (casa + promoção): ficam só na aba Aumentadas. */
function sureKeys() {
  const keys = new Set();
  for (const e of state.opps.values()) if (!e.closed && e.opp.boost) keys.add(`${e.opp.boost.book}:${e.opp.boost.promoId}`);
  return keys;
}
const promoKey = (p) => `${p.book}:${p.id.split(':')[1]}`;

/** Promoções boas que NÃO fecham sure: aumento acima do mínimo (ou Super Odds). */
function goodPromos(sures = sureKeys()) {
  const now = Date.now();
  // "Só alvos": tudo o que bate um alvo, mesmo abaixo do aumento mínimo ou fechando sure.
  // Se nada bate agora, mostra todas (com aviso), para a aba não parecer vazia.
  if (state.targetOnly) {
    const hits = state.promos.filter((p) => !offerExpired(p.endsAt, now) && targetHits(p).length);
    if (hits.length) return hits;
  }
  return state.promos.filter((p) => !offerExpired(p.endsAt, now) && !sures.has(promoKey(p)) && (p.kind === 'special' || (p.boostPct ?? 0) >= state.promoMinBoost));
}

/**
 * Avisa (alerta "target") cada promoção que bate um alvo, uma vez por odd. A primeira lista e um
 * alvo recém-criado não disparam: o que já estava lá aparece no contador e no filtro.
 * Devolve os ids avisados, para o alerta comum de promoção não repetir.
 */
function checkTargets(list, silent = !targetReady) {
  const sent = new Set();
  if (!state.targets.length) {
    targetReady = true;
    return sent;
  }
  const now = Date.now();
  for (const p of list) {
    if (offerExpired(p.endsAt, now) || !alertOn(p.book)) continue;
    const hits = targetHits(p);
    if (!hits.length) continue;
    const key = `${p.id}@${p.odds}`;
    if (targetSeen.has(key)) continue;
    targetSeen.add(key);
    if (silent) continue;
    sent.add(p.id);
    notify('target', {
      title: `${BOOK_LABEL[p.book] ?? p.book}: ${p.eventName}`,
      body: `${p.selection} @ ${p.baseOdds ? `${fmtOdds(p.baseOdds)} → ` : ''}${fmtOdds(p.odds)}\nAlvo: ${hits.map(targetLabel).join(' · ')}`,
      badge: p.baseOdds ? `${fmtOdds(p.odds)} · ${(p.odds / p.baseOdds).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}x` : fmtOdds(p.odds),
      tag: `target:${key}`,
      open: () => showPromo(p.id),
    });
  }
  targetReady = true;
  return sent;
}

function updateTargetCount() {
  const now = Date.now();
  const n = state.promos.filter((p) => !offerExpired(p.endsAt, now) && targetHits(p).length).length;
  const c = $('#promo-targets-count');
  if (c) {
    c.textContent = state.targets.length ? n : '';
    c.hidden = !state.targets.length;
  }
  $('#promo-targets-btn')?.classList.toggle('hit', n > 0);
}

let promoSig = '';
/** Chamado a cada atualização: re-renderiza só se a lista visível mudou (um sure abriu/fechou). */
function refreshPromosIfChanged() {
  if (state.tab !== 'promo') return;
  const sig = goodPromos().map((p) => `${p.id}|${p.odds}`).join(',');
  if (sig !== promoSig) renderPromos();
}

/** Oferta de boas-vindas: marcada pela casa ou odd fixa 10,00/20,00 ("Novos jogadores" da Altenar). */
const isWelcomePromo = (p) => !!p.welcome || isNewUserOdds(p.odds);

/** Nome do programa da casa no fim do mercado: repete em toda oferta e não diz nada da aposta. */
const PROMO_PROGRAM = / · (?:Odds Turbinadas|Golden Boost)$/i;
/** Ofertas de cada jogo à vista antes do "Ver mais". */
const PROMO_VISIBLE = 4;
state.promoOpen = new Set();
/** Ordem: menor odd (padrão), maior aumento ou começa antes. */
state.promoSort = ['boost', 'soon'].includes(localStorage.getItem('promoSort')) ? localStorage.getItem('promoSort') : 'odds';

/**
 * Chaves de agrupamento: `game` = o jogo; `offer` = a mesma aposta dentro dele. As casas da mesma
 * plataforma repetem a oferta com escrita diferente ("2.5" e "2,5"; "1" e o nome do mandante).
 */
const promoKeys = new WeakMap();
function promoKeyOf(p) {
  let k = promoKeys.get(p);
  if (k) return k;
  const teams = splitEvent(p).name.split(/\s+vs\.?\s+/i).map(norm);
  const d = p.startTime ? new Date(p.startTime) : null;
  const game = `${teams.join(' x ')}|${d ? `${d.getMonth()}-${d.getDate()}` : ''}`;
  let sel = norm(p.selection).replace(/(\d)[.,](\d)/g, '$1.$2');
  if (teams.length === 2) teams.forEach((t, i) => { if (t) sel = sel.split(t).join(String(i + 1)); });
  k = { game, offer: `${game}|${p.kind}|${norm(p.market.replace(PROMO_PROGRAM, ''))}|${sel}` };
  promoKeys.set(p, k);
  return k;
}
const countOffers = (list) => new Set(list.map((p) => promoKeyOf(p).offer)).size;

/** Lista plana → jogos com as ofertas dentro; cada oferta traz as casas que a têm, da melhor odd para a pior. */
function groupPromos(list) {
  const games = new Map();
  for (const p of list) {
    const k = promoKeyOf(p);
    let g = games.get(k.game);
    if (!g) games.set(k.game, (g = { key: k.game, offers: new Map() }));
    const books = g.offers.get(k.offer);
    if (books) books.push(p);
    else g.offers.set(k.offer, [p]);
  }
  const boost = (o) => o[0].boostPct ?? -1;
  const out = [...games.values()].map((g) => {
    const offers = [...g.offers.values()];
    for (const o of offers) o.sort((a, b) => b.odds - a.odds || (b.maxStake ?? 0) - (a.maxStake ?? 0));
    offers.sort(state.promoSort === 'odds'
      ? (a, b) => a[0].odds - b[0].odds || boost(b) - boost(a)
      : (a, b) => targetHits(b[0]).length - targetHits(a[0]).length || boost(b) - boost(a));
    return { key: g.key, offers, best: Math.max(...offers.map(boost)), low: Math.min(...offers.map((o) => o[0].odds)), start: Math.min(...offers.map((o) => o[0].startTime ?? Infinity)) };
  });
  const byBoost = (a, b) => b.best - a.best;
  // Menor odd: o jogo entra pela menor odd dele.
  if (state.promoSort === 'odds') return out.sort((a, b) => a.low - b.low || byBoost(a, b));
  return out.sort(state.promoSort === 'soon' ? (a, b) => (a.start === b.start ? byBoost(a, b) : a.start - b.start) : byBoost);
}

/** Leva até a oferta de um alerta, abrindo o "Ver mais" do jogo se ela estiver lá dentro. */
function showPromo(id) {
  const find = () => document.querySelector(`#promo-feed [data-promo="${CSS.escape(id)}"]`)?.closest('.promo-offer');
  const el = find();
  if (!el?.hidden) return el;
  state.promoOpen.add(el.closest('.promo-card').dataset.game);
  renderPromos();
  return find();
}

function renderPromos() {
  const all = goodPromos();
  promoSig = all.map((p) => `${p.id}|${p.odds}`).join(',');
  const welcome = all.filter(isWelcomePromo);
  const regular = all.filter((p) => !isWelcomePromo(p));
  for (const b of $('#promo-scope').querySelectorAll('button[data-value]')) {
    const n = countOffers(b.dataset.value === 'welcome' ? welcome : regular);
    $('.seg-count', b).textContent = n;
    b.classList.toggle('empty', n === 0);
    b.setAttribute('aria-pressed', String(b.dataset.value === state.promoScope));
  }
  $('#promo-welcome-note').hidden = state.promoScope !== 'welcome';
  const good = state.promoScope === 'welcome' ? welcome : regular;
  const q = norm(state.promoSearch);
  // Contador de cada casa: os outros filtros valem, o de casa não.
  const other = good.filter((p) =>
    (state.promoKind === 'all' || p.kind === state.promoKind) &&
    (!state.promoSureOnly || p.coverable) &&
    (!q || norm(`${p.eventName} ${p.league ?? ''} ${p.market} ${p.selection}`).includes(q)));
  const list = other.filter((p) => state.promoBook === 'all' || p.book === state.promoBook);
  const perBook = {};
  for (const p of other) (perBook[p.book] ??= []).push(p);
  for (const b of $('#promo-book').querySelectorAll('button[data-value]')) {
    const n = countOffers(b.dataset.value === 'all' ? other : perBook[b.dataset.value] ?? []);
    $('.seg-count', b).textContent = n;
    // Casa sem oferta agora só ocupa espaço; a escolhida fica, para dar para desmarcar.
    b.hidden = n === 0 && b.dataset.value !== 'all' && b.dataset.value !== state.promoBook;
    b.classList.toggle('empty', n === 0);
  }
  const active = (state.promoKind !== 'all') + state.promoSureOnly + (state.promoMinBoost !== 10);
  $('#promo-filters-count').hidden = !active;
  $('#promo-filters-count').textContent = active;
  $('#promo-empty').hidden = list.length > 0;
  // "Só alvos" ligado e nada bate: a lista volta a mostrar todas, com um aviso no topo.
  const noHits = state.targetOnly && !state.promos.some((p) => !offerExpired(p.endsAt) && targetHits(p).length);
  const fallback = $('#promo-target-fallback');
  fallback.hidden = !noHits;
  if (noHits) $('span', fallback).textContent = `Nenhuma promoção bate seus alvos agora (${state.targets.map(targetLabel).join(' · ') || 'nenhum alvo'}): mostrando todas. Você é avisado quando uma bater.`;
  $('p', $('#promo-empty')).textContent = !state.promos.length ? 'Nenhuma promoção no momento' : !good.length && state.promoScope === 'welcome' ? 'Nenhuma oferta de boas-vindas no momento' : 'Nenhuma promoção para os filtros atuais';
  const n = countOffers(list);
  $('#result-count').textContent = `${n} ${n === 1 ? 'promoção' : 'promoções'}`;
  const games = groupPromos(list);
  $('#promo-summary').textContent = n ? `${n} ${n === 1 ? 'oferta' : 'ofertas'} em ${games.length} ${games.length === 1 ? 'jogo' : 'jogos'}.` : '';
  // Cada card vai para a coluna mais curta: jogos com muitas e com poucas ofertas convivem sem buraco
  // e a ordem segue de cima para baixo. As alturas são lidas todas de uma vez (um layout só).
  const cols = Array.from({ length: promoColumns() }, () => {
    const el = document.createElement('div');
    el.className = 'promo-col';
    return { el, h: 0 };
  });
  const now = Date.now();
  const cards = games.map((g) => promoCard(g, now));
  cols[0].el.append(...cards);
  $('#promo-feed').replaceChildren(...cols.map((c) => c.el));
  if (cols.length === 1) return;
  const heights = cards.map((c) => c.offsetHeight);
  cards.forEach((card, i) => {
    const col = cols.reduce((a, b) => (b.h < a.h ? b : a));
    col.el.append(card);
    col.h += heights[i] + 14;
  });
}

const promoColumns = () => Math.max(1, Math.floor(($('#promo-feed').clientWidth + 14) / 364));
let promoCols = 0;
window.addEventListener('resize', () => {
  if (state.tab !== 'promo' || promoColumns() === promoCols) return;
  promoCols = promoColumns();
  renderPromos();
});
/** Texto da casa mais enxuto; o original fica no title. */
const shortPromoText = (s) => s
  .replace(/\s*\((?:incluindo|incl\.?) Prorrogação(?: e Disputa de Pênaltis)?\)/gi, ' (com prorrogação)')
  .replace(/ Total \(Mais\/Menos\)/i, ' · total');
/** Seleção em linhas: combinada ("A + B + C") vira uma linha por aposta. Entre as casas, a escrita mais completa. */
function promoLines(offer) {
  const text = offer.reduce((a, p) => (p.selection.length > a.length ? p.selection : a), '');
  // Algumas casas escrevem 1 e 2 no lugar dos times ("1x2: 2", "1 - Total de Gols").
  const teams = splitEvent(offer[0]).name.split(/\s+vs\.?\s+/i);
  return shortPromoText(text).split(/\s+\+\s+/).map((t) => {
    const s = t.replace(/(\d)\.(\d)/g, '$1,$2');
    if (teams.length !== 2) return s;
    return s.replace(/^([12]) - /, (_, n) => `${teams[n - 1]} - `).replace(/((?:Vencedor[^:]*|1x2): )([12])$/i, (_, a, n) => a + teams[n - 1]);
  });
}

/** Um card por jogo. */
function promoCard(g, now) {
  const el = $('#promo-tpl').content.firstElementChild.cloneNode(true);
  const p = g.offers[0][0];
  el.dataset.game = g.key;
  const game = $('.game', el);
  if (p.game) gameBadge(game, p.game);
  else {
    $('.glabel', game).textContent = p.sport ?? (p.league || 'Outros');
    $('.gicon', game).hidden = true;
  }
  el.style.setProperty('--g', p.game ? gameMeta(p.game).color : '#8a96ad');
  renderEventName(el, p);
  if (Number.isFinite(g.start)) el.dataset.startsAt = g.start;
  const open = state.promoOpen.has(g.key);
  const rows = g.offers.map((o, i) => {
    const row = promoOffer(o, g.start);
    row.hidden = !open && i >= PROMO_VISIBLE;
    return row;
  });
  $('.promo-offers', el).replaceChildren(...rows);
  const extra = g.offers.length - PROMO_VISIBLE;
  const more = $('.promo-more', el);
  more.hidden = extra <= 0;
  more.setAttribute('aria-expanded', String(open));
  more.textContent = open ? 'Ver menos' : `Ver mais ${extra} ${extra === 1 ? 'oferta' : 'ofertas'}`;
  renderPromoTimes(el, now);
  return el;
}

/** Uma faixa por oferta, com as casas que a têm; tocar na casa abre a oferta nela. */
function promoOffer(offer, start) {
  const el = $('#promo-offer-tpl').content.firstElementChild.cloneNode(true);
  const p = offer[0];
  const market = $('.po-market', el);
  market.textContent = shortPromoText(p.market.replace(PROMO_PROGRAM, ''));
  market.title = p.market;
  const sel = $('.po-selection', el);
  sel.replaceChildren(...promoLines(offer).map((t) => {
    const line = document.createElement('span');
    line.textContent = t;
    return line;
  }));
  sel.title = p.selection;
  $('.po-odd', el).textContent = fmtOdds(p.odds);
  const was = [];
  if (p.baseOdds) was.push(`era ${p.baseOdds.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  if (p.boostPct != null) was.push(`+${p.boostPct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
  $('.po-was', el).textContent = was.join(' · ');

  const notes = [];
  const hits = targetHits(p);
  if (hits.length) {
    el.classList.add('target-hit');
    notes.push(['target', `Alvo: ${hits.map(targetLabel).join(' · ')}`]);
  }
  if (p.kind === 'special') notes.push(['special', 'Super Odds']);
  if (p.welcome) notes.push(['welcome', p.welcomeSince ? `Só contas novas, desde ${fmtWhen(p.welcomeSince)}` : 'Só contas novas']);
  if (p.coverable) notes.push(['cover', 'Dá para cobrir', 'Mercado completo: vira sure (aba Aumentadas) se as odds das outras casas melhorarem']);
  // Limites podem mudar de casa para casa: com mais de um, diz de qual é.
  const capped = offer.filter((x) => x.maxStake != null);
  const sameCap = capped.length === offer.length && capped.every((x) => x.maxStake === p.maxStake && x.currency === p.currency && x.maxPayout === p.maxPayout);
  for (const x of sameCap ? [p] : capped) {
    const tenCap = x.maxStake === 1 && [1000, 2000].includes(Math.round(x.odds * 100));
    notes.push(['cap', `${sameCap ? 'Passa' : `${BOOK_LABEL[x.book] ?? x.book} passa`} até ${promoMoney(x, x.maxStake)}${x.maxPayout ? `, retorno máx. ${promoMoney(x, x.maxPayout)}` : ''}`,
      tenCap ? 'Aumentadas para 10,00 e 20,00 passam só R$ 1 (a casa mostra o limite apenas no bilhete).' : 'Aposta máxima informada pela própria promoção']);
  }
  const left = offer.filter((x) => x.betsLimit && x.betsUsed != null).map((x) => [x, `restam ${Math.max(0, x.betsLimit - x.betsUsed)} de ${x.betsLimit} apostas`]);
  const sameLeft = left.length === offer.length && left.every(([, t]) => t === left[0][1]);
  for (const [x, t] of sameLeft ? left.slice(0, 1) : left) {
    notes.push(['left', sameLeft ? t : `${BOOK_LABEL[x.book] ?? x.book}: ${t}`, 'Limite de apostas da promoção no site inteiro']);
  }
  // Quase toda oferta vence quando o jogo começa (o card já diz a hora): só avisa quando é diferente.
  if (!p.endsAt) notes.push(['', 'Validade não informada']);
  else if (!Number.isFinite(start) || Math.abs(p.endsAt - start) > 10 * 60_000) notes.push(['until', `Vale até ${fmtDay(p.endsAt)}`]);
  $('.po-notes', el).replaceChildren(...notes.map(([cls, text, title]) => {
    const t = document.createElement('span');
    t.className = cls;
    t.textContent = text;
    if (title) t.title = title;
    return t;
  }));

  const odds = offer.some((x) => fmtOdds(x.odds) !== fmtOdds(p.odds));
  $('.po-books', el).replaceChildren(...offer.map((x) => {
    const label = BOOKS[x.book]?.label ?? x.book;
    const a = document.createElement('a');
    a.className = 'po-book';
    a.href = x.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.dataset.promo = x.id;
    if (x.endsAt) a.dataset.endsAt = x.endsAt;
    a.classList.toggle('claimed', !!x.claimed);
    a.title = `Abrir na ${label}${x.claimed ? ' (você já usou esta)' : ''}`;
    const logo = document.createElement('span');
    logo.className = 'leg-logo';
    renderLegLogo(logo, x.book);
    const name = document.createElement('span');
    name.textContent = x.claimed ? `${label} · já usada` : label;
    a.append(logo, name);
    if (odds) {
      const o = document.createElement('b');
      o.textContent = fmtOdds(x.odds);
      a.append(o);
    }
    return a;
  }));
  return el;
}

/**
 * "Detalhes" abre num popup em vez de esticar o card. O popup é um <dialog> modal dentro do próprio
 * card: o conteúdo continua dentro do card (as atualizações ao vivo o encontram) e o <details> fica
 * aberto enquanto o popup está na tela (o histórico só é buscado para cards abertos).
 */
function openDetailPopup(details) {
  const card = details.closest('.card');
  if (!card) return;
  let dlg = card.querySelector(':scope > dialog.detail-pop');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'detail-pop';
    const box = document.createElement('div');
    box.className = 'detail-pop-box';
    const head = document.createElement('header');
    head.className = 'detail-pop-head';
    const title = document.createElement('div');
    title.className = 'detail-pop-title';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'detail-pop-close';
    close.setAttribute('aria-label', 'Fechar');
    close.innerHTML = `<i class="ui" style="--icon: ${uiIcon('circle-x')}"></i>`;
    head.append(title, close);
    const body = document.createElement('div');
    body.className = 'detail-pop-body';
    body.append(...[...details.children].filter((c) => c.tagName !== 'SUMMARY'));
    box.append(head, body);
    dlg.append(box);
    card.append(dlg);
    close.addEventListener('click', () => dlg.close());
    // Clique fora da caixa (no fundo escurecido) fecha.
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { details.open = false; });
  }
  const event = card.querySelector('.event')?.textContent ?? '';
  const pct = card.querySelector('.card-gain .gain-usd, .ev-pct')?.textContent ?? '';
  $('.detail-pop-title', dlg).innerHTML = '';
  const t = document.createElement('strong');
  t.textContent = event || 'Detalhes';
  const sub = document.createElement('span');
  sub.textContent = [card.querySelector('.sub')?.textContent, pct].filter(Boolean).join(' · ');
  $('.detail-pop-title', dlg).append(t, sub);
  if (!dlg.open) dlg.showModal();
}

/** Valor na moeda da promoção (Stake em dólar; casas brasileiras em reais). */
function promoMoney(p, v) {
  return p.currency === 'BRL' ? fmtBRL(v) : fmtMoney(v);
}

/** Atualiza a validade de um card de promoção; devolve false se a oferta já venceu. */
/** Contagem até o jogo; devolve true se alguma oferta do card venceu (a lista precisa ser refeita). */
function renderPromoTimes(el, now = Date.now()) {
  const start = Number(el.dataset.startsAt) || 0;
  const v = $('.promo-when', el);
  v.textContent = !start ? '' : start > now ? `começa em ${fmtLeft(start - now)}` : 'já começou';
  v.classList.toggle('ending', !!start && start - now < 15 * 60_000);
  for (const a of el.querySelectorAll('.po-book[data-ends-at]')) if (offerExpired(Number(a.dataset.endsAt), now)) return true;
  return false;
}

/** Casas com promoções, na ordem do filtro. */
const PROMO_BOOKS = ['stake', 'play99', 'br365', 'trunfo', 'velvetspin', 'betarobet', 'betou', 'fut365', 'chute', 'bingoemcasa', 'spartans', 'oddsturbo', 'pimba'].filter((b) => !HIDDEN_BOOKS.has(b));
function buildPromoBooks() {
  const box = $('#promo-book');
  const mk = (value, label, color, logo) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.value = value;
    b.setAttribute('aria-pressed', String(state.promoBook === value));
    b.style.setProperty('--b', color);
    b.title = label;
    if (logo) {
      const img = document.createElement('img');
      img.className = 'seg-logo';
      img.src = logo;
      img.alt = '';
      img.width = img.height = 20;
      img.loading = 'lazy';
      b.append(img);
    } else {
      const i = document.createElement('i');
      i.className = 'ui seg-logo';
      i.style.setProperty('--icon', 'url(/icons/ui/layers.svg)');
      b.append(i);
    }
    const name = document.createElement('span');
    name.className = 'seg-name';
    name.textContent = label;
    const count = document.createElement('b');
    count.className = 'seg-count';
    count.textContent = '0';
    b.append(name, count);
    return b;
  };
  box.replaceChildren(mk('all', 'Todas', '#79b8ff', null), ...PROMO_BOOKS.map((id) => mk(id, BOOKS[id].label, BOOKS[id].color, bookLogo(id))));
}

function bindPromoControls() {
  buildPromoBooks();
  for (const [id, key] of [['#promo-scope', 'promoScope'], ['#promo-book', 'promoBook'], ['#promo-kind', 'promoKind']]) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-value]');
      if (!b) return;
      state[key] = b.dataset.value;
      for (const x of $(id).querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
      renderPromos();
    });
  }
  const sort = $('#promo-sort');
  sort.value = state.promoSort;
  sort.addEventListener('change', () => {
    state.promoSort = sort.value;
    try { localStorage.setItem('promoSort', sort.value); } catch {}
    renderPromos();
  });
  const filters = $('#promo-filters-btn');
  filters.addEventListener('click', () => {
    const panel = $('#promo-filters');
    panel.hidden = !panel.hidden;
    filters.setAttribute('aria-expanded', String(!panel.hidden));
  });
  $('#promo-feed').addEventListener('click', (e) => {
    const card = e.target.closest('.promo-more')?.closest('.promo-card');
    if (!card) return;
    // Abre no lugar: refazer a lista trocaria os cards de coluna debaixo do dedo.
    const key = card.dataset.game;
    const open = !state.promoOpen.delete(key);
    if (open) state.promoOpen.add(key);
    const rows = [...card.querySelectorAll('.promo-offer')];
    rows.forEach((row, i) => { row.hidden = !open && i >= PROMO_VISIBLE; });
    const extra = rows.length - PROMO_VISIBLE;
    e.target.textContent = open ? 'Ver menos' : `Ver mais ${extra} ${extra === 1 ? 'oferta' : 'ofertas'}`;
    e.target.setAttribute('aria-expanded', String(open));
  });
  $('#promo-sure').addEventListener('change', (e) => {
    state.promoSureOnly = e.target.checked;
    renderPromos();
  });
  const min = $('#promo-min');
  min.value = state.promoMinBoost;
  min.addEventListener('input', () => {
    state.promoMinBoost = Math.max(0, Number(min.value) || 0);
    try { localStorage.setItem('promoMinBoost', String(state.promoMinBoost)); } catch {}
    renderPromos();
    updateEmpty();
  });
  $('#promo-search').addEventListener('input', (e) => {
    state.promoSearch = e.target.value;
    renderPromos();
  });
  bindTargets();
}

/** Painel "Alvos de Super Odd": criar/remover alvos e o filtro "só alvos". */
function bindTargets() {
  const btn = $('#promo-targets-btn');
  const panel = $('#promo-targets');
  const kind = $('#pt-kind');
  const value = $('#pt-value');
  const unit = $('#pt-unit');
  const bookSel = $('#pt-book');
  bookSel.add(new Option('Todas as casas', 'all'));
  for (const b of PROMO_BOOKS) bookSel.add(new Option(BOOKS[b].label, b));
  const save = () => {
    try { localStorage.setItem('superTargets', JSON.stringify(state.targets)); } catch {}
  };
  const syncKind = () => {
    unit.textContent = kind.value === 'mult' ? 'x' : '';
    value.placeholder = kind.value === 'mult' ? '2' : '1,50';
    value.title = kind.value === 'mult' ? 'Odd aumentada ÷ odd normal (2 = a odd dobrou)' : 'Odd final da promoção';
  };
  const renderRules = () => {
    const now = Date.now();
    const box = $('#pt-rules');
    if (!state.targets.length) {
      const p = document.createElement('p');
      p.className = 'pt-empty';
      p.textContent = 'Nenhum alvo ainda. Ex.: odd aumentada de exatamente 1,50, ou aumento de 2x (a odd dobrou).';
      box.replaceChildren(p);
    } else {
      box.replaceChildren(...state.targets.map((t) => {
        const n = state.promos.filter((p) => !offerExpired(p.endsAt, now) && targetHits(p).includes(t)).length;
        const chip = document.createElement('span');
        chip.className = 'pt-rule';
        if (t.book !== 'all') chip.style.setProperty('--b', BOOKS[t.book]?.color ?? '#8fd7ff');
        const txt = document.createElement('span');
        txt.textContent = `${t.kind === 'odd' ? 'Odd' : 'Aumento'} ${targetLabel(t).replace(/^\S+ /, '')} · ${t.book === 'all' ? 'todas as casas' : BOOKS[t.book]?.label ?? t.book}`;
        const count = document.createElement('b');
        count.textContent = n ? `${n} agora` : 'nenhuma agora';
        count.classList.toggle('zero', !n);
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'pt-x';
        x.title = 'Remover alvo';
        x.setAttribute('aria-label', 'Remover alvo');
        x.textContent = '×';
        x.addEventListener('click', () => {
          state.targets = state.targets.filter((r) => r !== t);
          save();
          refreshTargets();
        });
        chip.append(txt, count, x);
        return chip;
      }));
    }
  };
  const refreshTargets = () => {
    renderRules();
    updateTargetCount();
    if (state.tab === 'promo') renderPromos();
  };
  btn.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    btn.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) renderRules();
  });
  kind.addEventListener('change', syncKind);
  $('#pt-add').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Number(String(value.value).replace(',', '.'));
    if (!(v > 1)) {
      value.setCustomValidity('Use um valor maior que 1');
      value.reportValidity();
      return;
    }
    value.setCustomValidity('');
    const rule = { id: Date.now(), kind: kind.value, value: v, book: bookSel.value };
    if (state.targets.some((t) => t.kind === rule.kind && t.value === rule.value && t.book === rule.book)) return;
    state.targets.push(rule);
    save();
    // O que já bate o alvo novo não dispara agora: aparece no contador e no filtro.
    checkTargets(state.promos, true);
    value.value = '';
    refreshTargets();
  });
  value.addEventListener('input', () => value.setCustomValidity(''));
  const only = $('#pt-only');
  only.checked = state.targetOnly;
  only.addEventListener('change', () => {
    state.targetOnly = only.checked;
    try { localStorage.setItem('targetOnly', state.targetOnly ? '1' : '0'); } catch {}
    btn.classList.toggle('filtering', state.targetOnly);
    renderPromos();
    updateEmpty();
  });
  btn.classList.toggle('filtering', state.targetOnly);
  syncKind();
  updateTargetCount();
}
bindPromoControls();

/** Aba Aumentadas: marca o segmento ativo (padrão "Aumentadas") e o aviso de novos usuários. */
function syncBoostScope() {
  const box = $('#boost-scope');
  if (box) {
    for (const b of box.querySelectorAll('button[data-value]')) b.setAttribute('aria-pressed', String((b.dataset.value === 'new') === (state.boostScope === 'new')));
  }
  const note = $('#boost-new-note');
  if (note) note.hidden = !(state.tab === 'boost' && state.boostScope === 'new');
}

function bindBoostScope() {
  const box = $('#boost-scope');
  if (!box) return;
  box.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    const scope = btn.dataset.value === 'new' ? 'new' : 'all';
    if (scope === state.boostScope) return;
    state.boostScope = scope;
    syncBoostScope();
    refreshAll();
  });
  syncBoostScope();
}
bindBoostScope();

// ------------------------------------------------------------------ alertas

function alertUser(opp) {
  const tab = isBoostOpp(opp) ? 'boost' : isLiveOpp(opp) ? 'live' : 'arb';
  notify(tab, {
    title: opp.eventName,
    body: opp.legs.map((l) => `${BOOK_LABEL[l.book]}: ${l.selection} @ ${l.odds.toFixed(2)}`).join('\n'),
    value: opp.profitPct,
    tag: opp.id,
    game: opp.game,
    boostScope: isNewUserBoost(opp) ? 'new' : 'all',
    open: () => state.opps.get(opp.id)?.el,
  });
}

/** A casa está marcada no filtro Casas (a aumentada conta como a própria casa). */
const alertOn = (book) => !state.alertBooks || state.alertBooks.has(book.replace(/_boost$/, ''));
/** Filtro Casas: todas as pernas (e a casa da aumentada) entre as marcadas. */
function oppInBooks(opp) {
  return opp.legs.every((l) => alertOn(l.book)) && (!opp.boost || alertOn(opp.boost.book));
}
/** Só alerta o que o filtro Casas deixa aparecer. */
const oppAlertable = oppInBooks;

const baseBook = (book) => book.replace(/_boost$/, '');
/**
 * Casa fixa: sem ela, as variantes "casa fixa" do servidor (pinnedBook) ficam escondidas; com ela,
 * só aparecem operações com uma perna na casa (as normais e a variante dela).
 */
function focusOk(opp) {
  if (!state.focusBook) return !opp.pinnedBook;
  if (opp.pinnedBook && opp.pinnedBook !== state.focusBook) return false;
  return opp.legs.some((l) => baseBook(l.book) === state.focusBook);
}

function bindFocusBook() {
  const sel = $('#focus-book');
  for (const b of ALERT_BOOK_IDS) sel.add(new Option(BOOKS[b].label, b));
  if (state.focusBook && !ALERT_BOOK_IDS.includes(state.focusBook)) state.focusBook = '';
  sel.value = state.focusBook;
  sel.addEventListener('change', () => {
    state.focusBook = sel.value;
    try { localStorage.setItem('focusBook', state.focusBook); } catch {}
    refreshAll();
  });
}

function alertPromo(p) {
  notify('promo', {
    title: `${BOOK_LABEL[p.book] ?? p.book}: nova ${p.kind === 'special' ? 'promoção' : 'aumentada'}`,
    body: `${p.eventName}\n${p.selection} @ ${p.baseOdds ? `${fmtOdds(p.baseOdds)} → ` : ''}${fmtOdds(p.odds)}`,
    // Super Odd sem odd normal não tem % de aumento: passa por qualquer mínimo.
    value: p.boostPct ?? null,
    tag: `promo:${p.id}`,
    promoScope: isWelcomePromo(p) ? 'welcome' : 'all',
  });
}

/** Casas que aparecem na escolha de alertas. */
const ALERT_BOOK_IDS = Object.keys(BOOKS).filter((b) => b !== 'simulator' && !b.endsWith('_boost') && !HIDDEN_BOOKS.has(b));
function bindAlertBooks() {
  const box = $('#alert-books');
  const save = () => {
    if (state.alertBooks && state.alertBooks.size === ALERT_BOOK_IDS.length) state.alertBooks = null;
    if (state.alertBooks) localStorage.setItem('alertBooks', JSON.stringify([...state.alertBooks]));
    else localStorage.removeItem('alertBooks');
    $('#books-count').textContent = state.alertBooks ? `${state.alertBooks.size} de ${ALERT_BOOK_IDS.length}` : 'Todas';
    refreshAll();
  };
  const render = () => {
    box.replaceChildren(
      ...ALERT_BOOK_IDS.map((b) => {
        const label = document.createElement('label');
        label.className = 'check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = alertOn(b);
        input.addEventListener('change', () => {
          state.alertBooks ??= new Set(ALERT_BOOK_IDS);
          if (input.checked) state.alertBooks.add(b);
          else state.alertBooks.delete(b);
          save();
        });
        const dot = document.createElement('i');
        dot.className = 'book-dot';
        dot.style.background = BOOKS[b].color;
        label.append(input, dot, BOOKS[b].label);
        return label;
      }),
    );
  };
  $('#alert-books-all').addEventListener('click', () => {
    state.alertBooks = null;
    save();
    render();
  });
  $('#alert-books-none').addEventListener('click', () => {
    state.alertBooks = new Set();
    save();
    render();
  });
  render();
  $('#books-count').textContent = state.alertBooks ? `${state.alertBooks.size} de ${ALERT_BOOK_IDS.length}` : 'Todas';
}

/** Filtro Sure perdendo: liga/desliga e mostra o campo de perda máxima. */
function bindLossMode() {
  const box = $('#loss-mode');
  const show = () => $('.market-panel').classList.toggle('loss-on', state.lossMode);
  box.checked = state.lossMode;
  show();
  box.addEventListener('change', () => {
    state.lossMode = box.checked;
    localStorage.setItem('lossMode', state.lossMode ? '1' : '0');
    show();
    refreshAll();
  });
}

/** O servidor só calcula perdas até MAX_LOSS_PCT: o campo não passa disso. */
function setServerMaxLoss(v) {
  if (typeof v !== 'number') return;
  state.serverMaxLoss = v;
  const box = $('#loss-mode');
  const input = $('#max-loss');
  box.disabled = v <= 0;
  box.closest('label').title = v <= 0
    ? 'Desligado no servidor (MAX_LOSS_PCT=0)'
    : `Mostra também operações que perdem até o % escolhido (o servidor calcula até ${pct(-v, 1)})`;
  input.max = String(v);
  if (v > 0 && state.maxLoss > v) {
    state.maxLoss = v;
    input.value = v;
    refreshAll();
  }
}

// ------------------------------------------------------------------ alertas por aba

/** Aparência e unidade do mínimo de cada aba com alerta. */
const NOTIFY_TABS = {
  arb: { label: 'Arbitragem', icon: 'scale', color: '#79b8ff', min: 'Lucro' },
  live: { label: 'Ao vivo', icon: 'radio', color: '#ff8f9b', min: 'Lucro' },
  boost: { label: 'Aumentadas', icon: 'zap', color: '#ffd17a', min: 'Lucro' },
  promo: { label: 'Promoções', icon: 'percent', color: '#c59bff', min: 'Aumento' },
  ev: { label: 'Valor (EV+)', icon: 'sparkles', color: '#70ddb4', min: 'EV' },
  // Alvos de Super Odd (painel Alvos nas Promoções): o valor está no próprio alvo, sem mínimo aqui.
  target: { label: 'Alvo de Super Odd', icon: 'target', color: '#8fd7ff', min: null, tab: 'promo' },
};
const SOUND_LABEL = { chime: 'Sino', beep: 'Bipe', cash: 'Moedas', alarm: 'Sirene', soft: 'Suave', ping: 'Gota', fanfare: 'Fanfarra', none: 'Mudo' };

function readNotify() {
  // Toques diferentes por padrão: dá para saber a aba só de ouvir.
  const def = {
    arb: { sound: 'chime' },
    live: { sound: 'alarm' },
    boost: { sound: 'cash' },
    promo: { sound: 'soft', on: localStorage.getItem('alertPromos') !== '0' },
    ev: { sound: 'ping' },
    target: { sound: 'fanfare' },
  };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('notifyCfg') || '{}') || {}; } catch {}
  const out = {};
  for (const [k, d] of Object.entries(def)) out[k] = { on: true, toast: true, desktop: true, min: 0, ...d, ...(saved[k] ?? {}) };
  return out;
}
const saveNotify = () => {
  try { localStorage.setItem('notifyCfg', JSON.stringify(state.notify)); } catch {}
};

let audioCtx;
/** Notas de cada toque: [início s, frequência Hz, duração s, forma de onda, volume relativo]. */
const SOUND_FX = {
  beep: [[0, 880, 0.25, 'sine', 1]],
  chime: [[0, 880, 0.45, 'sine', 1], [0.13, 1318.5, 0.6, 'sine', 0.8]],
  cash: [[0, 1568, 0.09, 'square', 0.35], [0.09, 2093, 0.3, 'square', 0.35], [0.2, 2637, 0.35, 'sine', 0.5]],
  alarm: [[0, 988, 0.13, 'sawtooth', 0.45], [0.16, 740, 0.13, 'sawtooth', 0.45], [0.32, 988, 0.13, 'sawtooth', 0.45], [0.48, 740, 0.13, 'sawtooth', 0.45]],
  soft: [[0, 523.3, 0.5, 'triangle', 1], [0.16, 659.3, 0.6, 'triangle', 0.9]],
  ping: [[0, 1760, 0.18, 'sine', 0.9], [0.05, 2637, 0.3, 'sine', 0.4]],
  fanfare: [[0, 523.3, 0.14, 'square', 0.35], [0.12, 659.3, 0.14, 'square', 0.35], [0.24, 784, 0.14, 'square', 0.35], [0.36, 1046.5, 0.5, 'triangle', 0.9], [0.36, 1318.5, 0.5, 'sine', 0.4]],
};
function playSound(name) {
  const notes = SOUND_FX[name];
  if (!notes || state.volume <= 0) return;
  audioCtx ??= new AudioContext();
  const t0 = audioCtx.currentTime + 0.01;
  for (const [at, freq, dur, type, vol] of notes) {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    const peak = 0.22 * state.volume * vol;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + dur + 0.02);
  }
}

/** Alertas que chegaram com o painel em segundo plano (vão para o título da página). */
let unseen = 0;
const baseTitle = document.title;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    unseen = 0;
    document.title = baseTitle;
  }
});

function clearTabAlert(tab) {
  for (const b of document.querySelectorAll(`.tab[data-tab="${tab}"]`)) b.classList.remove('has-alert');
}

/**
 * Dispara o alerta de uma aba conforme a configuração dela: toque, aviso na tela (painel aberto),
 * notificação do sistema (painel em segundo plano) e ponto pulsando na aba.
 * `value` em %; null passa por qualquer mínimo.
 */
function notify(kind, { title, body, value = null, badge, tag, game, open, boostScope = null, promoScope = null }, force = false) {
  const cfg = state.notify[kind];
  const meta = NOTIFY_TABS[kind];
  if (!cfg || (!force && (!cfg.on || (meta.min && value != null && value < cfg.min - 1e-9)))) return;
  if (state.sound && cfg.sound !== 'none') playSound(cfg.sound);
  // Tipo de alerta sem aba própria (ex.: alvo de Super Odd) abre a aba dele.
  const tab = meta.tab ?? kind;
  const go = () => goToAlert(tab, game, open, boostScope, promoScope);
  if (document.hidden) {
    unseen++;
    document.title = `(${unseen}) ${baseTitle}`;
    if (cfg.desktop && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(`${meta.label}${badge ? ` · ${badge}` : value != null ? ` · ${pct(value, 2)}` : ''}`, { body: `${title}\n${body}`, tag, icon: '/hero-sures-112.png' });
      n.onclick = () => {
        window.focus();
        go();
        n.close();
      };
    }
  } else if (cfg.toast) showToast(kind, { title, body, value, badge, go });
  if (state.tab !== tab) for (const b of document.querySelectorAll(`.tab[data-tab="${tab}"]`)) b.classList.add('has-alert');
}

/** Abre a aba do alerta (e a categoria certa) e destaca o card, se ele ainda existir. */
function goToAlert(tab, game, open, boostScope = null, promoScope = null) {
  if (tab === 'promo' && promoScope && promoScope !== state.promoScope) {
    state.promoScope = promoScope;
    if (state.tab === tab) renderPromos();
  }
  if (tab === 'boost' && boostScope && boostScope !== state.boostScope) {
    state.boostScope = boostScope;
    syncBoostScope();
    if (state.tab === tab) refreshAll();
  }
  if (game && tab !== 'boost' && tab !== 'promo' && isSport(game) !== (state.universe === 'sports')) {
    state.universe = isSport(game) ? 'sports' : 'esports';
    localStorage.setItem('universe', state.universe);
  }
  if (state.tab !== tab) setTab(tab);
  else clearTabAlert(tab);
  setTimeout(() => {
    const el = open?.();
    if (!el || el.hidden || !el.isConnected) return window.scrollTo({ top: 0, behavior: 'smooth' });
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('alert-flash');
    void el.offsetWidth;
    el.classList.add('alert-flash');
  }, 120);
}

const TOAST_MS = 9000;
const TOAST_MAX = 4;
function showToast(kind, { title, body, value, badge, go }) {
  const meta = typeof kind === 'object' ? kind : NOTIFY_TABS[kind];
  const box = $('#toasts');
  if (!box) return;
  const t = document.createElement('div');
  t.className = 'toast';
  t.style.setProperty('--tc', meta.color);
  t.style.setProperty('--life', `${TOAST_MS}ms`);
  t.setAttribute('role', 'status');
  t.innerHTML = `<span class="toast-ico"><i class="ui" style="--icon: url(/icons/ui/${meta.icon}.svg)"></i></span>
    <div class="toast-main"><div class="toast-head"><span class="toast-tab"></span><b class="toast-val"></b></div>
    <strong class="toast-title"></strong><small class="toast-body"></small></div>
    <button type="button" class="toast-x" aria-label="Fechar">×</button><span class="toast-bar"></span>`;
  $('.toast-tab', t).textContent = meta.label;
  $('.toast-val', t).textContent = badge ?? (value != null ? pct(value, 2) : 'nova');
  t.classList.toggle('toast-target', kind === 'target');
  $('.toast-title', t).textContent = title;
  $('.toast-body', t).textContent = body;
  let timer;
  let left = TOAST_MS;
  let started = Date.now();
  const close = () => {
    clearTimeout(timer);
    t.classList.add('out');
    setTimeout(() => t.remove(), 220);
  };
  const run = () => {
    started = Date.now();
    timer = setTimeout(close, left);
  };
  t.addEventListener('mouseenter', () => {
    clearTimeout(timer);
    left -= Date.now() - started;
    t.classList.add('paused');
  });
  t.addEventListener('mouseleave', () => {
    t.classList.remove('paused');
    run();
  });
  t.addEventListener('click', (e) => {
    if (!e.target.closest('.toast-x')) go();
    close();
  });
  box.prepend(t);
  while (box.children.length > TOAST_MAX) box.lastElementChild.remove();
  run();
}

/** Monta o painel de alertas: um cartão por aba com interruptor, toque, canais e mínimo. */
function bindNotify() {
  const box = $('#notify-tabs');
  const sounds = Object.entries(SOUND_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  for (const [k, meta] of Object.entries(NOTIFY_TABS)) {
    const cfg = state.notify[k];
    const card = document.createElement('div');
    card.className = 'ntab';
    card.dataset.k = k;
    card.style.setProperty('--tc', meta.color);
    card.innerHTML = `<div class="ntab-head">
        <span class="ntab-ico"><i class="ui" style="--icon: url(/icons/ui/${meta.icon}.svg)"></i></span>
        <span class="ntab-name">${meta.label}</span>
        <label class="switch" title="Alertar nesta aba"><input type="checkbox" data-f="on" /><span class="switch-track"></span></label>
      </div>
      <div class="ntab-opts">
        <span class="ntab-sound"><select data-f="sound" aria-label="Toque de ${meta.label}">${sounds}</select><button type="button" class="ntab-play" title="Ouvir"><i class="ui" style="--icon: url(/icons/ui/volume-2.svg)"></i></button></span>
        <button type="button" class="ntab-chip" data-f="toast" title="Aviso no painel aberto">Tela</button>
        <button type="button" class="ntab-chip" data-f="desktop" title="Notificação do sistema com o painel em segundo plano">Desktop</button>
        ${meta.min ? `<label class="ntab-min" title="${meta.min} mínimo para alertar">${meta.min} ≥ <input type="number" data-f="min" min="0" step="0.5" inputmode="decimal" />%</label>` : '<span class="ntab-min ntab-note">Valor nos Alvos (Promoções)</span>'}
      </div>`;
    const sync = () => {
      card.classList.toggle('off', !cfg.on);
      $('[data-f=on]', card).checked = cfg.on;
      $('[data-f=sound]', card).value = cfg.sound;
      for (const f of ['toast', 'desktop']) $(`[data-f=${f}]`, card).setAttribute('aria-pressed', String(!!cfg[f]));
      const minInput = $('[data-f=min]', card);
      if (minInput) minInput.value = cfg.min;
    };
    card.addEventListener('change', (e) => {
      const f = e.target.dataset.f;
      if (f === 'on') cfg.on = e.target.checked;
      else if (f === 'sound') {
        cfg.sound = e.target.value;
        playSound(cfg.sound);
      } else if (f === 'min') cfg.min = Math.max(0, Number(String(e.target.value).replace(',', '.')) || 0);
      saveNotify();
      sync();
    });
    card.addEventListener('click', (e) => {
      const chip = e.target.closest('.ntab-chip');
      if (chip) {
        cfg[chip.dataset.f] = !cfg[chip.dataset.f];
        saveNotify();
        sync();
      } else if (e.target.closest('.ntab-play')) playSound(cfg.sound);
    });
    sync();
    box.append(card);
  }
  const vol = $('#notify-volume');
  vol.value = Math.round(state.volume * 100);
  vol.addEventListener('change', () => {
    state.volume = Number(vol.value) / 100;
    localStorage.setItem('notifyVolume', vol.value);
    playSound('beep');
  });
  $('#notify-test').addEventListener('click', () => {
    const tabs = Object.keys(NOTIFY_TABS).filter((k) => state.notify[k].on);
    tabs.forEach((k, i) =>
      setTimeout(
        () => notify(k, k === 'target'
          ? { title: 'Casa A: Time 1 vs Time 2', body: 'Time 1 @ 1,20 → 1,50\nAlvo: odd 1,50', badge: '1,50 · 1,25x' }
          : { title: `Exemplo de alerta · ${NOTIFY_TABS[k].label}`, body: 'Casa A: Time 1 @ 2,10\nCasa B: Time 2 @ 2,05', value: k === 'promo' ? 25 : 2.4 }, true),
        i * 900,
      ),
    );
  });
}

// ------------------------------------------------------------------ controles

// ------------------------------------------------------------------ par errado e limites

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return data;
}

async function blockPair(a, b, label, btn) {
  if (!confirm(`Marcar como par errado?\n\n${label}\n\nO bot deixa de parear esses dois eventos (dá para desfazer no Histórico).`)) return;
  if (btn) btn.disabled = true;
  try {
    await postJson('/api/block', { a, b, label });
  } catch (err) {
    alert(`Não deu para bloquear: ${err.message ?? err}`);
    if (btn) btn.disabled = false;
  }
}

function renderBlocked(items) {
  state.blocked = items;
  $('#blocked-box').hidden = !items.length;
  $('#blocked-table').replaceChildren(
    ...[...items]
      .sort((x, y) => y.blockedAt - x.blockedAt)
      .map((p) => {
        const tr = document.createElement('tr');
        const label = document.createElement('td');
        label.textContent = p.label;
        const when = document.createElement('td');
        when.className = 'num muted';
        when.textContent = fmtWhen(p.blockedAt);
        const act = document.createElement('td');
        act.className = 'num';
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.textContent = 'Desfazer';
        undo.addEventListener('click', async () => {
          undo.disabled = true;
          try {
            await postJson('/api/unblock', { a: p.a, b: p.b });
          } catch (err) {
            alert(`Não deu para desfazer: ${err.message ?? err}`);
            undo.disabled = false;
          }
        });
        act.append(undo);
        tr.append(label, when, act);
        return tr;
      }),
  );
}

function renderCaps() {
  const books = Object.keys(BOOKS).filter((b) => b !== 'simulator' && !b.endsWith('_boost'));
  const count = () => {
    const n = Object.keys(state.bookCaps).length;
    $('#caps-count').textContent = n ? `${n} ${n === 1 ? 'casa' : 'casas'}` : 'Sem limite';
  };
  $('#caps-grid').replaceChildren(
    ...books.flatMap((book) => {
      const label = document.createElement('label');
      label.textContent = BOOK_CURRENCY[book] === 'BRL' ? `${BOOK_LABEL[book]} (R$)` : BOOK_LABEL[book];
      label.htmlFor = `cap-${book}`;
      const input = document.createElement('input');
      input.type = 'number';
      input.id = `cap-${book}`;
      input.min = '0';
      input.step = '10';
      input.placeholder = 'sem limite';
      input.value = state.bookCaps[book] ?? '';
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (v > 0) state.bookCaps[book] = v;
        else delete state.bookCaps[book];
        localStorage.setItem('bookCaps', JSON.stringify(state.bookCaps));
        count();
        refreshAll();
      });
      return [label, input];
    }),
  );
  count();
}

function initControls() {
  renderCaps();
  const picker = $('#sport-picker');
  // Modalidade e Limite por casa são popovers: fecham ao clicar fora.
  document.addEventListener('click', (e) => {
    for (const pop of [picker, $('#caps'), $('#books-filter')]) if (pop.open && !pop.contains(e.target)) pop.open = false;
  });
  const moreFilters = $('#more-filters');
  const showMore = (on) => {
    $('.market-panel').classList.toggle('show-more', on);
    moreFilters.setAttribute('aria-expanded', String(on));
    $('.mf-desk', moreFilters).textContent = on ? 'Menos' : 'Mais';
    $('.mf-mob', moreFilters).textContent = on ? 'Fechar filtros' : 'Filtros';
    localStorage.setItem('moreFilters', on ? '1' : '0');
  };
  showMore(localStorage.getItem('moreFilters') === '1');
  moreFilters.addEventListener('click', () => showMore(moreFilters.getAttribute('aria-expanded') !== 'true'));
  // "Detalhes" de card: abre direto no popup. Sem isso o <details> abre primeiro (um quadro com o
  // conteúdo dentro do card, que estica e pisca) e só depois o conteúdo vai para o popup.
  document.addEventListener('click', e => {
    const summary = e.target.closest?.('.card .card-detail > summary');
    if (!summary) return;
    e.preventDefault();
    const details = summary.parentElement;
    openDetailPopup(details);
    details.open = true;
    scheduleHistory(0);
  }, true);
  const matchSearch = $('#match-search');
  matchSearch.addEventListener('input', () => {
    state.search = searchable(matchSearch.value).trim().split(/\s+/).filter(Boolean);
    refreshAll();
  });
  for (const fields of Object.values(FILTER_FIELDS)) {
    for (const [key, [id, initial]] of Object.entries(fields)) {
      const control = document.getElementById(id);
      const checkbox = typeof initial === 'boolean';
      if (checkbox) control.checked = state[key];
      else control.value = state[key];
      control.addEventListener(checkbox ? 'change' : 'input', () => {
        state[key] = checkbox ? control.checked : Math.max(0, Number(control.value) || 0);
        if (!checkbox) localStorage.setItem(key, String(state[key]));
        refreshAll();
      });
    }
  }
  for (const button of document.querySelectorAll('.reset-filters')) {
    button.addEventListener('click', () => {
      for (const [key, [id, initial]] of Object.entries(FILTER_FIELDS[view()])) {
        state[key] = initial;
        const control = document.getElementById(id);
        if (typeof initial === 'boolean') control.checked = initial;
        else {
          control.value = initial;
          localStorage.removeItem(key);
        }
      }
      state.search = [];
      state.game = 'all';
      matchSearch.value = '';
      matchSearch.focus();
      refreshAll();
    });
  }
  const bankroll = $('#bankroll');
  bankroll.value = state.bankroll;
  bankroll.addEventListener('input', () => {
    state.bankroll = Number(bankroll.value) || 0;
    localStorage.setItem('bankroll', String(state.bankroll));
    refreshAll();
  });

  $('#game-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.game = chip.dataset.game === state.game ? 'all' : chip.dataset.game;
    renderChips();
    picker.open = false;
    picker.querySelector('summary').focus({ preventScroll: true });
    refreshAll();
  });
  renderChips();
  const moreTabs = $('#tabs-more');
  const moreBtn = $('#tab-more');
  const showMoreTabs = (on) => {
    moreTabs.hidden = !on;
    moreBtn.setAttribute('aria-expanded', String(on));
  };
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    showMoreTabs(moreTabs.hidden);
    if (!moreTabs.hidden) $('.tab', moreTabs).focus();
  });
  document.addEventListener('click', (e) => {
    if (!moreTabs.hidden && !moreTabs.contains(e.target)) showMoreTabs(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !moreTabs.hidden) {
      showMoreTabs(false);
      moreBtn.focus();
    }
  });
  // Altura real da barra de abas do celular: o fim da lista e os avisos ficam acima dela.
  new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty('--tabbar-h', `${Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.offsetHeight)}px`);
  }).observe($('#tabs'));
  for (const container of [$('#tabs'), $('#tab-rail')]) {
    container?.addEventListener('click', (e) => {
      const tab = e.target.closest('.tab[data-tab]');
      if (tab) showMoreTabs(false);
      if (tab && tab.dataset.tab !== state.tab) {
        setTab(tab.dataset.tab);
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    });
  }
  $('#universe').addEventListener('click', (e) => {
    const uni = e.target.closest('.uni');
    if (!uni || uni.dataset.universe === state.universe) return;
    state.universe = uni.dataset.universe;
    localStorage.setItem('universe', state.universe);
    setTab(state.tab === 'hist' ? 'arb' : state.tab);
  });
  for (const more of document.querySelectorAll('.more')) {
    more.addEventListener('click', () => {
      state.limit[more.dataset.kind] += PAGE;
      scheduleSort();
    });
  }
  $('#hist-period').value = localStorage.getItem('hist-period') ?? '24';
  $('#hist-period').addEventListener('change', (e) => {
    localStorage.setItem('hist-period', e.target.value);
    loadReport();
  });
  $('#clear-db').addEventListener('click', async () => {
    if (!confirm('Apagar todas as arbitragens que você marcou? Isso não tem volta.')) return;
    const btn = $('#clear-db');
    btn.disabled = true;
    try {
      const res = await fetch('/api/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      clearLocalTaken();
    } catch (err) {
      alert(`Não deu para limpar: ${err.message ?? err}`);
    } finally {
      btn.disabled = false;
    }
  });
  $('#health-btn').addEventListener('click', () => {
    const panel = $('#health-panel');
    panel.hidden = !panel.hidden;
    $('#health-btn').setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' });
  });
  $('#sort').addEventListener('change', (e) => {
    const kind = view();
    if (!SORTS[kind]) return;
    state.sort[kind] = e.target.value;
    localStorage.setItem(`sort-${kind}`, e.target.value);
    scheduleSort();
  });
  initCalc();
  setTab(state.tab);

  const compact = $('#compact');
  compact.checked = localStorage.getItem('compact') === '1';
  applyCompact();
  compact.addEventListener('change', () => {
    applyCompact();
    localStorage.setItem('compact', compact.checked ? '1' : '0');
    if (!compact.checked) scheduleHistory();
  });

  const sound = $('#sound');
  sound.checked = state.sound;
  sound.addEventListener('change', () => {
    state.sound = sound.checked;
    localStorage.setItem('sound', state.sound ? '1' : '0');
    if (state.sound) playSound(state.notify.arb.sound);
  });
  bindNotify();

  bindAlertBooks();
  bindLossMode();
  bindFocusBook();
  paintFilters();
  const notifyBtn = $('#notify-btn');
  if (!('Notification' in window)) notifyBtn.hidden = true;
  else if (Notification.permission === 'granted') $('span', notifyBtn).textContent = 'Notificações ativas';
  notifyBtn.addEventListener('click', async () => {
    const perm = await Notification.requestPermission();
    $('span', notifyBtn).textContent = perm === 'granted' ? 'Notificações ativas' : 'Notificações bloqueadas';
  });

  document.addEventListener('visibilitychange', () => {
    if (state.tab === 'hist') loadReport();
    else if (!document.hidden) scheduleHistory(0);
  });

  setInterval(() => {
    if (document.hidden || state.tab === 'hist') return;
    const now = Date.now();
    // Só os cards na tela: fora da página ou de outra aba ficam como estão.
    const onScreen = (e) => e.el && e.visible && !e.beyond && !e.dirty;
    // Jogo que começou agora passa de "Pré-jogo" para "Ao vivo".
    let started = false;
    for (const entry of state.opps.values()) {
      if (entry.live === false && isLiveOpp(entry.opp, now)) {
        applyFilter(entry);
        started = true;
      }
    }
    if (started) {
      updateEmpty();
      scheduleSort();
    }
    for (const entry of state.opps.values()) {
      if (!onScreen(entry)) continue;
      $('.age-text', entry.el).textContent = `há ${fmtAge(now - entry.opp.firstSeen)}`;
      renderLegAges(entry, now);
    }
    // Promoções: contagem regressiva; ao vencer, a oferta sai da lista.
    if (state.tab === 'promo') {
      let expired = false;
      for (const el of document.querySelectorAll('#promo-feed .promo-card')) expired = renderPromoTimes(el, now) || expired;
      if (expired) renderPromos();
    }
    // Aumentadas: a que venceu some na hora (o servidor confirma em seguida).
    let expired = false;
    for (const entry of state.opps.values()) {
      if (entry.ok && offerExpired(entry.opp.boost?.endsAt, now)) {
        applyFilter(entry);
        expired = true;
      }
    }
    if (expired) {
      updateEmpty();
      scheduleSort();
    }
    for (const entry of state.ev.values()) {
      if (!onScreen(entry)) continue;
      $('.age-text', entry.el).textContent = `há ${fmtAge(now - entry.bet.firstSeen)}`;
      tickFrozenWarning(entry, now);
      renderEvAges(entry, now);
    }
  }, 1000);
}

initControls();
connect();
