import assert from 'node:assert/strict';
import { test } from 'node:test';
import { derivedQuoteFields, marketKey, marketLabel, sameMarket, selectionLabels } from '../src/core/markets.js';
import { OddsStore } from '../src/core/OddsStore.js';
import { ArbitrageEngine, derivedPairs } from '../src/engine/ArbitrageEngine.js';
import { ThreeWayEngine } from '../src/engine/ThreeWayEngine.js';
import { ValueScanner } from '../src/engine/ValueScanner.js';
import { matchQuotes } from '../src/matching/matcher.js';
import { parsePlayer, teamSimilarity } from '../src/matching/normalize.js';
import type { Opportunity, Quote, ValueBet } from '../src/types.js';

const quote = (over: Partial<Quote> & Pick<Quote, 'key' | 'book' | 'teamA' | 'teamB'>): Quote => ({
  eventKey: over.key,
  market: { type: 'winner' },
  marketId: over.key.split(':')[1],
  game: 'soccer',
  eventName: `${over.teamA} vs ${over.teamB}`,
  oddsA: 2,
  oddsB: 2,
  url: 'https://example.com',
  startTime: Date.parse('2026-11-01T18:00:00Z'),
  updatedAt: Date.now(),
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 600));
const engineOpts = {
  minProfitPct: 0, maxProfitPct: 15, confirmMs: 0, matchThreshold: 0.78, maxStartDiffMs: 6 * 3600_000,
  commissionPct: {},
};

test('período entra na chave, no pareamento e nos rótulos; unidade por esporte', () => {
  assert.equal(marketKey({ type: 'total', line: 2.5 }), 'tot:2.5');
  assert.equal(marketKey({ type: 'total', line: 2.5, period: 'h1' }), 'tot:2.5@h1');
  assert.ok(!sameMarket({ type: 'total', line: 2.5 }, { type: 'total', line: 2.5, period: 'h1' }));
  assert.equal(marketLabel({ type: 'total', line: 2.5 }, 'soccer'), 'Total de gols 2.5');
  assert.equal(marketLabel({ type: 'handicap', line: -5.5, period: 'q1' }, 'basketball'), '1º quarto: Handicap de pontos -5.5');
  assert.equal(marketLabel({ type: 'total', line: 2.5 }), 'Total de mapas 2.5', 'eSports sem jogo: rótulo antigo');
  assert.deepEqual(selectionLabels({ type: 'total', line: 8.5 }, 'Yankees', 'Red Sox', 'baseball'), ['Mais de 8.5 runs', 'Menos de 8.5 runs']);
  assert.deepEqual(selectionLabels({ type: 'btts' }, 'A', 'B', 'soccer'), ['Ambas marcam: sim', 'Ambas marcam: não']);
  // O vencedor de um período é derivado: só o do jogo inteiro é a âncora do pareamento.
  assert.equal(derivedQuoteFields('stake:1', { type: 'winner' }, 'A', 'B').key, 'stake:1');
  assert.equal(derivedQuoteFields('stake:1', { type: 'winner', period: 'h1' }, 'A', 'B').key, 'stake:1:win@h1');
});

test('nomes de esportes tradicionais: siglas de clube, abreviações e tenistas', () => {
  const same: Array<[string, string, Quote['game']]> = [
    ['Manchester United', 'Man Utd', 'soccer'],
    ['FC Barcelona', 'Barcelona', 'soccer'],
    ['Bayern München', 'FC Bayern Munich', 'soccer'],
    ['Paris Saint-Germain', 'PSG', 'soccer'],
    ['Los Angeles Lakers', 'LA Lakers', 'basketball'],
    ['Sinner J.', 'Jannik Sinner', 'tennis'],
    ['Sinner, Jannik', 'J. Sinner', 'tennis'],
    ['De Minaur A.', 'Alex de Minaur', 'tennis'],
    ['Krawczyk D. / Salisbury J.', 'Joe Salisbury / Desirae Krawczyk', 'tennis'],
  ];
  for (const [a, b, g] of same) assert.ok(teamSimilarity(a, b, g) >= 0.85, `${a} ~ ${b} = ${teamSimilarity(a, b, g)}`);

  const different: Array<[string, string, Quote['game']]> = [
    ['Chelsea', 'Chelsea W', 'soccer'],
    ['Real Madrid', 'Real Madrid Castilla', 'soccer'],
    ['Brazil', 'Brazil U21', 'soccer'],
    ['Manchester United', 'Manchester City', 'soccer'],
    ['Zverev A.', 'Mischa Zverev', 'tennis'],
  ];
  for (const [a, b, g] of different) assert.ok(teamSimilarity(a, b, g) < 0.7, `${a} != ${b} = ${teamSimilarity(a, b, g)}`);

  assert.deepEqual(parsePlayer('Sinner J.'), { surname: 'sinner', initial: 'j' });
  // eSports sem `game` seguem as regras antigas.
  assert.ok(teamSimilarity('T1', 'T1 Academy') < 0.7);
});

