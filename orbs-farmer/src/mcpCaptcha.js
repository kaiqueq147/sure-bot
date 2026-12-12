import { createLogger } from './logger.js';

const log = createLogger('mcp');

/**
 * Cliente mínimo do MCP (streamable HTTP) do 2Captcha para o tool `solve_captcha`.
 * Lê JSON ou SSE, mantém o `mcp-session-id` devolvido no initialize.
 */
class McpSession {
  #url;
  #sessionId = null;
  #id = 0;

  constructor(url) {
    this.#url = url;
  }

  async #post(payload) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (this.#sessionId) headers['mcp-session-id'] = this.#sessionId;

    const res = await fetch(this.#url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(240_000),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.#sessionId = sid;

    const type = res.headers.get('content-type') || '';
    if (type.includes('text/event-stream')) {
      const text = await res.text();
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        try {
          const msg = JSON.parse(line.slice(5).trim());
          if (msg.id === payload.id) return msg;
        } catch {
          /* evento sem JSON */
        }
      }
      throw new Error('resposta SSE sem resultado');
    }

    const body = await res.json();
    if (body.error) throw new Error(`${body.error.message} (${body.error.code})`);
    return body;
  }

  async init() {
    const hello = await this.#post({
      jsonrpc: '2.0',
      id: ++this.#id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'orbs-farmer', version: '1.0' },
      },
    });
    if (hello.result?.serverInfo?.name) {
      log.debug(`MCP ${hello.result.serverInfo.name} ${hello.result.serverInfo.version}`);
    }
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  }

  async call(name, args) {
    const res = await this.#post({
      jsonrpc: '2.0',
      id: ++this.#id,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const text = res.result?.content?.find((c) => c.type === 'text')?.text;
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (res.result?.isError) {
      throw new Error(typeof data === 'string' ? data : data?.error || 'erro no MCP');
    }
    return data;
  }
}

/** Resolve hCaptcha pelo MCP do 2Captcha. Devolve { token, captchaId } ou null. */
export async function solveCaptchaViaMcp(args) {
  const { mcpUrl } = args;
  if (!mcpUrl) return null;
  let lastError = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = await trySolve(args);
    if (result.token) return result;
    lastError = result.error || '';
    if (!/NO_SLOT_AVAILABLE|UNSOLVABLE|INTERNAL|TIMEOUT/i.test(lastError)) break;
    if (attempt < 4) {
      const wait = 8000 * attempt;
      log.warn(`${lastError}; nova tentativa em ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  if (lastError) log.warn(`MCP desistiu: ${lastError}`);
  return null;
}

async function trySolve({ mcpUrl, sitekey, pageurl, rqdata, userAgent, invisible, domain }) {
  try {
    const session = new McpSession(mcpUrl);
    await session.init();
    log.info('captcha enviado ao MCP do 2Captcha; aguardando');
    const params = { sitekey, url: pageurl };
    if (rqdata) params.data = rqdata;
    if (invisible) params.invisible = true;
    if (domain) params.domain = domain;
    const out = await session.call('solve_captcha', {
      kind: 'hcaptcha',
      params,
      user_agent: userAgent,
      timeout_seconds: 180,
    });

    // O servidor devolve um job quando o solve passa do prazo síncrono.
    let final = out;
    if (out?.job_id) {
      log.info(`solve em segundo plano (job ${out.job_id}); aguardando`);
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5000));
        final = await session.call('get_job', { job_id: out.job_id, include_results: true });
        if (final && final.state && final.state !== 'running') break;
      }
      if (final?.state === 'running') {
        log.warn('job do captcha não terminou');
        return { error: 'job timeout' };
      }
    }

    const token = findToken(final);
    if (!token) {
      const error = JSON.stringify(final).slice(0, 200);
      log.warn(`MCP sem token: ${error}`);
      return { error };
    }
    log.ok('captcha resolvido pelo MCP');
    return {
      token: typeof token === 'string' ? token : JSON.stringify(token),
      captchaId: final?.captcha_id ?? out?.captcha_id ?? findKey(final, 'captcha_id'),
    };
  } catch (err) {
    return { error: err.message };
  }
}

/** Informa ao 2Captcha se o token funcionou (reembolso em caso de erro). */
export async function reportCaptchaViaMcp({ mcpUrl, captchaId, correct }) {
  if (!mcpUrl || !captchaId) return;
  try {
    const session = new McpSession(mcpUrl);
    await session.init();
    await session.call('captcha_report', { captcha_id: captchaId, correct });
    log.debug(`captcha ${captchaId} reportado como ${correct ? 'correto' : 'incorreto'}`);
  } catch {
    /* relatório é opcional */
  }
}

/** Procura o token em respostas aninhadas do MCP. */
function findToken(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (typeof node === 'string') return null;
  if (typeof node === 'object') {
    for (const key of ['token', 'gRecaptchaResponse', 'answer']) {
      const value = node[key];
      if (typeof value === 'string' && value.length > 20) return value;
    }
    for (const value of Object.values(node)) {
      const found = findToken(value, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findKey(node, key, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return undefined;
  if (node[key] !== undefined) return node[key];
  for (const value of Object.values(node)) {
    const found = findKey(value, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function mcpBalance(mcpUrl) {
  if (!mcpUrl) return null;
  try {
    const session = new McpSession(mcpUrl);
    await session.init();
    return await session.call('captcha_balance', {});
  } catch (err) {
    return { error: err.message };
  }
}
