import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { buildGroups, groupSteps, ValueScanner, type EventGroup } from '../src/engine/ValueScanner.js';
import type { MatchPair } from '../src/matching/matcher.js';
import type { BookId, Quote, ValueBet } from '../src/types.js';

const quote = (book: BookId, teamA: string, teamB: string, oddsA: number, oddsB: number): Quote => ({
  key: `${book}:1`,
  eventKey: `${book}:1`,
  market: { type: 'winner' },
  book,
  marketId: '1',
  game: 'cs2',
  eventName: `${teamA} vs ${teamB}`,
  teamA,
  teamB,
  startTime: Date.now() + 3600_000,
  oddsA,
  oddsB,
  url: `https://${book}.test/1`,
  updatedAt: Date.now(),
});

const pair = (l: string, r: string, swapped = false): MatchPair => ({ id: `${l}|${r}`, leftKey: l, rightKey: r, swapped, score: 1 });
const bookOf = (k: string) => k.split(':')[0] as BookId;

test('buildGroups orienta os times de todas as casas para o mesmo lado', () => {
  const groups = buildGroups(
    [pair('polymarket:1', 'thunderpick:1', true), pair('polymarket:1', 'duel:1'), pair('thunderpick:1', 'duel:1', true)],
    bookOf,
  );
  assert.equal(groups.length, 1);
  const flips = Object.fromEntries(groups[0].members.map((m) => [m.key, m.flip]));
  assert.deepEqual(flips, { 'duel:1': false, 'polymarket:1': false, 'thunderpick:1': true });
});

test('buildGroups descarta orientação contraditória e casa repetida', () => {
  assert.equal(buildGroups([pair('polymarket:1', 'thunderpick:1'), pair('polymarket:1', 'duel:1'), pair('thunderpick:1', 'duel:1', true)], bookOf).length, 0);
  assert.equal(buildGroups([pair('polymarket:1', 'duel:1'), pair('polymarket:1', 'duel:2')], bookOf).length, 0);
});

test('scanner aponta a odd acima do consenso das outras casas', () => {
  const store = new OddsStore();
  // Consenso ~50/50; Duel paga 2.30 em NAVI (lado A) e a Thunderpick tem os times invertidos.
  store.upsert(quote('polymarket', 'NAVI', 'FaZe', 2.0, 2.0));
  store.upsert(quote('thunderpick', 'FaZe', 'NAVI', 1.9, 1.9));
  store.upsert(quote('duel', 'NAVI', 'FaZe', 2.3, 1.6));
  const pairs = [pair('polymarket:1', 'thunderpick:1', true), pair('polymarket:1', 'duel:1'), pair('thunderpick:1', 'duel:1', true)];
  const scanner = new ValueScanner(store, () => pairs, { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} });
  let emitted: ValueBet[] = [];
  scanner.on('changed', (items) => (emitted = items));
  scanner.scan();

  // A discordância da Duel também deixa FaZe @ 2.0 na Polymarket acima do consenso (EV menor).
  assert.deepEqual(emitted.map((b) => `${b.selection}@${b.bestBook}`), ['NAVI@duel', 'FaZe@polymarket']);
  const bet = emitted[0];
  assert.equal(bet.selection, 'NAVI');
  assert.equal(bet.bestBook, 'duel');
  assert.ok(Math.abs(bet.fairProb - 0.5) < 1e-9);
  assert.ok(Math.abs(bet.evPct - 15) < 1e-9, `EV ${bet.evPct}`);
  assert.ok(Math.abs(bet.disparityPct - (2.3 / 1.9 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(bet.oddsDiff - 0.4) < 1e-9);
  assert.deepEqual(bet.books.map((b) => b.book), ['duel', 'polymarket', 'thunderpick']);
  assert.equal(bet.books[0].openingOdds, 2.3);

  // A odd cai: o EV some e a abertura continua registrada.
  store.upsert(quote('duel', 'NAVI', 'FaZe', 1.95, 1.95));
  scanner.scan();
  assert.equal(emitted.length, 0);
});

test('livro com spread largo não entra no consenso', () => {
  const store = new OddsStore();
  // Polymarket fina: asks de 0.92 e 0.87 (margem de 79%) não dizem nada sobre a probabilidade real.
  store.upsert(quote('polymarket', 'Team Rey', 'RRQ Tora', 1.087, 1.149));
  store.upsert(quote('duel', 'Team Rey', 'RRQ Tora', 1.16, 4.0));
  const pairs = [pair('polymarket:1', 'duel:1')];
  const scanner = new ValueScanner(store, () => pairs, { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} });
  let emitted: ValueBet[] = [];
  scanner.on('changed', (items) => (emitted = items));
  scanner.scan();
  assert.deepEqual(emitted, []);
});

