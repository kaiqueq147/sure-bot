import { EventEmitter } from 'node:events';
import { bookName } from '../core/books.js';
import { createLogger, sleep } from '../core/logger.js';
import type { BookId, Game, PromoListing, Source, SourceStatus } from '../types.js';
import { describeHttpError } from './httpError.js';
import type { HttpClient } from './impit.js';
import { NetStats } from './netStats.js';
import type { BoostOffer } from './stakeBoosts.js';

/**
 * 99play.io: sportsbook da Altenar (integração `24games1`). O widget consome
 *  `GET https://sb2frontend-altenar2.biahosted.com/api/widget/<Método>?culture=pt-BR&integration=24games1&...`
 * mas o Cloudflare recusa (403) quem chama de fora do navegador; as consultas são feitas pela
 * própria aba do 99play no navegador compartilhado (o mesmo das aumentadas da Stake).
 *
 * Aumentadas: a odd vem com `boostInfo` ({ id, price = odd aumentada, endDate, isWelcome }).
 *  - GetUpcoming (por esporte): aumentadas dos mercados principais (vencedor/1X2) -> motor de sure;
 *  - GetPopularBets e GetEventDetails (`boosts`): props de jogador, totais de time etc. -> só lista;
 *  - "Super Odds" (esporte 115): mercados especiais da casa, sem odd normal -> só lista.
 *
 * A mesma fonte serve outras casas da Altenar (br365.io, integração `24games2`): muda só o site,
 * a integração e o `book`. A br365 ainda publica a lista de promoções dela (`/sports-native-api/
 * api/v2/promotions`), com aumentadas que não aparecem nas listas do widget.
 */

export interface AltenarOdd {
  id: number;
  name: string;
  price: number;
  oddStatus?: number;
  /** prdf = só contas criadas a partir desta data; betsLimit = apostas aceitas no site inteiro */
  boostInfo?: { id?: number; price?: number; endDate?: string; isWelcome?: boolean; betsLimit?: number; prdf?: string } | null;
}
export interface AltenarMarket {
  id: number;
  typeId?: number;
  name: string;
  oddIds?: number[];
  sn?: string;
}
export interface AltenarEvent {
  id: number;
  name: string;
  startDate?: string;
  sportId?: number;
  catId?: number;
  champId?: number;
  competitorIds?: number[];
  marketIds?: number[];
}
/** Formato das listas (GetUpcoming, GetPopularBets, GetOutrightEvents) */
export interface AltenarList {
  events?: AltenarEvent[];
  markets?: AltenarMarket[];
  odds?: AltenarOdd[];
  competitors?: Array<{ id: number; name: string }>;
  champs?: Array<{ id: number; name: string }>;
  sports?: Array<{ id: number; name: string }>;
}
/** GetEventDetails (só o que interessa) */
export interface AltenarDetails {
  id: number;
  name: string;
  startDate?: string;
  sport?: { id?: number; name?: string };
  champ?: { id?: number; name?: string };
  category?: { id?: number };
  competitors?: Array<{ id: number; name: string }>;
  markets?: AltenarMarket[];
  childMarkets?: AltenarMarket[];
  odds?: AltenarOdd[];
  boosts?: Array<{ id: number; price: number; odds: Array<{ marketId: number; selectionId: number }>; boostInfo?: AltenarOdd['boostInfo'] }>;
}

/** Esporte da Altenar -> modalidade do painel */
export const ALTENAR_GAMES: Record<number, Game> = {
  66: 'soccer',
  67: 'basketball',
  68: 'tennis',
  71: 'boxing',
  75: 'american_football',
  76: 'baseball',
  84: 'mma',
};

/** Vencedor de 2 vias (sem empate) por tipo de mercado da Altenar: 219 basquete, 186 tênis/luta, 251 beisebol */
/** Nome do esporte da Altenar (a lista de promoções da br365 só traz o id) */
const SPORT_NAMES: Record<number, string> = { 66: 'Futebol', 67: 'Basquete', 68: 'Tênis', 71: 'Boxe', 75: 'Futebol Americano', 76: 'Beisebol', 84: 'MMA' };

const TWO_WAY_WINNER = new Set([186, 219, 251]);
const ONE_X_TWO = 1;

const parseTime = (s?: string) => {
  const t = Date.parse(s ?? '');
  return Number.isFinite(t) ? t : undefined;
};

/**
 * Nome da seleção: algumas integrações (ex.: apuesterapido4, da Velvet Spin e da Betarobet) chamam
 * as do vencedor de "1", "X" e "2" em vez do nome do time.
 */
export const oddName = (name: string, home?: string, away?: string): string =>
  name === '1' && home ? home : name === '2' && away ? away : /^x$/i.test(name) ? 'Empate' : name;

const pct = (base: number, boosted: number) => Math.round((boosted / base - 1) * 10_000) / 100;

export function eventUrl(siteUrl: string, e: { id: number; sportId?: number; catId?: number; champId?: number }): string {
  if (e.sportId && e.catId && e.champId) return `${siteUrl}/sports#/sport/${e.sportId}/category/${e.catId}/championship/${e.champId}/event/${e.id}`;
  return `${siteUrl}/sports#/event/${e.id}`;
}

interface Parsed {
  offers: BoostOffer[];
  listings: PromoListing[];
  /** Jogos com aumentada (para buscar os detalhes, onde aparecem as demais aumentadas do jogo) */
  boostedEvents: Set<number>;
}

