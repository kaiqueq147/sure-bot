import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, isMapNumber, WINNER } from '../core/markets.js';
import { depthOdds } from '../engine/math.js';
import { HttpClient } from './impit.js';
import { retryAfterMs, type HttpError } from './http.js';
import { NetStats } from './netStats.js';
import type { DepthLevel, Game, MarketSpec, Quote, Source, SourceStatus } from '../types.js';

/**
 * Kalshi (kalshi.com): bolsa de previsão regulada nos EUA. Contratos binários de US$ 1 (Sim/Não)
 * por resultado, como a Polymarket. API REST pública para leitura, sem chave
 * (`api.elections.kalshi.com/trade-api/v2`). O site fica atrás do checkpoint da Vercel; a API não.
 *  - `GET /series?tags=Esports` — séries de eSports (descoberta; ver SERIES_RE);
 *  - `GET /events?series_ticker=<s>&status=open&with_nested_markets=true` — jogos abertos da série;
 *  - `GET /markets/orderbooks?tickers=<a>&tickers=<b>...` — livro de até 100 mercados por chamada.
 *
 * Cada jogo aparece em até quatro séries com o mesmo código no ticker do evento
 * (`KXCS2GAME-26DEC162030KEEPTALKINGSP`, `KXCS2MAP-…SP-2`, `KXCS2SPREAD-…`, `KXCS2TOTALMAPS-…`):
 *  - GAME: um mercado por time ("X wins"). Com dois mercados mutuamente exclusivos, "Não B" = "Sim A";
 *    vale o mais barato dos dois. Melhor de 2 (empate possível) fica em outra série (`…GAME3WAY`);
 *  - MAP: o mesmo, com o número do mapa no fim do ticker do evento;
 *  - SPREAD: "X wins by over 1.5 maps" = X −1.5 no Sim e o outro +1.5 no Não;
 *  - TOTALMAPS: "over 2.5 maps" = mais no Sim e menos no Não.
 *
 * O livro só traz os lances de compra (bids) de Sim e de Não. Comprar Sim ao preço p é casar com um
 * lance de Não a 1−p, e vice-versa. A odd publicada é a média para comprar `minFillUsd` (sem a
 * taxa); o motor aplica a taxa de taker (`takerFeeRate`, 0,07·p·(1−p) por contrato, igual à forma
 * da Polymarket). A Kalshi arredonda a taxa da ordem para cima no centavo: diferença de centavos.
 *
 * O ticker traz a data e a hora marcadas no horário de Nova York (`26DEC162030` = 16/12/2026 20:30 ET).
 */

/** Séries usadas: modalidade + escopo. CSGO é o nome antigo das séries de CS2. */
export const SERIES_RE = /^KX(CS2|CSGO|VALORANT|DOTA2|LOL|MLBB|R6|RL|ROCKETLEAGUE|COD|OW)(GAME|MAP|SPREAD|TOTALMAPS)$/;

const GAME_OF: Record<string, Game> = {
  CS2: 'cs2',
  CSGO: 'cs2',
  VALORANT: 'valorant',
  DOTA2: 'dota2',
  LOL: 'lol',
  MLBB: 'mlbb',
  R6: 'r6',
  RL: 'rl',
  ROCKETLEAGUE: 'rl',
  COD: 'cod',
  OW: 'overwatch',
};

export type Scope = 'GAME' | 'MAP' | 'SPREAD' | 'TOTALMAPS';

export function seriesInfo(ticker: string): { game: Game; scope: Scope } | null {
  const m = SERIES_RE.exec(ticker);
  return m ? { game: GAME_OF[m[1]], scope: m[2] as Scope } : null;
}

export interface KalshiMarket {
  ticker: string;
  status: string;
  title?: string;
  yes_sub_title?: string;
  floor_strike?: number;
  strike_type?: string;
  yes_ask_dollars?: string;
  no_ask_dollars?: string;
}

export interface KalshiEvent {
  event_ticker: string;
  series_ticker: string;
  title: string;
  sub_title?: string;
  mutually_exclusive?: boolean;
  product_metadata?: { competition?: string; competition_scope?: string };
  markets?: KalshiMarket[];
}