test('EV exige o mínimo de casas no consenso (padrão 2)', () => {
  const store = new OddsStore();
  store.upsert(quote('polymarket', 'NAVI', 'FaZe', 2.0, 2.0));
  store.upsert(quote('duel', 'NAVI', 'FaZe', 2.3, 1.6));
  const pairs = [pair('polymarket:1', 'duel:1')];
  const opts = { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} };

  // Só uma outra casa para a odd justa: sem EV por padrão.
  const strict = new ValueScanner(store, () => pairs, opts);
  strict.scan();
  assert.equal(strict.list().length, 0);

  const loose = new ValueScanner(store, () => pairs, { ...opts, minConsensusBooks: 1 });
  loose.scan();
  const bet = loose.list().find((b) => b.bestBook === 'duel');
  assert.ok(bet, 'com 1 casa de consenso o EV aparece');
  assert.ok(bet.warnings.some((w) => w.includes('única casa')));
});

test('EV avisa odd congelada ao vivo quando as outras casas se mexeram', () => {
  const store = new OddsStore();
  const now = Date.now();
  const live = (q: Quote, changedAt: number): Quote => ({ ...q, startTime: now - 600_000, changedAt, updatedAt: now });
  store.upsert(live(quote('polymarket', 'NAVI', 'FaZe', 2.0, 2.0), now - 2_000));
  store.upsert(live(quote('thunderpick', 'NAVI', 'FaZe', 1.95, 1.95), now - 3_000));
  store.upsert(live(quote('duel', 'NAVI', 'FaZe', 2.3, 1.6), now - 60_000));
  // OddsStore recalcula changedAt no upsert; força o cenário de preço parado.
  store.get('duel:1')!.changedAt = now - 60_000;
  store.get('polymarket:1')!.changedAt = now - 2_000;
  store.get('thunderpick:1')!.changedAt = now - 3_000;
  const pairs = [pair('polymarket:1', 'duel:1'), pair('thunderpick:1', 'duel:1'), pair('polymarket:1', 'thunderpick:1')];
  const scanner = new ValueScanner(store, () => pairs, { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} });
  scanner.scan(now);
  const bet = scanner.list().find((b) => b.bestBook === 'duel');
  assert.ok(bet, 'EV continua aparecendo (só é sinalizado)');
  assert.ok(bet.books[0].frozenMs! >= 60_000);
  assert.ok(bet.warnings.some((w) => w.includes('congelada')));

  // Pré-jogo parado é normal: sem aviso.
  for (const k of ['polymarket:1', 'thunderpick:1', 'duel:1']) store.get(k)!.startTime = now + 3600_000;
  scanner.scan(now);
  const pre = scanner.list().find((b) => b.bestBook === 'duel')!;
  assert.equal(pre.books[0].frozenMs, undefined);
  assert.ok(!pre.warnings.some((w) => w.includes('congelada')));
});

test('EV varre a cada 1s com a aba aberta e a cada idleScanMs sem ninguém olhando', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  let watched = false;
  const scanner = new ValueScanner(new OddsStore(), () => [], {
    minEvPct: 2,
    warnEvPct: 20,
    maxOverroundPct: 12,
    commissionPct: {},
    watched: () => watched,
    idleScanMs: 3_000,
  });
  // Cada varredura (direta ou em fatias) passa uma vez por `begin`.
  let scans = 0;
  const s = scanner as unknown as { begin(pass: unknown): void };
  const begin = s.begin.bind(scanner);
  s.begin = (pass) => {
    scans++;
    begin(pass);
  };
  // As fatias andam pela fila (setImmediate de verdade): deixa a fila esvaziar a cada segundo.
  // tick(ms) de uma vez põe o relógio no fim antes de disparar as voltas: avança 1s por vez.
  const seconds = async (n: number) => {
    for (let i = 0; i < n; i++) {
      t.mock.timers.tick(1_000);
      for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
    }
  };
  scanner.start();
  try {
    await seconds(9);
    assert.equal(scans, 3, 'sem ninguém: uma varredura a cada 3s');
    watched = true;
    scans = 0;
    await seconds(5);
    assert.equal(scans, 5, 'com a aba aberta: toda volta do timer');
  } finally {
    scanner.stop();
  }
});

