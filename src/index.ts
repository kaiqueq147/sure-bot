import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { HealthMonitor } from './core/Health.js';
import { FxRates } from './core/fx.js';
import { OddsHistory } from './core/OddsHistory.js';
import { Persistence, type BlockedPair } from './core/Persistence.js';
import { hotEvents } from './core/hotEvents.js';
import { OddsStore } from './core/OddsStore.js';
import { createLogger } from './core/logger.js';
import { ArbitrageEngine } from './engine/ArbitrageEngine.js';
import { BoostEngine } from './engine/BoostEngine.js';
import { ThreeWayEngine } from './engine/ThreeWayEngine.js';
import { ValueScanner } from './engine/ValueScanner.js';
import { pairKey, setPairBlocklist, type MatchPair } from './matching/matcher.js';
import { PairJudge } from './matching/pairJudge.js';
import { LlmClient } from './core/llm.js';
import { isAnchor } from './engine/ArbitrageEngine.js';
import { startServer, type ClientState } from './server.js';
import { baseBook, booksHidden, evCounts, evDeltaFor, evFilter, evHidden, evView, isLegacy, lossOf, oppHidden, wantsOpp } from './panel.js';
import { AuthService } from './auth/AuthService.js';
import { BetbySource } from './sources/betby.js';
import { AltenarSource } from './sources/altenar.js';
import { CloudbetSource } from './sources/cloudbet.js';
import { GolazoSource } from './sources/golazo.js';
import { PolymarketSource } from './sources/polymarket.js';
import { SimulatorSource } from './sources/simulator.js';
import { SpartansSource } from './sources/spartans.js';
import { StakeSportsbookSource } from './sources/stakeSportsbook.js';
import { StakeSource } from './sources/stake.js';
import { StakeHttpTransport } from './sources/stakeHttp.js';
import { HttpClient } from './sources/impit.js';
import { StakeBoostSource, type BoostOffer } from './sources/stakeBoosts.js';
import { Play99BoostSource } from './sources/play99Boosts.js';
import { BetbyBoostSource } from './sources/betbyBoosts.js';
import { Fut365BoostSource } from './sources/fut365Boosts.js';
import { UnavailableSource } from './sources/unavailable.js';
import { ChuteSource } from './sources/chute.js';
import { OddsTurboSource } from './sources/oddsturbo.js';
import { ThunderpickSource } from './sources/thunderpick.js';
import type { BookId, Opportunity, PromoListing, Source, ValueBet } from './types.js';
import { bookName } from './core/books.js';
import { BillingService } from './billing/BillingService.js';

const log = createLogger('main');
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const store = new OddsStore();
/** Cliente HTTP com fingerprint de navegador para as casas atrás de Cloudflare/Kasada. */
const httpClient = (label: string) =>
  new HttpClient({ browser: config.http.browser, proxyUrl: config.http.proxyUrl, minGapMs: config.http.gapMs }, label);
store.setTtl('thunderpick', config.thunderpick.staleMs);
store.setTtl('cloudbet', config.cloudbet.staleMs);
store.setTtl('stake', config.stake.staleMs);
store.setTtl('golazo', config.golazo.staleMs);
store.setTtl('chute', config.chute.staleMs);
store.setTtl('oddsturbo', config.oddsturbo.staleMs);
store.setTtl('spartans', config.spartans.staleMs);
store.setLiveMaxAge(config.engine.liveMaxAgeMs, ['polymarket']);

const sources: Source[] = [];
const books: BookId[] = [];
if (config.simulator) {
  log.warn('modo SIMULADOR ativo: odds sintéticas, nenhuma casa real é consultada');
  sources.push(new SimulatorSource(store));
  books.push('polymarket', 'thunderpick', 'duel');
} else {
  if (config.polymarket.enabled) {
    sources.push(new PolymarketSource(store, config.polymarket));
    books.push('polymarket');
  }
  if (config.thunderpick.enabled) {
    sources.push(new ThunderpickSource(store, { ...config.thunderpick, http: config.thunderpick.mode === 'http' ? httpClient('thunderpick') : undefined }));
    books.push('thunderpick');
  }
  if (config.duel.enabled) {
    sources.push(new BetbySource(store, config.duel));
    books.push('duel');
  }
  if (config.bingoemcasa.enabled) {
    // Múltiplas do dia do widget da Betby (públicas) na aba de promoções.
    sources.push(new BetbySource(store, { ...config.bingoemcasa, onPromos: (list) => setPromos('bingoemcasa', list) }));
    books.push('bingoemcasa');
  }
  if (config.altenar.enabled) {
    // Uma casa para todos os sites da Altenar (BR365, Trunfo, 99play, Velvet Spin, Betarobet): mesmas odds.
    const http = new HttpClient({ browser: config.http.browser, proxyUrl: config.http.proxyUrl, minGapMs: config.altenar.gapMs }, 'altenar');
    sources.push(new AltenarSource(store, { ...config.altenar, http }));
    books.push('altenar');
  }
  if (config.spartans.enabled) {
    sources.push(new SpartansSource(store, { ...config.spartans, browser: config.http.browser }));
    books.push('spartans');
  }
  if (config.cloudbet.enabled) {
    sources.push(new CloudbetSource(store, config.cloudbet));
    books.push('cloudbet');
  }
  if (config.stake.enabled) {
    const feed = config.stake.feed;
    if (feed === 'sportsbook' && !config.stake.sportsbookKey) {
      sources.push(new UnavailableSource('stake', 'feed sportsbook: defina SPORTSBOOK_API_KEY com a chave fornecida pela Stake'));
    } else if (feed === 'sportsbook') {
      sources.push(new StakeSportsbookSource(store, config.stake));
      books.push('stake');
    } else if (feed === 'http') {
      // HTTP puro imitando navegador (impit): passa pelo anti-bot sem abrir navegador.
      const transport = new StakeHttpTransport({
        url: config.stake.apiUrl,
        lang: config.stake.lang,
        browser: config.http.browser,
        minGapMs: config.http.gapMs,
        proxyUrl: config.http.proxyUrl,
        headers: config.stake.accessToken ? { 'x-access-token': config.stake.accessToken } : undefined,
      });
      sources.push(new StakeSource(store, { ...config.stake, transport }));
      books.push('stake');
    } else {
      // graphql: fetch direto (precisa de STAKE_ACCESS_TOKEN de uma sessão válida).
      sources.push(new StakeSource(store, { ...config.stake, transport: undefined }));
      books.push('stake');
    }
  }
  if (config.golazo.enabled) {
    sources.push(new GolazoSource(store, config.golazo));
    books.push('golazo');
  }
}
/** Chute da Sorte: odds no motor de sure; as Super Odds entram mais abaixo (com o motor de aumentadas). */
const chute = !config.simulator && config.chute.enabled ? new ChuteSource(store, { ...config.chute, boosts: true }) : null;
if (chute) {
  sources.push(chute);
  books.push('chute');
}
const oddsturbo = !config.simulator && config.oddsturbo.enabled ? new OddsTurboSource(store, { ...config.oddsturbo, promos: true }) : null;
if (oddsturbo) {
  sources.push(oddsturbo);
  books.push('oddsturbo');
}

