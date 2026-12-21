import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, condValue, count, gameRec, mentioned, parseLeg, parseQuery, pickSofaTeams, type Cond, type GameRec, type SofaComment, type SofaIncident } from '../src/bot/marketHistory.js';
import { parsePlayerPick, pickSofaPlayer } from '../src/bot/playerStats.js';
import type { SofaEvent, SofaEventStats } from '../src/sources/sofascore.js';

const T: [string, string] = ['Frosinone', 'Lazio'];
const leg = (market: string, selection: string, teams = T, sport = 'football') => parseLeg(market, selection, teams, sport);

/** Jogo visto pelo time da casa da aposta: placar final, 1º tempo e estatísticas [casa, fora]. */
const game = (ft: [number, number], h1: [number, number], extra: GameRec['v'] = {}): GameRec => ({
  at: 0,
  home: true,
  opp: 'X',
  v: { 'score:ft': ft, 'score:h1': h1, 'score:h2': [ft[0] - h1[0], ft[1] - h1[1]], ...extra },
});
const hit = (c: Cond | null, g: GameRec) => {
  assert.ok(c, 'mercado lido');
  return check(c, g);
};

test('times citados: nome inteiro primeiro, depois palavra só de um', () => {
  assert.equal(mentioned('Total Chutes a Gol Lazio', T), 1);
  assert.equal(mentioned('New Orleans Pelicans', ['Washington Wizards', 'New York Knicks']), null);
  assert.equal(mentioned('Manchester City vence', ['Manchester City', 'Manchester United']), 0);
  assert.equal(mentioned('Inter', ['Lecce', 'Inter Milan']), 1);
});

test('mercados de time: chutes, escanteios, cartões, totais do time e do jogo', () => {
  const g = game([2, 1], [1, 0], { 'sot:ft': [6, 3], 'shots:ft': [14, 9], 'corners:ft': [5, 4], 'cards:ft': [2, 3] });
  assert.equal(hit(leg('Total (mais/menos) Chutes a Gol Lazio · Golden Boost', 'Menos de 7,5'), g), true); // Lazio 3
  assert.equal(hit(leg('Total (mais/menos) Chutes 1', 'Mais de 15,5'), g), true); // jogo: 23
  assert.equal(hit(leg('Total de escanteios · Golden Boost', 'Mais de 8,5'), g), true); // 9
  assert.equal(hit(leg('Total de cartões', 'Mais de 5,5'), g), false); // 5
  assert.equal(hit(leg('Frosinone Total de gols', 'Mais de 1.5'), g), true);
  assert.equal(hit(leg('Total de gols', 'Mais de 2,5'), g), true);
  assert.equal(hit(leg('Ambas equipes marcam', 'Não'), g), false);
});

test('resultado, placar exato, tempos, intervalo/final, handicap e dupla chance', () => {
  const g = game([2, 1], [1, 0]);
  assert.equal(hit(leg('Vencedor do encontro', 'Frosinone'), g), true);
  assert.equal(hit(leg('1x2', 'Empate'), g), false);
  assert.equal(hit(leg('Resultado Correto · Odds Turbinadas', '2:1'), g), true);
  assert.equal(hit(leg('1º tempo - resultado exato', '1:0'), g), true);
  assert.equal(hit(leg('Placar exato: Intervalo / Final · Odds Turbinadas', '1:0 2:1'), g), true);
  assert.equal(hit(leg('Intervalo/final do jogo', 'Frosinone/Frosinone'), g), true);
  assert.equal(hit(leg('1 para vencer ambos tempos · Odds Turbinadas', 'Sim'), g), false); // 2º tempo 1x1
  assert.equal(hit(leg('Lazio para vencer ambos os tempos', 'Sim'), g), false);
  assert.equal(hit(leg('Frosinone para marcar em ambos os tempos', 'Sim'), g), true);
  assert.equal(hit(leg('Multiresultados', '2:1, 2:0 ou 3:0'), g), true);
  assert.equal(hit(leg('1x2 e ambas equipes marcam', '1 e sim'), g), true);
  assert.equal(hit(leg('Handicap asiático', 'Lazio +1,5'), g), true); // −1 + 1,5 > 0
  assert.equal(hit(leg('Handicap', 'Frosinone -1,5'), g), false);
  assert.equal(hit(leg('Dupla chance', 'Lazio ou Empate'), g), false);
  assert.equal(leg('Handicap asiático', 'Lazio +0,25'), null, 'linha de quarto paga metade');
  assert.equal(leg('Resultado Correto', 'Outro'), null);
  assert.equal(leg('Primeiro a marcar', 'Lazio'), null);
});

