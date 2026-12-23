import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { breather } from '../core/workQueue.js';
import { detectGame } from '../matching/normalize.js';
import { Ewma } from '../core/Health.js';
import { derivedQuoteFields, isHalfLine, isMapNumber, marketKey, sameMarket, WINNER } from '../core/markets.js';
import { isSport } from '../core/sports.js';
import { parseBetbyCombos, type BetbyWidget, type BetbyWidgetLeg, type ResolvedLeg } from './betbyCombos.js';
import { BROWSER_UA, describeHttpError } from './httpError.js';
import { NetStats } from './netStats.js';
import type { BookId, Game, MarketSpec, PromoListing, Quote, Source, SourceStatus } from '../types.js';

/**
 * Casas que usam o sportsbook white-label da Betby (ex: Duel.com).
 *
 * O widget consome um feed JSON público (API v5), uma corrente em que cada resposta diz a próxima:
 *  - `GET {api}/v5/{live|prematch}/brand/{brand}/{lang}/0` -> `version` do snapshot
 *  - `GET .../{version}` -> snapshot (sports, categories, tournaments, events) e a `version` seguinte
 *  - `GET .../{version}` -> delta com os eventos alterados e a `version` seguinte, sem fim. Na ponta o
 *    servidor segura a resposta até haver novidade (~1 s ao vivo, ~5 s no pré-jogo)
 * Falhou? Pede a mesma `version` de novo: nenhum delta se perde. `version` vazia = recomeçar do 0.
 *
 * NÃO volte para a v4 com `version + Date.now()`: ela ainda responde 200, mas com deltas atrasados mais
 * de um minuto. Medido em 23/12/2026 contra a consulta do jogo: ~60% das linhas ao vivo erradas (na v5, 0,7%).
 *
 * O snapshot só traz os 3 a 6 mercados principais de cada jogo. Os demais (ambas marcam, empate
 * anula, 1º tempo, 1º quarto, 1º set, kills...) vêm da consulta do jogo (só existe na v4):
 *  - `GET {api}/v4/{live|prematch}/brand/{brand}/event/{lang}/{id}` -> todos os mercados dele
 * e dali em diante os deltas os mantêm em dia (eles trazem qualquer mercado que mudou; `null` = saiu).
 * Essa rota tem limite por IP (503 `rl-oth` perto de 150 consultas em ~5 min, separado do feed): uma
 * consulta por vez, com ritmo dividido entre as casas.
 *
 * Mercados seguem os IDs do Sportradar: 186 = "Winner" (2 vias), outcomes 4 = casa, 5 = fora.
 */

interface BetbyOutcome {
  k: string;
  b?: number;
}

type BetbyMarkets = Record<string, Record<string, Record<string, BetbyOutcome>>>;

export interface BetbyEvent {
  desc?: {
    scheduled: number;
    type: string;
    virtual?: boolean;
    slug: string;
    sport: string;
    category: string;
    tournament: string;
    competitors: Array<{ id: string; name: string }>;
  };
  markets?: BetbyMarkets;
  state?: { status: number; match_status?: number };
}

interface Named {
  name: string;
  slug: string;
  sport_id?: string;
  category_id?: string;
}

interface Chunk {
  /** Próxima `version` a pedir */
  version: number;
  snapshot_complete?: boolean;
  /** epoch ms em que o servidor montou a resposta */
  generated?: number;
  sports?: Record<string, Named>;
  categories?: Record<string, Named>;
  tournaments?: Record<string, Named>;
  events?: Record<string, BetbyEvent | null>;
}

interface Feed {
  name: 'live' | 'prematch';
  intervalMs: number;
  /** Próximo elo da corrente; ausente = recomeçar do snapshot */
  next?: number;
  /** Último recomeço */
  startedAt: number;
  /** De quanto em quanto tempo recomeçar: tira jogo encerrado que saiu sem aviso */
  restartMs: number;
  events: Map<string, BetbyEvent>;
}

/** Mercados de um jogo que o snapshot não traz: consulta do jogo + deltas. */
interface Details {
  /** Feed de onde vieram: ao virar ao vivo, os do pré-jogo não valem mais */
  feed: Feed['name'];
  /** Última consulta do jogo (0 = ainda não consultado, ou a confiança se perdeu) */
  at: number;
  /** A última consulta não trouxe nenhum mercado extra */
  empty?: boolean;
  /** id do mercado -> valor (`null` = saiu) e quando o servidor o gerou */
  markets: Map<string, { value: BetbyMarkets[string] | null; at: number }>;
}

export interface BetbyOptions {
  book: BookId;
  apiBase: string;
  brandId: string;
  siteUrl: string;
  /** Rota da página de esportes no site (o widget abre o jogo por `?bt-path=`) */
  sportsPath?: string;
  lang: string;
  liveIntervalMs: number;
  prematchIntervalMs: number;
  /** Consulta de cada jogo (mercados fora do snapshot): intervalo mínimo entre duas. 0/ausente = desligada */
  detailsGapMs?: number;
  /** Só jogos que começam nas próximas horas */
  detailsHours?: number;
  /**
   * API do widget de promoções da Betby (ex.: `https://api-j-…sptpub.com/api/v1`): com ela, a fonte
   * também lê a "Múltipla do dia" (pública, sem login) e entrega em `onPromos`.
   */
  promoApi?: string;
  promoLang?: string;
  promoIntervalMs?: number;
  onPromos?: (list: PromoListing[]) => void;
}

