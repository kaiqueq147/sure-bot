import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { perfSnapshot, startPerfStats, stopPerfStats } from '../src/core/perfStats.js';
import { breather, queueWork, recordTime, SLICE_MS, workStats } from '../src/core/workQueue.js';
import { ArbitrageEngine } from '../src/engine/ArbitrageEngine.js';
import { acceptPct, applyCommission, arbMargin, episodeStart, polymarketTakerOdds, profitPct, splitStakes, stakeMoved } from '../src/engine/math.js';
import type { Opportunity, Quote } from '../src/types.js';

test('fila de trabalho: ordem de chegada, devolve a vez ao event loop e erro não trava', async () => {
  await new Promise((r) => setTimeout(r, 20)); // sobra de outro teste na fila
  const order: string[] = [];
  const busy = (ms: number) => {
    const t = performance.now();
    while (performance.now() - t < ms);
  };
  queueWork(() => {
    order.push('t1');
    busy(SLICE_MS + 2);
  });
  queueWork(() => {
    order.push('t2');
    throw new Error('falha de teste (esperada)');
  });
  queueWork(() => order.push('t3'));
  // Chegou "da rede" depois das três: roda assim que a primeira estoura a fatia.
  setImmediate(() => order.push('rede'));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(order, ['t1', 'rede', 't2', 't3']);
});

test('fila de trabalho: tempo por rótulo para /internal/perf, zerado na leitura com reset', async () => {
  await new Promise((r) => setTimeout(r, 20)); // sobra de outro teste na fila
  workStats(true);
  const busy = (ms: number) => {
    const t = performance.now();
    while (performance.now() - t < ms);
  };
  queueWork(() => busy(60), 'pesada');
  queueWork(() => undefined, 'leve');
  queueWork(() => undefined, 'leve');
  await new Promise((r) => setTimeout(r, 120));
  const s = workStats(true);
  const by = Object.fromEntries(s.labels.map((l) => [l.label, l]));
  assert.equal(by.pesada.n, 1);
  assert.equal(by.pesada.over50, 1);
  assert.ok(by.pesada.max >= 60 && by.pesada.ms >= 60);
  assert.equal(by.leve.n, 2);
  assert.equal(by.leve.over50, 0);
  assert.equal(s.labels[0].label, 'pesada', 'o que mais ocupou vem primeiro');
  assert.ok(s.busyMs >= 60 && s.tasks >= 3);
  assert.equal(workStats().tasks, 0, 'zerou');
});

test('breather: laço async devolve a vez ao event loop a cada ~SLICE_MS, e só aí', async () => {
  const busy = (ms: number) => {
    const t = performance.now();
    while (performance.now() - t < ms);
  };
  const breathe = breather();
  assert.equal(breathe(), undefined, 'antes da fatia: segue direto');
  let network = 0;
  const tick = setInterval(() => network++, 0);
  try {
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) {
      busy(SLICE_MS / 2 + 1);
      seen.push(network);
      await breathe();
    }
    // A cada ~2 voltas de trabalho o laço cede e o timer de "rede" roda.
    assert.ok(network >= 2, `rede rodou ${network}x`);
    assert.ok(seen[0] === 0, 'a primeira volta não cedeu');
  } finally {
    clearInterval(tick);
  }
});

test('recordTime: trabalho fora da fila entra nas mesmas contas', () => {
  workStats(true);
  recordTime('api teste', 12);
  recordTime('api teste', 70);
  const s = workStats(true).labels.find((l) => l.label === 'api teste')!;
  assert.deepEqual({ n: s.n, ms: s.ms, max: s.max, over50: s.over50 }, { n: 2, ms: 82, max: 70, over50: 1 });
});

