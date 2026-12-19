import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexRight, matchQuotes, matchSteps, pairKey, setPairBlocklist } from '../src/matching/matcher.js';
import { canonicalTeam, detectGame, levenshtein, teamSimilarity } from '../src/matching/normalize.js';
import type { Quote } from '../src/types.js';

test('aliases e variações de nome convergem', () => {
  const same: Array<[string, string]> = [
    ['Natus Vincere', 'NAVI'],
    ['Ninjas in Pyjamas', 'NIP'],
    ['Gen.G', 'GenG Esports'],
    ['Team Vitality', 'Vitality'],
    ['MOUZ', 'mousesports'],
    ['FaZe Clan', 'FaZe'],
    ['Bilibili Gaming', 'BLG'],
    ['Team Liquid', 'Liquid'],
    ['Fürious Gaming', 'Furious'],
  ];
  for (const [a, b] of same) assert.ok(teamSimilarity(a, b) >= 0.85, `${a} ~ ${b} = ${teamSimilarity(a, b)}`);
});

test('equipes diferentes não colidem', () => {
  assert.ok(teamSimilarity('T1', 'T1 Academy') < 0.7);
  assert.ok(teamSimilarity('G2 Esports', 'Fnatic') < 0.5);
  assert.ok(teamSimilarity('Team Spirit', 'Team Secret') < 0.7);
  assert.equal(canonicalTeam('Natus Vincere'), canonicalTeam('NaVi'));
});

test('detecção de modalidade', () => {
  assert.equal(detectGame('Counter-Strike: Vitality vs FaZe'), 'cs2');
  assert.equal(detectGame('counter-strike-2'), 'cs2');
  assert.equal(detectGame('LoL: T1 vs Gen.G'), 'lol');
  assert.equal(detectGame('Dota 2'), 'dota2');
  assert.equal(detectGame('VALORANT Champions'), 'valorant');
});

const q = (key: string, teamA: string, teamB: string, extra: Partial<Quote> = {}): Quote => ({
  key,
  eventKey: key,
  market: { type: 'winner' },
  book: key.startsWith('polymarket') ? 'polymarket' : 'thunderpick',
  marketId: key,
  game: 'cs2',
  eventName: '',
  teamA,
  teamB,
  oddsA: 2,
  oddsB: 2,
  url: '',
  updatedAt: 0,
  ...extra,
});

test('pareamento detecta orientação invertida e respeita horário', () => {
  const now = Date.now();
  const left = [
    q('polymarket:1', 'Team Vitality', 'MOUZ', { startTime: now }),
    q('polymarket:2', 'G2 Esports', 'FaZe Clan', { startTime: now }),
  ];
  const right = [
    q('thunderpick:a', 'mousesports', 'Vitality', { startTime: now + 600_000 }),
    q('thunderpick:b', 'G2', 'FaZe', { startTime: now + 2 * 86400_000 }),
  ];
  const pairs = matchQuotes(left, right, { threshold: 0.78, maxStartDiffMs: 6 * 3600_000 });
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].leftKey, 'polymarket:1');
  assert.equal(pairs[0].swapped, true);
});

test('modalidades diferentes não pareiam', () => {
  const pairs = matchQuotes([q('polymarket:1', 'Fnatic', 'G2')], [q('thunderpick:1', 'Fnatic', 'G2', { game: 'lol' })], {
    threshold: 0.78,
    maxStartDiffMs: 1,
  });
  assert.equal(pairs.length, 0);
});

test('par bloqueado não é pareado; desbloquear volta a parear', () => {
  const l = [q('stake:1', 'Natus Vincere', 'FaZe', { eventKey: 'stake:1' })];
  const r = [q('duel:9', 'NAVI', 'FaZe Clan', { book: 'duel', eventKey: 'duel:9' })];
  const opts = { threshold: 0.78, maxStartDiffMs: 6 * 3600_000 };
  assert.equal(matchQuotes(l, r, opts).length, 1);
  const blocked = new Set([pairKey('duel:9', 'stake:1')]);
  setPairBlocklist((a, b) => blocked.has(pairKey(a, b)));
  try {
    assert.equal(matchQuotes(l, r, opts).length, 0, 'par marcado como errado');
    blocked.clear();
    assert.equal(matchQuotes(l, r, opts).length, 1);
  } finally {
    setPairBlocklist();
  }
});

test('jogo simulado ou de base não pareia com o profissional de mesmo nome', async () => {
  const { categoryMismatch } = await import('../src/matching/matcher.js');
  const base = { market: { type: 'winner' as const }, book: 'cloudbet' as const, marketId: 'm', game: 'soccer' as const, oddsA: 2, oddsB: 2, url: '', updatedAt: 0 };
  const ev = (key: string, eventName: string, league: string, teamA = 'Arsenal', teamB = 'Real Madrid'): Quote => ({ ...base, key, eventKey: key, eventName, league, teamA, teamB });
  const pro = ev('a', 'Arsenal vs Real Madrid - Champions League', 'Champions League');
  const u19 = ev('b', 'Arsenal vs Real Madrid - U19 UEFA Youth League', 'U19 UEFA Youth League');
  const srl = ev('c', 'Arsenal FC vs Real Madrid - Simulated Reality League UCL', 'Simulated Reality League UCL', 'Arsenal FC');
  const pro2 = ev('d', 'Arsenal FC vs Real Madrid CF - UEFA Champions League', 'UEFA Champions League', 'Arsenal FC', 'Real Madrid CF');
  const u19b = ev('e', 'Arsenal U19 vs Real Madrid U19', 'UEFA Youth League', 'Arsenal U19', 'Real Madrid U19');
  assert.equal(categoryMismatch(pro, u19), true);
  assert.equal(categoryMismatch(u19, srl), true);
  assert.equal(categoryMismatch(pro, srl), true);
  assert.equal(categoryMismatch(pro, pro2), false);
  assert.equal(categoryMismatch(u19, u19b), false);
});

