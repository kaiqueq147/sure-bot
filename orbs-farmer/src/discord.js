import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { createLogger } from './logger.js';
import { RateLimiter, routeKey } from './ratelimit.js';

const log = createLogger('http');

export const API_BASE = 'https://discord.com/api/v10';
// Valor de reserva; o real é raspado da página do app e usado nos headers.
const FALLBACK_BUILD = 504_649;

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36';

export class VerificationRequired extends Error {
  constructor() {
    super('Coleta pausada. O Discord solicitou verificação manual.');
    this.name = 'VerificationRequired';
  }
}

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeSuperProperties(buildNumber, releaseChannel = 'stable') {
  const props = {
    os: 'Windows',
    browser: 'Discord Client',
    release_channel: releaseChannel,
    client_version: '1.0.9175',
    os_version: '10.0.26100',
    os_arch: 'x64',
    app_arch: 'x64',
    system_locale: 'en-US',
    browser_user_agent: DEFAULT_UA,
    browser_version: '32.2.7',
    client_build_number: buildNumber,
    native_build_number: 59498,
    client_event_source: null,
  };
  return Buffer.from(JSON.stringify(props)).toString('base64');
}

// O build muda poucas vezes por dia; raspar a cada boot baixava vários MB de JS.
const BUILD_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const buildCacheFile = () => path.join(ROOT, 'data', 'build.json');
let buildMemo = null;

function readBuildCache() {
  try {
    const { buildNumber, at } = JSON.parse(fs.readFileSync(buildCacheFile(), 'utf8'));
    return Number.isInteger(buildNumber) ? { buildNumber, at: Number(at) || 0 } : null;
  } catch {
    return null;
  }
}

function writeBuildCache(buildNumber) {
  try {
    fs.mkdirSync(path.dirname(buildCacheFile()), { recursive: true });
    fs.writeFileSync(buildCacheFile(), JSON.stringify({ buildNumber, at: Date.now() }));
  } catch {
    /* cache é opcional */
  }
}

