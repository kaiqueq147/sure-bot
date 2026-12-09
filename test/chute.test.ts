import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chuteBoosted, chuteGame, chuteMarkets, parseChuteBoosts, selectionKey, type ChuteMatch } from '../src/sources/chute.js';

const SITE = 'https://br-chutedasorte.com';
const NOW = Date.parse('2026-12-09T12:00:00Z');

const sel = (name: string, price: number | null, market: string, outcome: string, line: number | null = null) => ({
  name,
  price,
  line,
  canonical: { market, outcome, line },
});

const soccer = (extra: Partial<ChuteMatch> = {}): ChuteMatch => ({
  id: 75099,
  sport: 'soccer',
  start: '2026-12-09T20:00:00.000Z',
  status: 'scheduled',
  country: 'Europa',
  competition: 'Liga dos Campeões da UEFA',
  teams: { home: { name: 'Liverpool' }, away: { name: 'Porto' } },
  odds: {
    main: [
      { name: 'Resultado Final', type: 'MatchResult', selections: [sel('Liverpool', 1.5, '1x2', 'home'), sel('Empate', 4.5, '1x2', 'draw'), sel('Porto', 6.25, '1x2', 'away')] },
      { name: 'Resultado final (Pagamento antecipado)', type: null, selections: [sel('Liverpool', 1.45, '1x2_ep', 'home'), sel('Empate', 4.5, '1x2_ep', 'draw'), sel('Porto', 6, '1x2_ep', 'away')] },
      { name: 'Total de gols no jogo', type: 'OverUnder', selections: [sel('Mais de', 1.8, 'total_goals', 'over', 2.5), sel('Menos de', 2, 'total_goals', 'under', 2.5)] },
      { name: 'Total de gols no jogo', type: 'OverUnder', selections: [sel('Mais de', 1.7, 'total_goals', 'over', 2), sel('Menos de', 2.1, 'total_goals', 'under', 2)] },
      { name: 'Ambos marcam', type: 'BothTeamsToScore', selections: [sel('Sim', 1.9, 'btts', 'yes'), sel('Não', 1.85, 'btts', 'no')] },
    ],
  },
  ...extra,
});

test('chute: modalidades usadas', () => {
  assert.equal(chuteGame('soccer'), 'soccer');
  assert.equal(chuteGame('mma'), 'mma');
  assert.equal(chuteGame('ice_hockey'), null);
  assert.equal(chuteGame('handball'), null);
});

test('chute: futebol vira 1X2, total x.5 e ambas marcam (sem o 1X2 de pagamento antecipado)', () => {
  const m = chuteMarkets(soccer(), 'soccer');
  assert.deepEqual(m.find((x) => x.spec.type === 'winner'), { spec: { type: 'winner' }, a: 1.5, b: 6.25, draw: 4.5 });
  const tot = m.filter((x) => x.spec.type === 'total');
  assert.equal(tot.length, 1);
  assert.deepEqual(tot[0], { spec: { type: 'total', line: 2.5 }, a: 1.8, b: 2 });
  assert.deepEqual(m.find((x) => x.spec.type === 'btts'), { spec: { type: 'btts' }, a: 1.9, b: 1.85 });
  assert.equal(m.length, 3);
});

