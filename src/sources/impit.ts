import { createLogger, sleep } from "../core/logger.js";

/**
 * Cliente HTTP com fingerprint de navegador (impit) para as casas atrás de Cloudflare/Kasada.
 *
 * `fetch`/`curl` levam 403 pelo fingerprint TLS/JA3+HTTP2; o impit imita um Chrome real. Uma
 * requisição por vez, com intervalo mínimo, e `reset()` renova a sessão após uma recusa.
 */

type ImpitResponse = {
  status: number;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
};
type ImpitLike = {
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; timeout?: number },
  ) => Promise<ImpitResponse>;
};

async function loadImpit(): Promise<new (opts: Record<string, unknown>) => ImpitLike> {
  try {
    const mod = await import("impit");
    return mod.Impit as unknown as new (opts: Record<string, unknown>) => ImpitLike;
  } catch {
    throw new Error("impit não instalado. Rode: npm i impit");
  }
}

export interface HttpClientOptions {
  /** Perfil de navegador imitado (ex.: "chrome131"); vazio = sem impersonação */
  browser?: string;
  /** Proxy http/socks (residencial/móvel) quando o IP do servidor é bloqueado */
  proxyUrl?: string;
  /** Intervalo mínimo entre duas requisições (ms) */
  minGapMs?: number;
  timeoutMs?: number;
  /** Cabeçalhos fixos de todas as requisições */
  headers?: Record<string, string>;
  /** Sem fila: as requisições saem juntas (API sem WAF sensível a rajada, ex.: Sofascore ao vivo) */
  parallel?: boolean;
  /** Até N requisições ao mesmo tempo (as outras esperam a vez); sem isso, uma por vez */
  concurrency?: number;
}

export interface HttpResponse {
  status: number;
  text: string;
  retryAfter?: string | null;
  /** ETag da resposta (para pedir de novo com If-None-Match e receber 304 sem corpo) */
  etag?: string | null;
}

export class HttpClient {
  private client?: ImpitLike;
  private creating?: Promise<ImpitLike>;
  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  private active = 0;
  private waiting: Array<() => void> = [];
  private readonly logger;

  constructor(private readonly opts: HttpClientOptions, label = "http") {
    this.logger = createLogger(label);
  }

  private async ensure(): Promise<ImpitLike> {
    if (this.client) return this.client;
    this.creating ??= (async () => {
      const Impit = await loadImpit();
      return new Impit({
        ...(this.opts.browser ? { browser: this.opts.browser } : {}),
        ...(this.opts.proxyUrl ? { proxyUrl: this.opts.proxyUrl } : {}),
        timeout: this.opts.timeoutMs ?? 30_000,
        ...(this.opts.headers ? { headers: this.opts.headers } : {}),
      });
    })().finally(() => (this.creating = undefined));
    this.client = await this.creating;
    return this.client;
  }

  /** Descarta a conexão (cookies/token velhos); a próxima requisição recria. */
  async reset(): Promise<void> {
    this.client = undefined;
  }

  request(method: string, url: string, init: { headers?: Record<string, string>; body?: string } = {}): Promise<HttpResponse> {
    const run = async (): Promise<HttpResponse> => {
      const client = await this.ensure();
      const gap = this.opts.minGapMs ?? 0;
      const wait = this.lastAt + gap - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      try {
        const res = await client.fetch(url, {
          method,
          headers: { accept: "application/json", ...this.opts.headers, ...init.headers },
          body: init.body,
        });
        return { status: res.status, text: await res.text(), retryAfter: res.headers.get("retry-after"), etag: res.headers.get("etag") };
      } catch (err) {
        this.logger.warn(`requisição falhou (${method} ${url})`, err);
        return { status: 0, text: err instanceof Error ? err.message : String(err) };
      }
    };
    if (this.opts.parallel) return run();
    const n = this.opts.concurrency ?? 1;
    if (n > 1) return this.slot(n, run);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** Roda `fn` quando houver vaga entre as `n` simultâneas. */
  private async slot<T>(n: number, fn: () => Promise<T>): Promise<T> {
    if (this.active >= n) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  get(url: string, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.request("GET", url, { headers });
  }

  post(url: string, body: string, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.request("POST", url, { headers: { "content-type": "application/json", ...headers }, body });
  }
}
