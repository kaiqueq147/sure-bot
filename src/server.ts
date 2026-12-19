import { createHash, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthService } from './auth/AuthService.js';
import { createLogger } from './core/logger.js';
import { recordTime } from './core/workQueue.js';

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
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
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
  /** HTML: CSS/JS referenciados com `?v=` e a versão de cada um na hora da reescrita */
  deps?: Array<{ file: string; etag: string }>;
}

/** CSS e JS do próprio site referenciados no HTML: ganham `?v=<versão>` e cache longo. */
const VERSIONED_REF = /\b(href|src)="(\/[\w./-]+\.(?:css|js))"/g;
/** Versão curta usada no `?v=` (prefixo do ETag). */
const versionOf = (a: Asset) => a.etag.slice(1, 11);
/** Imagens públicas (sem dado de usuário) */
const PUBLIC_IMG = /^\/(landing|icons)\/|^\/(favicon|hero-sures)/;

/**
 * Cache no navegador: CSS/JS com `?v=` da versão atual nunca são reconferidos (a URL muda quando
 * o arquivo muda); imagens e ícones valem 1h e depois se renovam em segundo plano; o resto (HTML)
 * é sempre conferido pelo ETag. `private`: tudo passa pelo login, nada fica em cache compartilhado.
 * Exceção: as imagens abertas sem login (página de assinatura, ícones) são `public`, para o proxy de
 * imagens do Discord e do WhatsApp mostrar a prévia do link.
 */
