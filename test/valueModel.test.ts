import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventDetails } from '../src/bot/altenarBet.js';
import { marketProbability } from '../src/bot/boostModel.js';
import { chanceOf, fairFromPrices, MIN_EV, recentChance, valueReject, type Signals } from '../src/bot/valueModel.js';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const sig = (o: Partial<Signals> = {}): Signals => ({ market: 0.72, quality: 'justa', hist: 0.75, histGames: 20, books: null, booksN: 0, ...o });
const bet = { odds: 1.5, selection: 'Mais de 2,5' };

/** Escada só de "mais" e o mercado de dois lados do mesmo jogador, como a Altenar publica. */
const DETAILS: EventDetails = {
  id: 1,
  name: 'Spurs vs. Bucks',
  markets: [
    { id: 1, name: 'Pontos (incluindo Prorrogação)', desktopOddIds: [[1, 2]] },
    { id: 2, name: 'Pontos Mais de/Menos de (incluindo Prorrogação)', desktopOddIds: [[3], [4]] },
    { id: 3, name: 'Pontos (incluindo Prorrogação)', desktopOddIds: [[5]] },
  ],
  odds: [
    { id: 1, typeId: 2501, name: 'Stephon Castle (SAS) mais 17,5', price: 1.3 },
    { id: 2, typeId: 2501, name: 'Stephon Castle (SAS) mais 21,5', price: 1.8 },
    { id: 3, typeId: 2501, name: 'Stephon Castle (SAS) mais 21,5', price: 1.7693 },
    { id: 4, typeId: 2502, name: 'Stephon Castle (SAS) menos 21,5', price: 1.8696 },
    { id: 5, typeId: 2501, name: 'Outro Jogador (MIL) mais 9,5', price: 1.4 },
  ],
};

test('margem do jogador: medida no mercado de dois lados dele', () => {
  const book = 1 / 1.7693 + 1 / 1.8696;
  const other = marketProbability(DETAILS, 1)!;
  assert.equal(other.quality, 'medida');
  near(other.p, 1 / 1.3 / book);
  const same = marketProbability(DETAILS, 2)!;
  assert.equal(same.quality, 'justa', 'mesma linha: usa os dois lados');
  near(same.p, 1 / 1.7693 / book);
  const alone = marketProbability(DETAILS, 5)!;
  assert.equal(alone.quality, 'estimada');
  near(alone.p, 1 / 1.4 / 1.1);
});

test('azarão leva mais margem que o favorito', () => {
  near(fairFromPrices([1.3, 3.4]), 1 / 1.3 / (1 / 1.3 + 1 / 3.4));
  assert.ok(fairFromPrices([3.4, 1.3]) < 1 / 3.4 / (1 / 1.3 + 1 / 3.4));
});

test('chance pelos jogos recentes: pesa os últimos e não passa de 97%', () => {
  const up = [30, 29, 31, 28, 30, 29, 27, 30, 12, 14, 11, 13, 12, 15, 10, 12, 13, 11, 14, 12];
  const down = [...up].reverse();
  assert.ok(recentChance(up, 19.5, true) > 0.6 && recentChance(down, 19.5, true) < 0.4, 'mesma contagem (8 de 20), fases opostas');
  near(recentChance(up, 19.5, true) + recentChance(up, 19.5, false), 1);
  const always = recentChance(Array.from({ length: 20 }, () => 25), 9.5, true);
  assert.ok(always > 0.9 && always < 0.97, `20 de 20 não é certeza: ${always}`);
  assert.ok(recentChance(Array.from({ length: 20 }, () => 0), 0.5, true) < 0.1);
});

test('chance final: histórico ajusta com peso limitado; outra casa muito longe é ignorada', () => {
  near(chanceOf(sig({ hist: null })), 0.72);
  near(chanceOf(sig({ hist: 0.9, histGames: 5 })), 0.72);
  const up = chanceOf(sig({ hist: 0.9 }));
  assert.ok(up > 0.72 && up < 0.81);
  assert.ok(chanceOf(sig({ hist: null, books: 0.64, booksN: 3 })) < 0.67);
  near(chanceOf(sig({ hist: null, books: 0.4, booksN: 3 })), 0.72);
});

test('decisão: valor mínimo, azarão, desfalque e folga quando falta informação', () => {
  assert.equal(valueReject(bet, { signals: sig() }, null, 5), null, '~73% × 1,50 = +9%');
  assert.equal(MIN_EV, 15);
  assert.match(valueReject(bet, { signals: sig() })!, /valor de .*abaixo do mínimo de 15%/);
  assert.match(valueReject({ ...bet, odds: 3 }, { signals: sig({ market: 0.4, hist: 0.5 }) }, null, 5)!, /chance de 4.*mínimo de 55%/);
  assert.match(valueReject(bet, { signals: sig({ market: 0.65, hist: 0.95 }) }, null, 0)!, /não paga a chance do mercado/, 'histórico sozinho não cria valor');
  // +8% de valor: sem histórico pede 8, com a margem estimada também pede 11.
  assert.equal(valueReject(bet, { signals: sig({ hist: null }) }, null, 5), null);
  assert.match(valueReject(bet, { signals: sig({ hist: null, quality: 'estimada' }) }, null, 5)!, /mínimo de 11%/);
  assert.match(valueReject(bet, { signals: sig(), form: { player: { name: 'Fulano', out: true } } }, null, 5)!, /desfalque/);
  assert.equal(valueReject(bet, undefined, null, 5), 'modelo ainda analisando');
  assert.match(valueReject(bet, { signals: null }, null, 5)!, /sem a odd normal/);
  // Jogador com histórico que não é de jogador (lido como total do jogo): o histórico não conta.
  const wrong = { signals: sig({ market: 0.7, hist: 0.97 }) };
  assert.equal(valueReject(bet, wrong, null, 5), null);
  assert.match(valueReject({ ...bet, selection: 'Isaiah Joe (DET) mais 1,5' }, wrong, null, 5)!, /mínimo de 8%/);
  // Na hora da aposta a odd normal subiu: o valor sumiu.
  assert.ok(valueReject(bet, { signals: sig() }, { p: 0.62, quality: 'justa' }, 5));
});
