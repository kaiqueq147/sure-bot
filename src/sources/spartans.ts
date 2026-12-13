import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, WINNER } from '../core/markets.js';
import { HttpClient } from './impit.js';
import { retryAfterMs, type HttpError } from './http.js';
import { NetStats } from './netStats.js';
import type { Game, MarketSpec, Quote, Source, SourceStatus } from '../types.js';

/**
 * Spartans (spartans323.com/sports/lsports): sportsbook white-label da Bluestuff sobre o feed da
 * LSports, num iframe (`spartan-website-prod.bluestufftech.com`). O widget fala com uma API JSON
 * pública, sem login, autenticada só pelos cabeçalhos `X-Client-Id`/`X-Api-Key` que ele mesmo
 * embute no bundle:
 *  - `GET /api/v3/sportsbook/live/competitions?allLive=true&markets=…` — todos os jogos ao vivo;
 *  - `GET /api/v3/sportsbook/competitions?sportId=…&minutes=…&limit=&offset=&markets=…` — pré-jogo;
 *  - `GET /api/v3/sportsbook/competition/details?competitionId=…` — todos os mercados de um jogo.
 *
 * As listas trazem mercados de várias linhas sem a linha de cada seleção (só a do mercado); por isso
 * as linhas de handicap/total do pré-jogo vêm dos detalhes, buscados em rodízio para os jogos que
 * começam em breve. Nas listas só valem mercados de 2 seleções, cuja linha é a do mercado.
 *
 * Não há eSports nessa casa: só esportes tradicionais (futebol, basquete, tênis, NFL, luta).
 */

export interface LsSelection {
  selId: string;
  selectionName?: string;
  decimalOdds?: string;
  selectionStatus?: string;
  selectionId?: string;
  /** Só nos detalhes: linha desta seleção ("-1.5 (0-0)", "2.5") */
  line?: string;
}

export interface LsMarket {
  marketTemplateId: string;
  marketId?: string;
  marketName?: string;
  marketStatusName?: string;
  /** Linha principal do mercado (handicap: a da casa) */
  line?: string;
  selections?: LsSelection[];
}

export interface LsFixture {
  providerFixtureId: string;
  fixtureStartDate?: string;
  fixtureStatusName?: string;
  sportId: number;
  leagueName?: string;
  segmentName?: string;
  homeName?: string;
  awayName?: string;
  matchStopped?: boolean;
  isBetStop?: boolean;
  isBetStopGlobal?: boolean;
  markets?: LsMarket[] | null;
}

interface LsPage {
  result?: { competitions?: { fixtures?: LsFixture[]; totalCount?: number }; fixtures?: LsFixture[] };
}

export interface SpartansOptions {
  apiBase: string;
  clientId: string;
  apiKey: string;
  siteUrl: string;
  sportsPath: string;
  /** IDs de esporte da LSports (6046 futebol, 48242 basquete, 54094 tênis, 131506 NFL, 154919 lutas) */
  sports: number[];
  liveIntervalMs: number;
  prematchIntervalMs: number;
  /** Janela do pré-jogo (horas à frente) */
  prematchHours: number;
  /** Jogos que começam em até X horas recebem a busca de detalhes (linhas de handicap/total) */
  detailsHours: number;
  detailsGapMs: number;
  /** Validade das odds vindas dos detalhes (o rodízio volta ao mesmo jogo antes disso) */
  detailsTtlMs: number;
  /** Máximo de jogos por esporte no pré-jogo */
  prematchMax: number;
  browser?: string;
  proxyUrl?: string;
}

/** Mercados (marketTemplateId da LSports) por modalidade. */
interface Templates {
  winner: string;
  draw?: boolean;
  total?: string;
  hcp?: string;
  btts?: string;
  /** Dupla chance (1X, 12, X2): vira o lay do 1X2 */
  dc?: string;
}

const TEMPLATES: Partial<Record<Game, Templates>> = {
  soccer: { winner: '1', draw: true, total: '2', hcp: '3', btts: '17', dc: '7' },
  basketball: { winner: '226', total: '28', hcp: '342' },
  american_football: { winner: '226', total: '28', hcp: '342' },
  tennis: { winner: '52', total: '166', hcp: '201' },
  boxing: { winner: '52' },
  mma: { winner: '52' },
};

