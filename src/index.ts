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
import { perfSnapshot, startPerfStats } from './core/perfStats.js';
import { baseBook, booksHidden, evCounts, evDeltaFor, evFilter, evHidden, evView, isLegacy, lossOf, oppHidden, wantsOpp } from './panel.js';
import { AuthService } from './auth/AuthService.js';
import { BetbySource } from './sources/betby.js';
import { AltenarSource } from './sources/altenar.js';
import { CloudbetSource } from './sources/cloudbet.js';
import { GolazoSource } from './sources/golazo.js';
import { PolymarketSource } from './sources/polymarket.js';
import { SimulatorSource } from './sources/simulator.js';
import { SpartansSource } from './sources/spartans.js';
import { ApexiumSource } from './sources/apexium.js';
import { KalshiSource } from './sources/kalshi.js';
import { JugabetSource } from './sources/jugabet.js';
import { PimbaSource } from './sources/pimba.js';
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
import { BOOK_NAMES, bookName } from './core/books.js';
import { BillingService } from './billing/BillingService.js';
import { alertView, BoostBot } from './bot/BoostBot.js';
import { BoostAnalyzer } from './bot/boostModel.js';
import { Sofascore } from './sources/sofascore.js';
import { SofaLive } from './sources/sofaLive.js';
import { LiveBoard } from './bot/liveBoard.js';
import { BotStore } from './bot/BotStore.js';
import type { BotSite } from './bot/altenarBet.js';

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
store.setTtl('apexium', config.apexium.staleMs);
store.setTtl('kalshi', config.kalshi.staleMs);
store.setTtl('jugabet', config.jugabet.staleMs);
store.setTtl('pimba', config.pimba.staleMs);
store.setTtl('duel', config.duel.staleMs);
store.setTtl('bingoemcasa', config.bingoemcasa.staleMs);
store.setLiveMaxAge(config.engine.liveMaxAgeMs, ['polymarket']);

/**
 * Casas com odds (motores de arbitragem) ligadas pelo ambiente. As fontes em si só são montadas
 * depois, quando o admin já disse quais casas estão desligadas (ver `configuredBooks`).
 */
