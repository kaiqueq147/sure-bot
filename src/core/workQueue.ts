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

const queue: Array<(() => void) | undefined> = [];
let head = 0;
let scheduled = false;

export function queueWork(task: () => void): void {
  queue.push(task);
  if (!scheduled) {
    scheduled = true;
    setImmediate(drain);
  }
}

function drain(): void {
  const start = performance.now();
  while (head < queue.length) {
    const task = queue[head]!;
    queue[head++] = undefined;
    try {
      task();
    } catch (err) {
      // Uma tarefa com erro não pode travar a fila (os motores parariam de avaliar).
      log.error('tarefa da fila falhou', err instanceof Error ? err.stack : err);
    }
    if (performance.now() - start >= SLICE_MS) break;
  }
  if (head < queue.length) {
    // Compacta de vez em quando: a fila não cresce para sempre com as posições já rodadas.
    if (head > 1024) {
      queue.splice(0, head);
      head = 0;
    }
    setImmediate(drain);
    return;
  }
  queue.length = 0;
  head = 0;
  scheduled = false;
}
