import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from './logger.js';
import {
  isActionable,
  isClaimed,
  isCompleted,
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
const MAX_TRIES = 3;

function emptyState() {
  return { handled: [], retryAt: {}, tries: {} };
}

export class Farmer {
  constructor(api, config, signal) {
    this.api = api;
    this.config = config;
    this.signal = signal;
    this.running = new Set();
    this.state = emptyState();
    this.#loadState();
  }

  #loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.config.stateFile, 'utf8'));
      this.state = { ...emptyState(), ...raw };
      this.state.handled = Array.isArray(this.state.handled) ? this.state.handled : [];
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
    return {
      config: this.config,
      dryRun: this.config.dryRun,
      claim: this.config.claim,
      signal: this.signal,
      log,
    };
  }

  async #mapLimit(items, limit, fn) {
    const queue = [...items];
    const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length && !this.signal.aborted) {
        const item = queue.shift();
        await fn(item);
      }
    });
    await Promise.all(workers);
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

  async scan() {
    const { quests, blockedUntil } = await this.api.listQuests();
    const now = Date.now();

    if (blockedUntil && Date.parse(blockedUntil) > now) {
      log.warn(`inscrições bloqueadas até ${blockedUntil}`);
    }

    // 1) Resgatar o que já terminou e ainda não foi resgatado.
    for (const quest of quests) {
      if (this.signal.aborted) return this.tally(quests);
      if (!isCompleted(quest) || isClaimed(quest)) continue;
      if (this.state.handled.includes(quest.id)) continue;
      if (!this.config.claim) continue;
      log.info(`resgatando recompensa pendente: ${questName(quest)}`);
      await processQuest(this.api, quest, this.#ctx());
      this.state.handled.push(quest.id);
      this.#saveState();
    }

    // 2) Trabalhar as missões ativas.
    const work = [];
    for (const quest of quests) {
      if (!isActionable(quest, now)) continue;
      if (isCompleted(quest) || isClaimed(quest)) continue;
      if (this.running.has(quest.id)) continue;
      if (this.state.handled.includes(quest.id)) continue;
      if (now < (this.state.retryAt[quest.id] ?? 0)) continue;

      if ((this.state.tries[quest.id] ?? 0) >= MAX_TRIES) continue;

      if (!quest.userStatus?.enrolledAt) {
        // Já tentamos aceitar há pouco?
        if (now < (this.state.retryAt[`enroll:${quest.id}`] ?? 0)) continue;
        this.state.retryAt[`enroll:${quest.id}`] = now + ENROLL_COOLDOWN_MS;
      }
      work.push(quest);
    }

    if (work.length) {
      log.info(`${work.length} missão(ões) para trabalhar (paralelismo ${this.config.concurrency})`);
    }

    await this.#mapLimit(work, this.config.concurrency, async (quest) => {
      this.running.add(quest.id);
      try {
        const outcome = await processQuest(this.api, quest, this.#ctx());
        if (outcome === 'done' || outcome === 'unsupported') {
          this.state.handled.push(quest.id);
          delete this.state.tries[quest.id];
        } else {
          const tries = (this.state.tries[quest.id] ?? 0) + 1;
          this.state.tries[quest.id] = tries;
          if (tries >= MAX_TRIES) {
            log.warn(`desisti de "${questName(quest)}" após ${tries} tentativas (${outcome})`);
            this.state.handled.push(quest.id);
          } else {
            this.state.retryAt[quest.id] = Date.now() + RETRY_COOLDOWN_MS;
            log.warn(`"${questName(quest)}" ficou para depois (${outcome})`);
          }
        }
      } catch (err) {
        log.error(`erro em "${questName(quest)}": ${err.message}`);
        if (err.name === 'AuthError') throw err;
      } finally {
        this.running.delete(quest.id);
        this.#saveState();
      }
    });

    return this.tally(quests);
  }

  async runLoop() {
    let idleAnnounced = false;
    while (!this.signal.aborted) {
      try {
        const counts = await this.scan();
        log.info(`missões: ${counts.total} | concluídas: ${counts.completed} | restantes: ${counts.left}`);

        if (counts.total && counts.left === 0) {
          if (!idleAnnounced) log.ok('todas as missões disponíveis foram concluídas');
          idleAnnounced = true;
        } else {
          idleAnnounced = false;
        }
        if (this.config.dryRun) return;
      } catch (err) {
        if (err.name === 'AuthError') throw err;
        log.error(`varredura falhou: ${err.message}`);
      }
      await sleep(this.config.pollMs, this.signal);
    }
  }
}

/** Uma passada: aceita, completa e resgata o que der, depois sai. */
export async function runOnce(api, config) {
  const controller = new AbortController();
  const farmer = new Farmer(api, config, controller.signal);
  const counts = await farmer.scan();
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
        : quest.userStatus?.enrolledAt
          ? `${secondsDone(quest)}/${secondsNeeded(quest)}s`
          : 'não aceita';
    console.log(`  • ${questName(quest)} [${taskType(quest)}] — ${status}`);
  }
}
