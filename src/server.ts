import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import path from 'node:path';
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

/** Cabeçalhos de segurança de todas as respostas. */
function securityHeaders(res: import('node:http').ServerResponse, https: boolean): void {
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

/** Teto de chaves por `watch`: o painel só renderiza algumas dezenas de cards por aba. */
const MAX_WATCH_KEYS = 3_000;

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
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), 2));
      };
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
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });

  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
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
    ws.send(JSON.stringify(forClient(opts.snapshot(), admin)));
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
  http.listen(opts.port, host, () => log.info(`dashboard em http://localhost:${opts.port}`));

  const listening = new Promise<void>((r) => http.once('listening', () => r()));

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
    broadcast(msg: unknown) {
      const data = JSON.stringify(msg);
      for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    /** Mensagem montada por cliente (ex.: idades só das chaves que ele está vendo). */
    broadcastEach(build: (client: ClientState) => unknown) {
      for (const [ws, client] of clients) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(forClient(build(client), client.admin)));
    },
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