test('similaridade é simétrica e igual para grafias que normalizam igual', () => {
  const names: Array<[string, string, 'soccer' | 'cs2' | 'tennis']> = [
    ['FC Barcelona', 'Barcelona', 'soccer'],
    ['Manchester United', 'Man City', 'soccer'],
    ['Real Madrid', 'Real Sociedad', 'soccer'],
    ['Olympiakos', 'Olympiacos Piraeus', 'soccer'],
    ['Team Spirit', 'Spirit Academy', 'cs2'],
    ['Sinner J.', 'Jannik Sinner', 'tennis'],
    ['Fury, Tyson', 'Tyson Fury', 'tennis'],
  ];
  for (const [a, b, game] of names) assert.equal(teamSimilarity(a, b, game), teamSimilarity(b, a, game), `${a} x ${b}`);
  assert.equal(teamSimilarity('FC Barcelona', 'Sevilla', 'soccer'), teamSimilarity('Barcelona', 'Sevilla', 'soccer'));
  assert.equal(teamSimilarity('Barcelona', 'barcelona', 'soccer'), 1);
});

test('levenshtein sem alocação bate com a conta direta', () => {
  const naive = (a: string, b: string): number => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const word = (n: number) => Array.from({ length: n }, () => 'abcde'[Math.floor(rnd() * 5)]).join('');
  for (let k = 0; k < 300; k++) {
    const a = word(Math.floor(rnd() * 12));
    const b = word(Math.floor(rnd() * (k === 299 ? 150 : 12)));
    assert.equal(levenshtein(a, b), naive(a, b), `${a} x ${b}`);
  }
});

test('matcher percebe evento que mudou com a mesma chave (liga de base, nome novo)', () => {
  const now = Date.now();
  const q = (key: string, teamA: string, teamB: string, league = 'Premier League'): Quote => ({
    key, eventKey: key, book: key.split(':')[0] as Quote['book'], game: 'soccer', teamA, teamB, eventName: `${teamA} vs ${teamB}`, league,
    market: { type: 'winner' }, marketId: key, oddsA: 2, oddsB: 2, url: '', updatedAt: now, startTime: now + 3600_000,
  });
  const opts = { threshold: 0.78, maxStartDiffMs: 6 * 3600_000 };
  assert.equal(matchQuotes([q('duel:1', 'Arsenal', 'Chelsea')], [q('stake:1', 'Arsenal FC', 'Chelsea FC')], opts).length, 1);
  // Mesma chave, agora jogo da categoria de base de um lado: não pareia mais.
  assert.equal(matchQuotes([q('duel:1', 'Arsenal', 'Chelsea', 'UEFA Youth League')], [q('stake:1', 'Arsenal FC', 'Chelsea FC')], opts).length, 0);
  // Mesma chave com outros times: pareia com o evento certo.
  const pairs = matchQuotes([q('duel:1', 'Liverpool', 'Everton')], [q('stake:1', 'Arsenal FC', 'Chelsea FC'), q('stake:2', 'Liverpool FC', 'Everton FC')], opts);
  assert.deepEqual(pairs.map((p) => p.rightKey), ['stake:2']);
});


test('matchSteps devolve a vez no meio e pareia igual ao matchQuotes', () => {
  // 400 jogos com nomes parecidos dos dois lados, horários espalhados e alguns sem par.
  const words = ['Lions', 'Tigers', 'Eagles', 'Sharks', 'Wolves', 'Bears', 'Hawks', 'Kings', 'Rangers', 'Giants'];
  const name = (i: number, side: number) => `${words[i % 10]} ${words[(i * 7 + side) % 10]} ${Math.floor(i / 10)}`;
  const left: Quote[] = [];
  const right: Quote[] = [];
  for (let i = 0; i < 400; i++) {
    const start = 1_800_000_000_000 + (i % 40) * 3_600_000;
    left.push(q(`polymarket:${i}`, name(i, 1), name(i, 2), { startTime: start }));
    if (i % 9 !== 0) right.push(q(`thunderpick:${i}`, i % 2 ? name(i, 2) : name(i, 1), i % 2 ? name(i, 1) : name(i, 2), { startTime: start + 600_000 }));
  }
  const opts = { threshold: 0.78, maxStartDiffMs: 6 * 3600_000 };
  const whole = matchQuotes(left, right, opts);
  const steps = matchSteps(left, indexRight(right), opts);
  let yields = 0;
  let r = steps.next();
  while (!r.done) {
    yields++;
    r = steps.next();
  }
  assert.ok(yields >= 10, `${yields} pausas`);
  assert.ok(whole.length >= 300, `${whole.length} pares`);
  assert.deepEqual(r.value, whole);
});
