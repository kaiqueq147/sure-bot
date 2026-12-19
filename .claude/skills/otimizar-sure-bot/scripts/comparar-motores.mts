// Compara duas versões do código com dados reais: os pares de cada motor, os grupos do EV e os
// grupos de 3 vias têm de sair iguais (mesma ordem, mesmo lado, mesmo score). Também mostra o tempo
// de cada versão. Uso (na raiz do repo):
//
//   git worktree add _tmp-antes <commit-de-antes>          # _tmp* está no .gitignore
//   npx tsx .claude/skills/otimizar-sure-bot/scripts/comparar-motores.mts <dump.json[.gz]> _tmp-antes [.]
//   git worktree remove _tmp-antes
//
// O dump vem da rota `/internal/quotes` (`baixar-dump.sh`, ver SKILL.md). Leva poucos segundos por
// versão (91 motores, ~68 mil pares). Saída 1 se algo mudou. Os tempos variam ~10% com a ordem
// (aquecimento do JIT): para comparar velocidade, rode as duas ordens.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const [dumpPath, beforeDir, afterDir = '.'] = process.argv.slice(2);
if (!dumpPath || !beforeDir) {
  console.error('uso: comparar-motores.mts <dump.json[.gz]> <pasta-antes> [pasta-depois]');
  process.exit(2);
}
const raw = readFileSync(dumpPath);
const dump = JSON.parse((dumpPath.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
const books: string[] = dump.books;

interface Result {
  engines: Map<string, string>;
  pairs: number;
  ev: string;
  evCount: number;
  threeWay?: string;
  threeWayCount?: number;
  matchMs: number;
  evMs: number;
}

async function run(dir: string): Promise<Result> {
  const mod = (p: string) => import(pathToFileURL(resolve(dir, p)).href);
  const { OddsStore } = await mod('src/core/OddsStore.ts');
  const { ArbitrageEngine } = await mod('src/engine/ArbitrageEngine.ts');
  const { buildGroups } = await mod('src/engine/ValueScanner.ts');
  const { ThreeWayEngine } = await mod('src/engine/ThreeWayEngine.ts');
  const store = new OddsStore();
  store.setMaxListeners(0);
  const now = Date.now();
  for (const q of dump.quotes) store.upsert({ ...q, updatedAt: now });
  const opts = { minProfitPct: 0, maxProfitPct: 50, confirmMs: 0, matchThreshold: dump.opts.matchThreshold, maxStartDiffMs: dump.opts.maxStartDiffMs, commissionPct: {} };
  const engines = new Map<string, string>();
  const all: Array<{ id: string; leftKey: string; rightKey: string; swapped: boolean; score: number }> = [];
  let t = performance.now();
  for (let i = 0; i < books.length; i++) {
    for (let j = i + 1; j < books.length; j++) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e: any = new ArbitrageEngine(store, { ...opts }, books[i], books[j]);
      // Versões novas repareiam em etapas (gerador); as antigas, de uma vez.
      if (typeof e.rematchSteps === 'function') {
        const g = e.rematchSteps();
        while (!g.next().done);
      } else e.rematch();
      const pairs = e.matchedPairs();
      engines.set(`${books[i]}×${books[j]}`, JSON.stringify(pairs.map((p: { id: string; swapped: boolean; score: number }) => [p.id, p.swapped, p.score])));
      all.push(...pairs);
      e.stop();
    }
  }
  const matchMs = performance.now() - t;
  t = performance.now();
  const ev = buildGroups(all, (k: string) => store.get(k)?.book);
  const evMs = performance.now() - t;
  const out: Result = { engines, pairs: all.length, ev: JSON.stringify(ev), evCount: ev.length, matchMs, evMs };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tw: any = new ThreeWayEngine(store, () => all, { minProfitPct: 0, maxProfitPct: 50, confirmMs: 0, commissionPct: {} });
    const groups = tw.groups(true);
    out.threeWay = JSON.stringify(groups);
    out.threeWayCount = groups.length;
    tw.stop();
  } catch (err) {
    console.error(`3 vias não comparado em ${dir}: ${(err as Error).message}`);
  }
  return out;
}

const quiet = { log: console.log, info: console.info, warn: console.warn };
console.log = console.info = console.warn = () => undefined;
const before = await run(beforeDir);
const after = await run(afterDir);
Object.assign(console, quiet);

const line = (name: string, r: Result) =>
  `${name.padEnd(8)} ${r.engines.size} motores · ${r.pairs} pares · ${r.evCount} grupos EV · ${r.threeWayCount ?? '?'} grupos 3 vias · pareamento ${r.matchMs.toFixed(0)} ms · grupos EV ${r.evMs.toFixed(0)} ms`;
console.log(line('antes', before));
console.log(line('depois', after));
const diff = [...before.engines.keys()].filter((k) => before.engines.get(k) !== after.engines.get(k));
const extra = [...after.engines.keys()].filter((k) => !before.engines.has(k));
console.log(`motores iguais ${before.engines.size - diff.length}/${before.engines.size}${diff.length ? ` · diferentes: ${diff.slice(0, 10).join(', ')}` : ''}${extra.length ? ` · só depois: ${extra.join(', ')}` : ''}`);
console.log(`grupos EV ${before.ev === after.ev ? 'iguais' : 'DIFERENTES'} · grupos 3 vias ${before.threeWay === undefined || after.threeWay === undefined ? 'não comparados' : before.threeWay === after.threeWay ? 'iguais' : 'DIFERENTES'}`);
for (const k of diff.slice(0, 3)) {
  const a: unknown[] = JSON.parse(before.engines.get(k)!);
  const b: unknown[] = JSON.parse(after.engines.get(k) ?? '[]');
  const i = a.findIndex((x, n) => JSON.stringify(x) !== JSON.stringify(b[n]));
  console.log(`  ${k}: ${a.length} → ${b.length} pares; 1ª diferença na posição ${i}: ${JSON.stringify(a[i])} → ${JSON.stringify(b[i])}`);
}
process.exit(diff.length || before.ev !== after.ev || (before.threeWay !== undefined && after.threeWay !== undefined && before.threeWay !== after.threeWay) ? 1 : 0);