function cacheControl(asset: Asset, url: URL): string {
  const v = url.searchParams.get('v');
  if (v && v === versionOf(asset)) return 'private, max-age=31536000, immutable';
  if (asset.type.startsWith('image/')) return `${PUBLIC_IMG.test(url.pathname) ? 'public' : 'private'}, max-age=3600, stale-while-revalidate=86400`;
  return 'no-cache';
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
const PAGES: Record<string, string> = {
  '/': '/index.html',
  '/login': '/login.html',
  '/admin': '/admin.html',
  '/assinar': '/assinar.html',
  '/pagamento': '/pagamento.html',
  '/cadastro': '/cadastro.html',
  '/bot': '/bot.html',
};

/** Estado de cada cliente do WebSocket. */
export interface ClientState {
  /**
   * Chaves de quote que o painel tem na tela (mensagem `watch`). As idades das odds vão só
   * para essas chaves; `null` = cliente antigo que nunca mandou `watch` (recebe tudo).
   */
  watch: Set<string> | null;
  /** Administrador (ou login desligado): recebe o estado das fontes e a saúde das casas */
  admin: boolean;
  /**
   * Preferências de exibição do painel (query string do `/ws` e mensagens `prefs`): o servidor
   * manda a cada painel só o que ele mostra. Valores em texto; quem usa interpreta.
   */
  prefs: Record<string, string>;
  /** Ids das oportunidades que este painel tem agora (para avisar quando saem do filtro dele) */
  opps: Set<string>;
  /** Listas sob demanda que o painel assina (ex.: `ev`, depois que a aba EV abre) */
  subs: Set<string>;
  /** Usuário do painel (null com login desligado) */
  userId: number | null;
  /** Casas exclusivas que este usuário não vê: nada delas sai para ele */
  hidden: Set<string>;
}

/** Quem faz a requisição na API: as casas exclusivas que ele não vê. */
export interface Viewer {
  admin: boolean;
  hidden: Set<string>;
  /** Usuário logado (0 = login desligado, uso local) */
  userId: number;
}

/** Teto de preferências por cliente (chaves curtas e poucas). */
const MAX_PREFS = 32;

/** Preferências válidas: chave curta, valor texto/número/booleano curto (a lista de casas cabe). */
export function parsePrefs(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = input instanceof URLSearchParams ? [...input] : input && typeof input === 'object' ? Object.entries(input) : [];
  for (const [k, v] of entries.slice(0, MAX_PREFS)) {
    if (!/^[a-zA-Z]{1,16}$/.test(k) || k === 'type') continue;
    if (typeof v === 'boolean') out[k] = v ? '1' : '0';
    else if ((typeof v === 'string' || typeof v === 'number') && String(v).length <= 512) out[k] = String(v);
  }
  return out;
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

/** Escolhe o que um painel recebe de uma mensagem transmitida (`undefined` = nada). */
export type Route = (client: ClientState) => unknown;

export interface ServerOptions {
  port: number;
  /** Interface de escuta. 0.0.0.0 para o processo aceitar tráfego de fora do container. */
  host?: string;
  publicDir: string;
  /** Rotas JSON de diagnóstico: `GET /api/<nome>` */
  api: Record<string, (params: URLSearchParams, viewer: Viewer) => unknown>;
  /** `POST /api/<nome>` com corpo JSON */
  post?: Record<string, (body: unknown, params: URLSearchParams, viewer: Viewer) => unknown>;
  /** Mensagem enviada a cada cliente recém-conectado (já com as preferências dele) */
  snapshot: (client: ClientState) => unknown;
  /** O painel mudou as preferências: a resposta (se houver) vai só para ele */
  onPrefs?: (client: ClientState) => unknown;
  /** Painel conectou, saiu ou mudou as preferências (para recalcular o que os motores montam) */
  onClients?: () => void;
  /** Login obrigatório (painel, API e WebSocket). Sem isso, tudo fica aberto (uso local). */
  auth?: AuthService;
  /**
   * `GET /internal/<nome>` para outros serviços (ex.: o alerta do Discord), fora do login e
   * protegido pelo cabeçalho `x-internal-token`. Sem token configurado, a rota não existe.
   */
  internal?: { token: string; routes: Record<string, (query: URLSearchParams) => unknown> };
  /** Assinatura em cripto: `/pay/*` e as rotas de pagamento do admin */
  billing?: { handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> };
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

    if (url.pathname.startsWith('/internal/')) {
      const handler = opts.internal?.token ? opts.internal.routes[url.pathname.slice(10)] : undefined;
      const sent = Buffer.from(String(req.headers['x-internal-token'] ?? ''));
      const want = Buffer.from(opts.internal?.token ?? '');
      if (!handler || sent.length !== want.length || !timingSafeEqual(sent, want)) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
        return;
      }
      // Comprimido como a API: as promoções do alerta do Discord são ~670 KB a cada 20 s.
      res.setHeader('cache-control', 'no-store');
      const t = performance.now();
      const body = Buffer.from(JSON.stringify(handler(url.searchParams)));
      recordTime(`internal ${url.pathname.slice(10)}`, performance.now() - t);
      return void sendBody(req, res, 200, 'application/json', body);
    }

    const auth = opts.auth;
    let viewer: Viewer = { admin: true, hidden: new Set(), userId: 0 };
    if (auth) {
      if (opts.billing && (await opts.billing.handle(req, res, url))) return;
      if (await auth.handle(req, res, url)) return;
      const who = auth.check(req, res, url);
      if (!who) return;
      if (who !== 'public') viewer = { admin: who.role === 'admin', hidden: auth.hiddenBooks(who), userId: who.id };
    }

    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      // JSON compacto (`?pretty` indenta para leitura) e comprimido quando o cliente aceita.
      const indent = url.searchParams.has('pretty') ? 2 : undefined;
      const json = (code: number, body: unknown) =>
        sendBody(req, res, code, 'application/json', Buffer.from(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), indent)));
      /**
       * Rota com o tempo síncrono dela (a parte até o primeiro `await` e a serialização) nas contas
       * de `/internal/perf`: a espera de rede de uma rota async não segura o event loop.
       */
      const timed = async (run: () => unknown) => {
        let t = performance.now();
        const out = run();
        let ms = performance.now() - t;
        const value = await out;
        t = performance.now();
        json(200, value);
        ms += performance.now() - t;
        recordTime(`api ${name}`, ms);
      };
      try {
        if (req.method === 'POST') {
          // Mesma origem e corpo JSON: um site de fora não consegue disparar essas ações.
          if (auth && (!auth.sameOrigin(req) || !String(req.headers['content-type'] ?? '').includes('application/json')))
            return void json(403, { error: 'requisição recusada' });
          const handler = opts.post?.[name];
          if (!handler) return void json(404, { error: `rota POST /api/${name} não existe` });
          const body = await readJson(req);
          return void (await timed(() => handler(body, url.searchParams, viewer)));
        }
        const handler = opts.api[name];
        if (!handler) return void json(404, { error: `rota /api/${name} não existe` });
        return void (await timed(() => handler(url.searchParams, viewer)));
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
    // ETag sempre: mesmo sem cache longo, o navegador só baixa de novo quando o arquivo mudou.
    const headers: Record<string, string> = { 'content-type': asset.type, 'cache-control': cacheControl(asset, url), etag: asset.etag, vary: 'Accept-Encoding' };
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
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && (await depsFresh(cached))) return cached;
    let raw: Buffer = await readFile(file);
    const ext = path.extname(file);
    let deps: Asset['deps'];
    if (ext === '.html') ({ raw, deps } = await versionRefs(raw));
    const asset: Asset = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      etag: `"${createHash('sha1').update(raw).digest('base64url').slice(0, 22)}"`,
      type: MIME[ext] ?? 'application/octet-stream',
      compressible: COMPRESSIBLE.has(ext) && raw.length >= COMPRESS_MIN_BYTES,
      raw,
      encoded: new Map(),
      deps,
    };
    assets.set(file, asset);
    return asset;
  }

  /** O HTML guardado ainda aponta para as versões atuais do CSS/JS? */
  async function depsFresh(asset: Asset): Promise<boolean> {
    for (const d of asset.deps ?? []) {
      try {
        if ((await loadAsset(d.file)).etag !== d.etag) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * Troca `/app.js` por `/app.js?v=<versão>` no HTML: o navegador guarda o arquivo de vez e, nas
   * visitas seguintes, só o HTML é conferido (antes eram uma ida e volta por arquivo).
   */
  async function versionRefs(raw: Buffer): Promise<{ raw: Buffer; deps: NonNullable<Asset['deps']> }> {
    const html = raw.toString('utf8');
    const deps: NonNullable<Asset['deps']> = [];
    const refs = new Map<string, string>();
    for (const [, , ref] of html.matchAll(VERSIONED_REF)) {
      if (refs.has(ref)) continue;
      const file = path.resolve(root, '.' + ref);
      if (!file.startsWith(root + path.sep)) continue;
      try {
        const dep = await loadAsset(file);
        refs.set(ref, `${ref}?v=${versionOf(dep)}`);
        deps.push({ file, etag: dep.etag });
      } catch {
        // arquivo não existe: a referência fica como está
      }
    }
    const out = html.replace(VERSIONED_REF, (all, attr: string, ref: string) => (refs.has(ref) ? `${attr}="${refs.get(ref)}"` : all));
    return { raw: Buffer.from(out), deps };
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
          const user = opts.auth!.userOf(info.req);
          const ok = !!user && opts.auth!.hasAccess(user) && opts.auth!.sameOrigin(info.req);
          done(ok, ok ? undefined : 401);
        }
      : undefined,
  });
  const alive = new WeakSet<WebSocket>();

  const clients = new Map<WebSocket, ClientState>();

  wss.on('connection', (ws, req) => {
    alive.add(ws);
    // Versão atual do painel: a aba aberta desde antes de um deploy compara com a dela e recarrega.
    void Promise.all(['app.js', 'hero.css'].map((f) => loadAsset(path.join(root, f)).then(versionOf)))
      .then(([app, css]) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'build', app, css })))
      .catch(() => undefined);
    const user = opts.auth ? opts.auth.userOf(req) : null;
    const admin = opts.auth ? user?.role === 'admin' : true;
    const prefs = parsePrefs(new URL(req.url ?? '/', 'http://localhost').searchParams);
    const hidden = opts.auth ? opts.auth.hiddenBooks(user) : new Set<string>();
    const client: ClientState = { watch: null, admin, prefs, opps: new Set(), subs: new Set(), userId: user?.id ?? null, hidden };
    clients.set(ws, client);
    ws.on('pong', () => alive.add(ws));
    ws.on('close', () => {
      clients.delete(ws);
      opts.onClients?.();
    });
    ws.on('message', (raw) => {
      let msg: { type?: string; keys?: unknown; prefs?: unknown };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return; // mensagem malformada: ignora
      }
      if (msg.type === 'watch' && Array.isArray(msg.keys)) {
        const keys = msg.keys.filter((k): k is string => typeof k === 'string').slice(0, MAX_WATCH_KEYS);
        client.watch = new Set(keys);
      } else if (msg.type === 'prefs') {
        // O painel manda sempre o conjunto completo: substitui (chave ausente = valor padrão).
        client.prefs = parsePrefs(msg.prefs);
        // O que está na fila sai antes, já filtrado pelas preferências novas; a resposta vem depois.
        flush();
        const t = performance.now();
        const reply = opts.onPrefs?.(client);
        if (reply !== undefined && ws.readyState === WebSocket.OPEN) ws.send(wireJson(forClient(reply, client.admin)));
        opts.onClients?.();
        recordTime('painel: prefs', performance.now() - t);
      }
    });
    // Carregar o painel: o snapshot inteiro (todas as operações do usuário) montado e serializado aqui.
    let t = performance.now();
    const snapshot = wireJson(forClient(opts.snapshot(client), admin));
    recordTime('painel: snapshot', performance.now() - t);
    ws.send(snapshot);
    t = performance.now();
    opts.onClients?.();
    recordTime('painel: onClients', performance.now() - t);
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
  /** `dead`: substituída por uma mais nova de mesma chave. Com `route`, `msg` não é enviada. */
  type Pending = { msg: unknown; route?: Route; dead?: boolean };
  let pending: Pending[] = [];
  const pendingByKey = new Map<string, Pending>();
  let flushTimer: NodeJS.Timeout | undefined;
  function flush(): void {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const items = pending.filter((p) => !p.dead);
    pending = [];
    pendingByKey.clear();
    if (!items.length) return;
    if (!items.some((p) => p.route)) {
      // Um JSON só para todos os clientes (mensagens transmitidas não têm campos de administrador).
      const data = wireJson(items.length === 1 ? items[0].msg : { type: 'batch', items: items.map((p) => p.msg) });
      for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
      return;
    }
    // Com rota, cada painel recebe a sua seleção; cada mensagem é serializada uma vez só.
    const json = new Map<unknown, string>();
    const enc = (m: unknown) => {
      let s = json.get(m);
      if (s === undefined) json.set(m, (s = wireJson(m)));
      return s;
    };
    for (const [ws, client] of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const parts: string[] = [];
      for (const p of items) {
        const m = p.route ? p.route(client) : p.msg;
        if (m !== undefined) parts.push(enc(m));
      }
      if (parts.length) ws.send(parts.length === 1 ? parts[0] : `{"type":"batch","items":[${parts.join(',')}]}`);
    }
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
     * Com `route`, cada painel recebe o que ela devolver para ele (`undefined` = nada), na hora do envio.
     */
    broadcast(msg: unknown, key?: string, route?: Route) {
      if (!wss.clients.size) return;
      const prev = key ? pendingByKey.get(key) : undefined;
      if (prev) prev.dead = true;
      const item: Pending = { msg, route };
      pending.push(item);
      if (key) pendingByKey.set(key, item);
      flushTimer ??= setTimeout(flush, BATCH_MS);
    },
    /** Percorre os painéis conectados. */
    eachClient(fn: (client: ClientState) => void) {
      for (const c of clients.values()) fn(c);
    },
    /** Mensagem montada por cliente (ex.: idades só das chaves que ele está vendo); `undefined` = nada para ele. */
    broadcastEach(build: (client: ClientState) => unknown) {
      flush();
      for (const [ws, client] of clients) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        const msg = build(client);
        if (msg !== undefined) ws.send(wireJson(forClient(msg, client.admin)));
      }
    },
    /** Envia já o que está na fila. */
    flush,
    /** Derruba os painéis escolhidos: eles reconectam sozinhos e recebem um snapshot novo. */
    dropClients(pick: (client: ClientState) => boolean) {
      for (const [ws, client] of clients) if (pick(client)) ws.close(4001, 'acesso mudou');
    },
    async close() {
      flush();
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