/** Livro de um mercado: lances de compra [preço em dólar, contratos], como a API devolve. */
export interface KalshiBook {
  yes_dollars?: Array<[string, string]>;
  no_dollars?: Array<[string, string]>;
}

const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** Horário de parede em Nova York -> epoch ms (acerta o horário de verão). */
function nyToUtc(y: number, mo: number, d: number, h: number, mi: number): number {
  const wall = Date.UTC(y, mo, d, h, mi);
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(nyParts.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    const seen = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
    t += wall - seen;
  }
  return t;
}

/** Código do jogo (comum às séries) e início, a partir do ticker do evento. */
export function parseEventTicker(eventTicker: string): { code: string; map?: number; startTime?: number } | null {
  const parts = eventTicker.split('-');
  if (parts.length < 2) return null;
  const code = parts[1];
  const map = parts.length > 2 && /^\d+$/.test(parts[2]) ? Number(parts[2]) : undefined;
  const m = /^(\d{2})([A-Z]{3})(\d{2})(\d{2})(\d{2})/.exec(code);
  const mo = m ? MONTHS[m[2]] : undefined;
  const startTime = m && mo !== undefined ? nyToUtc(2000 + Number(m[1]), mo, Number(m[3]), Number(m[4]), Number(m[5])) : undefined;
  return { code, map, startTime };
}

/** "Keep Talking vs. Swole Patrol: Map 2 Winner" -> ["Keep Talking", "Swole Patrol"]. */
export function teamsOf(title: string): [string, string] | null {
  const head = title.replace(/:[^:]*$/, '').trim();
  const m = /^(.+?)\s+vs\.?\s+(.+)$/i.exec(head);
  return m ? [m[1].trim(), m[2].trim()] : null;
}

/** De que time é o mercado: o nome do time com que o texto começa (o mais longo, se os dois servem). */
export function sideOf(text: string | undefined, teamA: string, teamB: string): 'A' | 'B' | null {
  const t = (text ?? '').toLowerCase();
  const a = t.startsWith(teamA.toLowerCase());
  const b = t.startsWith(teamB.toLowerCase());
  if (a && b) return teamA.length >= teamB.length ? 'A' : 'B';
  return a ? 'A' : b ? 'B' : null;
}

/** Níveis para comprar Sim (ou Não): os lances do lado oposto a 1−p, do mais barato ao mais caro. */
export function askLevels(book: KalshiBook | undefined, buy: 'yes' | 'no'): DepthLevel[] {
  const bids = (buy === 'yes' ? book?.no_dollars : book?.yes_dollars) ?? [];
  return bids
    .map(([p, s]) => [Math.round((1 - Number(p)) * 10_000) / 10_000, Number(s)] as DepthLevel)
    .filter(([p, s]) => p > 0 && p < 1 && s > 0)
    .sort((x, y) => x[0] - y[0]);
}

export interface SidePrice {
  odds: number;
  depth: DepthLevel[];
  /** USD disponível no livro */
  liquidity: number;
}

/** Odd média para comprar `minFill` dólares; null se o livro não chega lá. */
export function fill(levels: DepthLevel[], minFill: number, maxLevels = 15): SidePrice | null {
  const depth = levels.slice(0, maxLevels);
  const f = depthOdds(depth, minFill);
  if (!f || f.filled < minFill - 1e-9) return null;
  return { odds: f.odds, depth, liquidity: Math.round(depth.reduce((s, [p, n]) => s + p * n, 0) * 100) / 100 };
}

const better = (x: SidePrice | null, y: SidePrice | null): SidePrice | null => (!x ? y : !y ? x : y.odds > x.odds ? y : x);

export interface KalshiQuoteOdds {
  spec: MarketSpec;
  a: SidePrice | null;
  b: SidePrice | null;
}

/**
 * Mercados do motor que saem de um evento da Kalshi, com a odd de cada lado.
 * `teamA`/`teamB` vêm do título do evento, na ordem dele (a mesma em todas as séries do jogo).
 */