/** Esporte da LSports -> modalidade do painel (null = não usado). */
export function spartansGame(sportId: number, league = ''): Game | null {
  switch (sportId) {
    case 6046:
      return 'soccer';
    case 48242:
      return 'basketball';
    case 54094:
      return 'tennis';
    case 131506:
      return 'american_football';
    case 154919:
      // "Boxing" da LSports junta boxe com UFC e PFL.
      return /UFC|MMA|PFL|BELLATOR|ONE FC/i.test(league) ? 'mma' : 'boxing';
    default:
      return null;
  }
}

/** IDs dos mercados pedidos nas listas (todos os esportes de uma vez, sem repetir). */
export function listMarketIds(withLines: boolean): string[] {
  const ids = new Set<string>();
  for (const t of Object.values(TEMPLATES)) {
    ids.add(t.winner);
    if (t.btts) ids.add(t.btts);
    if (t.dc) ids.add(t.dc);
    if (withLines && t.total) ids.add(t.total);
    if (withLines && t.hcp) ids.add(t.hcp);
  }
  return [...ids];
}

/**
 * Linha da LSports -> número. O sufixo "(c-f)" é o placar a partir do qual o handicap conta (ao vivo);
 * só "(0-0)" equivale ao jogo inteiro, os demais são descartados.
 */
