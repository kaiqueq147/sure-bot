import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveBoard, type LiveBet, type LiveItem } from '../src/bot/liveBoard.js';
import { sofaTimer } from '../src/bot/liveProgress.js';
import { Sofascore, type SofaEvent } from '../src/sources/sofascore.js';
import type { HttpClient } from '../src/sources/impit.js';
import { parseNats, setPath, SofaLive } from '../src/sources/sofaLive.js';

test('cronômetro: quarto do basquete descendo (parado e correndo) e minutos do futebol subindo', () => {
  const now = 1_000_000 * 1000;
  const nowS = now / 1000;
  const basket = (running: boolean) =>
    sofaTimer(
      {
        status: { type: 'inprogress', description: '4th quarter' },
        lastPeriod: 'period4',
        time: { played: 2588, periodLength: 720, totalPeriodCount: 4, overtimeLength: 300, clockRunning: running, playedLastUpdatedTimestamp: nowS - 10, clockRunningLastUpdatedTimestamp: nowS - 20 },
      },
      now,
    );
  // 4º quarto começa em 2160 s: jogou 428 s dele, faltam 292 (correndo: mais 10 s desde a leitura).
  assert.deepEqual(basket(false), { mode: 'down', secs: 292, running: false });
  assert.deepEqual(basket(true), { mode: 'down', secs: 282, running: true });
  const foot = sofaTimer({ status: { type: 'inprogress', description: '2nd half' }, time: { currentPeriodStartTimestamp: nowS - 600, initial: 2700 } }, now);
  assert.deepEqual(foot, { mode: 'up', secs: 3300, running: true });
  assert.deepEqual(sofaTimer({ status: { type: 'inprogress', description: 'Halftime' }, time: { currentPeriodStartTimestamp: nowS - 60, initial: 2700 } }, now), { mode: 'up', secs: 2700, running: false });
  assert.equal(sofaTimer({ status: { type: 'finished', description: 'Ended' }, time: { played: 2880, periodLength: 720 } }, now), undefined);
});

test('websocket do Sofascore: lê o NATS em pedaços e aplica a mudança no jogo semeado', () => {
  const got: string[] = [];
  let pings = 0;
  const body = '{"homeScore.current":95,"id":7}';
  const raw = `INFO {}\r\nMSG sport.basketball 1 ${body.length}\r\n${body}\r\nPING\r\n`;
  let rest = parseNats(raw.slice(0, 30), (_s, b) => got.push(b), () => pings++);
  rest = parseNats(rest + raw.slice(30), (_s, b) => got.push(b), () => pings++);
  assert.deepEqual(got, [body]);
  assert.equal(pings, 1);
  assert.equal(rest, '');

  const o: Record<string, unknown> = {};
  setPath(o, 'time.played', 10);
  assert.deepEqual(o, { time: { played: 10 } });

  const feed = new SofaLive('ws://nunca');
  const changes: number[] = [];
  feed.onChange((id) => changes.push(id));
  feed.apply({ id: 7, 'homeScore.current': 1 }); // não semeado: ignora
  feed.seed({ id: 7, startTimestamp: 0, homeTeam: { id: 1, name: 'A' }, awayTeam: { id: 2, name: 'B' }, homeScore: { current: 90 } });
  feed.apply(JSON.parse(body) as Record<string, unknown>);
  assert.equal(feed.event(7)?.homeScore?.current, 95);
  assert.deepEqual(changes, [7]);
});

