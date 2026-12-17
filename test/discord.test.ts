import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fresh, promoMessage, Seen, type Promo } from '../.railway/discord-alerts.js';

const promo = (id: string, odds: number, over: Partial<Promo> = {}): Promo => ({
  id, book: 'betou', bookName: 'Betou', eventName: 'A vs B', market: 'Vencedor', selection: 'A',
  baseOdds: 1.25, odds, boostPct: 20, currency: 'BRL', url: 'https://betou.fun/x', ...over,
});
const cfg = { promoOdds: [1.5], mentionHere: true, publicUrl: 'https://herosures.app' };

test('mensagem do Discord traz @here, casa com ícone e link', () => {
  const m = promoMessage(promo('1', 1.5, { maxStake: 1 }), cfg);
  assert.match(m.content, /^@here /);
  assert.deepEqual(m.allowed_mentions.parse, ['everyone']);
  assert.equal(m.embeds[0].author.name, 'Betou');
  assert.equal(m.embeds[0].author.icon_url, 'https://herosures.app/icons/books/betou.png');
  assert.equal(m.embeds[0].url, 'https://betou.fun/x');
  assert.ok(m.embeds[0].fields.some((f) => f.value === 'R$ 1'));
});

test('alerta só a odd exata e uma vez por sinal, mesmo com id novo e depois de reiniciar', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 's.json');
  const seen = new Seen(file);
  assert.equal(seen.existed, false);
  const first = fresh([promo('1', 1.5), promo('2', 1.55), promo('3', 1.499)], seen, cfg);
  assert.deepEqual(first.map((p) => p.id), ['1']);
  seen.save();
  // O site reiniciou e a mesma promoção voltou com outro id: não repete.
  const again = new Seen(file);
  assert.equal(again.existed, true);
  assert.equal(fresh([promo('99', 1.5)], again, cfg).length, 0);
  // Outra seleção é outro sinal.
  assert.equal(fresh([promo('4', 1.5, { selection: 'B' })], again, cfg).length, 1);
});

test('alerta espera a análise do modelo e mostra o histórico e os últimos jogos', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 's.json');
  const seen = new Seen(file);
  const waiting = new Map<string, number>();
  const t0 = 1_000_000;
  // Ainda analisando: segura.
  assert.equal(fresh([promo('1', 1.5, { analyzing: true })], seen, cfg, t0, waiting).length, 0);
  // A análise chegou: avisa.
  const analysis = {
    verdict: 'boa' as const, p: 0.74, pMarket: 0.7, pHist: 0.8, histGames: 10, ev: 0.11, notes: ['A venceu 8 de 10'],
    form: { home: 'VVDVE', away: 'DDVDE', homeName: 'A', awayName: 'B', last: { home: [{ for: 2, against: 1, home: true, at: Date.UTC(2026, 11, 10, 15), opp: 'C' }], away: [] } },
  };
  const got = fresh([promo('1', 1.5, { analysis })], seen, cfg, t0 + 30_000, waiting);
  assert.equal(got.length, 1);
  const f = promoMessage(got[0]!, cfg).embeds[0].fields;
  const an = f.find((x) => x.name === 'Análise do modelo')!;
  assert.match(an.value, /Boa\*\* · bateu \*\*80%\*\* em 10 jogos/);
  assert.doesNotMatch(an.value, /valor|Chance/);
  const home = f.find((x) => x.name === 'A · VVDVE')!;
  assert.equal(home.value, '`V` 2-1 vs C · 10/12');
  assert.ok(!f.some((x) => x.name.startsWith('B ·')), 'time sem jogos fica de fora');
  // Análise que não chega: avisa sem ela depois da espera.
  assert.equal(fresh([promo('2', 1.5, { selection: 'X', analyzing: true })], seen, cfg, t0, waiting).length, 0);
  assert.equal(fresh([promo('2', 1.5, { selection: 'X', analyzing: true })], seen, cfg, t0 + 5 * 60_000, waiting).length, 1);
});
