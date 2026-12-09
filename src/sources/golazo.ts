import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { derivedQuoteFields, isHalfLine, WINNER } from '../core/markets.js';
import { JsonClient } from './http.js';
import { NetStats } from './netStats.js';
import type { Game, MarketSpec, Quote, Source, SourceStatus } from '../types.js';

/**
 * Golazo (golazo44.com): exchange que roda sobre a 4casters. O próprio site consome
 *  `GET https://api.4casters.io/exchange/getOrderbookPaginated?sportRequested=<esporte>&leagueRequested=ALL&lines=main`
 * com a chave de API no header `Authorization` (a mesma forma do token de login).
 *
 * Cada lista do livro (`homeMoneylines`, `awaySpreads[linha]`, `over[linha]`, `draw1x2.drawYes`...)
 * já vem do ponto de vista de quem pega a oferta (taker), da melhor para a pior odd:
 *  - `odds`: odd americana para o taker;
 *  - `sumUntaken`: quanto o taker ainda pode apostar nessa ordem.
 * Mercados: vencedor (1X2 no futebol, via `*Yes`), handicap (linha da casa) e total, só linhas x.5.
 * Uma requisição por vez, alternando os esportes.
 */

export interface GolazoOrder {
  odds: number;
  sumUntaken: number;
}

export interface GolazoGame {
  id: string;
  eventName: string;
  league: string;
  sport: string;
  start: string;
  live?: boolean;
  ended?: boolean;
  isSpecials?: boolean;
  isYesNo?: boolean;
  userCreated?: boolean;
  participants: Array<{ id: string; homeAway: 'home' | 'away'; displayName?: string; longName?: string }>;
  homeMoneylines?: GolazoOrder[];
  awayMoneylines?: GolazoOrder[];
  /** 1X2: `*Yes` = o resultado acontece; `*No` = lay (ganha com qualquer um dos outros dois) */
  homeMoneylines1x2?: { homeYes?: GolazoOrder[]; homeNo?: GolazoOrder[] };
  awayMoneylines1x2?: { awayYes?: GolazoOrder[]; awayNo?: GolazoOrder[] };
  draw1x2?: { drawYes?: GolazoOrder[]; drawNo?: GolazoOrder[] };
  homeSpreads?: Record<string, GolazoOrder[]>;
  awaySpreads?: Record<string, GolazoOrder[]>;
  over?: Record<string, GolazoOrder[]>;
  under?: Record<string, GolazoOrder[]>;
}

export interface GolazoOptions {
  apiBase: string;
  apiKey: string;
  siteUrl: string;
  /** Esportes da 4casters consultados (soccer, basketball, fighting, tennis, esports, football...) */
  sports: string[];
  /** Pausa entre uma requisição e a próxima (cada uma busca um esporte) */
  intervalMs: number;
}

/** Odd americana -> decimal (3 casas). */
export function americanToDecimal(us: number): number | null {
  if (!Number.isFinite(us) || us === 0 || Math.abs(us) < 100) return null;
  const dec = us > 0 ? 1 + us / 100 : 1 + 100 / -us;
  return Math.round(dec * 1000) / 1000;
}

/**
 * Liga de eSports da 4casters -> modalidade. Hoje a casa só lista "CS2"; os outros nomes cobrem
 * as ligas que ela venha a abrir (LOL, DOTA2, VALORANT...), para não serem descartadas.
 */
const ESPORTS_LEAGUES: Array<[RegExp, Game]> = [
  [/^(CS|COUNTER)/, 'cs2'],
  [/^(LOL|LEAGUE OF LEGENDS)/, 'lol'],
  [/^DOTA/, 'dota2'],
  [/^(VAL|VALORANT)/, 'valorant'],
  [/^(R6|RAINBOW)/, 'r6'],
  [/^(OW|OVERWATCH)/, 'overwatch'],
  [/^(RL|ROCKET)/, 'rl'],
  [/^(COD|CALL OF DUTY)/, 'cod'],
  [/^(SC2|STARCRAFT)/, 'sc2'],
  [/^(MLBB|MOBILE LEGENDS)/, 'mlbb'],
];
const esportsGame = (league: string): Game | null => ESPORTS_LEAGUES.find(([re]) => re.test(league))?.[1] ?? null;

/** Esporte/liga da 4casters -> modalidade do painel (null = não usado). */
export function golazoGame(sport: string, league: string): Game | null {
  const l = league.toUpperCase();
  switch (sport) {
    case 'soccer':
      return 'soccer';
    case 'basketball':
      return 'basketball';
    case 'tennis':
      return 'tennis';
    case 'baseball':
      return 'baseball';
    case 'football':
      return 'american_football';
    case 'fighting':
      return l.includes('BOX') ? 'boxing' : 'mma';
    case 'esports':
      return esportsGame(l);
    default:
      return null;
  }
}