const books: BookId[] = [];
if (config.simulator) {
  log.warn('modo SIMULADOR ativo: odds sintéticas, nenhuma casa real é consultada');
  books.push('polymarket', 'thunderpick', 'duel');
} else {
  if (config.polymarket.enabled) books.push('polymarket');
  if (config.thunderpick.enabled) books.push('thunderpick');
  if (config.duel.enabled) books.push('duel');
  if (config.bingoemcasa.enabled) books.push('bingoemcasa');
  if (config.altenar.enabled) books.push('altenar');
  if (config.spartans.enabled) books.push('spartans');
  if (config.cloudbet.enabled) books.push('cloudbet');
  // Sem a chave do feed sportsbook a casa fica só com a fonte "indisponível" avisando no painel.
  if (config.stake.enabled && !(config.stake.feed === 'sportsbook' && !config.stake.sportsbookKey)) books.push('stake');
  if (config.golazo.enabled) books.push('golazo');
  if (config.chute.enabled) books.push('chute');
  if (config.oddsturbo.enabled) books.push('oddsturbo');
  if (config.apexium.enabled) books.push('apexium');
  if (config.kalshi.enabled) books.push('kalshi');
  if (config.jugabet.enabled) books.push('jugabet');
  if (config.pimba.enabled) books.push('pimba');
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
  apexium: config.apexium.commissionPct,
  kalshi: config.kalshi.commissionPct,
  jugabet: config.jugabet.commissionPct,
  pimba: config.pimba.commissionPct,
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
const boostEnabled = !config.simulator && (config.stakeBoosts.enabled || config.play99.enabled || config.br365.enabled || config.trunfo.enabled || config.velvetspin.enabled || config.betarobet.enabled || config.betou.enabled || config.fut365.enabled || config.chute.enabled || config.oddsturbo.enabled || betbyBoostBooks.length > 0);
let boostEngine: BoostEngine | undefined;
if (boostEnabled) {
  boostEngine = new BoostEngine(store, {
    minProfitPct: config.engine.minProfitPct,
    maxLossPct: 0,
    confirmMs: config.engine.confirmMs,
    commissionPct,
    match: { threshold: config.engine.matchThreshold, maxStartDiffMs: config.engine.maxStartDiffMs },
    siteUrl: config.stakeBoosts.siteUrl,
    staleMs: Math.max(5 * 60_000, config.stakeBoosts.oddsIntervalMs * 4, config.play99.intervalMs * 2 + 60_000, config.br365.intervalMs * 2 + 60_000, config.trunfo.intervalMs * 2 + 60_000, config.velvetspin.intervalMs * 2 + 60_000, config.betarobet.intervalMs * 2 + 60_000, config.betou.intervalMs * 2 + 60_000, config.fut365.intervalMs * 2 + 60_000, config.chute.boostsIntervalMs * 2 + 60_000, config.oddsturbo.promosIntervalMs * 2 + 60_000, ...betbyBoostBooks.map((c) => c.boostsIntervalMs * 2 + 60_000)),
  });
  arbSources.push(boostEngine);
}

/**
 * Fontes de uma casa, criadas na hora (nada é montado antes de saber se a casa está ligada).
 * O painel de admin desliga uma casa parando estas fontes e apagando os dados; religar chama a
 * fábrica de novo em vez de reiniciar uma fonte parada (evita o laço antigo voltar em dobro).
 */
function createBookSources(book: string): Source[] {
  switch (book) {
    case 'simulator':
      return [new SimulatorSource(store)];
    case 'polymarket':
      return [new PolymarketSource(store, config.polymarket)];
    case 'thunderpick':
      return [new ThunderpickSource(store, { ...config.thunderpick, http: config.thunderpick.mode === 'http' ? httpClient('thunderpick') : undefined })];
    case 'duel':
      return [new BetbySource(store, config.duel)];
    case 'bingoemcasa': {
      // Múltiplas do dia do widget da Betby (públicas) na aba de promoções + Super Odds em banners.
      const list: Source[] = [];
      if (config.bingoemcasa.enabled) list.push(new BetbySource(store, { ...config.bingoemcasa, onPromos: (items) => setPromos('bingoemcasa', items) }));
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
        betbyBoosts.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, boostBook));
        betbyBoosts.on('listings', (items: PromoListing[]) => setPromos(boostBook, items));
        list.push(betbyBoosts);
      }
      return list;
    }
    case 'altenar':
      // Uma casa para todos os sites da Altenar (BR365, Trunfo, 99play, Velvet Spin, Betarobet): mesmas odds.
      return [new AltenarSource(store, { ...config.altenar, http: new HttpClient({ browser: config.http.browser, proxyUrl: config.http.proxyUrl, minGapMs: config.altenar.gapMs }, 'altenar') })];
    case 'spartans':
      return [new SpartansSource(store, { ...config.spartans, browser: config.http.browser })];
    case 'cloudbet':
      return [new CloudbetSource(store, config.cloudbet)];
    case 'stake': {
      const list: Source[] = [];
      if (config.stake.enabled) {
        const feed = config.stake.feed;
        if (feed === 'sportsbook' && !config.stake.sportsbookKey) {
          list.push(new UnavailableSource('stake', 'feed sportsbook: defina SPORTSBOOK_API_KEY com a chave fornecida pela Stake'));
        } else if (feed === 'sportsbook') {
          list.push(new StakeSportsbookSource(store, config.stake));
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
          list.push(new StakeSource(store, { ...config.stake, transport }));
        } else {
          // graphql: fetch direto (precisa de STAKE_ACCESS_TOKEN de uma sessão válida).
          list.push(new StakeSource(store, { ...config.stake, transport: undefined }));
        }
      }
      if (boostEnabled && config.stakeBoosts.enabled) {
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
          boostEngine?.setOffers(offers, 'stake');
          setPromos('stake', offers.map(stakeListing));
        });
        list.push(boostSource);
      }
      return list;
    }
    case 'golazo':
      return [new GolazoSource(store, config.golazo)];
    case 'apexium':
      return [new ApexiumSource(store, { ...config.apexium, browser: config.http.browser })];
    case 'kalshi':
      return [new KalshiSource(store, { ...config.kalshi, browser: config.http.browser })];
    case 'pimba': {
      const src = new PimbaSource(store, { ...config.pimba, http: new HttpClient({ browser: config.http.browser, proxyUrl: config.http.proxyUrl, minGapMs: config.pimba.gapMs }, 'pimba') });
      src.on('listings', (items: PromoListing[]) => setPromos('pimba', items));
      return [src];
    }
    case 'jugabet':
      return [new JugabetSource(store, { ...config.jugabet, http: new HttpClient({ browser: config.http.browser, proxyUrl: config.http.proxyUrl, minGapMs: config.jugabet.gapMs }, 'jugabet') })];
    case 'chute': {
      // Chute da Sorte: odds no motor de sure e as Super Odds (aumentadas) na mesma fonte.
      const src = new ChuteSource(store, { ...config.chute, boosts: true });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, 'chute'));
      src.on('listings', (items: PromoListing[]) => setPromos('chute', items));
      return [src];
    }
    case 'oddsturbo': {
      const src = new OddsTurboSource(store, { ...config.oddsturbo, promos: true });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, 'oddsturbo'));
      src.on('listings', (items: PromoListing[]) => setPromos('oddsturbo', items));
      return [src];
    }
    case 'play99': {
      const src = new Play99BoostSource({ ...config.play99, http: httpClient('play99') });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, 'play99'));
      src.on('listings', (items: PromoListing[]) => setPromos('play99', items));
      return [src];
    }
    case 'br365': {
      const src = new Play99BoostSource({ ...config.br365, book: 'br365', http: httpClient('br365') });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, 'br365'));
      src.on('listings', (items: PromoListing[]) => setPromos('br365', items));
      return [src];
    }
    case 'trunfo':
    case 'velvetspin':
    case 'betarobet':
    case 'betou': {
      // Super Odds dos outros sites da Altenar, cada um separado (as odds normais vêm da casa "altenar").
      const site = config[book];
      const src = new Play99BoostSource({ ...site, book, http: httpClient(book) });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, book));
      src.on('listings', (items: PromoListing[]) => setPromos(book, items));
      return [src];
    }
    case 'fut365': {
      const src = new Fut365BoostSource({ ...config.fut365, http: httpClient('fut365') });
      src.on('offers', (offers: BoostOffer[]) => boostEngine?.setOffers(offers, 'fut365'));
      src.on('listings', (items: PromoListing[]) => setPromos('fut365', items));
      return [src];
    }
    default:
      return [];
  }
}

