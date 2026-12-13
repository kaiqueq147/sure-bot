import { EventEmitter } from 'node:events';
import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, marketKey, selectionLabels, WINNER } from '../core/markets.js';
import { JsonClient } from './http.js';
import { NetStats } from './netStats.js';
import type { BoostOffer } from './stakeBoosts.js';
import type { Game, MarketSpec, PromoListing, Quote, Source, SourceStatus } from '../types.js';

/**
 * OddsTurbo (oddsturbo.com, plataforma Solutiplay em Next.js). As rotas JSON que o próprio site
 * consome respondem direto ao servidor, sem navegador:
 *  - `GET /api/esportes?sport_id=all&date=all&limit=1000`: jogos de hoje e próximos, por país/liga,
 *    com `mainMarket` (vencedor; 1X2 no futebol), `spreadMarket` e `totalMarket` (uma linha cada);
 *  - `GET /api/aovivo`: jogos ao vivo com `principais.{vencedor,handicap,total}` (`opcoes`);
 *  - `GET /api/esportes/boosts`: combinadas turbinadas (`preco` -> `precoTurbinado`, `apostaMax`);
 *  - `GET /api/esportes/superodds`: Super Odds (`oddNormal` -> `oddSuper`, `fecha`, `apostaMax`).
 */

export interface OtOutcome {
  id: string;
  name?: string;
  nome?: string;
  odds?: number;
  odd?: number;
  line?: string | null;
  linha?: string | null;
  handicap?: string | null;
}
export interface OtMarket {
  name?: string;
  nome?: string;
  key?: string;
  chave?: string;
  type?: string;
  tipo?: string;
  line?: string | null;
  linha?: string | null;
  outcomes?: OtOutcome[];
  opcoes?: OtOutcome[];
}
/** Jogo normalizado (pré-jogo e ao vivo vêm em formatos diferentes). */
export interface OtFixture {
  id: string;
  sportId?: number;
  sportName?: string;
  home: string;
  away: string;
  startTime?: string;
  live: boolean;
  league?: string;
  country?: string;
  main?: OtMarket | null;
  spread?: OtMarket | null;
  total?: OtMarket | null;
}
export interface OtSelection {
  id?: string;
  fi?: string;
  mercado?: string;
  opcao?: string;
  linha?: string | null;
  odd?: number;
  rotulo?: string;
}
export interface OtBoost {
  id: string;
  fi?: string;
  titulo?: string;
  subtitulo?: string;
  jogo?: { casa?: string; fora?: string; inicio?: string; liga?: string; sportId?: number };
  selecoes?: OtSelection[];
  preco?: number;
  precoTurbinado?: number;
  percentual?: number;
  apostaMax?: number | null;
  expiraEm?: string;
  apostas?: number;
}
export interface OtSuperOdd {
  id: string;
  selecoes?: OtSelection[];
  oddNormal?: number;
  oddSuper?: number;
  fim?: string;
  fecha?: string;
  apostaMax?: number | null;
  publico?: string[];
}

/** Esporte do site (id, nome em português ou em inglês no ao vivo) -> modalidade do painel. */
const SPORT_IDS: Record<number, Game> = { 6046: 'soccer', 48242: 'basketball', 131506: 'american_football', 154919: 'mma' };
const SPORT_NAMES: Array<[RegExp, Game]> = [
  [/^(futebol americano|american football)$/i, 'american_football'],
  [/^(futebol|football|soccer)$/i, 'soccer'],
  [/^(basquete|basketball)$/i, 'basketball'],
  [/^(t[eê]nis|tennis)$/i, 'tennis'],
  [/^(beisebol|baseball)$/i, 'baseball'],
  [/^(ufc|mma)$/i, 'mma'],
  [/^(boxe|boxing)$/i, 'boxing'],
];
const SPORT_LABEL: Partial<Record<Game, string>> = {
  soccer: 'Futebol',
  basketball: 'Basquete',
  american_football: 'Futebol Americano',
  mma: 'MMA',
  tennis: 'Tênis',
  baseball: 'Beisebol',
  boxing: 'Boxe',
};
export function otGame(sportId?: number, sportName?: string): Game | null {
  if (sportId != null && SPORT_IDS[sportId]) return SPORT_IDS[sportId];
  const n = (sportName ?? '').trim();
  return SPORT_NAMES.find(([re]) => re.test(n))?.[1] ?? null;
}

