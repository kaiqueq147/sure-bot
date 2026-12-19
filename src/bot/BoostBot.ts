import { createLogger } from '../core/logger.js';
import type { HttpClient } from '../sources/impit.js';
import type { PromoListing } from '../types.js';
import { AltenarAccount, BetError, buildPlaceBody, floorCents, onTarget, listingTarget, type BotSite, type PlaceResult } from './altenarBet.js';
import type { BetResult, BotAccount, BotBet, BotSettings, BotStore, ModelRow } from './BotStore.js';
import { betLabel, type BoostAnalyzer, type Pick } from './boostModel.js';

const log = createLogger('bot');

/** Quantas odds alvo o usuário pode ter ao mesmo tempo */
const MAX_TARGETS = 10;
/** Saldo mínimo para o bot tentar apostar (abaixo disso nem tenta) */
export const MIN_BALANCE = 1;
const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;
/** Sem saldo: confere o saldo de novo só depois deste tempo (um depósito pelo painel libera na hora) */
const NO_BALANCE_RECHECK_MS = 5 * 60_000;
const NO_BALANCE = 'saldo insuficiente';
/** Conferência dos resultados na casa: a cada */
const RESULTS_EVERY_MS = 2 * 60_000;
/** Aposta ainda aberta na casa: confere de novo (e atualiza o andamento ao vivo) depois de */
const RESULT_RECHECK_MS = 3 * 60_000;
export interface BoostBotOptions {
  /** Intervalo da varredura das aumentadas */
  intervalMs: number;
  /** Nova tentativa de uma falha passageira (odd mudou, site fora...) depois de */
  retryMs: number;
  maxAttempts: number;
  /** Aposta de sondagem quando não há saldo nem teto conhecidos (a casa devolve o máximo) */
  probeStake: number;
  /** Menor odd alvo aceita nos ajustes */
  floorOdds: number;
  /** Intervalo da análise das aumentadas pelo modelo (0 = sem modelo) */
  modelIntervalMs?: number;
}

/** Uma análise é refeita depois disso (a odd e a forma mudam) */
const MODEL_TTL = 20 * 60_000;
/** Aumentada que o bot ignorou agora (sem registro no banco: muda quando o ajuste muda). */
/** Apostas que a casa acabou de fechar e o saldo novo das contas (vai ao painel na hora). */
export interface SettledEvent {
  bets: { listingId: string; accountId: number; site: string; eventName: string; selection: string; odds: number; stake: number; result: BetResult; payout: number | null; profit: number | null }[];
  accounts: { id: number; balance: number | null }[];
}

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

/** O que o alerta do Discord mostra da análise (sem os campos internos). */
export function alertView(m: ModelRow) {
  return { verdict: m.verdict, p: m.p, pMarket: m.pMarket, pHist: m.pHist, histGames: m.histGames, ev: m.ev, notes: m.notes.slice(0, 3), form: m.form };
}

const isBuilder = (l: PromoListing) => /^Criar aposta/i.test(l.market) || l.selection.includes(' + ');

/**
 * Bot opcional das aumentadas: para cada usuário com o bot ligado, aposta em todas as aumentadas
 * dos sites das contas dele (Altenar) com a odd alvo, no máximo que a promoção aceitar (ou no
 * teto da conta). Cada aumentada é tentada uma vez por conta; falhas passageiras voltam depois.
 */
export class BoostBot {
  private timer?: NodeJS.Timeout;
  private modelTimer?: NodeJS.Timeout;
  private resultTimer?: NodeJS.Timeout;
  private checking = false;
  /** Avisado quando a casa fecha apostas pegas (green, red...), com o saldo novo */
  onSettled?: (userId: number, ev: SettledEvent) => void;
  private modelRunning = false;
  private running = false;
  private again = false;
  private readonly sessions = new Map<number, { acc: AltenarAccount; key: string }>();

