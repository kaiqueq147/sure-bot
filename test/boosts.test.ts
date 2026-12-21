import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { BoostEngine } from '../src/engine/BoostEngine.js';
import { boostedOdds, buildOffers, promoBoost, type BoostOffer, type StakeBoostFixture, type StakePromotion } from '../src/sources/stakeBoosts.js';
import type { Opportunity, Quote } from '../src/types.js';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const SITE = 'https://stake.com/pt';

/** Promoções como vieram da API da Stake (ActiveSportPromotion), resumidas. */
const BARCA: StakePromotion = {
  id: 'c7b20427',
  name: 'Football Fever -Barcelona v ManCity',
  betType: 'prematch',
  endsAt: 'Tue, 08 Dec 2026 20:00:00 GMT',
  type: { code: 'ENHANCED_PRICE' },
  termsAndConditionsSlug: 'football-fever-boosted-odds',
  specifiers: [
    { outcome: { id: 'o-barca', extId: '1', name: 'FC Barcelona' }, market: { id: 'm-1x2', templateExtId: '1' }, data: { __typename: 'SportFixture', id: 'fx-barca' } },
    { outcome: { id: 'o-city', extId: '3', name: 'Manchester City FC' }, market: { id: 'm-1x2', templateExtId: '1' }, data: { __typename: 'SportFixture', id: 'fx-barca' } },
  ],
  rule: { min: 0, max: 20, currency: 'usd', maxPayoutValue: 1000, conditions: [{ value: '50', tf: { field: { code: 'PERCENTAGE' } } }] },
};

const AJ: StakePromotion = {
  id: 'b7fa14dc',
  name: 'AJ vs. Fury | AJ to 5.0',
  betType: 'prematch',
  endsAt: 'Fri, 11 Dec 2026 23:00:00 GMT',
  type: { code: 'ENHANCED_PRICE' },
  specifiers: [
    { outcome: { id: 'o-aj', extId: '5', name: 'Anthony Joshua' }, market: { id: 'm-win', templateExtId: '186' }, data: { __typename: 'SportFixture', id: 'fx-aj' } },
  ],
  rule: { min: 0, max: 30, currency: 'usd', maxPayoutValue: 155, conditions: [{ value: '5.0', tf: { field: { code: 'FIXED_PRICE' } } }] },
};

const fixtures = new Map<string, StakeBoostFixture>([
  [
    'fx-barca',
    {
      id: 'fx-barca',
      slug: '46906863-barcelona-manchester-city',
      status: 'active',
      name: 'FC Barcelona - Manchester City FC',
      data: { startTime: 'Tue, 08 Dec 2026 20:00:00 GMT', competitors: [{ name: 'FC Barcelona' }, { name: 'Manchester City FC' }] },
      tournament: { name: 'Liga dos Campeões UEFA', slug: 'uefa-champions-league', category: { slug: 'international-clubs', sport: { slug: 'soccer' } } },
      groups: [{ templates: [{ markets: [{ id: 'm-1x2', templateExtId: '1', status: 'active', name: '1x2', specifiers: '', outcomes: [
        { id: 'o-barca', extId: '1', name: 'FC Barcelona', odds: 1.91, active: true },
        { id: 'o-draw', extId: '2', name: 'empate', odds: 4.4, active: true },
        { id: 'o-city', extId: '3', name: 'Manchester City FC', odds: 3.15, active: true },
      ] }] }] }],
    },
  ],
  [
    'fx-aj',
    {
      id: 'fx-aj',
      slug: '46505616-tyson-fury-joshua-anthony',
      status: 'active',
      name: 'Tyson Fury - Anthony Joshua',
      data: { startTime: 'Fri, 11 Dec 2026 23:00:00 GMT', competitors: [{ name: 'Tyson Fury' }, { name: 'Anthony Joshua' }] },
      tournament: { name: 'International Matchups', slug: 'international-matchups', category: { slug: 'international', sport: { slug: 'boxing' } } },
      groups: [{ templates: [{ markets: [{ id: 'm-win', templateExtId: '186', status: 'active', name: 'Vencedor', specifiers: '', outcomes: [
        { id: 'o-fury', extId: '4', name: 'Tyson Fury', odds: 1.58, active: true },
        { id: 'o-aj', extId: '5', name: 'Anthony Joshua', odds: 2.28, active: true },
      ] }] }] }],
    },
  ],
]);