const commissionPct: Record<BookId, number> = {
  polymarket: config.polymarket.commissionPct,
  thunderpick: config.thunderpick.commissionPct,
  duel: config.duel.commissionPct,
  cloudbet: config.cloudbet.commissionPct,
  stake: config.stake.commissionPct,
  golazo: config.golazo.commissionPct,
  play99: config.play99.commissionPct,
  br365: config.br365.commissionPct,
  fut365: config.fut365.commissionPct,
  chute: config.chute.commissionPct,
  oddsturbo: config.oddsturbo.commissionPct,
  bingoemcasa: config.bingoemcasa.commissionPct,
  altenar: config.altenar.commissionPct,
  trunfo: config.trunfo.commissionPct,
  velvetspin: config.velvetspin.commissionPct,
  betarobet: config.betarobet.commissionPct,
  betou: config.betou.commissionPct,
  spartans: config.spartans.commissionPct,
};

// Um motor por par de casas: cada oportunidade combina as duas pernas mais favoráveis entre elas.
// Perda começa em 0: os motores só calculam sure perdendo quando um painel pede (updateDemand).
const engines: ArbitrageEngine[] = [];
for (let i = 0; i < books.length; i++) {
  for (let j = i + 1; j < books.length; j++) {
    engines.push(
      new ArbitrageEngine(
        store,
        { ...config.engine, maxLossPct: 0, commissionPct },
        books[i],
        books[j],
      ),
    );
  }
}

/**
 * Pares de todos os motores numa lista só. Só muda quando algum motor repareia: o mesmo array é
 * devolvido até lá, e ValueScanner/ThreeWayEngine reaproveitam os grupos que montaram dele.
 * Com ~120 motores, algum repareia várias vezes por segundo, e cada lista nova fazia EV e 1X2
 * remontarem todos os grupos (e o 1X2 recalcular tudo): a lista nova vale no máximo a cada 2s.
 */
const PAIRS_MIN_GAP_MS = 2_000;
let pairsCache: readonly MatchPair[] | undefined;
let pairsStale = false;
let pairsBuiltAt = 0;
for (const e of engines) e.on('pairs', () => (pairsStale = true));
const allPairs = (): readonly MatchPair[] => {
  const now = Date.now();
  if (!pairsCache || (pairsStale && now - pairsBuiltAt >= PAIRS_MIN_GAP_MS)) {
    pairsCache = engines.flatMap((e) => e.matchedPairs());
    pairsStale = false;
    pairsBuiltAt = now;
  }
  return pairsCache;
};

// Toda operação usa casas diferentes em cada perna: a arbitragem dentro da própria Polymarket
// (PolymarketSelfArb, SIM + NÃO do mesmo mercado) fica desligada.
// 1X2 do futebol: melhor casa/empate/fora entre todas as casas pareadas (3 pernas).
const threeWay = new ThreeWayEngine(store, allPairs, {
  minProfitPct: config.engine.minProfitPct,
  maxLossPct: 0,
  maxProfitPct: config.engine.maxProfitPct,
  confirmMs: config.engine.confirmMs,
  frozenMs: config.engine.frozenMs,
  commissionPct,
});
/** Tudo que produz oportunidades de arbitragem (mesmos eventos `opportunity`/`closed`). */
const arbSources: Array<ArbitrageEngine | ThreeWayEngine | BoostEngine> = [...engines, threeWay];

// Odds aumentadas (Stake, 99play, br365): a perna turbinada contra a melhor cobertura (a própria casa ou outras).
/** Aba "Promoções": todas as odds aumentadas anunciadas, com ou sem sure (por fonte). */
const promoListings = new Map<string, PromoListing[]>();
let onPromos: () => void = () => undefined;
const setPromos = (source: string, list: PromoListing[]) => {
  promoListings.set(source, list);
  onPromos();
};
/** Oferta ainda válida: sem prazo informado ou com o prazo (`endsAt`) no futuro. */
const promoValid = (p: { endsAt?: number }, now = Date.now()) => !p.endsAt || p.endsAt > now;
/** Só as ofertas válidas: as vencidas nunca chegam ao painel. */
const promos = (now = Date.now()): PromoListing[] =>
  [...promoListings.values()]
    .flat()
    .filter((p) => promoValid(p, now))
    .sort((a, b) => (b.boostPct ?? -1) - (a.boostPct ?? -1));