export function parseLsLine(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(?:\((\d+)\s*-\s*(\d+)\))?\s*$/.exec(String(raw));
  if (!m) return null;
  if (m[2] !== undefined && (m[2] !== '0' || m[3] !== '0')) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** Data da LSports ("2026-12-12 01:00:00.000000Z") -> epoch ms. */
export function parseLsDate(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const iso = raw.trim().replace(' ', 'T').replace(/\.(\d{3})\d*Z$/, '.$1Z');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
}

const oddsOf = (m: LsMarket, s: LsSelection | undefined): number | null => {
  if (!s || m.marketStatusName !== 'Active' || s.selectionStatus !== 'Active') return null;
  const n = Number(s.decimalOdds);
  return Number.isFinite(n) && n > 1 ? Math.round(n * 1000) / 1000 : null;
};

export interface SpartansOdds {
  spec: MarketSpec;
  a: number | null;
  b: number | null;
  draw?: number | null;
  /** selectionId de cada lado (link de compartilhamento do bilhete) */
  selA?: string;
  selB?: string;
  /** Dupla chance como lay: a = X2 (Não casa), b = 1X (Não fora), draw = 12 (Não empate) */
  lay?: { a: number | null; b: number | null; draw: number | null };
}

/**
 * Mercados de 2 vias (e o 1X2) de um jogo. Funciona com a lista (sem linha por seleção: só mercados
 * de 2 seleções, linha do mercado) e com os detalhes (linha em cada seleção, várias por mercado).
 */
export function spartansMarkets(f: LsFixture, game: Game): SpartansOdds[] {
  const t = TEMPLATES[game];
  if (!t) return [];
  const out: SpartansOdds[] = [];
  const markets = f.markets ?? [];
  const byTemplate = (id: string | undefined) => (id ? markets.filter((m) => m.marketTemplateId === id) : []);

  const winner = byTemplate(t.winner)[0];
  if (winner) {
    const sel = (id: string) => winner.selections?.find((s) => s.selId === id);
    const a = sel('1');
    const b = sel('2');
    const x = t.draw ? sel('X') : undefined;
    if (a && b && (!t.draw || x)) {
      const o: SpartansOdds = { spec: WINNER, a: oddsOf(winner, a), b: oddsOf(winner, b), selA: a.selectionId, selB: b.selectionId };
      if (t.draw) o.draw = oddsOf(winner, x);
      const dc = byTemplate(t.dc)[0];
      if (dc) {
        const s = (id: string) => oddsOf(dc, dc.selections?.find((y) => y.selId === id));
        const lay = { a: s('X2'), b: s('1X'), draw: s('12') };
        if (lay.a || lay.b || lay.draw) o.lay = lay;
      }
      if (o.a || o.b || o.draw) out.push(o);
    }
  }

  const btts = byTemplate(t.btts)[0];
  if (btts) {
    const yes = btts.selections?.find((s) => s.selId === 'Yes');
    const no = btts.selections?.find((s) => s.selId === 'No');
    const a = oddsOf(btts, yes);
    const b = oddsOf(btts, no);
    if (yes && no && (a || b)) out.push({ spec: { type: 'btts' }, a, b, selA: yes.selectionId, selB: no.selectionId });
  }

  /** Linha de cada seleção: a própria (detalhes) ou, num mercado de 2 seleções, a do mercado. */
  const lineOf = (m: LsMarket, s: LsSelection, sideB: boolean, handicap: boolean): number | null => {
    if (s.line !== undefined) return parseLsLine(s.line);
    if ((m.selections?.length ?? 0) !== 2) return null;
    const l = parseLsLine(m.line);
    if (l === null) return null;
    // Handicap de 2 seleções sem linha própria: a do mercado é a da casa; a de fora é o oposto.
    return handicap && sideB ? -l : l;
  };

  const lines = (id: string | undefined, type: 'total' | 'handicap', idA: string, idB: string) => {
    const handicap = type === 'handicap';
    const sideA = new Map<number, { odds: number | null; id?: string }>();
    const sideB = new Map<number, { odds: number | null; id?: string }>();
    for (const m of byTemplate(id)) {
      for (const s of m.selections ?? []) {
        const isA = s.selId === idA;
        if (!isA && s.selId !== idB) continue;
        const line = lineOf(m, s, !isA, handicap);
        if (line === null) continue;
        (isA ? sideA : sideB).set(line, { odds: oddsOf(m, s), id: s.selectionId });
      }
    }
    for (const [line, a] of sideA) {
      if (!isHalfLine(line)) continue;
      // Handicap: casa em `line` contra fora em `-line`; total: mais e menos da mesma linha.
      const b = sideB.get(handicap ? -line : line);
      if (!b || (!a.odds && !b.odds)) continue;
      out.push({ spec: { type, line }, a: a.odds, b: b.odds, selA: a.id, selB: b.id });
    }
  };
  lines(t.total, 'total', 'Over', 'Under');
  lines(t.hcp, 'handicap', '1', '2');
  return out;
}

type Feed = 'live' | 'pre' | 'detail';

/** Odd sem confirmação da casa há mais que isto sai do store (a fonte é por consulta). */
const LIVE_KEY_TTL_MS = 15_000;

export class SpartansSource implements Source {
  readonly name = 'spartans';
  private readonly log = createLogger('spartans');
  private readonly net = new NetStats();
  /** Ao vivo num cliente próprio: a fila do pré-jogo/detalhes não atrasa o ao vivo. */
  private readonly liveHttp: HttpClient;
  private readonly preHttp: HttpClient;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private latencyMs?: number;
  /** chave -> última publicação (feed, quando, validade) */
  private readonly owned = new Map<string, { at: number; ttl: number }>();
  private readonly published = new Map<string, string>();
  /** jogo -> dados mínimos do pré-jogo (para o rodízio de detalhes) */
  private readonly upcoming = new Map<string, { start?: number; sportId: number; detailAt: number }>();
  private readonly liveIds = new Set<string>();
  private counts = { pre: 0, live: 0, detail: 0 };

  constructor(
    private readonly store: OddsStore,
    private readonly opts: SpartansOptions,
  ) {
    const headers = {
      'X-Client-Id': opts.clientId,
      'X-Api-Key': opts.apiKey,
      'X-Language-Code': 'en',
      origin: 'https://spartan-website-prod.bluestufftech.com',
      referer: 'https://spartan-website-prod.bluestufftech.com/',
    };
    const base = { browser: opts.browser, proxyUrl: opts.proxyUrl, timeoutMs: 30_000, headers };
    this.liveHttp = new HttpClient({ ...base, minGapMs: 0 }, 'spartans');
    this.preHttp = new HttpClient({ ...base, minGapMs: opts.detailsGapMs }, 'spartans');
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.liveLoop();
    void this.preLoop();
  }

  stop(): void {
    this.stopped = true;
  }

  status(): SourceStatus {
    return {
      book: 'spartans',
      state: this.state,
      quotes: this.store.count('spartans'),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.latencyMs,
      ...this.net.fields(),
    };
  }

  private async get<T>(http: HttpClient, path: string): Promise<T> {
    const t0 = Date.now();
    const res = await http.get(this.opts.apiBase + path);
    this.net.record(res.status);
    if (res.status !== 200) {
      if (res.status === 403 || res.status === 503) await http.reset();
      const err = new Error(`HTTP ${res.status || 'falha de rede'} (${path.split('?')[0]}): ${res.text.slice(0, 120)}`) as HttpError;
      err.status = res.status;
      if (res.status === 429) err.retryAfterMs = retryAfterMs(res.retryAfter ?? null, 60_000);
      throw err;
    }
    this.latencyMs = Date.now() - t0;
    return JSON.parse(res.text) as T;
  }

  private ok(): void {
    this.state = 'connected';
    this.lastOkAt = Date.now();
    const c = this.counts;
    this.detail = `${c.pre} pré-jogo · ${c.live} ao vivo · ${c.detail} com linhas`;
  }

  private fail(err: unknown, fails: number): number {
    const e = err as HttpError;
    this.state = fails > 2 ? 'disconnected' : 'degraded';
    this.detail = e.status === 403 || e.status === 503 ? `bloqueado pelo site (${e.message})` : e.message;
    if (fails === 1 || fails % 10 === 0) this.log.warn(`falhou (${fails}x)`, err);
    return e.retryAfterMs ?? backoffDelay(fails, 2_000, 60_000);
  }

  private async liveLoop(): Promise<void> {
    let fails = 0;
    const markets = listMarketIds(true).map((m) => `&markets=${m}`).join('');
    while (!this.stopped) {
      let wait = this.opts.liveIntervalMs;
      try {
        const page = await this.get<LsPage>(this.liveHttp, `/api/v3/sportsbook/live/competitions?allLive=true${markets}`);
        const list = page.result?.competitions?.fixtures ?? [];
        this.liveIds.clear();
        let n = 0;
        for (const f of list) {
          if (!this.opts.sports.includes(f.sportId)) continue;
          this.liveIds.add(f.providerFixtureId);
          if (this.apply(f, 'live')) n++;
        }
        this.counts.live = n;
        this.sweep();
        fails = 0;
        this.ok();
      } catch (err) {
        wait = this.fail(err, ++fails);
      }
      await sleep(wait);
    }
  }

  private async preLoop(): Promise<void> {
    let fails = 0;
    let nextList = 0;
    while (!this.stopped) {
      let wait = 0;
      try {
        if (Date.now() >= nextList) {
          nextList = Date.now() + this.opts.prematchIntervalMs;
          await this.fetchPrematch();
        } else if (!(await this.fetchNextDetails())) {
          wait = Math.max(1_000, Math.min(nextList - Date.now(), 10_000));
        }
        fails = 0;
        this.ok();
      } catch (err) {
        wait = this.fail(err, ++fails);
      }
      if (wait) await sleep(wait);
    }
  }

  /** Lista do pré-jogo de cada esporte (só vencedor/ambas marcam: as linhas vêm dos detalhes). */
  private async fetchPrematch(): Promise<void> {
    const markets = listMarketIds(false).map((m) => `&markets=${m}`).join('');
    const minutes = Math.round(this.opts.prematchHours * 60);
    const seen = new Set<string>();
    let n = 0;
    for (const sportId of this.opts.sports) {
      for (let offset = 0; offset < this.opts.prematchMax; offset += 500) {
        const limit = Math.min(500, this.opts.prematchMax - offset);
        const page = await this.get<LsPage>(
          this.preHttp,
          `/api/v3/sportsbook/competitions?sportId=${sportId}&minutes=${minutes}&limit=${limit}&offset=${offset}${markets}`,
        );
        const list = page.result?.competitions?.fixtures ?? [];
        for (const f of list) {
          if (f.fixtureStatusName !== 'Prematch' || this.liveIds.has(f.providerFixtureId)) continue;
          seen.add(f.providerFixtureId);
          const prev = this.upcoming.get(f.providerFixtureId);
          this.upcoming.set(f.providerFixtureId, { start: parseLsDate(f.fixtureStartDate), sportId: f.sportId, detailAt: prev?.detailAt ?? 0 });
          if (this.apply(f, 'pre')) n++;
        }
        const total = page.result?.competitions?.totalCount ?? 0;
        if (list.length < limit || offset + list.length >= total) break;
      }
    }
    for (const id of this.upcoming.keys()) if (!seen.has(id)) this.upcoming.delete(id);
    this.counts.pre = n;
    this.sweep();
  }

  /** Detalhes do jogo próximo que está há mais tempo sem eles. false = nada a buscar agora. */
  private async fetchNextDetails(): Promise<boolean> {
    const now = Date.now();
    const horizon = now + this.opts.detailsHours * 3_600_000;
    // Revisita um jogo só depois de metade da validade das odds dos detalhes.
    const minAge = this.opts.detailsTtlMs / 2;
    let pick: string | undefined;
    let oldest = Infinity;
    let inWindow = 0;
    for (const [id, u] of this.upcoming) {
      if (!u.start || u.start > horizon || u.start < now - 60_000 || this.liveIds.has(id)) continue;
      const game = spartansGame(u.sportId);
      const t = game ? TEMPLATES[game] : undefined;
      // Luta só tem vencedor, que a lista já traz.
      if (!t?.total && !t?.hcp) continue;
      inWindow++;
      if (now - u.detailAt < minAge) continue;
      if (u.detailAt < oldest) {
        oldest = u.detailAt;
        pick = id;
      }
    }
    this.counts.detail = inWindow;
    if (!pick) return false;
    this.upcoming.get(pick)!.detailAt = now;
    const page = await this.get<LsPage>(this.preHttp, `/api/v3/sportsbook/competition/details?competitionId=${pick}`);
    const f = page.result?.fixtures?.[0];
    if (f && f.fixtureStatusName === 'Prematch') this.apply(f, 'detail');
    return true;
  }

  private ttlOf(feed: Feed): number {
    if (feed === 'live') return LIVE_KEY_TTL_MS;
    if (feed === 'detail') return this.opts.detailsTtlMs;
    return this.opts.prematchIntervalMs * 2 + 60_000;
  }

  /** Publica os mercados de um jogo; true se o jogo entrou (tem modalidade e times). */
  private apply(f: LsFixture, feed: Feed): boolean {
    const game = spartansGame(f.sportId, f.leagueName);
    const teamA = f.homeName?.trim();
    const teamB = f.awayName?.trim();
    if (!game || !teamA || !teamB) return false;
    const now = Date.now();
    const eventKey = `spartans:${f.providerFixtureId}`;
    const league = f.leagueName?.trim() || undefined;
    const stopped = !!(f.matchStopped || f.isBetStop || f.isBetStopGlobal);
    const ttl = this.ttlOf(feed);
    for (const m of spartansMarkets(f, game)) {
      const fields = derivedQuoteFields(eventKey, m.spec, teamA, teamB, game);
      // Não deixa uma lista (validade curta) encurtar uma linha que os detalhes mantêm.
      const own = this.owned.get(fields.key);
      this.owned.set(fields.key, { at: now, ttl: own && own.at + own.ttl > now + ttl ? own.at + own.ttl - now : ttl });
      const suspended = stopped || m.a === null || m.b === null || (m.draw !== undefined && m.draw === null);
      const sig = `${m.a}|${m.b}|${m.draw}|${m.lay?.a}|${m.lay?.b}|${m.lay?.draw}|${suspended}|${feed === 'live'}`;
      const prev = this.store.get(fields.key);
      if (prev && this.published.get(fields.key) === sig) {
        prev.updatedAt = now;
        if (feed !== 'live') prev.ttlMs = Math.max(prev.ttlMs ?? 0, ttl);
        continue;
      }
      this.published.set(fields.key, sig);
      const q: Quote = {
        ...fields,
        book: 'spartans',
        marketId: f.providerFixtureId,
        game,
        league,
        eventName: league ? `${teamA} vs ${teamB} - ${league}` : `${teamA} vs ${teamB}`,
        teamA,
        teamB,
        startTime: parseLsDate(f.fixtureStartDate),
        oddsA: m.a,
        oddsB: m.b,
        suspended,
        url: `${this.opts.siteUrl}${this.opts.sportsPath}`,
        updatedAt: now,
        ttlMs: feed === 'live' ? undefined : ttl,
      };
      if (m.draw !== undefined) q.oddsDraw = m.draw;
      if (m.lay) Object.assign(q, { layA: m.lay.a, layB: m.lay.b, layDraw: m.lay.draw, layIsDoubleChance: true });
      this.store.upsert(q);
    }
    return true;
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