/** sport_id da Betby -> modalidade */
export const BETBY_SPORT_IDS: Record<string, Game> = {
  '109': 'cs2',
  '110': 'lol',
  '111': 'dota2',
  '121': 'overwatch',
  '125': 'r6',
  '134': 'hok',
  '194': 'valorant',
  '201': 'mlbb',
};

/** sport_id da Betby -> esporte tradicional (aba "Esportes") */
export const BETBY_TRADITIONAL_SPORT_IDS: Record<string, Game> = {
  '1': 'soccer',
  '2': 'basketball',
  '3': 'baseball',
  '5': 'tennis',
  '16': 'american_football',
  '10': 'boxing',
  '117': 'mma',
};

/**
 * Mercados Sportradar dos esportes tradicionais. Basquete, futebol americano e beisebol usam as
 * versões "incluindo prorrogação/entradas extras" (219/223/225, 251/256/258): as de tempo
 * regulamentar (1/16/18) têm outra regra e não podem ser cruzadas com as das outras casas.
 * Tênis: handicap/total de games (187/189); os de sets (188/314) têm outra unidade e ficam de fora.
 */
interface SportMarketIds {
  /** 2 vias, outcomes 4/5 */
  winner?: string;
  /** 3 vias (1X2), outcomes 1 = casa, 2 = empate, 3 = fora */
  winner3?: string;
  /** `hcp=<linha da casa>`, outcomes 1714/1715 */
  hcp?: string;
  /** `total=<linha>`, outcomes 12 = mais, 13 = menos */
  tot?: string;
  /** Specifier exigido (ex.: só o 1º quarto) */
  only?: string;
}
const SPORT_MARKETS: Partial<Record<Game, SportMarketIds>> = {
  soccer: { winner3: '1', hcp: '16', tot: '18' },
  basketball: { winner: '219', hcp: '223', tot: '225' },
  american_football: { winner: '219', hcp: '223', tot: '225' },
  baseball: { winner: '251', hcp: '256', tot: '258' },
  tennis: { winner: '186', hcp: '187', tot: '189' },
  boxing: { winner: '186' },
  mma: { winner: '186' },
};
/** 1º tempo (futebol, basquete, futebol americano): 1X2 (60), handicap (66), total (68) */
const H1: SportMarketIds = { winner3: '60', hcp: '66', tot: '68' };
/** 1º quarto (`quarternr=1`): 1X2 (235), handicap (303), total (236) */
const Q1: SportMarketIds = { winner3: '235', hcp: '303', tot: '236', only: 'quarternr=1' };
/** 1º set do tênis (`setnr=1`): vencedor (202), handicap (203) e total (204) de games */
const SET1: SportMarketIds = { winner: '202', hcp: '203', tot: '204', only: 'setnr=1' };
/** Resultado no tempo regulamentar (basquete/futebol americano): 1X2, outcomes 1/2/3 */
const REGULATION_RESULT_MARKET = '1';
/** Ambas marcam: outcomes 74 = sim, 76 = não */
const BTTS_MARKET = '29';
/** Ambas marcam no 1º tempo */
const BTTS_H1_MARKET = '75';
/** Empate anula: outcomes 4 = casa, 5 = fora */
const DNB_MARKET = '11';

/**
 * Mercados com `period`, `btts` e `dnb` só saem quando o núcleo (markets.ts) já os distingue na
 * chave e no pareamento; senão um total do 1º tempo cruzaria com o do jogo inteiro (e btts com
 * dnb), gerando arbitragem falsa. Checado uma vez, liga sozinho quando o núcleo der suporte.
 */
export const PERIOD_SAFE =
  marketKey({ type: 'total', line: 1.5, period: 'h1' }) !== marketKey({ type: 'total', line: 1.5 }) &&
  !sameMarket({ type: 'total', line: 1.5, period: 'h1' }, { type: 'total', line: 1.5 }) &&
  // O vencedor usa a própria eventKey como chave: o de um período precisa de outra.
  derivedQuoteFields('e', { type: 'winner', period: 'set1' }, 'a', 'b').key !== 'e';
/** `result3` só sai quando o núcleo lhe dá chave própria (senão colidiria com o vencedor). */
export const RESULT3_SAFE =
  marketKey({ type: 'result3' }) !== marketKey({ type: 'winner' }) &&
  marketKey({ type: 'result3', period: 'h1' }) !== marketKey({ type: 'result3' }) &&
  !sameMarket({ type: 'result3' }, { type: 'winner' });
export const PROPS_SAFE =
  marketKey({ type: 'btts' }) !== marketKey({ type: 'dnb' }) &&
  marketKey({ type: 'btts' }) !== 'win' &&
  marketKey({ type: 'dnb' }) !== 'win';

/** Espera máxima entre dois elos: quem dá o ritmo é o servidor, que segura a resposta. */
const MAX_GAP_MS = 250;
/** Elos lidos num recomeço até alcançar o presente (o snapshot tem até ~1 min de idade). */
const MAX_CATCH_UP = 80;
/** Elo gerado há menos que isto = alcançou o presente. */
const CAUGHT_UP_MS = 3_000;
const WINNER_MARKET = '186';
/** Handicap de mapas: specifier `hcp=<linha da casa>`, outcomes 1714 = casa, 1715 = fora */
const MAP_HANDICAP_MARKET = '327';
/** Total de mapas: specifier `total=<linha>`, outcomes 12 = mais, 13 = menos */
const TOTAL_MAPS_MARKET = '328';
/** Vencedor do mapa: specifier `mapnr=<n>`, outcomes 4 = casa, 5 = fora */
const MAP_WINNER_MARKET = '330';
/** Handicap de rounds do mapa (CS2/Valorant): `mapnr=<n>|hcp=<linha da casa>`, outcomes 1714/1715 */
const MAP_ROUNDS_HANDICAP_MARKET = '331';
/** Total de rounds do mapa (CS2/Valorant): `mapnr=<n>|total=<linha>`, outcomes 12 = mais, 13 = menos */
const MAP_ROUNDS_TOTAL_MARKET = '332';
/** Handicap de kills do mapa (LoL/Dota): `mapnr=<n>|hcp=<linha da casa>`, outcomes 1714/1715 */
const MAP_KILLS_HANDICAP_MARKET = '555';