/** Ligas que não são o jogo inteiro (1º tempo), props, futuros e mercados criados por usuários. */
const SKIP_LEAGUE = /(^1H-|PROPS|OUTRIGHTS|CUSTOM|POLITICS)/i;

interface Best {
  odds: number;
  max: number;
}

/** Melhor odd do lado e a liquidez somada nessa odd. */
function best(orders: GolazoOrder[] | undefined): Best | null {
  let top: number | null = null;
  let topUs = 0;
  let max = 0;
  for (const o of orders ?? []) {
    const dec = americanToDecimal(Number(o.odds));
    const amt = Number(o.sumUntaken) || 0;
    if (!dec || dec <= 1 || amt <= 0) continue;
    if (top === null || dec > top + 1e-9) {
      top = dec;
      topUs = o.odds;
      max = amt;
    } else if (o.odds === topUs) max += amt;
  }
  return top === null ? null : { odds: top, max: Math.round(max * 100) / 100 };
}

export interface GolazoOdds {
  spec: MarketSpec;
  a: Best | null;
  b: Best | null;
  draw?: Best | null;
  /** Lay do 1X2 (o "Não" de casa, empate e fora) */
  layA?: Best | null;
  layB?: Best | null;
  layDraw?: Best | null;
}

/** Linhas como vêm nas chaves ("-2.5", "0.25"). */
const lineKey = (n: number): string => String(n);

export function golazoMarkets(g: GolazoGame, game: Game): GolazoOdds[] {
  const out: GolazoOdds[] = [];
  if (game === 'soccer') {
    const home = best(g.homeMoneylines1x2?.homeYes);
    const away = best(g.awayMoneylines1x2?.awayYes);
    const draw = best(g.draw1x2?.drawYes);
    if (home || away || draw) {
      out.push({
        spec: WINNER,
        a: home,
        b: away,
        draw,
        layA: best(g.homeMoneylines1x2?.homeNo),
        layB: best(g.awayMoneylines1x2?.awayNo),
        layDraw: best(g.draw1x2?.drawNo),
      });
    }
  } else {
    const home = best(g.homeMoneylines);
    const away = best(g.awayMoneylines);
    if (home || away) out.push({ spec: WINNER, a: home, b: away });
  }
  // Handicap: a chave de homeSpreads é a linha da casa; o lado de fora está em awaySpreads[-linha].
  for (const [k, orders] of Object.entries(g.homeSpreads ?? {})) {
    const line = Number(k);
    if (!isHalfLine(line)) continue;
    const a = best(orders);
    const b = best(g.awaySpreads?.[lineKey(-line)]);
    if (a || b) out.push({ spec: { type: 'handicap', line }, a, b });
  }
  for (const [k, orders] of Object.entries(g.over ?? {})) {
    const line = Number(k);
    if (!isHalfLine(line)) continue;
    const a = best(orders);
    const b = best(g.under?.[k]);
    if (a || b) out.push({ spec: { type: 'total', line }, a, b });
  }
  return out;
}

const nameOf = (p: GolazoGame['participants'][number]): string => (p.displayName || p.longName || '').trim();