/** Promoções que o usuário vê (sem as das casas exclusivas que não são dele). */
const promosFor = (hidden: ReadonlySet<string>, list = promos()): PromoListing[] => (hidden.size ? list.filter((p) => !hidden.has(baseBook(p.book))) : list);
/** Aumentada da Stake (sempre em mercado cobrível) como item da lista de promoções. */
const stakeListing = (o: BoostOffer): PromoListing => ({
  id: `stake:${o.id}`,
  book: 'stake',
  kind: 'boost',
  game: o.game,
  eventName: `${o.home} vs ${o.away}`,
  league: o.league,
  startTime: o.startTime,
  market: o.market.name,
  selection: o.outcomes.find((x) => x.id === o.boostedOutcomeId)?.name ?? '',
  baseOdds: o.baseOdds,
  odds: o.boostedOdds,
  boostPct: Math.round((o.boostedOdds / o.baseOdds - 1) * 10_000) / 100,
  endsAt: o.endsAt,
  maxStake: o.maxStake,
  maxPayout: o.maxPayout,
  currency: o.currency,
  claimed: o.claimed,
  coverable: true,
  url: o.url,
  updatedAt: o.updatedAt,
});
/** Casas Betby com Super Odds pela lista pública de banners (sem login). */
const betbyBoostBooks = [config.bingoemcasa].filter((c) => c.enabled && c.boostsEnabled);
const boostEnabled = !config.simulator && (config.stakeBoosts.enabled || config.play99.enabled || config.br365.enabled || config.trunfo.enabled || config.velvetspin.enabled || config.betarobet.enabled || config.betou.enabled || config.fut365.enabled || !!chute || !!oddsturbo || betbyBoostBooks.length > 0);
if (boostEnabled) {
  const boostEngine = new BoostEngine(store, {
    minProfitPct: config.engine.minProfitPct,
    maxLossPct: 0,
    confirmMs: config.engine.confirmMs,
    commissionPct,
    match: { threshold: config.engine.matchThreshold, maxStartDiffMs: config.engine.maxStartDiffMs },
    siteUrl: config.stakeBoosts.siteUrl,
    staleMs: Math.max(5 * 60_000, config.stakeBoosts.oddsIntervalMs * 4, config.play99.intervalMs * 2 + 60_000, config.br365.intervalMs * 2 + 60_000, config.trunfo.intervalMs * 2 + 60_000, config.velvetspin.intervalMs * 2 + 60_000, config.betarobet.intervalMs * 2 + 60_000, config.betou.intervalMs * 2 + 60_000, config.fut365.intervalMs * 2 + 60_000, config.chute.boostsIntervalMs * 2 + 60_000, config.oddsturbo.promosIntervalMs * 2 + 60_000, ...betbyBoostBooks.map((c) => c.boostsIntervalMs * 2 + 60_000)),
  });
  arbSources.push(boostEngine);
  if (config.stakeBoosts.enabled) {
    // HTTP puro com fingerprint de navegador (impit): passa pelo Kasada, sem navegador e sem login.
    const transport = new StakeHttpTransport({
      url: config.stakeBoosts.apiUrl,
      lang: 'br',
      browser: config.http.browser,
      minGapMs: config.http.gapMs,
      proxyUrl: config.http.proxyUrl,
    });
    const boostSource = new StakeBoostSource({ ...config.stakeBoosts, transport });
    boostSource.on('offers', (offers: BoostOffer[]) => {
      boostEngine.setOffers(offers, 'stake');
      setPromos('stake', offers.map(stakeListing));
    });
    sources.push(boostSource);
  }
  if (config.play99.enabled) {
    const play99 = new Play99BoostSource({ ...config.play99, http: httpClient('play99') });
    play99.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'play99'));
    play99.on('listings', (list: PromoListing[]) => setPromos('play99', list));
    sources.push(play99);
  }
  if (config.br365.enabled) {
    const br365 = new Play99BoostSource({ ...config.br365, book: 'br365', http: httpClient('br365') });
    br365.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'br365'));
    br365.on('listings', (list: PromoListing[]) => setPromos('br365', list));
    sources.push(br365);
  }
  // Super Odds dos outros sites da Altenar, cada um separado (as odds normais vêm da casa "altenar").
  for (const book of ['trunfo', 'velvetspin', 'betarobet', 'betou'] as const) {
    const site = config[book];
    if (!site.enabled) continue;
    const boosts = new Play99BoostSource({ ...site, book, http: httpClient(book) });
    boosts.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, book));
    boosts.on('listings', (list: PromoListing[]) => setPromos(book, list));
    sources.push(boosts);
  }
  if (config.fut365.enabled) {
    const fut365 = new Fut365BoostSource({ ...config.fut365, http: httpClient('fut365') });
    fut365.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'fut365'));
    fut365.on('listings', (list: PromoListing[]) => setPromos('fut365', list));
    sources.push(fut365);
  }
  for (const bc of betbyBoostBooks) {
    const boostBook = `${bc.book}_boost` as const;
    const betbyBoosts = new BetbyBoostSource({
      book: bc.book,
      siteUrl: bc.siteUrl,
      sportsPath: bc.sportsPath,
      intervalMs: bc.boostsIntervalMs,
      apiBase: bc.apiBase,
      brandId: bc.brandId,
      lang: bc.lang,
      bannersUrl: bc.boostsBannersUrl || `${bc.promoApi.replace(/\/api\/v1$/, '/api/v2')}/promo/banners/brand/${bc.brandId}/${bc.promoLang}`,
      http: httpClient(boostBook),
    });
    betbyBoosts.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, boostBook));
    betbyBoosts.on('listings', (list: PromoListing[]) => setPromos(boostBook, list));
    sources.push(betbyBoosts);
  }
  if (chute) {
    chute.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'chute'));
    chute.on('listings', (list: PromoListing[]) => setPromos('chute', list));
  }
  if (oddsturbo) {
    oddsturbo.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'oddsturbo'));
    oddsturbo.on('listings', (list: PromoListing[]) => setPromos('oddsturbo', list));
  }
}

