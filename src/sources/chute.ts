import { EventEmitter } from 'node:events';
import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, WINNER } from '../core/markets.js';
import { NetStats } from './netStats.js';
import type { BoostOffer } from './stakeBoosts.js';
import type { Game, MarketSpec, PromoListing, Quote, Source, SourceStatus } from '../types.js';

/**
 * Chute da Sorte (br-chutedasorte.com): plataforma própria, integrada com autorização escrita do
 * operador. Usa as mesmas rotas JSON que o site consome (respondem direto ao servidor, sem navegador):
 *  - `GET /api/matches?status=prematch|live&limite=100&depois=<n>`: jogos com os mercados
 *    principais em `odds.main` (cada seleção traz `canonical: {market, outcome, line}`);
 *  - `GET /api/boosts`: Super Odds (`kind: 'odds'`: +`percent`% ou odd fixa `fixedPrice` nas
 *    seleções `keys` de um jogo) e turbinadas de Criar Aposta (`match`/`combo`), com os jogos;
 *  - `GET /api/matches/<id>`: todos os mercados do jogo (para Super Odd fora dos principais).
 * Chave de seleção do site: `c|<mercado>|<resultado>|<linha ou vazio>`.
 */

export interface ChuteSelection {
  name: string;
  price: number | null;
  line: number | null;
  canonical?: { market?: string; outcome?: string; line?: number | null } | null;
}
export interface ChuteMarket {
  name: string;
  type?: string | null;
  group?: string;
  selections: ChuteSelection[];
}
export interface ChuteMatch {
  id: number;
  sport: string;
  start: string;
  status: string;
  country?: string | null;
  competition?: string | null;
  teams: { home: { name: string }; away: { name: string } };
  odds: { main?: ChuteMarket[] } & Record<string, ChuteMarket[] | undefined>;
}
export interface ChuteBoost {
  id: string | number;
  /** odds = SuperOdds (seleções `keys`); match = Criar Aposta turbinada; combo = combinada turbinada */
  kind: 'odds' | 'match' | 'combo' | string;
  matchId: number;
  keys?: string[];
  percent?: number | null;
  fixedPrice?: number | null;
  endsAt?: number | string | null;
  maxStake?: number | null;
  /** A Super Odd vale também dentro de múltiplas */
  multiples?: boolean;
  tier?: string;
}

/** Esporte do site -> modalidade do painel (os demais não têm par nas outras casas). */
const CHUTE_GAMES: Record<string, Game> = { soccer: 'soccer', basketball: 'basketball', tennis: 'tennis', mma: 'mma' };
const SPORT_NAMES: Record<string, string> = { soccer: 'Futebol', basketball: 'Basquete', tennis: 'Tênis', mma: 'MMA' };
export const chuteGame = (sport: string): Game | null => CHUTE_GAMES[sport] ?? null;

const parseTime = (s?: string | number | null): number | undefined => {
  if (typeof s === 'number') return Number.isFinite(s) && s > 0 ? s : undefined;
  const t = Date.parse(s ?? '');
  return Number.isFinite(t) ? t : undefined;
};
const pct = (base: number, boosted: number) => Math.round((boosted / base - 1) * 10_000) / 100;

/** Chave da seleção no formato do site (`c|1x2|home|`, `c|total_goals|over|2.5`). */
export function selectionKey(s: ChuteSelection): string | null {
  const c = s.canonical;
  if (!c?.market || !c.outcome) return null;
  return `c|${c.market}|${c.outcome}|${c.line ?? ''}`;
}

/** Odd com a Super Odd, como o site calcula: +percent% (2 casas, mínimo 1,01) ou a odd fixa, se maior. */
export function chuteBoosted(price: number, b: Pick<ChuteBoost, 'percent' | 'fixedPrice'>): number {
  if (b.fixedPrice != null) return Math.max(price, Number(b.fixedPrice));
  return Math.max(1.01, Math.round(price * (1 + Number(b.percent ?? 0) / 100) * 100) / 100);
}

