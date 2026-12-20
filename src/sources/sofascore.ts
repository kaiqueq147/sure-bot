import { createLogger } from '../core/logger.js';
import type { HttpClient } from './impit.js';

const log = createLogger('sofascore');

/**
 * Sofascore: estatísticas de todos os esportes e dos eSports (jogos dos times, jogo a jogo dos
 * jogadores, mapas dos eSports).
 *
 * A API (`www.sofascore.com/api/v1`) pede o cabeçalho `X-Captcha` com um JWT de 60 min, preso ao
 * IP e ao cliente que o pediu. Para conseguir o JWT: resolver o Turnstile da página de captcha
 * (2captcha, `TurnstileTaskProxyless`) e trocar a resposta em `POST /token/captcha`. O mesmo
 * `HttpClient` (mesma sessão impit) faz a troca e as consultas.
 */

export const SOFA_API = 'https://www.sofascore.com/api/v1/';
const SITEKEY = '0x4AAAAAADcoqB6O4KpaoADv';
const CAPTCHA_PAGE = 'https://www.sofascore.com/captcha.html?redirectUrl=https%3A%2F%2Fwww.sofascore.com%2F';
const TWOCAPTCHA = 'https://api.2captcha.com/';

export interface SofaTeam {
  id: number;
  name: string;
  nameCode?: string;
  sport?: { slug?: string };
}

export interface SofaScore {
  current?: number;
  display?: number;
  /** Placar de cada tempo/quarto/set */
  period1?: number;
  period2?: number;
  period3?: number;
  period4?: number;
  /** Futebol: placar dos 90 minutos (sem prorrogação) */
  normaltime?: number;
}

/** `event/{id}/statistics`: períodos ALL, 1ST, 2ND com os números de cada time. */
export interface SofaEventStats {
  statistics?: Array<{ period: string; groups?: Array<{ statisticsItems?: Array<{ key: string; homeValue?: number; awayValue?: number }> }> }>;
}

export interface SofaEvent {
  id: number;
  startTimestamp: number;
  status?: { type?: string; description?: string };
  homeTeam: SofaTeam;
  awayTeam: SofaTeam;
  homeScore?: SofaScore;
  awayScore?: SofaScore;
  tournament?: { name?: string; category?: { name?: string; slug?: string }; uniqueTournament?: { name?: string } };
  slug?: string;
}

export interface SofaSearchHit {
  type: string;
  entity: { id: number; name: string; slug?: string; sport?: { slug?: string }; team?: SofaTeam };
}

export interface SofaPlayerEvents {
  events?: SofaEvent[];
  statisticsMap?: Record<string, Record<string, number>>;
  playedForTeamMap?: Record<string, number>;
}

/** Turnstile resolvido pelo 2captcha (o token vale uns minutos). */
async function solveTurnstile(key: string, signal?: AbortSignal): Promise<string> {
  const post = async (method: string, body: unknown) => {
    const r = await fetch(TWOCAPTCHA + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    return (await r.json()) as { errorId?: number; errorCode?: string; taskId?: number; status?: string; solution?: { token?: string } };
  };
  const created = await post('createTask', { clientKey: key, task: { type: 'TurnstileTaskProxyless', websiteURL: CAPTCHA_PAGE, websiteKey: SITEKEY } });
  if (created.errorId || !created.taskId) throw new Error(`2captcha recusou a tarefa: ${created.errorCode ?? 'sem id'}`);
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 5_000));
    const r = await post('getTaskResult', { clientKey: key, taskId: created.taskId });
    if (r.errorId) throw new Error(`2captcha falhou: ${r.errorCode}`);
    if (r.status === 'ready' && r.solution?.token) return r.solution.token;
  }
  throw new Error('2captcha demorou demais');
}

const jwtExp = (jwt: string): number => {
  try {
    return (JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as { exp?: number }).exp! * 1000;
  } catch {
    return Date.now() + 30 * 60_000;
  }
};

export class Sofascore {
  private token?: { jwt: string; exp: number };
  private getting?: Promise<string>;
  private failedAt = 0;
  private readonly cache = new Map<string, { at: number; value: unknown; etag?: string }>();
  private solves = 0;

  constructor(
    private readonly http: HttpClient,
    private readonly captchaKey: string,
  ) {}

  /** Quantos captchas foram resolvidos desde que o servidor subiu. */
  get captchas(): number {
    return this.solves;
  }