test('odd aumentada: percentual sobre a odd inteira, arredondado para baixo, ou odd fixa', () => {
  // Valores conferidos no site: 1,91 → 2,86 e 3,15 → 4,72 com +50%.
  assert.equal(boostedOdds(1.91, 'percent', 50), 2.86);
  assert.equal(boostedOdds(3.15, 'percent', 50), 4.72);
  assert.equal(boostedOdds(2.28, 'fixed', 5), 5);
  assert.deepEqual(promoBoost(BARCA), { kind: 'percent', value: 50 });
  assert.deepEqual(promoBoost(AJ), { kind: 'fixed', value: 5 });
});

test('buildOffers: uma oferta por seleção, com as odds do mercado e a promoção já usada', () => {
  const offers = buildOffers([BARCA, AJ], fixtures, new Set(['b7fa14dc']), SITE, NOW);
  assert.equal(offers.length, 3);
  const barca = offers.find((o) => o.boostedOutcomeId === 'o-barca')!;
  assert.equal(barca.game, 'soccer');
  assert.equal(barca.boostedOdds, 2.86);
  assert.equal(barca.baseOdds, 1.91);
  assert.deepEqual(barca.outcomes.map((o) => o.role), ['home', 'draw', 'away']);
  assert.equal(barca.url, `${SITE}/sports/soccer/international-clubs/uefa-champions-league/46906863-barcelona-manchester-city`);
  const aj = offers.find((o) => o.promoId === 'b7fa14dc')!;
  assert.equal(aj.game, 'boxing');
  assert.equal(aj.boostedOdds, 5);
  assert.equal(aj.claimed, true);
  // Depois do início (promoção de pré-jogo) não vale mais.
  assert.equal(buildOffers([AJ], fixtures, new Set(), SITE, Date.parse('2026-12-11T23:30:00Z')).length, 0);
});

const engineOpts = {
  minProfitPct: 0,
  confirmMs: 0,
  commissionPct: {},
  match: { threshold: 0.78, maxStartDiffMs: 6 * 3_600_000 },
  siteUrl: SITE,
  staleMs: 10 * 60_000,
};

const flush = () => new Promise((r) => setTimeout(r, 50));

test('BoostEngine: nunca cobre na própria casa da aumentada', async () => {
  const store = new OddsStore();
  const engine = new BoostEngine(store, engineOpts);
  // Com as odds normais da Stake as aumentadas fechariam sure (Barcelona +11,8%, Joshua +20,1%),
  // mas sem outra casa pareada não há operação: todas as pernas precisam ser em casas diferentes.
  const offers = buildOffers([BARCA, AJ], fixtures, new Set(), SITE, Date.now() - 1_000).map((o) => ({ ...o, startTime: Date.now() + 86_400_000 }));
  engine.setOffers(offers);
  await flush();
  assert.equal(engine.list().length, 0);
  engine.stop();
});

const soccer = (over: Partial<Quote> & Pick<Quote, 'key' | 'book' | 'teamA' | 'teamB'>): Quote => ({
  eventKey: over.key, market: { type: 'winner' }, marketId: over.key.split(':')[1], game: 'soccer',
  eventName: `${over.teamA} vs ${over.teamB}`, oddsA: null, oddsB: null, url: 'https://example.com', updatedAt: Date.now(), ...over,
});

