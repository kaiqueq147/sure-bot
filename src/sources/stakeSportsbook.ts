import type { OddsStore } from '../core/OddsStore.js';
import { derivedQuoteFields } from '../core/markets.js';
import type { Game, MarketSpec, Quote, Source, SourceStatus } from '../types.js';
import { STAKE_SPORTS, STAKE_TRAD_SPORTS } from './stake.js';

interface Match {
  id: string;
  path: string;
  name: string;
  status: string;
  startsAt: string;
  competitors: { name: string; role: string }[];
  offers: { name: string; status: string; selections: { name: string; decimalOdds: number | null; available: boolean }[] }[];
}

interface Options {
  sportsbookKey: string;
  lang: string;
  sports: string[];
  tradSports: string[];
  siteUrl: string;
  staleMs: number;
}

export function matchQuotes(match: Match, game: Game, league: string, site: string, updatedAt: number): Quote[] {
  const home = match.competitors.find(c => c.role === 'home')?.name;
  const away = match.competitors.find(c => c.role === 'away')?.name;
  if (!home || !away || !['upcoming', 'live'].includes(match.status) || !match.path.startsWith('/sports/')) return [];
  const quotes: Quote[] = [];
  for (const offer of match.offers) {
    if (offer.status !== 'open') continue;
    const map = /^Map (\d+) Winner - Twoway$/i.exec(offer.name);
    const winner = /^(?:Match Winner(?: - (?:Twoway|Threeway))?|Winner|1x2|Moneyline)$/i.test(offer.name);
    if (!winner && !map) continue;
    const price = (name: string) => offer.selections.find(s => s.name === name && s.available)?.decimalOdds;
    const a = price(home);
    const b = price(away);
    const draw = offer.selections.find(s => /^(draw|tie)$/i.test(s.name));
    if (!a || !b || a <= 1 || b <= 1 || offer.selections.length !== (draw ? 3 : 2)) continue;
    if (draw && (!draw.available || !draw.decimalOdds || draw.decimalOdds <= 1)) continue;
    if (game === 'soccer' && !draw) continue;
    const market: MarketSpec = map ? { type: 'map', line: Number(map[1]) }
      : draw && game !== 'soccer' ? { type: 'result3' } : { type: 'winner' };
    const fields = derivedQuoteFields(`stake:${match.path}`, market, home, away, game);
    quotes.push({ ...fields, book: 'stake', game, league, teamA: home, teamB: away, marketId: match.id,
      eventName: match.name, startTime: Date.parse(match.startsAt), url: new URL(match.path, site).href,
      oddsA: a, oddsB: b, ...(draw ? { oddsDraw: draw.decimalOdds } : {}), updatedAt });
  }
  return quotes;
}

interface Task { sport: string; tournament?: { id: string; name: string }; offset: number; due: number }

export class StakeSportsbookSource implements Source {
  readonly name = 'stake';
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private readonly tasks: Task[];
  private state: SourceStatus['state'] = 'idle';
  private detail = '';
  private lastOk?: number;
  private requests: number[] = [];
  private readonly published = new Map<string, Set<string>>();

  constructor(private store: OddsStore, private opts: Options) {
    const sports = [...new Set([...opts.sports, ...opts.tradSports])].filter(s => STAKE_SPORTS[s] || STAKE_TRAD_SPORTS[s]);
    this.tasks = (opts.sportsbookKey ? sports : sports.slice(0, 1)).map(sport => ({ sport, offset: 0, due: 0 }));
  }

  status(): SourceStatus {
    return { book: 'stake', state: this.state, quotes: this.store.count('stake'), detail: this.detail, lastMessageAt: this.lastOk };
  }

  start() {
    if (this.controller || !this.tasks.length) return;
    this.controller = new AbortController();
    this.state = 'connecting';
    void this.poll(this.controller.signal);
  }

