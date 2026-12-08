import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractBoosts, fut365Offers, isChallenge, parseFut365Boosts, type Fut365Boost, type Fut365Event } from '../src/sources/fut365Boosts.js';

const SITE = 'https://fut365.io';
const NOW = Date.parse('2026-12-08T18:00:00Z');
const START = '2026-12-09T00:00:00.000Z';

const BUILDER: Fut365Boost = {
  id: 'builder:b1',
  eventId: 'ev-roma',
  sport: 'football',
  league: { name: 'Liga dos Campeões' },
  home: { name: 'Roma' },
  away: { name: 'Sporting' },
  startsAt: START,
  bets: null,
  picks: [
    { market: '1x2', pick: 'Roma', before: 1.44, selection: { id: 's1', eventId: 'ev-roma', title: 'Vencedor: Roma', odds: 1.44 } },
    { market: 'Mais escanteios', pick: 'Roma', before: 1.26, selection: { id: 's2', eventId: 'ev-roma', title: 'Mais escanteios: Roma', odds: 1.26 } },
  ],
  builder: { id: 'b1', odds: 3.52, was: 2.94, maxStakeCents: 2000 },
  games: 1,
};
const CELTICS: Fut365Boost = {
  id: 'custom:ev-nba:new',
  eventId: 'ev-nba',
  sport: 'basketball',
  league: { name: 'NBA' },
  home: { name: 'Atlanta Hawks' },
  away: { name: 'Boston Celtics' },
  startsAt: START,
  bets: 1267,
  picks: [{ market: 'Vencedor (incluindo Prorrogação)', pick: '2', before: 1.5, selection: { id: 'bos', eventId: 'ev-nba', marketId: 'm-win', title: 'Vencedor: Boston Celtics', odds: 1.75 } }],
};
const WEMBY: Fut365Boost = {
  id: 'custom:ev-sas',
  eventId: 'ev-sas',
  sport: 'basketball',
  home: { name: 'SA Spurs' },
  away: { name: 'MEM Grizzlies' },
  startsAt: START,
  picks: [{ market: 'Tocos', pick: '5 Wembanyama', before: 2.82, selection: { id: 'w', eventId: 'ev-sas', marketId: 'm-blk', title: 'Tocos: 5 Wembanyama', odds: 3.21 } }],
};

/** Página como o Next.js manda: o JSON vai escapado dentro de self.__next_f.push. */
function page(boosts: Fut365Boost[]): string {
  const payload = `7:["$","div",null,{"boosts":${JSON.stringify(boosts)},"combos":[]}]`;
  const half = Math.floor(payload.length / 2);
  const push = (s: string) => `<script>self.__next_f.push([1,${JSON.stringify(s)}])</script>`;
  return `<html><head><title>fut365</title></head><body>${push(payload.slice(0, half))}${push(payload.slice(half))}</body></html>`;
}

test('fut365: lê as Super Odds do payload da página inicial (dividido em pedaços)', () => {
  const boosts = extractBoosts(page([BUILDER, CELTICS, WEMBY]));
  assert.equal(boosts.length, 3);
  assert.equal(boosts[0].builder?.maxStakeCents, 2000);
  assert.equal(isChallenge(page([])), false);
  assert.equal(isChallenge('<html><head><title>Um momento…</title></head><script src="https://challenges.cloudflare.com/x"></script></html>'), true);
});

test('fut365: combinada turbinada leva a aposta máxima; seleção única não', () => {
  const list = parseFut365Boosts([BUILDER, CELTICS, WEMBY], SITE, NOW);
  assert.equal(list.length, 3);
  const b = list.find((l) => l.id === 'fut365:builder:b1')!;
  assert.equal(b.kind, 'special');
  assert.equal(b.market, 'Criar aposta (2 seleções)');
  assert.equal(b.selection, 'Vencedor: Roma + Mais escanteios: Roma');
  assert.equal(b.odds, 3.52);
  assert.equal(b.baseOdds, 2.94);
  assert.equal(b.maxStake, 20);
  assert.equal(b.currency, 'BRL');
  assert.equal(b.url, 'https://fut365.io/esportes?jogo=ev-roma');
  const c = list.find((l) => l.id === 'fut365:custom:ev-nba:new:bos')!;
  assert.equal(c.kind, 'boost');
  assert.equal(c.market, 'Vencedor');
  assert.equal(c.selection, 'Boston Celtics');
  assert.equal(c.boostPct, 16.67);
  assert.equal(c.welcome, true);
  assert.equal(c.betsUsed, 1267);
  assert.equal(c.maxStake, undefined);
});

test('fut365: Super Odd de vencedor vira oferta cobrível com a odd normal do outro lado', () => {
  const list = parseFut365Boosts([BUILDER, CELTICS, WEMBY], SITE, NOW);
  const events: Fut365Event[] = [
    {
      id: 'ev-nba',
      home: { name: 'Atlanta Hawks' },
      away: { name: 'Boston Celtics' },
      startsAt: START,
      league: { name: 'NBA' },
      markets: [{ id: 'm-win', kind: 'winner', name: 'Vencedor', outcomes: [{ id: 'atl', key: 'home', label: '1', pick: 'Atlanta Hawks', odds: 2.6 }, { id: 'bos-normal', key: 'away', label: '2', pick: 'Boston Celtics', odds: 1.5 }] }],
    },
    { id: 'ev-sas', markets: [{ id: 'm-blk', kind: 'other', outcomes: [{ id: 'w', odds: 3.21 }] }] },
  ];
  const offers = fut365Offers([BUILDER, CELTICS, WEMBY], events, list, SITE, NOW);
  assert.equal(offers.length, 1);
  const [o] = offers;
  assert.equal(o.book, 'fut365');
  assert.equal(o.boostedOutcomeId, 'bos');
  assert.equal(o.baseOdds, 1.5);
  assert.equal(o.boostedOdds, 1.75);
  assert.deepEqual(o.outcomes.map((x) => [x.role, x.odds]), [['home', 2.6], ['away', 1.5]]);
  assert.equal(list.find((l) => l.id === o.id)?.coverable, true);
  assert.equal(list.find((l) => l.id.includes('ev-sas'))?.coverable, false);
});

test('fut365: jogo já começado sai da lista', () => {
  assert.equal(parseFut365Boosts([{ ...CELTICS, startsAt: '2026-12-08T17:00:00.000Z' }], SITE, NOW).length, 0);
});
