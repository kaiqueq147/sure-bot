import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { bestAsks, pickHalftime1x2, pickSoccer1x2, pickSportLineMarkets, PolymarketSource, slugChildren, sportOf, type GammaEvent } from '../src/sources/polymarket.js';

const yesNo = (id: string, extra: Record<string, unknown>) => ({
  id,
  outcomes: '["Yes", "No"]',
  clobTokenIds: `["${id}-yes", "${id}-no"]`,
  active: true,
  closed: false,
  enableOrderBook: true,
  acceptingOrders: true,
  ...extra,
});

test('futebol: 1X2 a partir dos três Sim/Não, mandante pelo título', () => {
  const ev: GammaEvent = {
    id: 1,
    slug: 'lal-vil-esp-2026-10-30',
    title: 'Villarreal CF vs. RCD Espanyol de Barcelona',
    tags: [{ slug: 'soccer' }, { slug: 'la-liga' }],
    markets: [
      yesNo('away', { sportsMarketType: 'moneyline', groupItemTitle: 'RCD Espanyol de Barcelona' }),
      yesNo('draw', { sportsMarketType: 'moneyline', groupItemTitle: 'Draw (Villarreal CF vs. RCD Espanyol de Barcelona)' }),
      yesNo('home', { sportsMarketType: 'moneyline', groupItemTitle: 'Villarreal CF' }),
    ],
  };
  assert.equal(sportOf(ev), 'soccer');
  const x = pickSoccer1x2(ev)!;
  assert.equal(x.teamA, 'Villarreal CF');
  assert.equal(x.teamB, 'RCD Espanyol de Barcelona');
  assert.deepEqual([x.entry.tokenA, x.entry.tokenDraw, x.entry.tokenB], ['home-yes', 'draw-yes', 'away-yes']);
});

test('linhas: spread orientado pelo primeiro outcome, totais, ambas marcam e 1º tempo', () => {
  const more: GammaEvent = {
    id: 2,
    slug: 'lal-vil-esp-2026-10-30-more-markets',
    title: 'Villarreal CF vs. RCD Espanyol de Barcelona - More Markets',
    markets: [
      { id: 's', sportsMarketType: 'spreads', line: -1.5, outcomes: '["RCD Espanyol de Barcelona", "Villarreal CF"]', clobTokenIds: '["e", "v"]' },
      { id: 't', sportsMarketType: 'totals', line: 2.5, outcomes: '["Under", "Over"]', clobTokenIds: '["u", "o"]' },
      { id: 'tint', sportsMarketType: 'totals', line: 2, outcomes: '["Over", "Under"]', clobTokenIds: '["o2", "u2"]' },
      { id: 'b', sportsMarketType: 'both_teams_to_score', outcomes: '["Yes", "No"]', clobTokenIds: '["y", "n"]' },
      { id: 'h', sportsMarketType: 'first_half_totals', line: 0.5, outcomes: '["Over", "Under"]', clobTokenIds: '["ho", "hu"]' },
      { id: 'team', sportsMarketType: 'soccer_team_totals', line: 0.5, outcomes: '["Over", "Under"]', clobTokenIds: '["x", "y2"]' },
    ],
  };
  const got = pickSportLineMarkets([more], 'Villarreal CF', 'RCD Espanyol de Barcelona').map(
    (e) => `${e.spec.type}${e.spec.period ? '@' + e.spec.period : ''}:${e.spec.line ?? ''}:${e.tokenA}/${e.tokenB}`,
  );
  assert.deepEqual(got, ['handicap:1.5:v/e', 'total:2.5:o/u', 'btts::y/n', 'total@h1:0.5:ho/hu']);
});

test('tênis: total de games e vencedor do 1º set; NBA vira basquete', () => {
  const ev: GammaEvent = {
    id: 3,
    slug: 'atp-a-b',
    title: 'ATP Basel: Player A vs Player B',
    tags: [{ slug: 'tennis' }],
    markets: [
      { id: 'm', sportsMarketType: 'tennis_match_totals', line: 21.5, outcomes: '["Over", "Under"]', clobTokenIds: '["o", "u"]' },
      { id: 's1', sportsMarketType: 'tennis_first_set_winner', outcomes: '["Player B", "Player A"]', clobTokenIds: '["b", "a"]' },
      { id: 'sh', sportsMarketType: 'tennis_set_handicap', line: -1.5, outcomes: '["Player A", "Player B"]', clobTokenIds: '["x", "y"]' },
    ],
  };
  assert.equal(sportOf(ev), 'tennis');
  const got = pickSportLineMarkets([ev], 'Player A', 'Player B').map((e) => `${e.spec.type}@${e.spec.period ?? ''}:${e.tokenA}`);
  assert.deepEqual(got, ['total@:o', 'winner@set1:a']);
  assert.equal(sportOf({ id: 4, slug: 'x', title: 'Cavaliers vs. Hawks', tags: [{ slug: 'nba' }] }), 'basketball');
});