test('1X2 é âncora do pareamento mas não vira arbitragem de 2 vias', async () => {
  const store = new OddsStore();
  const engine = new ArbitrageEngine(store, engineOpts, 'stake', 'duel');
  const found: Opportunity[] = [];
  engine.on('opportunity', (o) => found.push(o));

  // Odds de 2 vias absurdas no 1X2: sem o empate isso seria "arbitragem".
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal FC', teamB: 'Chelsea', oddsA: 3, oddsB: 3, oddsDraw: 3.4 }));
  store.upsert(quote({ key: 'duel:9', book: 'duel', teamA: 'Chelsea FC', teamB: 'Arsenal', oddsA: 3, oddsB: 3, oddsDraw: 3.3 }));
  // Handicap asiático derivado do mesmo jogo (times invertidos na Duel): continua pareando.
  store.upsert(quote({ key: 'stake:1:hcp:-0.5', eventKey: 'stake:1', book: 'stake', teamA: 'Arsenal FC', teamB: 'Chelsea', market: { type: 'handicap', line: -0.5 }, oddsA: 2.2, oddsB: 1.7 }));
  store.upsert(quote({ key: 'duel:9:hcp:0.5', eventKey: 'duel:9', book: 'duel', teamA: 'Chelsea FC', teamB: 'Arsenal', market: { type: 'handicap', line: 0.5 }, oddsA: 2.15, oddsB: 1.75 }));
  await flush();

  assert.equal(engine.pairCount, 1, 'o 1X2 pareia os jogos');
  assert.ok(engine.matchedPairs().some((p) => p.leftKey === 'stake:1:hcp:-0.5' && p.rightKey === 'duel:9:hcp:0.5'));
  assert.ok(found.every((o) => o.market.type !== 'winner'), 'nenhuma oportunidade de 2 vias no 1X2');
  // Arsenal -0.5 @ 2.2 na Stake + Chelsea +0.5 @ 2.15 na Duel => margem < 1
  assert.equal(found.length, 1);
  assert.equal(found[0].market.type, 'handicap');
  engine.stop();
});

