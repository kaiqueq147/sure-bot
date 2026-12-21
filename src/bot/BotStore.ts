import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as Db } from 'node:sqlite';
import { prepared } from '../core/sqlite.js';
import type { Form, Pick, Verdict } from './boostModel.js';
import { DEFAULT_MIN_EV, type Signals } from './valueModel.js';
import type { LiveProgress } from './liveProgress.js';

/**
 * Senhas das casas cifradas com AES-256-GCM (`v1.iv.tag.dados`, base64url). A chave vem de
 * `BOT_SECRET` (ou, sem ela, do segredo das sessões): sem a chave, o banco sozinho não abre as senhas.
 */
export class SecretBox {
  private readonly key: Buffer;
  constructor(secret: string) {
    if (!secret) throw new Error('SecretBox sem segredo');
    this.key = createHash('sha256').update(`hero-sures-bot:${secret}`).digest();
  }
  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }
  open(sealed: string): string {
    const [v, iv, tag, data] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || data == null) throw new Error('senha cifrada inválida');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
  }
}

export interface BotSettings {
  userId: number;
  enabled: boolean;
  /** Odds aumentadas alvo (em ordem): o bot só aposta nas aumentadas com uma destas odds */
  targetOdds: number[];
  /** Aceitou os termos (ms) */
  termsAt: number | null;
  /** auto = pega todas as aumentadas; manual = só as que o usuário escolheu (o bot aposta) */
  mode: BotMode;
  /** No automático, só aposta quando o modelo diz que a aumentada é boa */
  modelFilter: boolean;
  /** Com o filtro: ganho esperado mínimo, em % */
  minEv: number;
}

export type BotMode = 'auto' | 'manual';

interface SettingsRow {
  user_id: number;
  enabled: number;
  min_odds: number;
  /** JSON com a lista de odds alvo; null em linhas de antes da lista (vale `min_odds`) */
  target_odds?: string | null;
  terms_at: number | null;
  mode?: string;
  model_filter?: number;
  min_ev?: number | null;
}

const toSettings = (r: SettingsRow): BotSettings => ({
  userId: r.user_id,
  enabled: !!r.enabled,
  targetOdds: parseTargets(r.target_odds) ?? (r.min_odds === DEFAULT_TARGET_ODDS ? [...DEFAULT_TARGETS] : [r.min_odds]),
  termsAt: r.terms_at,
  mode: r.mode === 'manual' ? 'manual' : 'auto',
  modelFilter: !!r.model_filter,
  minEv: r.min_ev ?? DEFAULT_MIN_EV,
});

/** Análise do modelo guardada (também é o backtest: o resultado entra depois do jogo). */
export interface ModelRow {
  listingId: string;
  eventId: number;
  site: string;
  eventName: string;
  market: string;
  selection: string;
  sport: string | null;
  pick: Pick | null;
  odds: number;
  baseOdds: number | null;
  pMarket: number | null;
  pHist: number | null;
  histGames: number;
  p: number | null;
  ev: number | null;
  verdict: Verdict | null;
  /** O que entrou na conta (null = análise sem odd normal) */
  signals: Signals | null;
  notes: string[];
  form: Form | null;
  lrId: number | null;
  startTime: number | null;
  at: number;
  /** 1 bateu, 0 perdeu, null = ainda sem resultado */
  result: number | null;
  score: string | null;
  settleTries: number;
  settledAt: number | null;
}

interface ModelDbRow {
  listing_id: string;
  event_id: number;
  site: string;
  event_name: string;
  market: string;
  selection: string;
  sport: string | null;
  pick: string | null;
  odds: number;
  base_odds: number | null;
  p_market: number | null;
  p_hist: number | null;
  hist_games: number;
  p: number | null;
  ev: number | null;
  verdict: string | null;
  signals?: string | null;
  notes: string | null;
  form: string | null;
  lr_id: number | null;
  start_time: number | null;
  at: number;
  result: number | null;
  score: string | null;
  settle_tries: number;
  settled_at: number | null;
}