/** Total de kills do mapa (Dota): `mapnr=<n>|total=<linha>`, outcomes 12 = mais, 13 = menos */
const MAP_KILLS_TOTAL_MARKET = '726';

const ESPORTS_DETAILS = [
  MAP_HANDICAP_MARKET, TOTAL_MAPS_MARKET, MAP_WINNER_MARKET, MAP_ROUNDS_HANDICAP_MARKET, MAP_ROUNDS_TOTAL_MARKET,
  MAP_KILLS_HANDICAP_MARKET, MAP_KILLS_TOTAL_MARKET,
];
const POINTS_DETAILS = [REGULATION_RESULT_MARKET, '60', '66', '68'];
/** Mercados que lemos da consulta do jogo. Esporte fora daqui: o snapshot já traz tudo o que usamos. */
const DETAIL_MARKETS: Partial<Record<Game, ReadonlySet<string>>> = {
  soccer: new Set([DNB_MARKET, BTTS_MARKET, BTTS_H1_MARKET, '60', '66', '68']),
  basketball: new Set(POINTS_DETAILS),
  // 1º quarto: só no futebol americano há outra casa com ele para cruzar.
  american_football: new Set([...POINTS_DETAILS, '235', '236', '303']),
  tennis: new Set(['187', '189', '202', '203', '204']),
  cs2: new Set(ESPORTS_DETAILS),
  dota2: new Set(ESPORTS_DETAILS),
  lol: new Set(ESPORTS_DETAILS),
  valorant: new Set(ESPORTS_DETAILS),
};

const MIN = 60_000;
/** De quanto em quanto tempo repetir a consulta do jogo. A corrente já os mantém em dia: é só garantia. */
export function detailsRefreshMs(live: boolean, startTime: number, now = Date.now()): number {
  if (live) return 10 * MIN;
  return startTime - now < 24 * 60 * MIN ? 180 * MIN : 480 * MIN;
}
/** Sem nova consulta por este tempo, os mercados extras deixam de ser renovados e vencem. */
/** Jogo que não publica nenhum mercado extra: volta só de vez em quando (a cota é curta). */
const EMPTY_REFRESH_MS = 8 * 60 * MIN;
const detailsTrustMs = (live: boolean, startTime: number, now: number) => detailsRefreshMs(live, startTime, now) * 3;

/** Ritmo da consulta de jogo por host: Duel e Bingo em Casa saem do mesmo IP para o mesmo servidor. */
const detailsPace = new Map<string, { nextAt: number; fails: number }>();

type TwoWayOdds = { a: number | null; b: number | null; suspended: boolean };

/** Outcome bloqueado (`b: 1`) ou odd <= 1 = suspenso. */
function pairOdds(x?: BetbyOutcome, y?: BetbyOutcome): TwoWayOdds | null {
  if (!x || !y) return null;
  const parse = (o: BetbyOutcome) => {
    const k = Number(o.k);
    return Number.isFinite(k) && k > 1 ? k : null;
  };
  const a = parse(x);
  const b = parse(y);
  return { a, b, suspended: x.b === 1 || y.b === 1 || a === null || b === null };
}

/** Odds do mercado "Winner" (186). */
export function winnerOdds(ev: BetbyEvent): TwoWayOdds | null {
  const variants = ev.markets?.[WINNER_MARKET];
  const m = variants?.[''] ?? (variants ? Object.values(variants)[0] : undefined);
  return m ? pairOdds(m['4'], m['5']) : null;
}

/** Handicaps e totais de mapas da série com linha x.5 e vencedor de cada mapa. */
export function lineMarkets(ev: BetbyEvent): Array<TwoWayOdds & { spec: MarketSpec }> {
  const out: Array<TwoWayOdds & { spec: MarketSpec }> = [];
  const read = (
    marketId: string,
    param: string,
    type: MarketSpec['type'],
    outA: string,
    outB: string,
    valid: (line: number) => boolean,
  ) => {
    for (const [specifier, outcomes] of Object.entries(ev.markets?.[marketId] ?? {})) {
      const line = Number(new RegExp(`(?:^|\\|)${param}=(-?[\\d.]+)`).exec(specifier)?.[1]);
      if (!valid(line)) continue;
      const odds = pairOdds(outcomes?.[outA], outcomes?.[outB]);
      if (odds) out.push({ ...odds, spec: { type, line } });
    }
  };
  read(MAP_HANDICAP_MARKET, 'hcp', 'handicap', '1714', '1715', isHalfLine);
  read(TOTAL_MAPS_MARKET, 'total', 'total', '12', '13', isHalfLine);
  read(MAP_WINNER_MARKET, 'mapnr', 'map', '4', '5', isMapNumber);

  // Mercados de um mapa: specifier `mapnr=<n>|hcp=<linha da casa>` ou `mapnr=<n>|total=<linha>`.
  const readMap = (marketId: string, param: string, type: MarketSpec['type'], outA: string, outB: string) => {
    for (const [specifier, outcomes] of Object.entries(ev.markets?.[marketId] ?? {})) {
      const map = Number(/(?:^|\|)mapnr=(\d+)/.exec(specifier)?.[1]);
      const line = Number(new RegExp(`(?:^|\\|)${param}=(-?[\\d.]+)`).exec(specifier)?.[1]);
      if (!isMapNumber(map) || !isHalfLine(line)) continue;
      const odds = pairOdds(outcomes?.[outA], outcomes?.[outB]);
      if (odds) out.push({ ...odds, spec: { type, line, map } });
    }
  };
  readMap(MAP_ROUNDS_HANDICAP_MARKET, 'hcp', 'map_rounds_hcp', '1714', '1715');
  readMap(MAP_ROUNDS_TOTAL_MARKET, 'total', 'map_rounds_total', '12', '13');
  readMap(MAP_KILLS_HANDICAP_MARKET, 'hcp', 'map_kills_hcp', '1714', '1715');
  readMap(MAP_KILLS_TOTAL_MARKET, 'total', 'map_kills_total', '12', '13');
  return out;
}

