import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoostBot } from '../src/bot/BoostBot.js';
import { BotStore } from '../src/bot/BotStore.js';
import type { BotSite, EventDetails } from '../src/bot/altenarBet.js';
import {
  BoostAnalyzer,
  beatsHistory,
  rejectReason,
  minOddsFor,
  classifyPick,
  evaluate,
  historyProbability,
  marketProbability,
  parseFunfacts,
  settlePick,
  sofaSport,
  teamGames,
  teamSeason,
  type LrTable,
  type PastGame,
} from '../src/bot/boostModel.js';
import type { HttpClient, HttpResponse } from '../src/sources/impit.js';
import type { PromoListing } from '../src/types.js';

test('regra do bot: 80%+ no histórico, 10+ jogos, odd que paga e jogador lido de verdade', () => {
  const m = (o: object) => ({ pHist: 0.85, histGames: 20, p: 0.75, form: null, ...o });
  const b = { odds: 1.5, selection: 'Mais de 2,5' };
  assert.equal(rejectReason(b, m({}), 80), null);
  assert.match(rejectReason(b, m({ pHist: 0.799 }), 80)!, /bateu 79,9%/);
  assert.match(rejectReason(b, m({ histGames: 5 }), 80)!, /só 5 jogos/);
  assert.match(rejectReason(b, m({ p: 0.66 }), 80)!, /não paga/, '66% × 1,50 = 0,99');
  assert.match(rejectReason(b, undefined, 80)!, /sem histórico/);
  // Análise antiga que leu o jogador como total do jogo (98% falso): não pega.
  assert.match(rejectReason({ odds: 1.5, selection: 'Isaiah Joe (DET) mais 1,5' }, m({ pHist: 0.98 }), 80)!, /sem histórico/);
});

test('corte usa a frequência crua: time com 16 de 20 é 80%, como o jogador', () => {
  const games = Array.from({ length: 20 }, (_, k) => ({ for: k < 16 ? 2 : 0, against: 1, home: true, at: k }));
  const h = historyProbability({ kind: 'total', over: true, line: 2.5 }, { name: 'A', games }, { name: 'B', games })!;
  assert.equal(h.hit, 0.8);
  assert.ok(h.p < 0.8, 'a chance da mistura segue suavizada');
});

test('odd maior que 100/% de acerto das stats', () => {
  assert.equal(beatsHistory(1.5, 0.67), true);
  assert.equal(beatsHistory(1.5, 0.66), false, '66% pede mais de 1,515');
  assert.equal(beatsHistory(1.5, 2 / 3), false, 'igual não conta');
  assert.equal(beatsHistory(2.1, 0.5), true);
  assert.equal(beatsHistory(1.5, null), false, 'sem histórico, não pega');
  assert.equal(beatsHistory(1.5, 0), false);
  assert.equal(minOddsFor(0.8), 1.25);
  assert.equal(minOddsFor(0), null);
});

test('classifica vencedor, total e ambas marcam; props e linhas asiáticas ficam sem histórico', () => {
  assert.deepEqual(classifyPick('Vencedor do encontro', 'Valencia', 1), { kind: 'winner', side: 'home' });
  assert.deepEqual(classifyPick('Vencedor (incluindo Prorrogação)', 'Portland', 3), { kind: 'winner', side: 'away' });
  assert.deepEqual(classifyPick('Resultado Final', 'Empate'), { kind: 'winner', side: 'draw' });
  assert.deepEqual(classifyPick('Total de gols', 'Mais de 2,5', 12, '2.5'), { kind: 'total', over: true, line: 2.5 });
  assert.deepEqual(classifyPick('Total', 'Menos de 221,5', 13), { kind: 'total', over: false, line: 221.5 });
  assert.equal(classifyPick('Total de gols', 'Mais de 1,25', 12, '1.25'), null);
  assert.deepEqual(classifyPick('Ambas equipes marcam', 'Não'), { kind: 'btts', yes: false });
  assert.equal(classifyPick('Ambas equipes marcam 100 (incluindo Prorrogação)', 'Sim'), null);
  assert.equal(classifyPick('Marcador - Aimar Blazquez (VAL) · Odds Turbinadas', 'Qualq. Altura'), null);
  assert.equal(classifyPick('1º Tempo - Vencedor', 'Valencia', 1), null);
});

