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
import { pairKey, setPairBlocklist } from './matching/matcher.js';
import { PairJudge } from './matching/pairJudge.js';
import { LlmClient } from './core/llm.js';
import { isAnchor } from './engine/ArbitrageEngine.js';
import { startServer } from './server.js';
import { AuthService } from './auth/AuthService.js';
import { BetbySource } from './sources/betby.js';
import { CloudbetSource } from './sources/cloudbet.js';
import { GolazoSource } from './sources/golazo.js';
import { PolymarketSource } from './sources/polymarket.js';
import { SimulatorSource } from './sources/simulator.js';
import { StakeSportsbookSource } from './sources/stakeSportsbook.js';
import { StakeSource } from './sources/stake.js';
import { StakePageTransport } from './sources/stakeBrowser.js';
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
    if (config.thunderpick.mode === 'browser' && config.noBrowser) {
      sources.push(new UnavailableSource('thunderpick', 'sem navegador: use THUNDERPICK_MODE=http para consultar a API da Thunderpick por HTTP'));
    } else {
      sources.push(new ThunderpickSource(store, { ...config.thunderpick, http: config.thunderpick.mode === 'http' ? httpClient('thunderpick') : undefined }));
      books.push('thunderpick');
    }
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
  if (config.cloudbet.enabled) {
    sources.push(new CloudbetSource(store, config.cloudbet));
    books.push('cloudbet');
  }
  if (config.stake.enabled) {
    // Sem navegador, a Stake só pela API oficial de sportsbook (com a chave que a Stake fornece).
    const feed = config.noBrowser && config.stake.feed === 'browser' ? 'sportsbook' : config.stake.feed;
    if (feed === 'sportsbook' && config.noBrowser && !config.stake.sportsbookKey) {
      sources.push(new UnavailableSource('stake', 'sem navegador, as odds da Stake vêm da API oficial (sportsbook-api.stake.com): defina SPORTSBOOK_API_KEY com a chave fornecida pela Stake'));
    } else if (feed === 'sportsbook') sources.push(new StakeSportsbookSource(store, config.stake));
    else if (feed === 'http') {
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
    } else {
      // browser: mesma janela/perfil do navegador das aumentadas, na aba da Stake.
      const { browserPath, cdpPort, profileDir, startUrl } = config.stakeBoosts;
      const transport =
        config.stake.feed === 'browser'
          ? new StakePageTransport({ browserPath, cdpPort, profileDir, startUrl, path: '/_api/v1/graphql', lang: config.stake.lang, minGapMs: config.stake.browserGapMs })
          : undefined;
      sources.push(new StakeSource(store, { ...config.stake, transport }));
    }
    if (!(feed === 'sportsbook' && config.noBrowser && !config.stake.sportsbookKey)) books.push('stake');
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
};

// Um motor por par de casas: cada oportunidade combina as duas pernas mais favoráveis entre elas.
const engines: ArbitrageEngine[] = [];
for (let i = 0; i < books.length; i++) {
  for (let j = i + 1; j < books.length; j++) {
    engines.push(
      new ArbitrageEngine(
        store,
        { ...config.engine, commissionPct },
        books[i],
        books[j],
      ),
    );
  }
}