/** Aumentadas de uma lista (GetUpcoming/GetPopularBets): ofertas cobríveis e a lista de promoções. */
export function parseAltenarList(d: AltenarList, siteUrl: string, now = Date.now(), book: BookId = 'play99'): Parsed {
  const out: Parsed = { offers: [], listings: [], boostedEvents: new Set() };
  const odds = new Map((d.odds ?? []).map((o) => [o.id, o]));
  const marketOf = new Map<number, AltenarMarket>();
  for (const m of d.markets ?? []) for (const id of m.oddIds ?? []) marketOf.set(id, m);
  const eventOf = new Map<number, AltenarEvent>();
  for (const e of d.events ?? []) for (const id of e.marketIds ?? []) eventOf.set(id, e);
  const comp = new Map((d.competitors ?? []).map((c) => [c.id, c.name]));
  const champ = new Map((d.champs ?? []).map((c) => [c.id, c.name]));
  const sport = new Map((d.sports ?? []).map((s) => [s.id, s.name]));

  for (const o of d.odds ?? []) {
    const bi = o.boostInfo;
    const boosted = Number(bi?.price);
    if (!bi || !(boosted > 1)) continue;
    const m = marketOf.get(o.id);
    const e = m ? eventOf.get(m.id) : undefined;
    if (!m || !e) continue;
    out.boostedEvents.add(e.id);
    const start = parseTime(e.startDate);
    const endsAt = earliest(parseTime(bi.endDate), start);
    if ((endsAt && endsAt <= now) || (start && start <= now)) continue;
    const game = e.sportId ? ALTENAR_GAMES[e.sportId] : undefined;
    const [home, away] = (e.competitorIds ?? []).map((id) => comp.get(id));
    const league = e.champId ? champ.get(e.champId) : undefined;
    const url = eventUrl(siteUrl, e);
    const ids = (m.oddIds ?? []).filter((id) => odds.has(id));
    const outs = ids.map((id) => odds.get(id)!);
    const base = Number(o.price);
    const allPriced = outs.every((x) => x.price > 1 && (x.oddStatus ?? 0) === 0);
    const threeWay = m.typeId === ONE_X_TWO && outs.length === 3;
    const twoWay = outs.length === 2;
    const coverable = !!game && !!home && !!away && base > 1 && boosted > base && allPriced && (threeWay || twoWay);
    const marketName = m.sn ? `${m.name} · ${m.sn}` : m.name;
    const promoId = String(bi.id || `${e.id}:${o.id}`);
    out.listings.push({
      id: `${book}:${promoId}:${o.id}`,
      book,
      kind: 'boost',
      game,
      sport: e.sportId ? sport.get(e.sportId) : undefined,
      eventName: e.name,
      league,
      startTime: start,
      market: marketName,
      selection: oddName(o.name, home, away),
      baseOdds: base > 1 ? base : undefined,
      odds: boosted,
      boostPct: base > 1 ? pct(base, boosted) : undefined,
      endsAt,
      currency: 'BRL',
      welcome: !!bi.isWelcome,
      welcomeSince: parseTime(bi.prdf),
      betsLimit: bi.betsLimit || undefined,
      coverable,
      url,
      updatedAt: now,
    });
    if (!coverable) continue;
    const winner = threeWay || (twoWay && TWO_WAY_WINNER.has(m.typeId ?? -1));
    const roles: Array<'home' | 'draw' | 'away' | 'other'> = threeWay ? ['home', 'draw', 'away'] : winner ? ['home', 'away'] : ['other', 'other'];
    out.offers.push({
      id: `${book}:${promoId}:${o.id}`,
      book,
      promoId,
      name: `Aumentada ${bookName(book)}: ${oddName(o.name, home, away)}`,
      kind: 'fixed',
      value: boosted,
      currency: 'BRL',
      endsAt,
      claimed: false,
      welcome: !!bi.isWelcome,
      welcomeSince: parseTime(bi.prdf),
      betsLimit: bi.betsLimit || undefined,
      game: game!,
      fixtureId: String(e.id),
      eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
      league,
      home: home!,
      away: away!,
      startTime: start,
      url,
      market: { id: String(m.id), templateExtId: String(m.typeId ?? ''), name: m.name },
      outcomes: outs.map((x, i) => ({
        id: String(x.id),
        extId: String(i + 1),
        name: roles[i] === 'draw' ? 'Empate' : oddName(x.name, home, away),
        odds: Number(x.price),
        active: (x.oddStatus ?? 0) === 0,
        role: roles[i],
      })),
      boostedOutcomeId: String(o.id),
      baseOdds: base,
      boostedOdds: boosted,
      updatedAt: now,
    });
  }
  return out;
}

/**
 * Aposta máxima das aumentadas para odd 10,00 ou 20,00 (ex.: 1,11 → 10,00, 1,42 → 20,00, "Novos
 * jogadores"): a Altenar só mostra o limite no bilhete, com login, e na prática ele é R$ 1. Sem
 * isso o motor e o card contam com a banca inteira numa promoção que não passa de R$ 1.
 */
export const CAPPED_ODDS = [10, 20];
export const CAPPED_ODDS_MAX_STAKE = 1;
export const isCappedOdds = (odds: number) => CAPPED_ODDS.some((c) => Math.round(odds * 100) === c * 100);
export function withOddsCap<T extends { maxStake?: number }>(item: T, odds: number): T {
  return item.maxStake == null && isCappedOdds(odds) ? { ...item, maxStake: CAPPED_ODDS_MAX_STAKE } : item;
}

/** Validade da oferta: o menor dos instantes informados (fim da aumentada, início do jogo). */
function earliest(...ts: Array<number | undefined>): number | undefined {
  const xs = ts.filter((t): t is number => t != null && t > 0);
  return xs.length ? Math.min(...xs) : undefined;
}

