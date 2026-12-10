import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthService } from './auth/AuthService.js';
import { createLogger } from './core/logger.js';

const log = createLogger('server');

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Abaixo disso comprimir não compensa (cabeçalhos e CPU custam mais que os bytes poupados). */
const COMPRESS_MIN_BYTES = 1024;
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);

type Encoding = 'br' | 'gzip';

/** Melhor codificação que o cliente aceita (brotli comprime ~15% melhor que gzip em JSON e JS). */
export function pickEncoding(acceptEncoding: string | string[] | undefined): Encoding | null {
  const accepted = new Map<string, number>();
  for (const part of String(acceptEncoding ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';');
    if (!name) continue;
    const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find(Boolean);
    accepted.set(name, q === undefined ? 1 : Number(q));
  }
  if ((accepted.get('br') ?? 0) > 0) return 'br';
  if ((accepted.get('gzip') ?? 0) > 0) return 'gzip';
  return null;
}

/**
 * Comprime fora da thread principal (pool do libuv). `static` = arquivo do painel, comprimido uma
 * vez e guardado: vale o nível máximo. Respostas da API mudam a cada pedido: nível rápido.
 */
function compress(body: Buffer, enc: Encoding, kind: 'static' | 'dynamic'): Promise<Buffer> {
  if (enc === 'br') {
    return brotliAsync(body, {
      params: {
        [zlib.BROTLI_PARAM_QUALITY]: kind === 'static' ? 11 : 4,
        [zlib.BROTLI_PARAM_SIZE_HINT]: body.length,
        [zlib.BROTLI_PARAM_MODE]: zlib.BROTLI_MODE_TEXT,
      },
    });
  }
  return gzipAsync(body, { level: kind === 'static' ? 9 : 5 });
}

/** Arquivo do painel em memória: lido, com ETag e comprimido uma vez por versão (mtime/tamanho). */
interface Asset {
  mtimeMs: number;
  size: number;
  etag: string;
  type: string;
  compressible: boolean;
  raw: Buffer;
  encoded: Map<Encoding, Promise<Buffer>>;
}