test('BoostEngine: usa a melhor odd de outra casa pareada para cobrir', async () => {
  const store = new OddsStore();
  const engine = new BoostEngine(store, engineOpts);
  const start = Date.now() + 86_400_000;
  // Cloudbet com os times invertidos e o empate melhor que o da Stake.
  const cb: Quote = {
    key: 'cloudbet:ev1', eventKey: 'cloudbet:ev1', market: { type: 'winner' }, book: 'cloudbet', marketId: 'ev1', game: 'soccer',
    eventName: 'Manchester City vs Barcelona', teamA: 'Manchester City', teamB: 'Barcelona', startTime: start,
    oddsA: 3.3, oddsB: 1.95, oddsDraw: 4.6, url: 'https://cloudbet.com', updatedAt: Date.now(),
  };
  store.upsert(cb);
  const offers = buildOffers([BARCA], fixtures, new Set(), SITE, NOW).map((o) => ({ ...o, startTime: start, endsAt: start, updatedAt: Date.now() }));
  engine.setOffers(offers);
  await flush();
  // Só a Cloudbet: empate e City na mesma casa não vale.
  assert.equal(engine.list().find((o: Opportunity) => o.id.endsWith(':o-barca')), undefined);

  // Golazo entra: empate 4,5 (Golazo) + City 3,3 (Cloudbet) é melhor que 4,6 + 3,2.
  store.upsert(soccer({ key: 'golazo:g1', book: 'golazo', teamA: 'Barcelona', teamB: 'Manchester City', startTime: start, oddsA: 1.9, oddsB: 3.2, oddsDraw: 4.5 }));
  await new Promise((r) => setTimeout(r, 2_200));
  const barca = engine.list().find((o: Opportunity) => o.id.endsWith(':o-barca'))!;
  assert.deepEqual(barca.legs.map((l) => `${l.book}:${l.side}@${l.odds}`), ['stake:A@2.86', 'golazo:D@4.5', 'cloudbet:A@3.3']);
  assert.equal(new Set(barca.legs.map((l) => l.book)).size, 3);
  // Chance justa do Barcelona nas outras casas (Cloudbet com os times invertidos), sem a margem.
  const fair = (home: number, draw: number, away: number) => 1 / home / (1 / home + 1 / draw + 1 / away);
  const id = offers.find((o) => o.id.endsWith(':o-barca'))!.id;
  const c = engine.consensus(id)!;
  assert.equal(c.n, 2);
  assert.ok(Math.abs(c.p - (fair(1.95, 4.6, 3.3) + fair(1.9, 4.5, 3.2)) / 2) < 1e-9);
  assert.equal(engine.consensus('nao-existe'), null);
  engine.stop();
});

test('BoostEngine: lay na Polymarket ("Não" do resultado aumentado) cobre o 1X2 com 2 pernas', async () => {
  const store = new OddsStore();
  const engine = new BoostEngine(store, engineOpts);
  const start = Date.now() + 86_400_000;
  store.upsert(soccer({
    key: 'polymarket:1x2:7', book: 'polymarket', teamA: 'Barcelona', teamB: 'Manchester City', startTime: start,
    oddsA: 2.0, oddsB: 3.0, oddsDraw: 4.0, layA: 1.8, layB: 1.4, layDraw: 1.25, maxStakeLayA: 500,
  }));
  const offers = buildOffers([BARCA], fixtures, new Set(), SITE, NOW).map((o) => ({ ...o, startTime: start, endsAt: start, updatedAt: Date.now() }));
  engine.setOffers(offers);
  await flush();
  const barca = engine.list().find((o: Opportunity) => o.id.endsWith(':o-barca'))!;
  // Barcelona 2,86 na Stake + "Não Barcelona" 1,80 na Polymarket: 1/2,86 + 1/1,8 = 0,905 → +10,5%.
  assert.equal(barca.legs.length, 2);
  assert.equal(barca.legs[0].book, 'stake');
  assert.equal(barca.legs[1].book, 'polymarket');
  assert.equal(barca.legs[1].lay, true);
  assert.equal(barca.legs[1].odds, 1.8);
  assert.equal(barca.legs[1].maxStake, 500);
  assert.match(barca.legs[1].selection, /^Não — /);
  assert.ok(Math.abs(barca.margin - (1 / 2.86 + 1 / 1.8)) < 1e-9);
  assert.ok(barca.warnings.some((w) => w.includes('Lay na Polymarket')));
  engine.stop();
});