export type SportOdds = TwoWayOdds & {
  spec: MarketSpec;
  draw?: number | null;
  /** Dupla chance como lay do 1X2: a = X2 (Não casa), b = 1X (Não fora), draw = 12 (Não empate) */
  lay?: { a: number | null; b: number | null; draw: number | null };
};

/** Dupla chance (Sportradar 10): 9 = 1X, 10 = 12, 11 = X2. */
const DOUBLE_CHANCE_MARKET = '10';

function doubleChance(m?: Record<string, BetbyOutcome>): SportOdds['lay'] {
  if (!m) return undefined;
  const k = (id: string) => {
    const o = m[id];
    const n = Number(o?.k);
    return o && o.b !== 1 && Number.isFinite(n) && n > 1 ? n : null;
  };
  const lay = { a: k('11'), b: k('9'), draw: k('10') };
  return lay.a || lay.b || lay.draw ? lay : undefined;
}

/** 1X2: outcomes 1 = casa, 2 = empate, 3 = fora. */
function threeWay(m?: Record<string, BetbyOutcome>): SportOdds | null {
  const x = m?.['1'];
  const d = m?.['2'];
  const y = m?.['3'];
  if (!x || !d || !y) return null;
  const two = pairOdds(x, y)!;
  const k = Number(d.k);
  const draw = Number.isFinite(k) && k > 1 ? k : null;
  return { ...two, draw, suspended: two.suspended || d.b === 1 || draw === null, spec: WINNER };
}

/**
 * Mercados dos esportes tradicionais: vencedor (1X2 com empate no futebol), handicap/spread e
 * total com qualquer linha x.5 (as linhas alternativas vêm todas no mesmo mercado) e, quando o
 * núcleo já os distingue, 1º tempo, 1º quarto, 1º set, ambas marcam e empate anula.
 */
export function sportMarkets(ev: BetbyEvent, game: Game): SportOdds[] {
  const ids = SPORT_MARKETS[game];
  if (!ids) return [];
  const out: SportOdds[] = [];
  const first = (marketId?: string, only?: string) => {
    const variants = marketId ? ev.markets?.[marketId] : undefined;
    if (only) return variants?.[only];
    return variants?.[''] ?? (variants ? Object.values(variants)[0] : undefined);
  };
  const lines = (m: SportMarketIds, marketId: string | undefined, param: string, type: MarketSpec['type'], outA: string, outB: string, period?: MarketSpec['period']) => {
    for (const [specifier, outcomes] of Object.entries((marketId && ev.markets?.[marketId]) || {})) {
      if (m.only && !specifier.split('|').includes(m.only)) continue;
      const line = Number(new RegExp(`(?:^|\\|)${param}=(-?[\\d.]+)`).exec(specifier)?.[1]);
      if (!isHalfLine(line)) continue;
      const odds = pairOdds(outcomes?.[outA], outcomes?.[outB]);
      if (odds) out.push({ ...odds, spec: period ? { type, line, period } : { type, line } });
    }
  };
  const block = (m: SportMarketIds, period?: MarketSpec['period']) => {
    const spec: MarketSpec = period ? { type: 'winner', period } : WINNER;
    if (m.winner3) {
      // 1X2 de período não é âncora: vira `result3` (3 vias com empate).
      const w = threeWay(first(m.winner3, m.only));
      const lay = period ? undefined : doubleChance(first(DOUBLE_CHANCE_MARKET));
      if (w && !period) out.push({ ...w, spec, ...(lay ? { lay } : {}) });
      else if (w && RESULT3_SAFE) out.push({ ...w, spec: { type: 'result3', period } });
    } else if (m.winner) {
      const w = first(m.winner, m.only);
      const odds = w ? pairOdds(w['4'], w['5']) : null;
      if (odds) out.push({ ...odds, spec });
    }
    lines(m, m.hcp, 'hcp', 'handicap', '1714', '1715', period);
    lines(m, m.tot, 'total', 'total', '12', '13', period);
  };

  block(ids);
  if (game === 'soccer') {
    if (PERIOD_SAFE) block(H1, 'h1');
    if (PROPS_SAFE) {
      const btts = (marketId: string, spec: MarketSpec) => {
        const m = first(marketId);
        const b = m ? pairOdds(m['74'], m['76']) : null;
        if (b) out.push({ ...b, spec });
      };
      btts(BTTS_MARKET, { type: 'btts' });
      if (PERIOD_SAFE) btts(BTTS_H1_MARKET, { type: 'btts', period: 'h1' });
      const dnb = first(DNB_MARKET);
      const d = dnb ? pairOdds(dnb['4'], dnb['5']) : null;
      if (d) out.push({ ...d, spec: { type: 'dnb' } });
    }
  }
  if ((game === 'basketball' || game === 'american_football') && RESULT3_SAFE) {
    // Sem prorrogação o empate é possível: 3 vias, separado do vencedor (219, com prorrogação).
    const reg = threeWay(first(REGULATION_RESULT_MARKET));
    if (reg) out.push({ ...reg, spec: { type: 'result3' } });
    if (PERIOD_SAFE) {
      block(H1, 'h1');
      block(Q1, 'q1');
    }
  }
  if (game === 'tennis' && PERIOD_SAFE) block(SET1, 'set1');
  return out;
}