export class GolazoSource implements Source {
  readonly name = 'golazo';
  private readonly log = createLogger('golazo');
  private readonly net = new NetStats();
  private readonly http: JsonClient;
  private stopped = true;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  /** esporte -> chaves publicadas por ele (cada busca só poda as próprias) */
  private readonly keysBySport = new Map<string, Set<string>>();
  private readonly published = new Map<string, string>();
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly store: OddsStore,
    private readonly opts: GolazoOptions,
  ) {
    // A chave só vai para a API da Golazo (api.4casters.io), nunca para outro lugar.
    this.http = new JsonClient({
      headers: { authorization: opts.apiKey },
      timeoutMs: 60_000,
      net: this.net,
      label: () => 'Golazo',
    });
  }

  start(): void {
    if (!this.opts.apiKey) {
      this.state = 'error';
      this.detail = 'GOLAZO_API_KEY não configurada no .env';
      this.log.warn(this.detail);
      return;
    }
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
      book: 'golazo',
      state: this.state,
      quotes: this.store.count('golazo'),
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
      latencyMs: this.http.latencyMs ?? undefined,
      ...this.net.fields(),
    };
  }

  private async loop(): Promise<void> {
    let fails = 0;
    let i = 0;
    while (!this.stopped) {
      const sport = this.opts.sports[i++ % this.opts.sports.length];
      let wait = this.opts.intervalMs;
      try {
        const games = await this.fetchSport(sport);
        this.apply(sport, games);
        fails = 0;
        this.state = 'connected';
        this.lastOkAt = Date.now();
        this.detail = [...this.counts].map(([s, n]) => `${s} ${n}`).join(' · ');
      } catch (err) {
        fails++;
        const e = err as Error & { status?: number; retryAfterMs?: number };
        if (e.status === 401 || e.status === 403) {
          this.state = 'error';
          this.detail = 'Chave da API recusada (verifique GOLAZO_API_KEY e o acesso por IP da chave)';
          wait = 60_000;
        } else {
          this.state = fails > 2 ? 'disconnected' : 'degraded';
          this.detail = e.message;
          wait = e.retryAfterMs ?? backoffDelay(fails, this.opts.intervalMs, 60_000);
        }
        this.log.warn(`${sport}: ${e.message}`);
      }
      await sleep(wait);
    }
  }

  private async fetchSport(sport: string): Promise<GolazoGame[]> {
    const u = new URL(`${this.opts.apiBase}/exchange/getOrderbookPaginated`);
    u.searchParams.set('sportRequested', sport);
    u.searchParams.set('leagueRequested', 'ALL');
    u.searchParams.set('limit', '500');
    u.searchParams.set('lines', 'main');
    const body = await this.http.get<{ data?: { games?: GolazoGame[] } }>(u);
    return body.data?.games ?? [];
  }

  private apply(sport: string, games: GolazoGame[]): void {
    const keys = new Set<string>();
    const now = Date.now();
    for (const g of games) {
      if (g.ended || g.isSpecials || g.isYesNo || g.userCreated || SKIP_LEAGUE.test(g.league)) continue;
      const game = golazoGame(g.sport || sport, g.league);
      if (!game) continue;
      const home = g.participants?.find((p) => p.homeAway === 'home');
      const away = g.participants?.find((p) => p.homeAway === 'away');
      if (!home || !away || g.participants.length !== 2) continue;
      const teamA = nameOf(home);
      const teamB = nameOf(away);
      if (!teamA || !teamB) continue;
      const start = Date.parse(g.start);
      const eventKey = `golazo:${g.id}`;
      const league = g.league.replace(/-/g, ' ');
      for (const m of golazoMarkets(g, game)) {
        const fields = derivedQuoteFields(eventKey, m.spec, teamA, teamB, game);
        keys.add(fields.key);
        const draw = m.draw !== undefined ? m.draw : undefined;
        const lays = [m.layA, m.layB, m.layDraw].map((x) => `${x?.odds}/${x?.max}`).join('|');
        const sig = `${m.a?.odds}|${m.a?.max}|${m.b?.odds}|${m.b?.max}|${draw?.odds}|${draw?.max}|${lays}|${g.live}`;
        const prev = this.store.get(fields.key);
        if (prev && this.published.get(fields.key) === sig) {
          prev.updatedAt = now;
          continue;
        }
        this.published.set(fields.key, sig);
        const q: Quote = {
          ...fields,
          book: 'golazo',
          marketId: g.id,
          game,
          league,
          eventName: `${teamA} vs ${teamB} - ${league}`,
          teamA,
          teamB,
          startTime: Number.isFinite(start) ? start : undefined,
          oddsA: m.a?.odds ?? null,
          oddsB: m.b?.odds ?? null,
          maxStakeA: m.a?.max,
          maxStakeB: m.b?.max,
          url: `${this.opts.siteUrl}/exchange-single/${g.id}`,
          updatedAt: now,
        };
        // 1X2: sem uma das três odds o mercado não fecha; o motor de 3 vias exige as três.
        if (m.draw !== undefined) {
          q.oddsDraw = m.draw?.odds ?? null;
          q.maxStakeDraw = m.draw?.max;
          // Lay: o "Não" de um resultado cobre sozinho os outros dois (2 pernas em vez de 3).
          q.layA = m.layA?.odds ?? null;
          q.layB = m.layB?.odds ?? null;
          q.layDraw = m.layDraw?.odds ?? null;
          q.maxStakeLayA = m.layA?.max;
          q.maxStakeLayB = m.layB?.max;
          q.maxStakeLayDraw = m.layDraw?.max;
        }
        this.store.upsert(q);
      }
    }
    for (const key of this.keysBySport.get(sport) ?? []) {
      if (keys.has(key)) continue;
      this.published.delete(key);
      this.store.remove(key);
    }
    this.keysBySport.set(sport, keys);
    this.counts.set(sport, games.length);
  }
}