export function eventMarkets(
  ev: KalshiEvent,
  scope: Scope,
  teamA: string,
  teamB: string,
  books: Map<string, KalshiBook>,
  minFill: number,
  maxLevels = 15,
): KalshiQuoteOdds[] {
  const markets = (ev.markets ?? []).filter((m) => m.status === 'active');
  const price = (m: KalshiMarket, buy: 'yes' | 'no') => fill(askLevels(books.get(m.ticker), buy), minFill, maxLevels);
  if (scope === 'GAME' || scope === 'MAP') {
    let spec: MarketSpec = WINNER;
    if (scope === 'MAP') {
      const n = parseEventTicker(ev.event_ticker)?.map;
      if (n === undefined || !isMapNumber(n)) return [];
      spec = { type: 'map', line: n };
    }
    if (markets.length !== 2) return [];
    const byTeam: Partial<Record<'A' | 'B', KalshiMarket>> = {};
    for (const m of markets) {
      const s = sideOf(m.yes_sub_title, teamA, teamB) ?? sideOf(m.title, teamA, teamB);
      if (s) byTeam[s] = m;
    }
    const ma = byTeam.A;
    const mb = byTeam.B;
    if (!ma || !mb) return [];
    // Dois resultados que se excluem: "Não B" paga exatamente quando "Sim A" paga.
    const exclusive = ev.mutually_exclusive !== false;
    const a = exclusive ? better(price(ma, 'yes'), price(mb, 'no')) : price(ma, 'yes');
    const b = exclusive ? better(price(mb, 'yes'), price(ma, 'no')) : price(mb, 'yes');
    return [{ spec, a, b }];
  }
  const out: KalshiQuoteOdds[] = [];
  for (const m of markets) {
    const line = Number(m.floor_strike);
    if (m.strike_type !== 'greater' || !isHalfLine(line)) continue;
    if (scope === 'TOTALMAPS') {
      out.push({ spec: { type: 'total', line }, a: price(m, 'yes'), b: price(m, 'no') });
      continue;
    }
    // SPREAD: "X wins by over 1.5" = X −1.5 (Sim) contra o outro +1.5 (Não). A linha é a do time A.
    const s = sideOf(m.yes_sub_title, teamA, teamB) ?? sideOf(m.title, teamA, teamB);
    if (s === 'A') out.push({ spec: { type: 'handicap', line: -line }, a: price(m, 'yes'), b: price(m, 'no') });
    else if (s === 'B') out.push({ spec: { type: 'handicap', line }, a: price(m, 'no'), b: price(m, 'yes') });
  }
  return out;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export interface KalshiOptions {
  apiBase: string;
  siteUrl: string;
  /** Odd = média para comprar isto (USD); menos que isso no livro não vira odd */
  minFillUsd: number;
  depthLevels: number;
  /** Taxa de taker (fração de p·(1−p) por contrato); vezes o `fee_multiplier` da série */
  takerFeeRate: number;
  gapMs: number;
  /** A cada quanto a lista de séries de eSports é relida */
  seriesIntervalMs: number;
  /** A cada quanto os jogos de uma série com jogo aberto são relidos (sem jogo: 10×) */
  listIntervalMs: number;
  liveIntervalMs: number;
  prematchIntervalMs: number;
  prematchHours: number;
  browser?: string;
  proxyUrl?: string;
}

interface SeriesState {
  ticker: string;
  title: string;
  game: Game;
  scope: Scope;
  feeMultiplier: number;
  nextAt: number;
  events: KalshiEvent[];
}

interface Tracked {
  ev: KalshiEvent;
  series: SeriesState;
  teamA: string;
  teamB: string;
  startTime?: number;
  code: string;
  nextAt: number;
}

const BATCH = 100;

export class KalshiSource implements Source {
  readonly name = 'kalshi';
  private readonly log = createLogger('kalshi');
  private readonly net = new NetStats();
  private readonly http: HttpClient;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latencyMs?: number;
  private seriesAt = 0;
  private readonly series = new Map<string, SeriesState>();
  /** evento -> jogo acompanhado */
  private readonly tracked = new Map<string, Tracked>();
  private readonly books = new Map<string, KalshiBook>();
  private readonly owned = new Map<string, { at: number; ttl: number }>();
  private readonly published = new Map<string, string>();
  private counts = { live: 0, pre: 0 };

  constructor(
    private readonly store: OddsStore,
    private readonly opts: KalshiOptions,
  ) {
    this.http = new HttpClient(
      { browser: opts.browser, proxyUrl: opts.proxyUrl, minGapMs: opts.gapMs, timeoutMs: 20_000, headers: { accept: 'application/json' } },
      'kalshi',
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
      book: 'kalshi',
      state: this.state,
      quotes: this.store.count('kalshi'),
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
      if (res.status === 429) err.retryAfterMs = retryAfterMs(res.retryAfter ?? null, 5_000) + 500;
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
        const did = (await this.refreshSeries()) || (await this.refreshDueSeries()) || (await this.fetchDueBooks());
        if (!did) wait = 500;
        fails = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = `${this.counts.live} ao vivo · ${this.counts.pre} pré-jogo`;
      } catch (err) {
        const e = err as HttpError;
        fails++;
        this.state = fails > 2 ? 'disconnected' : 'degraded';
        this.detail = e.status === 403 || e.status === 503 ? `bloqueado (${e.message})` : e.message;
        if (fails === 1 || fails % 10 === 0 || e.status === 429) this.log.warn(`falhou (${fails}x): ${e.message}`);
        wait = e.retryAfterMs ?? backoffDelay(fails, 2_000, 60_000);
      }
      this.sweep();
      if (wait) await sleep(wait);
    }
  }

  /** Lista de séries de eSports (de hora em hora). */
  private async refreshSeries(): Promise<boolean> {
    const now = Date.now();
    if (now - this.seriesAt < this.opts.seriesIntervalMs) return false;
    this.seriesAt = now;
    const res = await this.get<{ series?: Array<{ ticker: string; title: string; fee_multiplier?: number }> }>('/series?tags=Esports');
    const seen = new Set<string>();
    for (const s of res.series ?? []) {
      const info = seriesInfo(s.ticker);
      if (!info) continue;
      seen.add(s.ticker);
      const prev = this.series.get(s.ticker);
      this.series.set(s.ticker, {
        ticker: s.ticker,
        title: s.title,
        ...info,
        feeMultiplier: Number(s.fee_multiplier ?? 1) || 1,
        nextAt: prev?.nextAt ?? 0,
        events: prev?.events ?? [],
      });
    }
    for (const t of this.series.keys()) if (!seen.has(t)) this.series.delete(t);
    this.log.info(`${this.series.size} séries de eSports`);
    return true;
  }

  /** Relê os jogos abertos da série mais atrasada. */
  private async refreshDueSeries(): Promise<boolean> {
    const now = Date.now();
    const due = [...this.series.values()].filter((s) => s.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt)[0];
    if (!due) return false;
    const res = await this.get<{ events?: KalshiEvent[] }>(
      `/events?series_ticker=${due.ticker}&status=open&with_nested_markets=true&limit=200`,
    );
    due.events = res.events ?? [];
    due.nextAt = now + (due.events.length ? this.opts.listIntervalMs : this.opts.listIntervalMs * 10);
    this.rebuildTracked();
    return true;
  }

  private rebuildTracked(): void {
    const now = Date.now();
    const horizon = now + this.opts.prematchHours * 3_600_000;
    const seen = new Set<string>();
    for (const s of this.series.values()) {
      for (const ev of s.events) {
        const parsed = parseEventTicker(ev.event_ticker);
        const teams = teamsOf(ev.title);
        if (!parsed || !teams) continue;
        if (parsed.startTime && parsed.startTime > horizon) continue;
        // Jogo marcado há mais de 12 h e ainda aberto: resultado pendente, sem negociação útil.
        if (parsed.startTime && parsed.startTime < now - 12 * 3_600_000) continue;
        seen.add(ev.event_ticker);
        const prev = this.tracked.get(ev.event_ticker);
        this.tracked.set(ev.event_ticker, {
          ev,
          series: s,
          teamA: teams[0],
          teamB: teams[1],
          startTime: parsed.startTime,
          code: parsed.code,
          nextAt: prev?.nextAt ?? 0,
        });
      }
    }
    for (const t of this.tracked.keys()) if (!seen.has(t)) this.tracked.delete(t);
    let live = 0;
    for (const t of this.tracked.values()) if (this.isLive(t, now)) live++;
    this.counts = { live, pre: this.tracked.size - live };
  }

  private isLive(t: Tracked, now: number): boolean {
    return t.startTime !== undefined && t.startTime <= now;
  }

  /** Livros dos jogos mais atrasados (até 100 mercados por chamada). */
  private async fetchDueBooks(): Promise<boolean> {
    const now = Date.now();
    const due = [...this.tracked.values()].filter((t) => t.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt);
    if (!due.length) return false;
    const batch: Tracked[] = [];
    const tickers: string[] = [];
    for (const t of due) {
      const ms = (t.ev.markets ?? []).filter((m) => m.status === 'active').map((m) => m.ticker);
      if (!ms.length) {
        t.nextAt = now + this.opts.prematchIntervalMs;
        continue;
      }
      if (tickers.length + ms.length > BATCH) break;
      tickers.push(...ms);
      batch.push(t);
    }
    if (!tickers.length) return false;
    const res = await this.get<{ orderbooks?: Array<{ ticker: string; orderbook_fp?: KalshiBook }> }>(
      `/markets/orderbooks?${tickers.map((x) => `tickers=${encodeURIComponent(x)}`).join('&')}`,
    );
    for (const b of res.orderbooks ?? []) this.books.set(b.ticker, b.orderbook_fp ?? {});
    for (const t of batch) {
      const every = this.isLive(t, now) ? this.opts.liveIntervalMs : this.opts.prematchIntervalMs;
      t.nextAt = now + every;
      this.apply(t, every);
    }
    return true;
  }

  private apply(t: Tracked, every: number): void {
    const now = Date.now();
    const live = this.isLive(t, now);
    const ttl = live ? Math.max(15_000, every * 4) : every * 3 + 60_000;
    const { ev, series: s, teamA, teamB } = t;
    const eventKey = `kalshi:${s.game}:${t.code}`;
    const league = ev.product_metadata?.competition || undefined;
    const url = `${this.opts.siteUrl}/markets/${s.ticker.toLowerCase()}/${slug(s.title) || 'esports'}/${ev.event_ticker.toLowerCase()}`;
    const feeRate = this.opts.takerFeeRate * s.feeMultiplier;
    for (const m of eventMarkets(ev, s.scope, teamA, teamB, this.books, this.opts.minFillUsd, this.opts.depthLevels)) {
      if (!m.a || !m.b) continue;
      const fields = derivedQuoteFields(eventKey, m.spec, teamA, teamB, s.game);
      this.owned.set(fields.key, { at: now, ttl });
      const sig = `${m.a.odds}|${m.a.liquidity}|${m.b.odds}|${m.b.liquidity}|${live}`;
      const prev = this.store.get(fields.key);
      if (prev && this.published.get(fields.key) === sig) {
        prev.updatedAt = now;
        prev.ttlMs = ttl;
        continue;
      }
      this.published.set(fields.key, sig);
      const q: Quote = {
        ...fields,
        book: 'kalshi',
        marketId: ev.event_ticker,
        game: s.game,
        league,
        eventName: `${teamA} vs ${teamB}`,
        teamA,
        teamB,
        startTime: t.startTime,
        oddsA: m.a.odds,
        oddsB: m.b.odds,
        maxStakeA: m.a.liquidity,
        maxStakeB: m.b.liquidity,
        depthA: m.a.depth,
        depthB: m.b.depth,
        takerFeeRate: feeRate,
        url,
        updatedAt: now,
        ttlMs: ttl,
      };
      this.store.upsert(q);
    }
  }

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
