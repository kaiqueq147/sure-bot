import type { OddsStore } from '../core/OddsStore.js';
import { createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, WINNER } from '../core/markets.js';
import { detectGame } from '../matching/normalize.js';
import type { HttpClient } from './impit.js';
import { NetStats } from './netStats.js';
import type { Game, MarketSpec, Source, SourceStatus } from '../types.js';

/**
 * Jugabet (br-jugabet.com -> jugabet-brazil.com), plataforma própria ("iolite", imagens em
 * evaplatform.tech), atrás da Cloudflare: impit e sem login. As listas que o próprio site usa:
 *  - `GET /api/v1/lineup/events/<Esporte>/ordered?SegmentFilterId=live`: jogos ao vivo;
 *  - `GET /api/v1/lineup/events/<Esporte>/ordered?SegmentFilterId=all[&NextPageToken=…]`: pré-jogo,
 *    60 por página (`nextPageToken` até acabar).
 * Cada jogo vem com o mercado principal e o preço: tipo 2 = 1X2 do tempo regulamentar (resultados
 * 0/1/3), 1 = vencedor de 2 vias (0/3), 145 = vencedor com prorrogação (basquete), 5 = total (4 mais,
 * 5 menos). O 2º número do id do mercado (`<jogo>_<tipo>_<período>_…`) é o período: 0 = jogo
 * inteiro; ao vivo o principal às vezes é de um set ou mapa, e fica de fora.
 * O site brasileiro só abre com IP do Brasil (fora dele: `/static/restricted.html`, 403). O chileno
 * (`juga-bet.com`, de `jugabet.cl`) é a mesma plataforma, com os mesmos jogos, ids e odds, e abre de
 * qualquer país: lemos dele e o link do jogo continua no brasileiro.
 * Os outros mercados (totais e handicaps de todos os jogos) só chegam pelo websocket (Centrifugo):
 * `/api/v2/markets/<grupo>/<jogo>` traz a estrutura sem preço e `by-market-items` devolve só o principal.
 */

export interface JbOutcome {
  type: number;
  price?: number;
  status?: number;
  values?: Array<number | string>;
  marketValues?: Array<number | string>;
}
export interface JbMarket {
  id: string;
  status?: number;
  type: number;
  outcomes?: JbOutcome[];
}
export interface JbEvent {
  id: string;
  startsAt?: number;
  translation?: string;
  sportId?: string;
  stage?: number;
  status?: number;
  category?: { name?: string };
  tournament?: { name?: string };
  competitors?: Array<{ name?: string; slug?: string }>;
  markets?: JbMarket[];
}
export interface JbList {
  events?: JbEvent[];
  count?: number;
  nextPageToken?: string | null;
}

/** Esportes do site que o painel tem (o resto fica de fora). */
export const JUGABET_SPORTS: Record<string, Game | 'esports'> = {
  Football: 'soccer',
  Basketball: 'basketball',
  Tennis: 'tennis',
  Baseball: 'baseball',
  AmericanFootball: 'american_football',
  MMA: 'mma',
  Boxing: 'boxing',
  CyberSport: 'esports',
};

/** Jogos virtuais (E-Futebol, ESportsBattle "2x6 mins") aparecem misturados no futebol ao vivo. */
const VIRTUAL = /^e-|esportsbattle|cyber|\b\d+x\d+ ?mins?\b|virtual|replays?\b|simulad|\bsrl\b/i;

export function jugabetGame(e: JbEvent): Game | null {
  const sport = JUGABET_SPORTS[e.sportId ?? ''];
  if (!sport) return null;
  if (VIRTUAL.test(e.category?.name ?? '') || VIRTUAL.test(e.tournament?.name ?? '')) return null;
  if (sport !== 'esports') return sport;
  const g = detectGame(e.category?.name, e.tournament?.name);
  return g === 'other' ? null : g;
}

export interface JbOdds {
  spec: MarketSpec;
  a: number | null;
  b: number | null;
  draw?: number | null;
  suspended: boolean;
}

const period = (m: JbMarket) => m.id.split('_')[2];
const price = (m: JbMarket, type: number): number | null => {
  const o = m.outcomes?.find((x) => x.type === type);
  return o && (o.status ?? 1) === 1 && Number(o.price) > 1 ? Number(o.price) : null;
};