/** Responde com o corpo comprimido quando vale a pena e o cliente aceita. */
async function sendBody(req: IncomingMessage, res: ServerResponse, code: number, type: string, raw: Buffer): Promise<void> {
  const headers: Record<string, string> = { 'content-type': type, vary: 'Accept-Encoding' };
  const enc = raw.length >= COMPRESS_MIN_BYTES ? pickEncoding(req.headers['accept-encoding']) : null;
  let body = raw;
  if (enc) {
    try {
      body = await compress(raw, enc, 'dynamic');
      headers['content-encoding'] = enc;
    } catch {
      body = raw;
    }
  }
  headers['content-length'] = String(body.length);
  res.writeHead(code, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Cabeçalhos de segurança de todas as respostas. */
function securityHeaders(res: ServerResponse, https: boolean): void {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  if (https) res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
}

/** Atalhos sem extensão para as páginas */
const PAGES: Record<string, string> = { '/': '/index.html', '/login': '/login.html', '/admin': '/admin.html' };

/** Estado de cada cliente do WebSocket. */
export interface ClientState {
  /**
   * Chaves de quote que o painel tem na tela (mensagem `watch`). As idades das odds vão só
   * para essas chaves; `null` = cliente antigo que nunca mandou `watch` (recebe tudo).
   */
  watch: Set<string> | null;
  /** Administrador (ou login desligado): recebe o estado das fontes e a saúde das casas */
  admin: boolean;
}

/** Campos das mensagens do WebSocket que só administradores recebem (status das fontes). */
export const ADMIN_FIELDS = ['sources', 'health'] as const;

/** Tira da mensagem os campos de administrador. */
export function forClient<T>(msg: T, admin: boolean): T {
  if (admin || !msg || typeof msg !== 'object') return msg;
  const copy = { ...(msg as Record<string, unknown>) };
  for (const k of ADMIN_FIELDS) delete copy[k];
  return copy as T;
}

/**
 * JSON das mensagens do painel: números quebrados com no máximo 6 casas (`27.77777777777778` vira
 * `27.777778`). Para odds, probabilidades e stakes a diferença é invisível e o texto encolhe ~20%.
 */
export function wireJson(msg: unknown): string {
  return JSON.stringify(msg, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v));
}

/** Teto de chaves por `watch`: o painel só renderiza algumas dezenas de cards por aba. */
const MAX_WATCH_KEYS = 3_000;

/**
 * Janela de agrupamento das transmissões: as engines disparam dezenas de eventos por segundo;
 * juntá-los numa mensagem por janela reduz quadros, compressões e renderizações no painel.
 */
const BATCH_MS = 200;

export interface ServerOptions {
  port: number;
  /** Interface de escuta. 0.0.0.0 para o processo aceitar tráfego de fora do container. */
  host?: string;
  publicDir: string;
  /** Rotas JSON de diagnóstico: `GET /api/<nome>` */
  api: Record<string, (params: URLSearchParams) => unknown>;
  /** `POST /api/<nome>` com corpo JSON */
  post?: Record<string, (body: unknown, params: URLSearchParams) => unknown>;
  /** Mensagem enviada a cada cliente recém-conectado */
  snapshot: () => unknown;
  /** Login obrigatório (painel, API e WebSocket). Sem isso, tudo fica aberto (uso local). */
  auth?: AuthService;
}

export function startServer(opts: ServerOptions) {
  const root = path.resolve(opts.publicDir);

  const http = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    securityHeaders(res, req.headers['x-forwarded-proto'] === 'https');

    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end('{"ok":true}');
      return;
    }

    const auth = opts.auth;
    if (auth) {
      if (await auth.handle(req, res, url)) return;
      if (!auth.check(req, res, url)) return;
    }

    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      // JSON compacto (`?pretty` indenta para leitura) e comprimido quando o cliente aceita.
      const indent = url.searchParams.has('pretty') ? 2 : undefined;
      const json = (code: number, body: unknown) =>
        sendBody(req, res, code, 'application/json', Buffer.from(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), indent)));
      try {
        if (req.method === 'POST') {
          // Mesma origem e corpo JSON: um site de fora não consegue disparar essas ações.
          if (auth && (!auth.sameOrigin(req) || !String(req.headers['content-type'] ?? '').includes('application/json')))
            return void json(403, { error: 'requisição recusada' });
          const handler = opts.post?.[name];
          if (!handler) return void json(404, { error: `rota POST /api/${name} não existe` });
          return void json(200, handler(await readJson(req), url.searchParams));
        }
        const handler = opts.api[name];
        if (!handler) return void json(404, { error: `rota /api/${name} não existe` });
        return void json(200, handler(url.searchParams));
      } catch (err) {
        log.error(`falha em ${url.pathname}`, err);
        return void json(500, { error: (err as Error).message });
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    let pathname: string;
    try {
      pathname = PAGES[url.pathname] ?? decodeURIComponent(url.pathname);
    } catch {
      return void res.writeHead(400).end();
    }
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep)) return void res.writeHead(403).end();
    let asset: Asset;
    try {
      asset = await loadAsset(file);
    } catch {
      return void res.writeHead(404).end('not found');
    }
    // `no-cache` + ETag: o navegador sempre confere, mas só baixa de novo quando o arquivo mudou.
    const headers: Record<string, string> = { 'content-type': asset.type, 'cache-control': 'no-cache', etag: asset.etag, vary: 'Accept-Encoding' };
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === asset.etag)) return void res.writeHead(304, headers).end();
    let body = asset.raw;
    const enc = asset.compressible ? pickEncoding(req.headers['accept-encoding']) : null;
    if (enc) {
      let encoded = asset.encoded.get(enc);
      if (!encoded) asset.encoded.set(enc, (encoded = compress(asset.raw, enc, 'static')));
      body = await encoded;
      headers['content-encoding'] = enc;
    }
    headers['content-length'] = String(body.length);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  });

  const assets = new Map<string, Asset>();
  /** Lê do disco só quando o arquivo mudou (o `stat` é barato e, em dev, editar o arquivo já vale). */
  async function loadAsset(file: string): Promise<Asset> {
    const st = await stat(file);
    if (!st.isFile()) throw new Error('não é arquivo');
    const cached = assets.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
    const raw = await readFile(file);
    const ext = path.extname(file);
    const asset: Asset = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      etag: `"${createHash('sha1').update(raw).digest('base64url').slice(0, 22)}"`,
      type: MIME[ext] ?? 'application/octet-stream',
      compressible: COMPRESSIBLE.has(ext) && raw.length >= COMPRESS_MIN_BYTES,
      raw,
      encoded: new Map(),
    };
    assets.set(file, asset);
    return asset;
  }

  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    // permessage-deflate: o JSON das odds é muito repetitivo e cai para ~10–15% do tamanho.
    // Nível 3 é o ponto bom entre CPU e taxa; mensagens pequenas vão sem compressão.
    perMessageDeflate: {
      zlibDeflateOptions: { level: 3, memLevel: 8 },
      threshold: COMPRESS_MIN_BYTES,
      concurrencyLimit: 4,
    },
    // Com login ligado, o WebSocket só aceita quem tem sessão válida e vem do próprio site.
    verifyClient: opts.auth
      ? (info, done) => {
          const ok = !!opts.auth!.userOf(info.req) && opts.auth!.sameOrigin(info.req);
          done(ok, ok ? undefined : 401);
        }
      : undefined,
  });
  const alive = new WeakSet<WebSocket>();

  const clients = new Map<WebSocket, ClientState>();

  wss.on('connection', (ws, req) => {
    alive.add(ws);
    const admin = opts.auth ? opts.auth.userOf(req)?.role === 'admin' : true;
    clients.set(ws, { watch: null, admin });
    ws.on('pong', () => alive.add(ws));
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; keys?: unknown };
        if (msg.type === 'watch' && Array.isArray(msg.keys)) {
          const keys = msg.keys.filter((k): k is string => typeof k === 'string').slice(0, MAX_WATCH_KEYS);
          clients.get(ws)!.watch = new Set(keys);
        }
      } catch {
        // mensagem malformada: ignora
      }
    });
    ws.send(wireJson(forClient(opts.snapshot(), admin)));
  });

  // Derruba clientes que não respondem ao ping (aba fechada sem FIN, rede caiu etc.).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, 30_000);

  // O WebSocketServer reemite os erros do servidor HTTP; sem este handler o processo cai com stack trace.
  wss.on('error', () => {});
  http.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      log.error(
        `a porta ${opts.port} já está em uso (provavelmente outra instância do sure-bot). ` +
          `Feche-a ou rode com outra porta: $env:PORT="3001"; npm run dev`,
      );
    } else {
      log.error('falha no servidor HTTP', err);
    }
    process.exit(1);
  });
  const host = opts.host || '0.0.0.0';
  http.listen(opts.port, host, () => {
    log.info(`dashboard em http://localhost:${opts.port}`);
    void warmAssets();
  });

  /**
   * Lê e comprime os arquivos do painel logo ao subir. Sem isso, o primeiro visitante depois de
   * cada deploy esperava o brotli nível 11 de cada arquivo (centenas de ms no app.js e nos CSS).
   */
  async function warmAssets(): Promise<void> {
    try {
      const files = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath, d.name));
      for (const file of files) {
        const asset = await loadAsset(file);
        if (!asset.compressible) continue;
        for (const enc of ['br', 'gzip'] as const) {
          if (!asset.encoded.has(enc)) asset.encoded.set(enc, compress(asset.raw, enc, 'static'));
          await asset.encoded.get(enc);
        }
      }
    } catch (err) {
      log.warn('pré-compressão dos arquivos do painel falhou', err);
    }
  }

  const listening = new Promise<void>((r) => http.once('listening', () => r()));

  // Fila de transmissão: uma mensagem por janela de `BATCH_MS`.
  let pending: Array<{ msg: unknown }> = [];
  const pendingByKey = new Map<string, { msg: unknown }>();
  let flushTimer: NodeJS.Timeout | undefined;
  function flush(): void {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const items = pending.flatMap((p) => (p.msg === undefined ? [] : [p.msg]));
    pending = [];
    pendingByKey.clear();
    if (!items.length) return;
    // Um JSON só para todos os clientes (mensagens transmitidas não têm campos de administrador).
    const data = wireJson(items.length === 1 ? items[0] : { type: 'batch', items });
    for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }

  return {
    /** Resolve quando o servidor está ouvindo */
    listening,
    /** Porta em uso (com porta 0, a que o sistema escolheu) */
    port: () => {
      const a = http.address();
      return a && typeof a === 'object' ? a.port : opts.port;
    },
    /** Painéis conectados agora */
    clientCount: () => wss.clients.size,
    /**
     * Enfileira para todos os painéis; sai junto com as outras na próxima janela (`BATCH_MS`).
     * Com `key`, substitui a mensagem pendente de mesma chave, porque só o último estado importa:
     * a mesma oportunidade atualizada 5 vezes na janela vira uma atualização só.
     */
    broadcast(msg: unknown, key?: string) {
      if (!wss.clients.size) return;
      const prev = key ? pendingByKey.get(key) : undefined;
      if (prev) prev.msg = undefined;
      const item = { msg };
      pending.push(item);
      if (key) pendingByKey.set(key, item);
      flushTimer ??= setTimeout(flush, BATCH_MS);
    },
    /** Mensagem montada por cliente (ex.: idades só das chaves que ele está vendo). */
    broadcastEach(build: (client: ClientState) => unknown) {
      flush();
      for (const [ws, client] of clients) if (ws.readyState === WebSocket.OPEN) ws.send(wireJson(forClient(build(client), client.admin)));
    },
    /** Envia já o que está na fila. */
    flush,
    async close() {
      flush();
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