/** Deltas trazem só os campos alterados; mercados presentes substituem os anteriores. */
export function mergeEvent(prev: BetbyEvent | undefined, delta: BetbyEvent): BetbyEvent {
  if (!prev) return delta;
  return {
    ...prev,
    ...delta,
    desc: delta.desc ?? prev.desc,
    markets: delta.markets ? { ...prev.markets, ...delta.markets } : prev.markets,
  };
}

export class BetbySource implements Source {
  readonly name: string;
  private stopped = true;
  private readonly feeds: Feed[];
  private readonly sports = new Map<string, Named>();
  private readonly categories = new Map<string, Named>();
  private readonly tournaments = new Map<string, Named>();
  /** chave do quote -> assinatura das odds publicadas (evita updates redundantes) */
  private readonly published = new Map<string, string>();
  /** Ida e volta da requisição de delta */
  private readonly latency = new Ewma();
  private readonly net = new NetStats();
  /** id do evento -> chaves publicadas (vencedor + handicaps/totais) */
  private readonly eventKeys = new Map<string, Set<string>>();
  /** id do evento -> chaves que vieram da consulta do jogo (só valem enquanto ela é recente) */
  private readonly detailKeys = new Map<string, Set<string>>();
  private readonly details = new Map<string, Details>();
  /** Jogo cuja consulta falhou -> quando tentar de novo */
  private readonly detailsRetry = new Map<string, number>();
  private lastOkAt?: number;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private readonly log;

  constructor(
    private readonly store: OddsStore,
    private readonly opts: BetbyOptions,
  ) {
    this.name = opts.book;
    this.log = createLogger(opts.book);
    this.feeds = [
      { name: 'live', intervalMs: opts.liveIntervalMs, startedAt: 0, restartMs: 2 * MIN, events: new Map() },
      { name: 'prematch', intervalMs: opts.prematchIntervalMs, startedAt: 0, restartMs: 15 * MIN, events: new Map() },
    ];
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    for (const feed of this.feeds) void this.runFeed(feed);
    if (this.opts.detailsGapMs) void this.runDetails(this.opts.detailsGapMs);
    if (this.opts.promoApi && this.opts.onPromos) void this.runPromos();
  }

  /** Consulta os jogos um a um, os mais atrasados primeiro (nunca consultado: o que começa antes). */
  private async runDetails(gapMs: number): Promise<void> {
    const pace = detailsPace.get(this.opts.apiBase) ?? { nextAt: 0, fails: 0 };
    detailsPace.set(this.opts.apiBase, pace);
    let turn = 0;
    while (!this.stopped) {
      const wait = pace.nextAt - Date.now();
      if (wait > 0) {
        await sleep(Math.min(wait, 1_000));
        continue;
      }
      // Ao vivo primeiro, mas uma em cada 3 consultas é do pré-jogo: noite cheia não o deixa sem vez.
      const next = this.nextDetails(turn++ % 3 !== 2);
      if (!next) {
        await sleep(1_000);
        continue;
      }
      // Reserva a vez antes de pedir: a outra casa do mesmo host espera.
      pace.nextAt = Date.now() + gapMs;
      try {
        const res = await this.get<Chunk>(this.url(next.feed, `event/${this.opts.lang}/${next.id}`, true));
        pace.fails = 0;
        this.applyDetails(next.feed, next.id, next.game, res);
      } catch (err) {
        const blocked = /^HTTP (403|429|503)\b/.test((err as Error).message);
        // Um jogo que falha sozinho (encerrado, 404) não segura a fila: volta no próximo ciclo dele.
        const d = this.detailsOf(next.id, next.feed);
        d.at = 0;
        this.detailsRetry.set(next.id, Date.now() + 2 * MIN);
        if (blocked) {
          pace.fails++;
          pace.nextAt = Date.now() + backoffDelay(pace.fails - 1, 2 * MIN, 20 * MIN);
          if (pace.fails === 1 || pace.fails % 5 === 0) this.log.warn(`consulta de jogo barrada (${pace.fails}x), o feed segue normal`, err);
        }
      }
    }
  }

  private nextDetails(liveFirst: boolean): { id: string; feed: Feed; game: Game } | null {
    const now = Date.now();
    const horizon = now + (this.opts.detailsHours ?? 168) * 3_600_000;
    let best: { id: string; feed: Feed; game: Game } | null = null;
    let bestScore = 1;
    for (const feed of this.feeds) {
      const live = feed.name === 'live';
      for (const [id, ev] of feed.events) {
        const start = (ev.desc?.scheduled ?? 0) * 1000;
        if (!live && (start > horizon || this.feeds[0].events.has(id))) continue;
        const game = this.gameOf(ev);
        if (!game || !DETAIL_MARKETS[game] || !ev.markets) continue;
        if ((this.detailsRetry.get(id) ?? 0) > now) continue;
        const d = this.details.get(id);
        const at = d?.feed === feed.name ? d.at : 0;
        // Atraso em relação ao próprio ritmo; os nunca consultados vêm antes, por ordem de início.
        const every = d?.empty && !live ? EMPTY_REFRESH_MS : detailsRefreshMs(live, start, now);
        let score = at ? (now - at) / every : 1e6 - Math.max(0, start - now) / MIN;
        if (score <= 1) continue;
        if (live === liveFirst) score += 1e7;
        if (score > bestScore) {
          bestScore = score;
          best = { id, feed, game };
        }
      }
    }
    return best;
  }