/** Aumentadas listadas nos detalhes de um jogo (`boosts`): props, totais de time, tempos... */
export function parseAltenarDetails(d: AltenarDetails, siteUrl: string, now = Date.now(), book: BookId = 'play99'): PromoListing[] {
  const out: PromoListing[] = [];
  const odds = new Map((d.odds ?? []).map((o) => [o.id, o]));
  const markets = new Map([...(d.markets ?? []), ...(d.childMarkets ?? [])].map((m) => [m.id, m]));
  const sportId = d.sport?.id;
  const url = eventUrl(siteUrl, { id: d.id, sportId, catId: d.category?.id, champId: d.champ?.id });
  const start = parseTime(d.startDate);
  for (const b of d.boosts ?? []) {
    // Aumentada de combinada (várias seleções) não é uma odd simples.
    if (b.odds.length !== 1) continue;
    const sel = b.odds[0];
    const m = markets.get(sel.marketId);
    const o = odds.get(sel.selectionId);
    const boosted = Number(b.boostInfo?.price);
    if (!m || !o || !(boosted > 1)) continue;
    const endsAt = earliest(parseTime(b.boostInfo?.endDate ?? undefined), start);
    if ((endsAt && endsAt <= now) || (start && start <= now)) continue;
    const base = Number(b.price) || Number(o.price);
    out.push({
      id: `${book}:${b.id}:${o.id}`,
      book,
      kind: 'boost',
      game: sportId ? ALTENAR_GAMES[sportId] : undefined,
      sport: d.sport?.name,
      eventName: d.name,
      league: d.champ?.name,
      startTime: start,
      market: m.sn ? `${m.name} · ${m.sn}` : m.name,
      selection: oddName(o.name, d.competitors?.[0]?.name, d.competitors?.[1]?.name),
      baseOdds: base > 1 ? base : undefined,
      odds: boosted,
      boostPct: base > 1 ? pct(base, boosted) : undefined,
      endsAt,
      currency: 'BRL',
      welcome: !!b.boostInfo?.isWelcome,
      welcomeSince: parseTime(b.boostInfo?.prdf),
      betsLimit: b.boostInfo?.betsLimit || undefined,
      coverable: false,
      url,
      updatedAt: now,
    });
  }
  return out;
}

/** "Super Odds": mercados especiais da casa (gol nos 5 primeiros minutos etc.), sem odd normal. */
export function parseSuperOdds(d: AltenarList, siteUrl: string, now = Date.now(), book: BookId = 'play99'): PromoListing[] {
  const out: PromoListing[] = [];
  const odds = new Map((d.odds ?? []).map((o) => [o.id, o]));
  const markets = new Map((d.markets ?? []).map((m) => [m.id, m]));
  for (const e of d.events ?? []) {
    const start = parseTime(e.startDate);
    if (start && start <= now) continue;
    // "Barcelona vs Manchester City : Gol Relâmpago ⚡" -> jogo e nome do especial
    const [eventName, special] = e.name.split(/\s+:\s+/, 2);
    for (const mid of e.marketIds ?? []) {
      const m = markets.get(mid);
      for (const id of m?.oddIds ?? []) {
        const o = odds.get(id);
        if (!o || !(o.price > 1) || (o.oddStatus ?? 0) !== 0) continue;
        out.push({
          id: `${book}:super:${o.id}`,
          book,
          kind: 'special',
          sport: 'Super Odds',
          eventName: eventName ?? e.name,
          startTime: start,
          market: special ?? m!.name,
          selection: o.name,
          odds: Number(o.price),
          endsAt: start,
          currency: 'BRL',
          coverable: false,
          url: eventUrl(siteUrl, e),
          updatedAt: now,
        });
      }
    }
  }
  return out;
}

/** Item da lista de promoções da br365 (`/sports-native-api/api/v2/promotions`) */
export interface NativePromo {
  id: string;
  kind?: string;
  title?: string;
  subtitle?: string;
  startsAt?: string;
  endsAt?: string;
  price?: number;
  basePrice?: number;
  betsLimit?: number | null;
  badge?: string | null;
  /** Pernas mostradas no site (várias numa "criar aposta" turbinada) */
  legs?: Array<{ label?: string; market?: string }>;
  sportId?: number;
  eventId?: number;
  action?: {
    selections?: Array<{
      odd?: AltenarOdd & { preBoostedPrice?: number };
      market?: AltenarMarket;
      event?: AltenarEvent & { status?: number };
    }>;
  };
}

/**
 * Promoções da br365: aumentadas de uma odd só (uma seleção ou uma "criar aposta" do mesmo jogo;
 * múltiplas de vários jogos ficam de fora). Não têm
 * as outras odds do mercado, então entram só na lista; as do mercado principal já chegam
 * cobríveis pelo GetUpcoming.
 */
