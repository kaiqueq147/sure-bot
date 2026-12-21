import assert from 'node:assert/strict';
import test from 'node:test';
import { sofaGame, sofaSport, splitTeams } from '../src/bot/boostModel.js';
import { parsePlayerPick, pickSofaPlayer, playerHistory, sofaPlayed, sofaValue } from '../src/bot/playerStats.js';
import { promoMessage, type Promo } from '../.railway/discord-alerts.js';

test('lê a aposta de jogador do mercado e da seleção da casa', () => {
  assert.deepEqual(parsePlayerPick('Rebotes (incluindo Prorrogação) · Golden Boost', 'Nikola Jokic (DEN) mais 9,5', 'Basquete'), {
    sport: 'basketball', player: 'Nikola Jokic', team: 'DEN', stat: 'reb', line: 9.5, over: true,
  });
  assert.equal(parsePlayerPick('Pontos + Rebotes + Assistências', 'Luka Doncic (LAL) menos 44,5', 'Basquete')?.stat, 'pra');
  assert.equal(parsePlayerPick('Pontos + Rebotes + Assistências', 'Luka Doncic (LAL) menos 44,5', 'Basquete')?.over, false);
  assert.deepEqual(parsePlayerPick('Marcador - Florian Wirtz (LIV) · Odds Turbinadas', 'Qualq. Altura', 'Futebol'), {
    sport: 'soccer', player: 'Florian Wirtz', team: 'LIV', stat: 'g', line: 0.5, over: true,
  });
  assert.equal(parsePlayerPick('Marcador - Florian Wirtz (LIV)', 'Primeiro', 'Futebol'), null, 'primeiro marcador não dá para conferir pela média');
  assert.equal(parsePlayerPick('Jogador marcar ou dar assistência Petar Sucic · Odds Turbinadas', 'Mais de 0,5', 'Futebol')?.stat, 'ga');
  assert.equal(parsePlayerPick('Chutes a Gol - Anouar El Azzouzi (FRO)', 'Mais de 0,5', 'Futebol')?.stat, 'sog');
  assert.equal(parsePlayerPick('Jogador - Manuel Lazzari (LAZ) Total de Chutes', 'Mais de 0,5', 'Futebol')?.stat, 'shots');
  assert.deepEqual(parsePlayerPick('Total de Defesas do Goleiro (Temirlan Anarbekov) (incl. Prorrogação) · Golden Boost', 'Mais de 2,5', 'Futebol'), {
    sport: 'soccer', player: 'Temirlan Anarbekov', team: undefined, stat: 'saves', line: 2.5, over: true,
  });
  assert.equal(parsePlayerPick('Defesas do goleiro - Alisson Becker (LIV)', 'Menos de 3,5', 'Futebol')?.player, 'Alisson Becker');
  assert.equal(parsePlayerPick('Defesas do goleiro - Alisson Becker (LIV)', 'Menos de 3,5', 'Futebol')?.over, false);
  assert.equal(parsePlayerPick('Total de gols', 'Mais de 3,5', 'Futebol'), null);
  assert.equal(parsePlayerPick('3pt conseguidos (incluindo Prorrogação) · Golden Boost', 'Isaiah Joe (DET) mais 1,5', 'basketball')?.stat, '3pm');
  assert.equal(parsePlayerPick('Vencedor do encontro', 'Real Madrid', 'Futebol'), null);
});

test('Sofascore: valor da estatística, quem jogou e o jogador certo', () => {
  assert.equal(sofaValue({ points: 30, rebounds: 5, assists: 6 }, 'pra'), 41);
  assert.equal(sofaValue({ minutesPlayed: 90 }, 'g'), 0, 'o Sofascore omite o que deu zero');
  assert.equal(sofaValue({ saves: 4, minutesPlayed: 90 }, 'saves'), 4);
  assert.equal(sofaPlayed({ minutesPlayed: 0, rating: 6 }), false);
  assert.equal(sofaPlayed({ secondsPlayed: 2044 }), true);
  const hits = [
    { type: 'player', entity: { id: 1, name: 'Nikola Jokić', team: { nameCode: 'DEN', sport: { slug: 'basketball' } } } },
    { type: 'player', entity: { id: 2, name: 'Nikola Jokić', team: { nameCode: 'KLS', sport: { slug: 'football' } } } },
  ];
  assert.equal(pickSofaPlayer(hits, { sport: 'basketball', player: 'Nikola Jokic', team: 'DEN', stat: 'reb', line: 9.5, over: true })?.id, 1);
  assert.equal(pickSofaPlayer(hits, { sport: 'soccer', player: 'Nikola Jokic', stat: 'g', line: 0.5, over: true })?.id, 2);
  const h = playerHistory('Jokić', { sport: 'basketball', player: 'x', stat: 'reb', line: 9.5, over: true }, [10, 5, 12, 9, 13].map((value, i) => ({ value, at: 5 - i, opp: 'X', home: true })));
  assert.equal(h.hits, 3);
  assert.equal(h.n, 5);
  assert.equal(h.label, 'rebotes');
});