const priceOf = (s?: ChuteSelection): number | null => {
  const p = Number(s?.price);
  return s && s.price != null && p > 1 ? p : null;
};

export interface ChuteOdds {
  spec: MarketSpec;
  a: number | null;
  b: number | null;
  draw?: number | null;
}

/**
 * Mercados do jogo inteiro: vencedor (1X2 no futebol), handicap e total (só linhas x.5) e ambas
 * marcam. Ficam de fora o 1X2 com pagamento antecipado (regra própria) e o total de rounds do MMA
 * (unidade diferente das outras casas).
 */
export function chuteMarkets(m: ChuteMatch, game: Game): ChuteOdds[] {
  const sels = (m.odds?.main ?? []).flatMap((g) => g.selections ?? []);
  const find = (market: string, outcome: string, line?: number) =>
    sels.find((s) => s.canonical?.market === market && s.canonical.outcome === outcome && (line === undefined || Number(s.canonical.line) === line));
  const out: ChuteOdds[] = [];
  if (game === 'soccer') {
    const [h, d, a] = [find('1x2', 'home'), find('1x2', 'draw'), find('1x2', 'away')];
    if (h || d || a) out.push({ spec: WINNER, a: priceOf(h), b: priceOf(a), draw: priceOf(d) });
    const y = find('btts', 'yes');
    const n = find('btts', 'no');
    if (y || n) out.push({ spec: { type: 'btts' }, a: priceOf(y), b: priceOf(n) });
  } else {
    const h = find('winner', 'home');
    const a = find('winner', 'away');
    if (h || a) out.push({ spec: WINNER, a: priceOf(h), b: priceOf(a) });
  }
  for (const s of sels) {
    const c = s.canonical;
    const line = Number(c?.line);
    if (!c || !isHalfLine(line)) continue;
    if (c.market === 'handicap' && c.outcome === 'home') {
      const away = find('handicap', 'away', -line);
      out.push({ spec: { type: 'handicap', line }, a: priceOf(s), b: priceOf(away) });
    } else if ((c.market === 'total_goals' || (c.market === 'total_points' && game !== 'mma')) && c.outcome === 'over') {
      const under = find(c.market, 'under', line);
      out.push({ spec: { type: 'total', line }, a: priceOf(s), b: priceOf(under) });
    }
  }
  return out;
}

const eventUrl = (siteUrl: string, id: number) => `${siteUrl}/matches/${id}`;
const lineText = (s: ChuteSelection) => (s.line != null && !s.name.includes(String(s.line)) ? `${s.name} ${s.line}` : s.name);

/** Seleção da chave em qualquer mercado do jogo, com o mercado dela. */
function findByKey(m: ChuteMatch, key: string): { market: ChuteMarket; sel: ChuteSelection } | null {
  for (const groups of Object.values(m.odds ?? {})) {
    for (const market of groups ?? []) {
      const sel = market.selections?.find((s) => selectionKey(s) === key);
      if (sel) return { market, sel };
    }
  }
  return null;
}

/** Papel da seleção no vencedor (1X2 ou 2 vias). */
const roleOf = (s: ChuteSelection) => {
  const o = s.canonical?.outcome;
  return (o === 'home' ? 'home' : o === 'away' ? 'away' : o === 'draw' ? 'draw' : 'other') as 'home' | 'away' | 'draw' | 'other';
};

export interface ChuteBoostResult {
  listings: PromoListing[];
  offers: BoostOffer[];
  /** Turbinadas de Criar Aposta (a odd depende das seleções escolhidas: não entram na lista) */
  builders: number;
  /** Super Odds cuja seleção não foi achada nos mercados do jogo */
  missing: number;
}

/**
 * Super Odds -> itens da aba Promoções; as do vencedor (1X2 ou 2 vias, com todas as odds) também
 * viram oferta para o motor de sure (o resto do mercado com a odd normal).
 */