  private async jwt(force = false): Promise<string> {
    if (!force && this.token && this.token.exp - Date.now() > 2 * 60_000) return this.token.jwt;
    // Falhou há pouco: não gasta captcha em sequência.
    if (Date.now() - this.failedAt < 5 * 60_000) throw new Error('sofascore: token indisponível (falhou há pouco)');
    this.getting ??= (async () => {
      try {
        const answer = await solveTurnstile(this.captchaKey);
        this.solves++;
        const r = await this.http.post(`${SOFA_API}token/captcha`, JSON.stringify({ response: answer, provider: 'turnstile' }), {
          origin: 'https://www.sofascore.com',
          referer: CAPTCHA_PAGE,
        });
        const jwt = r.status === 200 ? (JSON.parse(r.text) as { token?: string }).token : undefined;
        if (!jwt) throw new Error(`token/captcha respondeu ${r.status}: ${r.text.slice(0, 120)}`);
        this.token = { jwt, exp: jwtExp(jwt) };
        log.info(`token novo (vale até ${new Date(this.token.exp).toISOString()})`);
        return jwt;
      } catch (err) {
        this.failedAt = Date.now();
        log.warn('não consegui o token do Sofascore', err);
        throw err;
      } finally {
        this.getting = undefined;
      }
    })();
    return this.getting;
  }

  /** GET na API com cache (`ttl` ms). 404 vira null; 403 pede token novo uma vez. */
  async get<T>(path: string, ttl: number): Promise<T | null> {
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.at < ttl) return hit.value as T | null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const jwt = await this.jwt(attempt > 0);
      // Já tem a resposta: pede com If-None-Match; sem mudança vem 304 sem corpo.
      const r = await this.http.get(SOFA_API + path, { 'x-captcha': jwt, referer: 'https://www.sofascore.com/', accept: '*/*', ...(hit?.etag ? { 'if-none-match': hit.etag } : {}) });
      if (r.status === 403 && attempt === 0) {
        this.token = undefined;
        continue;
      }
      if (r.status === 304 && hit) {
        hit.at = Date.now();
        return hit.value as T | null;
      }
      if (r.status === 200 || r.status === 404) {
        let value: T | null = null;
        try {
          value = r.status === 200 ? (JSON.parse(r.text) as T) : null;
        } catch {
          value = null;
        }
        this.cache.set(path, { at: Date.now(), value, ...(r.status === 200 && r.etag ? { etag: r.etag } : {}) });
        if (this.cache.size > 5000) for (const k of [...this.cache.keys()].slice(0, 1000)) this.cache.delete(k);
        return value;
      }
      log.debug(`${path}: HTTP ${r.status}`);
      return hit ? (hit.value as T | null) : null;
    }
    return null;
  }

  async search(q: string): Promise<SofaSearchHit[]> {
    const r = await this.get<{ results?: SofaSearchHit[] }>(`search/all?q=${encodeURIComponent(q)}&page=0`, 24 * 3_600_000);
    return r?.results ?? [];
  }

  /** Últimos jogos do time (ou do tenista), mais recente primeiro, só os terminados. */
  async teamEvents(teamId: number): Promise<SofaEvent[]> {
    const r = await this.get<{ events?: SofaEvent[] }>(`team/${teamId}/events/last/0`, 3 * 3_600_000);
    return (r?.events ?? []).filter((e) => e.status?.type === 'finished').sort((a, b) => b.startTimestamp - a.startTimestamp);
  }

  /** Estatísticas do jogo (chutes, escanteios, cartões...). Jogo terminado não muda: cache longo. */
  async eventStats(eventId: number): Promise<SofaEventStats | null> {
    return this.get<SofaEventStats>(`event/${eventId}/statistics`, 7 * 86_400_000);
  }

  /** Narração lance a lance (escanteios, impedimentos com o minuto). Só nas ligas com narração; jogo terminado não muda. */
  async eventComments<T = unknown>(eventId: number, ttl = 7 * 86_400_000): Promise<T[] | null> {
    const r = await this.get<{ comments?: T[] }>(`event/${eventId}/comments`, ttl);
    return r?.comments ?? null;
  }

  /** Lances do jogo (gols com o placar depois, cartões) com o minuto. */
  async eventIncidents<T = unknown>(eventId: number, ttl = 7 * 86_400_000): Promise<T[] | null> {
    const r = await this.get<{ incidents?: T[] }>(`event/${eventId}/incidents`, ttl);
    return r?.incidents ?? null;
  }

  async playerEvents(playerId: number): Promise<SofaPlayerEvents | null> {
    return this.get<SofaPlayerEvents>(`player/${playerId}/events/last/0`, 3 * 3_600_000);
  }

  /**
   * Próximos jogos do time (o endpoint do jogador vem vazio quando ele está lesionado), para saber se
   * o jogador está na lista de desfalques.
   */
  async teamNext(teamId: number): Promise<{ events?: SofaEvent[] } | null> {
    return this.get<{ events?: SofaEvent[] }>(`team/${teamId}/events/next/0`, 10 * 60_000);
  }

  /** Estatísticas do jogador num jogo (jogo terminado não muda: cache longo). */
  async playerEventStats(eventId: number, playerId: number): Promise<Record<string, number> | null> {
    const r = await this.get<{ statistics?: Record<string, number> }>(`event/${eventId}/player/${playerId}/statistics`, 7 * 86_400_000);
    return r?.statistics ?? null;
  }
}