const parseTime = (s?: string | null): number | undefined => {
  const t = Date.parse(s ?? '');
  return Number.isFinite(t) ? t : undefined;
};
const pct = (base: number, boosted: number) => Math.round((boosted / base - 1) * 10_000) / 100;
const outs = (m?: OtMarket | null) => m?.outcomes ?? m?.opcoes ?? [];
const oddOf = (o?: OtOutcome): number | null => {
  const v = Number(o?.odds ?? o?.odd);
  return o && v > 1 ? v : null;
};
const nameOf = (o?: OtOutcome) => (o?.name ?? o?.nome ?? '').trim();
const num = (s?: string | number | null): number => (s == null || s === '' ? NaN : Number(String(s).replace(',', '.')));

/** Lista de jogos do pré-jogo (`data.{live,today,upcoming}` -> países -> ligas -> jogos). */
export function otPrematch(body: { data?: Record<string, Array<{ country?: string; leagues?: Array<{ leagueName?: string; fixtures?: Array<Record<string, unknown>> }> }>> }): OtFixture[] {
  const out: OtFixture[] = [];
  const seen = new Set<string>();
  for (const countries of Object.values(body.data ?? {})) {
    for (const c of countries ?? []) {
      for (const l of c.leagues ?? []) {
        for (const raw of l.fixtures ?? []) {
          const f = raw as {
            id: string;
            sportId?: number;
            sportName?: string;
            home?: { name?: string };
            away?: { name?: string };
            startTime?: string;
            isLive?: boolean;
            status?: string;
            mainMarket?: OtMarket;
            spreadMarket?: OtMarket;
            totalMarket?: OtMarket;
          };
          if (!f?.id || seen.has(String(f.id))) continue;
          seen.add(String(f.id));
          out.push({
            id: String(f.id),
            sportId: f.sportId,
            sportName: f.sportName,
            home: f.home?.name?.trim() ?? '',
            away: f.away?.name?.trim() ?? '',
            startTime: f.startTime,
            live: !!f.isLive,
            league: l.leagueName,
            country: c.country,
            main: f.mainMarket,
            spread: f.spreadMarket,
            total: f.totalMarket,
          });
        }
      }
    }
  }
  return out;
}

/** Jogos ao vivo (`/api/aovivo`). */
export function otLive(body: { jogos?: Array<Record<string, unknown>> }): OtFixture[] {
  return (body.jogos ?? []).map((raw) => {
    const j = raw as {
      fi: string;
      sportId?: number;
      esporte?: string;
      casa?: string;
      fora?: string;
      inicio?: string;
      aoVivo?: boolean;
      liga?: string;
      pais?: string;
      principais?: { vencedor?: OtMarket; handicap?: OtMarket; total?: OtMarket };
    };
    return {
      id: String(j.fi),
      sportId: j.sportId,
      sportName: j.esporte,
      home: j.casa?.trim() ?? '',
      away: j.fora?.trim() ?? '',
      startTime: j.inicio,
      live: j.aoVivo !== false,
      league: j.liga,
      country: j.pais,
      main: j.principais?.vencedor,
      spread: j.principais?.handicap,
      total: j.principais?.total,
    };
  });
}

export interface OtOdds {
  spec: MarketSpec;
  a: number | null;
  b: number | null;
  draw?: number | null;
}

