import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { BetbySource, detailsRefreshMs, lineMarkets, mergeEvent, sportMarkets, winnerOdds, type BetbyEvent } from '../src/sources/betby.js';

const event = (k4: string, k5: string, extra: Partial<BetbyEvent> = {}): BetbyEvent => ({
  desc: {
    scheduled: 1791551700,
    type: 'match',
    slug: 'dewa-united-natus-vincere',
    sport: '109',
    category: 'c1',
    tournament: 't1',
    competitors: [
      { id: '1', name: 'Dewa United' },
      { id: '2', name: 'Natus Vincere' },
    ],
  },
  markets: { '186': { '': { '4': { k: k4 }, '5': { k: k5 } } }, '330': { 'mapnr=1': { '4': { k: '1.5' }, '5': { k: '2.4' } } } },
  state: { status: 0 },
  ...extra,
});

test('lê o mercado Winner (186) e marca bloqueio', () => {
  assert.deepEqual(winnerOdds(event('2.88', '1.33')), { a: 2.88, b: 1.33, suspended: false });
  const blocked = event('14.0', '0.0');
  assert.deepEqual(winnerOdds(blocked), { a: 14, b: null, suspended: true });
  const flagged = event('2.0', '1.8');
  flagged.markets!['186']['']['5'].b = 1;
  assert.equal(winnerOdds(flagged)?.suspended, true);
  assert.equal(winnerOdds({ ...event('2', '2'), markets: {} }), null);
});

test('delta sem desc preserva desc e substitui só os mercados enviados', () => {
  const merged = mergeEvent(event('2.88', '1.33'), { markets: { '186': { '': { '4': { k: '3.1' }, '5': { k: '1.3' } } } } });
  assert.equal(merged.desc?.slug, 'dewa-united-natus-vincere');
  assert.deepEqual(winnerOdds(merged), { a: 3.1, b: 1.3, suspended: false });
  assert.ok(merged.markets?.['330'], 'mercado não enviado no delta continua');
});

type Json = Record<string, unknown>;
/**
 * Feed v5 de mentira: `/0` -> snapshot -> deltas em corrente (cada resposta diz a próxima versão).
 * `delta` é consumido uma vez por feed; versão fora da corrente derruba o teste.
 */
function fakeFeed(host: string, snapshot: () => Json) {
  const f = {
    /** Próximo delta do pré-jogo (some depois de entregue) */
    delta: {} as Json,
    fail: 0,
    restarts: 0,
    next: 0,
    bad: [] as string[],
    details: undefined as undefined | ((id: string) => Json),
    detailCalls: 0,
  };
  const realFetch = globalThis.fetch;
  const json = (o: unknown) => new Response(JSON.stringify(o));
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    const game = /\/api\/v4\/prematch\/brand\/b\/event\/en\/(\w+)$/.exec(url);
    if (game && f.details) {
      f.detailCalls++;
      return json({ generated: Date.now(), events: { [game[1]]: f.details(game[1]) } });
    }
    const m = new RegExp(`^${host}/api/v5/(live|prematch)/brand/b/en/(\\d+)$`).exec(url);
    if (!m) {
      f.bad.push(url);
      return new Response('x', { status: 404 });
    }
    const v = Number(m[2]);
    if (m[1] === 'live') return json({ version: v + 1, snapshot_complete: v === 1, generated: Date.now(), events: {} });
    if (f.fail > 0) {
      f.fail--;
      return new Response('x', { status: 500 });
    }
    if (v === 0) {
      f.restarts++;
      f.next = 1000 * f.restarts;
      return json({ version: f.next, generated: Date.now() });
    }
    if (v !== f.next) f.bad.push(`pediu ${v}, a corrente estava em ${f.next}`);
    const first = v === 1000 * f.restarts;
    f.next = v + 1;
    const events = first ? snapshot() : { events: f.delta };
    if (!first) f.delta = {};
    return json({ ...events, version: f.next, snapshot_complete: first || undefined, generated: Date.now() });
  }) as typeof fetch;
  return Object.assign(f, { restore: () => void (globalThis.fetch = realFetch) });
}
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 250 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok(), what);
};
const source = (store: OddsStore, host: string, extra: Json = {}) =>
  new BetbySource(store, { book: 'duel', apiBase: `${host}/api/v4`, brandId: 'b', siteUrl: 'https://duel.com', lang: 'en', liveIntervalMs: 10, prematchIntervalMs: 10, ...extra });