  stop() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
  }

  private enqueue(task: Task) {
    if (!this.tasks.some(t => t.sport === task.sport && t.tournament?.id === task.tournament?.id && t.offset === task.offset)) {
      this.tasks.unshift(task);
    }
  }

  private async poll(signal: AbortSignal) {
    if (signal.aborted) return;
    const now = Date.now();
    const task = this.tasks.sort((a, b) => a.due - b.due)[0];
    const keyed = !!this.opts.sportsbookKey;
    this.requests = this.requests.filter(t => t + 3_600_000 > now);
    const quota = this.requests.length >= (keyed ? 1000 : 4) ? this.requests[0] + 3_600_100 : 0;
    let delay = Math.max(task.due, quota) - now;
    if (delay <= 0) {
      this.requests.push(now);
      const base = `https://sportsbook-api.stake.com/${encodeURIComponent(this.opts.lang)}/sports/${encodeURIComponent(task.sport)}/tournaments`;
      const url = task.tournament ? `${base}/${encodeURIComponent(task.tournament.id)}/matches` : base;
      delay = keyed ? 3650 : 1000;
      try {
        const res = await fetch(`${url}?limit=30&offset=${task.offset}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: 'error',
          headers: keyed ? { 'X-API-Key': this.opts.sportsbookKey } : {},
        });
        if (!res.ok) {
          const retry = res.headers.get('retry-after');
          const ms = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
          delay = res.status === 429 ? Math.max(60_000, Number.isFinite(ms) ? ms : 3_600_000) : 60_000;
          if (res.status === 401) delay = 3_600_000;
          throw new Error(`Sportsbook API · HTTP ${res.status}`);
        }
        const page = await res.json() as { data: unknown[]; pagination?: { nextOffset: number | null } };
        if (signal.aborted) return;
        if (!Array.isArray(page.data)) throw new Error('Página inválida da Sportsbook API');
        const age = Math.max(0, Number(res.headers.get('age')) || 0);
        const maxAge = Number(/max-age=(\d+)/i.exec(res.headers.get('cache-control') ?? '')?.[1]) || 0;
        const interval = task.tournament ? (keyed ? 15_000 : 20 * 60_000) : 3_600_000;
        task.due = now + Math.max(interval, (maxAge - age) * 1000);
        if (task.tournament) {
          const keys = new Set<string>();
          const game = STAKE_SPORTS[task.sport] ?? STAKE_TRAD_SPORTS[task.sport];
          for (const m of page.data as Match[]) {
            for (const q of matchQuotes(m, game, task.tournament.name, this.opts.siteUrl, now - age * 1000)) {
              keys.add(q.key);
              this.store.upsert(q);
            }
          }
          const pageId = `${url}:${task.offset}`;
          for (const k of this.published.get(pageId) ?? []) if (!keys.has(k)) this.store.remove(k);
          this.published.set(pageId, keys);
        } else {
          for (const tournament of (keyed ? page.data : page.data.slice(0, 1)) as { id: string; name: string }[]) {
            this.enqueue({ sport: task.sport, tournament, offset: 0, due: 0 });
          }
        }
        const next = page.pagination?.nextOffset;
        if (keyed && typeof next === 'number' && Number.isInteger(next) && next > task.offset) this.enqueue({ ...task, offset: next, due: 0 });
        this.lastOk = now;
        this.state = 'connected';
        this.detail = keyed ? 'Sportsbook API · acesso com chave' : 'Sportsbook API · acesso público · 4 consultas/h';
        this.store.setAvailable('stake', true);
      } catch (err) {
        if (signal.aborted) return;
        task.due = Date.now() + delay;
        this.state = 'degraded';
        this.detail = err instanceof Error ? err.message : String(err);
        this.store.setAvailable('stake', false);
      }
    }
    if (!signal.aborted) this.timer = setTimeout(() => void this.poll(signal), Math.min(delay, 2_147_483_647));
  }
}
