/**
 * Limitador por rota/bucket usando os headers da própria Discord.
 *
 * A API responde cada requisição com `x-ratelimit-limit`, `x-ratelimit-remaining`,
 * `x-ratelimit-reset-after` e `x-ratelimit-bucket`; e um 429 com `retry_after`
 * (e `x-ratelimit-global` quando é global). Em vez de só reagir ao 429, o limitador:
 *   - serializa/limita por bucket, com um vão mínimo entre disparos;
 *   - bloqueia o bucket até o reset ou o retry_after;
 *   - bloqueia tudo quando o 429 é global.
 *
 * Rotas têm os IDs longos normalizados (`/quests/123...` → `/quests/:id`) para que
 * todas as missões dividam a mesma fila — conservador, nunca mais rápido que o real.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => ms * (1 + Math.random() * 0.2);

const DEFAULT_LIMIT = 2;
const DEFAULT_GAP_MS = 350;

export function routeKey(method, path) {
  const clean = path.split('?')[0].replace(/\/\d{5,}/g, '/:id');
  return `${method} ${clean}`;
}

export class RateLimiter {
  constructor({ gapMs = DEFAULT_GAP_MS } = {}) {
    this.gapMs = gapMs;
    this.globalUntil = 0;
    this.buckets = new Map();
    this.rateLimited = 0;
    this.lastRateLimitAt = 0;
  }

  #bucket(key, create = false) {
    let b = this.buckets.get(key);
    if (!b && create) {
      b = { limit: DEFAULT_LIMIT, remaining: DEFAULT_LIMIT, resetAt: 0, blockedUntil: 0, inflight: 0, nextAt: 0 };
      this.buckets.set(key, b);
    }
    return b;
  }

  /** Espera a vez da rota. Retorna a liberação, ou null se a espera passar de `maxWaitMs`. */
  async acquire(key, maxWaitMs = Infinity) {
    for (;;) {
      const now = Date.now();
      if (this.waitMs(key) > maxWaitMs) return null;
      if (this.globalUntil > now) {
        await sleep(this.globalUntil - now + 50);
        continue;
      }
      const b = this.#bucket(key, true);
      if (b.blockedUntil > now) {
        await sleep(b.blockedUntil - now + 20);
        continue;
      }
      if (b.remaining <= 0 && b.resetAt > now) {
        await sleep(b.resetAt - now + 20);
        continue;
      }
      if (b.inflight >= b.limit) {
        await sleep(30);
        continue;
      }
      if (b.nextAt > now) {
        await sleep(b.nextAt - now);
        continue;
      }
      b.inflight++;
      b.nextAt = now + jitter(this.gapMs);
      return () => {
        b.inflight = Math.max(0, b.inflight - 1);
      };
    }
  }

  /** Quanto falta para a rota/global liberar (ms). */
  waitMs(key) {
    const now = Date.now();
    const b = this.#bucket(key);
    let wait = Math.max(0, this.globalUntil - now);
    if (b) {
      wait = Math.max(wait, b.blockedUntil - now);
      if (b.remaining <= 0) wait = Math.max(wait, b.resetAt - now);
    }
    return wait;
  }

  /** Lê os headers de controle depois da resposta. */
  observe(key, headers, status, data) {
    const now = Date.now();
    const b = this.#bucket(key, true);
    const num = (name) => {
      const value = Number(headers.get(name));
      return Number.isFinite(value) ? value : null;
    };

    const limit = num('x-ratelimit-limit');
    const remaining = num('x-ratelimit-remaining');
    const resetAfter = num('x-ratelimit-reset-after');
    if (limit) b.limit = Math.max(1, limit);
    if (remaining !== null) b.remaining = remaining;
    if (resetAfter !== null) b.resetAt = now + resetAfter * 1000;

    const bucketId = headers.get('x-ratelimit-bucket');
    if (bucketId) b.bucketId = bucketId;

    if (status === 429) {
      this.rateLimited++;
      this.lastRateLimitAt = now;
      const retryAfter = Number(data?.retry_after);
      const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 5000;
      const until = now + jitter(Math.max(1000, waitMs));
      if (headers.get('x-ratelimit-global') === 'true' || data?.global) {
        this.globalUntil = Math.max(this.globalUntil, until);
      } else {
        b.blockedUntil = Math.max(b.blockedUntil, until);
      }
      b.remaining = 0;
      b.resetAt = Math.max(b.resetAt, until);
    }
  }
}