test('times pelo Sofascore: esporte, nomes do jogo e placar visto por cada time', () => {
  assert.equal(sofaSport('Futebol'), 'football');
  assert.equal(sofaSport('Tênis'), 'tennis');
  assert.equal(sofaSport('Tênis de mesa'), null);
  assert.equal(sofaSport('Futebol Americano'), 'american-football');
  assert.deepEqual(splitTeams('Real Ávila CF vs. Real Madrid'), ['Real Ávila CF', 'Real Madrid']);
  assert.deepEqual(splitTeams('Jannik Sinner - Alexander Zverev'), ['Jannik Sinner', 'Alexander Zverev']);
  const e = { id: 1, startTimestamp: 100, homeTeam: { id: 1, name: 'Natus Vincere' }, awayTeam: { id: 2, name: 'FURIA' }, homeScore: { current: 1 }, awayScore: { current: 3 } };
  assert.deepEqual(sofaGame(e, 'FURIA'), { for: 3, against: 1, home: false, at: 100_000, opp: 'Natus Vincere' });
  assert.deepEqual(sofaGame(e, 'Natus Vincere'), { for: 1, against: 3, home: true, at: 100_000, opp: 'FURIA' });
});

test('alerta do Discord mostra o jogo a jogo do jogador no lugar dos times', () => {
  const promo: Promo = {
    id: '1', book: 'trunfo', bookName: 'Trunfo', eventName: 'Denver Nuggets vs. Atlanta Hawks', market: 'Rebotes', selection: 'Nikola Jokic (DEN) mais 9,5', odds: 1.5, url: 'https://x',
    analysis: {
      verdict: 'neutra', p: 0.6, pMarket: 0.75, pHist: 0.6, histGames: 20, ev: 0, notes: ['Nikola Jokić: mais de 9,5 rebotes em 12 dos últimos 20 jogos (média 10,4)'],
      form: {
        home: 'DV', away: 'VV', homeName: 'Hawks', awayName: 'Nuggets', last: { home: [{ for: 1, against: 0, home: true, at: 0 }], away: [] },
        player: { name: 'Nikola Jokić', label: 'rebotes', line: 9.5, over: true, hits: 12, n: 20, avg: 10.4, games: [{ at: Date.UTC(2026, 11, 16, 15), opp: 'POR', home: false, value: 5 }, { at: Date.UTC(2026, 11, 13, 15), opp: 'SAC', home: true, value: 13 }] },
      },
    },
  };
  const f = promoMessage(promo, { promoOdds: [1.5], mentionHere: false, publicUrl: 'https://herosures.app' }).embeds[0].fields;
  const pl = f.find((x) => x.name.startsWith('Nikola Jokić · rebotes'))!;
  assert.equal(pl.name, 'Nikola Jokić · rebotes (mais de 9,5)');
  assert.match(pl.value, /^Bateu \*\*12 de 20\*\* · média 10,4/);
  assert.match(pl.value, /❌ \*\*5\*\* @ POR · 16\/12/);
  assert.match(pl.value, /✅ \*\*13\*\* vs SAC · 13\/12/);
  assert.ok(!f.some((x) => x.name.startsWith('Hawks')), 'sem os times quando é aposta de jogador');
});

test('siglas da Altenar no basquete: Reb.-Ast, Pts.-Reb.-Ast, Pts.+Reb., Reb.', () => {
  const sel = 'AJ Dybantsa (WAS) mais 7,5';
  assert.deepEqual(parsePlayerPick('Reb.-Ast', sel, 'Basquete'), { sport: 'basketball', player: 'AJ Dybantsa', team: 'WAS', stat: 'ra', over: true, line: 7.5 });
  assert.equal(parsePlayerPick('Reb.-Ast · Odds Turbinadas', sel, 'Basquete')?.stat, 'ra');
  assert.equal(parsePlayerPick('Pts.-Reb.-Ast', sel, 'Basquete')?.stat, 'pra');
  assert.equal(parsePlayerPick('Pts.+Reb.', sel, 'Basquete')?.stat, 'pr');
  assert.equal(parsePlayerPick('Pts.-Ast', sel, 'Basquete')?.stat, 'pa');
  assert.equal(parsePlayerPick('Reb.', sel, 'Basquete')?.stat, 'reb');
});