const valueScanner = new ValueScanner(store, allPairs, {
  ...config.ev,
  commissionPct,
});

const history = new OddsHistory(store);
const db = config.db.enabled ? await Persistence.open(config.db) : null;

/**
 * Pares marcados como "par errado" no painel: o matcher deixa de parear esses dois eventos.
 * Sem banco, a lista vale só até reiniciar.
 */
const blocked = new Map<string, BlockedPair>((db?.blockedPairs() ?? []).map((p) => [pairKey(p.a, p.b), p]));
setPairBlocklist((a, b) => blocked.has(pairKey(a, b)));
/** Os motores só repareiam quando o conjunto de mercados muda: força um rematch. */
const rematchAll = () => store.emit('keys');

/** `eventKey` de uma chave de quote (vencedor = o próprio evento; demais = `<evento>:<mercado>`). */
const eventKeyOf = (key: string) => store.get(key)?.eventKey ?? key.split(':').slice(0, 2).join(':');

/** Completa cada perna com a hora real do último preço visto/alterado (o motor só copia na emissão). */
/**
 * Os dois eventos pareados ("par errado" bloqueia exatamente esse par). No 1X2 de 3 pernas duas
 * podem estar na mesma casa; com 3 eventos distintos não há um par único e o botão some.
 */
const pairEventsOf = (opp: Opportunity): [string, string] | undefined => {
  const events = [...new Set(opp.legs.map((l) => eventKeyOf(l.key)))];
  return events.length === 2 ? [events[0], events[1]] : undefined;
};

const withAges = (opp: Opportunity): Opportunity => ({
  ...opp,
  pairEvents: pairEventsOf(opp),
  legs: opp.legs.map((l) => {
    const q = store.get(l.key);
    return q ? { ...l, updatedAt: Math.max(l.updatedAt, q.updatedAt), changedAt: q.changedAt ?? q.updatedAt } : l;
  }) as Opportunity['legs'],
});

/** Score de cada par (chave → score), refeito só quando a lista de pares muda. */
let scoreCache: { pairs: readonly MatchPair[]; scores: Map<string, number> } | undefined;
const pairScores = (): Map<string, number> => {
  const pairs = allPairs();
  if (scoreCache?.pairs !== pairs) scoreCache = { pairs, scores: new Map(pairs.map((p) => [pairKey(p.leftKey, p.rightKey), p.score])) };
  return scoreCache.scores;
};

/** Cada linha de EV ganha o evento da casa e o score do pareamento direto com a melhor odd. */
const withPairing = (bets: ValueBet[]): ValueBet[] => {
  const scores = pairScores();
  return bets.map((bet) => {
    const best = bet.books[0];
    return {
      ...bet,
      books: bet.books.map((b) => ({
        ...b,
        eventKey: eventKeyOf(b.key),
        matchScore: b === best ? undefined : scores.get(pairKey(best.key, b.key)),
      })),
    };
  });
};
const evList = () => withPairing(valueScanner.list());

/**
 * Eventos com oportunidade aberta: as fontes consultam esses mais rápido. As oportunidades abrem e
 * fecham dezenas de vezes por segundo; recalcular a cada uma percorria todos os motores, então as
 * chamadas de uma janela de 500ms viram um recálculo só.
 */
let hotTimer: NodeJS.Timeout | undefined;
const refreshHotEvents = () => {
  hotTimer ??= setTimeout(() => {
    hotTimer = undefined;
    const keys = new Set<string>();
    // Sure perdendo não deixa o evento "quente" (senão quase todo jogo pareado viraria).
    for (const a of arbSources) for (const o of a.list()) if (o.profitPct > 0) for (const l of o.legs) keys.add(eventKeyOf(l.key));
    hotEvents.set(keys);
  }, 500);
};

/** Oportunidades abertas (de todos os motores), da maior para a menor; `keep` filtra antes de montar. */
const opportunities = (keep?: (opp: Opportunity) => boolean): Opportunity[] =>
  arbSources
    .flatMap((e) => e.list())
    .filter((o) => !keep || keep(o))
    .sort((a, b) => b.profitPct - a.profitPct)
    .map(withAges);

// ------------------------------------------------------------------ o que cada painel recebe

/** Painel antigo (aba aberta antes do deploy, sem `v`): recebe tudo, como antes, até recarregar. */
const legacy = (c: ClientState) => isLegacy(c.prefs);
const lossCap = () => config.engine.maxLossPct;
const wants = (c: ClientState, opp: Opportunity) => !oppHidden(c.hidden, opp) && wantsOpp(c.prefs, opp, lossCap());

/**
 * Vai para o painel agora? Ele mostra a operação e ela já foi confirmada: a pendente (validando
 * a odd por ~1,5s) o painel nem exibe, e boa parte some antes de confirmar. Se o painel já a tem,
 * segue recebendo as mudanças (inclusive voltar a validar).
 */
const sendTo = (c: ClientState, opp: Opportunity) => wants(c, opp) && (legacy(c) || opp.status === 'confirmed' || c.opps.has(opp.id));

