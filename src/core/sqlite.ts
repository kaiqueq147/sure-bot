import type { DatabaseSync, StatementSync } from 'node:sqlite';

const caches = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

/**
 * `db.prepare(sql)` com cache por banco. Compilar o SQL a cada chamada custava mais que a própria
 * consulta (cada requisição com login, cada oportunidade que fecha, cada aumentada que o modelo
 * olha). Só para SQL fixo: SQL montado com valores (`IN (?,?,...)` de tamanho variável) cresceria
 * o cache sem limite e continua no `db.prepare` direto.
 */
export function prepared(db: DatabaseSync, sql: string): StatementSync {
  let cache = caches.get(db);
  if (!cache) caches.set(db, (cache = new Map()));
  let stmt = cache.get(sql);
  if (!stmt) cache.set(sql, (stmt = db.prepare(sql)));
  return stmt;
}
