import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createLogger, sleep } from '../core/logger.js';
import { cdpUp, connectBrowser, pageFor, type Browser, type CdpBrowserOptions, type Page } from './cdpBrowser.js';
import type { BookId, Game, PromoListing, Source, SourceStatus } from '../types.js';
import { BETBY_SPORT_IDS, BETBY_TRADITIONAL_SPORT_IDS } from './betby.js';
import type { HttpClient } from './impit.js';

const gameOfSport = (sport?: string): Game | undefined =>
  sport ? BETBY_SPORT_IDS[sport] ?? BETBY_TRADITIONAL_SPORT_IDS[sport] : undefined;
const floor2 = (x: number) => Math.floor(x * 100 + 1e-6) / 100;

const MARKET_NAMES: Record<string, string> = {
  '1': '1X2', '186': 'Vencedor', '219': 'Vencedor', '251': 'Vencedor',
  '11': 'Empate anula', '29': 'Ambas marcam', '18': 'Total', '225': 'Total', '189': 'Total', '258': 'Total',
  '16': 'Handicap', '223': 'Handicap', '187': 'Handicap', '256': 'Handicap',
};
const marketName = (id: string) => MARKET_NAMES[id] ?? `Mercado ${id}`;

/** Rótulo da seleção pelos ids padrão (1/4 casa, 2 empate, 3/5 fora, 12 mais, 13 menos, 1714/1715 hcp). */
function outcomeLabel(marketId: string, outcomeId: string, home: string, away: string): string {
  if (outcomeId === '1' || outcomeId === '4' || outcomeId === '1714') return home;
  if (outcomeId === '3' || outcomeId === '5' || outcomeId === '1715') return away;
  if (outcomeId === '2') return 'Empate';
  if (outcomeId === '12') return 'Mais';
  if (outcomeId === '13') return 'Menos';
  return `${marketName(marketId)} ${outcomeId}`;
}

/**
 * Odds aumentadas de uma casa Betby (Bingo em Casa) lidas da aba logada no navegador do bot.
 *
 * A casa só mostra o sportsbook (e as aumentadas) com a conta logada, e o feed público da Betby não
 * traz as aumentadas. Então a fonte abre a página do sportsbook na aba do bot e lê as respostas JSON
 * que o próprio widget recebe (nenhum pedido extra à API e nenhum login automático: quem entra na
 * conta é o usuário, na aba).
 *
 * O formato da resposta das aumentadas ainda não foi visto com a conta logada: o leitor
 * (`findBoostedPrices`) é genérico, procura pares "odd aumentada / odd original" em qualquer JSON
 * do widget, e as respostas candidatas ficam salvas em `samplesDir` para ajustar o leitor depois.
 */

/** Campo da odd aumentada (`boosted_odds`, `boostedPrice`, `new_k`, `enhanced_odds`...). */
const BOOSTED_KEY = /^(boost(ed)?|new|enhanced|super|promo)[_-]?(odds?|price|k|coef(ficient)?|value)$/i;
/** Campo da odd normal (`old_odds`, `originalPrice`, `base_k`, `prev_odds`...). */
const BASE_KEY = /^(old|original|base|prev(ious)?|regular|initial|default|normal)[_-]?(odds?|price|k|coef(ficient)?|value)$/i;
const EVENT_NAME_KEY = /^(event|match|fixture)[_-]?(name|title)$|^(title)$/i;
const SELECTION_KEY = /^(outcome|selection|runner|odd)[_-]?(name|title)$|^(name|label)$/i;
const MARKET_KEY = /^(market)[_-]?(name|title)$/i;
const START_KEY = /^(scheduled|start(s)?[_-]?(at|time)?|kick[_-]?off|begin)$/i;
/** URLs do widget que podem trazer aumentadas: guardadas como amostra para ajustar o leitor. */
const CANDIDATE = /boost|promo|enhanc|super|special|bonus|featured|price[_-]?up/i;

export interface BoostedPrice {
  /** Caminho no JSON (identifica a seleção entre varreduras) */
  path: string;
  eventName?: string;
  market?: string;
  selection?: string;
  startTime?: number;
  odds: number;
  baseOdds?: number;
}