/** Lista de EV: só vai para quem pediu (aba EV aberta); os outros recebem as contagens. */
const evWanted = (c: ClientState) => legacy(c) || c.prefs.ev === '1';
/** Ids de EV que cada painel tem (só as apostas que passam nos filtros dele). */
const evHave = new WeakMap<ClientState, Set<string>>();
/** Lista de EV do painel: só o que passa nos filtros dele (com o filtro padrão, ~15% da lista). */
function evListFor(c: ClientState): ValueBet[] {
  const items = evItemsNow().filter(evPass(c));
  evHave.set(c, new Set(items.map((b) => b.id)));
  return items.map((b) => evView(c.hidden, b));
}
/** Filtro de EV do painel, sem as apostas cuja casa é exclusiva de outros usuários. */
function evPass(c: ClientState): (bet: ValueBet) => boolean {
  const pass = evFilter(c.prefs);
  return c.hidden.size ? (bet) => !evHidden(c.hidden, bet) && pass(bet) : pass;
}
/** Contagens de EV do painel (sem as casas escondidas dele). */
const evCountsFor = (c: ClientState) => evCounts(c.prefs, c.hidden.size ? valueScanner.list().filter((b) => !evHidden(c.hidden, b)) : valueScanner.list());
/** Contagens do painel; painéis com os mesmos filtros dividem a conta dentro de um ciclo. */
const evCountsCached = (cache: Map<string, Record<string, number>>, c: ClientState) => {
  const p = c.prefs;
  const sig = `${p.v}|${p.evMin}|${p.evDiff}|${p.evBase}|${p.evTop}|${p.evPre}|${p.q}|${[...c.hidden].sort().join(',')}`;
  let counts = cache.get(sig);
  if (!counts) cache.set(sig, (counts = evCountsFor(c)));
  return counts;
};
/**
 * Idade das odds: chave do quote → [visto em, preço mudou em]. Com `keys` (as chaves que o
 * painel tem na tela) só essas; sem, todas as pernas abertas e linhas de EV. Com os esportes
 * tradicionais são milhares de chaves: mandar tudo a cada 2s pesaria megabytes por minuto.
 */
const legAges = (keys?: Iterable<string>): Record<string, [number, number]> => {
  const out: Record<string, [number, number]> = {};
  const add = (key: string) => {
    const q = store.get(key);
    if (q) out[key] = [q.updatedAt, q.changedAt ?? q.updatedAt];
  };
  if (keys) {
    for (const k of keys) add(k);
    return out;
  }
  for (const e of arbSources) for (const o of e.list()) for (const l of o.legs) add(l.key);
  for (const bet of valueScanner.list()) for (const b of bet.books) add(b.key);
  return out;
};
const pairCount = () => engines.reduce((n, e) => n + e.pairCount, 0);
const sourceStatus = () => sources.map((s) => s.status());
const health = new HealthMonitor(store, sourceStatus);
const fx = new FxRates(config.fx);
fx.start();

const startedAt = Date.now();
/** Resumo do sistema para o painel de admin */
const systemInfo = () => {
  const mem = process.memoryUsage();
  return {
    version: process.env.npm_package_version ?? '0.1.0',
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    production: config.production,
    railway: process.env.RAILWAY_ENVIRONMENT ? { environment: process.env.RAILWAY_ENVIRONMENT, service: process.env.RAILWAY_SERVICE_NAME, volume: !!process.env.RAILWAY_VOLUME_MOUNT_PATH } : null,
    startedAt,
    uptimeS: Math.round((Date.now() - startedAt) / 1000),
    memoryMb: { rss: Math.round(mem.rss / 1048576), heap: Math.round(mem.heapUsed / 1048576) },
    clients: server.clientCount(),
    quotes: store.all().length,
    opportunities: arbSources.reduce((n, e) => n + e.list().length, 0),
    ev: valueScanner.list().length,
    promos: promos().length,
    persistence: !!db,
    sources: sourceStatus(),
  };
};

/** Login do painel (sem ele, só para uso local: AUTH_ENABLED=false). */
const auth = config.auth.enabled ? await AuthService.create(config.auth, systemInfo) : undefined;
// Assinatura em cripto: precisa do login (as contas pagas vivem no mesmo banco).
const billing = auth ? new BillingService(auth, config.billing) : undefined;
billing?.start();
if (!auth) log.warn('login DESLIGADO (AUTH_ENABLED=false): painel e API abertos para quem alcançar a porta');
else if (!config.auth.secret && config.production) log.warn('AUTH_SECRET não definido: usando o segredo guardado no banco de usuários (defina um no Railway)');