test('perfSnapshot: atraso do event loop, memória e fila desde a última leitura', async () => {
  startPerfStats();
  try {
    await new Promise((r) => setTimeout(r, 80));
    // Rota pouco chamada (1 ms) atrás de 30 rótulos da fila maiores: ainda aparece, fora da fila.
    for (let i = 0; i < 30; i++) recordTime(`fila teste ${i}`, 10 + i);
    recordTime('api teste', 1);
    recordTime('painel: teste', 2);
    type Label = { label: string; n: number; ms: number };
    const s = perfSnapshot(true) as {
      sinceS: number;
      loop: { samples: number; p99: number; p999: number; max: number };
      memoryMB: { rss: number; heapUsed: number };
      queue: { tasks: number; labels: Label[] };
      requests: Label[];
    };
    assert.ok(s.loop.samples >= 1, `${s.loop.samples} amostras`);
    assert.ok(s.loop.max >= s.loop.p999 && s.loop.p999 >= s.loop.p99);
    assert.ok(s.memoryMB.rss > 0 && s.memoryMB.heapUsed > 0);
    assert.equal(typeof s.queue.tasks, 'number');
    assert.equal(s.queue.labels.length, 25);
    assert.equal(s.queue.labels[0].label, 'fila teste 29');
    assert.ok(!s.queue.labels.some((l) => /^(api|painel)/.test(l.label)));
    assert.deepEqual(
      s.requests.filter((l) => l.label.endsWith('teste')).map((l) => [l.label, l.n, l.ms]),
      [
        ['painel: teste', 1, 2],
        ['api teste', 1, 1],
      ],
    );
  } finally {
    stopPerfStats();
  }
});

test('margem e lucro seguem a fórmula 1/o1 + 1/o2', () => {
  const m = arbMargin(2.1, 2.05);
  assert.ok(Math.abs(m - (1 / 2.1 + 1 / 2.05)) < 1e-12);
  assert.ok(m < 1);
  assert.ok(Math.abs(profitPct(m) - (1 / m - 1) * 100) < 1e-12);
  assert.ok(arbMargin(1.9, 1.9) > 1);
});

test('stakes igualam o retorno nas duas pernas', () => {
  const { stake1, stake2, payout, profit } = splitStakes(1000, 2.1, 2.05);
  assert.ok(Math.abs(stake1 + stake2 - 1000) < 1e-9);
  assert.ok(Math.abs(stake1 * 2.1 - payout) < 1e-9);
  assert.ok(Math.abs(stake2 * 2.05 - payout) < 1e-9);
  assert.ok(profit > 0);
});

test('taxa de taker da Polymarket bate com a tabela oficial', () => {
  // 100 shares a $0.50 com feeRate 0.05 => taxa de $1.25 => custo total $51.25 para receber $100
  assert.ok(Math.abs(polymarketTakerOdds(0.5, 0.05) - 100 / 51.25) < 1e-12);
  // 100 shares a $0.30 => taxa $1.05
  assert.ok(Math.abs(polymarketTakerOdds(0.3, 0.05) - 100 / 31.05) < 1e-12);
  assert.equal(polymarketTakerOdds(0.4, 0), 1 / 0.4);
});

test('comissão incide só sobre o lucro', () => {
  assert.equal(applyCommission(2, 0), 2);
  assert.ok(Math.abs(applyCommission(2, 2) - 1.98) < 1e-12);
});

const quote = (over: Partial<Quote> & Pick<Quote, 'key' | 'book' | 'teamA' | 'teamB'>): Quote => ({
  eventKey: over.key,
  market: { type: 'winner' },
  marketId: over.key.split(':')[1],
  game: 'cs2',
  eventName: `${over.teamA} vs ${over.teamB}`,
  oddsA: 2,
  oddsB: 2,
  url: 'https://example.com',
  updatedAt: Date.now(),
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 600));

test('motor detecta arbitragem com times invertidos e nomes diferentes', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: { polymarket: 0, thunderpick: 0 },
  });
  const found: Opportunity[] = [];
  engine.on('opportunity', (o) => found.push(o));

  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'Natus Vincere', teamB: 'FaZe Clan', oddsA: 1 / 0.45, oddsB: 1 / 0.56 }));
  store.upsert(quote({ key: 'thunderpick:9', book: 'thunderpick', teamA: 'FaZe', teamB: 'NAVI', oddsA: 2.2, oddsB: 1.8 }));
  await flush();

  // NAVI na Polymarket @ 2.222 + FaZe na Thunderpick @ 2.2 => margem 0.9045
  assert.equal(found.length, 1);
  const [opp] = found;
  assert.equal(opp.legs[0].selection, 'Natus Vincere');
  assert.equal(opp.legs[1].selection, 'FaZe');
  assert.ok(Math.abs(opp.margin - (0.45 + 1 / 2.2)) < 1e-9);

  const closed: string[] = [];
  engine.on('closed', (id, reason) => closed.push(`${id}:${reason}`));
  store.patch('thunderpick:9', { oddsA: 1.7, updatedAt: Date.now() });
  await flush();
  assert.equal(closed.length, 1);
  assert.match(closed[0], /odds_moved$/);
  engine.stop();
});

