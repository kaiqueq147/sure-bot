import type { OddsStore } from '../core/OddsStore.js';
import { createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, WINNER } from '../core/markets.js';
import { isSport } from '../core/sports.js';
import { detectGame } from '../matching/normalize.js';
import type { BookId, Game, Source, SourceStatus } from '../types.js';
import { sportMarkets, winnerOdds, type BetbyEvent, type SportOdds } from './betby.js';
import type { HttpClient } from './impit.js';
import { NetStats } from './netStats.js';
import { ALTENAR_GAMES, eventUrl, type AltenarList } from './play99Boosts.js';

/**
 * Odds do sportsbook da Altenar, como uma casa só. A Altenar serve vários sites com as mesmas odds
 * (BR365, Trunfo, 99play, Velvet Spin, Betarobet, Betou): comparamos as odds entre as integrações
 * `24games1`, `24games2`, `apuesterapido4` e `apuesterapido5` e nenhuma diferia. O painel mostra uma perna "Altenar" e
 * oferece o link do jogo em cada site (o caminho `#/sport/../event/<id>` é o mesmo em todos).
 *
 * O widget consome a API pública `sb2frontend-altenar2.biahosted.com/api/widget/`, que responde
 * direto ao servidor por HTTP com fingerprint (impit), sem login:
 *  - `GetLiveOverview?sportId=0`: esportes com jogo ao vivo (contagem por esporte);
 *  - `GetLivenow?sportId=<n>&eventCount=0`: jogos ao vivo do esporte com os mercados principais;
 *  - `GetUpcoming?sportId=<n>&eventCount=0`: pré-jogo do esporte (vencedor, linhas principais).
 *
 * Os ids de mercado e de seleção são os do Sportradar, os mesmos da Betby (1 = 1X2, 18 = total,
 * 223/225 = handicap/total com prorrogação, 1714/1715 = handicap, 12/13 = mais/menos): o jogo
 * vira um evento no formato da Betby e passa pelo mesmo `sportMarkets()`. Diferenças: o vencedor
 * de 2 vias e o empate anula usam seleções 1/3 (na Betby, 4/5), o vencedor de eSports é o 30001
 * e a linha vem em `sv` ("+15.5", sempre do time da casa).
 */

export interface AltenarOptions {
  book: BookId;
  /** Site principal dos links (os demais aparecem no painel) */
  siteUrl: string;
  apiBase: string;
  integration: string;
  /** Esportes do pré-jogo (ids da Altenar) */
  sports: number[];
  liveIntervalMs: number;
  /** Intervalo para reler o pré-jogo de cada esporte */
  prematchIntervalMs: number;
  http: HttpClient;
}

/** Esporte dos eSports na Altenar: a modalidade vem da categoria. */
const ESPORTS_SPORT = 145;
const ESPORTS_CATEGORIES: Record<number, Game> = { 1534: 'cs2', 1532: 'valorant', 1533: 'dota2' };
/** Vencedor de 2 vias / empate anula: seleções 1 e 3 viram 4 e 5 (como na Betby). */
const TWO_WAY_AS_45 = new Set([11, 186, 219, 251, 30001]);
/** Handicaps (futebol, 1º tempo, tênis, basquete/NFL, beisebol): a linha vira `hcp=`; os demais, `total=`. */
const HANDICAP_MARKETS = new Set([16, 66, 187, 223, 256]);
/** Vencedor da partida nos eSports -> vencedor da Betby (186). */
const ESPORTS_WINNER = 30001;

type AltenarEvent = NonNullable<AltenarList['events']>[number];

/** Jogos, mercados e odds da lista por id: montado uma vez por lista (cada jogo consulta os seus). */
export interface AltenarIndex {
  events: Map<number, AltenarEvent>;
  markets: Map<number, NonNullable<AltenarList['markets']>[number]>;
  odds: Map<number, NonNullable<AltenarList['odds']>[number]>;
}

export function indexList(list: AltenarList): AltenarIndex {
  const events = new Map<number, AltenarEvent>();
  // O primeiro jogo com o id vale (como o `find` de antes).
  for (const e of list.events ?? []) if (!events.has(e.id)) events.set(e.id, e);
  return {
    events,
    markets: new Map((list.markets ?? []).map((m) => [m.id, m])),
    odds: new Map((list.odds ?? []).map((o) => [o.id, o])),
  };
}

/**
 * Jogo da Altenar no formato de evento da Betby (só o que `sportMarkets`/`winnerOdds` leem). Com
 * centenas de jogos por lista, passe o `indexList` da lista: remontar os mapas de mercados e odds
 * da lista inteira para cada jogo travava o event loop por mais de 1 s no pré-jogo do futebol.
 */