test('combos: pernas do mesmo jogo juntas, jogadores à parte, múltipla por jogo', () => {
  const q = parseQuery(
    'Criar aposta (3 seleções) · Odds Turbinadas',
    'Vencedor do encontro: Nottingham Forest + Nottingham Forest - Total de Gols: Menos de 1,5 + Chutes a Gol - Igor Jesus (NFO): Mais de 0,5',
    'Nottingham Forest vs. Everton',
    'football',
  )!;
  assert.equal(q.team.length, 2);
  assert.deepEqual(q.players.map((x) => [x.pick.player, x.pick.stat]), [['Igor Jesus', 'sog']]);
  assert.equal(q.unknown.length, 0);

  const m = parseQuery(
    'Múltipla (4 seleções)',
    'Vencedor: Oklahoma City Thunder + Vencedor: New York Knicks + Vencedor: Orlando Magic + Vencedor: New Orleans Pelicans',
    'Charlotte Hornets x Oklahoma City Thunder + Washington Wizards x New York Knicks + Brooklyn Nets x Orlando Magic + New Orleans Pelicans x Sacramento Kings',
    'basketball',
  )!;
  assert.deepEqual(
    m.team.map((x) => x.teams[0]),
    ['Charlotte Hornets', 'Washington Wizards', 'Brooklyn Nets', 'New Orleans Pelicans'],
  );

  // Prop de jogador que não dá para ler nunca vira total do jogo.
  const tent = parseQuery('Tentativas de Arremessos de 3 Pontos Mais de/Menos de (incluindo Prorrogação)', 'Kenrich Williams (OKC) mais 3,5', 'Charlotte Hornets vs. Oklahoma City Thunder', 'basketball')!;
  assert.deepEqual([tent.team.length, tent.unknown.length], [0, 1]);
  const so = parseQuery('Super Odd (3 seleções)', 'FC Bayern Munich + Inter Milan + Lazio', 'FC Bayern Munich vs SV Werder Bremen', 'football')!;
  assert.deepEqual(so.team.map((x) => x.teams), [['FC Bayern Munich', 'SV Werder Bremen'], ['Inter Milan', null], ['Lazio', null]]);

  const same = parseQuery('Super Odd (2 seleções)', 'Inter Milan + Mais de 2.5', 'Lecce vs Inter Milan', 'football')!;
  assert.equal(same.team.length, 2);
  assert.ok(same.team.every((x) => x.teams[1] === 'Inter Milan'));

  const dup = parseQuery('Super Odd (2 seleções)', 'Mais de 2.5 gols e ambos marcam: sim + Mais de 2.5 gols e ambos marcam: sim', 'Energie Cottbus vs Holstein Kiel', 'football')!;
  assert.equal(dup.unknown.length, 2, 'pernas iguais são de jogos que o nome não diz');

  const nba = parseQuery(
    'Criar aposta (2 seleções)',
    'Vencedor: Los Angeles Lakers + Pontos do jogador (incluindo Prorrogação) Luka Doncic 34.5: Luka Doncic Mais de 34.5',
    'Minnesota Timberwolves vs Los Angeles Lakers',
    'basketball',
  )!;
  assert.equal(nba.team.length, 1);
  assert.deepEqual(nba.players.map((x) => [x.pick.player, x.pick.stat, x.pick.line]), [['Luka Doncic', 'pts', 34.5]]);
});

test('jogador: formatos da fut365 e sigla com espaço', () => {
  assert.deepEqual(parsePlayerPick('Marcador Michael Olise · Bayern Munich', 'A qualquer momento Michael Olise', 'Futebol'), { sport: 'soccer', player: 'Michael Olise', stat: 'g', line: 0.5, over: true });
  assert.equal(parsePlayerPick('Chutes a Gol - Nicolas Paz Martinez ( COM)', 'Mais de 0,5', 'Futebol')?.player, 'Nicolas Paz Martinez');
});

