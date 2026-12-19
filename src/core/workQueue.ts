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
    if (end - t >= SLOW_MS) slow(label ?? 'sem rótulo', end - t);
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

/** Tarefa que segurou o event loop: é por aqui que se descobre o próximo gargalo. */
function slow(label: string, ms: number): void {
  const now = Date.now();
  if (now - (slowLoggedAt.get(label) ?? 0) < SLOW_LOG_EVERY_MS) return;
  slowLoggedAt.set(label, now);
  log.warn(`tarefa lenta: ${label} ${Math.round(ms)} ms`);
}