/** Vencedor (1X2 no futebol), handicap e total, só linhas x.5 (sem devolução). */
export function otMarkets(f: OtFixture, game: Game): OtOdds[] {
  const out: OtOdds[] = [];
  const main = outs(f.main);
  if (game === 'soccer') {
    // 1X2: casa, empate, fora (o empate pelo nome, para não depender só da ordem).
    if (main.length === 3) {
      const draw = main.find((o) => /^empate$|^draw$/i.test(nameOf(o))) ?? main[1];
      const [h, a] = main.filter((o) => o !== draw);
      out.push({ spec: WINNER, a: oddOf(h), b: oddOf(a), draw: oddOf(draw) });
    }
  } else if (main.length === 2) {
    out.push({ spec: WINNER, a: oddOf(main[0]), b: oddOf(main[1]) });
  }
  const sp = outs(f.spread);
  if (sp.length === 2) {
    // A linha de cada lado vem no próprio resultado; o do mandante é o que começa com o nome dele.
    const home = sp.find((o) => nameOf(o).startsWith(f.home)) ?? sp[0];
    const away = sp.find((o) => o !== home)!;
    const line = num(home.handicap ?? home.line ?? home.linha);
    const awayLine = num(away.handicap ?? away.line ?? away.linha);
    if (isHalfLine(line) && Math.abs(line + awayLine) < 1e-9) out.push({ spec: { type: 'handicap', line }, a: oddOf(home), b: oddOf(away) });
  }
  const tot = outs(f.total);
  if (tot.length === 2) {
    const over = tot.find((o) => /^(mais|over)/i.test(nameOf(o)));
    const under = tot.find((o) => /^(menos|under)/i.test(nameOf(o)));
    const line = num(f.total?.line ?? f.total?.linha ?? over?.line ?? over?.linha);
    if (over && under && isHalfLine(line) && line > 0) out.push({ spec: { type: 'total', line }, a: oddOf(over), b: oddOf(under) });
  }
  return out;
}

const fold = (s?: string | null) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/º|°/g, 'o')
    .trim()
    .toLowerCase();

/**
 * Mercado e lado de uma seleção de Super Odd fora do resultado final, quando ele existe nas outras
 * casas (proteção). Nome do mercado exato: "Para Ganhar de Zero", escanteios, cartões, jogador e
 * totais de um time só ficam de fora (nenhuma casa pareada traz a proteção deles).
 */
export function otSelectionSpec(sel: OtSelection, f: OtFixture, game: Game): { spec: MarketSpec; side: 'A' | 'B' | 'D' } | null {
  const m = fold(sel.mercado);
  const opt = fold(sel.opcao);
  const team = (): 'A' | 'B' | null => (opt === fold(f.home) ? 'A' : opt === fold(f.away) ? 'B' : null);
  const h1 = / (do |no )?1o tempo$/.test(m);
  if (h1 && game !== 'soccer') return null;
  const period = h1 ? ({ period: 'h1' } as const) : {};
  const base = m.replace(/ (do |no )?1o tempo$/, '');
  if (/^(gols |total de gols |total de pontos |pontos )?mais\/menos$|^total de (gols|pontos)$/.test(base)) {
    const ou = /^(mais|menos) de ([\d.,]+)/.exec(opt);
    const line = num(ou?.[2] ?? sel.linha);
    if (!ou || !isHalfLine(line) || line <= 0) return null;
    return { spec: { type: 'total', line, ...period }, side: ou[1] === 'mais' ? 'A' : 'B' };
  }
  if (/^(para )?(ambas|ambos) (as equipes |os times )?(marcam|marcarem)$/.test(base)) {
    if (opt !== 'sim' && opt !== 'nao') return null;
    return { spec: { type: 'btts', ...period }, side: opt === 'sim' ? 'A' : 'B' };
  }
  if (/^empate anula( (a )?aposta)?$/.test(base)) {
    const t = team();
    return t ? { spec: { type: 'dnb', ...period }, side: t } : null;
  }
  if (/^handicap asiatico$/.test(base)) {
    const t = team();
    const line = num(sel.linha);
    if (!t || !isHalfLine(line)) return null;
    // A linha do mercado é a do time A (mandante): a do visitante tem o sinal trocado.
    return { spec: { type: 'handicap', line: t === 'A' ? line : -line, ...period }, side: t };
  }
  if (h1 && /^(vencedor|resultado)$/.test(base)) {
    const t = opt === 'empate' ? 'D' : team();
    return t ? { spec: { type: 'result3', period: 'h1' }, side: t } : null;
  }
  return null;
}

const eventUrl = (siteUrl: string, id: string) => `${siteUrl}/partida/${id}`;
const leagueOf = (f: { league?: string; country?: string }) => [f.country, f.league?.trim()].filter(Boolean).join(' - ') || undefined;

export interface OtPromoResult {
  listings: PromoListing[];
  offers: BoostOffer[];
}

