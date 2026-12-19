import { constants, monitorEventLoopDelay, PerformanceObserver, type IntervalHistogram } from 'node:perf_hooks';
import { workStats } from './workQueue.js';

/**
 * Termômetro do processo para a rota `/internal/perf`: atraso do event loop, pausas do GC e o tempo
 * da fila de trabalho por rótulo. Medir pelo inspector em produção exigia `Runtime.queryObjects`,
 * que varre o heap inteiro (~1,3 GB) e congelava o processo por ~8 s a cada medida.
 */

/** Resolução do histograma do event loop; o valor medido inclui ela (descontada na leitura). */
const RESOLUTION_MS = 10;

let loop: IntervalHistogram | undefined;
let gcObserver: PerformanceObserver | undefined;
let since = Date.now();

interface GcStats {
  n: number;
  ms: number;
  max: number;
}
const gc = new Map<string, GcStats>();

const GC_KINDS: Record<number, string> = {
  [constants.NODE_PERFORMANCE_GC_MINOR]: 'minor',
  [constants.NODE_PERFORMANCE_GC_MAJOR]: 'major',
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: 'incremental',
  [constants.NODE_PERFORMANCE_GC_WEAKCB]: 'weakcb',
};

export function startPerfStats(): void {
  if (loop) return;
  loop = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  loop.enable();
  gcObserver = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const kind = GC_KINDS[(e as { detail?: { kind?: number } }).detail?.kind ?? -1] ?? 'outro';
      let s = gc.get(kind);
      if (!s) gc.set(kind, (s = { n: 0, ms: 0, max: 0 }));
      s.n++;
      s.ms += e.duration;
      if (e.duration > s.max) s.max = e.duration;
    }
  });
  gcObserver.observe({ entryTypes: ['gc'] });
}

export function stopPerfStats(): void {
  loop?.disable();
  loop = undefined;
  gcObserver?.disconnect();
  gcObserver = undefined;
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** Números desde a última leitura com `reset` (ms, uma casa). */
export function perfSnapshot(reset = false): unknown {
  const h = loop;
  const late = (ns: number): number => round(Math.max(0, ns / 1e6 - RESOLUTION_MS));
  const mem = process.memoryUsage();
  const work = workStats(reset);
  const out = {
    sinceS: round((Date.now() - since) / 1000),
    loop: h && { p50: late(h.percentile(50)), p90: late(h.percentile(90)), p99: late(h.percentile(99)), max: late(h.max), samples: h.count },
    gc: Object.fromEntries([...gc].map(([k, s]) => [k, { n: s.n, ms: round(s.ms), max: round(s.max) }])),
    queue: {
      sinceS: round(work.sinceMs / 1000),
      tasks: work.tasks,
      busyMs: round(work.busyMs),
      labels: work.labels.map((l) => ({ label: l.label, n: l.n, ms: round(l.ms), max: round(l.max), over50: l.over50 })),
    },
    memoryMB: { rss: Math.round(mem.rss / 2 ** 20), heapUsed: Math.round(mem.heapUsed / 2 ** 20), heapTotal: Math.round(mem.heapTotal / 2 ** 20) },
  };
  if (reset) {
    h?.reset();
    gc.clear();
    since = Date.now();
  }
  return out;
}