const server = startServer({
  port: config.port,
  host: config.host,
  auth,
  billing,
  // Promoções para o alerta do Discord, que roda em outro serviço do Railway (.railway/discord-alerts.ts).
  internal: {
    token: config.internalToken,
    routes: { promos: () => ({ promos: promos().map((p) => ({ ...p, book: baseBook(p.book), bookName: bookName(baseBook(p.book) as BookId) })) }) },
  },
  publicDir: path.join(rootDir, 'public'),
  // Cada painel recebe só o que mostra: sem perda/casa fixa ligadas, as milhares de operações com
  // perda e variantes de casa fixa ficam no servidor; a lista de EV só vai quando a aba EV abre.
  snapshot: (c) => {
    const opps = opportunities((o) => sendTo(c, o));
    c.opps = new Set(opps.map((o) => o.id));
    const ev = evWanted(c);
    if (ev) c.subs.add('ev');
    return {
      type: 'snapshot',
      opportunities: opps,
      ...(ev ? { ev: evListFor(c) } : { evCounts: evCountsFor(c) }),
      sources: sourceStatus(),
      health: health.list(),
      pairs: pairCount(),
      persistence: !!db,
      blocked: [...blocked.values()],
      taken: db?.takenIds() ?? [],
      promos: promosFor(c.hidden),
      hiddenBooks: [...c.hidden],
      fx: fx.get(),
      maxLossPct: config.engine.maxLossPct,
    };
  },
  // Preferências mudaram: só a diferença (o que entrou no filtro e o que saiu dele).
  onPrefs: (c) => {
    const items: unknown[] = [];
    const next = new Set<string>();
    for (const e of arbSources) {
      for (const opp of e.list()) {
        if (!sendTo(c, opp)) continue;
        next.add(opp.id);
        if (!c.opps.has(opp.id)) items.push({ type: 'opportunity', opportunity: withAges(opp) });
      }
    }
    for (const id of c.opps) if (!next.has(id)) items.push({ type: 'closed', id, reason: 'hidden' });
    c.opps = next;
    if (evWanted(c)) {
      if (!c.subs.has('ev')) {
        c.subs.add('ev');
        items.push({ type: 'ev', items: evListFor(c) });
      } else if (!legacy(c)) {
        // Filtros da aba EV mudaram: entram as que passam agora, saem as que deixaram de passar.
        const have = evHave.get(c) ?? new Set<string>();
        const pass = evPass(c);
        const upsert: ValueBet[] = [];
        const now = new Set<string>();
        for (const bet of evItemsNow()) {
          if (!pass(bet)) continue;
          now.add(bet.id);
          if (!have.has(bet.id)) upsert.push(evView(c.hidden, bet));
        }
        const remove = [...have].filter((id) => !now.has(id));
        evHave.set(c, now);
        if (upsert.length || remove.length) items.push({ type: 'ev-delta', upsert, remove });
      }
    } else {
      c.subs.delete('ev');
      items.push({ type: 'ev-counts', counts: evCountsFor(c) });
    }
    return items.length ? { type: 'batch', items } : undefined;
  },
  onClients: () => updateDemand(),
  api: {
    opportunities: (_p, v) => opportunities((o) => !oppHidden(v.hidden, o)),
    ev: (_p, v) => (v.hidden.size ? evList().filter((b) => !evHidden(v.hidden, b)).map((b) => evView(v.hidden, b)) : evList()),
    pairs: () => engines.flatMap((e) => e.listPairs()),
    quotes: () => store.all(),
    sources: sourceStatus,
    history: (params, v) =>
      history.get(
        (params.get('keys') ?? '')
          .split(',')
          .filter((k) => k && !v.hidden.has(baseBook(k.split(':')[0])))
          .slice(0, 100),
      ),
    health: () => health.list(),
    taken: () => db?.takenIds() ?? [],
    blocked: () => [...blocked.values()].sort((x, y) => y.blockedAt - x.blockedAt),
    report: (params, v) => {
      if (!db) return { error: 'persistência desativada (DB_ENABLED=false ou Node sem node:sqlite)' };
      const hours = Math.min(24 * 90, Math.max(1, Number(params.get('hours')) || 24));
      return db.report(Date.now() - hours * 3_600_000, Date.now(), v.hidden.size ? (books) => booksHidden(v.hidden, books) : undefined);
    },
  },
  post: {
    taken: (body) => {
      if (!db) return { error: 'persistência desativada (DB_ENABLED=false ou Node sem node:sqlite)' };
      const result = db.take(body);
      if ('ok' in result && !result.already) server.broadcast({ type: 'taken', id: result.oppId });
      return result;
    },
    block: (body) => {
      const { a, b, label } = (body ?? {}) as { a?: unknown; b?: unknown; label?: unknown };
      if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a === b) return { error: 'informe os dois eventos (a, b)' };
      const [x, y] = a < b ? [a, b] : [b, a];
      const entry: BlockedPair = { a: x, b: y, label: typeof label === 'string' ? label.slice(0, 300) : `${x} × ${y}`, blockedAt: Date.now() };
      blocked.set(pairKey(x, y), entry);
      db?.blockPair(entry);
      log.info(`par bloqueado: ${entry.label}`);
      rematchAll();
      server.broadcast({ type: 'blocked', items: [...blocked.values()] }, 'blocked');
      return { ok: true, persisted: !!db };
    },
    unblock: (body) => {
      const { a, b } = (body ?? {}) as { a?: unknown; b?: unknown };
      if (typeof a !== 'string' || typeof b !== 'string') return { error: 'informe os dois eventos (a, b)' };
      const key = pairKey(a, b);
      if (!blocked.delete(key)) return { ok: true, removed: false };
      const [x, y] = a < b ? [a, b] : [b, a];
      db?.unblockPair(x, y);
      rematchAll();
      server.broadcast({ type: 'blocked', items: [...blocked.values()] }, 'blocked');
      return { ok: true, removed: true };
    },
    clear: () => {
      if (!db) return { error: 'persistência desativada (DB_ENABLED=false ou Node sem node:sqlite)' };
      const result = db.clear();
      server.broadcast({ type: 'taken-cleared' });
      return result;
    },
  },
});

/**
 * Histerese do log: uma oportunidade que oscila (some e volta, lucro sobe e desce) só é
 * registrada na primeira aparição, quando supera o máximo já registrado ou depois de um tempo.
 */