/**
 * Turbinadas (combinadas do mesmo jogo, odd fechada) e Super Odds -> aba Promoções. A Super Odd de
 * uma seleção do resultado final também vira oferta para o motor de sure (o resto do mercado com a
 * odd normal do jogo).
 */
export function parseOtPromos(boosts: OtBoost[], superodds: OtSuperOdd[], fixtures: OtFixture[], siteUrl: string, now = Date.now()): OtPromoResult {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const res: OtPromoResult = { listings: [], offers: [] };
  for (const b of boosts) {
    const odds = Number(b.precoTurbinado);
    const base = Number(b.preco);
    const ends = parseTime(b.expiraEm);
    const start = parseTime(b.jogo?.inicio);
    if (!(odds > 1) || (ends && ends <= now) || (start && start <= now)) continue;
    const game = otGame(b.jogo?.sportId) ?? undefined;
    const sels = b.selecoes ?? [];
    res.listings.push({
      id: `oddsturbo:boost:${b.id}`,
      book: 'oddsturbo',
      kind: 'special',
      game,
      sport: game ? SPORT_LABEL[game] : undefined,
      eventName: `${b.jogo?.casa ?? ''} vs ${b.jogo?.fora ?? ''}`,
      league: b.jogo?.liga,
      startTime: start,
      endsAt: ends ?? start,
      market: `${b.titulo ?? 'Turbinada'} (${sels.length} seleções)`,
      selection: sels.map((s) => s.rotulo ?? `${s.mercado}: ${s.opcao}`).join(' + '),
      baseOdds: base > 1 ? base : undefined,
      odds,
      boostPct: base > 1 ? pct(base, odds) : b.percentual,
      maxStake: b.apostaMax ?? undefined,
      currency: 'BRL',
      betsUsed: b.apostas ?? undefined,
      coverable: false,
      url: b.fi ? eventUrl(siteUrl, b.fi) : siteUrl,
      updatedAt: now,
    });
  }
  for (const s of superodds) {
    const odds = Number(s.oddSuper);
    const base = Number(s.oddNormal);
    const ends = parseTime(s.fecha ?? s.fim);
    const sels = s.selecoes ?? [];
    if (!(odds > 1) || !sels.length || (ends && ends <= now)) continue;
    const f = byId.get(String(sels[0].fi ?? ''));
    const start = parseTime(f?.startTime);
    if (f?.live || (start && start <= now)) continue;
    const game = f ? (otGame(f.sportId, f.sportName) ?? undefined) : undefined;
    const single = sels.length === 1;
    const id = `oddsturbo:super:${s.id}`;
    const listing: PromoListing = {
      id,
      book: 'oddsturbo',
      kind: single && base > 1 ? 'boost' : 'special',
      game,
      sport: game ? SPORT_LABEL[game] : undefined,
      eventName: f ? `${f.home} vs ${f.away}` : (s.publico?.join(' · ') ?? 'Super Odd'),
      league: f ? leagueOf(f) : undefined,
      startTime: start,
      endsAt: ends ?? start,
      market: single ? (sels[0].mercado ?? 'Super Odd') : `Super Odd (${sels.length} seleções)`,
      selection: sels.map((x) => x.rotulo ?? x.opcao ?? '').join(' + '),
      baseOdds: base > 1 ? base : undefined,
      odds,
      boostPct: base > 1 ? pct(base, odds) : undefined,
      maxStake: s.apostaMax ?? undefined,
      currency: 'BRL',
      coverable: false,
      url: f ? eventUrl(siteUrl, f.id) : siteUrl,
      updatedAt: now,
    };
    res.listings.push(listing);
    // Cobrível: uma seleção do vencedor do jogo, com o mercado completo na lista.
    if (!single || !f || !game || !(base > 1) || !(odds > base)) continue;
    const market = outs(f.main);
    const sel = sels[0];
    // Fora do resultado final: cobrível se o mercado existe nas outras casas (o motor procura).
    const other = otSelectionSpec(sel, f, game);
    if (other) {
      const [selA, selB] = selectionLabels(other.spec, f.home, f.away, game);
      const label = other.side === 'D' ? 'Empate (1º tempo)' : other.side === 'A' ? selA : selB;
      res.offers.push({
        id,
        book: 'oddsturbo',
        promoId: String(s.id),
        name: `Super Odd OddsTurbo: ${listing.selection}`,
        kind: 'fixed',
        value: odds,
        maxStake: s.apostaMax ?? undefined,
        currency: 'BRL',
        endsAt: ends ?? start,
        claimed: false,
        game,
        fixtureId: f.id,
        eventName: listing.league ? `${f.home} vs ${f.away} - ${listing.league}` : `${f.home} vs ${f.away}`,
        league: listing.league,
        home: f.home,
        away: f.away,
        startTime: start,
        url: listing.url,
        market: { id: `${f.id}:${marketKey(other.spec)}`, templateExtId: '', name: sel.mercado ?? 'Super Odd' },
        outcomes: [{ id: String(sel.id ?? id), extId: '1', name: label, odds: base, active: true, role: 'other' }],
        boostedOutcomeId: String(sel.id ?? id),
        spec: other.spec,
        side: other.side,
        baseOdds: base,
        boostedOdds: odds,
        updatedAt: now,
      });
      listing.coverable = true;
      continue;
    }
    // Pelo id; pelo nome só se a seleção for do próprio mercado principal (o mesmo time aparece em
    // "Para Ganhar de Zero", "Vencedor do 1º Tempo" etc., que não são o resultado final).
    const mainName = (f.main?.name ?? f.main?.nome ?? '').trim().toLowerCase();
    const sameMarket = !!mainName && (sel.mercado ?? '').trim().toLowerCase() === mainName;
    const boosted = market.find((o) => o.id === sel.id) ?? (sameMarket ? market.find((o) => nameOf(o) === (sel.opcao ?? '').trim()) : undefined);
    if (!boosted || !(market.length === 2 || market.length === 3) || market.some((o) => !oddOf(o))) continue;
    const isDraw = (o: OtOutcome) => /^empate$|^draw$/i.test(nameOf(o));
    const role = (o: OtOutcome, i: number): 'home' | 'away' | 'draw' => (market.length === 3 && isDraw(o) ? 'draw' : i === 0 ? 'home' : 'away');
    if (market.length === 3 && !market.some(isDraw)) continue;
    res.offers.push({
      id,
      book: 'oddsturbo',
      promoId: String(s.id),
      name: `Super Odd OddsTurbo: ${listing.selection}`,
      kind: 'fixed',
      value: odds,
      maxStake: s.apostaMax ?? undefined,
      currency: 'BRL',
      endsAt: ends ?? start,
      claimed: false,
      game,
      fixtureId: f.id,
      eventName: listing.league ? `${f.home} vs ${f.away} - ${listing.league}` : `${f.home} vs ${f.away}`,
      league: listing.league,
      home: f.home,
      away: f.away,
      startTime: start,
      url: listing.url,
      market: { id: `${f.id}:main`, templateExtId: market.length === 3 ? '1' : '186', name: f.main?.name ?? f.main?.nome ?? 'Vencedor' },
      outcomes: market.map((o, i) => ({
        id: o.id,
        extId: String(i + 1),
        name: role(o, i) === 'draw' ? 'Empate' : nameOf(o),
        // A odd normal da seleção é a da Super Odd (a lista pode já mostrar a turbinada).
        odds: o === boosted ? base : oddOf(o)!,
        active: true,
        role: role(o, i),
      })),
      boostedOutcomeId: boosted.id,
      baseOdds: base,
      boostedOdds: odds,
      updatedAt: now,
    });
    listing.coverable = true;
  }
  return res;
}