export function parseChuteBoosts(boosts: ChuteBoost[], matches: ChuteMatch[], siteUrl: string, now = Date.now()): ChuteBoostResult {
  const byId = new Map(matches.map((m) => [m.id, m]));
  const res: ChuteBoostResult = { listings: [], offers: [], builders: 0, missing: 0 };
  for (const b of boosts) {
    if (b.kind !== 'odds') {
      res.builders++;
      continue;
    }
    const m = byId.get(b.matchId);
    const ends = parseTime(b.endsAt);
    if (!m || (ends && ends <= now)) continue;
    const start = parseTime(m.start);
    if ((start && start <= now) || m.status !== 'scheduled') continue;
    const game = chuteGame(m.sport) ?? undefined;
    const home = m.teams?.home?.name ?? '';
    const away = m.teams?.away?.name ?? '';
    const league = [m.country, m.competition?.trim()].filter(Boolean).join(' - ') || undefined;
    for (const key of b.keys ?? []) {
      const hit = findByKey(m, key);
      const base = priceOf(hit?.sel);
      if (!hit || !base) {
        res.missing++;
        continue;
      }
      const odds = chuteBoosted(base, b);
      if (!(odds > base)) continue;
      const id = `chute:${b.id}:${key}`;
      const marketKind = hit.sel.canonical?.market;
      const winnerMarket = (marketKind === '1x2' && game === 'soccer') || (marketKind === 'winner' && game && game !== 'soccer');
      const listing: PromoListing = {
        id,
        book: 'chute',
        kind: 'boost',
        game,
        sport: SPORT_NAMES[m.sport] ?? m.sport,
        eventName: `${home} vs ${away}`,
        league,
        startTime: start,
        endsAt: ends ?? start,
        market: hit.market.name,
        selection: lineText(hit.sel),
        baseOdds: base,
        odds,
        boostPct: pct(base, odds),
        maxStake: b.maxStake ?? undefined,
        currency: 'BRL',
        coverable: false,
        url: eventUrl(siteUrl, m.id),
        updatedAt: now,
      };
      res.listings.push(listing);
      if (!winnerMarket || !game) continue;
      const outs = hit.market.selections ?? [];
      if (!(outs.length === 2 || outs.length === 3) || outs.some((o) => !priceOf(o) || roleOf(o) === 'other')) continue;
      res.offers.push({
        id,
        book: 'chute',
        promoId: String(b.id),
        name: `Super Odd Chute da Sorte: ${hit.market.name} - ${hit.sel.name}`,
        kind: b.fixedPrice != null ? 'fixed' : 'percent',
        value: b.fixedPrice != null ? Number(b.fixedPrice) : Number(b.percent ?? 0),
        maxStake: b.maxStake ?? undefined,
        currency: 'BRL',
        endsAt: ends ?? start,
        claimed: false,
        game,
        fixtureId: String(m.id),
        eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
        league,
        home,
        away,
        startTime: start,
        url: eventUrl(siteUrl, m.id),
        market: { id: `${m.id}:${marketKind}`, templateExtId: outs.length === 3 ? '1' : '186', name: hit.market.name },
        outcomes: outs.map((o, i) => ({
          id: selectionKey(o) ?? String(i),
          extId: String(i + 1),
          name: roleOf(o) === 'draw' ? 'Empate' : o.name,
          odds: priceOf(o)!,
          active: true,
          role: roleOf(o),
        })),
        boostedOutcomeId: key,
        baseOdds: base,
        boostedOdds: odds,
        updatedAt: now,
      });
      listing.coverable = true;
    }
  }
  return res;
}

export interface ChuteOptions {
  apiBase: string;
  siteUrl: string;
  /** Intervalo da varredura completa do pré-jogo (todas as páginas) */
  prematchIntervalMs: number;
  liveIntervalMs: number;
  boostsIntervalMs: number;
  /** Pausa mínima entre duas requisições */
  gapMs: number;
  /** Buscar as Super Odds (aba Promoções e sure com odd aumentada) */
  boosts: boolean;
}

type Feed = 'prematch' | 'live';