test('EV em fatias dá a mesma lista da varredura de uma vez', async () => {
  // 1.500 jogos em 3 casas; um terço com a Duel acima do consenso. Cada fatia de teste para a
  // cada 128 grupos (ms = 0), então a varredura retoma do meio umas 12 vezes.
  const store = new OddsStore();
  const pairs: MatchPair[] = [];
  const base = Date.now() + 3600_000;
  for (let i = 0; i < 1_500; i++) {
    const q = (book: BookId, a: number, b: number): Quote => ({ ...quote(book, `T${i}a`, `T${i}b`, a, b), key: `${book}:${i}`, eventKey: `${book}:${i}`, startTime: base + i });
    store.upsert(q('polymarket', 2.0, 2.0));
    store.upsert(q('thunderpick', 1.95 + (i % 7) * 0.01, 1.95));
    store.upsert(q('duel', i % 3 === 0 ? 2.3 + (i % 5) * 0.02 : 1.96, 1.9));
    pairs.push(pair(`polymarket:${i}`, `thunderpick:${i}`), pair(`polymarket:${i}`, `duel:${i}`), pair(`thunderpick:${i}`, `duel:${i}`));
  }
  const opts = { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} };
  const now = Date.now();
  const whole = new ValueScanner(store, () => pairs, opts);
  whole.scan(now);
  const sliced = new ValueScanner(store, () => pairs, opts);
  type Inner = { newPass(now: number): object; begin(p: object): void; scanGroups(p: object, ms: number): boolean; finish(p: object): void };
  const inner = sliced as unknown as Inner;
  const pass = inner.newPass(now);
  inner.begin(pass);
  let slices = 1;
  while (!inner.scanGroups(pass, 0)) slices++;
  inner.finish(pass);
  assert.ok(slices >= 10, `${slices} fatias`);
  assert.ok(whole.list().length >= 400, `${whole.list().length} apostas`);
  assert.deepEqual(sliced.list(), whole.list());

  // A varredura direta cancela a que está em fatias (a lista não volta para a de antes).
  let changed = 0;
  sliced.on('changed', () => changed++);
  sliced.start();
  (sliced as unknown as { scanInSlices(now: number): void }).scanInSlices(now);
  store.upsert({ ...store.get('duel:0')!, oddsA: 1.96 });
  sliced.scan(now);
  for (let k = 0; k < 20; k++) await new Promise((r) => setImmediate(r));
  sliced.stop();
  assert.equal(changed, 1, 'só a varredura direta emitiu');
  const after = new ValueScanner(store, () => pairs, opts);
  after.scan(now);
  assert.ok(after.list().length < whole.list().length);
  assert.deepEqual(sliced.list().map((b) => b.id), after.list().map((b) => b.id));
});

/** A montagem de antes (de uma vez, com Set e membros para todo grupo), para comparar. */
function oldBuildGroups(pairs: readonly MatchPair[], bookOf: (key: string) => BookId | undefined): EventGroup[] {
  // Chaves por índice e arestas na ordem dos pares (a ordem da busca define a ordem dos membros).
  const index = new Map<string, number>();
  const keys: string[] = [];
  const idOf = (k: string): number => {
    let i = index.get(k);
    if (i === undefined) {
      i = keys.length;
      index.set(k, i);
      keys.push(k);
    }
    return i;
  };
  const adj: number[][] = [];
  const swappedOf: boolean[][] = [];
  const link = (a: number, b: number, swapped: boolean) => {
    (adj[a] ??= []).push(b);
    (swappedOf[a] ??= []).push(swapped);
  };
  // Componentes por union-find: o grupo começa pela menor chave, como no laço pelas chaves em
  // ordem de antes, mas ordenando só um nome por grupo (milhares) em vez de todas as chaves.
  const parent: number[] = [];
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (const p of pairs) {
    const a = idOf(p.leftKey);
    const b = idOf(p.rightKey);
    if (parent[a] === undefined) parent[a] = a;
    if (parent[b] === undefined) parent[b] = b;
    link(a, b, p.swapped);
    link(b, a, p.swapped);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }
  const minOf = new Map<number, number>();
  for (let i = 0; i < keys.length; i++) {
    const r = find(i);
    const m = minOf.get(r);
    if (m === undefined || keys[i] < keys[m]) minOf.set(r, i);
  }
  const starts = [...minOf.values()].sort((x, y) => (keys[x] < keys[y] ? -1 : keys[x] > keys[y] ? 1 : 0));

  // Busca em largura a partir da menor chave: a orientação (`flip`) é relativa a ela.
  const flipOf = new Int8Array(keys.length).fill(-1);
  const groups: EventGroup[] = [];
  for (const start of starts) {
    flipOf[start] = 0;
    const order = [start];
    let consistent = true;
    for (let head = 0; head < order.length; head++) {
      const k = order[head];
      const to = adj[k];
      const sw = swappedOf[k];
      for (let e = 0; e < to.length; e++) {
        const expected = (flipOf[k] === 1) !== sw[e] ? 1 : 0;
        const known = flipOf[to[e]];
        if (known === -1) {
          flipOf[to[e]] = expected;
          order.push(to[e]);
        } else if (known !== expected) consistent = false;
      }
    }
    if (!consistent) continue;
    const members = order.map((i) => ({ key: keys[i], flip: flipOf[i] === 1 }));
    const books = members.map((m) => bookOf(m.key));
    if (new Set(books).size !== books.length || books.includes(undefined)) continue;
    groups.push({ id: members.map((m) => m.key).sort().join('|'), members });
  }
  return groups;
}