/** Raspa o build number da página do app; null se não achar. Assets baixados em paralelo. */
async function scrapeBuildNumber(fetchImpl) {
  const res = await fetchImpl('https://discord.com/app', {
    headers: { 'User-Agent': DEFAULT_UA },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const assets = [...html.matchAll(/\/assets\/([a-f0-9]{6,})\.js/g)].map((m) => m[1]).slice(-6);
  const found = await Promise.all(assets.map(async (hash) => {
    try {
      const js = await fetchImpl(`https://discord.com/assets/${hash}.js`, {
        headers: { 'User-Agent': DEFAULT_UA },
        signal: AbortSignal.timeout(20_000),
      });
      if (!js.ok) return null;
      const m = (await js.text()).match(/buildNumber["\s:]+["\s]*(\d{5,7})/);
      return m ? Number(m[1]) : null;
    } catch {
      return null;
    }
  }));
  // Mesma prioridade da busca sequencial antiga: o primeiro asset da lista que tiver o número.
  return found.find((n) => n != null) ?? null;
}

/**
 * Build number atual (o mesmo que o cliente manda). Usa o cache em data/build.json por
 * 12 h e reaproveita a mesma busca dentro do processo; com o cache vencido e a rede
 * falhando, o valor velho ainda é melhor que o FALLBACK fixo.
 */
export function fetchBuildNumber(fetchImpl = globalThis.fetch, { force = false } = {}) {
  if (buildMemo && !force) return buildMemo;
  buildMemo = (async () => {
    const cached = readBuildCache();
    if (!force && cached && Date.now() - cached.at < BUILD_CACHE_TTL_MS) return cached.buildNumber;
    try {
      const scraped = await scrapeBuildNumber(fetchImpl);
      if (scraped) {
        writeBuildCache(scraped);
        return scraped;
      }
    } catch (err) {
      const use = cached?.buildNumber ?? FALLBACK_BUILD;
      log.warn(`não consegui obter o build number (${err.message}); usando ${use}`);
      return use;
    }
    return cached?.buildNumber ?? FALLBACK_BUILD;
  })();
  // Falhou de vez? Não guarda na memória: a próxima chamada tenta de novo.
  buildMemo.then((n) => {
    if (n === FALLBACK_BUILD) buildMemo = null;
  });
  return buildMemo;
}

/** A API alterna entre camelCase e snake_case; normaliza os campos que usamos. */
function normalizeQuest(quest) {
  if (!quest || typeof quest !== 'object') return quest;
  const cfg = quest.config;
  return {
    ...quest,
    userStatus: quest.userStatus ?? quest.user_status,
    config: cfg
      ? {
          ...cfg,
          expiresAt: cfg.expiresAt ?? cfg.expires_at,
          taskConfig: cfg.taskConfig ?? cfg.task_config,
          taskConfigV2: cfg.taskConfigV2 ?? cfg.task_config_v2,
          rewardsConfig: cfg.rewardsConfig ?? cfg.rewards_config,
        }
      : cfg,
  };
}

export class DiscordApi {
  #fetch;
  #verification = new AbortController();

  get verificationSignal() {
    return this.#verification.signal;
  }

  /** Libera a coleta depois de um captcha resolvido. */
  resume() {
    this.#verification = new AbortController();
  }
  #token;
  #headers;
  #timeoutMs;
  #proxyUrl;
  #questsCache;
  #questsAt;
  #questsInflight;

  constructor({ token, buildNumber, releaseChannel, timeoutMs = 30_000, proxyUrl = '', requestGapMs = 350 }) {
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    this.#fetch = globalThis.fetch;
    this.limiter = new RateLimiter({ gapMs: requestGapMs });
    this.#questsCache = null;
    this.#questsAt = 0;
    this.#questsInflight = null;
    this.#headers = {
      Authorization: token,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Content-Type': 'application/json',
      'User-Agent': DEFAULT_UA,
      'X-Super-Properties': makeSuperProperties(buildNumber, releaseChannel),
      'X-Discord-Locale': 'en-US',
      'X-Discord-Timezone':
        Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo',
      Origin: 'https://discord.com',
      Referer: 'https://discord.com/channels/@me',
    };
    this.#proxyUrl = proxyUrl;
    this.proxyReady = false;
  }

  async #prepareProxy() {
    if (!this.#proxyUrl || this.proxyReady) return;
    try {
      const { ProxyAgent, setGlobalDispatcher } = await import('undici');
      setGlobalDispatcher(new ProxyAgent(this.#proxyUrl));
      this.proxyReady = true;
      log.info(`proxy ativo: ${this.#proxyUrl.replace(/\/\/[^@]*@/, '//***@')}`);
    } catch {
      log.warn('PROXY_URL definido, mas o pacote undici não está instalado; seguindo sem proxy');
    }
  }

  async raw(method, path, body, { maxWaitMs } = {}) {
    this.verificationSignal.throwIfAborted();
    await this.#prepareProxy();
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const key = routeKey(method, path);
    const release = await this.limiter.acquire(key, maxWaitMs);
    if (!release) {
      const waitMs = this.limiter.waitMs(key);
      return { status: 429, ok: false, data: { retry_after: waitMs / 1000, deferred: true }, headers: new Headers() };
    }
    let res;
    try {
      this.verificationSignal.throwIfAborted();
      res = await this.#fetch(url, {
        method,
        headers: this.#headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([this.verificationSignal, AbortSignal.timeout(this.#timeoutMs)]),
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (data?.captcha_key || data?.captcha_sitekey || data?.captcha_service) {
        // O captcha do resgate pertence somente àquela missão. Abortar o sinal global
        // aqui derrubaria também vídeos e heartbeats que estão progredindo normalmente.
        if (!path.endsWith('/claim-reward')) {
          this.#verification.abort(new VerificationRequired());
        }
        this.limiter.observe(key, res.headers, res.status, data);
        return { status: res.status, ok: res.ok, data, headers: res.headers };
      }
      this.verificationSignal.throwIfAborted();
      this.limiter.observe(key, res.headers, res.status, data);
      return { status: res.status, ok: res.ok, data, headers: res.headers };
    } finally {
      release();
    }
  }

  /** Requisição com retry em 429 e 5xx; 401 vira AuthError. */
  async request(method, path, body, { retries = 4, maxWaitMs } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.raw(method, path, body, { maxWaitMs });
      } catch (err) {
        this.verificationSignal.throwIfAborted();
        if (attempt >= retries) throw err;
        const wait = Math.min(30_000, 1000 * 2 ** attempt);
        log.warn(`${method} ${path} falhou (${err.message}); retry em ${wait}ms`);
        await sleep(wait);
        continue;
      }

      if (res.status === 401) throw new AuthError('token inválido ou expirado (HTTP 401)');
      if (res.status === 429) {
        const waitMs = Math.ceil(
          (Number(res.data?.retry_after) || Number(res.headers.get('retry-after')) || 5) * 1000
        );
        if (attempt >= retries || res.data?.deferred) return res;
        log.warn(`rate limit em ${method} ${path}; aguardando ${fmtWait(waitMs)}`);
        // O limitador já bloqueou a rota/global pelo retry_after; a próxima tentativa espera lá.
        continue;
      }
      if (res.status >= 500 && attempt < retries) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      return res;
    }
  }

  get(path, opts) {
    return this.request('GET', path, undefined, opts);
  }

  post(path, body, opts) {
    return this.request('POST', path, body, opts);
  }

  async me() {
    const res = await this.get('/users/@me');
    if (!res.ok) throw new AuthError(`GET /users/@me → HTTP ${res.status}`);
    return res.data;
  }

  /**
   * Lista as missões com cache curto e single-flight: várias missões esperando o
   * mesmo dado não disparam N requisições — todas compartilham uma.
   * `maxAge` ms usa o cache; `invalidate` força na próxima.
   */
  async listQuests({ maxAge = 3000, invalidate = false } = {}) {
    if (invalidate) {
      this.#questsCache = null;
      this.#questsAt = 0;
    }
    if (this.#questsCache && Date.now() - this.#questsAt < maxAge) return this.#questsCache;
    if (this.#questsInflight) return this.#questsInflight;
    this.#questsInflight = (async () => {
      const res = await this.get('/quests/@me', { retries: 6 });
      if (!res.ok) throw new Error(`GET /quests/@me → HTTP ${res.status}: ${short(res.data)}`);
      const body = res.data ?? {};
      const result = Array.isArray(body)
        ? { quests: body.map(normalizeQuest), excluded: [], blockedUntil: null }
        : {
            quests: (Array.isArray(body.quests) ? body.quests : []).map(normalizeQuest),
            excluded: (Array.isArray(body.excluded_quests) ? body.excluded_quests : []).map(normalizeQuest),
            blockedUntil: body.quest_enrollment_blocked_until ?? null,
          };
      this.#questsCache = result;
      this.#questsAt = Date.now();
      return result;
    })();
    try {
      return await this.#questsInflight;
    } finally {
      this.#questsInflight = null;
    }
  }

  enroll(questId) {
    return this.post(`/quests/${questId}/enroll`, { location: 11 }, { maxWaitMs: 15_000 });
  }

  videoProgress(questId, timestamp) {
    return this.post(`/quests/${questId}/video-progress`, { timestamp });
  }

  heartbeat(questId, payload) {
    return this.post(`/quests/${questId}/heartbeat`, payload);
  }

  claim(questId, platform = 4, captcha = null) {
    const body = { location: 11, platform };
    if (captcha) {
      body.captcha_key = captcha.key;
      body.captcha_session_id = captcha.sessionId;
      body.captcha_rqdata = captcha.rqdata;
      body.captcha_rqtoken = captcha.rqtoken;
    }
    return this.post(`/quests/${questId}/claim-reward`, body);
  }

  invalidateQuests() {
    this.#questsCache = null;
    this.#questsAt = 0;
  }

  /** Headers de cliente para pedidos feitos fora do Node (ex.: fetch dentro do cliente). */
  clientHeaders() {
    return {
      token: this.#token,
      superProperties: this.#headers['X-Super-Properties'],
    };
  }
}

export function fmtWait(ms) {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}min`;
}

export function short(value, max = 160) {
  const text =
    typeof value === 'string'
      ? value
      : value?.message || value?.errors?.[0]?.message || JSON.stringify(value ?? '');
  const flat = String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
