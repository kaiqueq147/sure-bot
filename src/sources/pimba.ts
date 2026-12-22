import { EventEmitter } from 'node:events';
import type { OddsStore } from '../core/OddsStore.js';
import { createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, WINNER } from '../core/markets.js';
import { breather } from '../core/workQueue.js';
import { detectGame, normalizeSportTeam } from '../matching/normalize.js';
import type { HttpClient } from './impit.js';
import { NetStats } from './netStats.js';
import type { Game, MarketSpec, PromoListing, Source, SourceStatus } from '../types.js';

/**
 * Pimba (pimba.io): plataforma própria (Vue, servidor Fiber, CloudFront), com odds da LSports e de um
 * segundo provedor nos eSports. As páginas passam por um desafio do AWS WAF (202), mas a API JSON que
 * o site usa responde sem login nem desafio, de qualquer país. Base `/api/sportsbook/public/v2`:
 *  - `GET /sports?sportService=LIVE`: esportes com jogo ao vivo agora;
 *  - `GET /listing/tournaments-with-events?sportId=1&sportService=LIVE|PREMATCH&offset=0&limit=50`:
 *    jogos por torneio, sem preço (`offset`/`limit` contam torneios);
 *  - `GET /events/main-markets?marketTypeIds=77,103&eventIds=1,2,…`: a linha principal de cada tipo
 *    pedido, em lote (testado com 99 jogos);
 *  - `GET /bet-cards?`: Super Odds (combinações prontas, com a odd normal e a aumentada).
 * As outras linhas de handicap e total só saem jogo a jogo (`/event/<id>/markets?offset=0&limit=20`),
 * o que daria milhares de chamadas: ficam de fora.
 */

export interface PbOutcome {
  name?: string;
  outcomeTypeId: string;
  odds?: number;
  /** Linha deste lado ("+1.5", "2.5") */
  specifiers?: string;
  /** UNSPECIFIED = aberta; CLOSED = fechada (a odd vem 1 ou menor) */
  status?: string;
}
export interface PbMarket {
  marketTypeId: string;
  marketStatus?: string;
  outcomes?: PbOutcome[];
}
export interface PbEvent {
  eventId: string;
  sportId: string;
  sportSlug?: string;
  regionName?: string;
  regionSlug?: string;
  tournamentName?: string;
  tournamentSlug?: string;
  eventSlug?: string;
  startTime?: number;
  isOutright?: boolean;
  participants?: Array<{ qualifier?: string; fullName?: string }>;
}
export interface PbListing {
  tournaments?: Array<{ events?: PbEvent[] }>;
}
export interface PbMainMarkets {
  data?: Array<{ eventMarkets?: Record<string, PbMarket> }>;
}
export interface PbBetCard {
  id: string;
  eventName: string;
  eventStartDate?: number;
  name?: string[];
  basicOdds?: number;
  oddsBoost?: number;
}

type Shape = '1x2' | 'two' | 'handicap' | 'total' | 'dc';
interface Rule {
  shape: Shape;
  spec: MarketSpec;
}
const rule = (shape: Shape, spec: MarketSpec): Rule => ({ shape, spec });
const HCP: MarketSpec = { type: 'handicap' };
const TOT: MarketSpec = { type: 'total' };

/** Tipos de mercado pedidos em cada esporte do site (a linha entra depois, pelo resultado). */
export const PIMBA_MARKETS: Record<string, Record<string, Rule>> = {
  // Futebol
  '1': {
    '77': rule('1x2', WINNER),
    '23': rule('dc', WINNER),
    '100': rule('handicap', HCP),
    '103': rule('total', TOT),
    '119': rule('two', { type: 'btts' }),
    '360': rule('two', { type: 'dnb' }),
    '76': rule('1x2', { type: 'result3', period: 'h1' }),
    '112': rule('handicap', { ...HCP, period: 'h1' }),
    '3': rule('total', { ...TOT, period: 'h1' }),
  },
  // Basquete (com prorrogação)
  '2': { '151': rule('two', WINNER), '139': rule('handicap', HCP), '148': rule('total', TOT) },
  // Tênis (linhas em games)
  '3': { '177': rule('two', WINNER), '171': rule('handicap', HCP), '175': rule('total', TOT) },
  // Futebol americano e beisebol (com prorrogação)
  '7': { '205': rule('two', WINNER), '204': rule('handicap', HCP), '206': rule('total', TOT) },
  '8': { '213': rule('two', WINNER), '209': rule('handicap', HCP), '208': rule('total', TOT) },
  // Boxe e MMA
  '17': { '267': rule('two', WINNER) },
  // eSports, provedor novo: vencedor, handicap de mapas, total de mapas, vencedor dos mapas 1 e 2
  '92': {
    '53028': rule('two', WINNER),
    '53025': rule('handicap', HCP),
    '53034': rule('total', TOT),
    '52784': rule('two', { type: 'map', line: 1 }),
    '52840': rule('two', { type: 'map', line: 2 }),
  },
  // eSports, LSports ("ESport Old")
  '26': {
    '48542': rule('two', WINNER),
    '48544': rule('total', TOT),
    '48547': rule('two', { type: 'map', line: 1 }),
    '48546': rule('two', { type: 'map', line: 2 }),
    '48570': rule('two', { type: 'map', line: 3 }),
  },
};