/** Casas com fonte configurada neste processo: o admin liga/desliga estas (as outras são "sem fonte"). */
const configuredBooks: BookId[] = (() => {
  if (config.simulator) return [];
  const ids = new Set<BookId>();
  if (config.polymarket.enabled) ids.add('polymarket');
  if (config.thunderpick.enabled) ids.add('thunderpick');
  if (config.duel.enabled) ids.add('duel');
  if (config.bingoemcasa.enabled) ids.add('bingoemcasa');
  if (config.altenar.enabled) ids.add('altenar');
  if (config.spartans.enabled) ids.add('spartans');
  if (config.cloudbet.enabled) ids.add('cloudbet');
  if (config.stake.enabled) ids.add('stake');
  if (config.golazo.enabled) ids.add('golazo');
  if (config.chute.enabled) ids.add('chute');
  if (config.oddsturbo.enabled) ids.add('oddsturbo');
  if (config.apexium.enabled) ids.add('apexium');
  if (config.kalshi.enabled) ids.add('kalshi');
  if (config.jugabet.enabled) ids.add('jugabet');
  if (config.pimba.enabled) ids.add('pimba');
  if (boostEnabled) {
    if (config.stakeBoosts.enabled) ids.add('stake');
    if (config.play99.enabled) ids.add('play99');
    if (config.br365.enabled) ids.add('br365');
    if (config.trunfo.enabled) ids.add('trunfo');
    if (config.velvetspin.enabled) ids.add('velvetspin');
    if (config.betarobet.enabled) ids.add('betarobet');
    if (config.betou.enabled) ids.add('betou');
    if (config.fut365.enabled) ids.add('fut365');
    if (betbyBoostBooks.length) ids.add('bingoemcasa');
  }
  return [...ids];
})();