test('repareamento em fatias pareia todos os jogos, e mudança no meio pede outro no fim', async (t) => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: {},
  });
  const words = ['Lions', 'Tigers', 'Eagles', 'Sharks', 'Wolves', 'Bears', 'Hawks', 'Kings', 'Rangers', 'Giants'];
  const team = (i: number, side: number) => `${words[i % 10]} ${words[(i * 7 + side) % 10]} ${Math.floor(i / 10)}`;
  const add = (i: number) => {
    const startTime = Date.now() + 3_600_000 + (i % 30) * 3_600_000;
    store.upsert(quote({ key: `polymarket:${i}`, book: 'polymarket', teamA: team(i, 1), teamB: team(i, 2), startTime }));
    store.upsert(quote({ key: `thunderpick:${i}`, book: 'thunderpick', teamA: team(i, 1), teamB: team(i, 2), startTime }));
  };
  for (let i = 0; i < 300; i++) add(i);
  // Relógio da fatia andando 100 ms por leitura: cada volta da fila anda um passo do repareamento.
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 100));
  let steps = 0;
  const inner = engine as unknown as { rematchStep(): void; matchedPairs(): readonly { leftKey: string }[] };
  const step = inner.rematchStep.bind(engine);
  inner.rematchStep = () => {
    steps++;
    // Jogo novo no meio do primeiro repareamento: as versões lidas no começo ficam para trás.
    if (steps === 3) add(300);
    step();
  };
  try {
    await flush();
    assert.ok(steps >= 10, `${steps} fatias`);
    const first = new Set(engine.matchedPairs().map((p) => p.leftKey));
    assert.ok(first.size >= 300 && first.has('polymarket:0'));
    // O segundo repareamento (agendado no fim do primeiro) pega o jogo novo.
    await flush();
    await flush();
    assert.ok(engine.matchedPairs().some((p) => p.leftKey === 'polymarket:300'));
    assert.equal(engine.pairCount, 301);
  } finally {
    engine.stop();
  }
});

test('repareamento reaproveita o par que não mudou (mesmo objeto) e troca os índices de uma vez', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: {},
  });
  const pairs: string[] = [];
  engine.on('pairs', () => pairs.push('pairs'));
  const hcp = (book: 'polymarket' | 'thunderpick', ev: string, line: number) =>
    quote({ key: `${book}:${ev}:hcp:${line}`, eventKey: `${book}:${ev}`, book, teamA: 'T1', teamB: 'Gen.G', market: { type: 'handicap', line } });
  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'T1', teamB: 'Gen.G' }));
  store.upsert(quote({ key: 'thunderpick:9', book: 'thunderpick', teamA: 'T1', teamB: 'GenG' }));
  for (const line of [-1.5, 1.5]) {
    store.upsert(hcp('polymarket', '1', line));
    store.upsert(hcp('thunderpick', '9', line));
  }
  const inner = engine as unknown as { byKey: Map<string, unknown[]>; pairById: Map<string, unknown> };
  try {
    await flush();
    const first = engine.matchedPairs();
    assert.deepEqual(first.map((p) => p.id), ['polymarket:1|thunderpick:9', 'polymarket:1:hcp:-1.5|thunderpick:9:hcp:-1.5', 'polymarket:1:hcp:1.5|thunderpick:9:hcp:1.5']);
    // Linha nova dos dois lados: os pares de antes saem os mesmos objetos, só o novo é criado.
    store.upsert(hcp('polymarket', '1', 2.5));
    store.upsert(hcp('thunderpick', '9', 2.5));
    await flush();
    const second = engine.matchedPairs();
    assert.notEqual(second, first);
    assert.equal(second.length, 4);
    for (const p of first) assert.ok(second.includes(p), `${p.id} reaproveitado`);
    const added = second.find((p) => p.id === 'polymarket:1:hcp:2.5|thunderpick:9:hcp:2.5');
    assert.ok(added && !first.includes(added));
    // Índices batem com a lista nova (o de chave tem cada par pelas duas chaves).
    assert.equal(inner.pairById.size, 4);
    for (const p of second) {
      assert.equal(inner.pairById.get(p.id), p);
      assert.ok(inner.byKey.get(p.leftKey)?.includes(p) && inner.byKey.get(p.rightKey)?.includes(p));
    }
    // Linha que sai: o par some dos dois índices.
    store.remove('thunderpick:9:hcp:-1.5');
    await flush();
    assert.deepEqual(engine.matchedPairs().map((p) => p.id), ['polymarket:1|thunderpick:9', 'polymarket:1:hcp:1.5|thunderpick:9:hcp:1.5', 'polymarket:1:hcp:2.5|thunderpick:9:hcp:2.5']);
    assert.ok(!inner.pairById.has('polymarket:1:hcp:-1.5|thunderpick:9:hcp:-1.5'));
    assert.ok(!inner.byKey.get('polymarket:1:hcp:-1.5'));
    assert.equal(pairs.length, 3);
  } finally {
    engine.stop();
  }
});

