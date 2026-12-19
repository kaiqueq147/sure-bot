// Latência real dos pedidos por rota, a partir do log HTTP do Railway (JSON por linha). Uso:
//
//   npx railway logs --service hero-sures --http --since <ISO> --until <ISO> -n 5000 --json > http.jsonl
//   node .claude/skills/otimizar-sure-bot/scripts/http-latencia.mjs http.jsonl [outro.jsonl ...]
//
// `-n` acima de 5000 dá erro; para janelas longas, quebre o intervalo. `totalDuration` é medido na
// borda do Railway (inclui a espera no event loop, a compressão e a rede até o container).
import { readFileSync } from 'node:fs';

const q = (s, f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((r) => r && Number.isFinite(Number(r.totalDuration)));
  if (!rows.length) {
    console.log(file, 'sem pedidos');
    continue;
  }
  const ts = rows.map((r) => r.timestamp).sort();
  console.log(`${file.replace(/^.*[\\/]/, '')}: ${rows.length} pedidos de ${ts[0].slice(0, 19)} até ${ts.at(-1).slice(0, 19)}`);
  const by = new Map();
  for (const r of rows) {
    const p = String(r.path ?? '').replace(/\?.*/, '').replace(/\/\d+/g, '/:n');
    const k = p.startsWith('/api/') || p.startsWith('/internal/') || p === '/ws' || p === '/' || p.endsWith('.html') || !/\.\w+$/.test(p) ? p : '(estático)';
    (by.get(k) ?? by.set(k, []).get(k)).push(Number(r.totalDuration));
  }
  const all = [];
  for (const [k, a] of [...by].sort((x, y) => y[1].length - x[1].length).slice(0, 30)) {
    a.sort((x, y) => x - y);
    all.push(...a);
    console.log(`  ${k.slice(0, 36).padEnd(36)} ${String(a.length).padStart(5)}  p50 ${String(q(a, 0.5)).padStart(6)}  p90 ${String(q(a, 0.9)).padStart(6)}  p99 ${String(q(a, 0.99)).padStart(6)}  máx ${String(a.at(-1)).padStart(7)} ms  >150ms ${a.filter((x) => x > 150).length}`);
  }
  all.sort((x, y) => x - y);
  console.log(`  ${'TODAS'.padEnd(36)} ${String(all.length).padStart(5)}  p50 ${String(q(all, 0.5)).padStart(6)}  p90 ${String(q(all, 0.9)).padStart(6)}  p99 ${String(q(all, 0.99)).padStart(6)}  máx ${String(all.at(-1)).padStart(7)} ms`);
}
