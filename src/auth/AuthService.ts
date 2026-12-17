import type { IncomingMessage, ServerResponse } from 'node:http';
import { createLogger } from '../core/logger.js';
import { BOOK_NAMES } from '../core/books.js';
import { AuthStore, normEmail, type Role, type User } from './AuthStore.js';
import { dummyPasswordHash, hashPassword, parseCookies, randomPassword, signSession, verifyPassword, verifySession } from './crypto.js';

const log = createLogger('auth');

export interface AuthOptions {
  /** Banco dos usuários (`:memory:` nos testes) */
  dbPath: string;
  /** Segredo das sessões; vazio = gerado e guardado no banco */
  secret: string;
  /** Duração da sessão (dias) */
  sessionDays: number;
  /** Cookie só por HTTPS (produção). Atrás do proxy do Railway, `x-forwarded-proto` também liga. */
  secureCookies: boolean;
  /** Primeiro administrador (criado se não houver nenhum usuário) */
  adminEmail: string;
  adminPassword: string;
  /** Redefine a senha do `adminEmail` para `adminPassword` ao iniciar (para recuperar o acesso) */
  adminForceReset: boolean;
  /** Tentativas erradas antes de bloquear (por IP e por e-mail) e a janela/bloqueio em ms */
  maxFailures: number;
  lockMs: number;
}

export const COOKIE = 'hs_session';
const MIN_PASSWORD = 8;

/** Páginas e arquivos abertos sem login (a tela de login e o que ela usa). */
const PUBLIC = [
  /^\/login(\.html)?$/, /^\/login\.(css|js)$/, /^\/hero-sures(-\d+)?\.(png|webp)$/, /^\/icons\//, /^\/favicon/, /^\/health$/, /^\/auth\/(login|logout)$/,
  // Assinatura (visitante paga e cria a conta): páginas, estilos, imagens do app e a API /pay/*.
  /^\/(assinar|pagamento|cadastro)(\.html)?$/, /^\/assinar\.(css|js)$/, /^\/landing\//, /^\/pay\//,
];
/** Robôs que montam a prévia de links (cartão com imagem) */
export const PREVIEW_BOT = /discordbot|whatsapp|facebookexternalhit|facebot|telegrambot|twitterbot|slackbot|linkedinbot|skypeuripreview|redditbot|embedly|pinterest|vkshare|skype|iframely|mastodon|bluesky|cardyb/i;
/** Prévia de `herosures.app/` para esses robôs (a mesma do /assinar). */
const PREVIEW_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8" />
<title>Hero Sures · Sures, odds aumentadas e um bot que aposta por você</title>
<meta name="description" content="19 casas num só painel, em tempo real: arbitragens, aumentadas, promoções e o bot das aumentadas com análise de cada aposta. US$ 60 por 30 dias, em cripto." />
<meta name="theme-color" content="#070f20" />
<meta property="og:type" content="website" /><meta property="og:site_name" content="Hero Sures" /><meta property="og:locale" content="pt_BR" />
<meta property="og:url" content="https://herosures.app/" />
<meta property="og:title" content="Hero Sures · Sures, odds aumentadas e um bot que aposta por você" />
<meta property="og:description" content="19 casas num só painel, em tempo real: arbitragens, aumentadas, promoções e o bot das aumentadas com análise de cada aposta. US$ 60 por 30 dias, em cripto." />
<meta property="og:image" content="https://herosures.app/landing/og-assinar.jpg" /><meta property="og:image:type" content="image/jpeg" />
<meta property="og:image:width" content="1200" /><meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" /><meta name="twitter:image" content="https://herosures.app/landing/og-assinar.jpg" />
<meta http-equiv="refresh" content="0; url=/login" />
</head><body><a href="/assinar">Hero Sures</a></body></html>`;
/** Com o acesso vencido, só a conta e a renovação ficam abertas. */
const EXPIRED_OK = [/^\/api\/me(\/|$)/, /^\/auth\//];
/** Só administradores */
const ADMIN_ONLY = [/^\/admin(\.html)?$/, /^\/admin\.(css|js)$/, /^\/api\/admin\//, /^\/api\/(sources|health|pairs|quotes)$/];

export type PublicUser = Pick<User, 'id' | 'email' | 'name' | 'role' | 'paidUntil'> & { hiddenBooks: string[]; hasAccess: boolean };

/** Casas que podem ser exclusivas (as do painel). */
const KNOWN_BOOKS = new Set(Object.keys(BOOK_NAMES));
const validBooks = (v: unknown): string[] => {
  if (!Array.isArray(v)) throw new HttpError(400, 'Lista de casas inválida.');
  const out = v.filter((b): b is string => typeof b === 'string' && KNOWN_BOOKS.has(b));
  if (out.length !== v.length) throw new HttpError(400, 'Casa desconhecida na lista.');
  return out;
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** IP do cliente (atrás do proxy do Railway, o primeiro do `x-forwarded-for`). */
export function clientIp(req: IncomingMessage): string {
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'corpo grande demais');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Login, sessão por cookie assinado e as rotas de administração. O servidor HTTP chama:
 *  - `handle()`: responde `/auth/*`, `/api/me*` e `/api/admin/*`;
 *  - `check()`: decide se a requisição pode seguir (sem login: 401 na API, login na página).
 */