/** Super Odd fora do vencedor (mercado `spec`), na OddsTurbo, para o jogo Barcelona x City. */
const specOffer = (spec: BoostOffer['spec'], side: 'A' | 'B' | 'D', base: number, boosted: number, start: number): BoostOffer => ({
  id: 'oddsturbo:super:x', book: 'oddsturbo', promoId: 'x', name: 'Super Odd', kind: 'fixed', value: boosted, currency: 'BRL',
  claimed: false, game: 'soccer', fixtureId: 'f1', eventName: 'Barcelona vs Manchester City', home: 'Barcelona', away: 'Manchester City',
  startTime: start, endsAt: start, url: 'https://oddsturbo.com/partida/f1', market: { id: 'f1:m', templateExtId: '', name: 'Mercado' },
  outcomes: [{ id: 'sel', extId: '1', name: 'Seleção', odds: base, active: true, role: 'other' }], boostedOutcomeId: 'sel',
  spec, side, baseOdds: base, boostedOdds: boosted, updatedAt: Date.now(),
});

test('BoostEngine: Super Odd de total/handicap/1º tempo é protegida no mesmo mercado das outras casas', async () => {
  const store = new OddsStore();
  const engine = new BoostEngine(store, engineOpts);
  const start = Date.now() + 86_400_000;
  // Cloudbet com os times invertidos: o handicap -1.5 do Barcelona lá é a linha +1.5 do City (time A).
  const cb = soccer({ key: 'cloudbet:ev1', book: 'cloudbet', teamA: 'Manchester City', teamB: 'Barcelona', startTime: start, oddsA: 3.3, oddsB: 1.95, oddsDraw: 4.6 });
  store.upsert(cb);
  store.upsert({ ...cb, key: 'cloudbet:ev1:hcp:1.5', market: { type: 'handicap', line: 1.5 }, selA: 'City +1.5', selB: 'Barcelona -1.5', oddsA: 1.6, oddsB: 2.3, oddsDraw: undefined });
  store.upsert({ ...cb, key: 'cloudbet:ev1:tot:2.5', market: { type: 'total', line: 2.5 }, selA: 'Mais de 2.5', selB: 'Menos de 2.5', oddsA: 1.8, oddsB: 2.25, oddsDraw: undefined });
  // Golazo na ordem normal, com o 1X2 do 1º tempo.
  const gz = soccer({ key: 'golazo:g1', book: 'golazo', teamA: 'Barcelona', teamB: 'Manchester City', startTime: start, oddsA: 1.9, oddsB: 3.2, oddsDraw: 4.5 });
  store.upsert(gz);
  store.upsert({ ...gz, key: 'golazo:g1:r3@h1', market: { type: 'result3', period: 'h1' }, oddsA: 2.5, oddsB: 4.2, oddsDraw: 2.3 });

  engine.setOffers([
    // Barcelona -1.5 (time A) a 3,00: proteção = City +1.5 (lado A da Cloudbet) a 1,60.
    { ...specOffer({ type: 'handicap', line: -1.5 }, 'A', 2.4, 3.0, start), id: 'hcp' },
    // Menos de 2.5 a 2,40: proteção = Mais de 2.5 a 1,80.
    { ...specOffer({ type: 'total', line: 2.5 }, 'B', 2.1, 2.4, start), id: 'tot' },
    // Empate no 1º tempo a 3,00: Barcelona 2,5 + City 4,2 do 1º tempo (só a Golazo tem: mesma casa, não vale).
    { ...specOffer({ type: 'result3', period: 'h1' }, 'D', 2.4, 3.0, start), id: 'r3' },
  ], 'oddsturbo');
  await flush();
  const hcp = engine.list().find((o) => o.id === 'boost:hcp')!;
  assert.deepEqual(hcp.legs.map((l) => `${l.book}:${l.side}@${l.odds}`), ['oddsturbo:A@3', 'cloudbet:A@1.6']);
  assert.deepEqual(hcp.market, { type: 'handicap', line: -1.5 });
  const tot = engine.list().find((o) => o.id === 'boost:tot')!;
  assert.deepEqual(tot.legs.map((l) => `${l.book}:${l.side}@${l.odds}`), ['cloudbet:A@1.8', 'oddsturbo:B@2.4']);
  assert.equal(engine.list().find((o) => o.id === 'boost:r3'), undefined);
  engine.stop();
});