const parseJson = <T>(s: string | null): T | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

const toModel = (r: ModelDbRow): ModelRow => ({
  listingId: r.listing_id,
  eventId: r.event_id,
  site: r.site,
  eventName: r.event_name,
  market: r.market,
  selection: r.selection,
  sport: r.sport,
  pick: parseJson<Pick>(r.pick),
  odds: r.odds,
  baseOdds: r.base_odds,
  pMarket: r.p_market,
  pHist: r.p_hist,
  histGames: r.hist_games,
  p: r.p,
  ev: r.ev,
  verdict: (r.verdict as Verdict | null) ?? null,
  signals: parseJson<Signals>(r.signals ?? null),
  notes: parseJson<string[]>(r.notes) ?? [],
  form: parseJson<Form>(r.form),
  lrId: r.lr_id,
  startTime: r.start_time,
  at: r.at,
  result: r.result,
  score: r.score,
  settleTries: r.settle_tries,
  settledAt: r.settled_at,
});

export interface BotAccount {
  id: number;
  userId: number;
  site: string;
  login: string;
  enabled: boolean;
  /** Teto por aposta em R$ (null = o máximo que a promoção aceitar) */
  maxStake: number | null;
  createdAt: number;
  /** Último resultado do login (ok / mensagem de erro) */
  status: string | null;
  statusAt: number | null;
  balance: number | null;
}

export type BotBetStatus = 'placed' | 'failed' | 'skipped' | 'pending';

export interface BotBet {
  id: number;
  userId: number;
  accountId: number;
  listingId: string;
  site: string;
  eventName: string;
  market: string;
  selection: string;
  odds: number;
  stake: number | null;
  status: BotBetStatus;
  reason: string | null;
  betId: string | null;
  url: string;
  startTime: number | null;
  attempts: number;
  at: number;
  /** Resultado na casa (só nas pegas): null = ainda não conferido */
  result?: BetResult | null;
  /** Quanto a casa pagou (green, anulada, cashout); 0 no red */
  payout?: number | null;
  /** Placar na hora da conferência ("1:3") */
  score?: string | null;
  checkedAt?: number | null;
  /** Como está a aposta em aberto durante o jogo */
  live?: LiveProgress | null;
}

/** open = jogo rolando ou sem resultado ainda; void = anulada (devolve o valor) */
export type BetResult = 'open' | 'green' | 'red' | 'void' | 'cashout' | 'rejected';

interface AccountRow {
  id: number;
  user_id: number;
  site: string;
  login: string;
  secret: string;
  enabled: number;
  max_stake: number | null;
  created_at: number;
  status: string | null;
  status_at: number | null;
  balance: number | null;
}

interface BetRow {
  id: number;
  user_id: number;
  account_id: number;
  listing_id: string;
  site: string;
  event_name: string;
  market: string;
  selection: string;
  odds: number;
  stake: number | null;
  status: string;
  reason: string | null;
  bet_id: string | null;
  url: string;
  start_time: number | null;
  attempts: number;
  at: number;
  result: string | null;
  payout: number | null;
  score: string | null;
  checked_at: number | null;
  live: string | null;
}

const toAccount = (r: AccountRow): BotAccount => ({
  id: r.id,
  userId: r.user_id,
  site: r.site,
  login: r.login,
  enabled: !!r.enabled,
  maxStake: r.max_stake,
  createdAt: r.created_at,
  status: r.status,
  statusAt: r.status_at,
  balance: r.balance,
});