test('arbitragem de 3 vias: melhor casa/empate/fora entre casas, com times invertidos', async () => {
  const store = new OddsStore();
  const books = ['stake', 'duel', 'cloudbet'] as const;
  const engines = [
    new ArbitrageEngine(store, engineOpts, 'stake', 'duel'),
    new ArbitrageEngine(store, engineOpts, 'stake', 'cloudbet'),
    new ArbitrageEngine(store, engineOpts, 'duel', 'cloudbet'),
  ];
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  const found: Opportunity[] = [];
  three.on('opportunity', (o) => found.push(o));

  store.upsert(quote({ key: 'stake:1', book: books[0], teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.9, oddsB: 2.6, oddsDraw: 3.2 }));
  // Duel lista Chelsea primeiro: oddsA = Chelsea.
  store.upsert(quote({ key: 'duel:9', book: books[1], teamA: 'Chelsea', teamB: 'Arsenal FC', oddsA: 3.1, oddsB: 2.5, oddsDraw: 3.3 }));
  store.upsert(quote({ key: 'cloudbet:5', book: books[2], teamA: 'Arsenal', teamB: 'Chelsea FC', oddsA: 2.5, oddsB: 2.7, oddsDraw: 3.9 }));
  await flush();
  three.evaluate();

  // Melhor Arsenal 2.9 (Stake) + empate 3.9 (Cloudbet) + Chelsea 3.1 (Duel): 1/2.9+1/3.9+1/3.1 = 0.9238
  assert.equal(found.length, 1);
  const [opp] = found;
  assert.equal(opp.legs.length, 3);
  assert.deepEqual(opp.legs.map((l) => `${l.book}:${l.side}:${l.selection}@${l.odds}`), [
    'stake:A:Arsenal@2.9',
    'cloudbet:D:Empate@3.9',
    'duel:A:Chelsea@3.1',
  ]);
  assert.ok(Math.abs(opp.margin - (1 / 2.9 + 1 / 3.9 + 1 / 3.1)) < 1e-9);
  assert.equal(opp.marketLabel, 'Resultado final (1X2)');

  const closed: string[] = [];
  three.on('closed', (id, reason) => closed.push(`${id}:${reason}`));
  // Arsenal cai na Stake: melhor casa vira 2.5 => 1/2.5 + 1/3.9 + 1/3.1 = 0.98; com o empate
  // da Cloudbet a 3.0 o melhor empate é 3.3 (Duel) => 1.026, sem arbitragem.
  store.patch('stake:1', { oddsA: 2.0, updatedAt: Date.now() });
  store.patch('cloudbet:5', { oddsDraw: 3.0, updatedAt: Date.now() });
  three.evaluate();
  assert.equal(closed.length, 1);
  assert.match(closed[0], /odds_moved$/);
  for (const e of engines) e.stop();
  three.stop();
});

test('3 vias: lista de pares nova monta os grupos em fatias pela fila; lista igual não reavalia', async () => {
  const store = new OddsStore();
  const q3 = (key: string, book: Quote['book'], a: number, d: number, b: number) => quote({ key, book, teamA: 'Arsenal', teamB: 'Chelsea', oddsA: a, oddsB: b, oddsDraw: d });
  const pair = (l: string, r: string) => ({ id: `${l}|${r}`, leftKey: l, rightKey: r, swapped: false, score: 1 });
  // Dois jogos com o mesmo sure (1/2,9 + 1/3,9 + 1/3,1 < 1); o segundo só entra na lista depois.
  for (const n of [1, 2]) {
    store.upsert(q3(`stake:${n}`, 'stake', 2.9, 3.2, 2.6));
    store.upsert(q3(`duel:${n}`, 'duel', 2.5, 3.3, 3.1));
    store.upsert(q3(`cloudbet:${n}`, 'cloudbet', 2.5, 3.9, 2.7));
  }
  let pairs = [pair('stake:1', 'duel:1'), pair('stake:1', 'cloudbet:1')];
  const three = new ThreeWayEngine(store, () => pairs, engineOpts);
  const inner = three as unknown as { buildInSlices(p: unknown): void; run(...a: unknown[]): void };
  let sliced = 0;
  let runs = 0;
  const build = inner.buildInSlices.bind(three);
  inner.buildInSlices = (p) => {
    sliced++;
    build(p);
  };
  const run = inner.run.bind(three);
  inner.run = (...a) => {
    runs++;
    run(...a);
  };
  const turns = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  };
  three.evaluate();
  assert.equal(three.list().length, 1);
  await turns(3);

  pairs = [...pairs, pair('stake:2', 'duel:2'), pair('stake:2', 'cloudbet:2')];
  // Odd nova pela fila: a avaliação vê a lista nova, monta em fatias e o jogo 2 entra quando acaba.
  store.patch('stake:1', { oddsA: 2.95, updatedAt: Date.now() });
  await turns(5);
  assert.equal(sliced, 1, 'montou pela fila, não na hora');
  assert.deepEqual(three.list().map((o) => o.pairId).sort(), ['cloudbet:1|duel:1|stake:1', 'cloudbet:2|duel:2|stake:2']);

  // Mesmos pares num array novo: monta de novo, nada mudou, e não há avaliação extra.
  pairs = [...pairs];
  runs = 0;
  store.patch('stake:1', { oddsA: 2.9, updatedAt: Date.now() });
  await turns(5);
  assert.equal(sliced, 2);
  assert.equal(runs, 1, 'só a avaliação da odd nova');
  three.stop();
});