test('odds de casa indisponível ou vencidas não geram oportunidade', async () => {
  const store = new OddsStore();
  store.setTtl('thunderpick', 1_000);
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: { polymarket: 0, thunderpick: 0 },
  });
  const found: Opportunity[] = [];
  engine.on('opportunity', (o) => found.push(o));

  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'T1', teamB: 'Gen.G', oddsA: 2.5, oddsB: 1.6 }));
  store.upsert(quote({ key: 'thunderpick:1', book: 'thunderpick', teamA: 'T1', teamB: 'GenG', oddsA: 1.5, oddsB: 2.4, updatedAt: Date.now() - 5_000 }));
  await flush();
  assert.equal(found.length, 0, 'odd stale da Thunderpick deve ser ignorada');

  store.patch('thunderpick:1', { updatedAt: Date.now() });
  store.setAvailable('polymarket', false);
  await flush();
  assert.equal(found.length, 0, 'Polymarket desconectada deve ser ignorada');

  store.setAvailable('polymarket', true);
  await flush();
  assert.equal(found.length, 1);
  engine.stop();
});

test('motor sinaliza perna congelada ao vivo sem esconder a oportunidade', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 50, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: {}, frozenMs: 30_000,
  });
  const found: Opportunity[] = [];
  engine.on('opportunity', (o) => found.push(o));
  const now = Date.now();
  const startTime = now - 600_000;
  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'NAVI', teamB: 'FaZe', oddsA: 2.3, oddsB: 1.6, startTime }));
  store.upsert(quote({ key: 'thunderpick:1', book: 'thunderpick', teamA: 'NAVI', teamB: 'FaZe', oddsA: 1.6, oddsB: 2.3, startTime }));
  store.get('polymarket:1')!.changedAt = now - 90_000;
  store.get('thunderpick:1')!.changedAt = now - 1_000;
  await flush();

  const opp = found.at(-1);
  assert.ok(opp, 'oportunidade continua aparecendo');
  assert.ok(opp.legs[0].frozenMs! >= 90_000, 'perna da Polymarket marcada');
  assert.equal(opp.legs[1].frozenMs, undefined);
  assert.ok(opp.warnings.some((w) => w.includes('Odd da Polymarket') && w.includes('congelada')));
  engine.stop();
});

test('ao vivo: odd não confirmada há mais que o limite sai; push e pré-jogo não', () => {
  const store = new OddsStore();
  store.setLiveMaxAge(4_000, ['polymarket']);
  const now = Date.now();
  const started = now - 60_000;
  const old = now - 5_000;
  const live = quote({ key: 'duel:1', book: 'duel', teamA: 'A', teamB: 'B', startTime: started, updatedAt: old });
  const recent = quote({ key: 'duel:2', book: 'duel', teamA: 'A', teamB: 'B', startTime: started, updatedAt: now - 1_000 });
  const pushed = quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'A', teamB: 'B', startTime: started, updatedAt: old });
  const prematch = quote({ key: 'duel:3', book: 'duel', teamA: 'A', teamB: 'B', startTime: now + 3_600_000, updatedAt: old });
  assert.equal(store.isFresh(live, now), false, 'ao vivo com 5s sem confirmação sai');
  assert.equal(store.isFresh(recent, now), true, 'ao vivo confirmado há 1s vale');
  assert.equal(store.isFresh(pushed, now), true, 'Polymarket (WebSocket) fica de fora');
  assert.equal(store.isFresh(prematch, now), true, 'pré-jogo segue o TTL da casa');
});

test('sure perdendo: aceita perda até o limite e só com ele ligado', () => {
  assert.equal(acceptPct(-1, 0, 0), false);
  assert.equal(acceptPct(-1, 0, 2), true);
  assert.equal(acceptPct(-2.5, 0, 2), false);
  assert.equal(acceptPct(0.3, 0.5, 2), false);
  assert.equal(acceptPct(0.6, 0.5, 2), true);
});