const SPORT_GAME: Record<string, Game> = { '1': 'soccer', '2': 'basketball', '3': 'tennis', '7': 'american_football', '8': 'baseball' };
const ESPORTS = new Set(['92', '26']);
/** Tudo que não é boxe na aba "Boxing" vem com o nome do evento; o boxe vem como "Fights". */
const MMA = /\b(ufc|mma|oktagon|aca|ksw|pfl|bellator|cage|rizin|one)\b/i;
/** Futebol virtual ("E-Football", "8 mins play") e a liga de CS simulada com jogo a cada 7 minutos. */
const VIRTUAL = /^e-|\(e\)|e-?soccer|esportsbattle|cyber ?(football|basket)|\d+ ?min(ute)?s?\b|virtual|simulat|\bsrl\b|berserk league/i;

export function pimbaGame(e: PbEvent): Game | null {
  if (e.isOutright) return null;
  if (VIRTUAL.test(e.regionName ?? '') || VIRTUAL.test(e.tournamentName ?? '')) return null;
  if (e.sportId === '17') return MMA.test(e.tournamentName ?? '') ? 'mma' : 'boxing';
  if (!ESPORTS.has(e.sportId)) return SPORT_GAME[e.sportId] ?? null;
  const g = detectGame(e.regionName, e.tournamentName);
  return g === 'other' ? null : g;
}

export function pimbaTeams(e: PbEvent): [string, string] | null {
  const name = (q: string) => e.participants?.find((p) => p.qualifier === q)?.fullName?.trim();
  const [home, away] = [name('home'), name('away')];
  return home && away && e.participants?.length === 2 ? [home, away] : null;
}

export const pimbaUrl = (siteUrl: string, e: PbEvent): string =>
  e.sportSlug && e.regionSlug && e.tournamentSlug && e.eventSlug
    ? `${siteUrl}/sport/${e.sportSlug}/${e.regionSlug}/${e.tournamentSlug}/${e.eventSlug}-${e.eventId}`
    : `${siteUrl}/sport`;

export interface PbOdds {
  spec: MarketSpec;
  a: number | null;
  b: number | null;
  draw?: number | null;
  lay?: { a: number | null; b: number | null; draw: number | null };
  suspended: boolean;
}

/** Ids do lado A e do lado B; a LSports e o provedor novo de eSports usam ids diferentes. */
const SIDE_A = new Set(['3', '62', '2', '6', '114841', '114838']);
const SIDE_B = new Set(['34', '58', '16', '21', '114840', '114839']);

const priceOf = (o?: PbOutcome): number | null => (o && (o.status ?? 'UNSPECIFIED') !== 'CLOSED' && Number(o.odds) > 1 ? Number(o.odds) : null);