test('quadro ao vivo: acha o jogo, manda o andamento e depois só o que mudou', async () => {
  const ev: SofaEvent & Record<string, unknown> = {
    id: 50,
    startTimestamp: 0,
    homeTeam: { id: 1, name: 'Toronto Raptors' },
    awayTeam: { id: 2, name: 'Golden State Warriors' },
    homeScore: { current: 100 },
    awayScore: { current: 99 },
    status: { type: 'inprogress', description: '4th quarter' },
  };
  const lineups = { home: { players: [{ player: { name: 'Jakob Poeltl' }, statistics: { minutesPlayed: 30, points: 8, rebounds: 9, assists: 2 } }] }, away: { players: [] } };
  const sofa = {
    get: async (path: string) => (path.includes('events/live') ? (listCalls++, { events: [ev] }) : path.includes('lineups') ? lineups : null),
  } as unknown as Sofascore;
  const feed = new SofaLive('ws://nunca');
  feed.watchSports = () => undefined; // sem rede no teste
  let listCalls = 0;
  const bets: LiveBet[] = [
    { listingId: 'p', eventName: 'Toronto Raptors vs. Golden State Warriors', market: 'Reb.-Ast', selection: 'Jakob Poeltl (TOR) mais 12,5', score: null, sport: 'Basquete', pick: null },
    { listingId: 't', eventName: 'Toronto Raptors vs. Golden State Warriors', market: 'Total de pontos', selection: 'Mais de 200,5', score: null, sport: 'Basquete', pick: { kind: 'total', over: true, line: 200.5 } },
  ];
  const pushed: LiveItem[][] = [];
  const decided: string[] = [];
  const board = new LiveBoard(() => bets, sofa, feed, (_u, items) => pushed.push(items), { refreshMs: 3_600_000, lineupsMs: 0, onDecided: (items) => decided.push(...items.map((i) => i.listingId)) });
  board.watch(new Set([1])); // já atualiza sozinho
  // O placar sai na hora; a estatística do jogador chega logo depois (lineups).
  const textOf = (id: string) => pushed.flat().filter((i) => i.listingId === id).at(-1)?.live?.text;
  for (let i = 0; i < 100 && !textOf('p'); i++) await new Promise((r) => setTimeout(r, 5));
  const first = [...new Map(pushed.flat().map((i) => [i.listingId, i])).values()];
  assert.equal(first.find((i) => i.listingId === 'p')?.live?.text, '11 de 13 rebotes + assistências · faltam 2');
  assert.equal(first.find((i) => i.listingId === 't')?.live?.text, '199 de 201 pontos · faltam 2');
  assert.equal(board.board(1).length, 2);

  // Cesta da casa: o placar muda e só a aposta de total muda de texto... e a do jogador também (lineups).
  pushed.length = 0;
  lineups.home.players[0]!.statistics.assists = 4;
  feed.apply({ id: 50, 'homeScore.current': 102 });
  await new Promise((r) => setTimeout(r, 20));
  const after = new Map(pushed.flat().map((i) => [i.listingId, i.live?.text]));
  assert.equal(after.get('t'), '201 pontos · já bateu');
  assert.equal(after.get('p'), '13 rebotes + assistências · já bateu');
  // As duas bateram: hora de conferir na casa (uma vez só).
  assert.deepEqual(decided.sort(), ['p', 't']);

  // Nada mudou: não manda de novo.
  pushed.length = 0;
  feed.apply({ id: 50, 'changes.changeTimestamp': 1 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pushed.length, 0);
  assert.equal(decided.length, 2);

  // Jogo já achado: a lista ao vivo (pesada) não é baixada de novo.
  assert.equal(listCalls, 1);
  await board.refresh();
  assert.equal(listCalls, 1);
  board.watch(new Set());
});

test('Sofascore: pede com If-None-Match e o 304 reaproveita o que já tinha', async () => {
  const sent: Array<Record<string, string> | undefined> = [];
  let n = 0;
  const http = {
    get: async (_url: string, headers?: Record<string, string>) => {
      sent.push(headers);
      return n++ === 0 ? { status: 200, text: '{"v":1}', etag: 'W/"a"' } : { status: 304, text: '', etag: 'W/"a"' };
    },
  } as unknown as HttpClient;
  const s = new Sofascore(http, 'chave');
  (s as unknown as { token: unknown }).token = { jwt: 'jwt', exp: Date.now() + 3_600_000 };
  assert.deepEqual(await s.get('event/1/lineups', 0), { v: 1 });
  assert.equal(sent[0]?.['if-none-match'], undefined);
  assert.deepEqual(await s.get('event/1/lineups', 0), { v: 1 });
  assert.equal(sent[1]?.['if-none-match'], 'W/"a"');
});

test('quadro ao vivo: escanteio do time de 0:00 a 14:59 pela narração (bateu = green na hora; janela passou = red)', async () => {
  const now = Math.floor(Date.now() / 1000);
  const ev: SofaEvent & Record<string, unknown> = {
    id: 70,
    startTimestamp: now - 600,
    homeTeam: { id: 1, name: 'FC Barcelona' },
    awayTeam: { id: 2, name: 'Villarreal' },
    homeScore: { current: 0 },
    awayScore: { current: 0 },
    status: { type: 'inprogress', description: '1st half' },
    time: { currentPeriodStartTimestamp: now - 600, initial: 0 },
  };
  let comments: unknown[] = [{ type: 'cornerKick', isHome: true, time: 4, periodName: '1ST', id: 1 }]; // do Villarreal
  const sofa = {
    get: async (path: string) => (path.includes('events/live') ? { events: [ev] } : null),
    eventComments: async () => comments,
    eventIncidents: async () => [],
  } as unknown as Sofascore;
  const feed = new SofaLive('ws://nunca');
  feed.watchSports = () => undefined;
  const bets: LiveBet[] = [
    { listingId: 'c', eventName: 'Barcelona vs. Villarreal', market: '15 minutos - Barcelona total de escanteios batidos de 0:00 a 14:59', selection: 'Mais de 0,5', score: null, sport: 'Futebol', pick: null },
  ];
  const pushed: LiveItem[] = [];
  const decided: string[] = [];
  const board = new LiveBoard(() => bets, sofa, feed, (_u, items) => pushed.push(...items), { refreshMs: 3_600_000, statsMs: 0, lineupsMs: 0, onDecided: (it) => decided.push(...it.map((i) => `${i.listingId}:${i.live?.state}`)) });
  const last = () => pushed.filter((i) => i.listingId === 'c').at(-1)?.live;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  };
  board.watch(new Set([1]));
  await until(() => !!last()?.text);
  assert.equal(last()?.text, '0 de 1 escanteio do Barcelona até 14:59 · falta 1');
  assert.equal(last()?.state, 'behind');

  // A narração traz o escanteio do Barcelona aos 11:xx: green na hora.
  comments = [{ type: 'cornerKick', isHome: false, time: 12, periodName: '1ST', id: 2 }, ...comments];
  feed.apply({ id: 70, 'changes.changeTimestamp': 1 });
  await until(() => last()?.state === 'won');
  assert.equal(last()?.text, '1 escanteio do Barcelona · já bateu');
  assert.deepEqual(decided, ['c:won']);
  board.watch(new Set());

  // Outra aposta (mesmo mercado), mas a narração já passou dos 15 minutos sem escanteio do Barcelona: red.
  comments = [{ type: 'freeKickWon', isHome: true, time: 17, periodName: '1ST', id: 3 }, { type: 'cornerKick', isHome: true, time: 4, periodName: '1ST', id: 1 }];
  bets[0] = { ...bets[0]!, listingId: 'c2' };
  pushed.length = 0;
  const board2 = new LiveBoard(() => bets, sofa, new SofaLive('ws://nunca'), (_u, items) => pushed.push(...items), { refreshMs: 3_600_000, statsMs: 0, lineupsMs: 0 });
  (board2 as unknown as { feed: SofaLive }).feed.watchSports = () => undefined;
  board2.watch(new Set([1]));
  await until(() => pushed.some((i) => i.live?.state === 'lost'));
  assert.equal(pushed.filter((i) => i.listingId === 'c2').at(-1)?.live?.text, '0 escanteios do Barcelona · a janela acabou');
  board2.watch(new Set());
});

