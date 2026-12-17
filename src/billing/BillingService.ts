/**
 * Assinatura em cripto (porte do pagamento do herofixed): cobrança avulsa que libera `days` dias
 * de acesso, sem renovação automática (o cliente paga de novo no fim).
 *
 * Regra de ouro: o acesso só é liberado depois de conferir o pagamento NA BLOCKCHAIN (valor exato
 * + carteira de recebimento + confirmações). O valor quebrado de cada cobrança (ex.: 60,4137 USDC)
 * liga o depósito ao e-mail. Corretoras costumam descontar a taxa de saque: fora do valor exato,
 * aceita de 3% a menos até 10% a mais, só dentro do prazo e se nenhuma outra cobrança aberta
 * da mesma moeda/rede bater.
 *
 * Fluxo: /assinar (escolhe moeda e informa o e-mail) → /pagamento?t= (endereço e valor; confere
 * sozinho) → /cadastro?t= (nome e senha; e-mail travado). Quem já tem conta e está logado renova:
 * os dias entram direto na conta.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync as Db } from 'node:sqlite';
import type { AuthService } from '../auth/AuthService.js';
import { normEmail, type User } from '../auth/AuthStore.js';
import { hashPassword } from '../auth/crypto.js';
import { createLogger } from '../core/logger.js';
import { blockNumber, evmBlockTime, evmIncoming, optionOf, OPTIONS, solIncoming, solPrice, type Incoming, type PayOption, type Chain } from './chains.js';

const log = createLogger('billing');

export interface BillingOptions {
  /** Preço em dólar (stablecoin = 1:1; SOL convertido pela cotação na hora da cobrança) */
  priceUsd: number;
  /** Dias de acesso por pagamento */
  days: number;
  /** Carteira 0x que recebe em todas as redes EVM */
  evmAddress: string;
  /** Carteira Solana (USDC, USDT e SOL) */
  solAddress: string;
}

interface PaymentRow {
  id: number;
  token_hash: string;
  method: string;
  email: string;
  user_id: number | null;
  amount: number;
  units: number;
  currency: string;
  days: number;
  status: 'pending' | 'paid' | 'expired';
  provider_id: string | null;
  start_block: number | null;
  scan_block: number | null;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
  used_at: number | null;
  used_by: number | null;
  checked_at: number | null;
  note: string | null;
  quote_usd: number | null;
  received: number | null;
  manual: number;
}