  private detailsOf(id: string, feed: Feed): Details {
    let d = this.details.get(id);
    if (d?.feed !== feed.name) {
      d = { feed: feed.name, at: 0, markets: new Map() };
      this.details.set(id, d);
    }
    return d;
  }

  private applyDetails(feed: Feed, id: string, game: Game, res: Chunk): void {
    const markets = res.events?.[id]?.markets;
    if (!feed.events.has(id)) return;
    const d = this.detailsOf(id, feed);
    this.detailsRetry.delete(id);
    // A resposta passa por cache (4 s ao vivo, 30 s no pré-jogo): delta mais novo que ela prevalece.
    const at = res.generated ?? 0;
    for (const marketId of DETAIL_MARKETS[game] ?? []) {
      if ((d.markets.get(marketId)?.at ?? 0) > at) continue;
      const value = markets?.[marketId];
      if (value) d.markets.set(marketId, { value, at });
      else d.markets.delete(marketId);
    }
    d.at = Date.now();
    d.empty = d.markets.size === 0;
    this.sync(id);
  }

  /** Mercados da consulta do jogo que o feed não traz agora; vazio se ela é velha ou de outro feed. */
  private extraMarkets(id: string, feed: Feed, ev: BetbyEvent): BetbyMarkets | null {
    const d = this.details.get(id);
    if (!d || d.feed !== feed.name || !this.trusted(d, ev)) return null;
    const out: BetbyMarkets = {};
    let any = false;
    for (const [marketId, m] of d.markets) {
      if (!m.value || ev.markets?.[marketId]) continue;
      out[marketId] = m.value;
      any = true;
    }
    return any ? out : null;
  }

  private trusted(d: Details, ev: BetbyEvent, now = Date.now()): boolean {
    return d.at > 0 && now - d.at < detailsTrustMs(d.feed === 'live', (ev.desc?.scheduled ?? 0) * 1000, now);
  }

  /** Corrente rompida = deltas perdidos: os extras do feed só voltam a valer com nova consulta do jogo. */
  private distrustDetails(feed: Feed): void {
    for (const d of this.details.values()) if (d.feed === feed.name) d.at = 0;
  }

  /** Múltiplas do dia: o widget muda pouco; as odds das pernas vêm do feed em memória. */
  private async runPromos(): Promise<void> {
    const url = `${this.opts.promoApi}/promo/widget/${this.opts.brandId}/${this.opts.promoLang ?? 'pt-BR'}`;
    const sportsUrl = `${this.opts.siteUrl}${this.opts.sportsPath ?? '/sports'}`;
    // Espera o primeiro snapshot do pré-jogo (as pernas são resolvidas por ele).
    while (!this.stopped && this.feeds[1].next === undefined) await sleep(2_000);
    let failures = 0;
    while (!this.stopped) {
      try {
        const widget = await this.get<BetbyWidget>(url);
        const list = parseBetbyCombos(widget, (leg) => this.resolveLeg(leg), this.opts.book, sportsUrl);
        this.opts.onPromos!(list);
        failures = 0;
      } catch (err) {
        failures++;
        if (failures === 1 || failures % 10 === 0) this.log.warn(`widget de promoções falhou (${failures}x)`, err);
      }
      await sleep(failures ? backoffDelay(failures - 1, 30_000, 10 * 60_000) : (this.opts.promoIntervalMs ?? 3 * 60_000));
    }
  }

  /** Odd atual de uma seleção do widget, pelo feed (ao vivo antes do pré-jogo). */
  private resolveLeg(leg: BetbyWidgetLeg): ResolvedLeg | null {
    const ev = this.feeds[0].events.get(leg.event_id) ?? this.feeds[1].events.get(leg.event_id);
    const desc = ev?.desc;
    const outcome = ev?.markets?.[leg.market_id]?.[leg.specifier ?? '']?.[leg.outcome_id];
    const odds = Number(outcome?.k);
    if (!desc || desc.competitors?.length !== 2 || !outcome || outcome.b === 1 || !(odds > 1)) return null;
    const game = this.gameOf(ev!) ?? undefined;
    const base = game ? this.baseQuote(leg.event_id, ev!, game) : undefined;
    return {
      odds,
      home: desc.competitors[0].name,
      away: desc.competitors[1].name,
      startTime: desc.scheduled * 1000,
      game,
      league: this.tournaments.get(desc.tournament)?.name,
      url: base?.url ?? `${this.opts.siteUrl}${this.opts.sportsPath ?? '/sports'}`,
    };
  }

  stop(): void {
    this.stopped = true;
  }

  status(): SourceStatus {
    return {
      book: this.opts.book,
      state: this.state,
      quotes: this.store.count(this.opts.book),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.latency.value,
      ...this.net.fields(),
    };
  }

  private url(feed: Feed, id: number | string, event = false): string {
    const api = this.opts.apiBase.replace(/\/v\d+$/, '');
    const base = `${api}/${event ? 'v4' : 'v5'}/${feed.name}/brand/${this.opts.brandId}`;
    return event ? `${base}/${id}` : `${base}/${this.opts.lang}/${id}`;
  }