/** Fontes montadas agora, por casa (casa removida pelo admin nem monta fonte nenhuma). */
const bookSources = new Map<string, Source[]>();
const listSources = (): Source[] => [...bookSources.values()].flat();
const mountBook = (book: string): void => {
  const list = createBookSources(book);
  if (list.length) bookSources.set(book, list);
};

const valueScanner = new ValueScanner(store, allPairs, {
  ...config.ev,
  commissionPct,
  // Sem nenhum painel com a aba EV aberta, varre a cada 3s (as contagens da aba vão a cada 2s).
  watched: () => evSubscribed(),
  idleScanMs: 3_000,
});

const history = new OddsHistory(store);
const db = config.db.enabled ? await Persistence.open(config.db) : null;

/**
 * Pares marcados como "par errado" no painel: o matcher deixa de parear esses dois eventos.
 * Sem banco, a lista vale só até reiniciar.
 */
const blocked = new Map<string, BlockedPair>((db?.blockedPairs() ?? []).map((p) => [pairKey(p.a, p.b), p]));
/**
 * Eventos que estão em algum par bloqueado: o matcher consulta a lista para cada candidato (centenas
 * de milhares por rodada), e sem os dois eventos aqui nem monta a chave do par.
 */
let blockedEvents = new Set<string>();
const syncBlockedEvents = () => (blockedEvents = new Set([...blocked.values()].flatMap((p) => [p.a, p.b])));
syncBlockedEvents();
setPairBlocklist((a, b) => blockedEvents.has(a) && blockedEvents.has(b) && blocked.has(pairKey(a, b)));
/** Os motores só repareiam quando o conjunto de mercados muda: força um rematch. */
const rematchAll = () => {
  syncBlockedEvents();
  store.emit('keys');
};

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
const sourceStatus = () => listSources().map((s) => s.status());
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
    quotes: store.size,
    opportunities: arbSources.reduce((n, e) => n + e.list().length, 0),
    ev: valueScanner.list().length,
    promos: promos().length,
    persistence: !!db,
    sources: sourceStatus(),
  };
};

/** Casas removidas (admin ou DISABLED_BOOKS na primeira subida): nada delas é montado nem consultado. */
const disabledBooks = new Set<BookId>();

/** Login do painel (sem ele, só para uso local: AUTH_ENABLED=false). */
const auth = config.auth.enabled ? await AuthService.create(config.auth, systemInfo) : undefined;
if (auth) {
  // O painel é quem manda; o DISABLED_BOOKS do ambiente só semeia a primeira vez (banco sem a chave).
  const stored = auth.store.disabledBooks();
  const seed = stored ?? config.disabledBooks.filter((b): b is BookId => b in BOOK_NAMES);
  if (!stored && seed.length) auth.store.setDisabledBooks(seed);
  for (const b of seed) if (b in BOOK_NAMES) disabledBooks.add(b as BookId);
  auth.sourceBooks = () => configuredBooks;
  auth.onBooksToggle = applyDisabledBooks;
} else {
  for (const b of config.disabledBooks) if (b in BOOK_NAMES) disabledBooks.add(b as BookId);
}
// Assinatura em cripto: precisa do login (as contas pagas vivem no mesmo banco).
const billing = auth ? new BillingService(auth, config.billing) : undefined;
billing?.start();