test('fonte segue a corrente de versões, gera link, trata evento nulo e repete o elo que falhou', async () => {
  const store = new OddsStore();
  const winner = (a: string, b: string) => ({ e1: { markets: { '186': { '': { '4': { k: a }, '5': { k: b } } } } } });
  const feed = fakeFeed('https://api.test', () => ({
    sports: { '109': { name: 'Counter-Strike', slug: 'counter-strike' } },
    categories: { c1: { name: 'International', slug: 'international' } },
    tournaments: { t1: { name: 'United21', slug: 'united21' } },
    events: { e1: event('2.88', '1.33'), virtual: event('1.5', '2.5', { desc: { ...event('1', '1').desc!, virtual: true } }) },
  }));
  const src = source(store, 'https://api.test');
  try {
    src.start();
    await until(() => store.get('duel:e1')?.oddsA === 2.88, 'snapshot publicado');
    const q = store.get('duel:e1')!;
    assert.equal(q.game, 'cs2');
    assert.equal(q.url, 'https://duel.com/sports?bt-path=/counter-strike/international/united21/dewa-united-natus-vincere-e1');
    assert.equal(store.get('duel:virtual'), undefined, 'eventos virtuais são ignorados');

    feed.delta = winner('3.0', '1.36');
    await until(() => store.get('duel:e1')?.oddsA === 3, 'delta aplicado');
    feed.delta = { e1: null };
    await until(() => !store.get('duel:e1'), 'evento nulo no delta sai do store');
    // Uma falha não pula o elo: o delta que vinha nele chega na repetição.
    feed.fail = 1;
    feed.delta = winner('2.5', '1.5');
    await until(() => store.get('duel:e1')?.oddsA === 2.5, 'delta só com mercados restaura o evento');
    assert.equal(feed.restarts, 1, 'seguiu a mesma corrente, sem recomeçar');
    assert.deepEqual(feed.bad, []);
  } finally {
    src.stop();
    feed.restore();
  }
});

test('ciclo sem mudança renova updatedAt sem alterar changedAt', async () => {
  const store = new OddsStore();
  const feed = fakeFeed('https://api2.test', () => ({ events: { e1: event('2.88', '1.33') } }));
  const src = source(store, 'https://api2.test');
  try {
    src.start();
    await until(() => !!store.get('duel:e1'), 'publicado');
    const { updatedAt, changedAt } = store.get('duel:e1')!;
    await until(() => store.get('duel:e1')!.updatedAt > updatedAt, 'feed confirmou as odds: dado renovado');
    assert.equal(store.get('duel:e1')!.changedAt, changedAt, 'preço igual: changedAt não muda');
  } finally {
    src.stop();
    feed.restore();
  }
});

test('esportes tradicionais: 1X2 do futebol com empate e linhas x.5; basquete usa os mercados com prorrogação', () => {
  const desc = (sport: string) => ({ ...event('1', '1').desc!, sport });
  const soccer: BetbyEvent = {
    desc: desc('1'),
    markets: {
      '1': { '': { '1': { k: '2.32' }, '2': { k: '3.4' }, '3': { k: '2.68' } } },
      '16': { 'hcp=-1.5': { '1714': { k: '4.9' }, '1715': { k: '1.12' } }, 'hcp=-1': { '1714': { k: '4.0' }, '1715': { k: '1.18' } } },
      '18': { 'total=2.5': { '12': { k: '2.76' }, '13': { k: '1.37' } }, 'total=3.5': { '12': { k: '5.0' }, '13': { k: '1.12' } } },
    },
  };
  const s = sportMarkets(soccer, 'soccer');
  const w = s.find((m) => m.spec.type === 'winner' && !m.spec.period);
  assert.deepEqual([w?.a, w?.draw, w?.b], [2.32, 3.4, 2.68]);
  assert.deepEqual(s.filter((m) => m.spec.type === 'handicap').map((m) => m.spec.line), [-1.5], 'linha inteira fica de fora');
  assert.deepEqual(s.filter((m) => m.spec.type === 'total').map((m) => m.spec.line), [2.5, 3.5]);

  const nba: BetbyEvent = {
    desc: desc('2'),
    markets: {
      '219': { '': { '4': { k: '1.5' }, '5': { k: '2.6' } } },
      '16': { 'hcp=-5.5': { '1714': { k: '1.9' }, '1715': { k: '1.9' } } },
      '223': { 'hcp=-6.5': { '1714': { k: '1.95' }, '1715': { k: '1.85' } } },
    },
  };
  const b = sportMarkets(nba, 'basketball');
  assert.deepEqual(b.find((m) => m.spec.type === 'winner')?.draw, undefined, 'basquete é 2 vias');
  assert.deepEqual(b.filter((m) => m.spec.type === 'handicap').map((m) => m.spec.line), [-6.5], 'ignora o handicap de tempo regulamentar (16)');
});