  constructor(
    private readonly store: BotStore,
    readonly sites: BotSite[],
    private readonly listings: () => PromoListing[],
    private readonly httpFor: (accountId: number) => HttpClient,
    private readonly opts: BoostBotOptions,
    private readonly analyzer?: BoostAnalyzer,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.kick(), this.opts.intervalMs);
    setTimeout(() => this.kick(), 5_000);
    this.resultTimer = setInterval(() => void this.checkResults(), RESULTS_EVERY_MS);
    setTimeout(() => void this.checkResults(), 60_000);
    if (this.analyzer && this.opts.modelIntervalMs) {
      this.modelTimer = setInterval(() => void this.modelTick(), this.opts.modelIntervalMs);
      setTimeout(() => void this.modelTick(), 15_000);
    }
  }

  stop(): void {
    clearInterval(this.timer);
    clearInterval(this.modelTimer);
    clearInterval(this.resultTimer);
  }

  /**
   * Analisa as aumentadas abertas. A cada análise escolhe de novo a mais urgente, para a que acabou de
   * aparecer não esperar o lote todo (o alerta do Discord espera só uns minutos): primeiro as nunca
   * analisadas (ou com a odd mudada), as simples antes dos "Criar aposta" (lentos: histórico de cada
   * jogador e o alerta não usa); depois as vencidas. Para em `max` análises ou `budgetMs`.
   */
  async modelTick(now = Date.now(), max = 60, budgetMs = 90_000): Promise<void> {
    if (!this.analyzer || this.modelRunning) return;
    this.modelRunning = true;
    try {
      const started = Date.now();
      const done = new Set<string>();
      const next = (): PromoListing | undefined => {
        const t = now + (Date.now() - started);
        let best: PromoListing | undefined;
        let bestRank = Infinity;
        for (const l of this.sites.flatMap((s) => this.boostsOf(s.book, t))) {
          if (done.has(l.id)) continue;
          const m = this.store.model(l.id);
          const fresh = !m || Math.abs(m.odds - l.odds) > 1e-9;
          if (!fresh && t - m.at <= MODEL_TTL) continue;
          const rank = (fresh ? 0 : 2) + (isBuilder(l) ? 1 : 0);
          if (rank < bestRank || (rank === bestRank && (l.startTime ?? Infinity) < (best?.startTime ?? Infinity))) {
            best = l;
            bestRank = rank;
          }
        }
        return best;
      };
      let changed = false;
      for (let i = 0; i < max && Date.now() - started < budgetMs; i++) {
        const l = next();
        if (!l) break;
        done.add(l.id);
        const a = await this.analyzer.analyze(l).catch((err) => {
          log.warn(`modelo: análise de ${l.eventName} falhou`, err);
          return null;
        });
        if (!a) continue;
        this.store.saveModel({ ...a, form: a.form ?? null, site: l.book, eventName: l.eventName, market: l.market, selection: l.selection, startTime: l.startTime ?? null });
        changed = true;
      }
      // Filtro do modelo ligado: as aumentadas que ficaram boas entram agora.
      if (changed) this.kick();
    } finally {
      this.modelRunning = false;
    }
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
  /**
   * Análise para o alerta do Discord: a salva (com a odd de agora), 'pending' se o modelo ainda vai
   * analisar esta aumentada, ou null se não há como (casa fora do bot, criar aposta, jogo começado).
   */
  alertAnalysis(l: PromoListing, now = Date.now()): ModelRow | 'pending' | null {
    if (!this.analyzer || !this.site(l.book) || isBuilder(l) || !listingTarget(l)) return null;
    const m = this.store.model(l.id);
    if (m && Math.abs(m.odds - l.odds) < 1e-9) return m;
    return this.boostsOf(l.book, now).some((b) => b.id === l.id) ? 'pending' : (m ?? null);
  }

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

  private targetLabel(s: BotSettings): string {
    return s.targetOdds.map((t) => t.toFixed(2)).join(' ou ');
  }

  /** Motivo para não tentar esta aumentada agora (undefined = tentar). */
  private skipReason(l: PromoListing, s: BotSettings, prev: BotBet | undefined, now: number, picked = false): string | undefined {
    if (prev?.status === 'placed' || prev?.status === 'failed' || prev?.status === 'skipped') return 'já processada';
    if (prev?.status === 'pending' && (prev.attempts >= this.opts.maxAttempts || now - prev.at < this.opts.retryMs)) return 'aguardando nova tentativa';
    // Escolhida à mão: aposta mesmo fora da odd alvo (o usuário decidiu).
    if (!picked && !onTarget(l.odds, s.targetOdds)) return `odd ${l.odds.toFixed(2)} diferente do alvo (${this.targetLabel(s)})`;
    return undefined;
  }

  /**
   * Aumentadas que o usuário quer: as escolhidas à mão sempre; no automático, também as outras
   * com a odd alvo (e, com o filtro do modelo, só as que o modelo diz que são boas).
   */
  private wanted(l: PromoListing, s: BotSettings, picks: Set<string>): boolean {
    if (picks.has(l.id)) return true;
    if (s.mode === 'manual') return false;
    // Sem modelo neste servidor o filtro não vale (senão o bot não apostaria nada).
    if (s.modelFilter && this.analyzer) return this.store.model(l.id)?.verdict === 'boa';
    return true;
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    this.store.prunePicks(now - 7 * 86_400_000);
    for (const s of this.store.activeUsers()) {
      const picks = this.store.picks(s.userId);
      for (const a of this.store.accounts(s.userId)) {
        if (!a.enabled) continue;
        // Sem saldo na última conferência: nem entra na conta até a próxima conferência.
        if (a.status?.startsWith(NO_BALANCE) && a.statusAt && now - a.statusAt < NO_BALANCE_RECHECK_MS) continue;
        const todo = this.boostsOf(a.site, now).filter((l) => this.wanted(l, s, picks) && !this.skipReason(l, s, this.store.bet(a.id, l.id), now, picks.has(l.id)));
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
      // Confere o saldo antes de tentar qualquer aposta: sem saldo, não tenta nenhuma.
      if (balance !== undefined && balance < MIN_BALANCE) {
        this.store.setAccountStatus(a.id, `${NO_BALANCE} (${brl(balance)})`, balance);
        return;
      }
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
      // O saldo acabou no meio da rodada: para aqui (as que faltam ficam para quando tiver saldo).
      if (balance !== undefined && balance < MIN_BALANCE) {
        this.store.setAccountStatus(a.id, `${NO_BALANCE} (${brl(balance)})`, balance);
        return;
      }
      const cap = Math.min(a.maxStake ?? Infinity, balance ?? Infinity, l.maxStake ?? Infinity);
      const stake = floorCents(Number.isFinite(cap) ? cap : this.opts.probeStake);
      try {
        const details = await acc.eventDetails(target.eventId);
        const targetOdds = this.store.picks(a.userId).has(l.id) ? undefined : s.targetOdds;
        let res: PlaceResult = await acc.place(buildPlaceBody(details, target.oddId, stake, acc.site.integration, { targetOdds }));
        // Acima do limite: a casa devolve o máximo aceito; aposta esse valor.
        if (!res.ok && res.maxStake && res.maxStake > 0 && res.maxStake < stake) {
          const retry = floorCents(Math.min(res.maxStake, balance ?? Infinity));
          if (retry >= 0.01) res = await acc.place(buildPlaceBody(details, target.oddId, retry, acc.site.integration, { targetOdds }));
        }
        if (res.ok) {
          if (balance !== undefined) balance = floorCents(balance - res.stake);
          this.record(a, l, { status: 'placed', stake: res.stake, betId: res.betId, reason: res.status === 'aceita' ? null : `aposta ${res.status}` });
          log.info(`bot: aposta feita conta ${a.id} ${a.site} ${l.eventName} · ${l.selection} @ ${l.odds} R$ ${res.stake}`);
        } else {
          const retryable = res.retry || res.reason === NO_BALANCE;
          this.record(a, l, { status: retryable ? 'pending' : 'failed', reason: res.reason, stake });
          // A casa diz que não tem saldo: não tenta as outras agora.
          if (res.reason === NO_BALANCE) {
            this.store.setAccountStatus(a.id, NO_BALANCE, balance);
            return;
          }
        }
      } catch (err) {
        const e = err instanceof BetError ? err : new BetError(String((err as Error)?.message ?? err), true);
        this.record(a, l, { status: e.retry ? 'pending' : 'failed', reason: e.message });
      }
    }
    if (balance !== undefined) this.store.setAccountStatus(a.id, balance < MIN_BALANCE ? `${NO_BALANCE} (${brl(balance)})` : 'ok', balance);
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
    const picks = this.store.picks(userId);
    const out: IgnoredBoost[] = [];
    const seen = new Set<string>();
    for (const a of this.store.accounts(userId)) {
      for (const l of this.boostsOf(a.site, now)) {
        if (seen.has(l.id) || this.store.bet(a.id, l.id)) continue;
        // No manual, as não escolhidas aparecem na lista de aumentadas abertas, não aqui.
        if (s.mode === 'manual' && !picks.has(l.id)) continue;
        const verdict = this.store.model(l.id)?.verdict;
        const reason = !s.enabled
          ? 'bot desligado'
          : !a.enabled
            ? 'conta pausada'
            : picks.has(l.id)
              ? null
              : !onTarget(l.odds, s.targetOdds)
                ? `odd diferente do alvo (${this.targetLabel(s)})`
                : s.modelFilter && this.analyzer && verdict !== 'boa'
                  ? verdict
                    ? `modelo: aumentada ${verdict}`
                    : 'modelo ainda analisando'
                  : null;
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
      this.store.setAccountStatus(a.id, balance !== undefined && balance < MIN_BALANCE ? `${NO_BALANCE} (${brl(balance)})` : 'ok', balance);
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
      bets: this.withActivity(this.store.bets(userId, Date.now() - days * 86_400_000)),
      ignored: this.ignored(userId),
      open: this.openBoosts(userId, hidden),
      model: !!this.analyzer,
    };
  }

  /**
   * Verificador de atividade: marca se a aumentada de cada aposta ainda está aberta na casa (na lista,
   * sem ter expirado nem o jogo começado). Pendente encerrada não vai ser tentada de novo, então o
   * painel esconde por padrão.
   */
  withActivity(bets: BotBet[], now = Date.now()): Array<BotBet & { active: boolean }> {
    const open = new Map<string, Set<string>>();
    const isOpen = (site: string, id: string) => {
      let ids = open.get(site);
      if (!ids) open.set(site, (ids = new Set(this.boostsOf(site, now).map((l) => l.id))));
      return ids.has(id);
    };
    return bets.map((b) => ({ ...b, active: isOpen(b.site, b.listingId) }));
  }

  /** Aumentadas abertas nos sites do bot, com a análise do modelo e o que o bot já fez em cada uma. */
  openBoosts(userId: number, hidden: ReadonlySet<string> = new Set(), now = Date.now(), limit = 200) {
    const picks = this.store.picks(userId);
    const accounts = this.store.accounts(userId);
    const list = this.sites
      .filter((s) => !hidden.has(s.book))
      .flatMap((s) => this.boostsOf(s.book, now))
      .filter((l) => !isBuilder(l) && listingTarget(l))
      .sort((a, b) => (a.startTime ?? Infinity) - (b.startTime ?? Infinity))
      .slice(0, limit);
    const models = this.store.models(list.map((l) => l.id));
    return list.map((l) => {
      const m = models.get(l.id);
      const mine = accounts.filter((a) => a.site === l.book).map((a) => this.store.bet(a.id, l.id)?.status ?? null);
      return {
        listingId: l.id,
        site: l.book,
        eventName: l.eventName,
        league: l.league ?? null,
        market: l.market,
        selection: l.selection,
        odds: l.odds,
        baseOdds: m?.baseOdds ?? l.baseOdds ?? null,
        startTime: l.startTime ?? null,
        url: l.url,
        picked: picks.has(l.id),
        accounts: mine.length,
        placed: mine.filter((x) => x === 'placed').length,
        analysis: m
          ? { p: m.p, pMarket: m.pMarket, pHist: m.pHist, histGames: m.histGames, ev: m.ev, verdict: m.verdict, notes: m.notes, form: m.form, sport: m.sport }
          : null,
      };
    });
  }

  /** Escolher (ou desfazer) uma aumentada para o bot apostar nas contas daquele site. */
  pick(userId: number, body: unknown) {
    const b = (body ?? {}) as { listingId?: unknown; on?: unknown };
    if (typeof b.listingId !== 'string' || b.listingId.length > 200) return { error: 'aumentada inválida' };
    const on = b.on !== false;
    const l = this.listings().find((x) => x.id === b.listingId);
    if (on) {
      if (!l || !this.site(l.book)) return { error: 'essa aumentada não está mais aberta' };
      if (isBuilder(l)) return { error: '"Criar aposta" com várias seleções: o bot ainda não monta' };
      const s = this.store.settings(userId);
      if (!s.termsAt) return { error: 'aceite os termos do bot antes' };
      if (!this.store.accounts(userId).some((a) => a.site === l.book && a.enabled)) return { error: `cadastre uma conta ativa da ${this.site(l.book)!.name} para o bot apostar` };
      this.store.setPick(userId, l.id, true);
      if (s.enabled) this.kick();
      return { ok: true, picked: true, botOff: !s.enabled };
    }
    this.store.setPick(userId, b.listingId, false);
    return { ok: true, picked: false };
  }

  saveSettings(userId: number, body: unknown) {
    const b = (body ?? {}) as { enabled?: unknown; targetOdds?: unknown; acceptTerms?: unknown; mode?: unknown; modelFilter?: unknown };
    const s = this.store.settings(userId);
    if (b.mode === 'auto' || b.mode === 'manual') s.mode = b.mode;
    if (typeof b.modelFilter === 'boolean') s.modelFilter = b.modelFilter;
    if (b.acceptTerms === true && !s.termsAt) s.termsAt = Date.now();
    if (b.targetOdds !== undefined) {
      // Uma odd ou uma lista (o bot pega as aumentadas com qualquer uma delas)
      const list = (Array.isArray(b.targetOdds) ? b.targetOdds : [b.targetOdds]).map((x) => Number(String(x).replace(',', '.')));
      if (!list.length) return { error: 'deixe pelo menos uma odd alvo' };
      if (list.length > MAX_TARGETS) return { error: `no máximo ${MAX_TARGETS} odds alvo` };
      if (list.some((v) => !Number.isFinite(v) || v < this.opts.floorOdds || v > 1000)) return { error: `odd alvo precisa ser um número entre ${this.opts.floorOdds} e 1000` };
      s.targetOdds = [...new Set(list.map((v) => Math.round(v * 100) / 100))].sort((x, y) => x - y);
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

  /**
   * Botão "Atualizar todas": refaz o login e lê o saldo de cada conta ativa, todas ao mesmo tempo.
   * As pausadas ficam de fora (senha errada: tentar de novo pode travar a conta na casa).
   */
  async refreshAccounts(userId: number) {
    const list = this.store.accounts(userId).filter((a) => a.enabled);
    const results = await Promise.all(list.map(async (a) => ({ id: a.id, site: a.site, login: a.login, ...(await this.test(a)) })));
    if (results.some((r) => r.ok && (r.balance ?? 0) >= MIN_BALANCE) && this.store.settings(userId).enabled) this.kick();
    return { ok: true, results, skipped: this.store.accounts(userId).length - list.length };
  }

  /**
   * Confere na casa o resultado das apostas pegas cujo jogo já começou (green, red, anulada...). As
   * que ainda estão rolando voltam a ser conferidas depois de RESULT_RECHECK_MS. Devolve quantas
   * foram conferidas.
   */
  async checkResults(now = Date.now(), userId?: number, limit = 30): Promise<number> {
    if (this.checking) return 0;
    return this.checkBets(this.store.toCheck(now, RESULT_RECHECK_MS, limit, userId));
  }

  /**
   * Aposta decidida no ao vivo (bateu, estourou, jogo acabou): confere na casa logo e mais algumas
   * vezes (a casa demora para fechar), até sair o resultado.
   */
  checkListings(listingIds: string[], delays = [5_000, 30_000, 90_000, 240_000, 600_000]): void {
    const ids = new Set(listingIds);
    const run = async (i: number): Promise<void> => {
      if (this.checking) return void setTimeout(() => void run(i), 3_000).unref?.();
      const open = this.store.openFor([...ids]);
      if (!open.length) return;
      await this.checkBets(open);
      for (const b of open) if (!this.store.openFor([b.listingId]).length) ids.delete(b.listingId);
      if (ids.size && i + 1 < delays.length) setTimeout(() => void run(i + 1), delays[i + 1] - delays[i]).unref?.();
    };
    setTimeout(() => void run(0), delays[0]).unref?.();
  }

  /** Confere as apostas na casa; as que fecharam atualizam o saldo da conta e avisam `onSettled`. */
  private async checkBets(list: BotBet[]): Promise<number> {
    if (this.checking) return 0;
    this.checking = true;
    let n = 0;
    const down = new Set<number>();
    const settled: (BotBet & { result: BetResult; payout: number | null })[] = [];
    try {
      for (const b of list) {
        const a = this.store.account(b.accountId);
        if (!a || down.has(a.id)) {
          this.store.touchChecked(b.id);
          continue;
        }
        try {
          const r = await this.account(a).betResult(b.betId!);
          if (r) {
            const live = r.result === 'open' ? await this.liveOf(b, r.score) : null;
            this.store.setResult(b.id, { ...r, live });
            if (r.result !== 'open') settled.push({ ...b, result: r.result, payout: r.payout, score: r.score ?? b.score });
            n++;
          } else this.store.touchChecked(b.id);
        } catch (err) {
          // Login recusado ou casa fora: não insiste nesta conta agora.
          down.add(a.id);
          this.store.touchChecked(b.id);
          log.warn(`resultado: ${a.site}/${a.login} falhou`, err);
        }
      }
      if (settled.length) await this.announce(settled);
    } finally {
      this.checking = false;
    }
    return n;
  }

  /** Apostas que a casa fechou: lê o saldo novo das contas e avisa o painel de cada usuário. */
  private async announce(settled: (BotBet & { result: BetResult; payout: number | null })[]): Promise<void> {
    const balances = new Map<number, number | null>();
    for (const id of new Set(settled.map((b) => b.accountId))) {
      const a = this.store.account(id);
      if (!a) continue;
      const balance = await this.account(a).balance().catch(() => undefined);
      if (balance !== undefined) this.store.setAccountStatus(a.id, balance < MIN_BALANCE ? `${NO_BALANCE} (${brl(balance)})` : 'ok', balance);
      balances.set(id, balance ?? this.store.account(id)?.balance ?? null);
    }
    for (const userId of new Set(settled.map((b) => b.userId))) {
      const mine = settled.filter((b) => b.userId === userId);
      const bets = mine.map((b) => {
        const stake = b.stake ?? 0;
        const profit = b.payout == null ? null : Math.round((b.payout - stake) * 100) / 100;
        return { listingId: b.listingId, accountId: b.accountId, site: b.site, eventName: b.eventName, selection: b.selection, odds: b.odds, stake, result: b.result, payout: b.payout, profit };
      });
      const accounts = [...new Set(mine.map((b) => b.accountId))].map((id) => ({ id, balance: balances.get(id) ?? null }));
      try {
        this.onSettled?.(userId, { bets, accounts });
      } catch (err) {
        log.warn('aviso de resultado falhou', err);
      }
    }
  }

  /**
   * Apostas pegas em andamento (jogo começou há menos de 6 h, sem resultado da casa), uma por
   * aumentada, com o tipo da aposta do modelo: o que o ao vivo em tempo real acompanha.
   */
  liveBets(userId: number, now = Date.now()) {
    const bets = this.store
      .bets(userId, now - 3 * 86_400_000, 5000)
      .filter((b) => b.status === 'placed' && (b.result == null || b.result === 'open') && b.startTime != null && b.startTime <= now + 2 * 60_000 && now - b.startTime < 6 * 3_600_000);
    const models = this.store.models([...new Set(bets.map((b) => b.listingId))]);
    const out = new Map<string, { listingId: string; eventName: string; market: string; selection: string; score: string | null; sport: string | null; pick: Pick | null }>();
    for (const b of bets) {
      if (out.has(b.listingId)) continue;
      const m = models.get(b.listingId);
      out.set(b.listingId, { listingId: b.listingId, eventName: b.eventName, market: b.market, selection: b.selection, score: b.score ?? null, sport: m?.sport ?? null, pick: m?.pick ?? null });
    }
    return [...out.values()];
  }

  /** Andamento ao vivo da aposta em aberto (null se não der para dizer). */
  private async liveOf(b: BotBet, score: string | null) {
    if (!this.analyzer) return null;
    const m = this.store.model(b.listingId);
    return this.analyzer.live({ eventName: b.eventName, market: b.market, selection: b.selection, score }, m?.sport ?? null, m?.pick ?? null).catch((err) => {
      log.debug(`ao vivo: ${b.eventName} falhou`, err);
      return null;
    });
  }

  /**
   * Painel "Resultados" e a planilha: as apostas pegas pelo bot desde `since` (ms; 0 = todas) ou nos
   * últimos `days` dias, com o resultado lido na casa e o lucro. `check` confere antes as que estão
   * sem resultado.
   */
  async results(userId: number, body: { since?: unknown; days?: unknown; check?: unknown } = {}) {
    if (body.check) await this.checkResults(Date.now(), userId, 60);
    const days = Number(body.days) > 0 ? Math.min(Number(body.days), 3650) : 0;
    const since = Number(body.since) > 0 ? Number(body.since) : days ? Date.now() - days * 86_400_000 : 0;
    const bets = this.store.bets(userId, since, 10_000).filter((b) => b.status === 'placed');
    const models = this.store.models([...new Set(bets.map((b) => b.listingId))]);
    const logins = new Map(this.store.accounts(userId).map((a) => [a.id, a.login]));
    const rows = bets.map((b) => {
      const m = models.get(b.listingId);
      const result = b.result ?? 'open';
      const stake = b.stake ?? 0;
      return {
        id: b.id,
        listingId: b.listingId,
        label: betLabel(b, m?.sport ?? null, m?.pick ?? null),
        at: b.at,
        site: b.site,
        account: logins.get(b.accountId) ?? '',
        eventName: b.eventName,
        startTime: b.startTime,
        market: b.market,
        selection: b.selection,
        odds: b.odds,
        stake: b.stake,
        result,
        /** a conferência na casa ainda não aconteceu (jogo não começou ou ainda vai olhar) */
        checkedAt: b.checkedAt ?? null,
        payout: b.payout ?? null,
        profit: result === 'open' || b.payout == null ? null : Math.round((b.payout - stake) * 100) / 100,
        score: b.score ?? null,
        live: result === 'open' ? (b.live ?? null) : null,
        verdict: m?.verdict ?? null,
        pHist: m?.pHist ?? null,
        histGames: m?.histGames ?? 0,
        betId: b.betId,
        url: b.url,
      };
    });
    return { ok: true, rows };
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