/** Bot das aumentadas (opcional, cada usuário liga o dele): contas dos sites da Altenar. */
const botSites: BotSite[] = (['play99', 'br365', 'trunfo', 'velvetspin', 'betarobet', 'betou'] as const).map((book) => ({
  book,
  name: bookName(book),
  siteUrl: config[book].siteUrl.replace(/\/+$/, ''),
  apiBase: book === 'velvetspin' ? config.bot.velvetspinApi : config.bot.siteApi,
  integration: config[book].integration,
  widgetBase: config[book].apiBase,
}));
let bot: BoostBot | undefined;
/** Cliente do Sofascore (token do captcha preso à sessão): o modelo e o ao vivo em tempo real usam o mesmo. */
let sofaClient: Sofascore | undefined;
if (config.bot.enabled) {
  try {
    const secret = config.bot.secret || config.auth.secret || auth?.store.storedSecret() || (config.production ? '' : 'dev-local');
    if (!secret) throw new Error('sem BOT_SECRET nem segredo de sessão');
    if (!config.bot.secret && config.production) log.warn('BOT_SECRET não definido: as senhas do bot são cifradas com o segredo das sessões');
    const botStore = await BotStore.open(config.bot.dbPath, secret);
    bot = new BoostBot(
      botStore,
      botSites,
      () => promos(),
      () => new HttpClient({ browser: config.http.browser, proxyUrl: config.bot.proxyUrl, minGapMs: config.bot.gapMs }, 'bot'),
      config.bot,
      config.bot.modelIntervalMs > 0
        ? new BoostAnalyzer(
            new HttpClient({ browser: config.http.browser, proxyUrl: config.bot.modelProxyUrl || undefined, minGapMs: 300 }, 'modelo'),
            (book) => {
              const s = botSites.find((x) => x.book === book);
              return s && { base: s.widgetBase, integration: s.integration, siteUrl: s.siteUrl };
            },
            // O token do Sofascore fica preso à sessão: um cliente só para ele.
            config.bot.captchaKey
              ? // Até 6 juntas (o histórico de um jogo pede ~50: estatísticas dos últimos 10 jogos de cada time).
                (sofaClient = new Sofascore(new HttpClient({ browser: config.http.browser, proxyUrl: config.bot.modelProxyUrl || undefined, concurrency: 6, minGapMs: 60 }, 'sofascore'), config.bot.captchaKey))
              : undefined,
            (id) => boostEngine?.consensus(id) ?? null,
          )
        : undefined,
    );
    bot.start();
  } catch (err) {
    log.error('bot das aumentadas desligado', err);
  }
}
const botOff = { error: 'bot desligado neste servidor' };
if (!auth) log.warn('login DESLIGADO (AUTH_ENABLED=false): painel e API abertos para quem alcançar a porta');
else if (!config.auth.secret && config.production) log.warn('AUTH_SECRET não definido: usando o segredo guardado no banco de usuários (defina um no Railway)');

/** Ao vivo em tempo real da aba Resultados (websocket do Sofascore -> websocket do painel). */
let liveBoard: LiveBoard | undefined;
/** Painéis com a aba Resultados aberta (preferência `botLive`): o ao vivo só roda para eles. */
function updateLive(): void {
  if (!liveBoard) return;
  const users = new Set<number>();
  server.eachClient((c) => {
    if (c.prefs.botLive === '1') users.add(c.userId ?? 0);
  });
  liveBoard.watch(users);
}

