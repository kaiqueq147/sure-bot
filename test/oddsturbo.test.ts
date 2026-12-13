import assert from 'node:assert/strict';
import { test } from 'node:test';
import { otGame, otLive, otMarkets, otPrematch, otSelectionSpec, parseOtPromos, type OtFixture } from '../src/sources/oddsturbo.js';

const SITE = 'https://oddsturbo.com';
const NOW = Date.parse('2026-12-09T12:00:00Z');

const prematch = {
  data: {
    live: [],
    upcoming: [
      {
        country: 'Internacional',
        leagues: [
          {
            leagueName: 'UEFA Champions League',
            fixtures: [
              {
                id: '21034220',
                home: { name: 'Real Betis' },
                away: { name: 'Como' },
                startTime: '2026-12-09T17:45:00.000Z',
                status: 'NOT_STARTED',
                isLive: false,
                sportId: 6046,
                sportName: 'Futebol',
                mainMarket: { name: 'Resultado Final', key: 'vencedor', type: 'result', outcomes: [
                  { id: 'h', name: 'Real Betis', odds: 2.35, line: null },
                  { id: 'd', name: 'Empate', odds: 3.475, line: null },
                  { id: 'a', name: 'Como', odds: 2.44, line: null },
                ] },
                spreadMarket: { type: 'spread', key: 'handicap', name: 'Handicap Asiático', line: '0.0', outcomes: [
                  { id: 's1', name: 'Real Betis 0.0', odds: 1.765, line: '0.0', handicap: '0.0' },
                  { id: 's2', name: 'Como 0.0', odds: 1.808, line: '0.0', handicap: '0.0' },
                ] },
                totalMarket: { type: 'total', key: 'total', name: 'Gols Mais/Menos', line: '3.5', outcomes: [
                  { id: 't1', name: 'Mais de 3.5', odds: 2.3, line: '3.5' },
                  { id: 't2', name: 'Menos de 3.5', odds: 1.615, line: '3.5' },
                ] },
              },
            ],
          },
        ],
      },
    ],
    today: [
      {
        country: 'EUA',
        leagues: [
          {
            leagueName: 'NBA',
            fixtures: [
              {
                id: '21160806',
                home: { name: 'Memphis Grizzlies' },
                away: { name: 'San Antonio Spurs' },
                startTime: '2026-12-09T02:30:00.000Z',
                isLive: false,
                sportId: 48242,
                sportName: 'Basquete',
                mainMarket: { key: 'vencedor', type: '12', outcomes: [
                  { id: 'm1', name: 'Memphis Grizzlies', odds: 4.188 },
                  { id: 'm2', name: 'San Antonio Spurs', odds: 1.155 },
                ] },
                spreadMarket: { type: 'spread', line: '+9.5', outcomes: [
                  { id: 'p1', name: 'Memphis Grizzlies +9.5', odds: 1.74, line: '+9.5', handicap: '+9.5' },
                  { id: 'p2', name: 'San Antonio Spurs -9.5', odds: 1.74, line: '-9.5', handicap: '-9.5' },
                ] },
                totalMarket: { type: 'total', line: '218.5', outcomes: [
                  { id: 'o1', name: 'Mais de 218.5', odds: 1.74, line: '218.5' },
                  { id: 'o2', name: 'Menos de 218.5', odds: 1.74, line: '218.5' },
                ] },
              },
            ],
          },
        ],
      },
    ],
  },
};

test('oddsturbo: modalidades por id e por nome', () => {
  assert.equal(otGame(6046), 'soccer');
  assert.equal(otGame(154919), 'mma');
  assert.equal(otGame(undefined, 'Football'), 'soccer');
  assert.equal(otGame(undefined, 'Futebol Americano'), 'american_football');
  assert.equal(otGame(undefined, 'Basketball'), 'basketball');
  assert.equal(otGame(999, 'Handebol'), null);
});