/** Mercados do jogo inteiro: vencedor (1X2 no futebol), resultado no tempo regulamentar e total x.5. */
export function jugabetMarkets(e: JbEvent, game: Game): JbOdds[] {
  const out: JbOdds[] = [];
  for (const m of e.markets ?? []) {
    if (period(m) !== '0') continue;
    const suspended = (m.status ?? 1) !== 1;
    if (m.type === 2) {
      const [a, draw, b] = [price(m, 0), price(m, 1), price(m, 3)];
      // Futebol: 1X2 é o vencedor. Basquete/futebol americano: resultado no tempo regulamentar.
      if (game === 'soccer') out.push({ spec: WINNER, a, b, draw, suspended });
      else if (game === 'basketball' || game === 'american_football') out.push({ spec: { type: 'result3' }, a, b, draw, suspended });
    } else if ((m.type === 1 || m.type === 145) && game !== 'soccer') {
      // 145 (com prorrogação) é o vencedor de verdade no basquete; o 1 também, nos outros.
      if (out.some((o) => o.spec.type === 'winner')) continue;
      out.push({ spec: WINNER, a: price(m, 0), b: price(m, 3), suspended });
    } else if (m.type === 5) {
      const over = m.outcomes?.find((o) => o.type === 4);
      const line = Number(over?.values?.[0] ?? over?.marketValues?.[0] ?? m.id.split('_')[6]);
      if (isHalfLine(line) && line > 0) out.push({ spec: { type: 'total', line }, a: price(m, 4), b: price(m, 5), suspended });
    }
  }
  return out;
}

export const jugabetUrl = (siteUrl: string, e: JbEvent) =>
  e.competitors?.length === 2 && e.competitors.every((c) => c.slug) ? `${siteUrl}/events/${e.competitors[0]!.slug}_${e.competitors[1]!.slug}_${e.id}` : siteUrl;

export interface JugabetOptions {
  /** Site dos links (o brasileiro) */
  siteUrl: string;
  /** De onde lemos a API: a mesma plataforma, com mesmos jogos, ids e odds, mas sem bloqueio por país */
  apiUrl: string;
  /** Esportes do site (`Football`, `CyberSport`…) */
  sports: string[];
  liveIntervalMs: number;
  /** Cada esporte do pré-jogo é relido depois disso */
  prematchIntervalMs: number;
  /** Máximo de páginas de 60 jogos por esporte no pré-jogo */
  maxPages: number;
  http: HttpClient;
}

class BlockedError extends Error {}

export class JugabetSource implements Source {
  readonly name = 'jugabet';
  private readonly log = createLogger('jugabet');
  private readonly net = new NetStats();
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latency?: number;
  private readonly eventKeys = new Map<string, Set<string>>();
  private readonly published = new Map<string, string>();
  /** Jogos de cada lista (`live:<esporte>`, `pre:<esporte>`) */
  private readonly lists = new Map<string, Set<string>>();
  private readonly liveIds = new Set<string>();
  /** Pré-jogo lido aos poucos: uma página por volta, para não atrasar o ao vivo */
  private pre?: { sport: string; token?: string; seen: Set<string>; pages: number };
  private readonly preAt = new Map<string, number>();

  constructor(
    private readonly store: OddsStore,
    private readonly opts: JugabetOptions,
  ) {}