const DETAILS: EventDetails = {
  id: 1,
  name: 'A vs. B',
  markets: [
    { id: 10, name: 'Vencedor do encontro', desktopOddIds: [[101], [102], [103]] },
    { id: 20, name: 'Total de gols', desktopOddIds: [[201, 202], [203, 204]] },
    { id: 30, name: 'Marcador - Fulano', desktopOddIds: [[301]] },
  ],
  odds: [
    { id: 101, typeId: 1, name: 'A', price: 2 },
    { id: 102, typeId: 2, name: 'Empate', price: 3.4 },
    { id: 103, typeId: 3, name: 'B', price: 3.8 },
    { id: 201, typeId: 12, name: 'Mais de 1,5', price: 1.3, sv: '1.5' },
    { id: 202, typeId: 13, name: 'Menos de 1,5', price: 3.4, sv: '1.5' },
    { id: 203, typeId: 12, name: 'Mais de 2,5', price: 1.9, sv: '2.5' },
    { id: 204, typeId: 13, name: 'Menos de 2,5', price: 1.9, sv: '2.5' },
    { id: 301, typeId: 1, name: 'Qualq. Altura', price: 3 },
  ],
};

test('probabilidade do mercado tira a margem e só compara odds da mesma linha', () => {
  const w = marketProbability(DETAILS, 101)!;
  const book = 1 / 2 + 1 / 3.4 + 1 / 3.8;
  assert.ok(w.fair);
  assert.ok(Math.abs(w.p - 0.5 / book) < 1e-9);
  const t = marketProbability(DETAILS, 203)!;
  assert.ok(Math.abs(t.p - 0.5) < 1e-9, 'Mais/Menos de 2,5 a 1,90 cada = 50%');
  const one = marketProbability(DETAILS, 301)!;
  assert.equal(one.fair, false);
  assert.ok(Math.abs(one.p - 1 / 3 / 1.08) < 1e-9);
});

const g = (f: number, a: number, i: number): PastGame => ({ for: f, against: a, home: i % 2 === 0, at: 1_000_000 - i });

