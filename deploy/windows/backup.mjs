// Backup diário dos bancos do Hero Sures na VPS (tarefa agendada "HeroSures Backup").
// Usa a API de backup do SQLite: cópia consistente com o serviço rodando (WAL incluso).
// auth.db tem os usuários (senhas só como hash); copie C:\herosures\backups para fora da VPS.
//
//   node backup.mjs [DATA_DIR] [OUT_DIR] [KEEP]
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dataDir = process.argv[2] ?? 'C:\\herosures\\data';
const outDir = process.argv[3] ?? 'C:\\herosures\\backups';
const keep = Number(process.argv[4] ?? 14);
mkdirSync(outDir, { recursive: true });
const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

let failed = false;
for (const name of ['auth', 'sure-bot']) {
  const db = join(dataDir, `${name}.db`);
  if (!existsSync(db)) {
    console.error(`banco não encontrado: ${db}`);
    failed = true;
    continue;
  }
  const out = join(outDir, `${name}-${ts}.db`);
  const src = new DatabaseSync(db);
  await backup(src, out);
  src.close();

  const chk = new DatabaseSync(out);
  const ok = Object.values(chk.prepare('PRAGMA integrity_check').get())[0] === 'ok';
  chk.exec('PRAGMA journal_mode = DELETE');
  chk.close();
  if (!ok) {
    console.error(`integrity_check falhou: ${out}`);
    failed = true;
    continue;
  }
  const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
  writeFileSync(`${out}.sha256`, `${sha}  ${name}-${ts}.db\n`);

  // retenção: os `keep` mais recentes de cada banco
  const old = readdirSync(outDir)
    .filter((f) => new RegExp(`^${name}-\\d.*\\.db$`).test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) {
    rmSync(join(outDir, f), { force: true });
    rmSync(join(outDir, `${f}.sha256`), { force: true });
  }
  console.log(`backup ok: ${out}`);
}
process.exit(failed ? 1 : 0);