/** Mercados de um jogo no formato do store. A dupla chance entra como lay do 1X2. */
export function pimbaMarkets(sportId: string, markets: PbMarket[]): PbOdds[] {
  const rules = PIMBA_MARKETS[sportId] ?? {};
  const out: PbOdds[] = [];
  let lay: PbOdds['lay'];
  for (const m of markets) {
    const r = rules[m.marketTypeId];
    if (!r) continue;
    const outs = m.outcomes ?? [];
    const by = (id: string) => priceOf(outs.find((o) => o.outcomeTypeId === id));
    const suspended = (m.marketStatus ?? 'ACTIVE') !== 'ACTIVE';
    if (r.shape === 'dc') {
      // "Empate ou B" = Não A, "A ou empate" = Não B, "A ou B" = Não empate.
      if (!suspended) lay = { a: by('35'), b: by('4'), draw: by('19') };
      continue;
    }
    const sideA = outs.find((o) => SIDE_A.has(o.outcomeTypeId));
    const sideB = outs.find((o) => SIDE_B.has(o.outcomeTypeId));
    if (!sideA || !sideB) continue;
    const [a, b] = [priceOf(sideA), priceOf(sideB)];
    if (r.shape === '1x2') {
      out.push({ spec: r.spec, a, b, draw: by('18'), suspended });
    } else if (r.shape === 'two') {
      out.push({ spec: r.spec, a, b, suspended });
    } else {
      // A linha vale pelo resultado: no provedor novo a do mercado vem com o sinal trocado.
      const [la, lb] = [Number(sideA.specifiers || NaN), Number(sideB.specifiers || NaN)];
      if (!isHalfLine(la) || lb !== (r.shape === 'handicap' ? -la : la)) continue;
      if (r.shape === 'total' && la <= 0) continue;
      out.push({ spec: { ...r.spec, line: la }, a, b, suspended });
    }
  }
  const main = out.find((o) => o.spec.type === 'winner');
  if (main && lay) main.lay = lay;
  return out;
}

/** As frases das Super Odds vêm em inglês; o site traduz na tela. */
const PHRASES: Array<[RegExp, string]> = [
  [/^Both Teams to Score$/i, 'Ambas marcam'],
  [/^Result: Draw$/i, 'Resultado: empate'],
  [/^Result: (.+)$/i, 'Resultado: $1'],
  [/^Most Corners: (.+)$/i, 'Mais escanteios: $1'],
  [/^(.+) to Score or Assist$/i, '$1 marca ou dá assistência'],
  [/^(.+) to Score$/i, '$1 marca'],
  [/^(.+) to Assist$/i, '$1 dá assistência'],
  [/^(.+): (\d+)\+ Shots on Target$/i, '$1: $2+ chutes no alvo'],
  [/^(.+): (\d+)\+ Shots$/i, '$1: $2+ chutes'],
  [/^(.+): Over ([\d.]+) Corners in (1st|2nd) Half$/i, '$1: mais de $2 escanteios no $3 tempo'],
  [/^Over ([\d.]+) Goals$/i, 'Mais de $1 gols'],
  [/^Under ([\d.]+) Goals$/i, 'Menos de $1 gols'],
  [/^Over ([\d.]+) Corners$/i, 'Mais de $1 escanteios'],
];
export function pimbaPhrase(text: string): string {
  for (const [re, to] of PHRASES) if (re.test(text)) return text.replace(re, to).replace('1st tempo', '1º tempo').replace('2nd tempo', '2º tempo');
  return text;
}

const pairKey = (a: string, b: string) => `${normalizeSportTeam(a)}|${normalizeSportTeam(b)}`;

export interface PimbaOptions {
  siteUrl: string;
  /** Ids dos esportes no site; o 92 antes do 26 (o mesmo jogo de eSports pode vir nos dois) */
  sports: string[];
  liveIntervalMs: number;
  /** Cada esporte do pré-jogo é relido depois disso */
  prematchIntervalMs: number;
  boostsIntervalMs: number;
  http: HttpClient;
}

interface Known {
  event: PbEvent;
  game: Game;
  teams: [string, string];
}
interface PrematchRun {
  sport: string;
  offset: number;
  listed: boolean;
  /** Jogos ainda sem os mercados lidos nesta volta */
  pending: Known[];
  seen: Set<string>;
}

const TOURNAMENTS_PER_PAGE = 50;
const EVENTS_PER_BATCH = 50;
/** Chamadas de pré-jogo entre duas voltas do ao vivo */
const PREMATCH_STEPS = 3;

