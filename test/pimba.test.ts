import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { PimbaSource, pimbaGame, pimbaListings, pimbaMarkets, pimbaPhrase, pimbaTeams, pimbaUrl, type PbEvent, type PbMarket } from '../src/sources/pimba.js';
import type { HttpClient } from '../src/sources/impit.js';

// Respostas reais de /listing/tournaments-with-events e /events/main-markets, reduzidas.
const fulham: PbEvent = { eventId: '5815064', sportId: '1', sportSlug: 'football', regionName: 'England', regionSlug: 'england', tournamentName: 'Premier League', tournamentSlug: 'premier-league', eventSlug: 'fulham-vs-arsenal', startTime: 1798659000000, participants: [{ qualifier: 'away', fullName: 'Arsenal' }, { qualifier: 'home', fullName: 'Fulham' }] };
const o = (outcomeTypeId: string, odds: number, specifiers = '', status = 'UNSPECIFIED') => ({ outcomeTypeId, odds, specifiers, status });
const mk = (marketTypeId: string, outcomes: ReturnType<typeof o>[], marketStatus = 'ACTIVE'): PbMarket => ({ marketTypeId, marketStatus, outcomes });
const w1x2 = mk('77', [o('3', 5.5), o('18', 4.1), o('34', 1.62)]);

test('futebol: mandante pelo qualifier, link do jogo, 1X2 com a dupla chance como lay', () => {
  assert.equal(pimbaGame(fulham), 'soccer');
  assert.deepEqual(pimbaTeams(fulham), ['Fulham', 'Arsenal']);
  assert.equal(pimbaUrl('https://pimba.io', fulham), 'https://pimba.io/sport/football/england/premier-league/fulham-vs-arsenal-5815064');
  assert.deepEqual(pimbaMarkets('1', [w1x2, mk('23', [o('4', 2.3), o('19', 1.23), o('35', 1.15)])]), [
    { spec: { type: 'winner' }, a: 5.5, b: 1.62, draw: 4.1, lay: { a: 1.15, b: 2.3, draw: 1.23 }, suspended: false },
  ]);
});

test('futebol: total, ambas marcam, empate anula e 1º tempo; linha inteira e de quarto ficam de fora', () => {
  assert.deepEqual(
    pimbaMarkets('1', [
      mk('100', [o('62', 1.8, '+1'), o('58', 2, '-1')]),
      mk('103', [o('2', 1.75, '2.5'), o('16', 2.1, '2.5')]),
      mk('119', [o('6', 1.75), o('21', 2)]),
      mk('360', [o('3', 3.8), o('34', 1.27)]),
      mk('76', [o('3', 5.5), o('18', 2.4), o('34', 2.1)]),
      mk('112', [o('62', 1.68, '+0.5'), o('58', 2.05, '-0.5')]),
      mk('3', [o('2', 1.6, '1.25'), o('16', 2.2, '1.25')]),
    ]),
    [
      { spec: { type: 'total', line: 2.5 }, a: 1.75, b: 2.1, suspended: false },
      { spec: { type: 'btts' }, a: 1.75, b: 2, suspended: false },
      { spec: { type: 'dnb' }, a: 3.8, b: 1.27, suspended: false },
      { spec: { type: 'result3', period: 'h1' }, a: 5.5, b: 2.1, draw: 2.4, suspended: false },
      { spec: { type: 'handicap', period: 'h1', line: 0.5 }, a: 1.68, b: 2.05, suspended: false },
    ],
  );
});

test('eSports: a linha do handicap sai do resultado do mandante; mapas 1 e 2', () => {
  const lec: PbEvent = { eventId: '1', sportId: '92', regionName: 'League of Legends', tournamentName: 'LEC 2027 Winter' };
  assert.equal(pimbaGame(lec), 'lol');
  assert.deepEqual(pimbaMarkets('92', [mk('53025', [o('114841', 2, '+1.5'), o('114840', 1.8, '-1.5')]), mk('52840', [o('114841', 1.85), o('114840', 1.8)])]), [
    { spec: { type: 'handicap', line: 1.5 }, a: 2, b: 1.8, suspended: false },
    { spec: { type: 'map', line: 2 }, a: 1.85, b: 1.8, suspended: false },
  ]);
});