export interface OddsTurboOptions {
  apiBase: string;
  siteUrl: string;
  prematchIntervalMs: number;
  liveIntervalMs: number;
  promosIntervalMs: number;
  gapMs: number;
  /** Buscar turbinadas e Super Odds */
  promos: boolean;
}

type Feed = 'prematch' | 'live';

/** Odds para o motor de sure (store) e, com `promos`, eventos `offers`/`listings`. */
export class OddsTurboSource extends EventEmitter implements Source {
  readonly name = 'oddsturbo';
  private readonly log = createLogger('oddsturbo');
  private readonly net = new NetStats();
  /** Conexões reaproveitadas, gzip e pedido condicional: listas sem mudança voltam em 304, sem corpo. */
  private readonly http: JsonClient;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private readonly keys: Record<Feed, Set<string>> = { prematch: new Set(), live: new Set() };
  private readonly published = new Map<string, string>();
  private next = { prematch: 0, live: 0, promos: 0 };
  private counts = { prematch: 0, live: 0, promos: 0 };
  private fixtures: OtFixture[] = [];

  constructor(
    private readonly store: OddsStore,
    private readonly opts: OddsTurboOptions,
  ) {
    super();
    this.http = new JsonClient({
      base: opts.apiBase,
      headers: { 'user-agent': 'hero-sures/1.0' },
      timeoutMs: 30_000,
      net: this.net,
      // As páginas do pré-jogo (`depois=`) e os detalhes das partidas mudam de URL: guarda mais.
      maxCached: 256,
    });
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.http.close();
  }