export function parseNativePromos(list: NativePromo[], siteUrl: string, sports: Record<number, string>, now = Date.now(), book: BookId = 'br365'): PromoListing[] {
  const out: PromoListing[] = [];
  for (const p of list) {
    const sels = p.action?.selections ?? [];
    if (sels.length !== 1) continue;
    const { odd: o, market: m, event: e } = sels[0];
    if (!o || !m || !e) continue;
    const bi = o.boostInfo ?? undefined;
    const boosted = Number(bi?.price ?? p.price ?? o.price);
    const base = Number(o.preBoostedPrice ?? p.basePrice);
    if (!(boosted > 1) || !(base > 1) || boosted <= base) continue;
    const start = parseTime(e.startDate ?? p.startsAt);
    const endsAt = earliest(parseTime(bi?.endDate ?? p.endsAt), start);
    if ((endsAt && endsAt <= now) || (start && start <= now)) continue;
    const sportId = e.sportId ?? p.sportId;
    const promoId = String(bi?.id || p.id);
    const limit = Number(bi?.betsLimit || p.betsLimit) || undefined;
    // "Criar aposta" turbinada: uma odd só, mas com várias pernas do mesmo jogo.
    const legs = (p.legs ?? []).filter((l) => l.label && l.market);
    const builder = legs.length > 1;
    const marketName = builder ? `Criar aposta (${legs.length} seleções)` : m.name;
    out.push({
      id: `${book}:${promoId}:${o.id}`,
      book,
      kind: 'boost',
      game: sportId ? ALTENAR_GAMES[sportId] : undefined,
      sport: sportId ? sports[sportId] : undefined,
      eventName: e.name ?? p.title ?? '',
      league: p.subtitle || undefined,
      startTime: start,
      market: p.badge ? `${marketName} · ${p.badge}` : marketName,
      selection: builder ? legs.map((l) => `${l.market}: ${l.label}`).join(' + ') : o.name,
      baseOdds: base,
      odds: boosted,
      boostPct: pct(base, boosted),
      endsAt,
      currency: 'BRL',
      welcome: !!bi?.isWelcome,
      welcomeSince: parseTime(bi?.prdf),
      betsLimit: limit,
      coverable: false,
      url: eventUrl(siteUrl, e),
      updatedAt: now,
    });
  }
  return out;
}

/**
 * Aumentada especial da lista do site: Golden Boost ou com limite de apostas (o site destaca essas
 * pelo mesmo critério). São as de odd redonda (1,50, 1,60...) que o alerta e o bot procuram.
 */
export const isSpecialPromo = (p: Pick<NativePromo, 'betsLimit' | 'badge'>): boolean => (Number(p.betsLimit) || 0) > 0 || /golden/i.test(p.badge ?? '');

/**
 * Rotas do site ao lado da lista de promoções (`…/api/v2/promotions?integration=…`): o mapa dos
 * jogos com aumentada (`…/promotions/boosts`, { id do jogo: maior aumento em % }) e a lista de um
 * jogo (`…&eventId=`), com todas as aumentadas dele. `null` se a lista não segue esse formato.
 */
export function eventPromotionUrls(promotionsUrl: string): { map: string; event: (eventId: number) => string } | null {
  const u = new URL(promotionsUrl);
  const path = u.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/promotions')) return null;
  const map = new URL(u.href);
  map.pathname = `${path}/boosts`;
  return {
    map: map.href,
    event: (eventId) => {
      const e = new URL(u.href);
      e.searchParams.set('eventId', String(eventId));
      return e.href;
    },
  };
}

/** Listas de jogo: os das próximas 24 h são relidos a cada varredura; os mais distantes, a cada 15 min. */
const EVENT_PROMOS_SOON_MS = 24 * 3_600_000;
const EVENT_PROMOS_TTL_MS = 15 * 60_000;
/** Intervalo entre duas listas de jogo e teto de listas por varredura (são ~110 jogos, ~20 KB cada). */
const EVENT_PROMOS_GAP_MS = 300;
const EVENT_PROMOS_MAX = 150;

/** `boostInfo` de uma odd no widget */
interface AltenarBoostInfo {
  id?: number;
  price?: number;
  endDate?: string;
  betsLimit?: number | null;
  isWelcome?: boolean;
}

interface WidgetBoost {
  id?: number;
  price: number;
  base?: number;
  betsLimit?: number;
  endDate?: string;
  welcome: boolean;
}

/** Listas de promoções das casas, divididas entre as fontes (cada lista é lida uma vez por minuto). */
const POOL_TTL_MS = 60_000;
const poolCache = new Map<string, { at: number; data: Promise<NativePromo[]> }>();
function poolList(url: string, fetch: () => Promise<{ status: number; text: string }>): Promise<NativePromo[]> {
  const hit = poolCache.get(url);
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.data;
  const data = fetch().then((r) => {
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return (JSON.parse(r.text) as { data?: NativePromo[] }).data ?? [];
  });
  data.catch(() => poolCache.delete(url));
  poolCache.set(url, { at: Date.now(), data });
  return data;
}

/** Id da promoção num item da lista (`play99:<promoId>:<odd>`) */
const promoIdOf = (id: string) => id.split(':')[1];

/**
 * Contador de apostas de cada aumentada (o site esconde as esgotadas): preenche `betsUsed` e
 * remove as que chegaram ao limite.
 */
export function applyBetCounts<T extends { id: string; betsLimit?: number; betsUsed?: number }>(items: T[], counts: Record<string, number>, key: (x: T) => string): T[] {
  const out: T[] = [];
  for (const x of items) {
    const used = counts[key(x)];
    if (used != null) x.betsUsed = used;
    if (x.betsLimit && used != null && used >= x.betsLimit) continue;
    out.push(x);
  }
  return out;
}