test('virar de perda para lucro recomeça a confirmação', () => {
  assert.equal(episodeStart(undefined, 1, 100), undefined);
  assert.equal(episodeStart({ firstSeen: 10, profitPct: -0.5 }, 1, 100), 100);
  assert.equal(episodeStart({ firstSeen: 10, profitPct: 0.5 }, 1, 100), 10);
  assert.equal(episodeStart({ firstSeen: 10, profitPct: 0.5 }, -1, 100), 10);
});

test('motor lista sure perdendo dentro de maxLossPct e fecha fora dele', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxLossPct: 3, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: { polymarket: 0, thunderpick: 0 },
  });
  const found: Opportunity[] = [];
  const closed: string[] = [];
  engine.on('opportunity', (o) => found.push(o));
  engine.on('closed', (id) => closed.push(id));

  // 1.95 x 2.0 => margem 1.0128 => perda ~1.26%; o outro lado (2.0 x 1.95) também
  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'Vitality', teamB: 'G2', oddsA: 1.95, oddsB: 1.95 }));
  store.upsert(quote({ key: 'thunderpick:1', book: 'thunderpick', teamA: 'Vitality', teamB: 'G2', oddsA: 2.0, oddsB: 2.0 }));
  await flush();
  assert.ok(found.length >= 1);
  assert.ok(found.every((o) => o.profitPct < 0 && o.profitPct > -3));

  // Fora do limite (perda ~6%): fecha
  store.patch('thunderpick:1', { oddsA: 1.8, oddsB: 1.8, updatedAt: Date.now() });
  await flush();
  assert.equal(engine.list().length, 0);
  assert.ok(closed.length >= 1);
  engine.stop();
});

test('stakeMoved: liquidez só reenvia com mudança acima de 10% ou quando aparece/some', () => {
  assert.equal(stakeMoved(1000, 1000), false);
  assert.equal(stakeMoved(1000, 1050), false);
  assert.equal(stakeMoved(1000, 1200), true);
  assert.equal(stakeMoved(undefined, undefined), false);
  assert.equal(stakeMoved(undefined, 5), true);
  assert.equal(stakeMoved(5, undefined), true);
});

test('motor: odd nova reavalia só o próprio par; odd vencida sai na varredura', async () => {
  const store = new OddsStore();
  store.setTtl('thunderpick', 1_000);
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 50, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: { polymarket: 0, thunderpick: 0 },
  });
  // Varredura chamada à mão (sem o timer de 1s do start()).
  const sweep = () => (engine as unknown as { run(sweep: boolean): void }).run(true);
  const closed: string[] = [];
  engine.on('closed', (id: string, reason: string) => closed.push(`${id.split('|')[0]}:${reason}`));
  try {
    store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'Vitality', teamB: 'G2', oddsA: 2.5, oddsB: 1.6 }));
    store.upsert(quote({ key: 'thunderpick:1', book: 'thunderpick', teamA: 'Vitality', teamB: 'G2', oddsA: 1.5, oddsB: 2.4 }));
    store.upsert(quote({ key: 'polymarket:2', book: 'polymarket', teamA: 'Spirit', teamB: 'MOUZ', oddsA: 2.5, oddsB: 1.6 }));
    store.upsert(quote({ key: 'thunderpick:2', book: 'thunderpick', teamA: 'Spirit', teamB: 'MOUZ', oddsA: 1.5, oddsB: 2.4 }));
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(engine.list().length, 2);

    // A odd da Thunderpick no par 2 venceu; o par 1 recebe odd nova: só ele é recalculado.
    await new Promise((r) => setTimeout(r, 450));
    store.patch('thunderpick:1', { oddsB: 2.45, updatedAt: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(closed, []);
    // A varredura passa pelas abertas e fecha o par 2 como desatualizado.
    sweep();
    assert.deepEqual(closed, ['polymarket:2:stale']);
    assert.equal(engine.list().length, 1);
  } finally {
    engine.stop();
  }
});

