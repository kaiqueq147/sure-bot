import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { OddsStore } from '../core/OddsStore.js';
import { backoffDelay, createLogger, sleep } from '../core/logger.js';
import { Ewma } from '../core/Health.js';
import { derivedQuoteFields, WINNER } from '../core/markets.js';
import { detectGame } from '../matching/normalize.js';
import { NetStats } from './netStats.js';
import type { Game, Quote, Source, SourceStatus } from '../types.js';
import { extractThunderpick, slugify, type LineMarket, type ParsedMatch } from './thunderpickExtract.js';
import type { HttpClient } from './impit.js';

export interface ThunderpickOptions {
  /** http = POST /api/matches por HTTP com fingerprint (impit); poll = GET direto (API/proxy próprio) */
  mode: 'poll' | 'http';
  /** URL da página de origem, usada só para montar o link de cada partida */
  pageUrls: string[];
  apiUrl: string;
  /** gameIds do POST /api/matches no modo http */
  gameIds?: number[];
  /** Cliente HTTP com fingerprint (impit) no modo http */
  http?: HttpClient;
  pollIntervalMs: number;
  matchUrlTemplate: string;
  captureDir: string;
}

const log = createLogger('thunderpick');

const ORIGIN = 'https://thunderpick.io';

/** Segmento de modalidade usado nas URLs de partida (observado no site). */
const GAME_URL_SEGMENT: Partial<Record<Game, string>> = {
  cs2: 'cs2-betting',
  dota2: 'dota-2',
  lol: 'league-of-legends',
};

export class ThunderpickSource implements Source {
  readonly name = 'thunderpick';
  private stopped = true;
  private lastDataAt = 0;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  /** chave do quote -> id do mercado de vencedor */
  private readonly winnerMarket = new Map<string, string | undefined>();
  /** id do mercado de handicap/total -> chave do quote */
  private readonly lineMarkets = new Map<string, string>();
  /** chave do quote de vencedor -> ids dos mercados de handicap/total publicados */
  private readonly eventLines = new Map<string, Set<string>>();
  private readonly net = new NetStats();
  private readonly latency = new Ewma();
  /** id da partida -> link real (vazio no modo HTTP; o link vem do próprio payload) */
  private readonly links = new Map<string, string>();

  constructor(
    private readonly store: OddsStore,
    private readonly opts: ThunderpickOptions,
  ) {}

