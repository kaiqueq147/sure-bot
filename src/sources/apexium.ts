import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, isMapNumber, WINNER } from '../core/markets.js';
import { HttpClient } from './impit.js';
import { retryAfterMs, type HttpError } from './http.js';
import { NetStats } from './netStats.js';
import type { Game, MarketSpec, Quote, Source, SourceStatus } from '../types.js';

/**
 * Apexium (apexiumbet.com): broker de apostas. Não tem odds próprias: mostra e roteia a aposta para
 * várias bolsas e casas sharp (Pinnacle/ps3838, Betfair, Polymarket, sx.bet, sharp.ag, 3et...).
 * A SPA (`/config.js` -> `apiBaseUrl`) fala com uma API JSON pública para visitantes, atrás da
 * Cloudflare (impit; `fetch` leva o "Attention Required"):
 *  - `GET /public/trade/available-bookmakers/active` — casas roteadas hoje;
 *  - `GET /public/trade/markets?sportId=<n>` — catálogo de mercados (outcomeId -> tipo, período,
 *    linha). Pesado (1-2 MB por esporte) e estável: buscado de horas em horas;
 *  - `GET /public/trade/fixtures?sportId=<n>` — jogos do esporte (ao vivo e pré-jogo);
 *  - `GET /public/trade/odds?fixtureIds=<a,b,...>` — odds de até 100 jogos, por casa roteada.
 *
 * O visitante tem limite de taxa no grupo "odds" (~18 chamadas em rajada; 429 com `retry-after`
 * em segundos). Por isso uma chamada por vez, com intervalo, e cada jogo volta à fila no seu ritmo:
 * ao vivo mais rápido, pré-jogo de eSports médio, pré-jogo tradicional mais devagar.
 *
 * Cada seleção pega a melhor odd entre as casas roteadas (o bilhete da Apexium aloca a aposta onde
 * o preço é melhor). Na odd só entra o nível do livro que cobre pelo menos `minStake` (USD): um
 * nível de US$ 1 na Betfair não vira sure.
 *
 * Handicap: `handicap` do mercado é a linha do time 1 (seleção "1"); a seleção "2" tem −linha.
 */

/** sportId da Apexium -> modalidade e caminho da página do jogo (`/trade/<slug>/<fixtureId>`). */
export const APEXIUM_SPORTS: Record<number, { game: Game; slug: string; esports: boolean }> = {
  10: { game: 'soccer', slug: 'soccer', esports: false },
  11: { game: 'basketball', slug: 'basketball', esports: false },
  12: { game: 'tennis', slug: 'tennis', esports: false },
  13: { game: 'baseball', slug: 'baseball', esports: false },
  14: { game: 'american_football', slug: 'american-football', esports: false },
  20: { game: 'mma', slug: 'mma', esports: false },
  21: { game: 'boxing', slug: 'boxing', esports: false },
  16: { game: 'dota2', slug: 'esport-dota', esports: true },
  17: { game: 'cs2', slug: 'esport-counter-strike', esports: true },
  18: { game: 'lol', slug: 'esport-league-of-legends', esports: true },
  61: { game: 'valorant', slug: 'esport-valorant', esports: true },
};

export interface ApexMarket {
  marketId: number;
  marketLength: number;
  sportId: number;
  playerProp: boolean;
  handicap: number;
  period: string;
  marketType: string;
  outcomes: Array<{ outcomeId: number; outcomeName: string }>;
}

export interface ApexLevel {
  price: number;
  limit?: number;
  size?: number;
}

export interface ApexOdd {
  outcomeId: number;
  playerId?: number;
  price: number;
  active?: boolean;
  marketActive?: boolean;
  limit?: number | null;
  meta?: { back?: ApexLevel[]; availableToBack?: ApexLevel[] } | null;
}

export interface ApexFixture {
  fixtureId: string;
  status: { live: boolean; statusId?: number; statusName?: string };
  sport: { sportId: number; sportName?: string };
  tournament: { tournamentId: number; tournamentName: string; categoryName?: string };
  startTime: number;
  participants: { participant1Name: string; participant2Name: string };
  bookmakers?: Record<string, { hasOdds?: boolean; staleOdds?: boolean; suspended?: boolean }>;
  odds?: Record<string, Record<string, ApexOdd>>;
}