test('loja: índice por casa e versões de âncora/mercados (preço não muda versão)', () => {
  const store = new OddsStore();
  store.upsert(quote({ key: 'duel:1', book: 'duel', teamA: 'A', teamB: 'B' }));
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'A', teamB: 'B' }));
  store.upsert(quote({ key: 'duel:2', book: 'duel', teamA: 'C', teamB: 'D' }));
  assert.deepEqual(store.byBook('duel').map((q) => q.key), ['duel:1', 'duel:2']);
  assert.equal(store.count('duel'), 2);
  assert.equal(store.count('polymarket'), 0);
  assert.equal(store.size, 3);

  const av = store.anchorVersion('duel');
  const kv = store.keysVersion('duel');
  const anchors = store.anchors('duel');
  // Tick de preço: nada que o pareamento usa mudou.
  store.upsert(quote({ key: 'duel:1', book: 'duel', teamA: 'A', teamB: 'B', oddsA: 3 }));
  store.patch('duel:2', { oddsB: 1.5 });
  assert.equal(store.anchorVersion('duel'), av);
  assert.equal(store.keysVersion('duel'), kv);
  assert.equal(store.anchors('duel'), anchors, 'mesma lista enquanto a versão não muda');

  // Mercado derivado entra: muda só a versão de mercados.
  store.upsert(quote({ key: 'duel:1:hcp', eventKey: 'duel:1', book: 'duel', teamA: 'A', teamB: 'B', market: { type: 'handicap', line: 1.5 } }));
  assert.equal(store.anchorVersion('duel'), av);
  assert.notEqual(store.keysVersion('duel'), kv);
  assert.deepEqual([...store.derivedIndex('duel').keys()], ['duel:1']);
  assert.equal(store.derivedIndex('duel'), store.derivedIndex('duel'));

  // Nome ou horário da âncora mudou: o pareamento precisa rodar de novo.
  store.upsert(quote({ key: 'duel:2', book: 'duel', teamA: 'C', teamB: 'D', startTime: Date.now() + 3600_000 }));
  assert.notEqual(store.anchorVersion('duel'), av);
  const av2 = store.anchorVersion('duel');
  store.remove('duel:1:hcp');
  assert.equal(store.anchorVersion('duel'), av2);
  store.remove('duel:2');
  assert.notEqual(store.anchorVersion('duel'), av2);
  assert.deepEqual(store.anchors('duel').map((q) => q.key), ['duel:1']);
  assert.equal(store.removeBook('duel'), 1);
  assert.deepEqual(store.byBook('duel'), []);
  assert.deepEqual(store.byBook('stake').map((q) => q.key), ['stake:1']);
});

test('motor: repareia só quando muda algo que o pareamento usa', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, {
    minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
    commissionPct: {},
  }, 'polymarket', 'thunderpick');
  store.upsert(quote({ key: 'polymarket:1', book: 'polymarket', teamA: 'Natus Vincere', teamB: 'FaZe Clan' }));
  store.upsert(quote({ key: 'thunderpick:9', book: 'thunderpick', teamA: 'FaZe', teamB: 'NAVI' }));
  await flush();
  const first = engine.matchedPairs();
  assert.equal(first.length, 1);
  assert.equal(first[0].swapped, true);

  // Handicap novo nas duas casas: os vencedores continuam, o derivado entra (lado trocado, linha negada).
  store.upsert(quote({ key: 'polymarket:1:h', eventKey: 'polymarket:1', book: 'polymarket', teamA: 'Natus Vincere', teamB: 'FaZe Clan', market: { type: 'handicap', line: -1.5 } }));
  store.upsert(quote({ key: 'thunderpick:9:h', eventKey: 'thunderpick:9', book: 'thunderpick', teamA: 'FaZe', teamB: 'NAVI', market: { type: 'handicap', line: 1.5 } }));
  (engine as unknown as { lastRematchAt: number }).lastRematchAt = 0;
  await flush();
  const second = engine.matchedPairs();
  assert.deepEqual(second.map((p) => p.id), ['polymarket:1|thunderpick:9', 'polymarket:1:h|thunderpick:9:h']);
  assert.equal(second[0], first[0], 'vencedores reaproveitados sem parear de novo');

  // Time renomeado na casa: o pareamento roda de novo e desfaz o par.
  store.upsert(quote({ key: 'thunderpick:9', book: 'thunderpick', teamA: 'Fnatic', teamB: 'G2' }));
  store.upsert(quote({ key: 'thunderpick:10', book: 'thunderpick', teamA: 'x', teamB: 'y' }));
  (engine as unknown as { lastRematchAt: number }).lastRematchAt = 0;
  await flush();
  assert.deepEqual(engine.matchedPairs(), []);
  engine.stop();
});