test('histórico conta quantas vezes a aposta bateu e mistura com o mercado', () => {
  const home = { name: 'A', games: [g(2, 1, 0), g(3, 0, 1), g(1, 1, 2), g(0, 1, 3), g(2, 2, 4), g(4, 1, 5)] };
  const away = { name: 'B', games: [g(0, 2, 0), g(1, 3, 1), g(1, 1, 2), g(2, 1, 3), g(0, 0, 4), g(1, 2, 5)] };
  const win = historyProbability({ kind: 'winner', side: 'home' }, home, away)!;
  // A venceu 3 de 6, B perdeu 3 de 6 -> (3+0.4)/7 cada
  assert.ok(Math.abs(win.p - 3.4 / 7) < 1e-9);
  assert.deepEqual(win.notes, ['A venceu 3 de 6', 'B perdeu 3 de 6']);
  const over = historyProbability({ kind: 'total', over: true, line: 2.5 }, home, away)!;
  // A: 3,3,2,1,4,5 -> 4 acima; B: 2,4,2,3,0,3 -> 3 acima
  assert.ok(Math.abs(over.p - (4.5 / 7 + 3.5 / 7) / 2) < 1e-9);
  const btts = historyProbability({ kind: 'btts', yes: true }, home, away)!;
  assert.ok(btts.p > 0 && btts.p < 1);

  // Fun facts (20 jogos) valem mais que a tabela curta.
  const fun = parseFunfacts(['A has won 15 out of the last 20 matches.', 'B has lost 12 out of the last 20 matches.', 'The average number of points for team A in the last 20 matches is 112.9.'], ['A', 'B']);
  assert.deepEqual(fun.A, { won: 15, of: 20, avgFor: 112.9 });
  const w20 = historyProbability({ kind: 'winner', side: 'home' }, { ...home, fun: fun.A }, { ...away, fun: fun.B })!;
  assert.equal(w20.n, 20);

  const e = evaluate(2.3, 0.45, { p: 0.55, n: 20, notes: [] });
  assert.ok(Math.abs(e.p! - (0.6 * 0.45 + 0.4 * 0.55)) < 1e-9);
  // O veredito vem só do histórico e da odd: boa se odd > 100/% de acerto.
  assert.equal(e.verdict, 'boa', '2,30 × 55% = 1,27');
  assert.equal(evaluate(1.5, 0.5, { p: 0.7, n: 10, notes: [] }).verdict, 'boa', '70% > 66,7% (100/1,5)');
  assert.equal(evaluate(1.5, 0.5, { p: 0.62, n: 10, notes: [] }).verdict, 'neutra', '62% não paga a odd 1,50, mas chega perto');
  assert.equal(evaluate(1.5, 0.5, { p: 100 / 150, n: 10, notes: [] }).verdict, 'neutra', 'exatamente 100/y não é maior');
  assert.equal(evaluate(1.2, 0.5, { p: 0.7, n: 10, notes: [] }).verdict, 'neutra', 'odd 1,20 pede mais de 83,3%');
  assert.equal(evaluate(3, 0.5, { p: 0.5, n: 10, notes: [] }).verdict, 'boa', 'odd alta paga 50%');
  assert.equal(evaluate(1.5, 0.5, { p: 0.5, n: 10, notes: [] }).verdict, 'fraca', '50% na odd 1,50');
  assert.equal(evaluate(2, 0.5, null).verdict, null, 'sem histórico, sem nota');
});

test('tabela da liga: jogos do time antes do jogo e números da temporada', () => {
  const table: LrTable = {
    tables: [
      {
        columns: [{ short: 'P' }, { short: 'W' }, { short: 'D' }, { short: 'L' }, { short: 'Goals' }, { short: 'PTS' }],
        data: {
          total: [
            {
              name: 'Valencia',
              columns: ['16', '4', '5', '7', '18:24', '17'],
              matches: [
                { type: 'past', start_date: '2026-12-01T00:00:00Z', score: '2:1', home_team: 'Valencia', away_team: 'X' },
                { type: 'past', start_date: '2026-12-08T00:00:00Z', score: '0:3', home_team: 'Y', away_team: 'Valencia' },
                { type: 'past', start_date: '2026-12-20T00:00:00Z', score: '1:1', home_team: 'Valencia', away_team: 'Z' },
                { type: 'upcoming', start_date: '2026-12-25T00:00:00Z', score: null, home_team: 'Valencia', away_team: 'W' },
              ],
            },
          ],
        },
      },
    ],
  };
  const games = teamGames(table, 'valencia', Date.parse('2026-12-19T00:00:00Z'));
  assert.deepEqual(
    games.map((x) => [x.for, x.against, x.home]),
    [
      [3, 0, false],
      [2, 1, true],
    ],
  );
  assert.deepEqual(teamSeason(table, 'Valencia'), { played: 16, won: 4, drawn: 5, lost: 7, scored: 18, conceded: 24 });
  // Sem lista de jogos: usa a temporada (Poisson).
  const s = { played: 16, won: 4, drawn: 5, lost: 7, scored: 18, conceded: 24 };
  const h = historyProbability({ kind: 'total', over: true, line: 2.5 }, { name: 'V', games: [], season: s }, { name: 'E', games: [], season: s })!;
  assert.ok(h.p > 0.3 && h.p < 0.7);
  const w = historyProbability({ kind: 'winner', side: 'home' }, { name: 'V', games: [], season: s }, { name: 'E', games: [], season: s })!;
  assert.equal(w.n, 16);
});