const CRYPTO_TTL = 3 * 3600; // stablecoin: 3 h para enviar
const SOL_TTL = 3600; // SOL: 1 h (a cotação fica travada na cobrança)
const NEAR_LOW = 0.97;
const NEAR_HIGH = 1.1;
const MIN_PASSWORD = 8;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const nowS = () => Math.floor(Date.now() / 1000);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, limit = 16 * 1024): Promise<Record<string, unknown>> {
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

export class BillingService {
  private readonly db: Db;
  private timer: NodeJS.Timeout | null = null;
  private readonly creates = new Map<string, number[]>();

  constructor(
    private readonly auth: AuthService,
    private readonly opts: BillingOptions,
  ) {
    this.db = auth.store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        method TEXT NOT NULL,
        email TEXT NOT NULL,
        user_id INTEGER,
        amount REAL NOT NULL,
        units INTEGER NOT NULL,
        currency TEXT NOT NULL,
        days INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        provider_id TEXT UNIQUE,
        start_block INTEGER,
        scan_block INTEGER,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        paid_at INTEGER,
        used_at INTEGER,
        used_by INTEGER,
        checked_at INTEGER,
        note TEXT,
        quote_usd REAL,
        received REAL,
        manual INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS payments_status ON payments(status, created_at);
    `);
  }

  // ---------------------------------------------------------------- configuração

  private receiverOf(o: PayOption & { net: Chain }): string | null {
    if (o.net.kind === 'solana') return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(this.opts.solAddress) ? this.opts.solAddress : null;
    return /^0x[0-9a-fA-F]{40}$/.test(this.opts.evmAddress) ? this.opts.evmAddress : null;
  }

  ready(): boolean {
    return Object.keys(OPTIONS).some((k) => this.receiverOf(optionOf(k)!));
  }

  /** O que a tela de assinatura mostra (preço, prazo e as moedas aceitas). */
  methods() {
    return Object.keys(OPTIONS)
      .map((k) => optionOf(k)!)
      .filter((o) => this.receiverOf(o))
      .map((o) => ({
        key: o.key,
        asset: o.asset,
        chain: o.chain,
        network: o.net.name,
        amount: this.opts.priceUsd,
        quoted: !!o.native,
        highFee: !!o.highFee,
        contract: o.mint ?? o.tokens?.[0] ?? null,
      }));
  }

  // ---------------------------------------------------------------- cobranças

  private byToken(token: string): PaymentRow | null {
    return token ? ((this.db.prepare('SELECT * FROM payments WHERE token_hash = ?').get(sha(token)) as unknown as PaymentRow | undefined) ?? null) : null;
  }
  private byId(id: number): PaymentRow | null {
    return (this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as unknown as PaymentRow | undefined) ?? null;
  }
  private fmtUnits(units: number, o: PayOption) {
    return (units / 10 ** o.dec).toFixed(o.native ? 6 : 4);
  }

  /** O que o navegador de quem paga vê (o token da cobrança é o segredo). */
  publicPayment(p: PaymentRow) {
    const o = optionOf(p.method)!;
    const address = this.receiverOf(o);
    const contract = o.mint ?? o.tokens?.[0] ?? null;
    return {
      method: p.method,
      status: p.status,
      email: p.email,
      days: p.days,
      expires_at: p.expires_at,
      paid_at: p.paid_at,
      used: !!p.used_at,
      renewal: !!p.user_id,
      crypto: {
        key: o.key,
        asset: o.asset,
        chain: o.chain,
        network: o.net.name,
        address,
        address_url: address ? o.net.addr + address : null,
        amount: this.fmtUnits(p.units, o),
        usd: o.native ? Math.round(p.amount * (p.quote_usd ?? 0)) : null,
        contract,
        contract_url: contract ? o.net.token + contract : null,
        tx_url: p.provider_id ? this.txUrl(p, o) : null,
        high_fee: !!o.highFee,
      },
    };
  }

  private txUrl(p: PaymentRow, o: PayOption & { net: Chain }): string | null {
    if (!p.provider_id) return null;
    if (o.net.kind === 'solana') return o.net.tx + p.provider_id.replace(/^sol:/, '');
    return o.net.tx + p.provider_id.split(':')[1];
  }

  /** Cria a cobrança com valor único por moeda/rede. Devolve o token (segredo do link). */
  async create(method: string, email: string, userId: number | null): Promise<string> {
    const o = optionOf(method);
    if (!o) throw new HttpError(400, 'Forma de pagamento inválida.');
    email = normEmail(email);
    if (!this.receiverOf(o)) throw new HttpError(400, `Pagamento em ${o.asset} na ${o.net.name} ainda não está disponível.`);
    const t = nowS();
    const busy = new Set(
      (this.db.prepare(`SELECT units FROM payments WHERE method = ? AND (status = 'pending' OR created_at > ?)`).all(o.key, t - 7 * 86400) as Array<{ units: number }>).map((r) => r.units),
    );
    let baseUnits: number;
    let note: string | null = null;
    let quote = 1;
    if (o.native) {
      // SOL: converte o preço pela cotação de agora; 3 casas + sufixo único de 6 casas
      const px = await solPrice().catch((e: Error) => {
        throw new HttpError(503, e.message);
      });
      baseUnits = Math.round((this.opts.priceUsd / px) * 1000) * 1e6;
      note = `cotação SOL US$ ${px.toFixed(2)}`;
      quote = px;
    } else {
      baseUnits = Math.round(this.opts.priceUsd * 10 ** o.dec);
    }
    let units: number | null = null;
    for (let i = 0; i < 200 && units == null; i++) {
      // stable: +0,0001 a +0,9999 | SOL: +0,000001 a +0,000999
      const u = o.native ? baseUnits + randomInt(1, 1000) * 1000 : baseUnits + randomInt(1, 10000) * 100;
      if (!busy.has(u)) units = u;
    }
    if (units == null) throw new HttpError(503, 'Muitas cobranças abertas: tente de novo em alguns minutos.');
    const startBlock = o.net.kind === 'evm' ? (await blockNumber(o.net).catch((e: Error) => {
      throw new HttpError(503, e.message);
    })) - 5 : null;
    const token = randomBytes(24).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO payments (token_hash, method, email, user_id, amount, units, currency, days, start_block, scan_block, created_at, expires_at, note, quote_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sha(token), o.key, email, userId, units / 10 ** o.dec, units, o.asset, this.opts.days, startBlock, startBlock, t, t + (o.native ? SOL_TTL : CRYPTO_TTL), note, quote);
    log.info(`cobrança ${o.key} de ${email}${userId ? ' (renovação)' : ''}: ${this.fmtUnits(units, o)} ${o.asset}`);
    return token;
  }

  // ---------------------------------------------------------------- confirmação

  /** Marca como pago (uma vez só) e, se a cobrança é de quem já tem conta, soma os dias. */
  markPaid(p: PaymentRow, providerId: string | null, note: string | null, received: number | null | undefined): PaymentRow {
    const manual = received === null ? 1 : 0;
    const got = received === undefined ? p.amount : received;
    const r = this.db
      .prepare(`UPDATE payments SET status = 'paid', paid_at = ?, provider_id = COALESCE(?, provider_id), note = COALESCE(?, note), received = ?, manual = ? WHERE id = ? AND status != 'paid'`)
      .run(nowS(), providerId, note, got, manual, p.id);
    const fresh = this.byId(p.id)!;
    if (r.changes) log.info(`pagamento confirmado: ${fresh.email} · ${fresh.amount} ${fresh.currency} (${fresh.method})${note ? ` · ${note}` : ''}`);
    if (r.changes && fresh.user_id) this.apply(fresh, fresh.user_id);
    return fresh;
  }

  /**
   * Soma os dias pagos na conta (idempotente). Conta sem prazo (criada pelo admin) continua sem
   * prazo: pagar nunca encurta o acesso de ninguém.
   */
  private apply(p: PaymentRow, userId: number): boolean {
    const r = this.db.prepare(`UPDATE payments SET used_at = ?, used_by = ? WHERE id = ? AND status = 'paid' AND used_at IS NULL`).run(nowS(), userId, p.id);
    if (!r.changes) return false;
    const u = this.auth.store.byId(userId);
    if (u && u.paidUntil != null) this.auth.store.extendAccess(userId, p.days);
    return true;
  }

  private nearOk(units: number, p: PaymentRow) {
    return units >= p.units * NEAR_LOW && units <= p.units * NEAR_HIGH;
  }
  private inWindow(ts: number, p: PaymentRow) {
    return ts >= p.created_at - 120 && ts <= p.expires_at + 600;
  }
  /** A entrada (valor aproximado) serve só a esta cobrança? Senão fica para o admin. */
  private nearUnique(p: PaymentRow, units: number, ts: number): boolean {
    const rows = this.db.prepare(`SELECT * FROM payments WHERE method = ? AND status IN ('pending', 'expired')`).all(p.method) as unknown as PaymentRow[];
    const fits = rows.filter((q) => this.nearOk(units, q) && this.inWindow(ts, q));
    return fits.length === 1 && fits[0].id === p.id;
  }
  private used(providerId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM payments WHERE provider_id = ?').get(providerId);
  }

  /** Confere na blockchain e atualiza a cobrança. Seguro de chamar várias vezes. */
  async refresh(p: PaymentRow | null, force = false): Promise<PaymentRow | null> {
    if (!p || p.status !== 'pending') return p;
    const t = nowS();
    if (!force && p.checked_at && t - p.checked_at < 8) return p; // no máximo 1 consulta a cada 8 s
    this.db.prepare('UPDATE payments SET checked_at = ? WHERE id = ?').run(t, p.id);
    const o = optionOf(p.method);
    const receiver = o && this.receiverOf(o);
    if (!o || !receiver) return p;
    try {
      if (o.net.kind === 'evm') return await this.refreshEvm(p, o, receiver);
      return await this.refreshSolana(p, o, receiver);
    } catch (e) {
      log.warn(`falha ao conferir ${p.method} #${p.id}: ${(e as Error).message}`);
      return this.byId(p.id);
    }
  }

  private async refreshEvm(p: PaymentRow, o: PayOption & { net: Chain }, receiver: string): Promise<PaymentRow> {
    const { items, next, done } = await evmIncoming(o, receiver, p.scan_block ?? p.start_block ?? 0);
    for (const it of items) {
      if (this.used(it.providerId)) continue;
      if (it.units === p.units) {
        this.db.prepare('UPDATE payments SET scan_block = ? WHERE id = ?').run(next, p.id);
        return this.markPaid(p, it.providerId, null, undefined);
      }
      if (!this.nearOk(it.units, p)) continue;
      const ts = it.block ? await evmBlockTime(o.net, it.block) : undefined;
      if (ts && this.inWindow(ts, p) && this.nearUnique(p, it.units, ts)) {
        this.db.prepare('UPDATE payments SET scan_block = ? WHERE id = ?').run(next, p.id);
        return this.markPaid(p, it.providerId, this.nearNote(it, p, o), it.units / 10 ** o.dec);
      }
    }
    this.db.prepare('UPDATE payments SET scan_block = ? WHERE id = ?').run(next, p.id);
    // Venceu e a blockchain já foi lida até depois do vencimento: encerra.
    if (nowS() > p.expires_at + 600 && done) this.db.prepare(`UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'`).run(p.id);
    return this.byId(p.id)!;
  }

  private async refreshSolana(p: PaymentRow, o: PayOption & { net: Chain }, owner: string): Promise<PaymentRow> {
    const items = await solIncoming(o, owner, p.created_at - 120);
    let near: Incoming | null = null;
    for (const it of items) {
      if (this.used(it.providerId)) continue;
      if (it.units === p.units) return this.markPaid(p, it.providerId, null, undefined);
      if (!near && this.nearOk(it.units, p) && it.ts && this.inWindow(it.ts, p)) near = it;
    }
    if (near && this.nearUnique(p, near.units, near.ts!)) return this.markPaid(p, near.providerId, this.nearNote(near, p, o), near.units / 10 ** o.dec);
    if (nowS() > p.expires_at + 600) this.db.prepare(`UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'`).run(p.id);
    return this.byId(p.id)!;
  }

  private nearNote(it: Incoming, p: PaymentRow, o: PayOption) {
    return `valor aproximado: recebido ${this.fmtUnits(it.units, o)} ${o.asset}, esperado ${this.fmtUnits(p.units, o)}`;
  }

  /** Confere as pendentes (até 24 h depois de vencer: depósito que caiu no prazo e só foi lido depois). */
  async refreshPending(limit = 30): Promise<void> {
    const rows = this.db.prepare(`SELECT * FROM payments WHERE status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT ?`).all(nowS() - 86400, limit) as unknown as PaymentRow[];
    for (const p of rows) await this.refresh(p);
  }

  /** Confere as pendentes a cada minuto: libera mesmo com a tela do cliente fechada. */
  start(): void {
    if (this.timer || !this.ready()) return;
    const tick = () => void this.refreshPending().catch((e: Error) => log.warn(`conferência automática falhou: ${e.message}`));
    setTimeout(tick, 15_000).unref();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
    log.info(`assinatura em cripto ligada: US$ ${this.opts.priceUsd} por ${this.opts.days} dias (${this.methods().length} moedas/redes)`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---------------------------------------------------------------- cadastro

  /**
   * Conta a partir de um pagamento confirmado e ainda não usado. E-mail que já tem conta recebe os
   * dias e entra com a senha dele (não troca a senha de ninguém).
   */
  async register(token: string, name: string, password: string): Promise<{ user: User; existed: boolean }> {
    const p = this.byToken(token);
    if (!p) throw new HttpError(404, 'Pagamento não encontrado.');
    if (p.user_id || p.used_at) throw new HttpError(409, 'Este pagamento já foi usado: entre com seu e-mail e senha.');
    if (p.status !== 'paid') throw new HttpError(402, 'Pagamento ainda não confirmado.');
    const cur = this.auth.store.credentials(p.email);
    if (cur) {
      this.apply(p, cur.user.id);
      return { user: this.auth.store.byId(cur.user.id)!, existed: true };
    }
    if (password.length < MIN_PASSWORD) throw new HttpError(400, `A senha precisa de pelo menos ${MIN_PASSWORD} caracteres.`);
    if (password.length > 200) throw new HttpError(400, 'Senha longa demais.');
    const user = this.auth.store.create({ email: p.email, name, role: 'user', passwordHash: await hashPassword(password), paidUntil: Date.now() + p.days * 86_400_000 });
    this.db.prepare(`UPDATE payments SET used_at = ?, used_by = ? WHERE id = ?`).run(nowS(), user.id, p.id);
    log.info(`conta criada pelo pagamento: ${user.email}`);
    return { user, existed: false };
  }

  // ---------------------------------------------------------------- admin

  listPayments() {
    return (this.db.prepare(`SELECT * FROM payments ORDER BY created_at DESC LIMIT 200`).all() as unknown as PaymentRow[]).map((p) => {
      const o = optionOf(p.method);
      return {
        id: p.id,
        email: p.email,
        method: p.method,
        asset: o?.asset ?? p.currency,
        network: o?.net.name ?? null,
        amount: p.amount,
        received: p.received,
        days: p.days,
        status: p.status,
        renewal: !!p.user_id,
        used: !!p.used_at,
        manual: !!p.manual,
        note: p.note,
        createdAt: p.created_at * 1000,
        paidAt: p.paid_at ? p.paid_at * 1000 : null,
        expiresAt: p.expires_at * 1000,
        txUrl: o ? this.txUrl(p, o) : null,
      };
    });
  }

  // ---------------------------------------------------------------- rotas

  private allowCreate(ip: string): boolean {
    const t = Date.now();
    const list = (this.creates.get(ip) ?? []).filter((x) => t - x < 3_600_000);
    if (list.length >= 12) return false;
    list.push(t);
    this.creates.set(ip, list);
    if (this.creates.size > 5000) this.creates.clear();
    return true;
  }

  /**
   * `/pay/*` (público) e `/api/admin/payments*`, `/api/admin/users/:id/access` e `/api/admin/users/access-all` (admin).
   * `true` = já respondeu.
   */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    const adminRoute = p === '/api/admin/payments' || /^\/api\/admin\/payments\/\d+\/confirm$/.test(p) || /^\/api\/admin\/users\/\d+\/access$/.test(p) || p === '/api/admin/users/access-all';
    if (!p.startsWith('/pay/') && !adminRoute) return false;
    const method = req.method ?? 'GET';
    try {
      if (method !== 'GET') {
        if (!this.auth.sameOrigin(req)) throw new HttpError(403, 'origem não permitida');
        if (!String(req.headers['content-type'] ?? '').includes('application/json')) throw new HttpError(415, 'envie JSON');
      }
      const me = this.auth.userOf(req);
      if (adminRoute) {
        if (!me) throw new HttpError(401, 'faça login');
        if (me.role !== 'admin') throw new HttpError(403, 'só administradores');
        return void (await this.admin(req, res, p, method, me)), true;
      }

      if (p === '/pay/options' && method === 'GET') {
        return void json(res, 200, {
          ready: this.ready(),
          priceUsd: this.opts.priceUsd,
          days: this.opts.days,
          methods: this.methods(),
          me: me ? { email: me.email, name: me.name, role: me.role, paidUntil: me.paidUntil, hasAccess: this.auth.hasAccess(me) } : null,
        }), true;
      }
      if (p === '/pay/create' && method === 'POST') {
        const body = await readBody(req);
        const email = me ? me.email : normEmail(str(body.email));
        if (!me && !EMAIL_RE.test(email)) throw new HttpError(400, 'Informe um e-mail válido.');
        if (!this.allowCreate(String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '?').split(',')[0].trim()))
          throw new HttpError(429, 'Muitas cobranças em pouco tempo. Tente de novo mais tarde.');
        const token = await this.create(str(body.method, 40), email, me ? me.id : null);
        return void json(res, 200, { ok: true, url: `/pagamento?t=${encodeURIComponent(token)}`, token }), true;
      }
      if (p === '/pay/status' && method === 'GET') {
        const pay = await this.refresh(this.byToken(url.searchParams.get('t') ?? ''));
        if (!pay) throw new HttpError(404, 'Cobrança não encontrada.');
        return void json(res, 200, { ok: true, payment: this.publicPayment(pay) }), true;
      }
      if (p === '/pay/register' && method === 'POST') {
        const body = await readBody(req);
        const r = await this.register(str(body.t, 100), str(body.name, 80), typeof body.password === 'string' ? body.password : '');
        if (r.existed) return void json(res, 200, { ok: true, existed: true }), true;
        this.auth.startSession(req, res, r.user);
        return void json(res, 200, { ok: true, existed: false }), true;
      }
      throw new HttpError(404, 'rota não existe');
    } catch (err) {
      if (err instanceof HttpError) json(res, err.status, { error: err.message });
      else {
        log.error(`falha em ${method} ${p}`, err);
        json(res, 500, { error: 'erro interno' });
      }
      return true;
    }
  }

  private async admin(req: IncomingMessage, res: ServerResponse, p: string, method: string, me: User): Promise<void> {
    if (p === '/api/admin/payments' && method === 'GET') return json(res, 200, { ready: this.ready(), priceUsd: this.opts.priceUsd, days: this.opts.days, payments: this.listPayments() });
    const confirm = p.match(/^\/api\/admin\/payments\/(\d+)\/confirm$/);
    if (confirm && method === 'POST') {
      const pay = this.byId(Number(confirm[1]));
      if (!pay) throw new HttpError(404, 'Pagamento não encontrado.');
      const out = pay.status === 'paid' ? pay : this.markPaid(pay, null, `confirmado manualmente por ${me.email}`, null);
      return json(res, 200, { ok: true, status: out.status });
    }
    // Todos os usuários sem prazo (menos administradores) passam a vencer em `days` dias.
    if (p === '/api/admin/users/access-all' && method === 'POST') {
      const body = await readBody(req);
      const days = Number(body.days);
      if (!Number.isFinite(days) || days < 1 || days > 3650) throw new HttpError(400, 'Informe days entre 1 e 3650.');
      const until = Date.now() + days * 86_400_000;
      const targets = this.auth.store.list().filter((u) => u.role !== 'admin' && u.paidUntil == null);
      for (const u of targets) this.auth.store.setPaidUntil(u.id, until);
      log.info(`${targets.length} usuários sem prazo mudados para ${days} dias por ${me.email}`);
      return json(res, 200, { ok: true, changed: targets.length, until });
    }
    const access = p.match(/^\/api\/admin\/users\/(\d+)\/access$/);
    if (access && method === 'POST') {
      const id = Number(access[1]);
      if (!this.auth.store.byId(id)) throw new HttpError(404, 'Usuário não encontrado.');
      const body = await readBody(req);
      // { days: n } soma dias; { unlimited: true } tira o prazo; { until: ms } define a data
      let user: User | undefined;
      if (body.unlimited === true) user = this.auth.store.setPaidUntil(id, null);
      else if (typeof body.until === 'number') user = this.auth.store.setPaidUntil(id, body.until);
      else if (typeof body.days === 'number' && Number.isFinite(body.days)) {
        const cur = this.auth.store.byId(id)!;
        user = cur.paidUntil == null ? this.auth.store.setPaidUntil(id, Date.now() + body.days * 86_400_000) : this.auth.store.extendAccess(id, body.days);
      } else throw new HttpError(400, 'Informe days, until ou unlimited.');
      log.info(`acesso de ${user?.email} até ${user?.paidUntil ? new Date(user.paidUntil).toISOString() : 'sem prazo'} por ${me.email}`);
      return json(res, 200, user);
    }
    throw new HttpError(405, 'método não permitido');
  }
}