export function toBetbyEvent(list: AltenarList, eventId: number, index: AltenarIndex = indexList(list)): BetbyEvent | null {
  const ev = index.events.get(eventId);
  if (!ev) return null;
  const marketsById = index.markets;
  const oddsById = index.odds;
  const markets: NonNullable<BetbyEvent['markets']> = {};
  for (const mid of ev.marketIds ?? []) {
    const m = marketsById.get(mid) as { typeId?: number; sv?: string; oddIds?: number[] } | undefined;
    if (!m?.typeId) continue;
    const type = m.typeId === ESPORTS_WINNER ? 186 : m.typeId;
    const sv = m.sv?.replace(/^\+/, '');
    const specifier = sv === undefined ? '' : HANDICAP_MARKETS.has(type) ? `hcp=${sv}` : `total=${sv}`;
    const outcomes: Record<string, { k: string; b?: number }> = {};
    for (const oid of m.oddIds ?? []) {
      const o = oddsById.get(oid) as { typeId?: number; price: number; oddStatus?: number } | undefined;
      if (!o?.typeId) continue;
      const id = TWO_WAY_AS_45.has(m.typeId) ? (o.typeId === 1 ? 4 : o.typeId === 3 ? 5 : o.typeId) : o.typeId;
      outcomes[String(id)] = { k: String(o.price), ...(o.oddStatus ? { b: 1 } : {}) };
    }
    (markets[String(type)] ??= {})[specifier] = outcomes;
  }
  return { markets };
}

/** Modalidade do jogo: esporte tradicional pelo id; eSports pela categoria. */
export function altenarGame(sportId?: number, catId?: number, catName?: string): Game | null {
  if (sportId === ESPORTS_SPORT) {
    const g = (catId && ESPORTS_CATEGORIES[catId]) || detectGame(catName);
    return g && g !== 'other' ? g : null;
  }
  return (sportId && ALTENAR_GAMES[sportId]) || null;
}

/** Mercados de um jogo, como na Betby: completos nos esportes tradicionais, só vencedor nos eSports. */
export function altenarMarkets(ev: BetbyEvent, game: Game): SportOdds[] {
  if (isSport(game)) return sportMarkets(ev, game);
  const w = winnerOdds(ev);
  return w ? [{ ...w, spec: WINNER }] : [];
}

class BlockedError extends Error {}

export class AltenarSource implements Source {
  readonly name: string;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latency?: number;
  private readonly log;
  private readonly net = new NetStats();
  /** Chaves publicadas por jogo e assinatura de cada quote (para só regravar o que mudou) */
  private readonly eventKeys = new Map<number, Set<string>>();
  private readonly published = new Map<string, string>();
  /** Jogos de cada lista (`live:<esporte>`, `pre:<esporte>`): some da lista = sai do store */
  private readonly lists = new Map<string, Set<number>>();
  /** Jogos ao vivo agora: o pré-jogo não os sobrescreve */
  private readonly liveIds = new Set<number>();
  private liveSports: number[] = [];
  private lastOverviewAt = 0;
  private readonly preAt = new Map<number, number>();

  constructor(
    private readonly store: OddsStore,
    private readonly opts: AltenarOptions,
  ) {
    this.name = opts.book;
    this.log = createLogger(opts.book);
  }

