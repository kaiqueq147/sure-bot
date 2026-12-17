import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as Db } from 'node:sqlite';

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
  /** Odd aumentada mínima para apostar */
  minOdds: number;
  /** Aceitou os termos (ms) */
  termsAt: number | null;
}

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
}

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
});

export const DEFAULT_MIN_ODDS = 1.5;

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
        min_odds REAL NOT NULL DEFAULT ${DEFAULT_MIN_ODDS},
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
    `);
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
    const r = this.db.prepare('SELECT * FROM bot_settings WHERE user_id = ?').get(userId) as
      | { user_id: number; enabled: number; min_odds: number; terms_at: number | null }
      | undefined;
    return r ? { userId, enabled: !!r.enabled, minOdds: r.min_odds, termsAt: r.terms_at } : { userId, enabled: false, minOdds: DEFAULT_MIN_ODDS, termsAt: null };
  }

  saveSettings(s: BotSettings): void {
    this.db
      .prepare(
        `INSERT INTO bot_settings (user_id, enabled, min_odds, terms_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, min_odds = excluded.min_odds, terms_at = excluded.terms_at`,
      )
      .run(s.userId, s.enabled ? 1 : 0, s.minOdds, s.termsAt);
  }

  /** Usuários com o bot ligado (e termos aceitos). */
  activeUsers(): BotSettings[] {
    return (this.db.prepare('SELECT * FROM bot_settings WHERE enabled = 1 AND terms_at IS NOT NULL').all() as Array<{ user_id: number; enabled: number; min_odds: number; terms_at: number }>).map(
      (r) => ({ userId: r.user_id, enabled: true, minOdds: r.min_odds, termsAt: r.terms_at }),
    );
  }

  accounts(userId: number): BotAccount[] {
    return (this.db.prepare('SELECT * FROM bot_accounts WHERE user_id = ? ORDER BY id').all(userId) as unknown as AccountRow[]).map(toAccount);
  }

  account(id: number): BotAccount | undefined {
    const r = this.db.prepare('SELECT * FROM bot_accounts WHERE id = ?').get(id) as AccountRow | undefined;
    return r ? toAccount(r) : undefined;
  }

  /** Senha da conta (decifrada só na hora de logar). */
  password(id: number): string {
    const r = this.db.prepare('SELECT secret FROM bot_accounts WHERE id = ?').get(id) as { secret: string } | undefined;
    if (!r) throw new Error('conta não encontrada');
    return this.box.open(r.secret);
  }

  addAccount(userId: number, site: string, login: string, password: string, maxStake: number | null): BotAccount {
    const r = this.db
      .prepare('INSERT INTO bot_accounts (user_id, site, login, secret, max_stake, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *')
      .get(userId, site, login, this.box.seal(password), maxStake, Date.now()) as unknown as AccountRow;
    return toAccount(r);
  }

  updateAccount(id: number, patch: { enabled?: boolean; maxStake?: number | null; password?: string }): void {
    if (patch.enabled !== undefined) this.db.prepare('UPDATE bot_accounts SET enabled = ? WHERE id = ?').run(patch.enabled ? 1 : 0, id);
    if (patch.maxStake !== undefined) this.db.prepare('UPDATE bot_accounts SET max_stake = ? WHERE id = ?').run(patch.maxStake, id);
    if (patch.password) this.db.prepare('UPDATE bot_accounts SET secret = ? WHERE id = ?').run(this.box.seal(patch.password), id);
  }

  setAccountStatus(id: number, status: string, balance?: number): void {
    if (balance !== undefined) this.db.prepare('UPDATE bot_accounts SET status = ?, status_at = ?, balance = ? WHERE id = ?').run(status, Date.now(), balance, id);
    else this.db.prepare('UPDATE bot_accounts SET status = ?, status_at = ? WHERE id = ?').run(status, Date.now(), id);
  }

  removeAccount(id: number): void {
    this.db.prepare('DELETE FROM bot_accounts WHERE id = ?').run(id);
  }

  bet(accountId: number, listingId: string): BotBet | undefined {
    const r = this.db.prepare('SELECT * FROM bot_bets WHERE account_id = ? AND listing_id = ?').get(accountId, listingId) as BetRow | undefined;
    return r ? toBet(r) : undefined;
  }

  /** Grava (ou atualiza) o resultado de uma aumentada numa conta; cada tentativa soma 1. */
  recordBet(b: Omit<BotBet, 'id' | 'attempts' | 'at'>): void {
    this.db
      .prepare(
        `INSERT INTO bot_bets (user_id, account_id, listing_id, site, event_name, market, selection, odds, stake, status, reason, bet_id, url, start_time, attempts, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(account_id, listing_id) DO UPDATE SET odds = excluded.odds, stake = excluded.stake, status = excluded.status,
           reason = excluded.reason, bet_id = excluded.bet_id, attempts = bot_bets.attempts + 1, at = excluded.at`,
      )
      .run(b.userId, b.accountId, b.listingId, b.site, b.eventName, b.market, b.selection, b.odds, b.stake, b.status, b.reason, b.betId, b.url, b.startTime, Date.now());
  }

  bets(userId: number, sinceMs: number, limit = 500): BotBet[] {
    return (this.db.prepare('SELECT * FROM bot_bets WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT ?').all(userId, sinceMs, limit) as unknown as BetRow[]).map(toBet);
  }
}
