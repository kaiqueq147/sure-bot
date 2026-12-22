import assert from 'node:assert/strict';
import { test } from 'node:test';
import { betLabel } from '../src/bot/boostModel.js';
import { sidesSwapped } from '../src/bot/marketHistory.js';
import { findLiveEvent, lineupValue, playerProgress, sofaClock, teamProgress } from '../src/bot/liveProgress.js';
import type { SofaEvent } from '../src/sources/sofascore.js';

const siakam = { sport: 'basketball' as const, player: 'Pascal Siakam', team: 'IND', stat: 'pts' as const, line: 17.5, over: true };

test('jogador: quanto falta, já bateu, under estourado e quem não entrou', () => {
  assert.deepEqual(playerProgress(12, siakam), { state: 'behind', text: '12 de 18 pontos · faltam 6', current: 12, target: 18 });
  assert.equal(playerProgress(17, siakam).text, '17 de 18 pontos · falta 1');
  assert.deepEqual([playerProgress(19, siakam).state, playerProgress(19, siakam).text], ['won', '19 pontos · já bateu']);
  const under = { ...siakam, over: false, line: 9.5, stat: 'reb' as const };
  assert.equal(playerProgress(10, under).state, 'lost');
  assert.equal(playerProgress(1, under).text, '1 rebote · pode fazer até 9');
  assert.equal(playerProgress(null, siakam).text, 'ainda não entrou em quadra');
});

test('time: total, vencedor e ambos marcam pelo placar', () => {
  assert.equal(teamProgress({ kind: 'total', over: true, line: 3.5 }, 1, 1).text, '2 de 4 gols · faltam 2');
  assert.equal(teamProgress({ kind: 'total', over: true, line: 3.5 }, 1, 3).state, 'won');
  assert.equal(teamProgress({ kind: 'total', over: false, line: 1.5 }, 1, 0).text, '1 gol · não pode sair mais nenhum');
  assert.equal(teamProgress({ kind: 'total', over: false, line: 2.5 }, 2, 1).state, 'lost');
  assert.equal(teamProgress({ kind: 'winner', side: 'away' }, 97, 108).text, 'vencendo por 11');
  assert.equal(teamProgress({ kind: 'winner', side: 'home' }, 97, 108).state, 'behind');
  assert.equal(teamProgress({ kind: 'btts', yes: true }, 1, 0).text, 'falta um time marcar');
});

test('aposta em palavras simples para o painel', () => {
  const bb = 'Basquete';
  assert.equal(betLabel({ market: 'Pontos (incluindo Prorrogação) · Golden Boost', selection: 'Jamal Murray (DEN) mais 19,5' }, bb, null), 'Jamal Murray mais de 19,5 pontos');
  assert.equal(betLabel({ market: 'Jogador - Claudio Braga (HOM) Total de Chutes · Golden Boost', selection: 'Mais de 1,5' }, 'Futebol', null), 'Claudio Braga mais de 1,5 chutes');
  assert.equal(betLabel({ market: 'Marcador - Mateo Pellegrino (FIO) · Odds Turbinadas', selection: 'Qualq. Altura' }, 'Futebol', null), 'Mateo Pellegrino marca');
  assert.equal(betLabel({ market: 'Total de gols', selection: 'Mais de 3,5' }, 'Futebol', { kind: 'total', over: true, line: 3.5 }), 'Mais de 3,5 gols');
  assert.equal(betLabel({ market: 'Vencedor (incluindo Prorrogação)', selection: 'Philadelphia 76ers' }, bb, { kind: 'winner', side: 'home' }), 'Philadelphia 76ers vence');
  assert.equal(betLabel({ market: '1º tempo - corrida aos 3 escanteios · Golden Boost', selection: 'Real Madrid' }, 'Futebol', null), '1º tempo - corrida aos 3 escanteios: Real Madrid');
});

const ev = (id: number, h: string, a: string, extra = {}): SofaEvent => ({ id, startTimestamp: 0, homeTeam: { id: 1, name: h, nameCode: 'IND' }, awayTeam: { id: 2, name: a, nameCode: 'POR' }, ...extra });

test('acha o jogo ao vivo e o jogador no Sofascore', () => {
  const list = [ev(1, 'Denver Nuggets', 'Atlanta Hawks'), ev(2, 'Indiana Pacers', 'Portland Trail Blazers'), ev(3, 'Real Ávila', 'Real Madrid')];
  assert.equal(findLiveEvent(list, 'Indiana Pacers', 'Portland Trail Blazers')?.id, 2);
  assert.equal(findLiveEvent(list, 'Real Ávila CF', 'Real Madrid')?.id, 3);
  assert.equal(findLiveEvent(list, 'Lakers', 'Celtics'), undefined);
  const lu = {
    home: { players: [{ player: { name: 'Pascal Siakam', shortName: 'P. Siakam' }, statistics: { secondsPlayed: 1500, points: 14 } }] },
    away: { players: [{ player: { name: 'Donovan Clingan' }, statistics: {} }] },
  };
  assert.deepEqual(lineupValue(lu, list[1]!, siakam), { name: 'P. Siakam', value: 14 });
  assert.deepEqual(lineupValue(lu, list[1]!, { ...siakam, player: 'Donovan Clingan', team: 'POR', stat: 'reb' }), { name: 'Donovan Clingan', value: null });
  assert.equal(sofaClock(ev(2, 'a', 'b', { status: { type: 'inprogress', description: '4th quarter' } })), '4º quarto');
  assert.equal(sofaClock(ev(2, 'a', 'b', { status: { description: '2nd half' }, time: { currentPeriodStartTimestamp: 1000, initial: 2700 } }), 1000_000 + 20 * 60_000), "2º tempo 66'");
});

test('placar na ordem da casa: reconhece mandante e visitante trocados no Sofascore', () => {
  const ev = (home: string, away: string) => ({ homeTeam: { name: home }, awayTeam: { name: away } });
  assert.equal(sidesSwapped(ev('Los Angeles Lakers', 'Indiana Pacers'), ['LA Lakers', 'Indiana Pacers']), false);
  assert.equal(sidesSwapped(ev('Indiana Pacers', 'Los Angeles Lakers'), ['LA Lakers', 'Indiana Pacers']), true);
  assert.equal(sidesSwapped(ev('Manchester City', 'Manchester United'), ['Manchester United', 'Manchester City']), true);
  assert.equal(sidesSwapped(ev('FC Bayern München', 'Arsenal'), ['Arsenal', 'Bayern Munich']), true);
});