/** Pares aleatórios: casas repetidas no grupo, orientação contraditória e chave fora da loja. */
function randomPairs(seed: number, n: number): { pairs: MatchPair[]; bookOf: (k: string) => BookId | undefined } {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const books: BookId[] = ['polymarket', 'thunderpick', 'duel', 'stake', 'apexium'];
  const key = () => `${books[Math.floor(rnd() * books.length)]}:${Math.floor(rnd() * n * 0.6)}`;
  const pairs: MatchPair[] = [];
  for (let i = 0; i < n; i++) {
    const l = key();
    const r = key();
    if (l !== r) pairs.push(pair(l, r, rnd() < 0.3));
  }
  // ~3% das chaves saíram da loja: o grupo delas é descartado.
  return { pairs, bookOf: (k) => (Number(k.split(':')[1]) % 33 === 7 ? undefined : bookOf(k)) };
}

test('buildGroups dá os mesmos grupos da montagem de antes', () => {
  for (const seed of [1, 7, 42, 99]) {
    const { pairs, bookOf: of } = randomPairs(seed, 3_000);
    const groups = buildGroups(pairs, of);
    assert.ok(groups.length > 100, `${groups.length} grupos`);
    assert.deepEqual(groups, oldBuildGroups(pairs, of));
  }
});

test('groupSteps devolve a vez no meio e termina com os mesmos grupos', () => {
  const { pairs, bookOf: of } = randomPairs(5, 6_000);
  const steps = groupSteps(pairs, of);
  let yields = 0;
  let r = steps.next();
  while (!r.done) {
    yields++;
    r = steps.next();
  }
  assert.ok(yields >= 10, `${yields} pausas`);
  assert.deepEqual(r.value, oldBuildGroups(pairs, of));
});

test('EV: grupos de pares novos montados em fatias; a montagem começada vai até o fim', () => {
  const store = new OddsStore();
  const first = randomPairs(3, 6_000);
  const second = randomPairs(4, 6_000);
  // As chaves precisam estar na loja para o grupo valer: `bookOf` da montagem lê a loja.
  for (const p of [...first.pairs, ...second.pairs]) {
    for (const k of [p.leftKey, p.rightKey]) if (!store.get(k)) store.upsert({ ...quote(bookOf(k), 'A', 'B', 2, 2), key: k, eventKey: k });
  }
  let pairs = first.pairs;
  const scanner = new ValueScanner(store, () => pairs, { minEvPct: 2, warnEvPct: 20, maxOverroundPct: 12, commissionPct: {} });
  const inner = scanner as unknown as { groupsUntil(until: number): unknown[] | undefined };
  // until = 0: cada chamada anda um passo só.
  assert.equal(inner.groupsUntil(0), undefined);
  pairs = second.pairs; // lista nova no meio: a montagem da primeira continua
  let calls = 1;
  let got = inner.groupsUntil(0);
  while (!got) {
    calls++;
    got = inner.groupsUntil(0);
  }
  assert.ok(calls >= 5, `${calls} chamadas`);
  assert.deepEqual(got, buildGroups(first.pairs, (k) => store.get(k)?.book));
  // A próxima chamada vê a lista nova e começa a montagem dela.
  assert.equal(inner.groupsUntil(0), undefined);
  const next = inner.groupsUntil(Infinity);
  assert.deepEqual(next, buildGroups(second.pairs, (k) => store.get(k)?.book));
  // Em dia: devolve os mesmos grupos sem montar de novo.
  assert.equal(inner.groupsUntil(0), next);
});