const toBet = (r: BetRow): BotBet => ({
  id: r.id,
  userId: r.user_id,
  accountId: r.account_id,
  listingId: r.listing_id,
  site: r.site,
  eventName: r.event_name,
  market: r.market,
  selection: r.selection,
  odds: r.odds,
  stake: r.stake,
  status: r.status as BotBetStatus,
  reason: r.reason,
  betId: r.bet_id,
  url: r.url,
  startTime: r.start_time,
  attempts: r.attempts,
  at: r.at,
  result: (r.result as BetResult | null) ?? null,
  payout: r.payout,
  score: r.score,
  checkedAt: r.checked_at,
  live: parseJson<LiveProgress>(r.live),
});

export const DEFAULT_TARGET_ODDS = 1.5;
/** Odds alvo de quem nunca mexeu: 1,50 e 1,55 (a BR365 às vezes paga 1,55) */
export const DEFAULT_TARGETS: readonly number[] = [1.5, 1.55];

function parseTargets(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    const list = Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n) && n > 1) : [];
    return list.length ? list : undefined;
  } catch {
    return undefined;
  }
}

/** Contas, ajustes e apostas do bot, num SQLite próprio (`bot.db`, no volume). */
export class BotStore {
  private constructor(
    private readonly db: Db,
    private readonly box: SecretBox,
  ) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS bot_settings (
        user_id INTEGER PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        min_odds REAL NOT NULL DEFAULT ${DEFAULT_TARGET_ODDS},
        terms_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS bot_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        site TEXT NOT NULL,
        login TEXT NOT NULL,
        secret TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        max_stake REAL,
        created_at INTEGER NOT NULL,
        status TEXT,
        status_at INTEGER,
        balance REAL,
        UNIQUE (user_id, site, login)
      );
      CREATE TABLE IF NOT EXISTS bot_bets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        account_id INTEGER NOT NULL,
        listing_id TEXT NOT NULL,
        site TEXT NOT NULL,
        event_name TEXT NOT NULL,
        market TEXT NOT NULL,
        selection TEXT NOT NULL,
        odds REAL NOT NULL,
        stake REAL,
        status TEXT NOT NULL,
        reason TEXT,
        bet_id TEXT,
        url TEXT NOT NULL,
        start_time INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL,
        UNIQUE (account_id, listing_id)
      );
      CREATE INDEX IF NOT EXISTS bot_bets_user_at ON bot_bets(user_id, at);
      CREATE TABLE IF NOT EXISTS bot_picks (
        user_id INTEGER NOT NULL,
        listing_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (user_id, listing_id)
      );
      CREATE TABLE IF NOT EXISTS boost_model (
        listing_id TEXT PRIMARY KEY,
        event_id INTEGER NOT NULL,
        site TEXT NOT NULL,
        event_name TEXT NOT NULL,
        market TEXT NOT NULL,
        selection TEXT NOT NULL,
        sport TEXT,
        pick TEXT,
        odds REAL NOT NULL,
        base_odds REAL,
        p_market REAL,
        p_hist REAL,
        hist_games INTEGER NOT NULL DEFAULT 0,
        p REAL,
        ev REAL,
        verdict TEXT,
        notes TEXT,
        form TEXT,
        lr_id INTEGER,
        start_time INTEGER,
        at INTEGER NOT NULL,
        result INTEGER,
        score TEXT,
        settle_tries INTEGER NOT NULL DEFAULT 0,
        settled_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS boost_model_start ON boost_model(start_time);
    `);
    // Colunas novas em bancos antigos
    for (const sql of [`ALTER TABLE bot_settings ADD COLUMN mode TEXT NOT NULL DEFAULT 'auto'`, 'ALTER TABLE bot_settings ADD COLUMN model_filter INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE bot_settings ADD COLUMN target_odds TEXT', 'ALTER TABLE bot_settings ADD COLUMN min_ev REAL', 'ALTER TABLE boost_model ADD COLUMN signals TEXT',
      'ALTER TABLE bot_bets ADD COLUMN result TEXT',
      'ALTER TABLE bot_bets ADD COLUMN payout REAL',
      'ALTER TABLE bot_bets ADD COLUMN score TEXT',
      'ALTER TABLE bot_bets ADD COLUMN checked_at INTEGER',
      'ALTER TABLE bot_bets ADD COLUMN live TEXT',
    ])
      try {
        db.exec(sql);
      } catch {
        /* já existe */
      }
  }

  static async open(file: string, secret: string): Promise<BotStore> {
    const { DatabaseSync } = await import('node:sqlite');
    if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    return new BotStore(new DatabaseSync(file), new SecretBox(secret));
  }

  close(): void {
    this.db.close();
  }

  settings(userId: number): BotSettings {
    const r = prepared(this.db, 'SELECT * FROM bot_settings WHERE user_id = ?').get(userId) as SettingsRow | undefined;
    return r ? toSettings(r) : { userId, enabled: false, targetOdds: [...DEFAULT_TARGETS], termsAt: null, mode: 'auto', modelFilter: true, minEv: DEFAULT_MIN_EV };
  }

  saveSettings(s: BotSettings): void {
    prepared(
      this.db,
      `INSERT INTO bot_settings (user_id, enabled, min_odds, target_odds, terms_at, mode, model_filter, min_ev) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, min_odds = excluded.min_odds, target_odds = excluded.target_odds,
           terms_at = excluded.terms_at, mode = excluded.mode, model_filter = excluded.model_filter, min_ev = excluded.min_ev`,
    ).run(s.userId, s.enabled ? 1 : 0, s.targetOdds[0] ?? DEFAULT_TARGET_ODDS, JSON.stringify(s.targetOdds), s.termsAt, s.mode, s.modelFilter ? 1 : 0, s.minEv);
  }

  /** Usuários com o bot ligado (e termos aceitos). */
  activeUsers(): BotSettings[] {
    return (prepared(this.db, 'SELECT * FROM bot_settings WHERE enabled = 1 AND terms_at IS NOT NULL').all() as unknown as SettingsRow[]).map(toSettings);
  }

  accounts(userId: number): BotAccount[] {
    return (prepared(this.db, 'SELECT * FROM bot_accounts WHERE user_id = ? ORDER BY id').all(userId) as unknown as AccountRow[]).map(toAccount);
  }

  account(id: number): BotAccount | undefined {
    const r = prepared(this.db, 'SELECT * FROM bot_accounts WHERE id = ?').get(id) as AccountRow | undefined;
    return r ? toAccount(r) : undefined;
  }

  /** Senha da conta (decifrada só na hora de logar). */
  password(id: number): string {
    const r = prepared(this.db, 'SELECT secret FROM bot_accounts WHERE id = ?').get(id) as { secret: string } | undefined;
    if (!r) throw new Error('conta não encontrada');
    return this.box.open(r.secret);
  }

  addAccount(userId: number, site: string, login: string, password: string, maxStake: number | null): BotAccount {
    const r = prepared(this.db, 'INSERT INTO bot_accounts (user_id, site, login, secret, max_stake, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *')
      .get(userId, site, login, this.box.seal(password), maxStake, Date.now()) as unknown as AccountRow;
    return toAccount(r);
  }

  updateAccount(id: number, patch: { enabled?: boolean; maxStake?: number | null; password?: string }): void {
    if (patch.enabled !== undefined) prepared(this.db, 'UPDATE bot_accounts SET enabled = ? WHERE id = ?').run(patch.enabled ? 1 : 0, id);
    if (patch.maxStake !== undefined) prepared(this.db, 'UPDATE bot_accounts SET max_stake = ? WHERE id = ?').run(patch.maxStake, id);
    if (patch.password) prepared(this.db, 'UPDATE bot_accounts SET secret = ? WHERE id = ?').run(this.box.seal(patch.password), id);
  }

  setAccountStatus(id: number, status: string, balance?: number): void {
    if (balance !== undefined) prepared(this.db, 'UPDATE bot_accounts SET status = ?, status_at = ?, balance = ? WHERE id = ?').run(status, Date.now(), balance, id);
    else prepared(this.db, 'UPDATE bot_accounts SET status = ?, status_at = ? WHERE id = ?').run(status, Date.now(), id);
  }

  removeAccount(id: number): void {
    prepared(this.db, 'DELETE FROM bot_accounts WHERE id = ?').run(id);
  }

  bet(accountId: number, listingId: string): BotBet | undefined {
    const r = prepared(this.db, 'SELECT * FROM bot_bets WHERE account_id = ? AND listing_id = ?').get(accountId, listingId) as BetRow | undefined;
    return r ? toBet(r) : undefined;
  }

  /** Bilhetes desta conta que o banco já tem (feitos pelo bot ou importados do histórico da casa). */
  knownBetIds(accountId: number): Set<string> {
    const rows = prepared(this.db, 'SELECT bet_id FROM bot_bets WHERE account_id = ? AND bet_id IS NOT NULL').all(accountId) as Array<{ bet_id: string }>;
    return new Set(rows.map((r) => r.bet_id));
  }

  /**
   * Bilhete que o usuário fez à mão na casa e já fechou: entra em Resultados com o resultado da casa
   * (o id da aposta é `manual:<bilhete>`, então não cruza com nenhuma aumentada). Devolve false se já existia.
   */
  importBet(b: { userId: number; accountId: number; site: string; url: string; betId: string; eventName: string; market: string; selection: string; odds: number; stake: number; startTime: number | null; at: number; result: BetResult; payout: number | null; score: string | null }): boolean {
    const r = prepared(
      this.db,
      `INSERT OR IGNORE INTO bot_bets (user_id, account_id, listing_id, site, event_name, market, selection, odds, stake, status, reason, bet_id, url, start_time, attempts, at, result, payout, score, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'placed', 'feita na casa (histórico da conta)', ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    ).run(b.userId, b.accountId, `manual:${b.betId}`, b.site, b.eventName, b.market, b.selection, b.odds, b.stake, b.betId, b.url, b.startTime, b.at, b.result, b.payout, b.score, Date.now());
    return Number(r.changes) > 0;
  }

  /** Grava (ou atualiza) o resultado de uma aumentada numa conta; cada tentativa soma 1. */
  recordBet(b: Omit<BotBet, 'id' | 'attempts' | 'at'>): void {
    prepared(
      this.db,
      `INSERT INTO bot_bets (user_id, account_id, listing_id, site, event_name, market, selection, odds, stake, status, reason, bet_id, url, start_time, attempts, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(account_id, listing_id) DO UPDATE SET odds = excluded.odds, stake = excluded.stake, status = excluded.status,
           reason = excluded.reason, bet_id = excluded.bet_id, attempts = bot_bets.attempts + 1, at = excluded.at`,
    ).run(b.userId, b.accountId, b.listingId, b.site, b.eventName, b.market, b.selection, b.odds, b.stake, b.status, b.reason, b.betId, b.url, b.startTime, Date.now());
  }

  /**
   * Pegas para conferir o resultado na casa: ainda sem resultado final, com o id do bilhete, o jogo
   * já começou (ou sem horário e apostada há mais de 1 h) e não conferidas nos últimos `everyMs`.
   */
  toCheck(now: number, everyMs: number, limit = 30, userId?: number): BotBet[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM bot_bets WHERE status = 'placed' AND bet_id IS NOT NULL AND (result IS NULL OR result = 'open')
             AND COALESCE(start_time, at + 3600000) < ? AND COALESCE(checked_at, 0) < ? AND at > ? ${userId === undefined ? '' : 'AND user_id = ?'}
           ORDER BY COALESCE(checked_at, 0), start_time LIMIT ?`,
        )
        .all(now, now - everyMs, now - 60 * 86_400_000, ...(userId === undefined ? [] : [userId]), limit) as unknown as BetRow[]
    ).map(toBet);
  }

  /** Pegas ainda sem resultado final destas aumentadas (para conferir na hora, fora do intervalo). */
  openFor(listingIds: string[]): BotBet[] {
    if (!listingIds.length) return [];
    return (
      this.db
        .prepare(
          `SELECT * FROM bot_bets WHERE status = 'placed' AND bet_id IS NOT NULL AND (result IS NULL OR result = 'open')
             AND listing_id IN (${listingIds.map(() => '?').join(',')}) ORDER BY at LIMIT 200`,
        )
        .all(...listingIds) as unknown as BetRow[]
    ).map(toBet);
  }

  /** Pegas sem resultado final cujo jogo começou entre `from` e `to` (o que o ao vivo acompanha). */
  inPlay(userId: number, from: number, to: number): BotBet[] {
    return (
      prepared(
        this.db,
        `SELECT * FROM bot_bets WHERE user_id = ? AND status = 'placed' AND (result IS NULL OR result = 'open')
             AND start_time IS NOT NULL AND start_time > ? AND start_time <= ? ORDER BY at DESC LIMIT 500`,
      ).all(userId, from, to) as unknown as BetRow[]
    ).map(toBet);
  }

  /**
   * Pegas em aberto na casa que o ao vivo já decidiu (bateu ou estourou): o green conta no saldo
   * antes de a casa pagar.
   */
  decidedOpen(where: { userId?: number; accountId?: number }): BotBet[] {
    const [col, val] = where.accountId != null ? ['account_id', where.accountId] : ['user_id', where.userId ?? -1];
    return (
      this.db
        .prepare(
          `SELECT * FROM bot_bets WHERE ${col} = ? AND status = 'placed' AND (result IS NULL OR result = 'open')
             AND live IS NOT NULL AND json_extract(live, '$.state') IN ('won', 'lost') AND at > ?`,
        )
        .all(val, Date.now() - 30 * 86_400_000) as unknown as BetRow[]
    ).map(toBet);
  }

  /** Andamento ao vivo de uma pega ainda em aberto (sem mexer no resultado nem na hora da conferência). */
  setLive(id: number, live: LiveProgress): void {
    prepared(this.db, "UPDATE bot_bets SET live = ? WHERE id = ? AND (result IS NULL OR result = 'open')").run(JSON.stringify(live), id);
  }

  setResult(id: number, r: { result: BetResult; payout: number | null; score: string | null; live?: LiveProgress | null }): void {
    prepared(this.db, 'UPDATE bot_bets SET result = ?, payout = ?, score = COALESCE(?, score), checked_at = ?, live = ? WHERE id = ?')
      .run(r.result, r.payout, r.score, Date.now(), r.live ? JSON.stringify(r.live) : null, id);
  }

  /** Conferida agora sem resultado novo (a casa não respondeu): espera o próximo intervalo. */
  touchChecked(id: number): void {
    prepared(this.db, 'UPDATE bot_bets SET checked_at = ? WHERE id = ?').run(Date.now(), id);
  }

  bets(userId: number, sinceMs: number, limit = 500): BotBet[] {
    return (prepared(this.db, 'SELECT * FROM bot_bets WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT ?').all(userId, sinceMs, limit) as unknown as BetRow[]).map(toBet);
  }

  // ---------------------------------------------------------------- escolhas manuais

  picks(userId: number): Set<string> {
    return new Set((prepared(this.db, 'SELECT listing_id FROM bot_picks WHERE user_id = ?').all(userId) as Array<{ listing_id: string }>).map((r) => r.listing_id));
  }

  setPick(userId: number, listingId: string, on: boolean): void {
    if (on) prepared(this.db, 'INSERT OR IGNORE INTO bot_picks (user_id, listing_id, at) VALUES (?, ?, ?)').run(userId, listingId, Date.now());
    else prepared(this.db, 'DELETE FROM bot_picks WHERE user_id = ? AND listing_id = ?').run(userId, listingId);
  }

  /** Escolhas antigas (aumentadas que já sumiram da lista) */
  prunePicks(beforeMs: number): void {
    prepared(this.db, 'DELETE FROM bot_picks WHERE at < ?').run(beforeMs);
  }

  // ---------------------------------------------------------------- modelo

  /** Grava a análise (atualiza enquanto o jogo não começou; o resultado fica). */
  saveModel(m: Omit<ModelRow, 'result' | 'score' | 'settleTries' | 'settledAt'>): void {
    prepared(
      this.db,
      `INSERT INTO boost_model (listing_id, event_id, site, event_name, market, selection, sport, pick, odds, base_odds, p_market, p_hist, hist_games, p, ev, verdict, signals, notes, form, lr_id, start_time, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(listing_id) DO UPDATE SET sport = excluded.sport, pick = excluded.pick, odds = excluded.odds, base_odds = excluded.base_odds,
           p_market = excluded.p_market, p_hist = excluded.p_hist, hist_games = excluded.hist_games, p = excluded.p, ev = excluded.ev,
           verdict = excluded.verdict, signals = excluded.signals, notes = excluded.notes, form = excluded.form, lr_id = COALESCE(excluded.lr_id, boost_model.lr_id),
           start_time = excluded.start_time, at = excluded.at
         WHERE boost_model.result IS NULL`,
    ).run(
        m.listingId,
        m.eventId,
        m.site,
        m.eventName,
        m.market,
        m.selection,
        m.sport,
        m.pick ? JSON.stringify(m.pick) : null,
        m.odds,
        m.baseOdds,
        m.pMarket,
        m.pHist,
        m.histGames,
        m.p,
        m.ev,
        m.verdict,
        m.signals ? JSON.stringify(m.signals) : null,
        JSON.stringify(m.notes),
        m.form ? JSON.stringify(m.form) : null,
        m.lrId,
        m.startTime,
        m.at,
      );
  }

  model(listingId: string): ModelRow | undefined {
    const r = prepared(this.db, 'SELECT * FROM boost_model WHERE listing_id = ?').get(listingId) as ModelDbRow | undefined;
    return r ? toModel(r) : undefined;
  }

  models(listingIds: string[]): Map<string, ModelRow> {
    const out = new Map<string, ModelRow>();
    for (const id of listingIds) {
      const m = this.model(id);
      if (m) out.set(id, m);
    }
    return out;
  }

  /** Jogos já terminados (começaram há mais de `afterMs`) com aposta que dá para conferir. */
  toSettle(now: number, afterMs: number, maxTries: number, limit = 50): ModelRow[] {
    return (
      prepared(this.db, 'SELECT * FROM boost_model WHERE result IS NULL AND pick IS NOT NULL AND lr_id IS NOT NULL AND start_time < ? AND settle_tries < ? ORDER BY start_time LIMIT ?')
        .all(now - afterMs, maxTries, limit) as unknown as ModelDbRow[]
    ).map(toModel);
  }

  settleModel(listingId: string, result: boolean | null, score: string | null): void {
    if (result === null) prepared(this.db, 'UPDATE boost_model SET settle_tries = settle_tries + 1, score = COALESCE(?, score) WHERE listing_id = ?').run(score, listingId);
    else prepared(this.db, 'UPDATE boost_model SET result = ?, score = ?, settled_at = ? WHERE listing_id = ?').run(result ? 1 : 0, score, Date.now(), listingId);
  }

  /** Aumentadas com resultado (backtest) */
  settled(sinceMs = 0): ModelRow[] {
    return (prepared(this.db, 'SELECT * FROM boost_model WHERE result IS NOT NULL AND start_time >= ? ORDER BY start_time DESC').all(sinceMs) as unknown as ModelDbRow[]).map(toModel);
  }
}