test('jogo do Sofascore: lado do time, 90 minutos, tempos e estatísticas (cartões somam o vermelho)', () => {
  const e = {
    id: 1,
    startTimestamp: 1_765_000_000,
    homeTeam: { id: 7, name: 'Lazio' },
    awayTeam: { id: 3, name: 'Frosinone' },
    homeScore: { current: 3, normaltime: 2, period1: 1, period2: 1 },
    awayScore: { current: 2, normaltime: 2, period1: 0, period2: 2 },
  } as SofaEvent;
  const st: SofaEventStats = {
    statistics: [
      {
        period: 'ALL',
        groups: [
          { statisticsItems: [{ key: 'totalShotsOnGoal', homeValue: 15, awayValue: 9 }, { key: 'cornerKicks', homeValue: 6, awayValue: 2 }] },
          { statisticsItems: [{ key: 'yellowCards', homeValue: 2, awayValue: 3 }, { key: 'redCards', homeValue: 0, awayValue: 1 }] },
        ],
      },
    ],
  };
  const g = gameRec(e, 3, 'football', st)!;
  assert.equal(g.home, false);
  assert.deepEqual(g.v['score:ft'], [2, 2], 'futebol conta os 90 minutos');
  assert.deepEqual(g.v['score:h1'], [0, 1]);
  assert.deepEqual(g.v['shots:ft'], [9, 15]);
  assert.deepEqual(g.v['cards:ft'], [4, 2]);
  // Jogo do Frosinone (casa na aposta): escanteios da Lazio = os do adversário (6)
  const c = leg('Total de escanteios Lazio', 'Mais de 5,5');
  assert.deepEqual(count(c!, [g]), { k: 1, n: 1 });
  // Mesmo jogo como se fosse do visitante da aposta: o dono do jogo vira "a" (Frosinone, 2 escanteios)
  assert.deepEqual(count(c!, [g], true), { k: 0, n: 1 });
  assert.equal(gameRec(e, 99, 'football', st), null, 'time que não jogou');
});

test('busca do Sofascore: time principal masculino, nome igual só se relevante, jogador pelo melhor encaixe', () => {
  const team = (name: string, gender: string, score: number, sport = 'football') => ({ type: 'team', score, entity: { id: score, name, gender, sport: { slug: sport } } });
  const bayern = [
    team('FC Bayern München', 'M', 241768),
    team('FC Bayern München', 'F', 36933),
    team('Bayern München', 'M', 22455, 'basketball'),
    team('Bayern München II', 'M', 14375),
    team('FC Bayern München U19', 'M', 13660),
    team('FC Bayern Munich Legends', 'M', 3248),
    team('Bayern Munich Pinar FC', 'M', 1492),
  ];
  assert.deepEqual(pickSofaTeams(bayern, 'Bayern Munich', 'football').map((t) => t.name), ['FC Bayern München', 'Bayern Munich Pinar FC']);
  const koln = [team('1. FC Köln', 'M', 41510), team('FC Viktoria Köln', 'M', 13266), team('1. FC Cologne', 'M', 2715)];
  assert.equal(pickSofaTeams(koln, '1. FC Cologne', 'football')[0]!.name, '1. FC Köln', 'homônimo pouco seguido não passa na frente');
  assert.equal(pickSofaTeams([team('Lazio', 'M', 900), team('Lazio', 'F', 50)], 'Lazio Women', 'football')[0]!.id, 50);

  const player = (name: string) => ({ type: 'player', entity: { id: name.length, name, team: { sport: { slug: 'football' } } } });
  const soccer = (p: string) => ({ sport: 'soccer' as const, player: p, stat: 'g' as const, line: 0.5, over: true });
  const hits = [player('Gabriel Sadrak de Carvalho Muniz'), player('Rodrigo Muniz')];
  assert.deepEqual(pickSofaPlayer(hits, soccer('Rodrigo Muniz Carvalho')), { id: 13, name: 'Rodrigo Muniz', rank: 1, teamId: undefined });
  assert.equal(pickSofaPlayer([player('Noni Madueke')], soccer('Chukwunonso Madueke'))?.rank, 2);
  assert.equal(pickSofaPlayer([player('Kai Havertz')], soccer('Chukwunonso Madueke')), null);
});

