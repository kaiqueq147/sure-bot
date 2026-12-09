import { createLogger, sleep } from '../core/logger.js';
import { connectBrowser, pageFor, type Browser, type CdpBrowserOptions, type Page } from './cdpBrowser.js';

/**
 * Consultas GraphQL da Stake feitas pela aba da Stake no navegador compartilhado (o mesmo das
 * aumentadas). De fora do navegador o anti-bot (Kasada) responde 403; o fetch da própria página
 * leva o token dele. As consultas saem uma por vez, com um intervalo mínimo entre elas.
 */
export interface StakePageResponse {
  status: number;
  text: string;
  retryAfter?: string | null;
}

export class StakePageTransport {
  private browser?: Browser;
  private page?: Page;
  private connecting?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  private readonly log = createLogger('stake-browser');

  constructor(
    private readonly opts: CdpBrowserOptions & {
      /** Caminho do GraphQL no site (o mesmo que o site usa) */
      path: string;
      lang: string;
      /** Intervalo mínimo entre duas consultas (ms) */
      minGapMs: number;
    },
  ) {}

  private async connect(): Promise<void> {
    this.browser = await connectBrowser(this.opts, (err) => this.log.warn(`não abriu o navegador (${this.opts.browserPath})`, err));
    this.browser.on('disconnected', () => {
      this.browser = undefined;
      this.page = undefined;
    });
    this.page = await pageFor(this.browser, /stake\.com/, this.opts.startUrl);
    // O script do Kasada precisa rodar antes da primeira consulta.
    await sleep(5_000);
  }

  private async ensure(): Promise<void> {
    if (this.browser && this.page && !this.page.isClosed()) return;
    this.connecting ??= this.connect().finally(() => (this.connecting = undefined));
    await this.connecting;
  }

  /** Recarrega a aba (novo token do anti-bot) depois de uma recusa. */
  async reset(): Promise<void> {
    try {
      await this.page?.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await sleep(5_000);
    } catch {
      this.page = undefined;
    }
  }

  post(body: { query: string; operationName: string; variables?: Record<string, unknown> }): Promise<StakePageResponse> {
    const run = async (): Promise<StakePageResponse> => {
      await this.ensure();
      const wait = this.lastAt + this.opts.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      return (await this.page.evaluate(
        async ({ path, lang, body }: { path: string; lang: string; body: { query: string; operationName: string; variables?: Record<string, unknown> } }) => {
          try {
            const res = await fetch(path, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-language': lang,
                'x-operation-name': body.operationName,
                'x-operation-type': 'query',
              },
              body: JSON.stringify(body),
            });
            return { status: res.status, text: await res.text(), retryAfter: res.headers.get('retry-after') };
          } catch (e) {
            return { status: 0, text: String(e) };
          }
        },
        { path: this.opts.path, lang: this.opts.lang, body },
      )) as StakePageResponse;
    };
    // Uma consulta por vez (os três ciclos da fonte dividem a mesma aba).
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