test('oddsturbo: futebol vira 1X2 e total x.5; handicap 0.0 (devolução) fica de fora', () => {
  const [betis] = otPrematch(prematch).filter((f) => f.id === '21034220');
  assert.equal(betis.league, 'UEFA Champions League');
  assert.equal(betis.country, 'Internacional');
  const m = otMarkets(betis, 'soccer');
  assert.deepEqual(m, [
    { spec: { type: 'winner' }, a: 2.35, b: 2.44, draw: 3.475 },
    { spec: { type: 'total', line: 3.5 }, a: 2.3, b: 1.615 },
  ]);
});

test('oddsturbo: basquete com handicap pela linha do mandante', () => {
  const nba = otPrematch(prematch).find((f) => f.id === '21160806')!;
  const m = otMarkets(nba, 'basketball');
  assert.deepEqual(m.find((x) => x.spec.type === 'winner'), { spec: { type: 'winner' }, a: 4.188, b: 1.155 });
  assert.deepEqual(m.find((x) => x.spec.type === 'handicap'), { spec: { type: 'handicap', line: 9.5 }, a: 1.74, b: 1.74 });
  assert.deepEqual(m.find((x) => x.spec.type === 'total'), { spec: { type: 'total', line: 218.5 }, a: 1.74, b: 1.74 });
});

test('oddsturbo: ao vivo lê os mercados principais em português', () => {
  const [j] = otLive({
    jogos: [
      {
        fi: '21126203',
        sportId: 6046,
        esporte: 'Football',
        liga: 'Primera A',
        pais: 'Colombia',
        casa: 'America de Cali',
        fora: 'Atlético Bucaramanga',
        inicio: '2026-12-09T01:15:00.000Z',
        aoVivo: true,
        principais: {
          vencedor: { nome: 'Resultado Final', tipo: 'result', opcoes: [
            { id: '1', nome: 'America de Cali', odd: 10 },
            { id: '2', nome: 'Empate', odd: 4 },
            { id: '3', nome: 'Atlético Bucaramanga', odd: 1.3 },
          ] },
          total: { nome: 'Gols Mais/Menos', tipo: 'total', linha: '2.5', opcoes: [
            { id: '4', nome: 'Mais de 2.5', odd: 2.08, linha: '2.5' },
            { id: '5', nome: 'Menos de 2.5', odd: 1.554, linha: '2.5' },
          ] },
        },
      },
    ],
  });
  assert.equal(j.live, true);
  assert.equal(j.home, 'America de Cali');
  assert.deepEqual(otMarkets(j, 'soccer'), [
    { spec: { type: 'winner' }, a: 10, b: 1.3, draw: 4 },
    { spec: { type: 'total', line: 2.5 }, a: 2.08, b: 1.554 },
  ]);
});

test('oddsturbo: turbinada vira item especial; Super Odd do resultado final vira oferta cobrível', () => {
  const fixtures: OtFixture[] = otPrematch(prematch);
  const boost = {
    id: '048771a6dc44e7aa',
    fi: '21034220',
    titulo: 'Chuva de gols',
    jogo: { casa: 'Real Betis', fora: 'Como', inicio: '2026-12-09T17:45:00.000Z', liga: 'UEFA Champions League', sportId: 6046 },
    selecoes: [
      { id: 'x1', mercado: 'Resultado Final', opcao: 'Real Betis', odd: 2.35, rotulo: 'Real Betis vence' },
      { id: 'x2', mercado: 'Ambos Marcam', opcao: 'Sim', odd: 1.444, rotulo: 'Ambos marcam' },
    ],
    preco: 6.25,
    precoTurbinado: 6.88,
    percentual: 10,
    apostaMax: 50,
    expiraEm: '2026-12-09T17:44:00.000Z',
    apostas: 1,
  };
  const superodd = {
    id: 'so1',
    selecoes: [{ id: 'h', fi: '21034220', mercado: 'Resultado Final', opcao: 'Real Betis', rotulo: 'Real Betis vence' }],
    oddNormal: 2.35,
    oddSuper: 3,
    fecha: '2026-12-09T17:40:00.000Z',
    apostaMax: 100,
  };
  const r = parseOtPromos([boost], [superodd], fixtures, SITE, NOW);
  const b = r.listings.find((l) => l.id === 'oddsturbo:boost:048771a6dc44e7aa')!;
  assert.equal(b.kind, 'special');
  assert.equal(b.odds, 6.88);
  assert.equal(b.baseOdds, 6.25);
  assert.equal(b.boostPct, 10.08);
  assert.equal(b.maxStake, 50);
  assert.equal(b.selection, 'Real Betis vence + Ambos marcam');
  assert.equal(b.url, `${SITE}/partida/21034220`);
  const s = r.listings.find((l) => l.id === 'oddsturbo:super:so1')!;
  assert.equal(s.kind, 'boost');
  assert.equal(s.coverable, true);
  assert.equal(r.offers.length, 1);
  const o = r.offers[0];
  assert.equal(o.boostedOdds, 3);
  assert.deepEqual(o.outcomes.map((x) => [x.role, x.odds]), [['home', 2.35], ['draw', 3.475], ['away', 2.44]]);
  assert.equal(o.boostedOutcomeId, 'h');
});