test('3 vias: varredura em fatias confirma pelo relógio e fecha odd vencida ou grupo que sumiu', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-11-01T12:00:00Z') });
  const store = new OddsStore();
  const q3 = (key: string, book: Quote['book'], a: number, d: number, b: number) =>
    quote({ key, book, teamA: `Casa ${key.split(':')[1]}`, teamB: 'Fora', oddsA: a, oddsB: b, oddsDraw: d, updatedAt: Date.now() });
  const pair = (l: string, r: string) => ({ id: `${l}|${r}`, leftKey: l, rightKey: r, swapped: false, score: 1 });
  // 300 jogos com sure (1/2,9 + 1/3,9 + 1/3,1 < 1): a varredura passa por todos.
  const N = 300;
  let pairs: ReturnType<typeof pair>[] = [];
  for (let n = 0; n < N; n++) {
    store.upsert(q3(`stake:${n}`, 'stake', 2.9, 3.2, 2.6));
    store.upsert(q3(`duel:${n}`, 'duel', 2.5, 3.3, 3.1));
    store.upsert(q3(`cloudbet:${n}`, 'cloudbet', 2.5, 3.9, 2.7));
    pairs.push(pair(`stake:${n}`, `duel:${n}`), pair(`stake:${n}`, `cloudbet:${n}`));
  }
  const three = new ThreeWayEngine(store, () => pairs, { ...engineOpts, confirmMs: 2_000 });
  const closed: string[] = [];
  three.on('closed', (id, reason) => closed.push(`${id}:${reason}`));
  three.evaluate();
  const threeLeg = () => three.list().filter((o) => o.legs.length === 3);
  assert.equal(threeLeg().length, N);
  assert.ok(threeLeg().every((o) => o.status === 'pending'));
  // Relógio da fatia andando 100 ms por leitura: cada fatia para na primeira olhada (16 grupos).
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 100));
  let steps = 0;
  const inner = three as unknown as { sweepStep(): void };
  const step = inner.sweepStep.bind(three);
  inner.sweepStep = () => {
    steps++;
    step();
  };
  three.start();
  const second = async () => {
    t.mock.timers.tick(1_000);
    for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r));
  };
  try {
    // Sem odd nova nenhuma: só o relógio passa e a varredura confirma todas.
    for (const n of [0, 1, 2]) store.patch(`stake:${n}`, { updatedAt: Date.now() });
    await second();
    await second();
    assert.equal(threeLeg().filter((o) => o.status === 'confirmed').length, N);
    assert.ok(steps >= 2 * (1 + N / 16), `${steps} fatias em 2 varreduras`);

    // Odd que vence só pelo relógio (ttl de 1,5 s, sem odd nova depois): a varredura fecha a do jogo 0.
    store.patch('duel:0', { ttlMs: 1_500, updatedAt: Date.now() });
    // Jogo 1 some da lista de pares: o grupo dele sai e a oportunidade fecha.
    pairs = pairs.filter((p) => !p.leftKey.endsWith(':1'));
    await second();
    await second();
    assert.ok(closed.some((c) => c.startsWith('3w:cloudbet:0|duel:0|stake:0')), closed.join(' '));
    assert.ok(closed.some((c) => c.startsWith('3w:cloudbet:1|duel:1|stake:1')), closed.join(' '));
    assert.equal(threeLeg().length, N - 2);
  } finally {
    three.stop();
  }
});

test('3 vias: nunca duas pernas na mesma casa; lay da Polymarket como cobertura de 2 pernas', async () => {
  const store = new OddsStore();
  const engines = [new ArbitrageEngine(store, engineOpts, 'stake', 'polymarket')];
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  // Stake tem o melhor Arsenal e o melhor empate: só 2 casas, então o 3 vias com 3 pernas não sai
  // (a Stake teria duas pernas).
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.9, oddsB: 2.4, oddsDraw: 4.2 }));
  store.upsert(quote({
    key: 'polymarket:1x2:1', book: 'polymarket', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.5, oddsB: 3.4, oddsDraw: 3.6,
    // "Não Arsenal" a 1,62: Arsenal 2,9 na Stake + Não Arsenal → 1/2,9 + 1/1,62 = 0,962.
    layA: 1.62, layB: 1.3, layDraw: 1.2,
  }));
  await flush();
  three.evaluate();
  const list = three.list();
  assert.equal(list.filter((o) => o.legs.length === 3).length, 0);
  const lay = list.find((o) => o.id.startsWith('lay:'))!;
  assert.ok(lay, 'back na Stake + lay na Polymarket');
  assert.deepEqual(lay.legs.map((l) => `${l.book}:${l.side}:${l.lay ? 'lay' : 'back'}@${l.odds}`), ['stake:A:back@2.9', 'polymarket:A:lay@1.62']);
  assert.equal(lay.legs[1].selection, 'Não — Arsenal');
  assert.ok(Math.abs(lay.margin - (1 / 2.9 + 1 / 1.62)) < 1e-9);
  for (const o of list) assert.equal(new Set(o.legs.map((l) => l.book)).size, o.legs.length);
  for (const e of engines) e.stop();
  three.stop();
});