const toOdds = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 1 && n < 10_000 ? n : undefined;
};

const toTime = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
};

/** Primeiro texto de um campo que casa com `re`, no próprio objeto. */
function textOf(obj: Record<string, unknown>, re: RegExp): string | undefined {
  for (const [k, v] of Object.entries(obj)) if (re.test(k) && typeof v === 'string' && v.trim()) return v.trim();
  return undefined;
}

/** Nome do jogo pelos competidores (`competitors: [{name}]` ou `home`/`away`). */
function competitorsOf(obj: Record<string, unknown>): string | undefined {
  const list = obj.competitors ?? obj.teams ?? obj.participants;
  if (Array.isArray(list)) {
    const names = list.map((c) => (c && typeof c === 'object' ? (c as Record<string, unknown>).name : c)).filter((n): n is string => typeof n === 'string');
    if (names.length >= 2) return names.join(' vs ');
  }
  const home = obj.home ?? obj.home_team ?? obj.homeTeam;
  const away = obj.away ?? obj.away_team ?? obj.awayTeam;
  const nameOf = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' ? (x as Record<string, unknown>).name : undefined);
  const h = nameOf(home);
  const a = nameOf(away);
  return typeof h === 'string' && typeof a === 'string' ? `${h} vs ${a}` : undefined;
}

/**
 * Procura, em qualquer JSON, objetos com odd aumentada e odd original; jogo, mercado e seleção vêm
 * do próprio objeto ou do ancestral mais próximo que tiver o campo.
 */
export function findBoostedPrices(json: unknown): BoostedPrice[] {
  const out: BoostedPrice[] = [];
  const seen = new WeakSet<object>();
  type Ctx = { eventName?: string; market?: string; startTime?: number };
  const walk = (node: unknown, p: string, ctx: Ctx, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 30 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, `${p}[${i}]`, ctx, depth + 1));
      return;
    }
    const obj = node as Record<string, unknown>;
    // O jogo costuma vir num objeto irmão (`event: {...}`, `match`, `fixture`) ao lado das seleções.
    const evRaw = obj.event ?? obj.match ?? obj.fixture;
    const ev = evRaw && typeof evRaw === 'object' && !Array.isArray(evRaw) ? (evRaw as Record<string, unknown>) : undefined;
    const startOf = (o: Record<string, unknown>) => Object.entries(o).map(([k, v]) => (START_KEY.test(k) ? toTime(v) : undefined)).find((t) => t !== undefined);
    const here: Ctx = {
      eventName: textOf(obj, EVENT_NAME_KEY) ?? competitorsOf(obj) ?? (ev && (competitorsOf(ev) ?? textOf(ev, /^(name|title)$/i))) ?? ctx.eventName,
      market: textOf(obj, MARKET_KEY) ?? ctx.market,
      startTime: startOf(obj) ?? (ev && startOf(ev)) ?? ctx.startTime,
    };
    let boosted: number | undefined;
    let base: number | undefined;
    for (const [k, v] of Object.entries(obj)) {
      if (boosted === undefined && BOOSTED_KEY.test(k)) boosted = toOdds(v);
      else if (base === undefined && BASE_KEY.test(k)) base = toOdds(v);
    }
    // Aumentada de verdade: maior que a original (ou sem original informada, mas com campo explícito).
    if (boosted !== undefined && (base === undefined || boosted > base)) {
      out.push({
        path: p,
        eventName: here.eventName,
        market: here.market,
        selection: textOf(obj, SELECTION_KEY),
        startTime: here.startTime,
        odds: boosted,
        baseOdds: base,
      });
    }
    for (const [k, v] of Object.entries(obj)) if (v && typeof v === 'object') walk(v, `${p}.${k}`, here, depth + 1);
  };
  walk(json, '$', {}, 0);
  return out;
}