/** Seleção de um mercado: a que lado do quote ela vai. */
type Side = 'A' | 'B' | 'D';
export interface OutcomeRef {
  spec: MarketSpec;
  side: Side;
  /** Mercado de 3 vias (1X2): o quote leva oddsDraw */
  threeWay: boolean;
}

const PERIOD_MAP = /^p(\d)$/;

/**
 * Mercado da Apexium -> mercado do motor (null = não usado). Só linhas x.5 (sem devolução), sem
 * props de jogador, e no futebol só o tempo regulamentar (`fulltime`; o `result` inclui prorrogação).
 */
export function apexSpec(m: Pick<ApexMarket, 'marketType' | 'period' | 'handicap' | 'playerProp'>, game: Game, esports: boolean): MarketSpec | null {
  if (m.playerProp) return null;
  const { marketType: t, period: p } = m;
  const line = Number(m.handicap);
  const half = isHalfLine(line);
  if (esports) {
    const map = PERIOD_MAP.exec(p);
    if (p === 'result') {
      if (t === 'moneyline') return WINNER;
      if (t === 'spreads' && half) return { type: 'handicap', line };
      if (t === 'totals' && half) return { type: 'total', line };
      return null;
    }
    if (!map) return null;
    const n = Number(map[1]);
    if (!isMapNumber(n)) return null;
    if (t === 'moneyline') return { type: 'map', line: n };
    if (!half) return null;
    if (t === 'spreads-rounds') return { type: 'map_rounds_hcp', map: n, line };
    if (t === 'totals-rounds') return { type: 'map_rounds_total', map: n, line };
    if (t === 'spreads-kills') return { type: 'map_kills_hcp', map: n, line };
    if (t === 'totals-kills') return { type: 'map_kills_total', map: n, line };
    return null;
  }
  if (game === 'soccer') {
    const period = p === 'fulltime' ? {} : p === 'p1' ? ({ period: 'h1' } as const) : null;
    if (!period) return null;
    if (t === '1x2') return p === 'fulltime' ? WINNER : { type: 'result3', period: 'h1' };
    if (t === 'bothteamsscore') return { type: 'btts', ...period };
    if (t === 'spreads' && half) return { type: 'handicap', line, ...period };
    if (t === 'totals' && half) return { type: 'total', line, ...period };
    return null;
  }
  if (game === 'tennis') {
    if (t === 'moneyline' && p === 'result') return WINNER;
    if (t === 'moneyline' && p === 'p1') return { type: 'winner', period: 'set1' };
    if (t === 'spreads-games' && p === 'result' && half) return { type: 'handicap', line };
    if (t === 'totals-games' && p === 'result' && half) return { type: 'total', line };
    if (t === 'totals-games' && p === 'p1' && half) return { type: 'total', line, period: 'set1' };
    return null;
  }
  if (p !== 'result') return null;
  if (t === 'moneyline') return WINNER;
  if (game === 'mma' || game === 'boxing') return null;
  if (t === 'spreads' && half) return { type: 'handicap', line };
  if (t === 'totals' && half) return { type: 'total', line };
  return null;
}

/** Catálogo de um esporte -> outcomeId -> seleção no motor. */
export function buildOutcomeIndex(markets: ApexMarket[], game: Game, esports: boolean): Map<number, OutcomeRef> {
  const out = new Map<number, OutcomeRef>();
  for (const m of markets) {
    const spec = apexSpec(m, game, esports);
    if (!spec) continue;
    const names = m.outcomes.map((o) => o.outcomeName);
    const threeWay = m.marketLength === 3;
    if (threeWay && (names.length !== 3 || names.join() !== '1,X,2')) continue;
    if (!threeWay && names.length !== 2) continue;
    for (const o of m.outcomes) {
      const n = o.outcomeName;
      const side: Side | null =
        n === '1' || n === 'Over' || n === 'Yes' ? 'A' : n === '2' || n === 'Under' || n === 'No' ? 'B' : n === 'X' ? 'D' : null;
      if (side) out.set(o.outcomeId, { spec, side, threeWay });
    }
  }
  return out;
}

export interface Price {
  odds: number;
  /** Quanto (USD) cabe a essa odd ou melhor */
  max?: number;
  bookmaker: string;
}