  start(): void {
    this.stopped = false;
    if (this.opts.mode === 'poll') {
      if (!this.opts.apiUrl) throw new Error('THUNDERPICK_MODE=poll exige THUNDERPICK_API_URL');
      void this.runPolling();
    } else {
      if (!this.opts.http) throw new Error('THUNDERPICK_MODE=http exige o cliente HTTP (impit)');
      void this.runHttp();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  status(): SourceStatus {
    return {
      book: 'thunderpick',
      state: this.state,
      quotes: this.store.count('thunderpick'),
      lastMessageAt: this.lastDataAt || undefined,
      detail: this.detail,
      latencyMs: this.latency.value,
      ...this.net.fields(),
    };
  }

  // ------------------------------------------------------------------ ingestão

  /** Retorna quantas partidas completas vieram no payload. */
  private ingest(payload: unknown, pageUrl: string, origin: string): number {
    const { matches, patches, linePatches, hidden } = extractThunderpick(payload, { defaultGame: gameFromUrl(pageUrl) });
    if (!matches.length && !patches.length && !linePatches.length && !hidden.length) return 0;

    const now = Date.now();
    this.lastDataAt = now;
    for (const m of matches) {
      const key = `thunderpick:${m.id}`;
      this.winnerMarket.set(key, m.marketId);
      const winner = this.toQuote(m, key, pageUrl, now);
      this.store.upsert(winner);
      if (m.lines) this.syncLines(winner, m.lines);
    }
    for (const p of linePatches) {
      const known = this.lineMarkets.get(p.marketId);
      const key = derivedQuoteFields(`thunderpick:${p.id}`, p.spec, '', '').key;
      // Linha mudou no delta: o quote antigo some e o novo entra no próximo payload completo.
      if (!known) continue;
      if (known !== key) {
        this.removeLine(p.marketId);
        continue;
      }
      this.store.patch(key, { oddsA: p.oddsA, oddsB: p.oddsB, suspended: p.suspended, updatedAt: now });
    }
    for (const h of hidden) {
      const lineKey = this.lineMarkets.get(h.marketId);
      if (lineKey) this.store.patch(lineKey, { suspended: true, updatedAt: now });
    }
    for (const p of patches) {
      const key = `thunderpick:${p.id}`;
      if (!this.winnerMarket.has(key)) continue;
      const known = this.winnerMarket.get(key);
      if (known && p.marketId && known !== p.marketId) continue;
      this.store.patch(key, { oddsA: p.oddsA, oddsB: p.oddsB, suspended: p.suspended, updatedAt: now });
    }
    for (const h of hidden) {
      const key = `thunderpick:${h.id}`;
      if (this.winnerMarket.get(key) === h.marketId) this.store.patch(key, { suspended: true, updatedAt: now });
    }

    if (this.state !== 'connected') {
      this.state = 'connected';
      this.store.setAvailable('thunderpick', true);
    }
    this.detail = `último payload: ${origin}`;
    void this.capture(origin, payload);
    return matches.length;
  }

  /** Publica os handicaps/totais da partida e remove os que saíram da lista. */
  private syncLines(winner: Quote, lines: LineMarket[]): void {
    const fresh = new Set<string>();
    for (const l of lines) {
      const fields = derivedQuoteFields(winner.key, l.spec, winner.teamA, winner.teamB);
      fresh.add(l.marketId);
      if (this.lineMarkets.get(l.marketId) !== fields.key) this.removeLine(l.marketId);
      this.lineMarkets.set(l.marketId, fields.key);
      this.store.upsert({ ...winner, ...fields, oddsA: l.oddsA, oddsB: l.oddsB, suspended: l.suspended });
    }
    for (const marketId of this.eventLines.get(winner.key) ?? []) {
      if (!fresh.has(marketId)) this.removeLine(marketId);
    }
    this.eventLines.set(winner.key, fresh);
  }

  private removeLine(marketId: string): void {
    const key = this.lineMarkets.get(marketId);
    if (!key) return;
    this.lineMarkets.delete(marketId);
    this.store.remove(key);
  }

  private toQuote(m: ParsedMatch, key: string, pageUrl: string, now: number): Quote {
    return {
      key,
      eventKey: key,
      market: WINNER,
      book: 'thunderpick',
      marketId: m.id,
      game: m.game,
      league: m.league,
      eventName: m.league ? `${m.teamA} vs ${m.teamB} - ${m.league}` : `${m.teamA} vs ${m.teamB}`,
      teamA: m.teamA,
      teamB: m.teamB,
      startTime: m.startTime,
      oddsA: m.oddsA,
      oddsB: m.oddsB,
      suspended: m.suspended,
      url: this.matchUrl(m, pageUrl),
      updatedAt: now,
    };
  }

  private matchUrl(m: ParsedMatch, pageUrl: string): string {
    const harvested = this.links.get(m.id);
    if (harvested) return harvested;
    if (m.url?.startsWith('http')) return m.url;
    if (m.url?.startsWith('/')) return ORIGIN + m.url;
    if (this.opts.matchUrlTemplate) {
      return this.opts.matchUrlTemplate
        .replace('{slug}', encodeURIComponent(m.slug ?? m.id))
        .replace('{id}', encodeURIComponent(m.id))
        .replace('{game}', m.game);
    }
    // Formato do site: /esports/{modalidade}/{campeonato}/{idCampeonato}/{casa}-vs-{fora}/{idPartida}
    const segment = GAME_URL_SEGMENT[m.game];
    if (segment && m.league && m.competitionId) {
      return `${ORIGIN}/esports/${segment}/${slugify(m.league)}/${m.competitionId}/${slugify(m.teamA)}-vs-${slugify(m.teamB)}/${m.id}`;
    }
    return pageUrl;
  }

  private async capture(origin: string, payload: unknown): Promise<void> {
    if (!this.opts.captureDir) return;
    try {
      await mkdir(this.opts.captureDir, { recursive: true });
      const file = path.join(this.opts.captureDir, `thunderpick-${new Date().toISOString().slice(0, 10)}.ndjson`);
      await appendFile(file, JSON.stringify({ at: new Date().toISOString(), origin, payload }) + '\n');
    } catch (err) {
      log.warn('falha ao gravar captura', err);
    }
  }

  // ---------------------------------------------------------------- modo http

  /**
   * HTTP puro (impit): POST /api/matches com os gameIds. O Cloudflare só desafia a página/HTML;
   * a API responde 200 com o fingerprint de navegador, sem navegador e sem login.
   */
  private async runHttp(): Promise<void> {
    const gameIds = this.opts.gameIds?.length ? this.opts.gameIds : [6, 3, 4, 32, 23, 1, 2, 39, 41];
    const pageUrl = this.opts.pageUrls[0] ?? `${ORIGIN}/esports`;
    let failures = 0;
    this.state = 'connecting';
    while (!this.stopped) {
      const startedAt = Date.now();
      const r = await this.opts.http!.post(this.opts.apiUrl, JSON.stringify({ gameIds }), {
        origin: ORIGIN,
        referer: `${ORIGIN}/esports`,
      });
      this.net.record(r.status);
      if (r.status === 200) {
        try {
          const found = this.ingest(JSON.parse(r.text), pageUrl, 'http /api/matches');
          this.latency.add(Date.now() - startedAt);
          this.store.setAvailable('thunderpick', true);
          this.state = 'connected';
          this.detail = `API · ${this.store.count('thunderpick')} odds${found ? '' : ' · sem jogos agora'}`;
          failures = 0;
        } catch (err) {
          failures++;
          this.state = 'degraded';
          this.detail = (err as Error).message;
        }
      } else {
        failures++;
        this.state = failures >= 2 ? 'error' : 'degraded';
        this.detail = `HTTP ${r.status}`;
        if (r.status === 403 || r.status === 429) await this.opts.http!.reset();
        this.store.setAvailable('thunderpick', false);
      }
      await sleep(failures ? backoffDelay(failures - 1, this.opts.pollIntervalMs, 60_000) : this.opts.pollIntervalMs);
    }
  }

  private async runPolling(): Promise<void> {
    let attempt = 0;
    this.state = 'connecting';
    while (!this.stopped) {
      try {
        const res = await fetch(this.opts.apiUrl, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
        this.net.record(res.status);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.ingest(await res.json(), this.opts.pageUrls[0] ?? ORIGIN, `poll ${this.opts.apiUrl}`);
        attempt = 0;
        await sleep(this.opts.pollIntervalMs);
      } catch (err) {
        this.state = 'error';
        this.detail = (err as Error).message;
        this.store.setAvailable('thunderpick', false);
        const delay = backoffDelay(attempt++, this.opts.pollIntervalMs, 60_000);
        log.warn(`poll falhou, nova tentativa em ${delay}ms`, err);
        await sleep(delay);
      }
    }
  }
}

function gameFromUrl(url: string): Game | undefined {
  const g = detectGame(url.replace(/[-_/]/g, ' '));
  return g === 'other' ? undefined : g;
}