const LOG_STEP_PCT = 0.5;
const LOG_REPEAT_MS = 60_000;
const LOG_FORGET_MS = 10 * 60_000;
const logged = new Map<string, { maxProfit: number; at: number }>();
/** Surebets com lucro abertas no histórico: ao virar perda (sure perdendo), a aparição fecha. */
const inProfit = new Set<string>();
for (const engine of arbSources) {
  engine.on('opportunity', (opp: Opportunity) => {
    // Vai só para os painéis que mostram a operação; a mensagem é montada uma vez, no envio.
    let msg: unknown;
    server.broadcast(opp, `opp:${opp.id}`, (c) => {
      if (sendTo(c, opp)) {
        c.opps.add(opp.id);
        return (msg ??= { type: 'opportunity', opportunity: withAges(opp) });
      }
      // Saiu do filtro do painel (ex.: virou perda além do limite dele): para ele, encerrou.
      return !wants(c, opp) && c.opps.delete(opp.id) ? { type: 'closed', id: opp.id, reason: 'odds_moved' } : undefined;
    });
    refreshHotEvents();
    // Variante de casa fixa repete um mercado já registrado: fica fora do histórico e do log.
    if (opp.pinnedBook) return;
    if (opp.profitPct <= 0) {
      if (inProfit.delete(opp.id)) db?.closeDetected(opp.id, 'odds_moved');
      return;
    }
    if (opp.status !== 'confirmed') return;
    inProfit.add(opp.id);
    db?.recordDetected({
      id: opp.id,
      firstSeen: opp.firstSeen,
      game: opp.game,
      books: opp.legs.map((l) => l.book).sort().join('×'),
      market: opp.marketLabel.replace(/ [+-]?\d+(\.\d+)?$/, ''),
      profitPct: opp.profitPct,
    });
    const now = Date.now();
    const last = logged.get(opp.id);
    if (last && opp.profitPct < last.maxProfit + LOG_STEP_PCT && now - last.at < LOG_REPEAT_MS) return;
    logged.set(opp.id, { maxProfit: Math.max(opp.profitPct, last?.maxProfit ?? -Infinity), at: now });
    const market = opp.market.type === 'winner' && opp.legs.length === 2 ? '' : ` [${opp.marketLabel}]`;
    const legs = opp.legs.map((l) => `${l.book}: ${l.selection} @ ${l.odds.toFixed(3)}`).join(' | ');
    log.info(`ARB +${opp.profitPct.toFixed(2)}% ${opp.eventName}${market} | ${legs}`);
  });
  engine.on('closed', (id: string, reason: string) => {
    const msg = { type: 'closed', id, reason };
    server.broadcast(msg, `opp:${id}`, (c) => (c.opps.delete(id) ? msg : undefined));
    refreshHotEvents();
    inProfit.delete(id);
    db?.closeDetected(id, reason);
  });
  engine.start();
}
setInterval(() => {
  const min = Date.now() - LOG_FORGET_MS;
  for (const [id, l] of logged) if (l.at < min) logged.delete(id);
}, 60_000);

/**
 * Os motores só montam o que algum painel aberto mostra: perda até o maior limite pedido e
 * variantes de casa fixa só das casas fixadas. Eram ~2 mil operações (quase todas com perda)
 * recalculadas e transmitidas o tempo todo sem ninguém olhando. Pedido maior vale na hora;
 * menor espera alguns minutos (recarregar a página ou religar o filtro não refaz tudo).
 */
const DEMAND_DROP_MS = 5 * 60_000;
let demand = { loss: 0, pins: new Set<BookId>() };
let demandTimer: NodeJS.Timeout | undefined;
function wantedDemand() {
  let loss = 0;
  const pins = new Set<BookId>();
  server.eachClient((c) => {
    loss = Math.max(loss, lossOf(c.prefs, lossCap()));
    const focus = c.prefs.focus as BookId | undefined;
    if (!legacy(c) && focus && books.includes(focus)) pins.add(focus);
  });
  return { loss, pins };
}
function applyDemand(loss: number, pins: Set<BookId>): void {
  if (loss !== demand.loss || pins.size !== demand.pins.size || [...pins].some((b) => !demand.pins.has(b)))
    log.info(`motores: perda até ${loss}% · casa fixa: ${[...pins].join(', ') || 'nenhuma'}`);
  demand = { loss, pins };
  for (const e of arbSources) e.setMaxLossPct(loss);
  threeWay.setPinnedBooks(pins);
}
function updateDemand(): void {
  const want = wantedDemand();
  const loss = Math.max(demand.loss, want.loss);
  const pins = new Set([...demand.pins, ...want.pins]);
  applyDemand(loss, pins);
  clearTimeout(demandTimer);
  demandTimer = undefined;
  if (want.loss < loss || want.pins.size < pins.size) {
    demandTimer = setTimeout(() => {
      const now = wantedDemand();
      applyDemand(now.loss, now.pins);
    }, DEMAND_DROP_MS);
    demandTimer.unref();
  }
}

history.start();
db?.start();
health.start();

/**
 * A lista de EV inteira (~130 KB) mudava quase a cada segundo. Agora só seguem as apostas
 * alteradas e os ids que sumiram; quem conecta recebe a lista completa no snapshot.
 * `updatedAt` e o tempo de odd parada crescem a cada varredura e não contam como alteração
 * (o painel conta os segundos parados sozinho).
 */
const evSent = new Map<string, string>();
// Sem replacer: com uma função chamada a cada campo, eram ~6 MB de JSON por segundo em JS puro.
const evSignature = (bet: ValueBet) => {
  const { updatedAt: _at, warnings, books, ...rest } = bet;
  return JSON.stringify([
    rest,
    warnings.map((w) => w.replace(/há \d+s/, 'há')),
    books.map(({ updatedAt: _bookAt, frozenMs, ...b }) => [b, frozenMs !== undefined]),
  ]);
};
/**
 * O scanner pode mudar várias vezes por segundo: o painel recebe no máximo um delta por
 * `EV_PUSH_MS`, calculado sobre a lista mais recente (as mudanças intermediárias se fundem).
 */
const EV_PUSH_MS = 1_000;
let evLatest: ValueBet[] | undefined;
let evTimer: NodeJS.Timeout | undefined;
valueScanner.on('changed', (raw: ValueBet[]) => {
  evLatest = raw;
  evTimer ??= setTimeout(pushEv, EV_PUSH_MS);
});
/**
 * Lista de EV que os painéis inscritos têm (a base dos deltas). Sem inscritos o delta nem é
 * calculado; quem se inscreve depois recebe a lista atual e a base recomeça dela.
 */