class BlockedError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** Odds para o motor de sure (store) e o evento `listings` com as Super Odds. */
export class PimbaSource extends EventEmitter implements Source {
  readonly name = 'pimba';
  private readonly log = createLogger('pimba');
  private readonly net = new NetStats();
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latency?: number;
  private readonly eventKeys = new Map<string, Set<string>>();
  private readonly published = new Map<string, string>();
  private readonly known = new Map<string, Known>();
  /** Jogos de cada lista (`live:<esporte>`, `pre:<esporte>`) */
  private readonly lists = new Map<string, Set<string>>();
  private liveIds = new Set<string>();
  private pre?: PrematchRun;
  private readonly preAt = new Map<string, number>();
  private boostsAt = 0;

  constructor(
    private readonly store: OddsStore,
    private readonly opts: PimbaOptions,
  ) {
    super();
  }

  status(): SourceStatus {
    let quotes = 0;
    for (const keys of this.eventKeys.values()) quotes += keys.size;
    return { book: 'pimba', state: this.state, quotes, lastMessageAt: this.lastOkAt, detail: this.detail, latencyMs: this.latency, ...this.net.fields() };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private async get<T>(path: string): Promise<T> {
    const t0 = Date.now();
    const r = await this.opts.http.get(`${this.opts.siteUrl}/api/sportsbook/public/v2/${path}`, {
      origin: this.opts.siteUrl,
      referer: `${this.opts.siteUrl}/sport`,
    });
    this.net.record(r.status);
    // 202 = página de desafio do AWS WAF no lugar do JSON.
    if ([0, 202, 403, 429].includes(r.status)) {
      if (r.status === 403 || r.status === 202) await this.opts.http.reset();
      const ra = Number(r.retryAfter);
      throw new BlockedError(`${path.split('?')[0]}: HTTP ${r.status}`, ra > 0 ? Math.min(ra * 1000, 120_000) : undefined);
    }
    if (r.status !== 200) throw new Error(`${path.split('?')[0]}: HTTP ${r.status}`);
    const ms = Date.now() - t0;
    this.latency = this.latency === undefined ? ms : this.latency * 0.8 + ms * 0.2;
    return JSON.parse(r.text) as T;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const started = Date.now();
      try {
        await this.live();
        for (let i = 0; i < PREMATCH_STEPS && !this.stopped; i++) if (!(await this.prematchStep())) break;
        failures = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = `ao vivo: ${this.liveIds.size} jogos · pré-jogo: ${Math.max(0, this.eventKeys.size - this.liveIds.size)} jogos`;
        if (started - this.boostsAt >= this.opts.boostsIntervalMs) {
          this.boostsAt = started;
          await this.boosts().catch((err) => this.log.warn('Super Odds falharam', err));
        }
      } catch (err) {
        failures++;
        this.state = failures > 3 ? 'error' : 'degraded';
        this.detail = err instanceof BlockedError ? `bloqueado pelo site (${err.message})` : (err as Error).message;
        if (failures === 1 || failures % 10 === 0) this.log.warn(`consulta falhou (${failures}x)`, err);
        await sleep((err instanceof BlockedError ? err.retryAfterMs : undefined) ?? Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)));
        continue;
      }
      await sleep(Math.max(0, this.opts.liveIntervalMs - (Date.now() - started)));
    }
  }

  private listing(sport: string, service: 'LIVE' | 'PREMATCH', offset: number): Promise<PbListing> {
    return this.get<PbListing>(`listing/tournaments-with-events?sportId=${sport}&sportService=${service}&offset=${offset}&limit=${TOURNAMENTS_PER_PAGE}`);
  }

  /** Jogos que o painel entende, guardados em `known`. */
  private accept(list: PbListing): Known[] {
    const out: Known[] = [];
    for (const t of list.tournaments ?? []) {
      for (const event of t.events ?? []) {
        const game = pimbaGame(event);
        const teams = game && pimbaTeams(event);
        if (!game || !teams) continue;
        const k: Known = { event, game, teams };
        this.known.set(event.eventId, k);
        out.push(k);
      }
    }
    return out;
  }

  private async live(): Promise<void> {
    const active = await this.get<{ sports?: Array<{ id: string }> }>('sports?sportService=LIVE&onlyHotOrBestOdds=false&onlyBestOdds=false');
    const on = new Set((active.sports ?? []).map((s) => String(s.id)));
    const next = new Set<string>();
    for (const sport of this.opts.sports) {
      if (this.stopped) return;
      const games: Known[] = [];
      if (on.has(sport)) {
        for (let offset = 0; ; offset += TOURNAMENTS_PER_PAGE) {
          const l = await this.listing(sport, 'LIVE', offset);
          games.push(...this.accept(l));
          if ((l.tournaments?.length ?? 0) < TOURNAMENTS_PER_PAGE) break;
        }
      }
      for (const g of games) {
        next.add(g.event.eventId);
        this.liveIds.add(g.event.eventId);
      }
      for (let i = 0; i < games.length; i += EVENTS_PER_BATCH) await this.publish(sport, games.slice(i, i + EVENTS_PER_BATCH), true);
      this.prune(`live:${sport}`, new Set(games.map((g) => g.event.eventId)));
    }
    this.liveIds = next;
  }

  /** Uma chamada do pré-jogo (página da lista ou lote de mercados). `false` = nada vencido. */
  private async prematchStep(): Promise<boolean> {
    if (!this.pre) {
      const now = Date.now();
      const sport = this.opts.sports.find((s) => now - (this.preAt.get(s) ?? 0) >= this.opts.prematchIntervalMs);
      if (!sport) return false;
      this.pre = { sport, offset: 0, listed: false, pending: [], seen: new Set() };
    }
    const p = this.pre;
    if (!p.listed) {
      const l = await this.listing(p.sport, 'PREMATCH', p.offset);
      for (const g of this.accept(l)) {
        // A lista anda entre uma página e outra: o mesmo jogo pode voltar.
        if (p.seen.has(g.event.eventId) || this.duplicated(g)) continue;
        p.seen.add(g.event.eventId);
        p.pending.push(g);
      }
      p.offset += TOURNAMENTS_PER_PAGE;
      p.listed = (l.tournaments?.length ?? 0) < TOURNAMENTS_PER_PAGE;
    } else if (p.pending.length) {
      const batch = p.pending.slice(0, EVENTS_PER_BATCH);
      await this.publish(p.sport, batch.filter((g) => !this.liveIds.has(g.event.eventId)), false);
      p.pending = p.pending.slice(EVENTS_PER_BATCH);
    }
    if (p.listed && !p.pending.length) {
      this.prune(`pre:${p.sport}`, p.seen);
      this.preAt.set(p.sport, Date.now());
      // Jogos novos conhecidos: relê as Super Odds para achar o link e o esporte delas.
      this.boostsAt = 0;
      this.pre = undefined;
    }
    return true;
  }

  /** O jogo de eSports da LSports (26) que o provedor novo (92) já traz: mesmo jogo, hora e um dos times. */
  private duplicated(g: Known): boolean {
    if (g.event.sportId !== '26') return false;
    const mine = new Set(g.teams.map(normalizeSportTeam));
    for (const id of this.lists.get('pre:92') ?? []) {
      const o = this.known.get(id);
      if (o && o.game === g.game && o.event.startTime === g.event.startTime && o.teams.some((t) => mine.has(normalizeSportTeam(t)))) return true;
    }
    return false;
  }

  private async publish(sport: string, games: Known[], live: boolean): Promise<void> {
    if (!games.length) return;
    const types = Object.keys(PIMBA_MARKETS[sport] ?? {});
    const res = await this.get<PbMainMarkets>(`events/main-markets?marketTypeIds=${types.join(',')}&eventIds=${games.map((g) => g.event.eventId).join(',')}`);
    const byEvent = new Map<string, PbMarket[]>();
    for (const d of res.data ?? []) {
      for (const [id, m] of Object.entries(d.eventMarkets ?? {})) {
        const list = byEvent.get(id);
        if (list) list.push(m);
        else byEvent.set(id, [m]);
      }
    }
    const breathe = breather();
    for (const g of games) {
      this.write(g, pimbaMarkets(sport, byEvent.get(g.event.eventId) ?? []), live);
      await breathe();
    }
  }

  private write({ event, game, teams: [home, away] }: Known, markets: PbOdds[], live: boolean): void {
    const now = Date.now();
    const eventKey = `pimba:${event.eventId}`;
    const league = [event.regionName, event.tournamentName].filter(Boolean).join(' - ') || undefined;
    const keys = new Set<string>();
    for (const o of markets) {
      const fields = derivedQuoteFields(eventKey, o.spec, home, away, game);
      keys.add(fields.key);
      const sig = `${o.a}|${o.b}|${o.draw}|${o.lay?.a}|${o.lay?.b}|${o.lay?.draw}|${o.suspended}|${live}|${event.startTime}`;
      const prev = this.store.get(fields.key);
      if (prev && this.published.get(fields.key) === sig) {
        // Preço igual: só renova a validade, sem acordar os motores.
        prev.updatedAt = now;
        continue;
      }
      this.published.set(fields.key, sig);
      this.store.upsert({
        ...fields,
        book: 'pimba',
        marketId: event.eventId,
        game,
        league,
        eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
        teamA: home,
        teamB: away,
        startTime: event.startTime,
        oddsA: o.a,
        oddsB: o.b,
        ...(o.draw !== undefined ? { oddsDraw: o.draw } : {}),
        ...(o.lay ? { layA: o.lay.a, layB: o.lay.b, layDraw: o.lay.draw, layIsDoubleChance: true } : {}),
        suspended: o.suspended,
        url: pimbaUrl(this.opts.siteUrl, event),
        updatedAt: now,
        ...(live ? {} : { ttlMs: this.opts.prematchIntervalMs * 2 + 300_000 }),
      });
    }
    this.replaceKeys(event.eventId, keys);
  }

  /** Saiu da lista: some do store (a menos que continue na outra, ao vivo ou pré-jogo). */
  private prune(listKey: string, seen: Set<string>): void {
    const old = this.lists.get(listKey);
    this.lists.set(listKey, seen);
    const [kind, sport] = listKey.split(':');
    const other = this.lists.get(`${kind === 'live' ? 'pre' : 'live'}:${sport}`);
    for (const id of old ?? []) {
      // Acabou o ao vivo: o pré-jogo antigo ainda pode listar o jogo, mas ele não volta.
      if (seen.has(id) || (kind === 'pre' && other?.has(id))) continue;
      other?.delete(id);
      this.known.delete(id);
      this.replaceKeys(id, new Set());
    }
  }

  private replaceKeys(id: string, keys: Set<string>): void {
    for (const k of this.eventKeys.get(id) ?? []) {
      if (keys.has(k)) continue;
      this.store.remove(k);
      this.published.delete(k);
    }
    if (keys.size) this.eventKeys.set(id, keys);
    else this.eventKeys.delete(id);
  }

  private async boosts(): Promise<void> {
    const r = await this.get<{ betCards?: PbBetCard[] }>('bet-cards?');
    const byTeams = new Map<string, Known>();
    for (const k of this.known.values()) byTeams.set(pairKey(...k.teams), k);
    this.emit('listings', pimbaListings(r.betCards ?? [], (a, b) => byTeams.get(pairKey(a, b)), this.opts.siteUrl));
  }
}