/** Listagem da aba de promoções. Sem o mercado completo, ainda não entra no motor de sure (`coverable: false`). */
export function betbyBoostListings(book: BookId, source: string, prices: BoostedPrice[], url: string, now = Date.now()): PromoListing[] {
  const out: PromoListing[] = [];
  const ids = new Set<string>();
  for (const b of prices) {
    if (!b.eventName || (b.startTime && b.startTime < now - 3 * 3600_000)) continue;
    const id = `${book}:boost:${createHash('sha1').update(`${source}|${b.eventName}|${b.market ?? ''}|${b.selection ?? b.path}`).digest('base64url').slice(0, 16)}`;
    if (ids.has(id)) continue;
    ids.add(id);
    out.push({
      id,
      book,
      kind: b.baseOdds ? 'boost' : 'special',
      eventName: b.eventName,
      startTime: b.startTime,
      market: b.market ?? 'Odd aumentada',
      selection: b.selection ?? '—',
      baseOdds: b.baseOdds,
      odds: b.odds,
      boostPct: b.baseOdds ? (b.odds / b.baseOdds - 1) * 100 : undefined,
      currency: 'BRL',
      coverable: false,
      url,
      updatedAt: now,
    });
  }
  return out;
}

/**
 * Sem login, a casa tira o visitante do sportsbook (volta para a home com o modal "Entrar"):
 * página de login, saída da rota do sportsbook ou campo de senha visível = falta login.
 */
export const isLoginPage = (url: string, sportsPath: string, passwordVisible: boolean) =>
  /\/(login|entrar|signin|sign-in)\b/i.test(url) || !new URL(url).pathname.startsWith(sportsPath) || passwordVisible;

/** Campo de senha visível na página (modal de login aberto). */
async function passwordVisible(page: Page): Promise<boolean> {
  // Expressão em texto: roda no navegador (o projeto não compila com os tipos do DOM).
  return page.evaluate("[...document.querySelectorAll('input[type=password]')].some((e) => e.offsetParent !== null)").catch(() => false);
}

export interface BetbyBoostOptions extends CdpBrowserOptions {
  book: BookId;
  siteUrl: string;
  sportsPath: string;
  intervalMs: number;
  /** Onde guardar as respostas candidatas do widget (para ajustar o leitor) */
  samplesDir: string;
  /** Modo HTTP: base da API Betby, marca, idioma e URL da lista pública de banners */
  apiBase?: string;
  brandId?: string;
  lang?: string;
  bannersUrl?: string;
  /** Cliente HTTP com fingerprint (impit); sem ele, lê a aba logada */
  http?: HttpClient;
}

const MAX_SAMPLES = 30;
/** Tempo com a página aberta escutando o widget a cada varredura */
const LISTEN_MS = 20_000;

class LoginError extends Error {}
class KasadaBlockedError extends Error {}

/** Aba da casa mesmo depois da troca de domínio (bingoemcasa17.com, bingoemcasa18.com...). */
export function siteHost(siteUrl: string): RegExp {
  const name = new URL(siteUrl).hostname.replace(/^www\./, '').split('.')[0].replace(/\d+$/, '');
  return new RegExp(`(^|[/.])${name.replace(/[^a-z0-9-]/gi, '')}\\d*\\.`, 'i');
}

/** Eventos: `offers` (BoostOffer[], vazio por enquanto) e `listings` (PromoListing[]). */
export class BetbyBoostSource extends EventEmitter implements Source {
  readonly name: string;
  private stopped = true;
  private browser?: Browser;
  private page?: Page;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private listings: PromoListing[] = [];
  /** Esperando o login: a aba não é recarregada (não atrapalha quem está digitando a senha). */
  private waitingLogin = false;
  private readonly log;

  constructor(private readonly opts: BetbyBoostOptions) {
    super();
    this.name = `${opts.book}_boost`;
    this.log = createLogger(this.name);
  }

