import assert from 'node:assert/strict';
import { test } from 'node:test';
import { americanToDecimal, golazoGame, golazoMarkets, type GolazoGame } from '../src/sources/golazo.js';

const o = (odds: number, sumUntaken: number) => ({ odds, sumUntaken });

test('odd americana -> decimal', () => {
  assert.equal(americanToDecimal(141), 2.41);
  assert.equal(americanToDecimal(-152.5), 1.656);
  assert.equal(americanToDecimal(-100), 2);
  assert.equal(americanToDecimal(50), null);
});

test('modalidade pela liga', () => {
  assert.equal(golazoGame('fighting', 'BOXING'), 'boxing');
  assert.equal(golazoGame('fighting', 'UFCMMA'), 'mma');
  assert.equal(golazoGame('esports', 'CS2'), 'cs2');
  assert.equal(golazoGame('esports', 'LOL'), 'lol');
  assert.equal(golazoGame('esports', 'DOTA2'), 'dota2');
  assert.equal(golazoGame('esports', 'VALORANT'), 'valorant');
  assert.equal(golazoGame('esports', 'FIFA'), null);
  assert.equal(golazoGame('football', 'NFL'), 'american_football');
  assert.equal(golazoGame('hockey', 'NHL'), null);
});

const base = (extra: Partial<GolazoGame>): GolazoGame => ({
  id: 'g1', eventName: 'A VS B', league: 'X', sport: 'soccer', start: '2026-12-12T15:00:00.000Z',
  participants: [{ id: 'p1', homeAway: 'away', displayName: 'Brentford' }, { id: 'p2', homeAway: 'home', displayName: 'Fulham' }],
  ...extra,
});

test('futebol: 1X2 pelos *Yes, liquidez somada na melhor odd, handicap e total só x.5', () => {
  const g = base({
    homeMoneylines1x2: { homeYes: [o(205, 173), o(205, 27), o(199, 23)] },
    awayMoneylines1x2: { awayYes: [o(141, 217), o(138.5, 30)] },
    draw1x2: { drawYes: [o(252, 217)] },
    homeSpreads: { '0.25': [o(-117, 448)], '-0.5': [o(110, 100)] },
    awaySpreads: { '-0.25': [o(105, 404)], '0.5': [o(-120, 80)] },
    over: { '2.5': [o(-124, 520)], '2.75': [o(100, 10)] },
    under: { '2.5': [o(110, 266)] },
  });
  const m = golazoMarkets(g, 'soccer');
  const win = m.find((x) => x.spec.type === 'winner')!;
  assert.deepEqual(win.a, { odds: 3.05, max: 200 });
  assert.deepEqual(win.b, { odds: 2.41, max: 217 });
  assert.deepEqual(win.draw, { odds: 3.52, max: 217 });
  const hcp = m.filter((x) => x.spec.type === 'handicap');
  assert.equal(hcp.length, 1);
  assert.equal(hcp[0].spec.line, -0.5);
  assert.equal(hcp[0].a!.odds, 2.1);
  assert.equal(hcp[0].b!.odds, 1.833);
  const tot = m.filter((x) => x.spec.type === 'total');
  assert.equal(tot.length, 1);
  assert.equal(tot[0].a!.odds, 1.806);
  assert.equal(tot[0].b!.odds, 2.1);
});

test('luta: vencedor de 2 vias pelas moneylines', () => {
  const g = base({ sport: 'fighting', homeMoneylines: [o(-147.5, 438)], awayMoneylines: [o(140.5, 304)] });
  const [win] = golazoMarkets(g, 'boxing');
  assert.equal(win.draw, undefined);
  assert.equal(win.a!.odds, 1.678);
  assert.equal(win.b!.odds, 2.405);
});

test('futebol: lay do 1X2 pelos *No (melhor odd e liquidez nela)', () => {
  const g = base({
    homeMoneylines1x2: { homeYes: [o(159, 60)], homeNo: [o(-164.5, 1974), o(-170, 50)] },
    awayMoneylines1x2: { awayYes: [o(168, 58)], awayNo: [o(-176, 99)] },
    draw1x2: { drawYes: [o(292, 183)], drawNo: [o(-306, 50)] },
  });
  const win = golazoMarkets(g, 'soccer').find((x) => x.spec.type === 'winner')!;
  assert.deepEqual(win.layA, { odds: 1.608, max: 1974 });
  assert.deepEqual(win.layB, { odds: 1.568, max: 99 });
  assert.deepEqual(win.layDraw, { odds: 1.327, max: 50 });
});