/** Super Odds do site na aba Promoções. São combinações: não dá para montar sure com elas. */
export function pimbaListings(
  cards: PbBetCard[],
  find: (home: string, away: string) => { event: PbEvent; game: Game; teams: [string, string] } | undefined,
  siteUrl: string,
  now = Date.now(),
): PromoListing[] {
  const out: PromoListing[] = [];
  for (const c of cards) {
    const [base, odds] = [Number(c.basicOdds), Number(c.oddsBoost)];
    if (!c.name?.length || !(odds > 1)) continue;
    if (c.eventStartDate && c.eventStartDate <= now) continue;
    const names = c.eventName.split(/\s+vs\.?\s+/i);
    const hit = names.length === 2 ? find(names[0]!, names[1]!) : undefined;
    out.push({
      id: `pimba:${c.id}`,
      book: 'pimba',
      kind: 'boost',
      game: hit?.game,
      eventName: hit ? `${hit.teams[0]} vs ${hit.teams[1]}` : names.join(' vs '),
      league: hit ? [hit.event.regionName, hit.event.tournamentName].filter(Boolean).join(' - ') : undefined,
      startTime: c.eventStartDate,
      market: c.name.length > 1 ? 'Criar aposta' : 'Super Odds',
      selection: c.name.map(pimbaPhrase).join(' + '),
      ...(base > 1 && odds > base ? { baseOdds: base, boostPct: (odds / base - 1) * 100 } : {}),
      odds,
      endsAt: c.eventStartDate,
      currency: 'BRL',
      coverable: false,
      url: hit ? pimbaUrl(siteUrl, hit.event) : `${siteUrl}/sport`,
      updatedAt: now,
    });
  }
  return out;
}