test('futebol: resultado no intervalo (evento irmão) vira result3 do 1º tempo', () => {
  const ht: GammaEvent = {
    id: 2,
    slug: 'lal-vil-esp-2026-10-30-halftime-result',
    title: 'Villarreal CF vs. RCD Espanyol de Barcelona - Halftime Result',
    tags: [{ slug: 'soccer' }],
    markets: [
      yesNo('hh', { sportsMarketType: 'soccer_halftime_result', groupItemTitle: 'Villarreal CF', question: 'Villarreal CF leading at halftime?' }),
      yesNo('hd', { sportsMarketType: 'soccer_halftime_result', groupItemTitle: 'Draw', question: 'Villarreal CF vs. RCD Espanyol de Barcelona: Draw at halftime?' }),
      yesNo('ha', { sportsMarketType: 'soccer_halftime_result', groupItemTitle: 'RCD Espanyol de Barcelona', question: 'RCD Espanyol de Barcelona leading at halftime?' }),
    ],
  };
  const e = pickHalftime1x2([ht], 'Villarreal CF', 'RCD Espanyol de Barcelona')!;
  assert.deepEqual(e.spec, { type: 'result3', period: 'h1' });
  assert.deepEqual([e.tokenA, e.tokenDraw, e.tokenB], ['hh-yes', 'hd-yes', 'ha-yes']);
  assert.equal(pickHalftime1x2([{ ...ht, markets: ht.markets!.slice(0, 2) }], 'Villarreal CF', 'RCD Espanyol de Barcelona'), null, 'precisa dos três');
});

test('bestAsks: os mais baratos em ordem, igual a ordenar o livro inteiro e cortar', () => {
  const old = (asks: Map<string, number>, k: number) =>
    [...asks]
      .map(([p, size]) => [Number(p), size] as [number, number])
      .filter(([p, size]) => size > 0 && p > 0 && p < 1)
      .sort((x, y) => x[0] - y[0])
      .slice(0, k);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < 400; t++) {
    const asks = new Map<string, number>();
    const n = Math.floor(rnd() * 60);
    for (let i = 0; i < n; i++) {
      const p = rnd() < 0.05 ? (rnd() < 0.5 ? '0' : '1.2') : (Math.round(rnd() * 100) / 100).toFixed(rnd() < 0.1 ? 3 : 2);
      asks.set(p, rnd() < 0.1 ? 0 : Math.round(rnd() * 5000) / 10);
    }
    for (const k of [0, 1, 5, 15, 15.7, 200, Number.NaN]) assert.deepEqual(bestAsks(asks, k), old(asks, k), `livro ${t}, k=${k}`);
  }
});

test('slugChildren dá os mesmos filhos, na mesma ordem, que filtrar a lista por prefixo', () => {
  // Slugs com hífens em posições variadas, repetidos e prefixos que não são eventos.
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  const parts = ['nba', 'lal', 'bos', '2026', '12', '19', 'spread', 'total', 'home', '1h', 'a-b', ''];
  const events = Array.from({ length: 600 }, (_, i) => {
    const slug = Array.from({ length: 1 + rnd(5) }, () => parts[rnd(parts.length)]).join('-');
    return { id: i, slug };
  });
  const kids = slugChildren(events);
  for (const ev of events) {
    const old = events.filter((e) => e !== ev && e.slug.startsWith(`${ev.slug}-`));
    assert.deepEqual(kids.get(ev.slug) ?? [], old, ev.slug);
  }
});

test('Polymarket assina os tokens aos poucos e desacelera quando o servidor reclama (1013)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const src = new PolymarketSource(new OddsStore(), {
    gammaUrl: 'https://gamma.test',
    wsUrl: 'wss://ws.test',
    tagSlugs: [],
    discoveryIntervalMs: 60_000,
    minFillUsd: 0,
    depthLevels: 3,
  });
  type Msg = { assets_ids: string[]; type?: string; operation?: string };
  const sent: Msg[] = [];
  const inner = src as unknown as { ws: unknown; tokenIndex: Map<string, unknown>; onOpen(): void; onClose(code?: number): void; subscribe(t: string[]): void };
  inner.ws = { isOpen: true, send: (m: Msg) => (sent.push(m), true) };
  for (let i = 0; i < 1_050; i++) inner.tokenIndex.set(`t${i}`, { marketId: 'm', side: 'A' });

  // A primeira mensagem abre o canal na hora; o resto vai um pedaço de 100 a cada 100 ms.
  inner.onOpen();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'market');
  assert.equal(sent[0].assets_ids.length, 100);
  t.mock.timers.tick(99);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].operation, 'subscribe');
  // Token novo da descoberta no meio da assinatura entra na mesma fila.
  inner.subscribe(['novo']);
  for (let i = 0; i < 20; i++) t.mock.timers.tick(100);
  assert.equal(sent.length, 11);
  assert.deepEqual(sent.flatMap((m) => m.assets_ids), [...inner.tokenIndex.keys(), 'novo']);

  // 1013 "slow consumer": a próxima conexão assina a cada 200 ms.
  inner.onClose(1013);
  sent.length = 0;
  inner.onOpen();
  t.mock.timers.tick(100);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(100);
  assert.equal(sent.length, 2);
  // Caiu de novo no meio: a fila da conexão velha não continua mandando.
  inner.onClose(1006);
  for (let i = 0; i < 20; i++) t.mock.timers.tick(200);
  assert.equal(sent.length, 2);
});