  status(): SourceStatus {
    let quotes = 0;
    for (const keys of this.eventKeys.values()) quotes += keys.size;
    return { book: this.opts.book, state: this.state, quotes, lastMessageAt: this.lastOkAt, detail: this.detail, latencyMs: this.latency, ...this.net.fields() };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  private async get(method: string, params: Record<string, string | number>): Promise<AltenarList & { liveSports?: Array<{ id: number; count: number }> }> {
    const q = new URLSearchParams({
      culture: 'pt-BR', timezoneOffset: '180', integration: this.opts.integration, deviceType: '1',
      numFormat: 'en-GB', countryCode: 'BR',
      ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    });
    const t0 = Date.now();
    const origin = new URL(this.opts.siteUrl).origin;
    const r = await this.opts.http.get(`${this.opts.apiBase}${method}?${q}`, { origin, referer: `${origin}/` });
    this.net.record(r.status);
    if (r.status === 403 || r.status === 429 || r.status === 0) {
      if (r.status === 403) await this.opts.http.reset();
      throw new BlockedError(`${method}: HTTP ${r.status}`);
    }
    if (r.status !== 200) throw new Error(`${method}: HTTP ${r.status}`);
    const ms = Date.now() - t0;
    this.latency = this.latency === undefined ? ms : this.latency * 0.8 + ms * 0.2;
    return JSON.parse(r.text);
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const started = Date.now();
      try {
        // Ao vivo a cada volta; o pré-jogo, um esporte vencido por volta (não atrasa o ao vivo).
        if (started - this.lastOverviewAt > 30_000) {
          const ov = await this.get('GetLiveOverview', { sportId: 0 });
          this.liveSports = (ov.liveSports ?? []).filter((s) => s.count > 0 && (ALTENAR_GAMES[s.id] || s.id === ESPORTS_SPORT)).map((s) => s.id);
          for (const key of [...this.lists.keys()]) {
            const sport = Number(key.split(':')[1]);
            if (key.startsWith('live:') && !this.liveSports.includes(sport)) this.applyList(key, { events: [] }, true);
          }
          this.lastOverviewAt = started;
        }
        for (const sport of this.liveSports) {
          if (this.stopped) return;
          this.applyList(`live:${sport}`, await this.get('GetLivenow', { sportId: sport, eventCount: 0 }), true);
        }
        const due = this.opts.sports.find((s) => started - (this.preAt.get(s) ?? 0) >= this.opts.prematchIntervalMs);
        if (due !== undefined) {
          this.applyList(`pre:${due}`, await this.get('GetUpcoming', { sportId: due, eventCount: 0 }), false);
          this.preAt.set(due, Date.now());
        }
        failures = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = `ao vivo: ${this.liveIds.size} jogos · pré-jogo: ${this.eventKeys.size - this.liveIds.size} jogos`;
      } catch (err) {
        failures++;
        this.state = failures > 3 ? 'error' : 'degraded';
        this.detail = err instanceof Error ? err.message : String(err);
        this.log.warn('consulta falhou', err);
        await sleep(Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)));
        continue;
      }
      await sleep(Math.max(0, this.opts.liveIntervalMs - (Date.now() - started)));
    }
  }

  private applyList(key: string, list: AltenarList, live: boolean): void {
    const now = Date.now();
    const competitors = new Map((list.competitors ?? []).map((c) => [c.id, c.name]));
    const champs = new Map((list.champs ?? []).map((c) => [c.id, c.name]));
    const categories = new Map(((list as { categories?: Array<{ id: number; name: string }> }).categories ?? []).map((c) => [c.id, c.name]));
    const seen = new Set<number>();
    const index = indexList(list);
    for (const e of list.events ?? []) {
      if (!live && this.liveIds.has(e.id)) {
        seen.add(e.id);
        continue;
      }
      const game = altenarGame(e.sportId, e.catId, e.catId ? categories.get(e.catId) : undefined);
      const [home, away] = (e.competitorIds ?? []).map((id) => competitors.get(id));
      if (!game || !home || !away || e.competitorIds?.length !== 2) continue;
      const ev = toBetbyEvent(list, e.id, index);
      if (!ev) continue;
      seen.add(e.id);
      if (live) this.liveIds.add(e.id);
      const league = e.champId ? champs.get(e.champId) : undefined;
      const startTime = Date.parse(e.startDate ?? '');
      const eventKey = `${this.opts.book}:${e.id}`;
      const keys = new Set<string>();
      for (const odds of altenarMarkets(ev, game)) {
        const fields = derivedQuoteFields(eventKey, odds.spec, home, away, game);
        keys.add(fields.key);
        const sig = `${odds.a}|${odds.b}|${odds.draw}|${odds.lay?.a}|${odds.lay?.b}|${odds.lay?.draw}|${odds.suspended}`;
        if (this.published.get(fields.key) === sig) {
          // Odd igual: só renova a idade (o ao vivo vale por poucos segundos sem atualização).
          this.store.patch(fields.key, { updatedAt: now });
          continue;
        }
        this.published.set(fields.key, sig);
        this.store.upsert({
          book: this.opts.book,
          marketId: String(e.id),
          game,
          league,
          eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
          teamA: home,
          teamB: away,
          startTime: Number.isFinite(startTime) ? startTime : undefined,
          url: eventUrl(this.opts.siteUrl, e),
          updatedAt: now,
          ...fields,
          oddsA: odds.a,
          oddsB: odds.b,
          ...(odds.draw !== undefined ? { oddsDraw: odds.draw } : {}),
          ...(odds.lay ? { layA: odds.lay.a, layB: odds.lay.b, layDraw: odds.lay.draw, layIsDoubleChance: true } : {}),
          suspended: odds.suspended,
        });
      }
      this.replaceKeys(e.id, keys);
    }
    // Saiu da lista: some do store (a menos que continue na outra lista, ao vivo ou pré-jogo).
    for (const id of this.lists.get(key) ?? []) {
      if (seen.has(id)) continue;
      if (live) this.liveIds.delete(id);
      const elsewhere = [...this.lists.entries()].some(([k, ids]) => k !== key && ids.has(id));
      if (!elsewhere) this.replaceKeys(id, new Set());
    }
    this.lists.set(key, seen);
  }

  private replaceKeys(id: number, keys: Set<string>): void {
    for (const key of this.eventKeys.get(id) ?? []) {
      if (keys.has(key)) continue;
      this.published.delete(key);
      this.store.remove(key);
    }
    if (keys.size) this.eventKeys.set(id, keys);
    else this.eventKeys.delete(id);
  }
}