test('basquete: aposta de jogador avisa quando ele entra e sai da quadra (inPlay do Sofascore)', async () => {
  const ev: SofaEvent & Record<string, unknown> = {
    id: 60,
    startTimestamp: 0,
    homeTeam: { id: 1, name: 'Toronto Raptors' },
    awayTeam: { id: 2, name: 'Golden State Warriors' },
    homeScore: { current: 50 },
    awayScore: { current: 48 },
    status: { type: 'inprogress', description: '2nd quarter' },
  };
  const p = { player: { name: 'Jakob Poeltl' }, inPlay: false as boolean | undefined, statistics: { secondsPlayed: 600, points: 8, rebounds: 9, assists: 2 } };
  const lineups = { home: { players: [p] }, away: { players: [] } };
  const sofa = { get: async (path: string) => (path.includes('events/live') ? { events: [ev] } : path.includes('lineups') ? lineups : null) } as unknown as Sofascore;
  const feed = new SofaLive('ws://nunca');
  feed.watchSports = () => undefined;
  const bets: LiveBet[] = [{ listingId: 'p', eventName: 'Toronto Raptors vs. Golden State Warriors', market: 'Reb.-Ast', selection: 'Jakob Poeltl (TOR) mais 12,5', score: null, sport: 'Basquete', pick: null }];
  const pushed: LiveItem[][] = [];
  const board = new LiveBoard(() => bets, sofa, feed, (_u, items) => pushed.push(items), { refreshMs: 3_600_000, lineupsMs: 0 });
  board.watch(new Set([1]));
  const last = () => pushed.flat().filter((i) => i.listingId === 'p').at(-1)?.live?.court;
  const settle = () => new Promise((r) => setTimeout(r, 25));
  for (let i = 0; i < 100 && last() === undefined; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(last(), 'off', 'no banco');

  // Entrou em quadra: o Sofascore marca inPlay e a próxima busca de lineups manda a mudança.
  pushed.length = 0;
  p.inPlay = true;
  feed.apply({ id: 60, 'homeScore.current': 52 });
  await settle();
  assert.equal(last(), 'on');

  // Sem mudança nenhuma: não manda de novo.
  pushed.length = 0;
  feed.apply({ id: 60, 'changes.changeTimestamp': 1 });
  await settle();
  assert.equal(pushed.length, 0);

  // Saiu: avisa.
  p.inPlay = false;
  feed.apply({ id: 60, 'homeScore.current': 54 });
  await settle();
  assert.equal(last(), 'off');

  // Intervalo: a informação deixa de valer e o selo some.
  p.inPlay = true;
  feed.apply({ id: 60, 'status.description': 'Halftime' });
  await settle();
  assert.equal(last(), undefined);
  board.watch(new Set());
});

test('basquete: jogador na lista de desfalques aparece como fora do jogo (a casa anula)', async () => {
  const ev: SofaEvent & Record<string, unknown> = {
    id: 61,
    startTimestamp: 0,
    homeTeam: { id: 1, name: 'Denver Nuggets' },
    awayTeam: { id: 2, name: 'Los Angeles Lakers' },
    homeScore: { current: 36 },
    awayScore: { current: 33 },
    status: { type: 'inprogress', description: '2nd quarter' },
  };
  const lineups = {
    home: { players: [{ player: { name: 'Nikola Jokić' }, statistics: { secondsPlayed: 600, points: 10 } }], missingPlayers: [] },
    away: { players: [{ player: { name: 'Austin Reaves' }, statistics: { secondsPlayed: 500, points: 5 } }], missingPlayers: [{ player: { name: 'Luka Dončić', shortName: 'L. Dončić' } }] },
  };
  const sofa = { get: async (path: string) => (path.includes('events/live') ? { events: [ev] } : path.includes('lineups') ? lineups : null) } as unknown as Sofascore;
  const feed = new SofaLive('ws://nunca');
  feed.watchSports = () => undefined;
  const bets: LiveBet[] = [
    { listingId: 'd', eventName: 'Denver Nuggets vs. LA Lakers', market: 'Pontos (incluindo Prorrogação)', selection: 'Luka Doncic (LAL) mais 29,5', score: null, sport: 'Basquete', pick: null },
    { listingId: 'j', eventName: 'Denver Nuggets vs. LA Lakers', market: 'Pontos (incluindo Prorrogação)', selection: 'Nikola Jokic (DEN) mais 29,5', score: null, sport: 'Basquete', pick: null },
  ];
  const pushed: LiveItem[][] = [];
  const board = new LiveBoard(() => bets, sofa, feed, (_u, items) => pushed.push(items), { refreshMs: 3_600_000, lineupsMs: 0 });
  board.watch(new Set([1]));
  const textOf = (id: string) => pushed.flat().filter((i) => i.listingId === id).at(-1)?.live?.text;
  for (let i = 0; i < 100 && !textOf('d')?.includes('fora do jogo'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(textOf('d'), 'L. Dončić está fora do jogo (desfalque) · a casa costuma anular a aposta');
  assert.equal(textOf('j'), '10 de 30 pontos · faltam 20', 'quem joga segue normal');
  board.watch(new Set());
});

test('quadro ao vivo: times trocados no Sofascore, placar e vencedor saem na ordem da casa', async () => {
  const ev: SofaEvent & Record<string, unknown> = {
    id: 51,
    startTimestamp: 0,
    homeTeam: { id: 1, name: 'New York Knicks' },
    awayTeam: { id: 2, name: 'Boston Celtics' },
    homeScore: { current: 61 },
    awayScore: { current: 54 },
    status: { type: 'inprogress', description: '2nd quarter' },
  };
  const sofa = { get: async (path: string) => (path.includes('events/live') ? { events: [ev] } : null) } as unknown as Sofascore;
  const feed = new SofaLive('ws://nunca');
  feed.watchSports = () => undefined; // sem rede no teste
  const bets: LiveBet[] = [{ listingId: 'w', eventName: 'Boston Celtics vs. New York Knicks', market: 'Vencedor', selection: 'Boston Celtics', score: null, sport: 'Basquete', pick: { kind: 'winner', side: 'home' } }];
  const pushed: LiveItem[] = [];
  const board = new LiveBoard(() => bets, sofa, feed, (_u, items) => pushed.push(...items), { refreshMs: 3_600_000, lineupsMs: 0 });
  board.watch(new Set([1]));
  for (let i = 0; i < 100 && !pushed.at(-1)?.live; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(pushed.at(-1)?.live?.score, '54:61');
  assert.equal(pushed.at(-1)?.live?.text, 'perdendo por 7');
  board.watch(new Set());
});
