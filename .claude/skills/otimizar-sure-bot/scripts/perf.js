// Lê /internal/perf de dentro do container: zera a janela, espera SECS e mostra o resumo.
// Rodar com no-railway.sh (o token e a porta vêm do ambiente do container). Variáveis:
//   SECS=90 (janela)  TOP=18 (rótulos da fila mostrados)
(async () => {
  const port = process.env.PORT || 3000;
  const token = process.env.INTERNAL_TOKEN;
  if (!token) return console.log('sem INTERNAL_TOKEN no ambiente');
  const get = async (q) => {
    const t = performance.now();
    const r = await fetch(`http://127.0.0.1:${port}/internal/perf${q}`, { headers: { 'x-internal-token': token } });
    return { j: r.ok ? await r.json() : undefined, ms: performance.now() - t, status: r.status };
  };
  const SECS = Number(process.env.SECS || 90);
  const a = await get('?reset');
  if (a.status !== 200) return console.log('HTTP', a.status);
  await new Promise((r) => setTimeout(r, SECS * 1000));
  const { j, ms } = await get('?reset');
  const l = j.loop;
  console.log(`janela ${j.sinceS}s · leitura em ${ms.toFixed(0)} ms`);
  console.log(`event loop (atraso): p50 ${l.p50} · p90 ${l.p90} · p99 ${l.p99} · p99.9 ${l.p999} · máx ${l.max} ms (${l.samples} amostras)`);
  console.log('gc:', Object.entries(j.gc).map(([k, s]) => `${k} ${s.n}x ${s.ms} ms (máx ${s.max})`).join(' | '));
  console.log(`fila: ${j.queue.tasks} tarefas, ${(j.queue.busyMs / 1000).toFixed(1)} s ocupada em ${j.queue.sinceS} s`);
  for (const x of j.queue.labels.slice(0, Number(process.env.TOP || 18))) {
    console.log(`  ${x.label.padEnd(36)} ${String(x.n).padStart(6)}x ${String(x.ms).padStart(8)} ms  máx ${String(x.max).padStart(6)}  >50ms ${x.over50}`);
  }
  for (const x of j.requests ?? []) console.log(`  [rota] ${x.label.padEnd(29)} ${String(x.n).padStart(6)}x ${String(x.ms).padStart(8)} ms  máx ${String(x.max).padStart(6)}`);
  console.log('memória MB', JSON.stringify(j.memoryMB));
  const over = j.queue.labels.filter((x) => x.over50 > 0).map((x) => `${x.label} ${x.over50}x (máx ${x.max})`);
  console.log('tarefas acima de 50 ms:', over.join(' · ') || 'nenhuma');
})();
