import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Llm } from '../src/core/llm.js';
import { PairJudge, parseVerdict } from '../src/matching/pairJudge.js';
import type { Quote } from '../src/types.js';

const q = (key: string, book: Quote['book'], teamA: string, teamB: string): Quote => ({
  key, eventKey: key, market: { type: 'winner' }, book, marketId: key, game: 'cs2',
  eventName: `${teamA} vs ${teamB}`, teamA, teamB, oddsA: 2, oddsB: 2, url: '', updatedAt: Date.now(),
});

test('parseVerdict: JSON com texto em volta, e resposta ilegível', () => {
  assert.deepEqual(parseVerdict('Claro! {"same": false, "reason": "times diferentes"}'), { same: false, reason: 'times diferentes' });
  assert.deepEqual(parseVerdict('```json\n{"same":true,"reason":"ok"}\n```'), { same: true, reason: 'ok' });
  assert.equal(parseVerdict('não sei'), null);
});

test('PairJudge: bloqueia só os pares diferentes e não pergunta duas vezes', async () => {
  let calls = 0;
  const llm: Llm = {
    async complete({ prompt }) {
      calls++;
      return prompt.includes('Academy') ? '{"same": false, "reason": "academy"}' : '{"same": true, "reason": "ok"}';
    },
  };
  const blocked: string[] = [];
  const judge = new PairJudge(llm, { maxPerCycle: 5 }, (a, b) => blocked.push(`${a.key}|${b.key}`));
  const cands = [
    { a: q('polymarket:1', 'polymarket', 'NAVI', 'G2'), b: q('stake:1', 'stake', 'Natus Vincere', 'G2 Esports'), score: 0.85 },
    { a: q('polymarket:2', 'polymarket', 'FURIA', 'MOUZ'), b: q('stake:2', 'stake', 'FURIA Academy', 'MOUZ NXT'), score: 0.8 },
  ];
  await judge.run(cands);
  await judge.run(cands);
  assert.equal(calls, 2);
  assert.deepEqual(blocked, ['polymarket:2|stake:2']);
  assert.equal(judge.verdict('stake:1', 'polymarket:1')?.same, true);
});

test('PairJudge: falha da API deixa o par para depois (até 3 tentativas)', async () => {
  let calls = 0;
  const llm: Llm = { async complete() { calls++; throw new Error('503'); } };
  const judge = new PairJudge(llm, { maxPerCycle: 5 }, () => assert.fail('não deveria bloquear'));
  const c = [{ a: q('polymarket:1', 'polymarket', 'A', 'B'), b: q('stake:1', 'stake', 'A', 'B'), score: 0.8 }];
  for (let i = 0; i < 5; i++) await judge.run(c);
  assert.equal(calls, 3);
});