export interface Play99Options {
  /** Casa (play99, br365...) */
  book?: BookId;
  siteUrl: string;
  /** Lista de promoções própria do site (br365), relativa ao site; vazio desliga */
  promotionsPath?: string;
  /**
   * Lê também a lista de cada jogo com aumentada (rotas ao lado de `promotionsPath`): a lista do
   * site vem cortada e deixa de fora Golden Boost de odd 1,50 (a da 99play traz 100 itens de ~20
   * jogos, quase todos "Odds Turbinadas"). Só as especiais entram (ver `isSpecialPromo`).
   */
  eventPromotions?: boolean;
  /**
   * Listas de promoções de outras casas da Altenar (URLs completas). A lista de cada site vem
   * cortada (20 itens na Betou e na BR365): as odds dessas listas são conferidas no widget com a
   * integração desta casa, e as aumentadas que existem aqui entram com o id e o limite daqui.
   */
  poolUrls?: string[];
  /** Base dos métodos do widget (…/api/widget/) */
  apiBase: string;
  /** Contador de apostas das aumentadas (POST {"integration", "itemIds": [...]}) */
  countsUrl: string;
  integration: string;
  /** Esportes da Altenar consultados (66 futebol, 67 basquete...) */
  sports: number[];
  /** Esporte "Super Odds" (mercados especiais); 0 desliga */
  superOddsSportId: number;
  /** Intervalo entre as varreduras completas */
  intervalMs: number;
  /** Máximo de jogos com aumentada cujos detalhes são buscados por varredura (~750 KB cada) */
  maxDetails: number;
  /** Cliente HTTP com fingerprint (impit): consulta a casa sem navegador. */
  http: HttpClient;
}

/** Resposta crua de um pedido. */
interface RawResponse {
  status: number;
  text: string;
  /** Resumo do erro (quem bloqueou e por quê) para o painel de fontes */
  why?: string;
  retryAfter?: string | null;
}

class BlockedError extends Error {}

/** Espera depois de um bloqueio: insistir não libera o IP e só gera ruído na casa. */
const DIRECT_BLOCKED_WAIT_MS = 30 * 60_000;

/**
 * Eventos: `offers` (BoostOffer[], vão para o BoostEngine) e `listings` (PromoListing[], aba Promoções).
 */
export class Play99BoostSource extends EventEmitter implements Source {
  readonly name: string;
  private readonly book: BookId;
  private readonly label: string;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private offers: BoostOffer[] = [];
  private listings: PromoListing[] = [];
  private readonly net = new NetStats();
  private readonly log;
  /** Listas de jogo já lidas (id do jogo -> quando, início do jogo e as aumentadas especiais dele) */
  private readonly eventPromos = new Map<number, { at: number; start?: number; items: NativePromo[] }>();
  /** Listas de jogo pausadas até aqui depois de uma recusa do site (403/429) */
  private eventPromosPausedUntil = 0;
  private eventPromosFailures = 0;
  /** Quantas especiais de fora da lista do site o último aviso contou (avisa só quando muda) */
  private eventPromosLogged = -1;

  constructor(private readonly opts: Play99Options) {
    super();
    this.book = opts.book ?? 'play99';
    this.name = this.book;
    this.label = bookName(this.book);
    this.log = createLogger(this.label.toLowerCase());
  }

  list(): PromoListing[] {
    return this.listings;
  }

  status(): SourceStatus {
    return {
      book: this.book,
      state: this.state,
      quotes: this.listings.length,
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      ...this.net.fields(),
    };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
  }

  /** Acorda a espera entre varreduras: parar não deixa um timer de minutos pendurado. */
  private wake?: () => void;
  private nap(ms: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }

  /**
   * Pedido HTTP com fingerprint (impit), do próprio servidor, com os cabeçalhos que o widget
   * manda (origem e referência do site).
   */
  private async request(url: string, init: { method?: string; body?: string } = {}): Promise<RawResponse> {
    const absolute = /^https?:/i.test(url) ? url : new URL(url, this.opts.siteUrl).href;
    const method = init.method ?? 'GET';
    const r = await this.opts.http.request(method, absolute, {
      headers: {
        accept: 'application/json',
        origin: this.opts.siteUrl,
        referer: `${this.opts.siteUrl}/`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body,
    });
    this.net.record(r.status);
    return { status: r.status, text: r.text, why: r.status >= 400 ? describeHttpError(r.status, undefined, r.text) : undefined, retryAfter: r.retryAfter };
  }

  /** Consulta a um método do widget da Altenar. */
  private async get<T>(method: string, params: Record<string, string | number> = {}): Promise<T> {
    const q = new URLSearchParams({
      culture: 'pt-BR',
      timezoneOffset: '180',
      integration: this.opts.integration,
      deviceType: '1',
      numFormat: 'pt-BR',
      countryCode: 'BR',
      ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    });
    const r = await this.request(`${this.opts.apiBase}${method}?${q}`);
    if (r.status === 403 || r.status === 429 || r.status === 0) throw new BlockedError(`${method}: ${r.why ?? `HTTP ${r.status}`}`);
    if (r.status !== 200) throw new Error(`${method}: HTTP ${r.status}`);
    return JSON.parse(r.text) as T;
  }

  /** Rota do próprio site, ex.: a lista de promoções da br365. */
  private async native<T>(path: string): Promise<T> {
    const r = await this.request(new URL(path, this.opts.siteUrl).href);
    if (r.status === 403 || r.status === 429 || r.status === 0) throw new BlockedError(`${path}: ${r.why ?? `HTTP ${r.status}`}`);
    if (r.status !== 200) throw new Error(`${path}: HTTP ${r.status}`);
    return JSON.parse(r.text) as T;
  }

  /**
   * Aumentadas da lista do site que são mesmo desta casa. A lista de promoções do site (API nativa)
   * pode trazer as de outra casa da Altenar; o widget, com a integração desta casa, só mostra
   * `boostInfo` na odd onde o aumento existe aqui. Seleção única: confere uma a uma (e corrige a odd
   * se aqui ela é outra). "Criar aposta" não dá para conferir: fica só se as seleções únicas da lista
   * confirmarem que a lista é desta casa. Se o widget não responder, a lista passa como veio.
   */
  /**
   * Aumentos desta casa nas odds pedidas: o widget com a integração daqui só traz `boostInfo` onde o
   * aumento existe aqui. `seen` são as odds que o widget devolveu (as outras são de jogo fechado).
   */
  private async widgetBoosts(oddIds: number[]): Promise<{ boosted: Map<number, WidgetBoost>; seen: Set<number> }> {
    const boosted = new Map<number, WidgetBoost>();
    const seen = new Set<number>();
    const ids = [...new Set(oddIds)];
    for (let i = 0; i < ids.length; i += 40) {
      if (i) await sleep(300);
      const r = await this.get<{ odds?: Array<{ id: number; price?: number; boostInfo?: AltenarBoostInfo | null }> }>('GetEventsByOdds', { oddIds: ids.slice(i, i + 40).join(',') });
      for (const o of r.odds ?? []) {
        seen.add(o.id);
        const bi = o.boostInfo;
        if (bi?.price && bi.price > 1) boosted.set(o.id, { id: bi.id, price: bi.price, base: o.price, betsLimit: bi.betsLimit ?? undefined, endDate: bi.endDate, welcome: !!bi.isWelcome });
      }
    }
    return { boosted, seen };
  }

  /**
   * Aumentadas desta casa que a lista do próprio site cortou: as odds das listas das outras casas
   * (`poolUrls`) que, no widget daqui, estão aumentadas. Entram com o id da promoção daqui, a odd e o
   * limite daqui. Só seleção única ("Criar aposta" não dá para conferir).
   */
  private async poolBoosts(have: Set<string>): Promise<PromoListing[]> {
    const urls = (this.opts.poolUrls ?? []).filter((u) => !this.opts.promotionsPath || new URL(u).href !== new URL(this.opts.promotionsPath, this.opts.siteUrl).href);
    if (!urls.length) return [];
    const now = Date.now();
    const byOdd = new Map<string, PromoListing>();
    for (const url of urls) {
      const data = await poolList(url, () => this.request(url)).catch((err) => {
        this.log.warn(`lista de promoções ${new URL(url).host} falhou`, err);
        return [] as NativePromo[];
      });
      for (const l of parseNativePromos(data, this.opts.siteUrl, SPORT_NAMES, now, this.book)) {
        const odd = l.id.split(':').pop()!;
        if (have.has(odd) || byOdd.has(odd) || /^Criar aposta/i.test(l.market) || l.selection.includes(' + ')) continue;
        byOdd.set(odd, l);
      }
    }
    if (!byOdd.size) return [];
    const { boosted } = await this.widgetBoosts([...byOdd.keys()].map(Number));
    const out: PromoListing[] = [];
    for (const [odd, l] of byOdd) {
      const b = boosted.get(Number(odd));
      if (!b) continue;
      const base = b.base && b.base > 1 ? b.base : l.baseOdds;
      const endsAt = earliest(parseTime(b.endDate), l.startTime);
      if (endsAt && endsAt <= now) continue;
      out.push({
        ...l,
        id: `${this.book}:${b.id ?? l.id.split(':')[1]}:${odd}`,
        odds: b.price,
        ...(base && base > 1 ? { baseOdds: base, boostPct: pct(base, b.price) } : {}),
        betsLimit: b.betsLimit || undefined,
        welcome: b.welcome,
        endsAt,
      });
    }
    if (out.length) this.log.info(`${out.length} aumentadas desta casa fora da lista do site (achadas nas listas das outras casas)`);
    return out;
  }

  private async ownBoosts(list: PromoListing[]): Promise<PromoListing[]> {
    const isBuilder = (l: PromoListing) => /^Criar aposta/i.test(l.market) || l.selection.includes(' + ');
    const oddOf = (l: PromoListing) => Number(l.id.split(':').pop());
    const singles = list.filter((l) => !isBuilder(l) && oddOf(l) > 0);
    if (!singles.length) return list;
    let boosted: Map<number, WidgetBoost>;
    // Odds que o widget devolveu (as que não voltam são de jogo encerrado ou começado: desconhecidas).
    let seenOdds: Set<number>;
    try {
      ({ boosted, seen: seenOdds } = await this.widgetBoosts(singles.map(oddOf)));
    } catch (err) {
      // Widget bloqueado ou fora do ar: sem como conferir, a lista do site passa como veio.
      this.log.warn('não deu para conferir as aumentadas no widget; a lista do site passa como veio', err);
      return list;
    }
    const mine: PromoListing[] = [];
    for (const l of singles) {
      const b = boosted.get(oddOf(l));
      if (!b) continue;
      mine.push(Math.abs(b.price - l.odds) < 0.005 ? l : { ...l, odds: b.price, ...(b.base && b.base > 1 ? { baseOdds: b.base, boostPct: pct(b.base, b.price) } : {}) });
    }
    // A lista é desta casa se quase todas as odds que o widget devolveu estão aumentadas aqui.
    const checked = singles.filter((l) => seenOdds.has(oddOf(l))).length;
    const ownList = checked > 0 && mine.length / checked >= 0.9;
    const dropped = singles.length - mine.length;
    if (dropped) this.log.info(`${checked - mine.length} de ${singles.length} aumentadas da lista do site não são desta casa, ${singles.length - checked} já fechadas${ownList ? '' : ' (lista de outra casa: "Criar aposta" também saem)'}`);
    return [...mine, ...(ownList ? list.filter(isBuilder) : [])];
  }

  /** Apostas já feitas em cada aumentada (id da promoção -> quantidade). */
  private async betCounts(ids: string[]): Promise<Record<string, number>> {
    if (!ids.length) return {};
    const r = await this.request(this.opts.countsUrl, {
      method: 'POST',
      body: JSON.stringify({ integration: this.opts.integration, itemIds: ids.map(Number).filter((n) => n > 0) }),
    });
    if (r.status !== 200) {
      this.log.warn(`contador de apostas das aumentadas: HTTP ${r.status}`);
      return {};
    }
    return (JSON.parse(r.text) as { itemCounts?: Record<string, number> }).itemCounts ?? {};
  }

  /**
   * Aumentadas especiais (Golden Boost, com limite de apostas) de todos os jogos com aumentada,
   * pela lista de cada jogo. As "Odds Turbinadas" desses jogos ficam de fora: são centenas, de odd
   * quebrada, e dobrariam as análises do bot (e as consultas ao Sofascore). Uma recusa do site
   * pausa só esta parte, e as listas já lidas continuam valendo.
   */
  private async eventPromotions(now = Date.now()): Promise<NativePromo[]> {
    const started = (e: { start?: number }) => e.start != null && e.start <= now;
    const cached = () => [...this.eventPromos.values()].filter((e) => !started(e)).flatMap((e) => e.items);
    const urls = this.opts.promotionsPath ? eventPromotionUrls(new URL(this.opts.promotionsPath, this.opts.siteUrl).href) : null;
    if (!urls || now < this.eventPromosPausedUntil) return cached();
    const fail = (r: RawResponse, what: string) => {
      const secs = Number(r.retryAfter);
      const wait = r.status === 429 ? Math.max(60_000, Number.isFinite(secs) ? secs * 1000 : 0) : r.status === 403 ? DIRECT_BLOCKED_WAIT_MS : 60_000;
      this.eventPromosPausedUntil = now + wait;
      this.eventPromosFailures++;
      if (this.eventPromosFailures === 1 || this.eventPromosFailures % 10 === 0) {
        this.log.warn(`${what}: ${r.why ?? `HTTP ${r.status}`}; listas de jogo pausadas por ${Math.round(wait / 60_000)} min (${this.eventPromosFailures}x)`);
      }
    };
    try {
      const m = await this.request(urls.map);
      if (m.status !== 200) {
        fail(m, 'mapa dos jogos com aumentada');
        return cached();
      }
      const ids = Object.keys((JSON.parse(m.text) as { data?: Record<string, unknown> }).data ?? {})
        .map(Number)
        .filter((n) => n > 0);
      const inMap = new Set(ids);
      for (const id of this.eventPromos.keys()) if (!inMap.has(id)) this.eventPromos.delete(id);
      const due = ids
        .map((id) => ({ id, e: this.eventPromos.get(id) }))
        .filter(({ e }) => !e || (!started(e) && (e.start == null || e.start - now <= EVENT_PROMOS_SOON_MS || now - e.at >= EVENT_PROMOS_TTL_MS)))
        // Jogos novos primeiro (sem lista lida), depois os que começam antes.
        .sort((a, b) => (a.e?.start ?? 0) - (b.e?.start ?? 0))
        .slice(0, EVENT_PROMOS_MAX);
      let refused = false;
      for (let i = 0; i < due.length && !this.stopped; i++) {
        if (i) await sleep(EVENT_PROMOS_GAP_MS);
        const { id } = due[i];
        const r = await this.request(urls.event(id));
        if (r.status === 403 || r.status === 429 || r.status === 0) {
          fail(r, `lista de aumentadas do jogo ${id}`);
          refused = true;
          break;
        }
        if (r.status !== 200) continue;
        let data: NativePromo[];
        try {
          data = (JSON.parse(r.text) as { data?: NativePromo[] }).data ?? [];
        } catch {
          continue;
        }
        const mine = data.filter((p) => p.eventId == null || Number(p.eventId) === id);
        const start = mine.map((p) => parseTime(p.startsAt ?? p.action?.selections?.[0]?.event?.startDate)).find((t) => t != null);
        this.eventPromos.set(id, { at: now, start, items: mine.filter(isSpecialPromo) });
      }
      if (!refused) this.eventPromosFailures = 0;
    } catch (err) {
      this.log.warn('listas de aumentadas por jogo falharam', err);
    }
    return cached();
  }

  private async scan(): Promise<void> {
    const site = this.opts.siteUrl;
    const offers: BoostOffer[] = [];
    const listings = new Map<string, PromoListing>();
    const boosted = new Set<number>();
    const add = (p: Parsed) => {
      offers.push(...p.offers);
      for (const l of p.listings) listings.set(l.id, l);
      for (const id of p.boostedEvents) boosted.add(id);
    };
    let specials = 0;
    // O widget da Altenar pode recusar o IP do servidor; a lista de promoções do site (br365)
    // ainda é lida e o painel mostra o bloqueio.
    let widgetBlocked: string | undefined;
    try {
      for (const sportId of this.opts.sports) {
        if (this.stopped) return;
        add(parseAltenarList(await this.get<AltenarList>('GetUpcoming', { sportId, eventCount: 0 }), site, Date.now(), this.book));
        await sleep(500);
      }
      add(parseAltenarList(await this.get<AltenarList>('GetPopularBets'), site, Date.now(), this.book));
      let details = 0;
      for (const eventId of boosted) {
        if (this.stopped || details++ >= this.opts.maxDetails) break;
        await sleep(500);
        try {
          for (const l of parseAltenarDetails(await this.get<AltenarDetails>('GetEventDetails', { eventId }), site, Date.now(), this.book)) {
            // A lista principal já tem a mesma aumentada com o mercado completo (cobrível).
            if (![...listings.values()].some((x) => x.selection === l.selection && x.eventName === l.eventName && x.odds === l.odds)) listings.set(l.id, l);
          }
        } catch (err) {
          if (err instanceof BlockedError) throw err;
          this.log.warn(`detalhes do jogo ${eventId} falharam`, err);
        }
      }
      if (this.opts.superOddsSportId) {
        await sleep(500);
        const menu = await this.get<{ categories?: Array<{ id: number; champIds?: number[] }>; sports?: Array<{ id: number; catIds?: number[] }> }>(
          'GetClickableSportMenu',
          { period: 0 },
        );
        const catIds = new Set(menu.sports?.find((s) => s.id === this.opts.superOddsSportId)?.catIds ?? []);
        const champIds = (menu.categories ?? []).filter((c) => catIds.has(c.id)).flatMap((c) => c.champIds ?? []);
        if (champIds.length) {
          await sleep(500);
          const sup = parseSuperOdds(await this.get<AltenarList>('GetOutrightEvents', { eventCount: 0, sportId: 0, champIds: champIds.join(',') }), site, Date.now(), this.book);
          specials = sup.length;
          for (const l of sup) listings.set(l.id, l);
        }
      }
    } catch (err) {
      if (!(err instanceof BlockedError)) throw err;
      widgetBlocked = err.message;
    }
    if (this.opts.promotionsPath) {
      await sleep(500);
      try {
        const native = await this.native<{ data?: NativePromo[] }>(this.opts.promotionsPath);
        const list = native.data ?? [];
        // A lista do site vem cortada: as Golden Boost dos outros jogos vêm da lista de cada jogo.
        if (this.opts.eventPromotions) {
          const ids = new Set(list.map((p) => p.id));
          const extra = (await this.eventPromotions()).filter((p) => !ids.has(p.id));
          list.push(...extra);
          if (extra.length !== this.eventPromosLogged) {
            this.eventPromosLogged = extra.length;
            this.log.info(`${extra.length} aumentadas especiais (Golden Boost/com limite) fora da lista do site, achadas na lista de cada jogo (${this.eventPromos.size} jogos)`);
          }
        }
        const seen = new Set([...listings.values()].map((l) => l.id.split(':').pop()));
        const fresh = parseNativePromos(list, site, SPORT_NAMES, Date.now(), this.book).filter((l) => !seen.has(l.id.split(':').pop()));
        // A lista do site pode ser de outra casa (a Velvet Spin devolve a da 99play): só fica o que
        // o widget desta casa confirma.
        for (const l of widgetBlocked ? fresh : await this.ownBoosts(fresh)) listings.set(l.id, l);
      } catch (err) {
        if (err instanceof BlockedError) throw err;
        this.log.warn('lista de promoções do site falhou', err);
      }
    }
    // A lista do site vem cortada: as aumentadas daqui que só aparecem na lista de outra casa.
    if (!widgetBlocked && this.opts.poolUrls?.length) {
      try {
        const have = new Set([...listings.values()].map((l) => l.id.split(':').pop()!));
        for (const l of await this.poolBoosts(have)) listings.set(l.id, l);
      } catch (err) {
        if (err instanceof BlockedError) throw err;
        this.log.warn('lista de promoções do site falhou', err);
      }
    }
    if (widgetBlocked && !listings.size) throw new BlockedError(widgetBlocked);
    // Aumentadas com limite de apostas: some quem esgotou (o site também esconde).
    const limited = [...new Set([...listings.values()].filter((l) => l.betsLimit || l.welcome).map((l) => promoIdOf(l.id)))];
    const counts = await this.betCounts(limited).catch(() => ({}) as Record<string, number>);
    this.offers = applyBetCounts(offers, counts, (o) => o.promoId).map((o) => withOddsCap(o, o.boostedOdds));
    this.listings = applyBetCounts([...listings.values()], counts, (l) => promoIdOf(l.id)).map((l) => withOddsCap(l, l.odds));
    this.emit('offers', this.offers);
    this.emit('listings', this.listings);
    const boosts = this.listings.length - specials;
    const gone = listings.size - this.listings.length;
    this.detail = `${boosts} aumentadas (${this.offers.length} em mercado principal${gone ? `, ${gone} esgotadas ocultas` : ''}) · ${specials} Super Odds`;
    if (widgetBlocked) this.detail += ` · só a lista de promoções do site: o widget da Altenar bloqueia o IP deste servidor (${widgetBlocked})`;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        await this.scan();
        failures = 0;
        this.lastOkAt = Date.now();
        this.state = 'connected';
        await this.nap(Math.max(5_000, this.opts.intervalMs - (Date.now() - startedAt)));
      } catch (err) {
        failures++;
        const blocked = err instanceof BlockedError;
        this.state = failures >= 2 ? 'error' : 'degraded';
        this.detail = (err as Error).message;
        if (failures === 1 || failures % 10 === 0) this.log.warn(`falhou (${failures}x)`, err);
        // Bloqueio: renova o fingerprint e tenta de novo com calma.
        if (blocked) {
          await this.opts.http.reset();
          this.detail = `a casa recusou a consulta (${this.detail}); tente um proxy (HTTP_PROXY_URL) se persistir`;
        }
        await this.nap(blocked ? DIRECT_BLOCKED_WAIT_MS : Math.min(10 * 60_000, 15_000 * 2 ** Math.min(failures - 1, 5)));
      }
    }
  }
}