test('EV no 1X2: probabilidade justa das outras casas sem a margem das 3 seleções', () => {
  const store = new OddsStore();
  const q = [
    quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.0, oddsB: 4.0, oddsDraw: 3.5 }),
    quote({ key: 'duel:9', book: 'duel', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.0, oddsB: 4.0, oddsDraw: 3.5 }),
    // Cloudbet paga bem mais pelo empate.
    quote({ key: 'cloudbet:5', book: 'cloudbet', teamA: 'Chelsea', teamB: 'Arsenal', oddsA: 4.0, oddsB: 2.0, oddsDraw: 4.6 }),
  ];
  for (const x of q) store.upsert(x);
  const pairs = [
    { id: 'a', leftKey: 'stake:1', rightKey: 'duel:9', swapped: false, score: 1 },
    { id: 'b', leftKey: 'stake:1', rightKey: 'cloudbet:5', swapped: true, score: 1 },
  ];
  const scanner = new ValueScanner(store, () => pairs, { minEvPct: 2, warnEvPct: 30, maxOverroundPct: 12, commissionPct: {} });
  let emitted: ValueBet[] = [];
  scanner.on('changed', (items) => (emitted = items));
  scanner.scan();

  const draw = emitted.find((b) => b.selection === 'Empate');
  assert.ok(draw, 'EV no empate');
  assert.equal(draw.bestBook, 'cloudbet');
  assert.equal(draw.books[0].side, 'D');
  const sum = 1 / 2 + 1 / 4 + 1 / 3.5;
  assert.ok(Math.abs(draw.fairProb - 1 / 3.5 / sum) < 1e-9);
  assert.ok(Math.abs(draw.evPct - (4.6 * (1 / 3.5 / sum) - 1) * 100) < 1e-9);
  // Nenhuma seleção de 2 vias sai de um 1X2.
  assert.ok(emitted.every((b) => /#(A|B|D)$/.test(b.id)));
});

test('rematch com milhares de jogos de futebol usa a janela de horário', () => {
  const base = Date.parse('2026-11-01T00:00:00Z');
  const mk = (book: 'stake' | 'duel', i: number, swap: boolean): Quote =>
    quote({
      key: `${book}:${i}`,
      book,
      teamA: swap ? `Club ${i} B` : `FC Team ${i} A`,
      teamB: swap ? `Team ${i} A` : `Club ${i} B FC`,
      // 5 mil jogos ao longo de ~7 dias
      startTime: base + i * 120_000,
    });
  const left = Array.from({ length: 5000 }, (_, i) => mk('stake', i, false));
  const right = Array.from({ length: 5000 }, (_, i) => mk('duel', i, true));
  const t = performance.now();
  const pairs = matchQuotes(left, right, { threshold: 0.78, maxStartDiffMs: 6 * 3600_000 });
  const ms = performance.now() - t;
  assert.ok(pairs.length >= 4900, `pares: ${pairs.length}`);
  assert.ok(pairs.filter((p) => p.leftKey.split(':')[1] === p.rightKey.split(':')[1]).length >= 4900);
  assert.ok(derivedPairs(pairs, left, right).length === 0);
  console.log(`matchQuotes 5000x5000 futebol: ${ms.toFixed(0)}ms`);
});

