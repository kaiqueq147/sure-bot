// Worker de `jsonFetch.ts`: baixa, faz o parse e devolve só os campos pedidos.
// Sem imports relativos de propósito: roda direto do .ts nos testes (tsx/strip-types) e do .js no build.
import { parentPort } from 'node:worker_threads';

/** Campos a manter: `true` = o valor inteiro; objeto = só esses campos dentro (arrays: em cada item). */
type Keep = { [field: string]: true | Keep };

interface Job {
  id: number;
  url: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  keep?: Keep;
}

function pick(value: unknown, keep: Keep): unknown {
  if (Array.isArray(value)) return value.map((v) => pick(v, keep));
  if (!value || typeof value !== 'object') return value;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of Object.keys(keep)) {
    if (!(field in src)) continue;
    const rule = keep[field];
    out[field] = rule === true ? src[field] : pick(src[field], rule);
  }
  return out;
}

parentPort!.on('message', (job: Job) => {
  void (async () => {
    try {
      const res = await fetch(job.url, { headers: job.headers, signal: AbortSignal.timeout(job.timeoutMs) });
      if (!res.ok) {
        await res.body?.cancel();
        parentPort!.postMessage({ id: job.id, status: res.status, statusText: res.statusText });
        return;
      }
      const data: unknown = await res.json();
      parentPort!.postMessage({ id: job.id, status: res.status, statusText: res.statusText, data: job.keep ? pick(data, job.keep) : data });
    } catch (err) {
      parentPort!.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
    }
  })();
});