test('janela de minutos: lê "de 0:00 a 14:59" e conta escanteio (narração), gol e cartão (lances) pelo minuto', () => {
  const T2: [string, string] = ['Barcelona', 'Villarreal'];
  assert.deepEqual(leg('15 minutos - Barcelona total de escanteios batidos de 0:00 a 14:59', 'Mais de 0,5', T2), { k: 'cmp', stat: 'corners', per: 'w0-15', who: 'h', op: 'gt', v: 0.5 });
  assert.deepEqual(leg('15 minutos - Total de escanteios de 15:00 a 29:59', 'Menos de 1,5', T2), { k: 'cmp', stat: 'corners', per: 'w15-30', who: 'sum', op: 'lt', v: 1.5 });
  assert.deepEqual(leg('Escanteios 1-15 min', 'Mais de 1,5', T2), { k: 'cmp', stat: 'corners', per: 'w0-15', who: 'sum', op: 'gt', v: 1.5 });
  assert.deepEqual(leg('10 minutos - Total de gols de 0:00 a 9:59', 'Mais de 0,5', T2), { k: 'cmp', stat: 'score', per: 'w0-10', who: 'sum', op: 'gt', v: 0.5 });
  assert.equal(leg('15 minutos - Total de chutes de 0:00 a 14:59', 'Mais de 1,5', T2), null, 'chute não tem minuto no Sofascore');
  assert.equal(leg('Próximo escanteio', 'Barcelona', T2), null);

  // Barcelona visitante. Narração: o isHome do escanteio é de quem CEDEU.
  const comments: SofaComment[] = [
    { type: 'cornerKick', isHome: true, time: 14, periodName: '1ST' }, // escanteio do Barcelona (visitante) aos 13:xx
    { type: 'cornerKick', isHome: false, time: 3, periodName: '1ST' }, // do mandante
    { type: 'cornerKick', isHome: true, time: 16, periodName: '1ST' }, // do Barcelona, fora da janela
    { type: 'cornerKick', isHome: true, time: 47, periodName: '1ST' }, // acréscimo do 1º tempo: fora
    { type: 'offside', isHome: false, time: 5, periodName: '1ST' },
  ];
  // Lances vêm do fim para o começo; o gol contra do mandante conta para o Barcelona pelo placar.
  const incidents: SofaIncident[] = [
    { incidentType: 'card', incidentClass: 'yellow', isHome: true, time: 20 },
    { incidentType: 'goal', incidentClass: 'ownGoal', isHome: true, time: 9, homeScore: 0, awayScore: 1 },
    { incidentType: 'period', time: 45 },
  ];
  const ev = {
    id: 1, startTimestamp: 0, homeTeam: { id: 10, name: 'Villarreal' }, awayTeam: { id: 20, name: 'FC Barcelona' },
    homeScore: { current: 0 }, awayScore: { current: 1 }, status: { type: 'finished' },
  } as SofaEvent;
  const g = gameRec(ev, 20, 'football', null, { comments, incidents })!;
  assert.deepEqual(g.tl?.corners, [[14, 0], [3, 1], [16, 0]]);
  assert.deepEqual(g.tl?.offsides, [[5, 0]], 'impedimento: isHome é do time que fez');
  assert.deepEqual(g.tl?.score, [[9, 0]]);
  assert.deepEqual(g.tl?.cards, [[20, 1]]);
  const barcaCorner15 = leg('15 minutos - Barcelona total de escanteios batidos de 0:00 a 14:59', 'Mais de 0,5', T2)!;
  assert.equal(check(barcaCorner15, g), true, 'o 14 (13:xx) entra; o 16 não');
  assert.equal(condValue(leg('15 minutos - Total de escanteios de 0:00 a 14:59', 'Mais de 0,5', T2) as never, g), 2);
  assert.equal(check(leg('10 minutos - Barcelona total de gols de 0:00 a 9:59', 'Mais de 0,5', T2)!, g), true);
  // Jogo sem narração (liga sem narração no Sofascore): não entra na conta de escanteio por minuto.
  assert.equal(check(barcaCorner15, gameRec(ev, 20, 'football', null, { comments: [], incidents })!), undefined);
});