test('3 vias: 1X2 do 1º tempo (60) e resultado no tempo regulamentar (1) do basquete viram result3', () => {
  const desc = (sport: string) => ({ ...event('1', '1').desc!, sport });
  const soccer = sportMarkets({ desc: desc('1'), markets: { '60': { '': { '1': { k: '3.1' }, '2': { k: '2.05' }, '3': { k: '3.9' } } } } }, 'soccer');
  const h1 = soccer.find((m) => m.spec.type === 'result3');
  assert.deepEqual(h1?.spec, { type: 'result3', period: 'h1' });
  assert.deepEqual([h1?.a, h1?.draw, h1?.b], [3.1, 2.05, 3.9]);
  assert.equal(soccer.some((m) => m.spec.type === 'winner'), false, '1X2 de período não vira âncora');

  const nba = sportMarkets({ desc: desc('2'), markets: { '1': { '': { '1': { k: '1.6' }, '2': { k: '15' }, '3': { k: '2.4', b: 1 } } } } }, 'basketball');
  const reg = nba.find((m) => m.spec.type === 'result3');
  assert.deepEqual(reg?.spec, { type: 'result3' });
  assert.equal(reg?.draw, 15);
  assert.equal(reg?.suspended, true, 'fora bloqueado suspende o mercado');
});

test('dupla chance (10) vira o lay do 1X2 do jogo inteiro', () => {
  const ev: BetbyEvent = {
    desc: { ...event('1', '1').desc!, sport: '1' },
    markets: {
      '1': { '': { '1': { k: '2.32' }, '2': { k: '3.4' }, '3': { k: '2.68' } } },
      '10': { '': { '9': { k: '0.0', b: 1 }, '10': { k: '1.3' }, '11': { k: '1.55' } } },
    },
  };
  const w = sportMarkets(ev, 'soccer').find((m) => m.spec.type === 'winner' && !m.spec.period);
  assert.deepEqual(w?.lay, { a: 1.55, b: null, draw: 1.3 });
});

test('mercados da consulta do jogo: 1º tempo, 1º quarto, 1º set, ambas marcam no 1º tempo e kills', () => {
  const desc = (sport: string) => ({ ...event('1', '1').desc!, sport });
  const ou = { '12': { k: '1.9' }, '13': { k: '1.9' } };
  const hcp = { '1714': { k: '1.8' }, '1715': { k: '2.0' } };
  const x12 = { '1': { k: '2.1' }, '2': { k: '9' }, '3': { k: '2.2' } };
  const keys = (list: ReturnType<typeof sportMarkets>) => list.map((m) => `${m.spec.type}:${m.spec.line ?? ''}@${m.spec.period ?? ''}`).sort();

  const nfl = sportMarkets(
    {
      desc: desc('16'),
      markets: {
        '60': { '': x12 },
        '66': { 'hcp=-3.5': hcp },
        '68': { 'total=21.5': ou },
        '235': { 'quarternr=1': x12, 'quarternr=2': x12 },
        '236': { 'quarternr=1|total=9.5': ou, 'quarternr=2|total=13.5': ou },
        '303': { 'quarternr=1|hcp=-0.5': hcp, 'quarternr=3|hcp=-1.5': hcp },
      },
    },
    'american_football',
  );
  assert.deepEqual(keys(nfl), ['handicap:-0.5@q1', 'handicap:-3.5@h1', 'result3:@h1', 'result3:@q1', 'total:21.5@h1', 'total:9.5@q1'], 'só o 1º quarto entra');

  const tennis = sportMarkets(
    { desc: desc('5'), markets: { '202': { 'setnr=2': { '4': { k: '1.5' }, '5': { k: '2.4' } } }, '203': { 'setnr=1|hcp=-2.5': hcp }, '204': { 'setnr=1|total=9.5': ou, 'setnr=2|total=8.5': ou } } },
    'tennis',
  );
  assert.deepEqual(keys(tennis), ['handicap:-2.5@set1', 'total:9.5@set1'], 'vencedor do 2º set não vira o do 1º');

  const soccer = sportMarkets({ desc: desc('1'), markets: { '75': { '': { '74': { k: '4.5' }, '76': { k: '1.15' } } } } }, 'soccer');
  assert.deepEqual(keys(soccer), ['btts:@h1']);
  assert.deepEqual(keys(sportMarkets({ desc: desc('117'), markets: { '186': { '': { '4': { k: '1.5' }, '5': { k: '2.5' } } } } }, 'mma')), ['winner:@']);

  const kills = lineMarkets({ desc: desc('111'), markets: { '726': { 'mapnr=1|total=48.5': ou, 'mapnr=1|total=49': ou } } });
  assert.deepEqual(kills.map((m) => m.spec), [{ type: 'map_kills_total', line: 48.5, map: 1 }]);
});