test('oddsturbo: Super Odd de outro mercado com o nome do time (Para Ganhar de Zero) não vira oferta', () => {
  const fixtures = otPrematch(prematch);
  const superodd = {
    id: 'so2',
    selecoes: [{ id: '21034220_86_999', fi: '21034220', mercado: 'Para Ganhar de Zero', opcao: 'Real Betis' }],
    oddNormal: 4,
    oddSuper: 5,
    fecha: '2026-12-09T17:40:00.000Z',
  };
  const r = parseOtPromos([], [superodd], fixtures, SITE, NOW);
  assert.equal(r.offers.length, 0);
  const l = r.listings.find((x) => x.id === 'oddsturbo:super:so2')!;
  assert.equal(l.market, 'Para Ganhar de Zero');
  assert.equal(l.coverable, false);
});

test('oddsturbo: promoção vencida ou de jogo começado sai', () => {
  const fixtures = otPrematch(prematch);
  const later = Date.parse('2026-12-09T18:00:00Z');
  const r = parseOtPromos(
    [{ id: 'b', precoTurbinado: 3, preco: 2.5, expiraEm: '2026-12-09T17:44:00.000Z', jogo: { inicio: '2026-12-09T17:45:00.000Z' } }],
    [{ id: 's', oddNormal: 2, oddSuper: 2.5, fecha: '2026-12-09T17:40:00.000Z', selecoes: [{ fi: '21034220' }] }],
    fixtures,
    SITE,
    later,
  );
  assert.equal(r.listings.length, 0);
});

test('oddsturbo: mercado da Super Odd com proteção nas outras casas (nomes como vêm do site)', () => {
  const f = { id: '1', home: 'Real Madrid', away: 'Osasuna', live: false } as OtFixture;
  const spec = (mercado: string, opcao: string, linha: string | null = null) => otSelectionSpec({ mercado, opcao, linha }, f, 'soccer');
  assert.deepEqual(spec('Gols Mais/Menos', 'Mais de 1.5', '1.5'), { spec: { type: 'total', line: 1.5 }, side: 'A' });
  assert.deepEqual(spec('Vencedor Do 1º Tempo', 'Real Madrid'), { spec: { type: 'result3', period: 'h1' }, side: 'A' });
  assert.deepEqual(spec('Vencedor Do 1º Tempo', 'Empate'), { spec: { type: 'result3', period: 'h1' }, side: 'D' });
  assert.deepEqual(spec('Handicap Asiático', 'Osasuna', '+1.5'), { spec: { type: 'handicap', line: -1.5 }, side: 'B' });
  assert.deepEqual(spec('Para Ambos os Times Marcarem', 'Não'), { spec: { type: 'btts' }, side: 'B' });
  assert.deepEqual(spec('Empate Anula Aposta', 'Osasuna'), { spec: { type: 'dnb' }, side: 'B' });
  // Sem proteção nas casas pareadas: só aba Promoções.
  assert.equal(spec('Para Ganhar de Zero', 'Real Madrid'), null);
  assert.equal(spec('Mais/Menos - Escanteios no 1º Tempo - Time da Casa', 'Mais de 2.5', '2.5'), null);
  assert.equal(spec('Jogador a Marcar ou Dar Assistência', 'Bruno Fernandes'), null);
  assert.equal(spec('Gols Mais/Menos', 'Mais de 2', '2'), null);
});
