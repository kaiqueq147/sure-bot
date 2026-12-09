import { EventEmitter } from 'node:events';
import { createLogger, sleep } from '../core/logger.js';
import type { Game, PromoListing, Source, SourceStatus } from '../types.js';
import { cdpUp, connectBrowser, pageFor, type Browser, type CdpBrowserOptions, type Page } from './cdpBrowser.js';
import { BROWSER_UA } from './httpError.js';
import { NetStats } from './netStats.js';
import type { BoostOffer } from './stakeBoosts.js';

/**
 * fut365.io: plataforma própria (Next.js), atrás do Cloudflare. As consultas saem da aba da fut365
 * no navegador compartilhado; se o Cloudflare pedir a verificação ("Um momento…"), a fonte avisa e
 * espera alguém passar por ela na janela do navegador (o bot não tenta burlar).
 *
 * As Super Odds ("Impulso de aposta") vêm na página inicial, no payload do React (`"boosts":[...]`):
 *  - `builder:<id>`: combinada turbinada ("Criar aposta" do mesmo jogo ou múltipla), com
 *    `builder.odds` (turbinada), `builder.was` (normal) e `builder.maxStakeCents` (aposta máxima);
 *  - `custom:<evento>[:new]`: uma seleção turbinada (`picks[0].before` -> `selection.odds`); `:new`
 *    é oferta para jogador novo. Essas não informam aposta máxima.
 * Para as `custom` de vencedor, o mercado completo vem de `/api/esportes/eventos?lista=favoritos`
 * e a oferta entra no motor de sure.
 */

export interface Fut365Selection {
  id: string;
  eventId: string;
  marketId?: string;
  sport?: string;
  title?: string;
  odds: number;
}
export interface Fut365Boost {
  id: string;
  eventId: string;
  sport?: string;
  league?: { name?: string } | null;
  home?: { name?: string } | null;
  away?: { name?: string } | null;
  startsAt?: string;
  bets?: number | null;
  picks: Array<{ market?: string; pick?: string; before?: number; match?: string; selection?: Fut365Selection }>;
  builder?: { id: string; odds: number; was?: number; maxStakeCents?: number } | null;
  games?: number;
}
export interface Fut365Event {
  id: string;
  sport?: string;
  league?: { name?: string } | null;
  home?: { name?: string } | null;
  away?: { name?: string } | null;
  startsAt?: string;
  markets?: Array<{ id: string; kind?: string; name?: string; outcomes?: Array<{ id: string; key?: string; label?: string; pick?: string; odds: number }> }>;
}

/** Esporte da fut365 -> modalidade do painel */
const FUT365_GAMES: Record<string, Game> = {
  football: 'soccer',
  basketball: 'basketball',
  tennis: 'tennis',
  mma: 'mma',
  boxing: 'boxing',
  'american-football': 'american_football',
  baseball: 'baseball',
  'counter-strike': 'cs2',
  'league-of-legends': 'lol',
  dota2: 'dota2',
  valorant: 'valorant',
};
const SPORT_NAMES: Record<string, string> = { football: 'Futebol', basketball: 'Basquete', tennis: 'Tênis', mma: 'MMA', boxing: 'Boxe', 'american-football': 'Futebol Americano' };

const parseTime = (s?: string) => {
  const t = Date.parse(s ?? '');
  return Number.isFinite(t) ? t : undefined;
};
const pct = (base: number, boosted: number) => Math.round((boosted / base - 1) * 10_000) / 100;

/** Texto do payload do React (as chamadas `self.__next_f.push([1,"..."])` da página). */
export function nextPayload(html: string): string {
  let raw = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      raw += JSON.parse(m[1]) as string;
    } catch {
      /* pedaço truncado */
    }
  }
  return raw;
}