test('ttlMs do quote substitui a TTL da casa (pré-jogo buscado com menos frequência)', () => {
  const store = new OddsStore();
  store.setTtl('cloudbet', 20_000);
  const base = {
    eventKey: 'cloudbet:1', market: { type: 'winner' as const }, book: 'cloudbet' as const, marketId: '1',
    game: 'basketball' as const, eventName: 'A vs B', teamA: 'A', teamB: 'B', oddsA: 1.9, oddsB: 1.9, url: '',
  };
  const now = Date.now();
  const live: Quote = { ...base, key: 'cloudbet:1', updatedAt: now - 60_000 };
  const prematch: Quote = { ...base, key: 'cloudbet:2', eventKey: 'cloudbet:2', updatedAt: now - 60_000, ttlMs: 130_000 };
  assert.equal(store.isFresh(live, now), false, 'sem ttlMs vale a TTL da casa (20s)');
  assert.equal(store.isFresh(prematch, now), true, 'com ttlMs o pré-jogo de 60s ainda vale');
  assert.equal(store.isFresh({ ...prematch, updatedAt: now - 140_000 }, now), false);
});

test('lay da Golazo: "Não" do 1X2 cobre o back de outra casa, com o limite do livro e aviso com o nome da casa', async () => {
  const store = new OddsStore();
  const engines = [new ArbitrageEngine(store, engineOpts, 'stake', 'golazo')];
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Como', teamB: 'Real Betis', oddsA: 2.75, oddsB: 2.6, oddsDraw: 3.5 }));
  // A Golazo lista o Betis primeiro: o "Não Como" é o layB dela.
  store.upsert(quote({
    key: 'golazo:g1', book: 'golazo', teamA: 'Real Betis', teamB: 'Como', oddsA: 2.68, oddsB: 2.59, oddsDraw: 3.92,
    layA: 1.568, layB: 1.65, layDraw: 1.327, maxStakeLayB: 120,
  }));
  await flush();
  three.evaluate();
  const lay = three.list().find((o) => o.id.startsWith('lay:'))!;
  assert.ok(lay, 'back Como na Stake + Não Como na Golazo');
  assert.deepEqual(lay.legs.map((l) => `${l.book}:${l.side}:${l.lay ? 'lay' : 'back'}@${l.odds}`), ['stake:A:back@2.75', 'golazo:B:lay@1.65']);
  assert.equal(lay.legs[1].selection, 'Não — Como');
  assert.equal(lay.legs[1].maxStake, 120);
  assert.ok(Math.abs(lay.margin - (1 / 2.75 + 1 / 1.65)) < 1e-9);
  assert.ok(lay.warnings.some((w) => w.startsWith('Lay na Golazo:')));
  for (const e of engines) e.stop();
  three.stop();
});

test('3 vias: com lay lucrativo, sugere o lay e não a perna do empate', async () => {
  const store = new OddsStore();
  const engines = [
    new ArbitrageEngine(store, engineOpts, 'stake', 'golazo'),
    new ArbitrageEngine(store, engineOpts, 'stake', 'cloudbet'),
    new ArbitrageEngine(store, engineOpts, 'cloudbet', 'golazo'),
  ];
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.9, oddsB: 2.4, oddsDraw: 4.2 }));
  store.upsert(quote({ key: 'cloudbet:1', book: 'cloudbet', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.5, oddsB: 3.6, oddsDraw: 3.0 }));
  // 3 vias daria 1/2,9 + 1/3,9 + 1/3,6 = 0,879, mas o lay (1/2,9 + 1/1,62 = 0,962) tem prioridade.
  store.upsert(quote({
    key: 'golazo:1', book: 'golazo', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.5, oddsB: 3.4, oddsDraw: 3.9,
    layA: 1.62, layB: 1.3, layDraw: 1.2,
  }));
  await flush();
  three.evaluate();
  const list = three.list();
  assert.equal(list.filter((o) => o.legs.length === 3).length, 0, 'sem 3 vias com empate');
  assert.ok(list.every((o) => !o.legs.some((l) => l.side === 'D' && !l.lay)), 'nenhuma perna no empate');
  const lay = list.find((o) => o.id.startsWith('lay:'))!;
  assert.deepEqual(lay.legs.map((l) => `${l.book}:${l.side}:${l.lay ? 'lay' : 'back'}@${l.odds}`), ['stake:A:back@2.9', 'golazo:A:lay@1.62']);

  // Sem lay lucrativo, o 3 vias volta.
  store.upsert(quote({ key: 'golazo:1', book: 'golazo', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.5, oddsB: 3.4, oddsDraw: 3.9, layA: 1.4, layB: 1.3, layDraw: 1.2 }));
  await flush();
  three.evaluate();
  assert.equal(three.list().filter((o) => o.legs.length === 3).length, 1);
  for (const e of engines) e.stop();
  three.stop();
});

