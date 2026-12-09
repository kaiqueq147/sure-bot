import { createLogger, sleep } from "../core/logger.js";

/** Resposta crua de uma consulta à Stake (status, corpo e Retry-After). */
export interface StakePageResponse {
  status: number;
  text: string;
  retryAfter?: string | null;
}

/**
 * Consultas GraphQL da Stake por HTTP puro, sem navegador.
 *
 * A Stake põe o `/_api/graphql` atrás da Cloudflare/Kasada: `fetch`/`curl` comuns levam 403
 * "ip-blocked" por causa do fingerprint TLS/HTTP2. O `impit` imita o fingerprint de um navegador
 * real (TLS/JA3, HTTP2, cabeçalhos), então a consulta passa como se viesse da própria aba.
 *
 * Se o IP do servidor estiver bloqueado por região/ASN (datacenter), defina `STAKE_PROXY_URL`
 * com um proxy residencial/móvel; o `impit` aceita http(s)/socks.
 */

type ImpitLike = {
  fetch: (
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body: string;
      timeout?: number;
    },
  ) => Promise<{ status: number; text: () => Promise<string>; headers: { get: (name: string) => string | null } }>;
};

async function loadImpit(): Promise<new (opts: Record<string, unknown>) => ImpitLike> {
  // Import dinâmico: se o binário nativo faltar, o erro só aparece quando a fonte é usada.
  try {
    const mod = await import("impit");
    return mod.Impit as unknown as new (opts: Record<string, unknown>) => ImpitLike;
  } catch {
    throw new Error("impit não instalado. Rode: npm i impit");
  }
}

export interface StakeHttpOptions {
  /** Endpoint do GraphQL da Stake */
  url: string;
  lang: string;
  /** Perfil de navegador imitado (ex.: "chrome131"); vazio = sem impersonação */
  browser: string;
  /** Intervalo mínimo entre duas consultas (ms) */
  minGapMs: number;
  /** Proxy opcional (residencial/móvel) para IPs de datacenter bloqueados */
  proxyUrl?: string;
  /** Cabeçalhos extras, como um `x-access-token` de sessão */
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export class StakeHttpTransport {
  private client?: ImpitLike;
  private creating?: Promise<ImpitLike>;
  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  private readonly log = createLogger("stake-http");

  constructor(private readonly opts: StakeHttpOptions) {}

  private async ensure(): Promise<ImpitLike> {
    if (this.client) return this.client;
    this.creating ??= (async () => {
      const Impit = await loadImpit();
      return new Impit({
        ...(this.opts.browser ? { browser: this.opts.browser } : {}),
        ...(this.opts.proxyUrl ? { proxyUrl: this.opts.proxyUrl } : {}),
        timeout: this.opts.timeoutMs ?? 25_000,
        ...(this.opts.headers && Object.keys(this.opts.headers).length ? { headers: this.opts.headers } : {}),
      });
    })().finally(() => (this.creating = undefined));
    this.client = await this.creating;
    return this.client;
  }

  /** Descarta a conexão atual (cookies/token velhos) depois de uma recusa; a próxima recria. */
  async reset(): Promise<void> {
    this.client = undefined;
  }

  post(body: { query: string; operationName: string; variables?: Record<string, unknown> }): Promise<StakePageResponse> {
    const run = async (): Promise<StakePageResponse> => {
      const client = await this.ensure();
      const wait = this.lastAt + this.opts.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      try {
        const res = await client.fetch(this.opts.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "x-language": this.opts.lang,
            "x-operation-name": body.operationName,
            "x-operation-type": "query",
            origin: new URL(this.opts.url).origin,
            referer: `${new URL(this.opts.url).origin}/`,
            ...this.opts.headers,
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, text: await res.text(), retryAfter: res.headers.get("retry-after") };
      } catch (err) {
        this.log.warn("consulta HTTP falhou", err);
        return { status: 0, text: err instanceof Error ? err.message : String(err) };
      }
    };
    // Uma consulta por vez: os três ciclos da fonte dividem a mesma conexão.
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