export class AuthService {
  private secret = '';
  private readonly failures = new Map<string, { n: number; first: number; lockedUntil: number }>();
  /** Chamado quando o admin liga/desliga casas: o dono do processo para/inicia as fontes e apaga os dados. */
  onBooksToggle?: (disabled: string[]) => Promise<void> | void;
  /** Casas com fonte configurada neste processo (o painel mostra as demais como "sem fonte"). */
  sourceBooks?: () => string[];

  private constructor(
    readonly store: AuthStore,
    private readonly opts: AuthOptions,
    /** Informações do sistema para o painel de admin */
    private readonly system: () => unknown = () => ({}),
  ) {}

  static async create(opts: AuthOptions, system?: () => unknown): Promise<AuthService> {
    const store = await AuthStore.open(opts.dbPath);
    const svc = new AuthService(store, opts, system);
    svc.secret = opts.secret || store.storedSecret();
    await svc.bootstrap();
    return svc;
  }

  close(): void {
    this.store.close();
  }

  /** Cria o primeiro administrador (ou redefine a senha dele, se pedido). */
  private async bootstrap(): Promise<void> {
    const email = normEmail(this.opts.adminEmail || 'admin');
    if (this.store.count() === 0) {
      const password = this.opts.adminPassword || randomPassword();
      this.store.create({ email, name: 'Administrador', role: 'admin', passwordHash: await hashPassword(password) });
      if (this.opts.adminPassword) log.info(`administrador criado: ${email} (senha de ADMIN_PASSWORD)`);
      else log.warn(`administrador criado: ${email} · senha provisória: ${password} · troque no painel de admin`);
      return;
    }
    if (this.opts.adminForceReset && this.opts.adminPassword) {
      const cur = this.store.credentials(email);
      if (cur) {
        this.store.setPassword(cur.user.id, await hashPassword(this.opts.adminPassword));
        this.store.update(cur.user.id, { role: 'admin', active: true });
        log.warn(`senha do administrador ${email} redefinida por ADMIN_FORCE_RESET; desligue essa variável`);
      } else {
        this.store.create({ email, name: 'Administrador', role: 'admin', passwordHash: await hashPassword(this.opts.adminPassword) });
        log.warn(`administrador ${email} criado por ADMIN_FORCE_RESET; desligue essa variável`);
      }
    }
  }

  /** Avisado quando as casas exclusivas mudam (ids dos usuários afetados; `all` = todos). */
  onAccessChange?: (users: number[] | 'all') => void;

  private publicUser(u: User): PublicUser {
    return { id: u.id, email: u.email, name: u.name, role: u.role, paidUntil: u.paidUntil, hasAccess: this.hasAccess(u), hiddenBooks: [...this.hiddenBooks(u)] };
  }

  /** Pode usar o painel? Admin e conta sem prazo sempre; conta paga só até `paidUntil`. */
  hasAccess(u: User | null | undefined, now = Date.now()): boolean {
    if (!u) return false;
    return u.role === 'admin' || u.paidUntil == null || u.paidUntil > now;
  }

  /**
   * Casas que o usuário não vê: as exclusivas que não foram liberadas para ele. Administradores
   * veem todas; sem usuário (login desligado), também.
   */
  hiddenBooks(user: User | null | undefined): Set<string> {
    if (!user || user.role === 'admin') return new Set();
    const exclusive = this.store.exclusiveBooks();
    if (!exclusive.length) return new Set();
    const mine = new Set(this.store.userBooks(user.id));
    return new Set(exclusive.filter((b) => !mine.has(b)));
  }

  isPublic(pathname: string): boolean {
    return PUBLIC.some((re) => re.test(pathname));
  }

  /** Usuário logado da requisição (cookie válido, conta ativa, sessão não revogada). */
  userOf(req: IncomingMessage): User | null {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const claims = verifySession(token, this.secret);
    if (!claims) return null;
    const user = this.store.byId(claims.uid);
    if (!user || !user.active || user.sessionVersion !== claims.v) return null;
    return user;
  }

