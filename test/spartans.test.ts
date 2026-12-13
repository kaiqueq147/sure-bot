import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLsDate, parseLsLine, spartansGame, spartansMarkets, type LsFixture, type LsMarket } from '../src/sources/spartans.js';

const sel = (selId: string, odds: string, line?: string, status = 'Active') => ({
  selId,
  decimalOdds: odds,
  selectionStatus: status,
  selectionId: `${selId}-${line ?? ''}`,
  ...(line !== undefined ? { line } : {}),
});
const market = (id: string, selections: ReturnType<typeof sel>[], line?: string, status = 'Active'): LsMarket => ({
  marketTemplateId: id,
  marketStatusName: status,
  line,
  selections,
});
const fixture = (sportId: number, markets: LsMarket[]): LsFixture => ({
  providerFixtureId: '1',
  sportId,
  homeName: 'Casa',
  awayName: 'Fora',
  fixtureStatusName: 'Prematch',
  markets,
});

test('linha da LSports: placar diferente de 0-0 é descartado', () => {
  assert.equal(parseLsLine('-1.5 (0-0)'), -1.5);
  assert.equal(parseLsLine('213.5'), 213.5);
  assert.equal(parseLsLine('0.25 (1-0)'), null);
  assert.equal(parseLsLine('Baylor Scheierman'), null);
  assert.equal(parseLsLine(undefined), null);
});

test('data da LSports com microssegundos', () => {
  assert.equal(parseLsDate('2026-12-12 01:00:00.000000Z'), Date.parse('2026-12-12T01:00:00Z'));
});

test('modalidade: lutas separam MMA de boxe', () => {
  assert.equal(spartansGame(6046), 'soccer');
  assert.equal(spartansGame(154919, 'UFC'), 'mma');
  assert.equal(spartansGame(154919, 'MMA PFL'), 'mma');
  assert.equal(spartansGame(154919, 'Fights'), 'boxing');
  assert.equal(spartansGame(35232), null);
});

test('futebol: 1X2, ambas marcam e linhas por seleção (detalhes)', () => {
  const f = fixture(6046, [
    market('1', [sel('1', '1.65'), sel('X', '4.43'), sel('2', '4.81')]),
    market('17', [sel('Yes', '1.44'), sel('No', '2.67')]),
    market('2', [sel('Over', '1.39', '2.5'), sel('Under', '2.89', '2.5'), sel('Over', '1.9', '2.25'), sel('Under', '1.9', '2.25')]),
    market('3', [sel('1', '2.58', '-1.5 (0-0)'), sel('2', '1.5', '1.5 (0-0)'), sel('1', '1.8', '-0.5 (1-0)'), sel('2', '2', '0.5 (1-0)')]),
  ]);
  const out = spartansMarkets(f, 'soccer');
  assert.deepEqual(
    out.map((m) => [m.spec, m.a, m.b, m.draw]),
    [
      [{ type: 'winner' }, 1.65, 4.81, 4.43],
      [{ type: 'btts' }, 1.44, 2.67, undefined],
      [{ type: 'total', line: 2.5 }, 1.39, 2.89, undefined],
      [{ type: 'handicap', line: -1.5 }, 2.58, 1.5, undefined],
    ],
  );
});

test('lista: só mercados de 2 seleções, handicap na linha da casa', () => {
  const f = fixture(48242, [
    market('226', [sel('2', '1.75'), sel('1', '2.09')]),
    // A lista não traz a linha de cada seleção: o mercado de várias linhas é ignorado.
    market('28', [sel('Over', '1.5'), sel('Over', '2.17'), sel('Under', '1.75'), sel('Under', '1.6')], '213.5'),
    market('342', [sel('2', '1.87'), sel('1', '1.83')], '-6.5 (0-0)'),
  ]);
  const out = spartansMarkets(f, 'basketball');
  assert.deepEqual(
    out.map((m) => [m.spec, m.a, m.b]),
    [
      [{ type: 'winner' }, 2.09, 1.75],
      [{ type: 'handicap', line: -6.5 }, 1.83, 1.87],
    ],
  );
});

test('seleção ou mercado suspenso vira odd nula', () => {
  const f = fixture(54094, [
    market('52', [sel('1', '1.5'), sel('2', '2.5', undefined, 'Suspended')]),
    market('166', [sel('Over', '1.9'), sel('Under', '1.9')], '22.5', 'Suspended'),
  ]);
  const out = spartansMarkets(f, 'tennis');
  assert.deepEqual(out.map((m) => [m.spec.type, m.a, m.b]), [['winner', 1.5, null]]);
});

test('dupla chance do futebol vira o lay do 1X2 (X2 = Não casa, 1X = Não fora, 12 = Não empate)', () => {
  const f = fixture(6046, [
    market('1', [sel('1', '3.9'), sel('X', '3.13'), sel('2', '2.16')]),
    market('7', [sel('X2', '1.26'), sel('1X', '1.7'), sel('12', '1.37', undefined, 'Suspended')]),
  ]);
  const w = spartansMarkets(f, 'soccer').find((m) => m.spec.type === 'winner');
  assert.deepEqual(w?.lay, { a: 1.26, b: 1.7, draw: null });
});