/**
 * Odd de uma casa roteada que cobre `minStake`: desce o livro (meta.back / availableToBack) até o
 * nível em que a soma alcança o mínimo. Sem livro, vale o preço do topo com o `limit` dele.
 */
export function effectivePrice(o: ApexOdd, minStake: number): { odds: number; max?: number } | null {
  const levels = (o.meta?.back ?? o.meta?.availableToBack ?? [])
    .map((l) => ({ price: Number(l.price), stake: Number(l.limit ?? l.size) }))
    .filter((l) => l.price > 1 && l.stake > 0)
    .sort((a, b) => b.price - a.price);
  if (!levels.length) {
    const limit = o.limit == null ? undefined : Number(o.limit);
    if (!(o.price > 1)) return null;
    if (limit !== undefined && Number.isFinite(limit) && limit < minStake) return null;
    return { odds: o.price, max: limit };
  }
  let sum = 0;
  for (const l of levels) {
    sum += l.stake;
    if (sum >= minStake) {
      // Tudo o que está nesse preço ou acima dele.
      const max = levels.filter((x) => x.price >= l.price).reduce((s, x) => s + x.stake, 0);
      return { odds: l.price, max: Math.round(max * 100) / 100 };
    }
  }
  return null;
}

export interface ApexQuoteOdds {
  spec: MarketSpec;
  threeWay: boolean;
  a: Price | null;
  b: Price | null;
  draw: Price | null;
}

/** Melhor odd de cada seleção entre as casas roteadas (respeitando a lista `bookmakers`, se houver). */
export function apexMarkets(
  f: ApexFixture,
  index: Map<number, OutcomeRef>,
  opts: { minStake: number; bookmakers?: string[] },
): ApexQuoteOdds[] {
  const byKey = new Map<string, ApexQuoteOdds>();
  for (const [bk, odds] of Object.entries(f.odds ?? {})) {
    if (opts.bookmakers?.length && !opts.bookmakers.includes(bk)) continue;
    const st = f.bookmakers?.[bk];
    if (st?.staleOdds || st?.suspended) continue;
    for (const o of Object.values(odds)) {
      if (o.active === false || o.marketActive === false || (o.playerId ?? 0) !== 0) continue;
      const ref = index.get(o.outcomeId);
      if (!ref) continue;
      const p = effectivePrice(o, opts.minStake);
      if (!p) continue;
      const k = JSON.stringify(ref.spec);
      let m = byKey.get(k);
      if (!m) byKey.set(k, (m = { spec: ref.spec, threeWay: ref.threeWay, a: null, b: null, draw: null }));
      const slot = ref.side === 'A' ? 'a' : ref.side === 'B' ? 'b' : 'draw';
      const cur = m[slot];
      if (!cur || p.odds > cur.odds + 1e-9) m[slot] = { ...p, bookmaker: bk };
    }
  }
  return [...byKey.values()];
}

export interface ApexiumOptions {
  apiBase: string;
  siteUrl: string;
  /** sportIds da Apexium (ver APEXIUM_SPORTS) */
  sports: number[];
  /** Casas roteadas usadas (vazio = todas as ativas) */
  bookmakers: string[];
  /** Menor aposta (USD) que o nível do livro precisa cobrir para a odd valer */
  minStake: number;
  /** Intervalo mínimo entre duas chamadas (o visitante tem limite de taxa) */
  gapMs: number;
  /** A cada quanto a lista de jogos de cada esporte é relida */
  listIntervalMs: number;
  /** A cada quanto o catálogo de mercados é relido */
  marketsIntervalMs: number;
  liveIntervalMs: number;
  esportsIntervalMs: number;
  prematchIntervalMs: number;
  /** Pré-jogo: só jogos que começam em até X horas */
  prematchHours: number;
  browser?: string;
  proxyUrl?: string;
}

interface Tracked {
  fixture: ApexFixture;
  nextAt: number;
  every: number;
}

const BATCH = 100;

export class ApexiumSource implements Source {
  readonly name = 'apexium';
  private readonly log = createLogger('apexium');
  private readonly net = new NetStats();
  private readonly http: HttpClient;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latencyMs?: number;
  private readonly indexes = new Map<number, { index: Map<number, OutcomeRef>; at: number }>();
  private readonly fixtures = new Map<string, Tracked>();
  /** chave -> última publicação (quando, validade) */
  private readonly owned = new Map<string, { at: number; ttl: number }>();
  private readonly published = new Map<string, string>();
  private listedAt = 0;
  private counts = { live: 0, pre: 0 };