const server = startServer({
  port: config.port,
  host: config.host,
  auth,
  billing,
  // Promoções para o alerta do Discord, que roda em outro serviço do Railway (.railway/discord-alerts.ts).
  internal: {
    token: config.internalToken,
    routes: {
      // Termômetro do processo (event loop, GC, fila por rótulo); `?reset` zera a janela.
      perf: (q) => perfSnapshot(q.has('reset')),
      // Cópia da loja para conferir com dados reais se uma mudança no pareamento/grupos dá o mesmo
      // resultado (`comparar-motores.mts` da skill otimizar-sure-bot). Só o que o pareamento e os
      // grupos leem. São ~20 MB de JSON e ~0,2 s de event loop: uso manual, de vez em quando. Pelo
      // inspector (`queryObjects`) a mesma cópia travava o processo por ~8 s.
      quotes: () => ({
        at: Date.now(),
        opts: { matchThreshold: config.engine.matchThreshold, maxStartDiffMs: config.engine.maxStartDiffMs },
        books,
        quotes: [...store.values()].map((q) => ({
          key: q.key,
          eventKey: q.eventKey,
          book: q.book,
          game: q.game,
          teamA: q.teamA,
          teamB: q.teamB,
          startTime: q.startTime,
          league: q.league,
          eventName: q.eventName,
          market: q.market,
          oddsA: q.oddsA,
          oddsB: q.oddsB,
          oddsDraw: q.oddsDraw,
        })),
      }),
      promos: () => {
        const list = promos();
        const analyses = bot?.alertAnalyses(list);
        return {
          promos: list.map((p, i) => {
            const a = analyses?.[i];
            // Fora do JSON (undefined) quando não há modelo: o alerta volta a avisar só pela odd.
            const blocked = bot?.alertBlock(p, a ?? null);
            return { ...p, book: baseBook(p.book), bookName: bookName(baseBook(p.book) as BookId), analysis: a === 'pending' || !a ? null : alertView(a), analyzing: a === 'pending', blocked };
          }),
        };
      },
    },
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
      disabledBooks: [...disabledBooks],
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
    if (liveBoard && c.prefs.botLive === '1') items.push({ type: 'bot-live', items: liveBoard.board(c.userId ?? 0), full: true });
    return items.length ? { type: 'batch', items } : undefined;
  },
  onClients: () => {
    updateDemand();
    updateLive();
  },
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
    bot: (_p, v) => bot?.view(v.userId, v.hidden) ?? botOff,
    report: (params, v) => {
      if (!db) return { error: 'persistência desativada (DB_ENABLED=false ou Node sem node:sqlite)' };
      const hours = Math.min(24 * 90, Math.max(1, Number(params.get('hours')) || 24));
      return db.report(Date.now() - hours * 3_600_000, Date.now(), v.hidden.size ? (books) => booksHidden(v.hidden, books) : undefined);
    },
  },
  post: {
    'bot-settings': (body, _p, v) => bot?.saveSettings(v.userId, body) ?? botOff,
    'bot-account-add': (body, _p, v) => bot?.addAccount(v.userId, body, v.hidden) ?? botOff,
    'bot-account-update': (body, _p, v) => bot?.updateAccount(v.userId, body) ?? botOff,
    'bot-account-test': (body, _p, v) => bot?.testAccount(v.userId, body) ?? botOff,
    'bot-accounts-refresh': (_body, _p, v) => bot?.refreshAccounts(v.userId) ?? botOff,
    'bot-results': (body, _p, v) => bot?.results(v.userId, (body ?? {}) as Record<string, unknown>) ?? botOff,
    'bot-account-remove': (body, _p, v) => bot?.removeAccount(v.userId, body) ?? botOff,
    'bot-deposit': (body, _p, v) => bot?.deposit(v.userId, body) ?? botOff,
    'bot-deposit-status': (body, _p, v) => bot?.depositStatus(v.userId, body) ?? botOff,
    'bot-withdraw': (body, _p, v) => bot?.withdraw(v.userId, body) ?? botOff,
    'bot-pick': (body, _p, v) => bot?.pick(v.userId, body) ?? botOff,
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
if (bot) {
  const b = bot;
  // Casa fechou aposta pega: o painel do dono mostra o green/red e o saldo novo na hora.
  b.onSettled = (userId, ev) => server.broadcastEach((c) => ((c.userId ?? 0) === userId ? { type: 'bot-settled', ...ev } : undefined));
  if (sofaClient && config.bot.captchaKey) {
    // Cliente próprio do ao vivo (sessão separada da análise e sem fila: os jogos saem juntos).
    const liveSofa = new Sofascore(new HttpClient({ browser: config.http.browser, proxyUrl: config.bot.modelProxyUrl || undefined, parallel: true, timeoutMs: 8_000 }, 'sofascore-ao-vivo'), config.bot.captchaKey);
    liveBoard = new LiveBoard(
      (u) => b.liveBets(u),
      liveSofa,
      new SofaLive(),
      (userId, items) => server.broadcastEach((c) => (c.prefs.botLive === '1' && (c.userId ?? 0) === userId ? { type: 'bot-live', items } : undefined)),
      // Bateu/estourou: green/red na hora no painel (e no saldo); jogo acabou: confere na casa.
      { onDecided: (items) => b.decided(items) },
    );
  }
}

/**
 * O admin ligou/desligou casas: desliga as fontes e apaga tudo o que veio delas (odds, promoções,
 * aumentadas, EV) na hora; ao religar, monta fontes novas e volta a consultar.
 */
async function applyDisabledBooks(next: string[]): Promise<void> {
  const want = new Set<BookId>(next.filter((b): b is BookId => b in BOOK_NAMES));
  const off = [...want].filter((b) => !disabledBooks.has(b));
  const on = [...disabledBooks].filter((b) => !want.has(b));
  disabledBooks.clear();
  for (const b of want) disabledBooks.add(b);
  for (const book of off) {
    const running = bookSources.get(book) ?? [];
    bookSources.delete(book);
    await Promise.allSettled(running.map((s) => Promise.resolve(s.stop())));
    clearBookData(book);
    log.info(`casa removida pelo admin: ${bookName(book)} (${running.length} fonte(s) parada(s))`);
  }
  for (const book of on) {
    if (!configuredBooks.includes(book)) continue;
    store.setAvailable(book, true);
    mountBook(book);
    for (const s of bookSources.get(book) ?? []) {
      Promise.resolve(s.start()).catch((err) => log.error(`falha ao iniciar ${s.name}`, err));
    }
    log.info(`casa religada pelo admin: ${bookName(book)}`);
  }
  if (off.length || on.length) server.dropClients(() => true);
}

/** Apaga odds, promoções, aumentadas e EV de uma casa (nada dela fica em memória nem no painel). */
function clearBookData(book: BookId): void {
  const removed = store.removeBook(book);
  store.setAvailable(book, false);
  // Aumentadas: a casa e a variante `_boost` (ex.: Bingo em Casa) saem do motor.
  boostEngine?.setOffers([], book);
  boostEngine?.setOffers([], `${book}_boost`);
  // Promoções: listas da casa (chave da fonte) e itens dela em qualquer lista.
  let changed = false;
  for (const [key, items] of promoListings) {
    if (baseBook(key) === book) {
      promoListings.delete(key);
      changed = true;
      continue;
    }
    const keep = items.filter((p) => baseBook(p.book) !== book);
    if (keep.length !== items.length) {
      promoListings.set(key, keep);
      changed = true;
    }
  }
  if (changed) onPromos();
  // Motores reavaliam agora (sem esperar a varredura) e o EV é reescaneado no mesmo instante.
  for (const e of engines) e.evaluate();
  threeWay.evaluate();
  boostEngine?.evaluate();
  valueScanner.scan();
  evItems = undefined;
  evSent.clear();
  log.info(`${removed} odds de ${bookName(book)} apagadas`);
}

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
// Atraso do event loop e pausas do GC para `/internal/perf` (custo: um timer de 10 ms).
startPerfStats();

// Casas exclusivas mudaram no admin: os painéis afetados reconectam e recebem o snapshot com o acesso novo.
if (auth) auth.onAccessChange = (users) => server.dropClients((c) => (users === 'all' ? !c.admin : c.userId != null && users.includes(c.userId)));

// A lista de promoções é pequena e muda a cada varredura das fontes (minutos): vai inteira.
let promosSig = '';
onPromos = () => {
  const list = promos();
  const sig = JSON.stringify(list, (k, v) => (k === 'updatedAt' ? undefined : v));
  if (sig === promosSig) return;
  promosSig = sig;
  bot?.kick();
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
  // Sem painel aberto não há para quem mandar (a contagem de pares percorria todos os motores).
  if (!server.clientCount()) return;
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

// Monta só as casas ligadas: casa removida (admin ou DISABLED_BOOKS) nem cria fonte, nenhuma
// requisição é feita e nada dela chega ao painel.
if (config.simulator) mountBook('simulator');
for (const book of configuredBooks) if (!disabledBooks.has(book)) mountBook(book);
if (disabledBooks.size) log.info(`casas removidas (sem consulta nem dados): ${[...disabledBooks].map(bookName).join(', ')}`);
for (const s of listSources()) {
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
  bot?.stop();
  auth?.close();
  await Promise.allSettled(listSources().map((s) => s.stop()));
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
