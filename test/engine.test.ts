import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { ArbitrageEngine } from '../src/engine/ArbitrageEngine.js';
import { acceptPct, applyCommission, arbMargin, episodeStart, polymarketTakerOdds, profitPct, splitStakes, stakeMoved } from '../src/engine/math.js';
import type { Opportunity, Quote } from '../src/types.js';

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