  private async get<T>(url: string): Promise<T> {
    const res = await fetch(url, {
      // Cabeçalhos do widget no navegador: sem eles o WAF barra IPs de datacenter (ex.: Railway).
      headers: {
        accept: 'application/json',
        origin: this.opts.siteUrl,
        referer: `${this.opts.siteUrl}/`,
        'user-agent': BROWSER_UA,
      },
      signal: AbortSignal.timeout(20_000),
    });
    this.net.record(res.status);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`${describeHttpError(res.status, res.headers, body)} em ${url}`);
    }
    return (await res.json()) as T;
  }

  private async runFeed(feed: Feed): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        if (feed.next === undefined || startedAt - feed.startedAt > feed.restartMs) {
          await this.restart(feed);
        } else {
          const delta = await this.get<Chunk>(this.url(feed, feed.next));
          this.applyDelta(feed, delta);
          feed.next = delta.version || undefined;
          // Sem próximo elo a corrente acabou: o que mudou até o novo snapshot pode ter se perdido.
          if (!feed.next) this.distrustDetails(feed);
        }
        this.touch(feed);

        failures = 0;
        this.lastOkAt = Date.now();
        if (this.state !== 'connected') {
          this.state = 'connected';
          this.store.setAvailable(this.opts.book, true);
        }
        this.detail = `${this.feeds.map((f) => `${f.name}: ${f.events.size} eventos`).join(' · ')}`;
        await sleep(Math.max(0, Math.min(feed.intervalMs, MAX_GAP_MS) - (Date.now() - startedAt)));
      } catch (err) {
        failures++;
        this.log.warn(`feed ${feed.name} falhou (${failures}x)`, err);
        if (failures >= 3) {
          this.state = 'error';
          this.detail = (err as Error).message;
          // Sem o feed não dá para garantir que as odds em memória estão atuais.
          this.store.setAvailable(this.opts.book, false);
          this.distrustDetails(feed);
          feed.next = undefined;
        }
        await sleep(backoffDelay(failures - 1, Math.min(feed.intervalMs, 1_000), 30_000));
      }
    }
  }

  /**
   * O delta só traz eventos alterados: um ciclo bem-sucedido confirma que as odds dos demais
   * continuam valendo. Renova `updatedAt` sem emitir update (o preço não mudou).
   */
  private touch(feed: Feed): void {
    const now = Date.now();
    for (const [id, ev] of feed.events) {
      const fromDetails = this.detailKeys.get(id);
      const d = fromDetails && this.details.get(id);
      const stale = fromDetails && !(d && this.trusted(d, ev, now)) ? fromDetails : undefined;
      for (const key of this.eventKeys.get(id) ?? []) {
        if (stale?.has(key)) continue;
        const q = this.store.get(key);
        if (q) q.updatedAt = now;
      }
    }
  }

  private mergeDictionaries(chunk: Chunk): void {
    for (const [id, s] of Object.entries(chunk.sports ?? {})) this.sports.set(id, s);
    for (const [id, c] of Object.entries(chunk.categories ?? {})) this.categories.set(id, c);
    for (const [id, t] of Object.entries(chunk.tournaments ?? {})) this.tournaments.set(id, t);
  }

  /**
   * Snapshot e os deltas até o presente, montados à parte e trocados de uma vez: enquanto isso vale o
   * que já estava publicado. Os deltas repetidos não voltam os extras no tempo (ver `deltaDetails`).
   */
  private async restart(feed: Feed): Promise<void> {
    const startedAt = Date.now();
    const head = await this.get<Chunk>(this.url(feed, 0));
    this.latency.add(Date.now() - startedAt);
    // O manifesto é gerado na hora: a diferença é o acerto do nosso relógio com o deles.
    const skew = Date.now() - (head.generated ?? Date.now());
    const events = new Map<string, BetbyEvent>();
    let next = head.version;
    let complete = false;
    for (let i = 0; ; i++) {
      if (!next) throw new Error(`corrente do feed ${feed.name} sem próxima versão`);
      if (i >= MAX_CATCH_UP) throw new Error(`feed ${feed.name} não alcançou o presente em ${MAX_CATCH_UP} elos`);
      const chunk = await this.get<Chunk>(this.url(feed, next));
      this.mergeDictionaries(chunk);
      this.mergeEvents(feed, events, chunk, complete);
      next = chunk.version;
      complete ||= !!chunk.snapshot_complete;
      if (complete && next && Date.now() - skew - (chunk.generated ?? Date.now()) < CAUGHT_UP_MS) break;
    }
    const before = new Set(feed.events.keys());
    feed.events = events;
    feed.next = next;
    feed.startedAt = Date.now();
    // Milhares de eventos de uma vez seguravam o event loop por ~90 ms: devolve a vez a cada ~8 ms.
    const breathe = breather();
    for (const id of new Set([...before, ...events.keys()])) {
      this.sync(id);
      if (!this.feeds.some((f) => f.events.has(id))) {
        this.details.delete(id);
        this.detailsRetry.delete(id);
      }
      await breathe();
    }
    if (!before.size) this.log.info(`snapshot ${feed.name}: ${events.size} eventos`);
  }

  private applyDelta(feed: Feed, delta: Chunk): void {
    this.mergeDictionaries(delta);
    this.mergeEvents(feed, feed.events, delta, true);
    for (const id of Object.keys(delta.events ?? {})) this.sync(id);
  }

  private mergeEvents(feed: Feed, events: Map<string, BetbyEvent>, chunk: Chunk, isDelta: boolean): void {
    const at = chunk.generated ?? Date.now();
    for (const [id, ev] of Object.entries(chunk.events ?? {})) {
      // `null` no delta = mercados recolhidos momentaneamente (voltam em segundos só com `markets`).
      // A descrição é mantida para aceitar esse retorno; eventos encerrados saem no próximo recomeço.
      if (ev === null) {
        const prev = events.get(id);
        if (prev) events.set(id, { ...prev, markets: undefined });
        continue;
      }
      const merged = mergeEvent(events.get(id), ev);
      if (!merged.desc) continue;
      events.set(id, merged);
      if (isDelta) this.deltaDetails(feed, id, merged, ev, at);
    }
  }

  /** Guarda o que o delta trouxe dos mercados extras (o próximo recomeço os tira de `feed.events`). */
  private deltaDetails(feed: Feed, id: string, merged: BetbyEvent, ev: BetbyEvent, at: number): void {
    if (!this.opts.detailsGapMs || !ev.markets) return;
    const game = this.gameOf(merged);
    const wanted = game && DETAIL_MARKETS[game];
    if (!wanted) return;
    for (const [marketId, value] of Object.entries(ev.markets)) {
      if (!wanted.has(marketId)) continue;
      const { markets } = this.detailsOf(id, feed);
      if ((markets.get(marketId)?.at ?? 0) <= at) markets.set(marketId, { value: value ?? null, at });
    }
  }

  private gameOf(ev: BetbyEvent): Game | null {
    if (!ev.desc || ev.desc.virtual || ev.desc.type !== 'match' || ev.desc.competitors?.length !== 2) return null;
    const byId = BETBY_SPORT_IDS[ev.desc.sport] ?? BETBY_TRADITIONAL_SPORT_IDS[ev.desc.sport];
    if (byId) return byId;
    const g = detectGame(this.sports.get(ev.desc.sport)?.slug);
    return g === 'other' ? null : g;
  }

  /** O mesmo evento pode estar no feed live e no pré-jogo; o live tem prioridade. */
  private sync(id: string): void {
    const eventKey = `${this.opts.book}:${id}`;
    const feed = this.feeds[0].events.has(id) ? this.feeds[0] : this.feeds[1];
    const ev = feed.events.get(id);
    const game = ev ? this.gameOf(ev) : null;
    const read = (e: BetbyEvent, g: Game): SportOdds[] => {
      if (isSport(g)) return sportMarkets(e, g);
      const winner = winnerOdds(e);
      return [...(winner ? [{ ...winner, spec: WINNER }] : []), ...lineMarkets(e)];
    };
    const markets = ev && game ? read(ev, game) : [];
    // Os extras seguem o vencedor do jogo: suspenso ou recolhido (gol, revisão), eles param junto.
    const winner = markets.find((m) => m.spec.type === 'winner' && !m.spec.period);
    const extra = ev && game && winner ? this.extraMarkets(id, feed, ev) : null;
    const main = markets.length;
    if (extra) for (const m of read({ ...ev!, markets: extra }, game!)) markets.push(winner!.suspended ? { ...m, suspended: true } : m);

    const keys = new Set<string>();
    const fromDetails = new Set<string>();
    const desc = ev?.desc;
    for (const [i, odds] of markets.entries()) {
      const [home, away] = desc!.competitors;
      const fields = derivedQuoteFields(eventKey, odds.spec, home.name, away.name, game ?? undefined);
      keys.add(fields.key);
      if (i >= main) fromDetails.add(fields.key);
      const sig = `${odds.a}|${odds.b}|${odds.draw}|${odds.lay?.a}|${odds.lay?.b}|${odds.lay?.draw}|${odds.suspended}`;
      if (this.published.get(fields.key) === sig) continue;
      this.published.set(fields.key, sig);
      this.store.upsert({
        ...this.baseQuote(id, ev!, game!),
        ...fields,
        oddsA: odds.a,
        oddsB: odds.b,
        ...(odds.draw !== undefined ? { oddsDraw: odds.draw } : {}),
        ...(odds.lay ? { layA: odds.lay.a, layB: odds.lay.b, layDraw: odds.lay.draw, layIsDoubleChance: true } : {}),
        suspended: odds.suspended,
      });
    }
    for (const key of this.eventKeys.get(id) ?? []) {
      if (keys.has(key)) continue;
      this.published.delete(key);
      this.store.remove(key);
    }
    if (keys.size) this.eventKeys.set(id, keys);
    else this.eventKeys.delete(id);
    if (fromDetails.size) this.detailKeys.set(id, fromDetails);
    else this.detailKeys.delete(id);
  }

  private baseQuote(id: string, ev: BetbyEvent, game: Game): Omit<Quote, 'key' | 'eventKey' | 'market' | 'oddsA' | 'oddsB'> {
    const desc = ev.desc!;
    const tournament = this.tournaments.get(desc.tournament);
    const category = this.categories.get(desc.category);
    const sport = this.sports.get(desc.sport);
    const [home, away] = desc.competitors;
    // A rota do widget só funciona via `bt-path`; o caminho direto (/soccer/...) dá 404 ao abrir a página.
    const sports = `${this.opts.siteUrl}${this.opts.sportsPath ?? '/sports'}`;
    const url =
      sport && category && tournament ? `${sports}?bt-path=/${sport.slug}/${category.slug}/${tournament.slug}/${desc.slug}-${id}` : sports;
    return {
      book: this.opts.book,
      marketId: id,
      game,
      league: tournament?.name,
      eventName: tournament ? `${home.name} vs ${away.name} - ${tournament.name}` : `${home.name} vs ${away.name}`,
      teamA: home.name,
      teamB: away.name,
      startTime: desc.scheduled * 1000,
      url,
      updatedAt: Date.now(),
    };
  }
}
