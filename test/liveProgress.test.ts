import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findLiveEvent, lineupValue, playerProgress, sofaClock, teamProgress } from '../src/bot/liveProgress.js';
import type { SofaEvent } from '../src/sources/sofascore.js';

const siakam = { sport: 'basketball' as const, player: 'Pascal Siakam', team: 'IND', stat: 'pts' as const, line: 17.5, over: true };

test('jogador: quanto falta, já bateu, under estourado e quem não entrou', () => {
  assert.deepEqual(playerProgress('P. Siakam', 12, siakam), { state: 'behind', text: 'P. Siakam: 12 de 18 pontos · faltam 6', current: 12, target: 18 });
  assert.equal(playerProgress('P. Siakam', 17, siakam).text, 'P. Siakam: 17 de 18 pontos · falta 1');
  assert.equal(playerProgress('P. Siakam', 19, siakam).state, 'won');
  const under = { ...siakam, over: false, line: 9.5, stat: 'reb' as const };
  assert.equal(playerProgress('P. Siakam', 10, under).state, 'lost');
  assert.equal(playerProgress('P. Siakam', 1, under).text, 'P. Siakam: 1 rebote · pode fazer até 9');
  assert.match(playerProgress('P. Siakam', null, siakam).text, /não entrou em quadra/);
});

test('time: total, vencedor e ambos marcam pelo placar', () => {
  assert.equal(teamProgress({ kind: 'total', over: true, line: 3.5 }, 1, 1).text, '2 gols de 4 · faltam 2');
  assert.equal(teamProgress({ kind: 'total', over: true, line: 3.5 }, 1, 3).state, 'won');
  assert.equal(teamProgress({ kind: 'total', over: false, line: 2.5 }, 2, 1).state, 'lost');
  assert.equal(teamProgress({ kind: 'winner', side: 'away' }, 97, 108).text, 'Vencendo por 11');
  assert.equal(teamProgress({ kind: 'winner', side: 'home' }, 97, 108).state, 'behind');
  assert.equal(teamProgress({ kind: 'btts', yes: true }, 1, 0).text, 'Falta um time marcar');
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