  /**
   * Pode seguir? Sem login: página -> redireciona para /login; API -> 401. Área de admin sem ser
   * admin: 403. Devolve o usuário quando liberado.
   */
  check(req: IncomingMessage, res: ServerResponse, url: URL): User | 'public' | null {
    if (this.isPublic(url.pathname)) return 'public';
    const user = this.userOf(req);
    const api = url.pathname.startsWith('/api/');
    if (!user) {
      if (api) json(res, 401, { error: 'faça login' });
      else if (url.pathname === '/' && PREVIEW_BOT.test(String(req.headers['user-agent'] ?? ''))) {
        // Leitor de prévia de link (Discord, WhatsApp...): a prévia direto, sem redirecionar.
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' }).end(PREVIEW_HTML);
      } else {
        const next = url.pathname === '/' ? '' : `?next=${encodeURIComponent(url.pathname + url.search)}`;
        res.writeHead(302, { location: `/login${next}`, 'cache-control': 'no-store' }).end();
      }
      return null;
    }
    // Acesso pago vencido: o painel manda para a renovação (a conta continua existindo).
    if (!this.hasAccess(user) && !EXPIRED_OK.some((re) => re.test(url.pathname))) {
      if (api) json(res, 402, { error: 'Seu acesso venceu. Renove em /assinar.' });
      else res.writeHead(302, { location: '/assinar?venceu=1', 'cache-control': 'no-store' }).end();
      return null;
    }
    if (ADMIN_ONLY.some((re) => re.test(url.pathname)) && user.role !== 'admin') {
      if (api) json(res, 403, { error: 'só administradores' });
      else res.writeHead(302, { location: '/' }).end();
      return null;
    }
    // Sessão deslizante: ao abrir uma página com menos da metade do prazo, renova o cookie.
    if (!api && /\.html$|^\/$|^\/admin$|^\/bot$/.test(url.pathname)) this.renew(req, res, user);
    return user;
  }

  /** Requisições que mudam estado: só da mesma origem e com corpo JSON (proteção contra CSRF). */
  sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  private secure(req: IncomingMessage): boolean {
    return this.opts.secureCookies || req.headers['x-forwarded-proto'] === 'https';
  }

