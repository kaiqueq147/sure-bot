import { createLogger } from './logger.js';

const log = createLogger('fila');

/**
 * Fila do trabalho pesado dos motores (repareamento, varreduras, avaliação, EV).
 *
 * Timers que vencem juntos rodam todos na mesma fase do event loop, sem atender a rede no meio:
 * 91 motores varrendo no mesmo segundo, ou uma dúzia repareando junta, seguravam cada requisição
 * HTTP e cada mensagem do WebSocket por até meio segundo. Aqui cada volta do loop (setImmediate)
 * roda tarefas até gastar `SLICE_MS` e devolve a vez: entre uma volta e outra o Node atende o que
 * chegou. A ordem das tarefas é a de chegada; tarefa longa roda sozinha na volta dela.
 */
export const SLICE_MS = 8;

/** Tarefa que passa disto vai para o log (no máximo uma vez por minuto por rótulo). */
const SLOW_MS = 250;
const SLOW_LOG_EVERY_MS = 60_000;

const queue: Array<(() => void) | undefined> = [];
const labels: Array<string | undefined> = [];
let head = 0;
let scheduled = false;
const slowLoggedAt = new Map<string, number>();

/** Tempo da fila por rótulo (rota `/internal/perf`): tarefas, ms somados, a maior e quantas passaram de 50 ms. */
export interface WorkStats {
  n: number;
  ms: number;
  max: number;
  over50: number;
}
const stats = new Map<string, WorkStats>();
let statsSince = Date.now();

/** `label` identifica a tarefa no aviso de tarefa lenta (ex.: "rematch polymarket×duel"). */
export function queueWork(task: () => void, label?: string): void {
  queue.push(task);
  labels.push(label);
  if (!scheduled) {
    scheduled = true;
    setImmediate(drain);
  }
}

function drain(): void {
  const start = performance.now();
  let t = start;
  while (head < queue.length) {
    const task = queue[head]!;
    const label = labels[head];
    queue[head] = undefined;
    labels[head++] = undefined;
    try {
      task();
    } catch (err) {
      // Uma tarefa com erro não pode travar a fila (os motores parariam de avaliar).
      log.error(`tarefa da fila falhou${label ? ` (${label})` : ''}`, err instanceof Error ? err.stack : err);
    }
    const end = performance.now();
    recordTime(label ?? 'sem rótulo', end - t);
    t = end;
    if (end - start >= SLICE_MS) break;
  }
  if (head < queue.length) {
    // Compacta de vez em quando: a fila não cresce para sempre com as posições já rodadas.
    if (head > 1024) {
      queue.splice(0, head);
      labels.splice(0, head);
      head = 0;
    }
    setImmediate(drain);
    return;
  }
  queue.length = 0;
  labels.length = 0;
  head = 0;
  scheduled = false;
}

/**
 * Trabalho síncrono medido (tarefa da fila, rota da API, snapshot do painel): entra nas contas de
 * `/internal/perf` e, se passou de `SLOW_MS`, no aviso de tarefa lenta.
 */
export function recordTime(label: string, ms: number): void {
  let s = stats.get(label);
  if (!s) stats.set(label, (s = { n: 0, ms: 0, max: 0, over50: 0 }));
  s.n++;
  s.ms += ms;
  if (ms > s.max) s.max = ms;
  if (ms >= 50) s.over50++;
  if (ms >= SLOW_MS) slow(label, ms);
}

/**
 * Tempo da fila desde a última leitura com `reset`: total e os rótulos que mais ocuparam (os
 * motores somam ~270 rótulos; os `top` maiores bastam para achar o gargalo).
 */
export function workStats(reset = false, top = 25): { sinceMs: number; tasks: number; busyMs: number; labels: Array<WorkStats & { label: string }> } {
  let tasks = 0;
  let busyMs = 0;
  const labels: Array<WorkStats & { label: string }> = [];
  for (const [label, s] of stats) {
    tasks += s.n;
    busyMs += s.ms;
    labels.push({ label, ...s });
  }
  labels.sort((a, b) => b.ms - a.ms);
  const out = { sinceMs: Date.now() - statsSince, tasks, busyMs, labels: labels.slice(0, top) };
  if (reset) {
    stats.clear();
    statsSince = Date.now();
  }
  return out;
}

/**
 * Para laços longos dentro de funções async (fora da fila): `await breathe()` devolve a vez ao
 * event loop quando o trecho síncrono passou de `ms`, e não custa nada antes disso.
 *
 *     const breathe = breather();
 *     for (const ev of events) { ...; await breathe(); }
 */
export function breather(ms = SLICE_MS): () => Promise<void> | undefined {
  let since = performance.now();
  const resume = (done: () => void) => () => {
    since = performance.now();
    done();
  };
  return () => (performance.now() - since < ms ? undefined : new Promise<void>((r) => setImmediate(resume(r))));
}

/** Tarefa que segurou o event loop: é por aqui que se descobre o próximo gargalo. */
function slow(label: string, ms: number): void {
  const now = Date.now();
  if (now - (slowLoggedAt.get(label) ?? 0) < SLOW_LOG_EVERY_MS) return;
  slowLoggedAt.set(label, now);
  log.warn(`tarefa lenta: ${label} ${Math.round(ms)} ms`);
}