// Toda operação usa casas diferentes em cada perna: a arbitragem dentro da própria Polymarket
// (PolymarketSelfArb, SIM + NÃO do mesmo mercado) fica desligada.
// 1X2 do futebol: melhor casa/empate/fora entre todas as casas pareadas (3 pernas).
const threeWay = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), {
  minProfitPct: config.engine.minProfitPct,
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
const boostEnabled = !config.simulator && (config.stakeBoosts.enabled || config.play99.enabled || config.br365.enabled || config.fut365.enabled || !!chute || !!oddsturbo || (config.bingoemcasa.enabled && config.bingoemcasa.boostsEnabled));
if (boostEnabled) {
  const boostEngine = new BoostEngine(store, {
    minProfitPct: config.engine.minProfitPct,
    confirmMs: config.engine.confirmMs,
    commissionPct,
    match: { threshold: config.engine.matchThreshold, maxStartDiffMs: config.engine.maxStartDiffMs },
    siteUrl: config.stakeBoosts.siteUrl,
    staleMs: Math.max(5 * 60_000, config.stakeBoosts.oddsIntervalMs * 4, config.play99.intervalMs * 2 + 60_000, config.br365.intervalMs * 2 + 60_000, config.fut365.intervalMs * 2 + 60_000, config.chute.boostsIntervalMs * 2 + 60_000, config.oddsturbo.promosIntervalMs * 2 + 60_000, config.bingoemcasa.boostsIntervalMs * 2 + 60_000),
  });
  arbSources.push(boostEngine);
  if (config.stakeBoosts.enabled) {
    const addStakeBoosts = (transport?: StakeHttpTransport) => {
      const boostSource = new StakeBoostSource({ ...config.stakeBoosts, transport });
      boostSource.on('offers', (offers: BoostOffer[]) => {
        boostEngine.setOffers(offers, 'stake');
        setPromos('stake', offers.map(stakeListing));
      });
      sources.push(boostSource);
    };
    if (config.stakeBoosts.feed === 'http') {
      // HTTP puro com fingerprint de navegador (impit): passa pelo Kasada, sem navegador e sem login.
      addStakeBoosts(new StakeHttpTransport({
        url: config.stakeBoosts.apiUrl,
        lang: 'br',
        browser: config.http.browser,
        minGapMs: config.http.gapMs,
        proxyUrl: config.http.proxyUrl,
      }));
    } else if (config.noBrowser) {
      sources.push(new UnavailableSource('stake_boost', 'sem navegador e STAKE_BOOSTS_FEED=browser: use STAKE_BOOSTS_FEED=http para consultar as aumentadas por API'));
    } else {
      addStakeBoosts();
    }
  }
  if (config.play99.enabled) {
    // feed http = widget da Altenar por HTTP com fingerprint (impit); browser = aba própria.
    const { browserPath, cdpPort, profileDir } = config.stakeBoosts;
    const play99 = new Play99BoostSource({
      ...config.play99,
      browserPath,
      cdpPort,
      profileDir,
      startUrl: `${config.play99.siteUrl}/sports`,
      http: config.play99.feed === 'http' ? httpClient('play99') : undefined,
    });
    play99.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'play99'));
    play99.on('listings', (list: PromoListing[]) => setPromos('play99', list));
    sources.push(play99);
  }
  if (config.br365.enabled) {
    const { browserPath, cdpPort, profileDir } = config.stakeBoosts;
    const br365 = new Play99BoostSource({
      ...config.br365,
      book: 'br365',
      browserPath,
      cdpPort,
      profileDir,
      startUrl: `${config.br365.siteUrl}/sports`,
      http: config.br365.feed === 'http' ? httpClient('br365') : undefined,
    });
    br365.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'br365'));
    br365.on('listings', (list: PromoListing[]) => setPromos('br365', list));
    sources.push(br365);
  }
  if (config.fut365.enabled) {
    const { browserPath, cdpPort, profileDir } = config.stakeBoosts;
    const fut365 = new Fut365BoostSource({
      ...config.fut365,
      browserPath,
      cdpPort,
      profileDir,
      startUrl: `${config.fut365.siteUrl}/`,
      http: config.fut365.feed === 'http' ? httpClient('fut365') : undefined,
    });
    fut365.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'fut365'));
    fut365.on('listings', (list: PromoListing[]) => setPromos('fut365', list));
    sources.push(fut365);
  }
  if (config.bingoemcasa.enabled && config.bingoemcasa.boostsEnabled) {
    const { browserPath, cdpPort, profileDir } = config.stakeBoosts;
    const bc = config.bingoemcasa;
    const bingoBoosts = new BetbyBoostSource({
      book: 'bingoemcasa',
      siteUrl: bc.siteUrl,
      sportsPath: bc.sportsPath,
      intervalMs: bc.boostsIntervalMs,
      samplesDir: bc.boostsSamplesDir,
      browserPath,
      cdpPort,
      profileDir,
      startUrl: `${bc.siteUrl}${bc.sportsPath}`,
      apiBase: bc.apiBase,
      brandId: bc.brandId,
      lang: bc.lang,
      bannersUrl: bc.boostsBannersUrl || `${bc.promoApi.replace(/\/api\/v1$/, '/api/v2')}/promo/banners/brand/${bc.brandId}/${bc.promoLang}`,
      http: bc.boostsFeed === 'http' ? httpClient('bingoemcasa_boost') : undefined,
    });
    bingoBoosts.on('offers', (offers: BoostOffer[]) => boostEngine.setOffers(offers, 'bingoemcasa_boost'));
    bingoBoosts.on('listings', (list: PromoListing[]) => setPromos('bingoemcasa_boost', list));
    sources.push(bingoBoosts);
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

const valueScanner = new ValueScanner(store, () => engines.flatMap((e) => e.matchedPairs()), {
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

/** Cada linha de EV ganha o evento da casa e o score do pareamento direto com a melhor odd. */
const withPairing = (bets: ValueBet[]): ValueBet[] => {
  const scores = new Map<string, number>();
  for (const p of engines.flatMap((e) => e.matchedPairs())) scores.set(pairKey(p.leftKey, p.rightKey), p.score);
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

/** Eventos com oportunidade aberta: as fontes consultam esses mais rápido. */
const refreshHotEvents = () => {
  const keys = new Set<string>();
  for (const a of arbSources) for (const o of a.list()) for (const l of o.legs) keys.add(eventKeyOf(l.key));
  hotEvents.set(keys);
};

const opportunities = (): Opportunity[] =>
  arbSources
    .flatMap((e) => e.list())
    .sort((a, b) => b.profitPct - a.profitPct)
    .map(withAges);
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
    opportunities: opportunities().length,
    ev: evList().length,
    promos: promos().length,
    persistence: !!db,
    sources: sourceStatus(),
  };
};

/** Login do painel (sem ele, só para uso local: AUTH_ENABLED=false). */
const auth = config.auth.enabled ? await AuthService.create(config.auth, systemInfo) : undefined;
if (!auth) log.warn('login DESLIGADO (AUTH_ENABLED=false): painel e API abertos para quem alcançar a porta');
else if (!config.auth.secret && config.production) log.warn('AUTH_SECRET não definido: usando o segredo guardado no banco de usuários (defina um no Railway)');

const server = startServer({
  port: config.port,
  host: config.host,
  auth,
  publicDir: path.join(rootDir, 'public'),
  snapshot: () => ({
    type: 'snapshot',
    opportunities: opportunities(),
    ev: evList(),
    sources: sourceStatus(),
    health: health.list(),
    pairs: pairCount(),
    persistence: !!db,
    blocked: [...blocked.values()],
    taken: db?.takenIds() ?? [],
    promos: promos(),
    fx: fx.get(),
  }),
  api: {
    opportunities,
    ev: evList,
    pairs: () => engines.flatMap((e) => e.listPairs()),
    quotes: () => store.all(),
    sources: sourceStatus,
    history: (params) => history.get((params.get('keys') ?? '').split(',').filter(Boolean).slice(0, 100)),
    health: () => health.list(),
    taken: () => db?.takenIds() ?? [],
    blocked: () => [...blocked.values()].sort((x, y) => y.blockedAt - x.blockedAt),
    report: (params) => {
      if (!db) return { error: 'persistência desativada (DB_ENABLED=false ou Node sem node:sqlite)' };
      const hours = Math.min(24 * 90, Math.max(1, Number(params.get('hours')) || 24));
      return db.report(Date.now() - hours * 3_600_000);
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
for (const engine of arbSources) {
  engine.on('opportunity', (opp: Opportunity) => {
    server.broadcast({ type: 'opportunity', opportunity: withAges(opp) }, `opp:${opp.id}`);
    refreshHotEvents();
    if (opp.status !== 'confirmed') return;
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
    server.broadcast({ type: 'closed', id, reason }, `opp:${id}`);
    refreshHotEvents();
    db?.closeDetected(id, reason);
  });
  engine.start();
}
setInterval(() => {
  const min = Date.now() - LOG_FORGET_MS;
  for (const [id, l] of logged) if (l.at < min) logged.delete(id);
}, 60_000);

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
const evSignature = (bet: ValueBet) =>
  JSON.stringify(bet, (k, v) => {
    if (k === 'updatedAt') return undefined;
    if (k === 'frozenMs') return v === undefined ? undefined : true;
    if (k === 'warnings') return (v as string[]).map((w) => w.replace(/há \d+s/, 'há'));
    return v;
  });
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
function pushEv(): void {
  evTimer = undefined;
  const raw = evLatest;
  evLatest = undefined;
  if (!raw) return;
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
  if (upsert.length || remove.length) server.broadcast({ type: 'ev-delta', upsert, remove });
}
valueScanner.start();

// A lista de promoções é pequena e muda a cada varredura das fontes (minutos): vai inteira.
let promosSig = '';
onPromos = () => {
  const list = promos();
  const sig = JSON.stringify(list, (k, v) => (k === 'updatedAt' ? undefined : v));
  if (sig === promosSig) return;
  promosSig = sig;
  server.broadcast({ type: 'promos', promos: list }, 'promos');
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
    for (const p of engines.flatMap((e) => e.matchedPairs())) {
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
  server.broadcastEach((client) => ({ ...base, ages: client.watch ? legAges(client.watch) : (all ??= legAges()) }));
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
  auth?.close();
  await Promise.allSettled(sources.map((s) => s.stop()));
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