  status(): SourceStatus {
    return {
      book: 'oddsturbo',
      state: this.state,
      quotes: this.store.count('oddsturbo'),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.http.latencyMs ?? undefined,
      ...this.net.fields(),
    };
  }

  private get<T>(path: string): Promise<T> {
    return this.http.get<T>(path);
  }

  private async tick(now: number): Promise<boolean> {
    if (now >= this.next.live) {
      this.next.live = now + this.opts.liveIntervalMs;
      const list = otLive(await this.get('/api/aovivo'));
      this.prune('live', this.apply(list, 'live'));
      this.counts.live = list.length;
      return true;
    }
    if (now >= this.next.prematch) {
      this.next.prematch = now + this.opts.prematchIntervalMs;
      const list = otPrematch(await this.get('/api/esportes?sport_id=all&date=all&limit=1000')).filter((f) => !f.live);
      this.fixtures = list;
      this.prune('prematch', this.apply(list, 'prematch'));
      this.counts.prematch = list.length;
      return true;
    }
    if (this.opts.promos && now >= this.next.promos && this.fixtures.length) {
      this.next.promos = now + this.opts.promosIntervalMs;
      const b = await this.get<{ boosts?: OtBoost[] }>('/api/esportes/boosts');
      await sleep(this.opts.gapMs);
      const s = await this.get<{ superodds?: OtSuperOdd[] }>('/api/esportes/superodds');
      const r = parseOtPromos(b.boosts ?? [], s.superodds ?? [], this.fixtures, this.opts.siteUrl);
      this.counts.promos = r.listings.length;
      this.emit('offers', r.offers);
      this.emit('listings', r.listings);
      return true;
    }
    return false;
  }

  private async loop(): Promise<void> {
    let fails = 0;
    while (!this.stopped) {
      let wait = this.opts.gapMs;
      try {
        const worked = await this.tick(Date.now());
        if (!worked) wait = Math.max(this.opts.gapMs, Math.min(this.next.live, this.next.prematch, this.opts.promos ? this.next.promos : Infinity) - Date.now());
        fails = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        const c = this.counts;
        this.detail = `${c.prematch} pré-jogo · ${c.live} ao vivo${this.opts.promos ? ` · ${c.promos} turbinadas/Super Odds` : ''}`;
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

  private apply(list: OtFixture[], feed: Feed): Set<string> {
    const keys = new Set<string>();
    const now = Date.now();
    for (const f of list) {
      const game = otGame(f.sportId, f.sportName);
      if (!game || !f.home || !f.away) continue;
      const start = parseTime(f.startTime);
      const eventKey = `oddsturbo:${f.id}`;
      const league = leagueOf(f);
      for (const o of otMarkets(f, game)) {
        const fields = derivedQuoteFields(eventKey, o.spec, f.home, f.away, game);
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
          book: 'oddsturbo',
          marketId: f.id,
          game,
          league,
          eventName: league ? `${f.home} vs ${f.away} - ${league}` : `${f.home} vs ${f.away}`,
          teamA: f.home,
          teamB: f.away,
          startTime: start,
          oddsA: o.a,
          oddsB: o.b,
          url: eventUrl(this.opts.siteUrl, f.id),
          updatedAt: now,
          ttlMs: feed === 'prematch' ? this.opts.prematchIntervalMs * 2 + 120_000 : undefined,
        };
        if (o.draw !== undefined) q.oddsDraw = o.draw;
        this.store.upsert(q);
      }
    }
    return keys;
  }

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