  status(): SourceStatus {
    return { book: `${this.opts.book}_boost` as SourceStatus['book'], state: this.state, quotes: this.listings.length, lastMessageAt: this.lastOkAt, detail: this.detail };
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

  private get sportsUrl(): string {
    return `${this.opts.siteUrl}${this.opts.sportsPath}`;
  }

  private async connect(): Promise<void> {
    this.browser = await connectBrowser(this.opts, (err) => this.log.warn(`não abriu o navegador (${this.opts.browserPath})`, err));
    this.browser.on('disconnected', () => {
      this.browser = undefined;
      this.page = undefined;
    });
    this.page = await pageFor(this.browser, siteHost(this.opts.siteUrl), this.sportsUrl);
  }

  /** GET com nova tentativa: a API da Betby recusa rajadas com 403. */
  private async getJson<T>(url: string): Promise<T> {
    const origin = new URL(this.opts.siteUrl).origin;
    for (let i = 0; i < 5; i++) {
      const r = await this.opts.http!.get(url, { origin, referer: `${this.opts.siteUrl}/` });
      if (r.status === 200) return JSON.parse(r.text) as T;
      if (r.status !== 403 && r.status !== 429 && r.status !== 0) throw new Error(`HTTP ${r.status}`);
      await sleep(1_500 * (i + 1));
    }
    throw new KasadaBlockedError('a API da Betby recusou a consulta (HTTP 403)');
  }

  /** Aumentadas pela lista pública de banners (sem login), resolvidas contra o snapshot. */
  private async scanHttp(): Promise<void> {
    const bc = this.opts;
    if (!bc.bannersUrl || !bc.apiBase || !bc.brandId) throw new Error('modo http sem bannersUrl/apiBase/brandId');
    const banners = await this.getJson<Record<string, Record<string, unknown>>>(
      bc.bannersUrl,
    );
    const entries: Array<{ details?: { event_id?: string; market_id?: string; specifiers?: string; outcome_id?: string; multiplier?: string }; restrictions?: string[]; images?: unknown }> = [];
    for (const section of Object.values(banners)) {
      if (!section || typeof section !== 'object') continue;
      for (const list of Object.values(section)) if (Array.isArray(list)) entries.push(...(list as typeof entries));
    }
    const boosted = entries.filter((e) => (e as { view?: string }).view === 'boosted_odds' && e.details?.event_id && e.details.outcome_id);

    const events: Record<string, { desc?: Record<string, any>; markets?: Record<string, Record<string, Record<string, { k?: string }>>> }> = {};
    if (boosted.length) {
      for (const type of ['prematch', 'live']) {
        try {
          const manifest = await this.getJson<{ version: number }>(`${bc.apiBase}/${type}/brand/${bc.brandId}/${bc.lang}/0`);
          const block = await this.getJson<{ events?: typeof events }>(`${bc.apiBase}/${type}/brand/${bc.brandId}/${bc.lang}/${manifest.version}`);
          Object.assign(events, block.events ?? {});
        } catch (err) {
          if (err instanceof KasadaBlockedError) throw err;
          this.log.warn(`snapshot ${type} falhou`, err);
        }
      }
    }

    const now = Date.now();
    const prices: Array<{ source: string; b: BoostedPrice }> = [];
    for (const e of boosted) {
      const d = e.details!;
      const ev = events[d.event_id!];
      const base = Number(ev?.markets?.[d.market_id ?? '']?.[d.specifiers ?? '']?.[d.outcome_id!]?.k);
      const mult = Number(d.multiplier);
      const desc = ev?.desc;
      const [home, away] = (desc?.competitors ?? []).map((c: { name?: string }) => c?.name);
      const start = Number(desc?.scheduled) > 0 ? Number(desc?.scheduled) * 1000 : undefined;
      if (!(base > 1) || !(mult > 1) || !home || !away || (start && start <= now)) continue;
      const label = outcomeLabel(d.market_id ?? '', d.outcome_id!, home, away);
      prices.push({
        source: new URL(bc.bannersUrl).pathname,
        b: {
          path: `${d.event_id}:${d.market_id}:${d.specifiers ?? ''}:${d.outcome_id}`,
          eventName: `${home} vs ${away}`,
          market: marketName(d.market_id ?? ''),
          selection: label,
          startTime: start,
          odds: floor2(base * mult),
          baseOdds: base,
        },
      });
    }
    const listings = prices.flatMap(({ source, b }) => betbyBoostListings(bc.book, source, [b], `${bc.siteUrl}${bc.sportsPath}`, now));
    const unique = [...new Map(listings.map((l) => [l.id, l])).values()];
    this.listings = unique;
    this.emit('offers', []);
    this.emit('listings', unique);
    this.detail = `${unique.length} aumentadas (lista pública, sem login)`;
  }


  /** Recarrega o sportsbook e lê as respostas JSON do widget por `LISTEN_MS`. */
  private async scan(): Promise<void> {
    const page = this.page;
    if (this.waitingLogin && isLoginPage(page.url(), this.opts.sportsPath, await passwordVisible(page))) throw new LoginError('login necessário');
    const bodies: Array<{ url: string; json: unknown }> = [];
    const onResponse = async (res: { url(): string; headers(): Record<string, string>; json(): Promise<unknown> }) => {
      try {
        if (!/json/i.test(res.headers()['content-type'] ?? '')) return;
        bodies.push({ url: res.url(), json: await res.json() });
      } catch {
        /* resposta sem corpo ou já descartada */
      }
    };
    page.on('response', onResponse);
    try {
      await page.goto(this.sportsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await sleep(3_000);
      if (isLoginPage(page.url(), this.opts.sportsPath, await passwordVisible(page))) throw new LoginError('login necessário');
      await sleep(LISTEN_MS);
    } finally {
      page.off('response', onResponse);
    }

    const now = Date.now();
    const prices: Array<{ source: string; b: BoostedPrice }> = [];
    for (const { url, json } of bodies) {
      const found = findBoostedPrices(json);
      if (found.length || CANDIDATE.test(url)) this.saveSample(url, json, found.length);
      for (const b of found) prices.push({ source: new URL(url).pathname, b });
    }
    const listings = prices.flatMap(({ source, b }) => betbyBoostListings(this.opts.book, source, [b], this.sportsUrl, now));
    const unique = [...new Map(listings.map((l) => [l.id, l])).values()];
    this.listings = unique;
    this.emit('offers', []);
    this.emit('listings', unique);
    this.detail = unique.length
      ? `${unique.length} aumentadas lidas da conta logada`
      : `logado, ${bodies.length} respostas do widget lidas e nenhuma aumentada reconhecida (amostras em ${this.opts.samplesDir})`;
  }

  /** Guarda a resposta para ajustar o leitor (as mais antigas saem; nada de cookies ou cabeçalhos). */
  private saveSample(url: string, json: unknown, found: number): void {
    try {
      mkdirSync(this.opts.samplesDir, { recursive: true });
      const u = new URL(url);
      const name = `${Date.now()}-${found}-${u.pathname.replace(/[^a-z0-9]+/gi, '_').slice(-60)}.json`;
      writeFileSync(path.join(this.opts.samplesDir, name), JSON.stringify({ url: `${u.origin}${u.pathname}`, found, json }));
      const files = readdirSync(this.opts.samplesDir).sort();
      for (const f of files.slice(0, Math.max(0, files.length - MAX_SAMPLES))) rmSync(path.join(this.opts.samplesDir, f), { force: true });
    } catch (err) {
      this.log.warn('não salvou a amostra', err);
    }
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        if (this.opts.http) await this.scanHttp();
        else {
          if (!this.browser || !this.page || this.page.isClosed()) await this.connect();
          await this.scan();
        }
        this.waitingLogin = false;
        failures = 0;
        this.lastOkAt = Date.now();
        this.state = 'connected';
        await sleep(Math.max(10_000, this.opts.intervalMs - (Date.now() - startedAt)));
      } catch (err) {
        const login = err instanceof LoginError;
        this.waitingLogin = login;
        failures = login ? 0 : failures + 1;
        // Sem login não há o que ler: lista vazia e aviso no painel de fontes, até o usuário entrar.
        if (login) {
          this.listings = [];
          this.emit('listings', []);
        }
        this.state = login || failures >= 2 ? 'error' : 'degraded';
        this.detail = login
          ? 'Faça login na sua conta da casa na aba dela no navegador do bot; as aumentadas aparecem sozinhas depois'
          : (err as Error).message;
        if (!login && (failures === 1 || failures % 10 === 0)) this.log.warn(`falhou (${failures}x)`, err);
        if (err instanceof KasadaBlockedError) await this.opts.http?.reset();
        if (!login && !this.opts.http && this.browser && !(await cdpUp(this.opts.cdpPort))) this.browser = undefined;
        await sleep(login ? 60_000 : Math.min(10 * 60_000, 15_000 * 2 ** Math.min(failures - 1, 5)));
      }
    }
  }
}