  constructor(
    private readonly store: OddsStore,
    private readonly opts: ApexiumOptions,
  ) {
    const origin = new URL(opts.siteUrl).origin;
    this.http = new HttpClient(
      {
        browser: opts.browser,
        proxyUrl: opts.proxyUrl,
        minGapMs: opts.gapMs,
        timeoutMs: 30_000,
        headers: { origin, referer: `${origin}/` },
      },
      'apexium',
    );
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  status(): SourceStatus {
    return {
      book: 'apexium',
      state: this.state,
      quotes: this.store.count('apexium'),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.latencyMs,
      ...this.net.fields(),
    };
  }

  private async get<T>(path: string): Promise<T> {
    const t0 = Date.now();
    const res = await this.http.get(this.opts.apiBase + path);
    this.net.record(res.status);
    if (res.status !== 200) {
      if (res.status === 403 || res.status === 503) await this.http.reset();
      const err = new Error(`HTTP ${res.status || 'falha de rede'} (${path.split('?')[0]}): ${res.text.slice(0, 120)}`) as HttpError;
      err.status = res.status;
      if (res.status === 429) err.retryAfterMs = retryAfterMs(res.retryAfter ?? null, 10_000) + 500;
      throw err;
    }
    this.latencyMs = Date.now() - t0;
    return JSON.parse(res.text) as T;
  }

  private async loop(): Promise<void> {
    let fails = 0;
    while (!this.stopped) {
      let wait = 0;
      try {
        if (await this.refreshCatalogs()) {
          // catálogo/lista consumiram a vez
        } else if (!(await this.fetchDueOdds())) {
          wait = 1_000;
        }
        fails = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = `${this.counts.live} ao vivo · ${this.counts.pre} pré-jogo`;
      } catch (err) {
        const e = err as HttpError;
        fails++;
        this.state = fails > 2 ? 'disconnected' : 'degraded';
        this.detail = e.status === 403 || e.status === 503 ? `bloqueado pelo site (${e.message})` : e.message;
        if (fails === 1 || fails % 10 === 0 || e.status === 429) this.log.warn(`falhou (${fails}x): ${e.message}`);
        wait = e.retryAfterMs ?? backoffDelay(fails, 2_000, 60_000);
      }
      this.sweep();
      if (wait) await sleep(wait);
    }
  }

  /** Catálogo de mercados que venceu e, depois, a lista de jogos. true = fez uma chamada. */
  private async refreshCatalogs(): Promise<boolean> {
    const now = Date.now();
    for (const sportId of this.opts.sports) {
      const meta = APEXIUM_SPORTS[sportId];
      if (!meta) continue;
      const cur = this.indexes.get(sportId);
      if (cur && now - cur.at < this.opts.marketsIntervalMs) continue;
      const markets = await this.get<ApexMarket[]>(`/public/trade/markets?sportId=${sportId}`);
      this.indexes.set(sportId, { index: buildOutcomeIndex(markets, meta.game, meta.esports), at: now });
      return true;
    }
    if (now - this.listedAt < this.opts.listIntervalMs) return false;
    this.listedAt = now;
    const seen = new Set<string>();
    const horizon = now + this.opts.prematchHours * 3_600_000;
    for (const sportId of this.opts.sports) {
      const meta = APEXIUM_SPORTS[sportId];
      if (!meta) continue;
      const page = await this.get<{ tournaments?: Record<string, { fixtures?: ApexFixture[] }> }>(
        `/public/trade/fixtures?sportId=${sportId}`,
      );
      for (const t of Object.values(page.tournaments ?? {})) {
        for (const f of t.fixtures ?? []) {
          const start = f.startTime * 1000;
          if (!f.status?.live && start > horizon) continue;
          const routed = Object.entries(f.bookmakers ?? {}).some(
            ([bk, s]) => s.hasOdds !== false && (!this.opts.bookmakers.length || this.opts.bookmakers.includes(bk)),
          );
          if (!routed) continue;
          seen.add(f.fixtureId);
          const every = f.status?.live
            ? this.opts.liveIntervalMs
            : meta.esports
              ? this.opts.esportsIntervalMs
              : this.opts.prematchIntervalMs;
          const prev = this.fixtures.get(f.fixtureId);
          this.fixtures.set(f.fixtureId, {
            fixture: f,
            every,
            nextAt: prev ? Math.min(prev.nextAt, (prev.nextAt - prev.every) + every) : 0,
          });
        }
      }
    }
    for (const id of this.fixtures.keys()) if (!seen.has(id)) this.fixtures.delete(id);
    let live = 0;
    for (const t of this.fixtures.values()) if (t.fixture.status?.live) live++;
    this.counts = { live, pre: this.fixtures.size - live };
    return true;
  }

  /** Odds dos jogos mais atrasados (até 100 por chamada). false = nada vencido agora. */
  private async fetchDueOdds(): Promise<boolean> {
    const now = Date.now();
    const due = [...this.fixtures.entries()]
      .filter(([, t]) => t.nextAt <= now)
      .sort((a, b) => a[1].nextAt - b[1].nextAt)
      .slice(0, BATCH);
    if (!due.length) return false;
    for (const [, t] of due) t.nextAt = now + t.every;
    const ids = due.map(([id]) => id);
    const list = await this.get<ApexFixture[]>(`/public/trade/odds?fixtureIds=${ids.join(',')}`);
    for (const f of list) {
      const tracked = this.fixtures.get(f.fixtureId);
      this.apply(f, tracked?.every ?? this.opts.prematchIntervalMs);
    }
    return true;
  }

  private apply(f: ApexFixture, every: number): void {
    const meta = APEXIUM_SPORTS[f.sport?.sportId];
    const idx = meta && this.indexes.get(f.sport.sportId)?.index;
    if (!meta || !idx) return;
    const teamA = f.participants?.participant1Name?.trim();
    const teamB = f.participants?.participant2Name?.trim();
    if (!teamA || !teamB) return;
    const now = Date.now();
    const live = !!f.status?.live;
    // Validade: três voltas do jogo; ao vivo, curta, para não sobrar odd velha no motor.
    const ttl = live ? Math.max(15_000, every * 3) : every * 3 + 60_000;
    const eventKey = `apexium:${f.fixtureId}`;
    const league = [f.tournament?.categoryName, f.tournament?.tournamentName].filter(Boolean).join(' · ') || undefined;
    for (const m of apexMarkets(f, idx, { minStake: this.opts.minStake, bookmakers: this.opts.bookmakers })) {
      // 1X2 sem uma das três não fecha; mercado de 2 vias precisa dos dois lados.
      const { a, b, draw } = m;
      if (!a || !b || (m.threeWay && !draw)) continue;
      const fields = derivedQuoteFields(eventKey, m.spec, teamA, teamB, meta.game);
      this.owned.set(fields.key, { at: now, ttl });
      const sig = `${a.odds}|${a.max}|${b.odds}|${b.max}|${draw?.odds}|${draw?.max}|${live}`;
      const prev = this.store.get(fields.key);
      if (prev && this.published.get(fields.key) === sig) {
        prev.updatedAt = now;
        prev.ttlMs = live ? undefined : ttl;
        continue;
      }
      this.published.set(fields.key, sig);
      const q: Quote = {
        ...fields,
        book: 'apexium',
        marketId: f.fixtureId,
        game: meta.game,
        league,
        eventName: league ? `${teamA} vs ${teamB} - ${league}` : `${teamA} vs ${teamB}`,
        teamA,
        teamB,
        startTime: f.startTime * 1000,
        oddsA: a.odds,
        oddsB: b.odds,
        maxStakeA: a.max,
        maxStakeB: b.max,
        url: `${this.opts.siteUrl}/trade/${meta.slug}/${f.fixtureId}`,
        updatedAt: now,
        ttlMs: live ? undefined : ttl,
      };
      if (m.threeWay && draw) {
        q.oddsDraw = draw.odds;
        q.maxStakeDraw = draw.max;
      }
      this.store.upsert(q);
    }
  }

  /** Tira do store o que nenhuma busca confirmou dentro da validade. */
  private sweep(): void {
    const now = Date.now();
    for (const [key, o] of this.owned) {
      if (now - o.at <= o.ttl) continue;
      this.owned.delete(key);
      this.published.delete(key);
      this.store.remove(key);
    }
  }
}
