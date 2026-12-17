import { createLogger } from '../core/logger.js';
import type { HttpClient } from '../sources/impit.js';
import type { PromoListing } from '../types.js';
import { AltenarAccount, BetError, buildPlaceBody, floorCents, listingTarget, type BotSite, type PlaceResult } from './altenarBet.js';
import type { BotAccount, BotBet, BotSettings, BotStore } from './BotStore.js';

const log = createLogger('bot');

export interface BoostBotOptions {
  /** Intervalo da varredura das aumentadas */
  intervalMs: number;
  /** Nova tentativa de uma falha passageira (odd mudou, site fora...) depois de */
  retryMs: number;
  maxAttempts: number;
  /** Aposta de sondagem quando não há saldo nem teto conhecidos (a casa devolve o máximo) */
  probeStake: number;
  /** Odd mínima aceita nos ajustes (a casa não paga aumentadas abaixo disso) */
  floorOdds: number;
}

/** Aumentada que o bot ignorou agora (sem registro no banco: muda quando o ajuste muda). */
export interface IgnoredBoost {
  listingId: string;
  site: string;
  eventName: string;
  market: string;
  selection: string;
  odds: number;
  url: string;
  startTime: number | null;
  reason: string;
}

/** QR code do PIX copia e cola em SVG (preto no branco, com margem, para qualquer app de banco ler). */
async function pixQr(pix: string): Promise<string | undefined> {
  try {
    const QRCode = (await import('qrcode')).default;
    return await QRCode.toString(pix, { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  } catch (err) {
    log.warn('QR code do PIX falhou', err);
    return undefined;
  }
}

const isBuilder = (l: PromoListing) => /^Criar aposta/i.test(l.market) || l.selection.includes(' + ');

/**
 * Bot opcional das aumentadas: para cada usuário com o bot ligado, aposta em todas as aumentadas
 * dos sites das contas dele (Altenar) com odd >= mínima, no máximo que a promoção aceitar (ou no
 * teto da conta). Cada aumentada é tentada uma vez por conta; falhas passageiras voltam depois.
 */
export class BoostBot {
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  private readonly sessions = new Map<number, { acc: AltenarAccount; key: string }>();

  constructor(
    private readonly store: BotStore,
    readonly sites: BotSite[],
    private readonly listings: () => PromoListing[],
    private readonly httpFor: (accountId: number) => HttpClient,
    private readonly opts: BoostBotOptions,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.kick(), this.opts.intervalMs);
    setTimeout(() => this.kick(), 5_000);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Nova lista de aumentadas (ou ajuste mudou): varre agora, sem rodar duas varreduras juntas. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.tick()
      .catch((err) => log.error('varredura do bot falhou', err))
      .finally(() => {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  private site(id: string): BotSite | undefined {
    return this.sites.find((s) => s.book === id);
  }

  /** Aumentadas apostáveis agora num site (pré-jogo, com prazo no futuro). */
  private boostsOf(site: string, now = Date.now()): PromoListing[] {
    return this.listings().filter(
      (l) => l.book === site && (l.kind === 'boost' || l.kind === 'special') && (!l.endsAt || l.endsAt > now) && (!l.startTime || l.startTime > now),
    );
  }

  private account(a: BotAccount): AltenarAccount {
    const site = this.site(a.site);
    if (!site) throw new BetError(`site ${a.site} não suportado`);
    // A chave muda quando a senha muda (a sessão velha cai).
    const key = `${a.site}|${a.login}|${this.store.password(a.id)}`;
    const have = this.sessions.get(a.id);
    if (have && have.key === key) return have.acc;
    const acc = new AltenarAccount(site, a.login, () => this.store.password(a.id), this.httpFor(a.id));
    this.sessions.set(a.id, { acc, key });
    return acc;
  }

  /** Motivo para não tentar esta aumentada agora (undefined = tentar). */
  private skipReason(l: PromoListing, s: BotSettings, prev: BotBet | undefined, now: number): string | undefined {
    if (prev?.status === 'placed' || prev?.status === 'failed' || prev?.status === 'skipped') return 'já processada';
    if (prev?.status === 'pending' && (prev.attempts >= this.opts.maxAttempts || now - prev.at < this.opts.retryMs)) return 'aguardando nova tentativa';
    if (l.odds < s.minOdds) return `odd ${l.odds.toFixed(2)} abaixo da mínima (${s.minOdds.toFixed(2)})`;
    return undefined;
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    for (const s of this.store.activeUsers()) {
      for (const a of this.store.accounts(s.userId)) {
        if (!a.enabled) continue;
        const todo = this.boostsOf(a.site, now).filter((l) => !this.skipReason(l, s, this.store.bet(a.id, l.id), now));
        if (!todo.length) continue;
        await this.runAccount(a, s, todo);
      }
    }
  }

  private async runAccount(a: BotAccount, s: BotSettings, todo: PromoListing[]): Promise<void> {
    let acc: AltenarAccount;
    let balance: number | undefined;
    try {
      acc = this.account(a);
      await acc.ensureSession();
      balance = await acc.balance().catch(() => undefined);
      this.store.setAccountStatus(a.id, 'ok', balance);
    } catch (err) {
      const e = err instanceof BetError ? err : new BetError(String((err as Error)?.message ?? err), true);
      // Senha errada: pausa a conta (tentar de novo pode travar a conta na casa).
      if (!e.retry) this.store.updateAccount(a.id, { enabled: false });
      this.store.setAccountStatus(a.id, e.retry ? `erro: ${e.message}` : `${e.message} (conta pausada)`);
      log.warn(`bot: conta ${a.id} (${a.site}) sem login: ${e.message}`);
      return;
    }
    for (const l of todo) {
      if (isBuilder(l)) {
        this.record(a, l, { status: 'skipped', reason: '"Criar aposta" com várias seleções: o bot ainda não monta' });
        continue;
      }
      const target = listingTarget(l);
      if (!target) {
        this.record(a, l, { status: 'skipped', reason: 'aumentada sem jogo/seleção identificável' });
        continue;
      }
      if (balance !== undefined && balance < 1) {
        this.record(a, l, { status: 'pending', reason: 'saldo insuficiente' });
        continue;
      }
      const cap = Math.min(a.maxStake ?? Infinity, balance ?? Infinity, l.maxStake ?? Infinity);
      const stake = floorCents(Number.isFinite(cap) ? cap : this.opts.probeStake);
      try {
        const details = await acc.eventDetails(target.eventId);
        let res: PlaceResult = await acc.place(buildPlaceBody(details, target.oddId, stake, acc.site.integration, { minOdds: s.minOdds }));
        // Acima do limite: a casa devolve o máximo aceito; aposta esse valor.
        if (!res.ok && res.maxStake && res.maxStake > 0 && res.maxStake < stake) {
          const retry = floorCents(Math.min(res.maxStake, balance ?? Infinity));
          if (retry >= 0.01) res = await acc.place(buildPlaceBody(details, target.oddId, retry, acc.site.integration, { minOdds: s.minOdds }));
        }
        if (res.ok) {
          if (balance !== undefined) balance = floorCents(balance - res.stake);
          this.record(a, l, { status: 'placed', stake: res.stake, betId: res.betId, reason: res.status === 'aceita' ? null : `aposta ${res.status}` });
          log.info(`bot: aposta feita conta ${a.id} ${a.site} ${l.eventName} · ${l.selection} @ ${l.odds} R$ ${res.stake}`);
        } else {
          const retryable = res.retry || res.reason === 'saldo insuficiente';
          this.record(a, l, { status: retryable ? 'pending' : 'failed', reason: res.reason, stake });
        }
      } catch (err) {
        const e = err instanceof BetError ? err : new BetError(String((err as Error)?.message ?? err), true);
        this.record(a, l, { status: e.retry ? 'pending' : 'failed', reason: e.message });
      }
    }
    if (balance !== undefined) this.store.setAccountStatus(a.id, 'ok', balance);
  }

  private record(a: BotAccount, l: PromoListing, r: { status: BotBet['status']; reason?: string | null; stake?: number; betId?: string }): void {
    this.store.recordBet({
      userId: a.userId,
      accountId: a.id,
      listingId: l.id,
      site: a.site,
      eventName: l.eventName,
      market: l.market,
      selection: l.selection,
      odds: l.odds,
      stake: r.stake ?? null,
      status: r.status,
      reason: r.reason ?? null,
      betId: r.betId ?? null,
      url: l.url,
      startTime: l.startTime ?? null,
    });
  }

  /** Aumentadas abertas agora que o bot não vai pegar pelo ajuste atual (odd baixa, conta pausada). */
  ignored(userId: number, now = Date.now()): IgnoredBoost[] {
    const s = this.store.settings(userId);
    const out: IgnoredBoost[] = [];
    const seen = new Set<string>();
    for (const a of this.store.accounts(userId)) {
      for (const l of this.boostsOf(a.site, now)) {
        if (seen.has(l.id) || this.store.bet(a.id, l.id)) continue;
        const reason = !s.enabled ? 'bot desligado' : !a.enabled ? 'conta pausada' : l.odds < s.minOdds ? `odd abaixo da mínima (${s.minOdds.toFixed(2)})` : null;
        if (!reason) continue;
        seen.add(l.id);
        out.push({ listingId: l.id, site: a.site, eventName: l.eventName, market: l.market, selection: l.selection, odds: l.odds, url: l.url, startTime: l.startTime ?? null, reason });
      }
    }
    return out;
  }

  /** Testa o login agora (botão "testar" e ao cadastrar). */
  async test(a: BotAccount): Promise<{ ok: boolean; message: string; balance?: number }> {
    this.sessions.delete(a.id);
    try {
      const acc = this.account(a);
      await acc.ensureSession(true);
      const balance = await acc.balance().catch(() => undefined);
      this.store.setAccountStatus(a.id, 'ok', balance);
      return { ok: true, message: 'login ok', balance };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.store.setAccountStatus(a.id, `erro: ${msg}`);
      return { ok: false, message: msg };
    }
  }

  // ---------------------------------------------------------------- API do painel

  /** Estado do bot para o usuário (nunca devolve senha). */
  view(userId: number, hidden: ReadonlySet<string> = new Set(), days = 7) {
    return {
      settings: this.store.settings(userId),
      floorOdds: this.opts.floorOdds,
      sites: this.sites.filter((s) => !hidden.has(s.book)).map((s) => ({ id: s.book, name: s.name, url: s.siteUrl })),
      accounts: this.store.accounts(userId),
      bets: this.store.bets(userId, Date.now() - days * 86_400_000),
      ignored: this.ignored(userId),
    };
  }

  saveSettings(userId: number, body: unknown) {
    const b = (body ?? {}) as { enabled?: unknown; minOdds?: unknown; acceptTerms?: unknown };
    const s = this.store.settings(userId);
    if (b.acceptTerms === true && !s.termsAt) s.termsAt = Date.now();
    if (b.minOdds !== undefined) {
      const v = Number(b.minOdds);
      if (!Number.isFinite(v) || v < this.opts.floorOdds || v > 1000) return { error: `odd mínima precisa ser um número entre ${this.opts.floorOdds} e 1000` };
      s.minOdds = Math.round(v * 100) / 100;
    }
    if (b.enabled !== undefined) {
      if (b.enabled === true && !s.termsAt) return { error: 'aceite os termos antes de ligar o bot' };
      s.enabled = b.enabled === true;
    }
    this.store.saveSettings(s);
    if (s.enabled) this.kick();
    return { ok: true, settings: s };
  }

  private owned(userId: number, id: unknown): BotAccount | undefined {
    const a = this.store.account(Number(id));
    return a && a.userId === userId ? a : undefined;
  }

  private parseStake(v: unknown): number | null | { error: string } {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 1 || n > 1_000_000) return { error: 'teto por aposta inválido (mínimo R$ 1)' };
    return floorCents(n);
  }

  async addAccount(userId: number, body: unknown, hidden: ReadonlySet<string> = new Set()) {
    const b = (body ?? {}) as { site?: unknown; login?: unknown; password?: unknown; maxStake?: unknown };
    const site = typeof b.site === 'string' && !hidden.has(b.site) ? this.site(b.site) : undefined;
    if (!site) return { error: 'escolha o site' };
    const login = typeof b.login === 'string' ? b.login.trim() : '';
    const password = typeof b.password === 'string' ? b.password : '';
    if (!login || login.length > 200 || !password || password.length > 200) return { error: 'informe login e senha' };
    const maxStake = this.parseStake(b.maxStake);
    if (maxStake && typeof maxStake === 'object') return maxStake;
    if (this.store.accounts(userId).length >= 20) return { error: 'limite de 20 contas' };
    if (this.store.accounts(userId).some((x) => x.site === site.book && x.login.toLowerCase() === login.toLowerCase())) return { error: 'essa conta já está cadastrada' };
    const acc = this.store.addAccount(userId, site.book, login, password, maxStake);
    const test = await this.test(acc);
    if (test.ok) this.kick();
    return { ok: true, account: this.store.account(acc.id), test };
  }

  async updateAccount(userId: number, body: unknown) {
    const b = (body ?? {}) as { id?: unknown; enabled?: unknown; maxStake?: unknown; password?: unknown };
    const a = this.owned(userId, b.id);
    if (!a) return { error: 'conta não encontrada' };
    const patch: { enabled?: boolean; maxStake?: number | null; password?: string } = {};
    if (typeof b.enabled === 'boolean') patch.enabled = b.enabled;
    if (b.maxStake !== undefined) {
      const v = this.parseStake(b.maxStake);
      if (v && typeof v === 'object') return v;
      patch.maxStake = v;
    }
    if (typeof b.password === 'string' && b.password) patch.password = b.password.slice(0, 200);
    this.store.updateAccount(a.id, patch);
    const now = this.store.account(a.id)!;
    const test = patch.password || patch.enabled ? await this.test(now) : undefined;
    if (now.enabled) this.kick();
    return { ok: true, account: this.store.account(a.id), test };
  }

  async testAccount(userId: number, body: unknown) {
    const a = this.owned(userId, (body as { id?: unknown } | null)?.id);
    if (!a) return { error: 'conta não encontrada' };
    return { ok: true, test: await this.test(a), account: this.store.account(a.id) };
  }

  private parseValue(v: unknown): number | undefined {
    const n = Number(String(v ?? '').replace(',', '.'));
    return Number.isFinite(n) && n >= 1 && n <= 100_000 ? floorCents(n) : undefined;
  }

  /** Gera um PIX de depósito na conta (o usuário paga no app do banco). */
  async deposit(userId: number, body: unknown) {
    const b = (body ?? {}) as { id?: unknown; value?: unknown; document?: unknown };
    const a = this.owned(userId, b.id);
    if (!a) return { error: 'conta não encontrada' };
    const value = this.parseValue(b.value);
    if (!value) return { error: 'valor inválido (mínimo R$ 1)' };
    const doc = typeof b.document === 'string' ? b.document.replace(/\D/g, '') : '';
    if (doc && doc.length !== 11) return { error: 'CPF precisa ter 11 números' };
    try {
      const r = await this.account(a).deposit(value, doc || undefined);
      if (!r.ok) return { ok: false, message: r.message, needsDocument: r.needsDocument };
      log.info(`bot: PIX de depósito gerado conta ${a.id} (${a.site}) R$ ${value}`);
      return { ok: true, pix: r.pix, qr: await pixQr(r.pix), txId: r.txId, expiresAt: r.expiresAt, value };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), needsDocument: false };
    }
  }

  /** Situação do depósito; aprovado: atualiza o saldo e volta a varrer (pode ter aumentada esperando). */
  async depositStatus(userId: number, body: unknown) {
    const b = (body ?? {}) as { id?: unknown; txId?: unknown };
    const a = this.owned(userId, b.id);
    if (!a) return { error: 'conta não encontrada' };
    if (typeof b.txId !== 'string' || !/^[\w-]{1,100}$/.test(b.txId)) return { error: 'depósito inválido' };
    try {
      const acc = this.account(a);
      const status = await acc.depositStatus(b.txId);
      if (status === 'Approved') {
        const balance = await acc.balance().catch(() => undefined);
        this.store.setAccountStatus(a.id, 'ok', balance);
        this.kick();
      }
      return { ok: true, status };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Saque por PIX para o CPF do titular da conta. */
  async withdraw(userId: number, body: unknown) {
    const b = (body ?? {}) as { id?: unknown; value?: unknown };
    const a = this.owned(userId, b.id);
    if (!a) return { error: 'conta não encontrada' };
    const value = this.parseValue(b.value);
    if (!value) return { error: 'valor inválido (mínimo R$ 1)' };
    try {
      const acc = this.account(a);
      const r = await acc.withdraw(value);
      const balance = await acc.balance().catch(() => undefined);
      if (balance !== undefined) this.store.setAccountStatus(a.id, 'ok', balance);
      log.info(`bot: saque conta ${a.id} (${a.site}) R$ ${value}: ${r.ok ? 'solicitado' : r.message}`);
      return { ok: r.ok, message: r.message, balance };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  removeAccount(userId: number, body: unknown) {
    const a = this.owned(userId, (body as { id?: unknown } | null)?.id);
    if (!a) return { error: 'conta não encontrada' };
    this.store.removeAccount(a.id);
    this.sessions.delete(a.id);
    return { ok: true };
  }
}