let evItems: ValueBet[] | undefined;
function evItemsNow(): ValueBet[] {
  if (!evItems) {
    evItems = withPairing(valueScanner.list());
    evSent.clear();
    for (const bet of evItems) evSent.set(bet.id, evSignature(bet));
  }
  return evItems;
}
function evSubscribed(): boolean {
  let any = false;
  server.eachClient((c) => (any ||= c.subs.has('ev')));
  return any;
}
function pushEv(): void {
  evTimer = undefined;
  const raw = evLatest;
  evLatest = undefined;
  if (!raw) return;
  if (!evSubscribed()) {
    evItems = undefined;
    return;
  }
  const items = withPairing(raw);
  const upsert: ValueBet[] = [];
  const ids = new Set<string>();
  for (const bet of items) {
    ids.add(bet.id);
    const sig = evSignature(bet);
    if (evSent.get(bet.id) === sig) continue;
    evSent.set(bet.id, sig);
    upsert.push(bet);
  }
  const remove = [...evSent.keys()].filter((id) => !ids.has(id));
  for (const id of remove) evSent.delete(id);
  evItems = items;
  if (upsert.length || remove.length) {
    const msg = { type: 'ev-delta', upsert, remove };
    // Cada painel recebe só as apostas que passam nos filtros dele (e a saída das que deixaram de passar).
    server.broadcast(msg, undefined, (c) => {
      if (!c.subs.has('ev')) return undefined;
      if (legacy(c) && !c.hidden.size) return msg;
      let have = evHave.get(c);
      if (!have) evHave.set(c, (have = new Set()));
      const mine = evDeltaFor(evPass(c), have, upsert, remove);
      if (!c.hidden.size && mine.upsert.length === upsert.length && mine.remove.length === remove.length) return msg;
      return mine.upsert.length || mine.remove.length ? { type: 'ev-delta', upsert: mine.upsert.map((b) => evView(c.hidden, b)), remove: mine.remove } : undefined;
    });
  }
}
valueScanner.start();

// Casas exclusivas mudaram no admin: os painéis afetados reconectam e recebem o snapshot com o acesso novo.
if (auth) auth.onAccessChange = (users) => server.dropClients((c) => (users === 'all' ? !c.admin : c.userId != null && users.includes(c.userId)));

// A lista de promoções é pequena e muda a cada varredura das fontes (minutos): vai inteira.
let promosSig = '';
onPromos = () => {
  const list = promos();
  const sig = JSON.stringify(list, (k, v) => (k === 'updatedAt' ? undefined : v));
  if (sig === promosSig) return;
  promosSig = sig;
  const msg = { type: 'promos', promos: list };
  // Quem tem casa exclusiva escondida recebe a lista sem as promoções dela.
  server.broadcast(msg, 'promos', (c) => (c.hidden.size ? { type: 'promos', promos: promosFor(c.hidden, list) } : msg));
};
// As fontes varrem a cada poucos minutos: reavalia a validade antes disso para tirar as que venceram.
setInterval(() => onPromos(), 10_000);

// IA confere os pareamentos incertos: os que ela disser que NÃO são o mesmo jogo viram "par errado"
// (aparecem na lista do painel e dá para desfazer lá).
if (config.llm.pairCheck && config.llm.apiKey) {
  const llm = new LlmClient({ baseUrl: config.llm.baseUrl, apiKey: config.llm.apiKey, model: config.llm.model, timeoutMs: config.llm.timeoutMs });
  const judge = new PairJudge(llm, { maxPerCycle: config.llm.pairMaxPerCycle }, (a, b, v) => {
    const [x, y] = a.eventKey < b.eventKey ? [a.eventKey, b.eventKey] : [b.eventKey, a.eventKey];
    if (blocked.has(pairKey(x, y))) return;
    const label = `IA: ${a.eventName} × ${b.eventName}${v.reason ? ` (${v.reason})` : ''}`.slice(0, 300);
    const entry: BlockedPair = { a: x, b: y, label, blockedAt: Date.now() };
    blocked.set(pairKey(x, y), entry);
    db?.blockPair(entry);
    rematchAll();
    server.broadcast({ type: 'blocked', items: [...blocked.values()] }, 'blocked');
  });
  const checkPairs = () => {
    const candidates = [];
    for (const p of allPairs()) {
      if (p.score >= config.llm.pairMaxScore) continue;
      const a = store.get(p.leftKey);
      const b = store.get(p.rightKey);
      // Só o jogo (âncora): handicaps/totais herdam o pareamento dele.
      if (!a || !b || !isAnchor(a) || !isAnchor(b)) continue;
      candidates.push({ a, b, score: p.score });
    }
    judge.run(candidates).catch((err) => log.warn('checagem de pares pela IA falhou', err));
  };
  setInterval(checkPairs, config.llm.pairIntervalMs);
  setTimeout(checkPairs, 15_000);
  log.info(`IA confere pares com score < ${config.llm.pairMaxScore} (${config.llm.model} em ${config.llm.baseUrl})`);
}

setInterval(() => {
  const base = { type: 'sources', sources: sourceStatus(), health: health.list(), pairs: pairCount(), fx: fx.get() };
  let all: Record<string, [number, number]> | undefined;
  const counts = new Map<string, Record<string, number>>();
  server.broadcastEach((client) => ({
    ...base,
    // Painel novo que ainda não disse o que tem na tela: nada (usa a hora que veio em cada perna).
    ages: client.watch ? legAges(client.watch) : legacy(client) ? (all ??= legAges()) : undefined,
    // Sem a lista de EV, o painel recebe as contagens para o número da aba.
    ...(client.subs.has('ev') ? {} : { evCounts: evCountsCached(counts, client) }),
  }));
}, 2_000);

for (const s of sources) {
  Promise.resolve(s.start()).catch((err) => log.error(`falha ao iniciar ${s.name}`, err));
}

const shutdown = async () => {
  log.info('encerrando...');
  arbSources.forEach((e) => e.stop());
  valueScanner.stop();
  history.stop();
  health.stop();
  db?.close();
  billing?.stop();
  auth?.close();
  await Promise.allSettled(sources.map((s) => s.stop()));
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