/** Lista `"boosts":[...]` da página inicial (a primeira que aparecer). */
export function extractBoosts(html: string): Fut365Boost[] {
  const raw = nextPayload(html);
  const i = raw.indexOf('"boosts":[');
  if (i < 0) return [];
  let depth = 0;
  let inStr = false;
  for (let j = i + 9; j < raw.length; j++) {
    const c = raw[j];
    if (inStr) {
      if (c === '\\') j++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(i + 9, j + 1)) as Fut365Boost[];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

/** A página é a verificação do Cloudflare, não o site. */
export const isChallenge = (html: string) => /<title>\s*Um momento|challenges\.cloudflare\.com|cf-chl-/i.test(html) && !html.includes('__next_f');

const eventUrl = (siteUrl: string, eventId: string) => `${siteUrl}/esportes?jogo=${eventId}`;

/** Super Odds da página inicial -> itens da aba Promoções. */
export function parseFut365Boosts(boosts: Fut365Boost[], siteUrl: string, now = Date.now()): PromoListing[] {
  const out: PromoListing[] = [];
  for (const b of boosts) {
    const start = parseTime(b.startsAt);
    if (start && start <= now) continue;
    const eventName = `${b.home?.name ?? ''} vs ${b.away?.name ?? ''}`;
    const base = {
      book: 'fut365' as const,
      game: b.sport ? FUT365_GAMES[b.sport] : undefined,
      sport: b.sport ? SPORT_NAMES[b.sport] : undefined,
      eventName,
      league: b.league?.name,
      startTime: start,
      endsAt: start,
      currency: 'BRL',
      url: eventUrl(siteUrl, b.eventId),
      updatedAt: now,
    };
    if (b.builder) {
      const odds = Number(b.builder.odds);
      const was = Number(b.builder.was);
      if (!(odds > 1)) continue;
      const multi = (b.games ?? 1) > 1;
      out.push({
        ...base,
        id: `fut365:${b.id}`,
        kind: 'special',
        // Múltipla de vários jogos: o "jogo" do card é só o primeiro.
        eventName: multi ? [...new Set(b.picks.map((p) => p.match).filter(Boolean))].join(' + ') || eventName : eventName,
        market: multi ? `Múltipla (${b.picks.length} seleções)` : `Criar aposta (${b.picks.length} seleções)`,
        selection: b.picks.map((p) => p.selection?.title ?? `${p.market}: ${p.pick}`).join(' + '),
        baseOdds: was > 1 ? was : undefined,
        odds,
        boostPct: was > 1 ? pct(was, odds) : undefined,
        maxStake: b.builder.maxStakeCents ? b.builder.maxStakeCents / 100 : undefined,
        coverable: false,
      });
      continue;
    }
    if (b.picks.length !== 1) continue;
    const p = b.picks[0];
    const odds = Number(p.selection?.odds);
    const before = Number(p.before);
    if (!p.selection || !(odds > 1) || !(before > 1) || odds <= before) continue;
    const title = p.selection.title ?? `${p.market}: ${p.pick}`;
    const [market, ...rest] = title.split(': ');
    out.push({
      ...base,
      id: `fut365:${b.id}:${p.selection.id}`,
      kind: 'boost',
      market: rest.length ? market : (p.market ?? ''),
      selection: rest.length ? rest.join(': ') : title,
      baseOdds: before,
      odds,
      boostPct: pct(before, odds),
      welcome: b.id.endsWith(':new'),
      betsUsed: b.bets ?? undefined,
      coverable: false,
    });
  }
  return out;
}

/**
 * Super Odd de uma seleção no mercado de vencedor -> oferta para o motor de sure (o resto do
 * mercado vem do evento). Marca o item da lista como cobrível.
 */
export function fut365Offers(boosts: Fut365Boost[], events: Fut365Event[], listings: PromoListing[], siteUrl: string, now = Date.now()): BoostOffer[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const offers: BoostOffer[] = [];
  for (const b of boosts) {
    if (b.builder || b.picks.length !== 1) continue;
    const sel = b.picks[0].selection;
    const pick = b.picks[0].pick;
    const before = Number(b.picks[0].before);
    const e = byId.get(b.eventId);
    const game = b.sport ? FUT365_GAMES[b.sport] : undefined;
    if (!sel || !e || !game) continue;
    const m = e.markets?.find((x) => x.id === sel.marketId && x.kind === 'winner');
    const outs = m?.outcomes ?? [];
    if (!m || !(outs.length === 2 || outs.length === 3)) continue;
    // A seleção turbinada tem id próprio: o lado dela no mercado normal sai do rótulo ("1", "X",
    // "2") ou do nome do time no título ("Vencedor: Boston Celtics").
    const boostedOut =
      outs.find((o) => o.id === sel.id) ??
      outs.find((o) => pick != null && o.label === pick) ??
      outs.find((o) => !!o.pick && !!sel.title && sel.title.endsWith(`: ${o.pick}`));
    if (!boostedOut) continue;
    if (!outs.every((o) => o.odds > 1)) continue;
    const home = e.home?.name ?? b.home?.name;
    const away = e.away?.name ?? b.away?.name;
    if (!home || !away || !(sel.odds > before) || !(before > 1)) continue;
    const start = parseTime(e.startsAt ?? b.startsAt);
    if (start && start <= now) continue;
    const role = (k?: string) => (k === 'home' ? 'home' : k === 'away' ? 'away' : k === 'draw' ? 'draw' : 'other') as 'home' | 'away' | 'draw' | 'other';
    if (outs.some((o) => role(o.key) === 'other')) continue;
    const id = `fut365:${b.id}:${sel.id}`;
    const league = e.league?.name ?? b.league?.name;
    offers.push({
      id,
      book: 'fut365',
      promoId: b.id,
      name: `Super Odd fut365: ${sel.title ?? ''}`,
      kind: 'fixed',
      value: sel.odds,
      currency: 'BRL',
      endsAt: start,
      claimed: false,
      welcome: b.id.endsWith(':new'),
      betsUsed: b.bets ?? undefined,
      game,
      fixtureId: e.id,
      eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
      league,
      home,
      away,
      startTime: start,
      url: eventUrl(siteUrl, e.id),
      market: { id: m.id, templateExtId: outs.length === 3 ? '1' : '186', name: m.name ?? 'Vencedor' },
      outcomes: outs.map((o, i) => ({
        id: o === boostedOut ? sel.id : o.id,
        extId: String(i + 1),
        name: role(o.key) === 'draw' ? 'Empate' : (o.pick ?? ''),
        // A lista pode já trazer a odd turbinada na seleção da promoção: a normal é a `before`.
        odds: o === boostedOut ? before : o.odds,
        active: true,
        role: role(o.key),
      })),
      boostedOutcomeId: sel.id,
      baseOdds: before,
      boostedOdds: sel.odds,
      updatedAt: now,
    });
    const l = listings.find((x) => x.id === id);
    if (l) l.coverable = true;
  }
  return offers;
}

export interface Fut365Options extends CdpBrowserOptions {
  siteUrl: string;
  intervalMs: number;
  /**
   * browser = pela aba no navegador do bot; direct = do próprio servidor, sem navegador. A página
   * inicial (com as Super Odds) responde direto; a API de eventos pode recusar o IP, e aí as Super
   * Odds só vão para a lista (sem montar sure).
   */
  transport?: 'browser' | 'direct';
}

class ChallengeError extends Error {}

/** Eventos: `offers` (BoostOffer[]) e `listings` (PromoListing[]). */
export class Fut365BoostSource extends EventEmitter implements Source {
  readonly name = 'fut365';
  private stopped = true;
  private browser?: Browser;
  private page?: Page;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private listings: PromoListing[] = [];
  /** Status da API de eventos quando ela recusa (as Super Odds ficam só na lista) */
  private eventsBlocked?: number;
  private readonly net = new NetStats();
  private readonly log = createLogger('fut365');

  constructor(private readonly opts: Fut365Options) {
    super();
  }

  status(): SourceStatus {
    return { book: 'fut365', state: this.state, quotes: this.listings.length, lastMessageAt: this.lastOkAt, detail: this.detail, ...this.net.fields() };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    try {
      await this.browser?.close();
    } catch {
      /* já desconectado */
    }
    this.browser = undefined;
    this.page = undefined;
  }

  private async connect(): Promise<void> {
    this.browser = await connectBrowser(this.opts, (err) => this.log.warn(`não abriu o navegador (${this.opts.browserPath})`, err));
    this.browser.on('disconnected', () => {
      this.browser = undefined;
      this.page = undefined;
    });
    this.page = await pageFor(this.browser, /fut365\.io/, `${this.opts.siteUrl}/`);
    await sleep(5_000);
  }

  private get direct(): boolean {
    return this.opts.transport === 'direct';
  }

  /** GET pela própria aba (mesma origem e cookies) ou, no modo direto, do próprio servidor. */
  private async get(path: string): Promise<{ status: number; text: string }> {
    if (this.direct) {
      try {
        const res = await fetch(new URL(path, this.opts.siteUrl), {
          headers: { 'user-agent': BROWSER_UA, accept: path.startsWith('/api/') ? 'application/json' : 'text/html', 'cache-control': 'no-cache' },
          signal: AbortSignal.timeout(30_000),
        });
        this.net.record(res.status);
        return { status: res.status, text: await res.text() };
      } catch (e) {
        return { status: 0, text: String(e) };
      }
    }
    return (await this.page.evaluate(async (u: string) => {
      try {
        const res = await fetch(u, { headers: { 'cache-control': 'no-cache' } });
        return { status: res.status, text: await res.text() };
      } catch (e) {
        return { status: 0, text: String(e) };
      }
    }, path)) as { status: number; text: string };
  }

  private async scan(): Promise<void> {
    const home = await this.get('/');
    if (isChallenge(home.text) || home.status === 403) throw new ChallengeError('Cloudflare pediu verificação');
    if (home.status !== 200) throw new Error(`página inicial: HTTP ${home.status}`);
    const boosts = extractBoosts(home.text);
    const now = Date.now();
    const listings = parseFut365Boosts(boosts, this.opts.siteUrl, now);
    // Mercado completo dos jogos com Super Odd de uma seleção (para cobrir o vencedor).
    const ids = [...new Set(boosts.filter((b) => !b.builder && b.picks.length === 1).map((b) => b.eventId))].slice(0, 100);
    let events: Fut365Event[] = [];
    this.eventsBlocked = undefined;
    if (ids.length) {
      await sleep(500);
      const r = await this.get(`/api/esportes/eventos?lista=favoritos&ids=${ids.join(',')}`);
      if (r.status === 200) events = (JSON.parse(r.text) as { events?: Fut365Event[] }).events ?? [];
      else {
        this.eventsBlocked = r.status;
        if (!this.direct) this.log.warn(`eventos das Super Odds: HTTP ${r.status}`);
      }
    }
    const offers = fut365Offers(boosts, events, listings, this.opts.siteUrl, now);
    this.listings = listings;
    this.emit('offers', offers);
    this.emit('listings', listings);
    const builders = listings.filter((l) => l.kind === 'special').length;
    this.detail = `${listings.length} Super Odds (${builders} combinadas com aposta máx., ${offers.length} em mercado principal)`;
    if (this.eventsBlocked) this.detail += ` · API de eventos recusa o IP deste servidor (HTTP ${this.eventsBlocked}): sem montar sure até a casa liberar`;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        if (!this.direct && (!this.browser || !this.page || this.page.isClosed())) await this.connect();
        await this.scan();
        failures = 0;
        this.lastOkAt = Date.now();
        this.state = 'connected';
        await sleep(Math.max(5_000, this.opts.intervalMs - (Date.now() - startedAt)));
      } catch (err) {
        failures++;
        const challenge = err instanceof ChallengeError;
        this.state = challenge || failures >= 2 ? 'error' : 'degraded';
        this.detail = challenge
          ? this.direct
            ? 'o Cloudflare da casa recusa o IP deste servidor; peça a liberação do IP para usar sem navegador'
            : 'Cloudflare pediu verificação: passe por ela na aba da fut365 no Edge do bot'
          : (err as Error).message;
        if (this.direct) {
          await sleep(challenge ? 30 * 60_000 : Math.min(10 * 60_000, 15_000 * 2 ** Math.min(failures - 1, 5)));
          continue;
        }
        if (failures === 1 || failures % 10 === 0) this.log.warn(`falhou (${failures}x)`, err);
        if (challenge) await this.page?.goto(`${this.opts.siteUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
        if (!challenge && this.browser && !(await cdpUp(this.opts.cdpPort))) this.browser = undefined;
        await sleep(challenge ? 60_000 : Math.min(10 * 60_000, 15_000 * 2 ** Math.min(failures - 1, 5)));
      }
    }
  }
}