test('confere o resultado: vencedor, total (linha inteira devolve) e ambas marcam', () => {
  assert.equal(settlePick({ kind: 'winner', side: 'home' }, 2, 1), true);
  assert.equal(settlePick({ kind: 'winner', side: 'draw' }, 2, 1), false);
  assert.equal(settlePick({ kind: 'total', over: true, line: 2.5 }, 2, 1), true);
  assert.equal(settlePick({ kind: 'total', over: true, line: 3 }, 2, 1), null);
  assert.equal(settlePick({ kind: 'btts', yes: false }, 2, 0), true);
});

const SITE: BotSite = { book: 'br365', name: 'BR365', siteUrl: 'https://br365.io', apiBase: 'https://api.test', integration: '24games2', widgetBase: 'https://widget.test/' };

const listing = (over: Partial<PromoListing> = {}): PromoListing => ({
  id: 'br365:77:101',
  book: 'br365',
  kind: 'boost',
  eventName: 'A vs. B',
  market: 'Vencedor do encontro',
  selection: 'A',
  baseOdds: 2,
  odds: 2.3,
  coverable: true,
  url: 'https://br365.io/sports#/event/1',
  startTime: Date.now() + 3_600_000,
  updatedAt: Date.now(),
  ...over,
});

/** Widget + 24liveresults falsos (o jogo já terminou 2 x 1 quando `ended`). */
function fakeSources(state: { ended: boolean }) {
  const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body) });
  const jwt = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.y`;
  const table = {
    tables: [
      {
        columns: [{ short: 'P' }, { short: 'W' }, { short: 'L' }],
        data: {
          total: ['A', 'B'].map((name, k) => ({
            name,
            columns: ['10', '5', '5'],
            matches: Array.from({ length: 6 }, (_, i) => ({ type: 'past', start_date: `2026-11-0${i + 1}T00:00:00Z`, score: k ? '0:1' : '2:0', home_team: name, away_team: 'Z' })),
          })),
        },
      },
    ],
  };
  const http = {
    placed: [] as string[],
    async get(url: string) {
      if (url.includes('GetEventDetails')) return ok(DETAILS);
      if (url.includes('my-matches-source')) return ok([555]);
      if (url.includes('/match/555'))
        return ok({
          data: {
            id: 555,
            season_id: 9,
            sport_code_name: 'soccer',
            start_date: '2026-12-01T00:00:00Z',
            code_state: state.ended ? 'ended' : 'not_started',
            participants: [
              { id: 1, type: 'home_team', name: 'A' },
              { id: 2, type: 'away_team', name: 'B' },
            ],
            score: state.ended ? { home_team: 2, away_team: 1, home_team_normal_time: 2, away_team_normal_time: 1 } : {},
          },
        });
      if (url.includes('/table/9')) return ok(table);
      if (url.includes('/bonus/balance')) return ok({ data: { balance: 50 } });
      return { status: 404, text: '' };
    },
    async post(url: string, body: string) {
      if (url.endsWith('/auth/login')) return ok({ data: { accessToken: 'site-jwt' } });
      if (url.endsWith('/sportsbook/altenar/session')) return ok({ data: { token: 'alt' } });
      if (url.endsWith('WidgetAuth/SignIn')) return ok({ accessToken: jwt });
      if (url.endsWith('widget/placeWidget')) {
        const b = JSON.parse(body) as { betMarkets: Array<{ odds: Array<{ id: number }> }>; stakes: number[] };
        http.placed.push(String(b.betMarkets[0]!.odds[0]!.id));
        return ok({ bets: [{ id: 1, status: 0, totalStake: b.stakes[0] }] });
      }
      return { status: 404, text: '' };
    },
  };
  return http;
}

const DETAILS_BOOSTED: EventDetails = { ...DETAILS, odds: DETAILS.odds!.map((o) => (o.id === 101 || o.id === 203 ? { ...o, boostInfo: { id: 1, price: o.id === 101 ? 2.3 : 2.1 } } : o)) };

async function idle(bot: BoostBot) {
  for (let i = 0; i < 200 && (bot as unknown as { running: boolean }).running; i++) await new Promise((r) => setTimeout(r, 5));
}

test('modo manual só aposta o que foi escolhido; a análise pelo histórico filtra', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const state = { ended: false };
  const http = fakeSources(state);
  const get = http.get.bind(http);
  http.get = async (url: string) => (url.includes('GetEventDetails') ? { status: 200, text: JSON.stringify(DETAILS_BOOSTED) } : get(url));
  const list = [listing(), listing({ id: 'br365:78:203', market: 'Total de gols', selection: 'Mais de 2,5', baseOdds: 1.9, odds: 2.1 })];
  const analyzer = new BoostAnalyzer(http as unknown as HttpClient, () => ({ base: 'https://widget.test/', integration: '24games2', siteUrl: 'https://br365.io' }));
  const bot = new BoostBot(store, [SITE], () => list, () => http as unknown as HttpClient, { intervalMs: 60_000, retryMs: 300_000, maxAttempts: 3, probeStake: 10, floorOdds: 1.01, modelIntervalMs: 0 }, analyzer);

  await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  bot.saveSettings(1, { enabled: true, acceptTerms: true, mode: 'manual' });
  await idle(bot);
  assert.equal(http.placed.length, 0, 'manual: nada sem escolha');

  await bot.modelTick();
  await idle(bot);
  const view = bot.view(1);
  assert.equal(view.open.length, 2);
  const win = view.open.find((o) => o.listingId === 'br365:77:101')!;
  assert.equal(win.analysis?.verdict, 'boa', 'A vence sempre, B perde sempre, odd 2,3 sobre 2,0');
  assert.match(win.analysis!.notes[0]!, /A venceu 6 de 6/);

  assert.ok('error' in bot.pick(1, { listingId: 'br365:nao-existe' }));
  assert.deepEqual(bot.pick(1, { listingId: 'br365:77:101' }), { ok: true, picked: true, botOff: false });
  await idle(bot);
  assert.deepEqual(http.placed, ['101'], 'só a escolhida');

  // Automático com filtro do modelo: a outra (total) só entra se for boa.
  bot.saveSettings(1, { mode: 'auto', modelFilter: true });
  await idle(bot);
  const total = store.model('br365:78:203')!;
  assert.equal(http.placed.includes('203'), rejectReason({ odds: total.odds, selection: total.selection }, total, 80) === null);

  store.close();
});

test('histórico pelo Sofascore: game "soccer" é futebol, não eSports', async () => {
  const sport = (name: string) => ({ slug: name });
  const teams: Record<string, number> = { Frosinone: 1, Lazio: 2 };
  // 1 = Frosinone (casa, 2x1), 2 = Lazio (casa, 1x1)
  const ev = (id: number, k: number) => ({
    id: id * 100 + k,
    status: { type: 'finished' },
    startTimestamp: 1_765_000_000 - k * 86_400,
    homeTeam: { id, name: id === 1 ? 'Frosinone' : 'Lazio' },
    awayTeam: { id: 50 + k, name: `Rival ${k}` },
    homeScore: { current: id === 1 ? 2 : 1, period1: 1, period2: id === 1 ? 1 : 0 },
    awayScore: { current: 1, period1: 0, period2: 1 },
  });
  const sofa = {
    search: async (q: string) => [
      { type: 'team', entity: { id: teams[q], name: q, sport: sport('football') } },
      { type: 'team', entity: { id: 99, name: q, sport: sport('esports') } },
    ],
    teamEvents: async (id: number) => (id === 99 ? [] : Array.from({ length: 8 }, (_, k) => ev(id, k))),
    eventStats: async () => null,
  };
  const an = new BoostAnalyzer({} as HttpClient, () => undefined, sofa as never);
  const l = { id: 'x', book: 'br365', eventName: 'Frosinone vs. Lazio', sport: 'Futebol', game: 'soccer', market: 'Ambas equipes marcam', selection: 'Sim', odds: 1.5 } as unknown as PromoListing;
  const r = await an.marketHistory(l);
  assert.ok(r?.hist, 'achou o histórico');
  assert.equal(r.hist.n, 8);
  assert.match(r.notes[0]!, /Frosinone 8 de 8 · Lazio 8 de 8/);
  assert.equal(r.form?.home, 'VVVVV');
  assert.equal(r.form?.away, 'EEEEE');
  assert.equal(sofaSport('american_football'), 'american-football');
  assert.equal(sofaSport('Futebol Americano'), 'american-football');
  assert.equal(sofaSport('soccer'), 'football');
});

test('fila do modelo: a aumentada nova passa na frente das vencidas e dos "Criar aposta"', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const list: PromoListing[] = [
    listing({ id: 'br365:1:1', market: 'Criar aposta (2 seleções)', selection: 'A vence + Mais de 2,5' }),
    listing({ id: 'br365:2:2' }),
    listing({ id: 'br365:3:3', market: 'Total de gols', selection: 'Mais de 2,5', odds: 2.1 }),
  ];
  const order: string[] = [];
  const analyzer = {
    analyze: async (l: PromoListing) => {
      order.push(l.id);
      return { listingId: l.id, eventId: 1, pick: null, odds: l.odds, baseOdds: null, pMarket: null, pHist: null, histGames: 0, p: null, ev: null, verdict: null, notes: [], lrId: null, sport: null, at: Date.now() };
    },
  };
  const bot = new BoostBot(store, [SITE], () => list, () => ({}) as HttpClient, { intervalMs: 60_000, retryMs: 300_000, maxAttempts: 3, probeStake: 10, floorOdds: 1.01, modelIntervalMs: 0 }, analyzer as unknown as BoostAnalyzer);
  // A 2 já foi analisada há mais de 20 min (vencida); a 1 é combo; a 3 é nova.
  await bot.modelTick(Date.now(), 1);
  order.length = 0;
  await bot.modelTick(Date.now(), 3);
  assert.deepEqual(order, ['br365:3:3', 'br365:1:1'], 'nova simples, depois o combo; a recém-analisada não volta');
  await bot.modelTick(Date.now() + 25 * 60_000, 3);
  assert.equal(order.length, 5, 'depois de 20 min as três voltam');
  store.close();
});

test('alertAnalyses dá o mesmo que alertAnalysis promoção a promoção', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const now = Date.now();
  const list: PromoListing[] = [
    listing({ id: 'br365:1:1' }), // modelo com a odd de agora
    listing({ id: 'br365:2:2', odds: 2.5 }), // modelo com outra odd: aberta, vai analisar de novo
    listing({ id: 'br365:3:3', startTime: now - 60_000 }), // começou: fora das abertas
    listing({ id: 'br365:4:4', market: 'Criar aposta (2 seleções)', selection: 'A vence + Mais de 2,5' }),
    listing({ id: 'br365:5:5' }), // nunca analisada
    listing({ id: 'outra:6:6', book: 'outra' as PromoListing['book'] }), // casa fora do bot
  ];
  const model = (l: PromoListing, odds: number) => ({
    listingId: l.id, eventId: 1, pick: null, odds, baseOdds: null, pMarket: null, pHist: null, histGames: 0, p: 0.5, ev: 0.1, verdict: 'boa' as const,
    notes: [], lrId: null, sport: null, at: now, form: null, site: l.book, eventName: l.eventName, market: l.market, selection: l.selection, startTime: l.startTime ?? null,
  });
  store.saveModel(model(list[0], list[0].odds));
  store.saveModel(model(list[1], 2.3));
  store.saveModel(model(list[2], 2.0));
  const analyzer = { analyze: async () => null };
  const bot = new BoostBot(store, [SITE], () => list, () => ({}) as HttpClient, { intervalMs: 60_000, retryMs: 300_000, maxAttempts: 3, probeStake: 10, floorOdds: 1.01, modelIntervalMs: 0 }, analyzer as unknown as BoostAnalyzer);
  const one = list.map((l) => bot.alertAnalysis(l, now));
  assert.deepEqual(bot.alertAnalyses(list, now), one);
  assert.deepEqual(one.map((a) => (a === 'pending' || a === null ? a : 'modelo')), ['modelo', 'pending', 'modelo', null, 'pending', null]);
  store.close();
});
