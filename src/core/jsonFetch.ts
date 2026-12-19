import { Worker } from 'node:worker_threads';

/** Campos a manter: `true` = o valor inteiro; objeto = só esses campos dentro (arrays: em cada item). */
export type Keep = { [field: string]: true | Keep };

export interface JsonResponse<T> {
  status: number;
  statusText: string;
  ok: boolean;
  data?: T;
}

interface Reply {
  id: number;
  status?: number;
  statusText?: string;
  data?: unknown;
  error?: string;
}

/**
 * JSON grande baixado e lido fora do event loop: um worker faz o fetch e o parse e corta os campos
 * que ninguém usa. Para cá vem só o resultado (structured clone, bem menor). As páginas do Gamma da
 * Polymarket têm 10–17 MB (metade é a descrição dos mercados) e o parse no thread principal segurava
 * tudo por até ~250 ms a cada página, além de encher o GC de texto descartado.
 */
export class JsonFetchWorker {
  private worker?: Worker;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (r: JsonResponse<unknown>) => void; reject: (e: Error) => void }>();

  fetch<T>(url: string | URL, opts: { headers?: Record<string, string>; timeoutMs?: number; keep?: Keep } = {}): Promise<JsonResponse<T>> {
    const w = this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      // Com pedido no ar o worker segura o processo; ocioso, não (testes e encerramento).
      if (!this.pending.size) w.ref();
      this.pending.set(id, { resolve: resolve as (r: JsonResponse<unknown>) => void, reject });
      w.postMessage({ id, url: String(url), headers: opts.headers, timeoutMs: opts.timeoutMs ?? 30_000, keep: opts.keep });
    });
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = undefined;
    await w?.terminate();
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    // Nos testes (tsx) o módulo é o .ts e o worker herda o carregador; no build, o .js compilado.
    const file = import.meta.url.endsWith('.ts') ? './jsonFetch.worker.ts' : './jsonFetch.worker.js';
    const w = new Worker(new URL(file, import.meta.url));
    w.unref();
    w.on('message', (m: Reply) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (!this.pending.size) w.unref();
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve({ status: m.status!, statusText: m.statusText ?? '', ok: m.status! >= 200 && m.status! < 300, data: m.data });
    });
    // Worker caiu: os pedidos no ar falham (quem chamou tenta de novo) e o próximo sobe outro.
    const fail = (err: Error) => {
      if (this.worker === w) this.worker = undefined;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    w.on('error', fail);
    w.on('exit', (code) => fail(new Error(`worker do JSON saiu (código ${code})`)));
    this.worker = w;
    return w;
  }
}
