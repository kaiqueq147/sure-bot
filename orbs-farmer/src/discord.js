import { createLogger } from './logger.js';

const log = createLogger('http');

export const API_BASE = 'https://discord.com/api/v10';
// Valor de reserva; o real é raspado da página do app e usado nos headers.
const FALLBACK_BUILD = 504_649;

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36';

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

/** Raspa o build number atual da página do app (o mesmo que o cliente manda). */
export async function fetchBuildNumber(fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl('https://discord.com/app', {
      headers: { 'User-Agent': DEFAULT_UA },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const assets = [...html.matchAll(/\/assets\/([a-f0-9]{6,})\.js/g)].map((m) => m[1]);
    for (const hash of assets.slice(-6)) {
      try {
        const js = await fetchImpl(`https://discord.com/assets/${hash}.js`, {
          headers: { 'User-Agent': DEFAULT_UA },
          signal: AbortSignal.timeout(20_000),
        });
        if (!js.ok) continue;
        const m = (await js.text()).match(/buildNumber["\s:]+["\s]*(\d{5,7})/);
        if (m) return Number(m[1]);
      } catch {
        /* tenta o próximo asset */
      }
    }
  } catch (err) {
    log.warn(`não consegui obter o build number (${err.message}); usando ${FALLBACK_BUILD}`);
  }
  return FALLBACK_BUILD;
}

export class DiscordApi {
  #fetch;
  #token;
  #headers;
  #timeoutMs;
  #proxyUrl;

  constructor({ token, buildNumber, releaseChannel, timeoutMs = 30_000, proxyUrl = '' }) {
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    this.#fetch = globalThis.fetch;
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

  async raw(method, path, body) {
    await this.#prepareProxy();
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const res = await this.#fetch(url, {
      method,
      headers: this.#headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.#timeoutMs),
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
    return { status: res.status, ok: res.ok, data, headers: res.headers };
  }

  /** Requisição com retry em 429 e 5xx; 401 vira AuthError. */
  async request(method, path, body, { retries = 4 } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.raw(method, path, body);
      } catch (err) {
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
        if (attempt >= retries) return res;
        log.warn(`rate limit em ${method} ${path}; aguardando ${waitMs}ms`);
        await sleep(waitMs + 250);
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

  /** Retorna { quests, excluded, blockedUntil }. */
  async listQuests() {
    const res = await this.get('/quests/@me');
    if (!res.ok) throw new Error(`GET /quests/@me → HTTP ${res.status}: ${short(res.data)}`);
    const body = res.data ?? {};
    if (Array.isArray(body)) return { quests: body, excluded: [], blockedUntil: null };
    return {
      quests: Array.isArray(body.quests) ? body.quests : [],
      excluded: Array.isArray(body.excluded_quests) ? body.excluded_quests : [],
      blockedUntil: body.quest_enrollment_blocked_until ?? null,
    };
  }

  enroll(questId) {
    return this.post(`/quests/${questId}/enroll`, { location: 11 });
  }

  videoProgress(questId, timestamp) {
    return this.post(`/quests/${questId}/video-progress`, { timestamp });
  }

  heartbeat(questId, payload) {
    return this.post(`/quests/${questId}/heartbeat`, payload);
  }

  claim(questId) {
    return this.post(`/quests/${questId}/claim-reward`, { location: 11, platform: 4 });
  }
}

export function short(value, max = 160) {
  const text =
    typeof value === 'string'
      ? value
      : value?.message || value?.errors?.[0]?.message || JSON.stringify(value ?? '');
  const flat = String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