  status(): SourceStatus {
    let quotes = 0;
    for (const keys of this.eventKeys.values()) quotes += keys.size;
    return { book: 'jugabet', state: this.state, quotes, lastMessageAt: this.lastOkAt, detail: this.detail, latencyMs: this.latency, ...this.net.fields() };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private async list(sport: string, segment: string, token?: string): Promise<JbList> {
    const q = new URLSearchParams({ SegmentFilterId: segment, ...(token ? { NextPageToken: token } : {}) });
    const t0 = Date.now();
    const r = await this.opts.http.get(`${this.opts.apiUrl}/api/v1/lineup/events/${sport}/ordered?${q}`, {
      origin: this.opts.apiUrl,
      referer: `${this.opts.apiUrl}/${sport.toLowerCase()}`,
      'accept-language': 'pt-BR',
    });
    this.net.record(r.status);
    if (r.status === 403 || r.status === 429 || r.status === 0) {
      if (r.status === 403) await this.opts.http.reset();
      const err = new BlockedError(`${sport}/${segment}: HTTP ${r.status}`) as BlockedError & { retryAfterMs?: number };
      const ra = Number(r.retryAfter);
      if (r.status === 429 && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 120_000);
      throw err;
    }
    if (r.status !== 200) throw new Error(`${sport}/${segment}: HTTP ${r.status}`);
    const ms = Date.now() - t0;
    this.latency = this.latency === undefined ? ms : this.latency * 0.8 + ms * 0.2;
    return JSON.parse(r.text) as JbList;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const started = Date.now();
      try {
        for (const sport of this.opts.sports) {
          if (this.stopped) return;
          const l = await this.list(sport, 'live');
          this.apply(`live:${sport}`, l.events ?? [], true, true);
        }
        await this.prematchPage(started);
        failures = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = `ao vivo: ${this.liveIds.size} jogos · pré-jogo: ${this.eventKeys.size - this.liveIds.size} jogos`;
      } catch (err) {
        failures++;
        this.state = failures > 3 ? 'error' : 'degraded';
        const e = err as Error & { retryAfterMs?: number };
        this.detail = err instanceof BlockedError ? `bloqueado pelo site (${e.message})` : e.message;
        if (failures === 1 || failures % 10 === 0) this.log.warn(`consulta falhou (${failures}x)`, err);
        await sleep(e.retryAfterMs ?? Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)));
        continue;
      }
      await sleep(Math.max(0, this.opts.liveIntervalMs - (Date.now() - started)));
    }
  }

  /** Uma página do pré-jogo do esporte vencido; na última, tira do store o que saiu da lista. */
  private async prematchPage(now: number): Promise<void> {
    if (!this.pre) {
      const sport = this.opts.sports.find((s) => now - (this.preAt.get(s) ?? 0) >= this.opts.prematchIntervalMs);
      if (!sport) return;
      this.pre = { sport, seen: new Set(), pages: 0 };
    }
    const p = this.pre;
    const l = await this.list(p.sport, 'all', p.token);
    p.pages++;
    for (const id of this.apply(`pre:${p.sport}`, l.events ?? [], false, false)) p.seen.add(id);
    p.token = l.nextPageToken ?? undefined;
    if (p.token && p.pages < this.opts.maxPages && l.events?.length) return;
    this.prune(`pre:${p.sport}`, p.seen, false);
    this.preAt.set(p.sport, Date.now());
    this.pre = undefined;
  }

  /** Grava os jogos da lista; `complete` = a lista inteira veio (tira do store quem saiu). */
  private apply(listKey: string, events: JbEvent[], live: boolean, complete: boolean): Set<string> {
    const now = Date.now();
    const seen = new Set<string>();
    for (const e of events) {
      if (!live && this.liveIds.has(e.id)) {
        seen.add(e.id);
        continue;
      }
      const game = jugabetGame(e);
      const [home, away] = (e.competitors ?? []).map((c) => c.name?.trim());
      if (!game || !home || !away || e.competitors?.length !== 2) continue;
      seen.add(e.id);
      if (live) this.liveIds.add(e.id);
      const league = [e.category?.name, e.tournament?.name].filter(Boolean).join(' - ') || undefined;
      const eventKey = `jugabet:${e.id}`;
      const keys = new Set<string>();
      for (const o of jugabetMarkets(e, game)) {
        const fields = derivedQuoteFields(eventKey, o.spec, home, away, game);
        keys.add(fields.key);
        const sig = `${o.a}|${o.b}|${o.draw}|${o.suspended}|${live}`;
        if (this.published.get(fields.key) === sig && this.store.get(fields.key)) {
          this.store.patch(fields.key, { updatedAt: now });
          continue;
        }
        this.published.set(fields.key, sig);
        this.store.upsert({
          ...fields,
          book: 'jugabet',
          marketId: e.id,
          game,
          league,
          eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
          teamA: home,
          teamB: away,
          startTime: e.startsAt ? e.startsAt * 1000 : undefined,
          oddsA: o.a,
          oddsB: o.b,
          ...(o.draw !== undefined ? { oddsDraw: o.draw } : {}),
          suspended: o.suspended,
          url: jugabetUrl(this.opts.siteUrl, e),
          updatedAt: now,
          ...(live ? {} : { ttlMs: this.opts.prematchIntervalMs * 2 + 300_000 }),
        });
      }
      this.replaceKeys(e.id, keys);
    }
    if (complete) this.prune(listKey, seen, live);
    else this.lists.set(listKey, new Set([...(this.lists.get(listKey) ?? []), ...seen]));
    return seen;
  }

  /** Saiu da lista: some do store (a menos que continue na outra, ao vivo ou pré-jogo). */
  private prune(listKey: string, seen: Set<string>, live: boolean): void {
    for (const id of this.lists.get(listKey) ?? []) {
      if (seen.has(id)) continue;
      if (live) this.liveIds.delete(id);
      const elsewhere = [...this.lists.entries()].some(([k, ids]) => k !== listKey && ids.has(id));
      if (!elsewhere) this.replaceKeys(id, new Set());
    }
    this.lists.set(listKey, seen);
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
}