test('extras: consulta do jogo entra, delta atualiza, recomeço não apaga, suspensão e corrente rompida param', async () => {
  const store = new OddsStore();
  const desc = { ...event('1', '1').desc!, sport: '1', scheduled: Math.floor(Date.now() / 1000) + 3600 };
  const x12 = (b?: number) => ({ '1': { '': { '1': { k: '2.3', ...(b ? { b } : {}) }, '2': { k: '3.4' }, '3': { k: '2.7' } } } });
  const btts = (y: string, n: string) => ({ '29': { '': { '74': { k: y }, '76': { k: n } } } });
  const feed = fakeFeed('https://api3.test', () => ({ events: { e1: { desc, markets: x12() } } }));
  feed.details = () => ({ desc, markets: { ...x12(), ...btts('1.8', '1.95'), '11': { '': { '4': { k: '1.6' }, '5': { k: '2.2' } } }, '26': {} } });
  const src = source(store, 'https://api3.test', { detailsGapMs: 20 });
  const q = () => store.get('duel:e1:btts');
  try {
    src.start();
    await until(() => q()?.oddsA === 1.8 && !!store.get('duel:e1:dnb'), 'ambas marcam e empate anula vieram da consulta do jogo');
    feed.delta = { e1: { markets: btts('1.7', '2.05') } };
    await until(() => q()?.oddsA === 1.7, 'delta atualiza o extra');
    const seen = q()!.updatedAt;
    await until(() => q()!.updatedAt > seen, 'elo ok renova o extra');
    assert.equal(feed.detailCalls, 1, 'não repete a consulta antes da hora');

    // Recomeço periódico: o snapshot só tem os principais, o extra continua com o preço do delta.
    (src as unknown as { feeds: Array<{ startedAt: number }> }).feeds[1].startedAt = 1;
    await until(() => feed.restarts === 2, 'recomeçou');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(q()?.oddsA, 1.7);

    feed.delta = { e1: { markets: x12(1) } };
    await until(() => q()?.suspended === true, 'vencedor suspenso suspende os extras');
    feed.delta = { e1: { markets: { ...x12(), '29': null } } };
    await until(() => q() === undefined && store.get('duel:e1:dnb')?.suspended === false, 'null no delta tira só aquele mercado');

    // Corrente rompida (3 falhas): recomeça e só volta a confiar nos extras com nova consulta do jogo.
    feed.fail = 3;
    await until(() => feed.restarts === 3 && feed.detailCalls >= 2 && q()?.oddsA === 1.8, 'depois da corrente rompida consulta de novo');
    assert.deepEqual(feed.bad, []);
  } finally {
    src.stop();
    feed.restore();
  }
});

test('ritmo da consulta do jogo: ao vivo a cada 10 min, jogo distante mais espaçado', () => {
  const now = 1_800_000_000_000;
  const h = 3_600_000;
  assert.deepEqual([detailsRefreshMs(true, now, now), detailsRefreshMs(false, now + h, now), detailsRefreshMs(false, now + 72 * h, now)].map((x) => x / 60_000), [10, 180, 480]);
});