  private cookie(req: IncomingMessage, value: string, maxAgeS: number): string {
    return [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeS}`, ...(this.secure(req) ? ['Secure'] : [])].join('; ');
  }

  /** Abre a sessão (cadastro pelo pagamento). */
  startSession(req: IncomingMessage, res: ServerResponse, user: User): void {
    this.issue(req, res, user);
  }

  private issue(req: IncomingMessage, res: ServerResponse, user: User): void {
    const ms = this.opts.sessionDays * 86_400_000;
    const token = signSession({ uid: user.id, v: user.sessionVersion, exp: Date.now() + ms }, this.secret);
    res.setHeader('set-cookie', this.cookie(req, token, Math.floor(ms / 1000)));
  }

  private renew(req: IncomingMessage, res: ServerResponse, user: User): void {
    const claims = verifySession(parseCookies(req.headers.cookie)[COOKIE] ?? '', this.secret);
    if (claims && claims.exp - Date.now() < (this.opts.sessionDays * 86_400_000) / 2) this.issue(req, res, user);
  }

  // ---- limite de tentativas ----
  private locked(key: string, now: number): number {
    const f = this.failures.get(key);
    if (!f) return 0;
    if (f.lockedUntil > now) return f.lockedUntil - now;
    if (now - f.first > this.opts.lockMs) this.failures.delete(key);
    return 0;
  }

  private fail(key: string, now: number): void {
    const f = this.failures.get(key);
    if (!f || now - f.first > this.opts.lockMs) {
      this.failures.set(key, { n: 1, first: now, lockedUntil: 0 });
      return;
    }
    f.n++;
    if (f.n >= this.opts.maxFailures) f.lockedUntil = now + this.opts.lockMs;
    if (this.failures.size > 10_000) this.failures.clear();
  }

  /** Login: confere a senha e devolve o usuário (ou o motivo da recusa). */
  async login(emailRaw: string, password: string, ip: string, now = Date.now()): Promise<{ user: User } | { error: string; status: number }> {
    const email = normEmail(emailRaw);
    const keys = [`ip:${ip}`, `email:${email}`];
    const wait = Math.max(...keys.map((k) => this.locked(k, now)));
    if (wait > 0) {
      this.store.recordLogin({ at: now, email, ip, ok: false, reason: 'bloqueado' });
      return { status: 429, error: `Muitas tentativas. Tente de novo em ${Math.ceil(wait / 60_000)} min.` };
    }
    const cred = email ? this.store.credentials(email) : undefined;
    const ok = await verifyPassword(password, cred?.hash ?? (await dummyPasswordHash()));
    if (!cred || !ok || !cred.user.active) {
      for (const k of keys) this.fail(k, now);
      const reason = !cred ? 'usuário inexistente' : !ok ? 'senha errada' : 'conta desativada';
      this.store.recordLogin({ at: now, email, ip, ok: false, reason });
      return { status: 401, error: cred && ok && !cred.user.active ? 'Conta desativada. Fale com o administrador.' : 'E-mail ou senha incorretos.' };
    }
    for (const k of keys) this.failures.delete(k);
    this.store.touchLogin(cred.user.id, now);
    this.store.recordLogin({ at: now, email, ip, ok: true, reason: null });
    return { user: cred.user };
  }

  /** Rotas de login e de administração. `true` = já respondeu. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    if (!p.startsWith('/auth/') && p !== '/api/me' && !p.startsWith('/api/me/') && !p.startsWith('/api/admin/')) return false;
    const method = req.method ?? 'GET';
    try {
      if (method !== 'GET') {
        if (!this.sameOrigin(req)) throw new HttpError(403, 'origem não permitida');
        if (!String(req.headers['content-type'] ?? '').includes('application/json')) throw new HttpError(415, 'envie JSON');
      }
      if (p === '/auth/login' && method === 'POST') {
        const body = await readBody(req);
        const r = await this.login(str(body.email), typeof body.password === 'string' ? body.password.slice(0, 500) : '', clientIp(req));
        if ('error' in r) return void json(res, r.status, { error: r.error }), true;
        this.issue(req, res, r.user);
        json(res, 200, { ok: true, user: this.publicUser(r.user) });
        return true;
      }
      if (p === '/auth/logout' && method === 'POST') {
        res.setHeader('set-cookie', this.cookie(req, '', 0));
        json(res, 200, { ok: true });
        return true;
      }
      // Daqui para baixo, só logado.
      const me = this.userOf(req);
      if (!me) throw new HttpError(401, 'faça login');
      if (p === '/api/me' && method === 'GET') return void json(res, 200, this.publicUser(me)), true;
      if (p === '/api/me/password' && method === 'POST') {
        const body = await readBody(req);
        const hash = this.store.hashOf(me.id);
        if (!hash || !(await verifyPassword(String(body.current ?? ''), hash))) throw new HttpError(400, 'Senha atual incorreta.');
        const next = this.validPassword(body.next);
        this.store.setPassword(me.id, await hashPassword(next));
        // As outras sessões caem; esta continua com um cookie novo.
        this.issue(req, res, this.store.byId(me.id)!);
        json(res, 200, { ok: true });
        return true;
      }
      if (!p.startsWith('/api/admin/')) throw new HttpError(404, 'rota não existe');
      if (me.role !== 'admin') throw new HttpError(403, 'só administradores');
      await this.admin(req, res, p.slice('/api/admin/'.length), method, me);
      return true;
    } catch (err) {
      if (err instanceof HttpError) json(res, err.status, { error: err.message });
      else {
        log.error(`falha em ${method} ${p}`, err);
        json(res, 500, { error: 'erro interno' });
      }
      return true;
    }
  }

  private validPassword(v: unknown): string {
    const s = typeof v === 'string' ? v : '';
    if (s.length < MIN_PASSWORD) throw new HttpError(400, `A senha precisa de pelo menos ${MIN_PASSWORD} caracteres.`);
    if (s.length > 200) throw new HttpError(400, 'Senha longa demais.');
    return s;
  }

  private validRole(v: unknown): Role {
    if (v !== 'admin' && v !== 'user') throw new HttpError(400, 'Papel inválido.');
    return v;
  }

  private async admin(req: IncomingMessage, res: ServerResponse, route: string, method: string, me: User): Promise<void> {
    if (route === 'users' && method === 'GET') return json(res, 200, this.store.list());
    if (route === 'logins' && method === 'GET') return json(res, 200, this.store.recentLogins(100));
    if (route === 'system' && method === 'GET') return json(res, 200, this.system());
    if (route === 'books' && method === 'GET') {
      // Casas que saíram do painel (ex.: Betarobet, hoje dentro da Altenar) não voltam para a tela do admin.
      const known = (list: string[]) => list.filter((b) => KNOWN_BOOKS.has(b));
      const grants = Object.fromEntries(Object.entries(this.store.allUserBooks()).map(([id, list]) => [id, known(list)]));
      return json(res, 200, {
        books: Object.entries(BOOK_NAMES).map(([id, name]) => ({ id, name })),
        exclusive: known(this.store.exclusiveBooks()),
        grants,
        disabled: known(this.store.disabledBooks() ?? []),
        configured: known(this.sourceBooks?.() ?? []).sort(),
      });
    }
    if (route === 'books/disabled' && method === 'PUT') {
      const body = await readBody(req);
      const disabled = validBooks(body.disabled);
      this.store.setDisabledBooks(disabled);
      await this.onBooksToggle?.(disabled);
      log.info(`casas removidas pelo admin (${me.email}): [${disabled.join(', ')}]`);
      return json(res, 200, { disabled: this.store.disabledBooks() ?? [] });
    }
    if (route === 'books' && method === 'PUT') {
      const body = await readBody(req);
      const exclusive = validBooks(body.exclusive);
      this.store.setExclusiveBooks(exclusive);
      log.info(`casas exclusivas: [${exclusive.join(', ')}] por ${me.email}`);
      this.onAccessChange?.('all');
      return json(res, 200, { exclusive: this.store.exclusiveBooks() });
    }
    if (route === 'users' && method === 'POST') {
      const body = await readBody(req);
      const email = normEmail(str(body.email));
      if (!email || email.length < 3) throw new HttpError(400, 'Informe o e-mail ou usuário.');
      if (this.store.credentials(email)) throw new HttpError(409, 'Já existe um usuário com esse e-mail.');
      const user = this.store.create({
        email,
        name: str(body.name, 80),
        role: this.validRole(body.role ?? 'user'),
        passwordHash: await hashPassword(this.validPassword(body.password)),
      });
      log.info(`usuário criado: ${user.email} (${user.role}) por ${me.email}`);
      return json(res, 201, user);
    }
    const m = route.match(/^users\/(\d+)(?:\/(password|revoke|books))?$/);
    if (!m) throw new HttpError(404, 'rota não existe');
    const id = Number(m[1]);
    const target = this.store.byId(id);
    if (!target) throw new HttpError(404, 'Usuário não encontrado.');
    const self = id === me.id;
    // Nunca deixar o painel sem nenhum administrador ativo.
    const lastAdmin = target.role === 'admin' && target.active && this.store.activeAdmins() <= 1;

    if (m[2] === 'password' && method === 'POST') {
      const body = await readBody(req);
      this.store.setPassword(id, await hashPassword(this.validPassword(body.password)));
      log.info(`senha de ${target.email} redefinida por ${me.email}`);
      if (self) this.issue(req, res, this.store.byId(id)!);
      return json(res, 200, { ok: true });
    }
    if (m[2] === 'books' && method === 'PUT') {
      const body = await readBody(req);
      const books = validBooks(body.books);
      this.store.setUserBooks(id, books);
      log.info(`casas exclusivas de ${target.email}: [${books.join(', ')}] por ${me.email}`);
      this.onAccessChange?.([id]);
      return json(res, 200, { books: this.store.userBooks(id) });
    }
    if (m[2] === 'revoke' && method === 'POST') {
      this.store.revokeSessions(id);
      if (self) this.issue(req, res, this.store.byId(id)!);
      return json(res, 200, { ok: true });
    }
    if (!m[2] && method === 'PATCH') {
      const body = await readBody(req);
      const patch: { name?: string; role?: Role; active?: boolean } = {};
      if (body.name !== undefined) patch.name = str(body.name, 80);
      if (body.role !== undefined) patch.role = this.validRole(body.role);
      if (body.active !== undefined) patch.active = !!body.active;
      if (self && (patch.active === false || patch.role === 'user')) throw new HttpError(400, 'Você não pode desativar nem rebaixar a própria conta.');
      if (lastAdmin && (patch.active === false || patch.role === 'user')) throw new HttpError(400, 'Este é o último administrador ativo.');
      const user = this.store.update(id, patch);
      log.info(`usuário ${target.email} alterado por ${me.email}: ${JSON.stringify(patch)}`);
      return json(res, 200, user);
    }
    if (!m[2] && method === 'DELETE') {
      if (self) throw new HttpError(400, 'Você não pode excluir a própria conta.');
      if (lastAdmin) throw new HttpError(400, 'Este é o último administrador ativo.');
      this.store.remove(id);
      log.info(`usuário ${target.email} excluído por ${me.email}`);
      return json(res, 200, { ok: true });
    }
    throw new HttpError(405, 'método não permitido');
  }
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