/** Odds para o motor de sure (store) e, com `boosts`, eventos `offers`/`listings` das Super Odds. */
export class ChuteSource extends EventEmitter implements Source {
  readonly name = 'chute';
  private readonly log = createLogger('chute');
  private readonly net = new NetStats();
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latencyMs?: number;
  private readonly keys: Record<Feed, Set<string>> = { prematch: new Set(), live: new Set() };
  private readonly published = new Map<string, string>();
  /** Varredura do pré-jogo em andamento: chaves vistas e próxima página */
  private sweep: { keys: Set<string>; after: number; matches: number } | null = null;
  private nextPrematch = 0;
  private nextLive = 0;
  private nextBoosts = 0;
  private counts = { prematch: 0, live: 0, boosts: 0 };
  /** Jogos já vistos (a Super Odd pode citar um que não veio no payload das turbinadas) */
  private readonly matchCache = new Map<number, ChuteMatch>();

  constructor(
    private readonly store: OddsStore,
    private readonly opts: ChuteOptions,
  ) {
    super();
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
      book: 'chute',
      state: this.state,
      quotes: this.store.count('chute'),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.latencyMs,
      ...this.net.fields(),
    };
  }

  private async get<T>(path: string): Promise<T> {
    const t0 = Date.now();
    const res = await fetch(`${this.opts.apiBase}${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'hero-sures/1.0' },
      signal: AbortSignal.timeout(30_000),
    });
    this.net.record(res.status);
    if (!res.ok) {
      const err = new Error(`${path.split('?')[0]}: HTTP ${res.status}`) as Error & { status?: number; retryAfterMs?: number };
      err.status = res.status;
      const ra = Number(res.headers.get('retry-after'));
      if (res.status === 429) err.retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 60_000;
      throw err;
    }
    const body = (await res.json()) as T;
    this.latencyMs = Date.now() - t0;
    return body;
  }

  /** Próxima tarefa: ao vivo tem prioridade; depois Super Odds; depois uma página do pré-jogo. */
  private async tick(now: number): Promise<boolean> {
    if (now >= this.nextLive) {
      this.nextLive = now + this.opts.liveIntervalMs;
      const body = await this.get<{ matches?: ChuteMatch[] }>('/api/matches?status=live&limite=100');
      const keys = this.apply(body.matches ?? [], 'live');
      this.prune('live', keys);
      this.counts.live = body.matches?.length ?? 0;
      return true;
    }
    if (this.opts.boosts && now >= this.nextBoosts) {
      this.nextBoosts = now + this.opts.boostsIntervalMs;
      await this.scanBoosts();
      return true;
    }
    if (!this.sweep && now >= this.nextPrematch) this.sweep = { keys: new Set(), after: 0, matches: 0 };
    if (this.sweep) {
      const s = this.sweep;
      const q = `/api/matches?status=prematch&limite=100${s.after ? `&depois=${s.after}` : ''}`;
      const body = await this.get<{ matches?: ChuteMatch[]; next?: number | null }>(q);
      for (const k of this.apply(body.matches ?? [], 'prematch')) s.keys.add(k);
      s.matches += body.matches?.length ?? 0;
      if (body.next && body.next > s.after && (body.matches?.length ?? 0) > 0) s.after = body.next;
      else {
        this.prune('prematch', s.keys);
        this.counts.prematch = s.matches;
        this.sweep = null;
        this.nextPrematch = Date.now() + this.opts.prematchIntervalMs;
      }
      return true;
    }
    return false;
  }

  private async scanBoosts(): Promise<void> {
    const body = await this.get<{ boosts?: ChuteBoost[]; matches?: ChuteMatch[] }>('/api/boosts');
    const boosts = body.boosts ?? [];
    const matches = new Map<number, ChuteMatch>((body.matches ?? []).map((m) => [m.id, m]));
    // Super Odd fora dos mercados principais: busca o jogo completo.
    for (const b of boosts) {
      if (b.kind !== 'odds') continue;
      const m = matches.get(b.matchId) ?? this.matchCache.get(b.matchId);
      if (m && (b.keys ?? []).every((k) => findByKey(m, k))) {
        matches.set(m.id, m);
        continue;
      }
      try {
        await sleep(this.opts.gapMs);
        matches.set(b.matchId, await this.get<ChuteMatch>(`/api/matches/${b.matchId}`));
      } catch (err) {
        this.log.warn(`jogo ${b.matchId} da Super Odd`, err);
      }
    }
    const r = parseChuteBoosts(boosts, [...matches.values()], this.opts.siteUrl);
    this.counts.boosts = r.listings.length;
    if (r.missing) this.log.debug(`${r.missing} Super Odds sem a seleção nos mercados do jogo`);
    this.emit('offers', r.offers);
    this.emit('listings', r.listings);
  }

  private async loop(): Promise<void> {
    let fails = 0;
    while (!this.stopped) {
      let wait = this.opts.gapMs;
      try {
        const worked = await this.tick(Date.now());
        if (!worked) wait = Math.max(this.opts.gapMs, Math.min(this.nextLive, this.nextPrematch, this.opts.boosts ? this.nextBoosts : Infinity) - Date.now());
        fails = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        const c = this.counts;
        this.detail = `${c.prematch} pré-jogo · ${c.live} ao vivo${this.opts.boosts ? ` · ${c.boosts} Super Odds` : ''}`;
      } catch (err) {
        fails++;
        const e = err as Error & { status?: number; retryAfterMs?: number };
        this.state = fails > 2 ? 'disconnected' : 'degraded';
        this.detail = e.status === 403 || e.status === 503 ? `bloqueado pelo site (${e.message})` : e.message;
        wait = e.retryAfterMs ?? backoffDelay(fails, 2_000, 60_000);
        if (fails === 1 || fails % 10 === 0) this.log.warn(`falhou (${fails}x)`, err);
      }
      await sleep(wait);
    }
  }

  /** Publica as odds dos jogos; devolve as chaves publicadas. */
  private apply(matches: ChuteMatch[], feed: Feed): Set<string> {
    const keys = new Set<string>();
    const now = Date.now();
    for (const m of matches) {
      this.matchCache.set(m.id, m);
      const game = chuteGame(m.sport);
      const teamA = m.teams?.home?.name?.trim();
      const teamB = m.teams?.away?.name?.trim();
      if (!game || !teamA || !teamB) continue;
      const start = Date.parse(m.start);
      const eventKey = `chute:${m.id}`;
      const league = [m.country, m.competition?.trim()].filter(Boolean).join(' - ') || undefined;
      for (const o of chuteMarkets(m, game)) {
        const fields = derivedQuoteFields(eventKey, o.spec, teamA, teamB, game);
        keys.add(fields.key);
        const sig = `${o.a}|${o.b}|${o.draw}|${feed}`;
        const prev = this.store.get(fields.key);
        if (prev && this.published.get(fields.key) === sig) {
          prev.updatedAt = now;
          continue;
        }
        this.published.set(fields.key, sig);
        const q: Quote = {
          ...fields,
          book: 'chute',
          marketId: String(m.id),
          game,
          league,
          eventName: league ? `${teamA} vs ${teamB} - ${league}` : `${teamA} vs ${teamB}`,
          teamA,
          teamB,
          startTime: Number.isFinite(start) ? start : undefined,
          oddsA: o.a,
          oddsB: o.b,
          url: eventUrl(this.opts.siteUrl, m.id),
          updatedAt: now,
          // Pré-jogo é varrido com menos frequência: vale até a próxima varredura terminar.
          ttlMs: feed === 'prematch' ? this.opts.prematchIntervalMs * 2 + 120_000 : undefined,
        };
        if (o.draw !== undefined) q.oddsDraw = o.draw;
        this.store.upsert(q);
      }
    }
    if (this.matchCache.size > 5_000) this.matchCache.clear();
    return keys;
  }

  /** Remove o que sumiu do feed (sem apagar o que o outro feed ainda publica). */
  private prune(feed: Feed, seen: Set<string>): void {
    const other = this.keys[feed === 'live' ? 'prematch' : 'live'];
    for (const key of this.keys[feed]) {
      if (seen.has(key) || other.has(key)) continue;
      this.published.delete(key);
      this.store.remove(key);
    }
    this.keys[feed] = seen;
  }
}
