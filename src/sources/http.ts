import type { NetStats } from './netStats.js';

/** Erro HTTP com o status e, no 429, quanto esperar antes de tentar de novo. */
export type HttpError = Error & { status?: number; retryAfterMs?: number };

/** Espera pedida pelo `Retry-After` (segundos ou data HTTP); `fallbackMs` quando falta ou é inválido. */
export function retryAfterMs(header: string | null, fallbackMs: number, now = Date.now()): number {
  if (!header) return fallbackMs;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs > 0) return secs * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) && at > now ? at - now : fallbackMs;
}

export interface JsonClientOptions {
  /** Prefixo dos caminhos relativos */
  base?: string;
  /** Cabeçalhos de todos os pedidos (chave de API, user-agent…) */
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Contador de bloqueios/429 do painel de saúde */
  net?: NetStats;
  /** Rótulo do erro: por padrão o caminho sem a query */
  label?: (url: URL) => string;
  /** Respostas guardadas para pedidos condicionais (as URLs mais antigas saem primeiro) */
  maxCached?: number;
}

interface Cached {
  etag?: string;
  lastModified?: string;
  body: unknown;
}

/**
 * Cliente JSON das fontes HTTP, com as boas práticas num lugar só:
 * - conexões reaproveitadas (o `fetch` do Node mantém keep-alive por origem) e gzip/brotli
 *   negociados automaticamente;
 * - pedido condicional (`If-None-Match`/`If-Modified-Since`): com `304` o corpo não trafega nem é
 *   reinterpretado, e volta a última resposta;
 * - tempo limite por pedido e cancelamento de tudo no `close()` (parar a fonte não deixa pedido pendurado);
 * - erro padronizado com `status` e `retryAfterMs` para o laço da fonte decidir a espera.
 */
export class JsonClient {
  /** Duração do último pedido bem-sucedido (ms) */
  latencyMs: number | null = null;
  /** Respostas `304` desde o início (diagnóstico) */
  notModified = 0;
  private readonly cache = new Map<string, Cached>();
  private closer = new AbortController();

  constructor(private readonly opts: JsonClientOptions = {}) {}

  async get<T>(pathOrUrl: string | URL, init: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> {
    // Concatena (e não resolve) para manter um eventual caminho da base (`https://x.com/api` + `/v1/...`).
    const url = typeof pathOrUrl === 'string' && this.opts.base ? new URL(this.opts.base + pathOrUrl) : new URL(pathOrUrl);
    const key = url.href;
    const cached = this.cache.get(key);
    const headers: Record<string, string> = { accept: 'application/json', ...this.opts.headers, ...init.headers };
    if (cached?.etag) headers['if-none-match'] = cached.etag;
    else if (cached?.lastModified) headers['if-modified-since'] = cached.lastModified;

    const t0 = Date.now();
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.any([this.closer.signal, AbortSignal.timeout(init.timeoutMs ?? this.opts.timeoutMs ?? 30_000)]),
    });
    this.opts.net?.record(res.status);

    if (res.status === 304 && cached) {
      this.notModified++;
      this.latencyMs = Date.now() - t0;
      this.touch(key, cached);
      return cached.body as T;
    }
    if (!res.ok) {
      // Descarta o corpo do erro para a conexão voltar ao pool.
      await res.body?.cancel().catch(() => {});
      const label = this.opts.label?.(url) ?? url.pathname;
      const err = new Error(`${label}: HTTP ${res.status}`) as HttpError;
      err.status = res.status;
      if (res.status === 429) err.retryAfterMs = retryAfterMs(res.headers.get('retry-after'), 60_000);
      throw err;
    }
    const body = (await res.json()) as T;
    this.latencyMs = Date.now() - t0;
    const etag = res.headers.get('etag') ?? undefined;
    const lastModified = res.headers.get('last-modified') ?? undefined;
    if (etag || lastModified) this.touch(key, { etag, lastModified, body });
    else this.cache.delete(key);
    return body;
  }

  /** Cancela os pedidos em andamento (a fonte parou); o cliente pode ser usado de novo depois. */
  close(): void {
    this.closer.abort();
    this.closer = new AbortController();
    this.cache.clear();
  }

  private touch(key: string, entry: Cached): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
    const max = this.opts.maxCached ?? 64;
    while (this.cache.size > max) this.cache.delete(this.cache.keys().next().value!);
  }
}