test('3 vias: casa fixa gera a melhor operação que usa a casa fora da melhor combinação', async () => {
  const store = new OddsStore();
  const books = ['stake', 'duel', 'cloudbet', 'thunderpick'] as const;
  const engines = books.flatMap((a, i) => books.slice(i + 1).map((b) => new ArbitrageEngine(store, engineOpts, a, b)));
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.9, oddsB: 2.6, oddsDraw: 3.2 }));
  store.upsert(quote({ key: 'duel:9', book: 'duel', teamA: 'Chelsea', teamB: 'Arsenal FC', oddsA: 3.1, oddsB: 2.5, oddsDraw: 3.3 }));
  store.upsert(quote({ key: 'cloudbet:5', book: 'cloudbet', teamA: 'Arsenal', teamB: 'Chelsea FC', oddsA: 2.5, oddsB: 2.7, oddsDraw: 3.9 }));
  // Thunderpick nunca tem a melhor odd, mas cobre com lucro no lugar da Stake.
  store.upsert(quote({ key: 'thunderpick:3', book: 'thunderpick', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.8, oddsB: 2.4, oddsDraw: 3.1 }));
  await flush();
  three.evaluate();
  // Sem painel com casa fixa, nenhuma variante é montada.
  assert.equal(three.list().filter((o) => o.pinnedBook).length, 0);
  three.setPinnedBooks(books);
  three.evaluate();
  const list = three.list();
  const best = list.find((o) => !o.pinnedBook)!;
  assert.deepEqual(best.legs.map((l) => l.book), ['stake', 'cloudbet', 'duel']);
  const pinned = list.filter((o) => o.pinnedBook);
  assert.deepEqual(pinned.map((o) => o.pinnedBook), ['thunderpick'], 'só a casa fora da melhor ganha variante');
  assert.deepEqual(pinned[0].legs.map((l) => `${l.book}@${l.odds}`), ['thunderpick@2.8', 'cloudbet@3.9', 'duel@3.1']);
  assert.ok(pinned[0].profitPct > 0 && pinned[0].profitPct < best.profitPct);
  for (const e of engines) e.stop();
  three.stop();
});

test('3 vias: dupla chance de outra casa cobre o back como lay, com o rótulo da dupla chance', async () => {
  const store = new OddsStore();
  const engines = [new ArbitrageEngine(store, engineOpts, 'stake', 'spartans')];
  const three = new ThreeWayEngine(store, () => engines.flatMap((e) => e.matchedPairs()), engineOpts);
  store.upsert(quote({ key: 'stake:1', book: 'stake', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.9, oddsB: 2.4, oddsDraw: 3.2 }));
  // Spartans: "Empate ou Chelsea" a 1,62 => Arsenal 2,9 na Stake + X2 => 1/2,9 + 1/1,62 = 0,962
  store.upsert(quote({
    key: 'spartans:7', book: 'spartans', teamA: 'Arsenal', teamB: 'Chelsea', oddsA: 2.5, oddsB: 2.6, oddsDraw: 3.1,
    layA: 1.62, layB: 1.3, layDraw: 1.25, layIsDoubleChance: true,
  }));
  await flush();
  three.evaluate();
  const lay = three.list().find((o) => o.id.startsWith('lay:') && !o.pinnedBook)!;
  assert.ok(lay, 'back na Stake + dupla chance na Spartans');
  assert.deepEqual(lay.legs.map((l) => `${l.book}:${l.selection}@${l.odds}`), ['stake:Arsenal@2.9', 'spartans:Empate ou Chelsea@1.62']);
  assert.equal(lay.legs[1].doubleChance, true);
  assert.ok(lay.profitPct > 3);
  for (const e of engines) e.stop();
  three.stop();
});
