import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.js';
import { runDesktopQuest } from './desktop.js';
import {
  isActionable,
  isClaimed,
  isCompleted,
  isEnrolled,
  claimReward,
  enrollQuest,
  processQuest,
  questName,
  secondsDone,
  secondsNeeded,
  taskType,
} from './quests.js';

const log = createLogger('runner');
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

const ENROLL_COOLDOWN_MS = 3 * 60 * 1000;
const RETRY_COOLDOWN_MS = 60 * 1000;
// Resgate que falhou: 2, 4, 8, 16, 30 min (antes era sempre 10 min).
const CLAIM_RETRY_MS = 2 * 60 * 1000;
const MAX_WAIT_MS = 8 * 60 * 1000;

const isFatal = (err) => err?.name === 'AuthError' || err?.name === 'VerificationRequired';

function emptyState() {
  return { handled: [], retryAt: {}, tries: {} };
}

export class Farmer {
  #stop = new AbortController();
  #tasks = new Set();
  #claimQueue = [];
  #claimWorker = null;

  constructor(api, config, signal, emit = null) {
    this.api = api;
    this.config = config;
    this.signal = AbortSignal.any(
      [signal, api.verificationSignal, this.#stop.signal].filter(Boolean)
    );
    this.emit = emit;
    this.running = new Set();
    this.claiming = new Set();
    this.fatal = null;
    this.state = emptyState();
    this.#loadState();
  }

  #loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.config.stateFile, 'utf8'));
      this.state = { ...emptyState(), ...raw };
      this.state.handled = Array.isArray(this.state.handled)
        ? [...new Set(this.state.handled)].slice(-500)
        : [];
    } catch {
      /* sem estado anterior */
    }
  }

  #saveState() {
    try {
      fs.mkdirSync(path.dirname(this.config.stateFile), { recursive: true });
      fs.writeFileSync(this.config.stateFile, JSON.stringify(this.state, null, 2));
    } catch (err) {
      log.debug(`não consegui salvar o estado: ${err.message}`);
    }
  }

  #ctx() {
    const ctx = {
      config: this.config,
      dryRun: this.config.dryRun,
      claim: this.config.claim,
      signal: this.signal,
      log,
      emit: this.emit,
      // O resgate ao fim da missão entra na mesma fila dos pendentes: um por vez, sem duplicar.
      onClaimable: (quest) => this.#enqueueClaim(quest),
    };
    if (this.config.desktopMode && !['api', 'off'].includes(this.config.desktopMode)) {
      ctx.desktopRun = (quest) => runDesktopQuest(this.api, quest, ctx);
    }
    return ctx;
  }

  /** Roda em segundo plano, sem segurar a varredura; erro fatal para o farmer todo. */
  #spawn(promise) {
    const task = promise
      .catch((err) => {
        if (isFatal(err)) this.#fail(err);
        else log.error(err.message);
      })
      .finally(() => this.#tasks.delete(task));
    this.#tasks.add(task);
    return task;
  }

  #fail(err) {
    if (!this.fatal) this.fatal = err;
    this.#stop.abort(err);
  }

  /** Espera tudo o que está em andamento (missões e resgates). */
  async drain() {
    while (this.#tasks.size) await Promise.all([...this.#tasks]);
    if (this.fatal) throw this.fatal;
  }

  tally(quests) {
    const now = Date.now();
    const active = quests.filter((q) => isActionable(q, now));
    const remaining = active.filter((q) => !isCompleted(q));
    return {
      total: active.length,
      completed: active.filter((q) => isCompleted(q)).length,
      left: remaining.length,
    };
  }

  // ---- resgates -------------------------------------------------------------------

  #enqueueClaim(quest) {
    if (!this.config.claim || this.claiming.has(quest.id)) return;
    this.claiming.add(quest.id);
    this.#claimQueue.push(quest);
    if (!this.#claimWorker) this.#claimWorker = this.#spawn(this.#runClaims());
  }

  async #runClaims() {
    try {
      await this.#drainClaimQueue();
    } finally {
      this.#claimWorker = null;
      if (this.#claimQueue.length) {
        // Algo entrou na fila enquanto este worker fechava: abre outro, ou libera se parou.
        if (this.signal.aborted) for (const q of this.#claimQueue.splice(0)) this.claiming.delete(q.id);
        else this.#claimWorker = this.#spawn(this.#runClaims());
      }
    }
  }

  async #drainClaimQueue() {
    let first = true;
    while (this.#claimQueue.length && !this.signal.aborted) {
      if (!first) await sleep(this.config.claimGapMs, this.signal);
      first = false;
      const quest = this.#claimQueue.shift();
      const key = `claim:${quest.id}`;
      try {
        log.info(`resgatando recompensa: ${questName(quest)}`);
        const claimed = await claimReward(this.api, quest, this.#ctx());
        if (claimed) {
          delete this.state.tries[key];
          delete this.state.retryAt[key];
        } else {
          const tries = (this.state.tries[key] ?? 0) + 1;
          this.state.tries[key] = tries;
          const wait = Math.min(MAX_WAIT_MS, CLAIM_RETRY_MS * 2 ** Math.min(tries - 1, 8));
          this.state.retryAt[key] = Date.now() + wait;
          log.warn(`resgate de "${questName(quest)}" fica para daqui ${Math.ceil(wait / 60_000)} min`);
        }
      } catch (err) {
        if (isFatal(err)) throw err;
        log.error(`erro no resgate de "${questName(quest)}": ${err.message}`);
        this.state.retryAt[key] = Date.now() + CLAIM_RETRY_MS;
      } finally {
        this.claiming.delete(quest.id);
        this.#saveState();
      }
    }
  }

  // ---- missões --------------------------------------------------------------------

  #record(quest, outcome, ctx) {
    if (outcome === 'deferred') {
      this.state.retryAt[quest.id] =
        Date.now() + Math.min(15 * 60_000, Math.max(60_000, ctx.deferWaitMs ?? 60_000));
    } else if (outcome === 'done') {
      this.state.handled.push(quest.id);
      delete this.state.tries[quest.id];
    } else {
      const tries = (this.state.tries[quest.id] ?? 0) + 1;
      this.state.tries[quest.id] = tries;
      const wait = outcome === 'unsupported'
        ? MAX_WAIT_MS
        : Math.min(MAX_WAIT_MS, RETRY_COOLDOWN_MS * 2 ** Math.min(tries - 1, 8));
      this.state.retryAt[quest.id] = Date.now() + wait;
      log.warn(
        `"${questName(quest)}" ficou para depois (${outcome}); ` +
        `nova tentativa em ${Math.ceil(wait / 60_000)} min`
      );
    }
  }

  async #work(quest) {
    const ctx = this.#ctx();
    try {
      const outcome = await processQuest(this.api, quest, ctx);
      this.#record(quest, outcome, ctx);
    } catch (err) {
      log.error(`erro em "${questName(quest)}": ${err.message}`);
      if (isFatal(err)) throw err;
    } finally {
      this.running.delete(quest.id);
      this.#saveState();
    }
  }

  /**
   * Aceita de uma vez todas as missões elegíveis, sem esperar vaga de CONCURRENCY:
   * o relógio do vídeo/heartbeat só começa a contar no aceite. Devolve as missões já
   * aceitas (com userStatus atualizado) prontas para trabalhar.
   */
  async #enrollAll(quests) {
    if (!quests.length) return [];
    const ctx = this.#ctx();
    const results = await Promise.all(quests.map(async (quest) => {
      try {
        const res = await enrollQuest(this.api, quest, ctx);
        if (!res) {
          this.#record(quest, 'error', ctx);
          return null;
        }
        if (res.deferred) {
          this.#record(quest, 'deferred', { deferWaitMs: res.waitMs });
          return null;
        }
        return res;
      } catch (err) {
        if (isFatal(err)) throw err;
        log.error(`aceite de "${questName(quest)}" falhou: ${err.message}`);
        return null;
      }
    }));
    this.#saveState();
    // Missão que ainda não aparece como aceita fica para a próxima varredura (o cooldown
    // de aceite impede um segundo POST /enroll).
    return results.filter((q) => q && isEnrolled(q));
  }

  /**
   * Uma varredura: lista, dispara resgates pendentes, aceita o que falta e inicia o
   * trabalho. Não espera as missões terminarem: a próxima varredura acontece no POLL_MS
   * mesmo com um vídeo de 15 min em andamento (use `drain()` para esperar).
   */
  async scan() {
    if (this.fatal) throw this.fatal;
    const { quests, blockedUntil } = await this.api.listQuests({ invalidate: true });
    const now = Date.now();
    this.emit?.('snapshot', { quests, blockedUntil, at: now });

    const enrollBlocked = Boolean(blockedUntil && Date.parse(blockedUntil) > now);
    if (enrollBlocked) log.warn(`inscrições bloqueadas até ${blockedUntil}`);

    // Resgates pendentes: fila própria, nunca seguram o avanço das demais missões.
    if (this.config.claim) {
      for (const quest of quests) {
        if (!isCompleted(quest) || isClaimed(quest)) continue;
        if (this.running.has(quest.id)) continue; // o worker dela já enfileira ao terminar
        if (now < (this.state.retryAt[`claim:${quest.id}`] ?? 0)) continue;
        this.#enqueueClaim(quest);
      }
    }

    const ready = [];
    const toEnroll = [];
    for (const quest of quests) {
      if (!isActionable(quest, now)) continue;
      if (isCompleted(quest) || isClaimed(quest)) continue;
      if (this.running.has(quest.id)) continue;
      if (now < (this.state.retryAt[quest.id] ?? 0)) continue;

      // Não confie no histórico `handled`: versões antigas marcavam missões como
      // encerradas mesmo sem progresso confirmado. O estado atual da API é a verdade.
      if (isEnrolled(quest)) {
        ready.push(quest);
        continue;
      }
      if (enrollBlocked) continue;
      if (now < (this.state.retryAt[`enroll:${quest.id}`] ?? 0)) continue;
      this.state.retryAt[`enroll:${quest.id}`] = now + ENROLL_COOLDOWN_MS;
      // Em dry-run o aceite é simulado dentro do processQuest.
      if (this.config.dryRun) ready.push(quest);
      else toEnroll.push(quest);
    }

    ready.push(...(await this.#enrollAll(toEnroll)));

    const limit = this.config.concurrency > 0 ? this.config.concurrency : Infinity;
    const slots = Math.max(0, limit - this.running.size);
    const start = ready.slice(0, slots);
    if (start.length) {
      const par = Number.isFinite(limit) ? limit : 'todas';
      const waiting = ready.length - start.length;
      log.info(
        `${start.length} missão(ões) iniciadas (paralelismo ${par}` +
        `${waiting ? `, ${waiting} aceitas na fila` : ''})`
      );
    }
    for (const quest of start) {
      if (this.signal.aborted) break;
      this.running.add(quest.id);
      this.#spawn(this.#work(quest));
    }

    return this.tally(quests);
  }

  async runLoop() {
    let idleAnnounced = false;
    let backoff = 0;
    let lastRateLimited = this.api.limiter?.rateLimited ?? 0;
    try {
      while (!this.signal.aborted) {
        try {
          const counts = await this.scan();
          this.api.verificationSignal?.throwIfAborted();
          log.info(`missões: ${counts.total} | concluídas: ${counts.completed} | restantes: ${counts.left}`);

          if (counts.total && counts.left === 0) {
            if (!idleAnnounced) log.ok('todas as missões disponíveis foram concluídas');
            idleAnnounced = true;
          } else {
            idleAnnounced = false;
          }
          if (this.config.dryRun) {
            await this.drain();
            return;
          }
        } catch (err) {
          if (isFatal(err)) throw err;
          log.error(`varredura falhou: ${err.message}`);
        }

        // Recuo adaptativo: cada novo 429 aumenta a pausa do ciclo; sem 429 ela volta ao normal.
        const rateLimited = this.api.limiter?.rateLimited ?? 0;
        if (rateLimited > lastRateLimited) {
          backoff = Math.min(4, backoff + 1);
          log.warn(`429 detectado (${rateLimited}); pausa do ciclo ${(1 + backoff).toFixed(1)}x`);
        } else if (backoff > 0) {
          backoff = Math.max(0, backoff - 0.25);
        }
        lastRateLimited = rateLimited;

        const wait = Math.min(this.config.pollMs * 5, this.config.pollMs * (1 + backoff)) + Math.random() * 1500;
        this.emit?.('cycle', { nextAt: Date.now() + wait });
        await sleep(wait, this.signal);
      }
      if (this.fatal) throw this.fatal;
      this.api.verificationSignal?.throwIfAborted();
    } finally {
      // Parou (abort, erro fatal): derruba o que ainda roda e espera fechar heartbeats etc.
      this.#stop.abort();
      await Promise.allSettled([...this.#tasks]);
    }
  }
}

/** Uma passada: aceita, completa e resgata o que der, depois sai. */
export async function runOnce(api, config) {
  const controller = new AbortController();
  const farmer = new Farmer(api, config, controller.signal);
  const counts = await farmer.scan();
  await farmer.drain();
  log.info(`fim: ${counts.total} missões ativas, ${counts.left} ainda pendentes`);
  return counts;
}

export function listQuestsTable(quests) {
  const now = Date.now();
  for (const quest of quests) {
    if (!isActionable(quest, now)) continue;
    const status = isClaimed(quest)
      ? 'resgatada'
      : isCompleted(quest)
        ? 'concluída'
        : isEnrolled(quest)
          ? `${secondsDone(quest)}/${secondsNeeded(quest)}s`
          : 'não aceita';
    console.log(`  • ${questName(quest)} [${taskType(quest)}] — ${status}`);
  }
}