test('ao vivo: mercado suspenso e seleção fechada', () => {
  assert.deepEqual(pimbaMarkets('2', [mk('151', [o('3', 0.99, '', 'CLOSED'), o('34', 15)], 'SUSPENDED')]), [{ spec: { type: 'winner' }, a: null, b: 15, suspended: true }]);
});

test('virtuais e ligas simuladas de fora; boxe separado de MMA', () => {
  assert.equal(pimbaGame({ ...fulham, regionName: 'E-Football', tournamentName: 'E-Soccer Battle (E) - 8 mins play' }), null);
  assert.equal(pimbaGame({ eventId: '1', sportId: '26', regionName: 'CS2', tournamentName: 'CS 2. Berserk League' }), null);
  assert.equal(pimbaGame({ eventId: '1', sportId: '17', regionName: 'International', tournamentName: 'UFC' }), 'mma');
  assert.equal(pimbaGame({ eventId: '1', sportId: '17', regionName: 'International', tournamentName: 'Fights' }), 'boxing');
  assert.equal(pimbaGame({ ...fulham, isOutright: true }), null);
});

test('Super Odds: combinação traduzida, com o link do jogo; a que já começou some', () => {
  const card = { id: '57566', eventName: 'Fulham VS Arsenal', eventStartDate: 2000, name: ['Pau Victor to Score', 'Both Teams to Score', 'Result: Arsenal'], basicOdds: 4, oddsBoost: 5 };
  const find = (a: string, b: string) => (a === 'Fulham' && b === 'Arsenal' ? { event: fulham, game: 'soccer' as const, teams: ['Fulham', 'Arsenal'] as [string, string] } : undefined);
  const [p] = pimbaListings([card], find, 'https://pimba.io', 1000);
  assert.equal(p!.selection, 'Pau Victor marca + Ambas marcam + Resultado: Arsenal');
  assert.equal(p!.boostPct, 25);
  assert.equal(p!.coverable, false);
  assert.match(p!.url, /fulham-vs-arsenal-5815064$/);
  assert.equal(pimbaListings([card], find, 'https://pimba.io', 3000).length, 0);
  assert.equal(pimbaPhrase('Braga: Over 1 Corners in 1st Half'), 'Braga: mais de 1 escanteios no 1º tempo');
});

test('fonte: grava o pré-jogo, passa para ao vivo e tira do store o jogo que acabou', async () => {
  let live = false;
  let pre = true;
  const listing = (on: boolean) => ({ tournaments: on ? [{ events: [fulham] }] : [] });
  const http = {
    reset: async () => undefined,
    get: async (url: string) => {
      const body = url.includes('/sports?')
        ? { sports: live ? [{ id: '1' }] : [] }
        : url.includes('sportService=LIVE')
          ? listing(live)
          : url.includes('sportService=PREMATCH')
            ? listing(pre)
            : url.includes('main-markets')
              ? { data: [{ eventMarkets: { '5815064': w1x2 } }] }
              : { betCards: [] };
      return { status: 200, text: JSON.stringify(body) };
    },
  } as unknown as HttpClient;
  const store = new OddsStore();
  const src = new PimbaSource(store, { siteUrl: 'https://pimba.io', sports: ['1'], liveIntervalMs: 5, prematchIntervalMs: 60_000, boostsIntervalMs: 60_000, http });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok());
  };
  src.start();
  try {
    await until(() => store.byBook('pimba').length === 1);
    assert.ok(store.get('pimba:5815064')!.ttlMs);
    live = true;
    await until(() => store.get('pimba:5815064')?.ttlMs === undefined);
    live = false;
    pre = false;
    await until(() => store.byBook('pimba').length === 0);
  } finally {
    src.stop();
  }
});