test('chute: 2 vias com handicap pela linha da casa; total de rounds do MMA fica de fora', () => {
  const tennis: ChuteMatch = {
    ...soccer(),
    sport: 'tennis',
    odds: {
      main: [
        { name: 'Vencedor do jogo', selections: [sel('A', 1.38, 'winner', 'home'), sel('B', 2.76, 'winner', 'away')] },
        { name: 'Handicap de games', selections: [sel('A', 1.82, 'handicap', 'home', -3.5), sel('B', 1.86, 'handicap', 'away', 3.5)] },
        { name: 'Handicap de games', selections: [sel('A', 1.9, 'handicap', 'home', -4), sel('B', 1.8, 'handicap', 'away', 4)] },
        { name: 'Total de Games', selections: [sel('Mais de', 1.9, 'total_points', 'over', 21.5), sel('Menos de', null, 'total_points', 'under', 21.5)] },
      ],
    },
  };
  const m = chuteMarkets(tennis, 'tennis');
  assert.deepEqual(m.find((x) => x.spec.type === 'winner'), { spec: { type: 'winner' }, a: 1.38, b: 2.76 });
  assert.deepEqual(m.filter((x) => x.spec.type === 'handicap'), [{ spec: { type: 'handicap', line: -3.5 }, a: 1.82, b: 1.86 }]);
  // Odd sem preço (suspensa) vira null.
  assert.deepEqual(m.find((x) => x.spec.type === 'total'), { spec: { type: 'total', line: 21.5 }, a: 1.9, b: null });
  const mma = chuteMarkets({ ...tennis, sport: 'mma' }, 'mma');
  assert.equal(mma.some((x) => x.spec.type === 'total'), false);
});

test('chute: odd da Super Odd como o site calcula', () => {
  assert.equal(chuteBoosted(1.5, { percent: 25 }), 1.88);
  assert.equal(chuteBoosted(2, { fixedPrice: 2.5 }), 2.5);
  assert.equal(chuteBoosted(3, { fixedPrice: 2.5 }), 3);
  assert.equal(selectionKey(sel('Mais de', 1.8, 'total_goals', 'over', 2.5)), 'c|total_goals|over|2.5');
  assert.equal(selectionKey(sel('Liverpool', 1.5, '1x2', 'home')), 'c|1x2|home|');
});

test('chute: Super Odd do 1X2 vira oferta cobrível; a de outro mercado só entra na lista', () => {
  const boosts = [
    { id: 7, kind: 'odds', matchId: 75099, keys: ['c|1x2|home|', 'c|total_goals|over|2.5'], percent: 20, maxStake: 100, endsAt: null },
    { id: 8, kind: 'match', matchId: 75099, percent: 10 },
    { id: 9, kind: 'odds', matchId: 75099, keys: ['c|correct_score|2-0|'], percent: 50 },
  ];
  const r = parseChuteBoosts(boosts, [soccer()], SITE, NOW);
  assert.equal(r.builders, 1);
  assert.equal(r.missing, 1);
  assert.equal(r.listings.length, 2);
  const win = r.listings.find((l) => l.id === 'chute:7:c|1x2|home|')!;
  assert.equal(win.baseOdds, 1.5);
  assert.equal(win.odds, 1.8);
  assert.equal(win.boostPct, 20);
  assert.equal(win.maxStake, 100);
  assert.equal(win.coverable, true);
  assert.equal(win.url, `${SITE}/matches/75099`);
  const tot = r.listings.find((l) => l.id === 'chute:7:c|total_goals|over|2.5')!;
  assert.equal(tot.selection, 'Mais de 2.5');
  assert.equal(tot.coverable, false);
  assert.equal(r.offers.length, 1);
  const o = r.offers[0];
  assert.equal(o.book, 'chute');
  assert.equal(o.boostedOdds, 1.8);
  assert.equal(o.baseOdds, 1.5);
  assert.deepEqual(o.outcomes.map((x) => [x.role, x.odds]), [['home', 1.5], ['draw', 4.5], ['away', 6.25]]);
  assert.equal(o.outcomes.find((x) => x.id === o.boostedOutcomeId)!.role, 'home');
  assert.equal(o.market.templateExtId, '1');
});

test('chute: Super Odd vencida ou de jogo já começado sai', () => {
  const b = { id: 1, kind: 'odds', matchId: 75099, keys: ['c|1x2|home|'], percent: 20 };
  assert.equal(parseChuteBoosts([{ ...b, endsAt: NOW - 1 }], [soccer()], SITE, NOW).listings.length, 0);
  assert.equal(parseChuteBoosts([b], [soccer({ start: '2026-12-09T11:00:00.000Z' })], SITE, NOW).listings.length, 0);
  assert.equal(parseChuteBoosts([b], [soccer({ status: 'first_half' })], SITE, NOW).listings.length, 0);
});
