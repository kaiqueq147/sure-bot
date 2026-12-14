import assert from 'node:assert/strict';
import { test } from 'node:test';
import { booksHidden, evCounts, evDeltaFor, evFilter, evHidden, evView, lossOf, oppHidden, wantsOpp } from '../src/panel.js';
import type { Opportunity, ValueBet } from '../src/types.js';

const opp = (over: Partial<Opportunity> & { books?: string[] } = {}): Opportunity =>
  ({
    id: 'x',
    profitPct: 1,
    status: 'confirmed',
    legs: (over.books ?? ['stake', 'duel']).map((book) => ({ book, key: `${book}:1`, odds: 2 })),
    ...over,
  }) as unknown as Opportunity;

const bet = (over: Partial<ValueBet> & { odds?: number[] } = {}): ValueBet =>
  ({
    id: 'b',
    game: 'cs2',
    eventName: 'Vitality vs G2',
    league: 'IEM',
    live: false,
    evPct: 2,
    oddsDiff: 0.5,
    books: (over.odds ?? [2.1, 1.9]).map((odds, i) => ({ book: `b${i}`, odds })),
    ...over,
  }) as unknown as ValueBet;

test('painel: perda só com o filtro ligado e dentro do limite (limitado ao servidor)', () => {
  const v2 = { v: '2' };
  assert.equal(wantsOpp(v2, opp(), 3), true);
  assert.equal(wantsOpp(v2, opp({ profitPct: -0.5 }), 3), false);
  assert.equal(wantsOpp({ ...v2, loss: '1' }, opp({ profitPct: -0.5 }), 3), true);
  assert.equal(wantsOpp({ ...v2, loss: '1' }, opp({ profitPct: -1.5 }), 3), false);
  assert.equal(lossOf({ ...v2, loss: '9' }, 3), 3, 'não passa do que o servidor calcula');
  // Painel antigo (sem `v`): recebe tudo, como antes.
  assert.equal(wantsOpp({}, opp({ profitPct: -2 }), 3), true);
  assert.equal(lossOf({}, 3), 3);
});

test('painel: casa fixa e filtro Casas', () => {
  const v2 = { v: '2' };
  assert.equal(wantsOpp(v2, opp({ pinnedBook: 'stake' } as Partial<Opportunity>), 3), false, 'variante de casa fixa só para quem fixou');
  assert.equal(wantsOpp({ ...v2, focus: 'stake' }, opp({ pinnedBook: 'stake' } as Partial<Opportunity>), 3), true);
  assert.equal(wantsOpp({ ...v2, focus: 'spartans' }, opp(), 3), false, 'casa fixa exige uma perna nela');
  assert.equal(wantsOpp({ ...v2, focus: 'stake' }, opp({ books: ['stake_boost', 'duel'] }), 3), true, 'aumentada conta como a casa');
  assert.equal(wantsOpp({ ...v2, books: 'stake,duel' }, opp(), 3), true);
  assert.equal(wantsOpp({ ...v2, books: 'stake' }, opp(), 3), false, 'todas as pernas entre as casas marcadas');
  assert.equal(wantsOpp({ ...v2, books: '*' }, opp(), 3), true);
  assert.equal(wantsOpp({ ...v2, books: '-' }, opp(), 3), false, 'nenhuma casa marcada');
});

test('painel: filtros da aba EV iguais aos do painel (padrões quando ausentes)', () => {
  const v2 = { v: '2' };
  assert.equal(evFilter(v2)(bet()), true);
  assert.equal(evFilter(v2)(bet({ oddsDiff: 0.2 })), false, 'diferença mínima padrão 0,3');
  assert.equal(evFilter(v2)(bet({ odds: [5, 4.5] })), false, 'menor odd até 4 por padrão');
  assert.equal(evFilter({ ...v2, evBase: '0' })(bet({ odds: [5, 4.5] })), true);
  assert.equal(evFilter({ ...v2, evTop: '2' })(bet()), false);
  assert.equal(evFilter({ ...v2, evMin: '3' })(bet()), false);
  assert.equal(evFilter({ ...v2, evPre: '1' })(bet({ live: true })), false);
  assert.equal(evFilter({})(bet({ oddsDiff: 0 })), true, 'painel antigo recebe tudo');
});

test('painel: contagem de EV por modalidade, com busca', () => {
  const bets = [bet({ id: '1' }), bet({ id: '2', game: 'soccer', eventName: 'Flamengo vs Palmeiras' }), bet({ id: '3', oddsDiff: 0.1 })];
  assert.deepEqual(evCounts({ v: '2' }, bets), { cs2: 1, soccer: 1 });
  assert.deepEqual(evCounts({ v: '2', q: 'flamengo' }, bets), { soccer: 1 });
  assert.deepEqual(evCounts({ v: '2', q: 'são paulo' }, bets), {});
});

test('painel: delta de EV por painel (entra o que passa, sai o que deixou de passar)', () => {
  const have = new Set(['a', 'b']);
  const pass = evFilter({ v: '2' });
  const delta = evDeltaFor(pass, have, [bet({ id: 'a', oddsDiff: 0.1 }), bet({ id: 'c' }), bet({ id: 'd', oddsDiff: 0.1 })], ['b', 'z']);
  assert.deepEqual(delta.upsert.map((b) => b.id), ['c']);
  assert.deepEqual(delta.remove, ['a', 'b'], 'saiu do filtro e foi removida; "z" ele nunca teve');
  assert.deepEqual([...have].sort(), ['c']);
});

test('casas exclusivas: operação, aposta de valor e histórico sem as casas escondidas', () => {
  const hidden = new Set(['spartans']);
  assert.equal(oppHidden(new Set(), opp({ books: ['spartans', 'duel'] })), false);
  assert.equal(oppHidden(hidden, opp({ books: ['stake', 'duel'] })), false);
  assert.equal(oppHidden(hidden, opp({ books: ['spartans', 'duel'] })), true);
  // a perna "_boost" e a casa da aumentada contam como a própria casa
  assert.equal(oppHidden(hidden, opp({ books: ['spartans_boost', 'duel'] })), true);
  assert.equal(oppHidden(hidden, opp({ books: ['stake', 'duel'], boost: { book: 'spartans' } } as never)), true);

  const b = bet({ books: [{ book: 'spartans', odds: 2.2 }, { book: 'stake', odds: 2 }, { book: 'duel', odds: 1.9 }] } as never);
  assert.equal(evHidden(hidden, b), true, 'a melhor casa (a da aposta) escondida tira a aposta');
  const b2 = bet({ books: [{ book: 'stake', odds: 2.2 }, { book: 'spartans', odds: 2 }, { book: 'duel', odds: 1.9 }] } as never);
  assert.equal(evHidden(hidden, b2), false);
  const view = evView(hidden, b2);
  assert.deepEqual(view.books.map((x) => x.book), ['stake', 'duel'], 'as outras linhas da casa escondida saem');
  assert.equal(evView(hidden, b2), view, 'mesma cópia para o mesmo conjunto');
  assert.equal(b2.books.length, 3, 'original intacto');
  assert.equal(evView(new Set(), b2), b2);

  assert.equal(booksHidden(hidden, 'duel×spartans'), true);
  assert.equal(booksHidden(hidden, 'duel×stake_boost'), false);
  assert.equal(booksHidden(new Set(), 'duel×spartans'), false);
});
