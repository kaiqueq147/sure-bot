import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as Db } from 'node:sqlite';
import { prepared } from '../core/sqlite.js';
import { randomSecret } from './crypto.js';

export type Role = 'admin' | 'user';

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  sessionVersion: number;
  /** Acesso pago até (ms); `null` = sem prazo (conta criada pelo admin) */
  paidUntil: number | null;
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  active: number;
  created_at: number;
  last_login_at: number | null;
  session_version: number;
  paid_until: number | null;
}

export interface LoginEvent {
  at: number;
  email: string;
  ip: string;
  ok: boolean;
  reason: string | null;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role === 'admin' ? 'admin' : 'user',
  active: !!r.active,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at,
  sessionVersion: r.session_version,
  paidUntil: r.paid_until ?? null,
});

/** E-mail (ou nome de usuário) normalizado para busca e unicidade. */
export const normEmail = (s: string) => s.trim().toLowerCase();

/**
 * Usuários do painel, num SQLite próprio (`auth.db`, ao lado do banco principal; no Railway, no
 * volume). Guarda também o segredo que assina as sessões, se ele não vier do ambiente, e o
 * registro das últimas tentativas de login.
 */
export class AuthStore {
  /** O mesmo banco guarda as cobranças (src/billing). */
  private constructor(readonly db: Db) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER,
        session_version INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS login_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        email TEXT NOT NULL,
        ip TEXT NOT NULL,
        ok INTEGER NOT NULL,
        reason TEXT
      );
      CREATE INDEX IF NOT EXISTS login_events_at ON login_events(at);
      -- Casas exclusivas liberadas para cada usuário (as exclusivas ficam em meta.exclusive_books).
      CREATE TABLE IF NOT EXISTS user_books (
        user_id INTEGER NOT NULL,
        book TEXT NOT NULL,
        PRIMARY KEY (user_id, book)
      );
    `);
    // Acesso pago (assinatura em cripto): coluna nova em bancos antigos.
    const cols = (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('paid_until')) db.exec('ALTER TABLE users ADD COLUMN paid_until INTEGER');
  }

  static async open(file: string): Promise<AuthStore> {
    const { DatabaseSync } = await import('node:sqlite');
    if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    return new AuthStore(new DatabaseSync(file));
  }

  close(): void {
    this.db.close();
  }

  /** Segredo das sessões guardado no banco (criado na primeira vez). */
  storedSecret(): string {
    const row = prepared(this.db, `SELECT value FROM meta WHERE key = 'session_secret'`).get() as { value: string } | undefined;
    if (row) return row.value;
    const secret = randomSecret();
    prepared(this.db, `INSERT INTO meta (key, value) VALUES ('session_secret', ?)`).run(secret);
    return secret;
  }

  count(): number {
    return (prepared(this.db, 'SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  activeAdmins(): number {
    return (prepared(this.db, `SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1`).get() as { n: number }).n;
  }

  list(): User[] {
    return (prepared(this.db, 'SELECT * FROM users ORDER BY created_at').all() as unknown as UserRow[]).map(toUser);
  }

  byId(id: number): User | undefined {
    const r = prepared(this.db, 'SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return r && toUser(r);
  }

  /** Usuário e o hash da senha (só para o login). */
  credentials(email: string): { user: User; hash: string } | undefined {
    const r = prepared(this.db, 'SELECT * FROM users WHERE email = ?').get(normEmail(email)) as UserRow | undefined;
    return r && { user: toUser(r), hash: r.password_hash };
  }

  hashOf(id: number): string | undefined {
    return (prepared(this.db, 'SELECT password_hash FROM users WHERE id = ?').get(id) as { password_hash: string } | undefined)?.password_hash;
  }

  create(input: { email: string; name: string; role: Role; passwordHash: string; paidUntil?: number | null }, now = Date.now()): User {
    const r = prepared(this.db, 'INSERT INTO users (email, name, password_hash, role, active, created_at, paid_until) VALUES (?, ?, ?, ?, 1, ?, ?) RETURNING *')
      .get(normEmail(input.email), input.name.trim(), input.passwordHash, input.role, now, input.paidUntil ?? null) as unknown as UserRow;
    return toUser(r);
  }

  /** Acesso pago até (ms); `null` tira o prazo. */
  setPaidUntil(id: number, until: number | null): User | undefined {
    prepared(this.db, 'UPDATE users SET paid_until = ? WHERE id = ?').run(until, id);
    return this.byId(id);
  }

  /** Soma dias ao acesso: a partir do fim atual, ou de agora se já venceu (ou nunca teve prazo pago). */
  extendAccess(id: number, days: number, now = Date.now()): User | undefined {
    const cur = this.byId(id);
    if (!cur) return undefined;
    const from = Math.max(now, cur.paidUntil ?? 0);
    return this.setPaidUntil(id, from + days * 86_400_000);
  }

  update(id: number, patch: { name?: string; role?: Role; active?: boolean }): User | undefined {
    const cur = this.byId(id);
    if (!cur) return undefined;
    const next = { name: patch.name ?? cur.name, role: patch.role ?? cur.role, active: patch.active ?? cur.active };
    // Desativar ou rebaixar derruba as sessões abertas.
    const bump = (patch.active === false && cur.active) || (patch.role && patch.role !== cur.role) ? 1 : 0;
    prepared(this.db, 'UPDATE users SET name = ?, role = ?, active = ?, session_version = session_version + ? WHERE id = ?')
      .run(next.name.trim(), next.role, next.active ? 1 : 0, bump, id);
    return this.byId(id);
  }

  /** Nova senha: todas as sessões do usuário caem. */
  setPassword(id: number, passwordHash: string): void {
    prepared(this.db, 'UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(passwordHash, id);
  }

  revokeSessions(id: number): void {
    prepared(this.db, 'UPDATE users SET session_version = session_version + 1 WHERE id = ?').run(id);
  }

  remove(id: number): boolean {
    prepared(this.db, 'DELETE FROM user_books WHERE user_id = ?').run(id);
    return Number(prepared(this.db, 'DELETE FROM users WHERE id = ?').run(id).changes) > 0;
  }

  // ---- casas removidas (não consultar nem exibir) ----

  /** Casas desligadas pelo admin; `null` = o painel nunca salvou (vale o DISABLED_BOOKS do ambiente). */
  disabledBooks(): string[] | null {
    const row = prepared(this.db, `SELECT value FROM meta WHERE key = 'disabled_books'`).get() as { value: string } | undefined;
    if (!row) return null;
    try {
      const list = JSON.parse(row.value) as unknown;
      return Array.isArray(list) ? list.filter((b): b is string => typeof b === 'string') : [];
    } catch {
      return [];
    }
  }

  setDisabledBooks(books: string[]): void {
    prepared(this.db, `INSERT INTO meta (key, value) VALUES ('disabled_books', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify([...new Set(books)].sort()));
  }

  // ---- casas exclusivas ----

  /** Casas que só aparecem para os usuários liberados (administradores veem todas). */
  exclusiveBooks(): string[] {
    const row = prepared(this.db, `SELECT value FROM meta WHERE key = 'exclusive_books'`).get() as { value: string } | undefined;
    try {
      const list = row ? (JSON.parse(row.value) as unknown) : [];
      return Array.isArray(list) ? list.filter((b): b is string => typeof b === 'string') : [];
    } catch {
      return [];
    }
  }

  setExclusiveBooks(books: string[]): void {
    prepared(this.db, `INSERT INTO meta (key, value) VALUES ('exclusive_books', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify([...new Set(books)].sort()));
  }

  /** Casas exclusivas liberadas para o usuário. */
  userBooks(id: number): string[] {
    return (prepared(this.db, 'SELECT book FROM user_books WHERE user_id = ? ORDER BY book').all(id) as Array<{ book: string }>).map((r) => r.book);
  }

  /** Liberações de todos os usuários: id → casas. */
  allUserBooks(): Record<number, string[]> {
    const out: Record<number, string[]> = {};
    for (const r of prepared(this.db, 'SELECT user_id, book FROM user_books ORDER BY book').all() as Array<{ user_id: number; book: string }>) (out[r.user_id] ??= []).push(r.book);
    return out;
  }

  setUserBooks(id: number, books: string[]): void {
    prepared(this.db, 'DELETE FROM user_books WHERE user_id = ?').run(id);
    const ins = prepared(this.db, 'INSERT INTO user_books (user_id, book) VALUES (?, ?)');
    for (const b of new Set(books)) ins.run(id, b);
  }

  touchLogin(id: number, now = Date.now()): void {
    prepared(this.db, 'UPDATE users SET last_login_at = ? WHERE id = ?').run(now, id);
  }

  recordLogin(e: LoginEvent): void {
    prepared(this.db, 'INSERT INTO login_events (at, email, ip, ok, reason) VALUES (?, ?, ?, ?, ?)').run(e.at, normEmail(e.email).slice(0, 200), e.ip.slice(0, 80), e.ok ? 1 : 0, e.reason);
    // Guarda só os últimos 30 dias.
    prepared(this.db, 'DELETE FROM login_events WHERE at < ?').run(e.at - 30 * 86_400_000);
  }

  recentLogins(limit = 50): LoginEvent[] {
    return (prepared(this.db, 'SELECT at, email, ip, ok, reason FROM login_events ORDER BY at DESC LIMIT ?').all(limit) as Array<{ at: number; email: string; ip: string; ok: number; reason: string | null }>).map((r) => ({ ...r, ok: !!r.ok }));
  }
}
