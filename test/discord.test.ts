import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fresh, freshAll, parseBookOdds, promoMessage, Seen, type Promo } from '../.railway/discord-alerts.js';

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
  const an = f.find((x) => x.name === 'Análise pelo histórico')!;
  assert.match(an.value, /Boa\*\* · bateu \*\*80%\*\* em 10 jogos/);
  assert.equal(f.find((x) => x.name === 'Modelo de valor')!.value, 'Ganho esperado **+11%** · chance prevista **74%** · odd justa **1,35**');
  const home = f.find((x) => x.name === 'A · VVDVE')!;
  assert.equal(home.value, '`V` 2-1 vs C · 10/12');
  assert.ok(!f.some((x) => x.name.startsWith('B ·')), 'time sem jogos fica de fora');
  // Análise que não chega: avisa sem ela depois da espera.
  assert.equal(fresh([promo('2', 1.5, { selection: 'X', analyzing: true })], seen, cfg, t0, waiting).length, 0);
  assert.equal(fresh([promo('2', 1.5, { selection: 'X', analyzing: true })], seen, cfg, t0 + 5 * 60_000, waiting).length, 1);
});

test('aposta sem histórico ainda mostra a análise: chance pelo mercado e forma dos times', () => {
  const analysis = {
    verdict: null, p: 0.75, pMarket: 0.75, pHist: null, histGames: 0, ev: 0.12,
    notes: ['mercado de uma odd só: margem da casa estimada', 'mercado sem histórico (jogador, parcial ou handicap): só o mercado'],
    form: { home: 'DV', away: 'V', homeName: 'Hawks', awayName: 'Nuggets', last: { home: [{ for: 106, against: 124, home: true, at: Date.UTC(2026, 11, 15, 15), opp: 'Suns' }], away: [{ for: 120, against: 111, home: true, at: Date.UTC(2026, 11, 16, 15), opp: 'Blazers' }] } },
  };
  const f = promoMessage(promo('1', 1.5, { analysis }), cfg).embeds[0].fields;
  const an = f.find((x) => x.name === 'Análise pelo histórico')!;
  assert.match(an.value, /\*\*Sem nota\*\* · sem histórico desse tipo de aposta/);
  assert.doesNotMatch(an.value, /Chance pelo mercado/, 'sem chance pelo mercado: a nota é só pelo histórico');
  assert.doesNotMatch(an.value, /mercado sem histórico/);
  assert.ok(f.some((x) => x.name === 'Hawks · DV'));
  assert.ok(f.some((x) => x.name === 'Nuggets · V'));
});

test('só avisa o que o modelo aprova; a barrada pode ser avisada depois', () => {
  const seen = new Seen(path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 's.json'));
  const waiting = new Map<string, number>();
  const at = (blocked: string | null, analyzing: boolean, t: number) => fresh([promo('1', 1.5, { blocked, analyzing })], seen, cfg, t, waiting).length;
  assert.equal(at('modelo ainda analisando', true, 0), 0);
  assert.equal(at('modelo ainda analisando', true, 10 * 60_000), 0, 'passar da espera não libera sem análise');
  assert.equal(at('modelo: valor de 3%', false, 11 * 60_000), 0);
  assert.equal(at(null, false, 12 * 60_000), 1, 'passou a valer: avisa');
  assert.equal(at(null, false, 13 * 60_000), 0, 'uma vez só');
});

test('odd extra por casa: 1,55 avisa só na BR365 e na fut365', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 's.json');
  const seen = new Seen(file);
  const c = { ...cfg, bookOdds: parseBookOdds('br365:1.55, fut365:1.55') };
  assert.deepEqual(c.bookOdds, { br365: [1.55], fut365: [1.55] });
  const got = fresh([promo('1', 1.55, { book: 'br365' }), promo('2', 1.55, { book: 'fut365', selection: 'B' }), promo('3', 1.55, { book: 'velvetspin', selection: 'C' }), promo('4', 1.5, { book: 'br365', selection: 'D' })], seen, c);
  assert.deepEqual(got.map((p) => p.id), ['1', '2', '4']);
});

test('canal de todas: só as odds pedidas, de qualquer casa, barrada ou não, sem @here e sem repetir', () => {
  const seen = new Seen(path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 'a.json'));
  const odds = [1.5, 1.55];
  const barred = promo('1', 1.55, { blocked: 'modelo: valor de 4,5%, abaixo do mínimo de 15%' });
  const list = [promo('0', 2.4, { selection: 'Z' }), barred, promo('2', 1.5, { selection: 'B', blocked: null }), promo('3', 1.5, { selection: 'C' }), promo('4', 1.6, { selection: 'Y' })];
  // Em lotes: o que passa do limite sai na próxima leitura. As outras odds nunca saem.
  assert.deepEqual(freshAll(list, odds, seen, 1000, new Map(), 2).map((p) => p.id), ['1', '2']);
  assert.deepEqual(freshAll(list, odds, seen, 2000, new Map(), 2).map((p) => p.id), ['3']);
  assert.equal(freshAll(list, odds, seen, 3000).length, 0);
  // Tinha outra odd e chegou à pedida: sai.
  assert.deepEqual(freshAll([promo('0', 1.5, { selection: 'Z' })], odds, seen, 3000).map((p) => p.id), ['0']);
  // Jogo começado não entra; em análise espera.
  assert.equal(freshAll([promo('5', 1.5, { selection: 'D', startTime: 10 })], odds, seen, 3000).length, 0);
  const waiting = new Map<string, number>();
  const pending = promo('6', 1.5, { selection: 'E', analyzing: true });
  assert.equal(freshAll([pending], odds, seen, 3000, waiting).length, 0);
  assert.equal(freshAll([pending], odds, seen, 3000 + 5 * 60_000, waiting).length, 1);
  const m = promoMessage(barred, { ...cfg, mentionHere: false }, true);
  assert.doesNotMatch(m.content, /@here/);
  assert.deepEqual(m.allowed_mentions.parse, []);
  assert.equal(m.embeds[0].fields.find((f) => f.name === 'Modelo do bot')!.value, '❌ Barrada: valor de 4,5%, abaixo do mínimo de 15%');
  assert.ok(!promoMessage(barred, cfg).embeds[0].fields.some((f) => f.name === 'Modelo do bot'), 'os outros canais não mudam');
});

test('"1,5" e "1.5" são a mesma aposta, também na memória gravada antes', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsc-')), 's.json');
  writeFileSync(file, JSON.stringify({ 'betou|a vs b|joe mais 1,5|150': Date.now() }));
  const seen = new Seen(file);
  assert.equal(fresh([promo('1', 1.5, { selection: 'Joe mais 1.5' }), promo('2', 1.5, { selection: 'Joe mais 1,5' })], seen, cfg).length, 0);
  const all = new Seen(`${file}.all`);
  assert.equal(freshAll([promo('1', 1.5, { selection: 'Zé mais 9,5' }), promo('2', 1.5, { selection: 'Zé mais 9.5' })], [1.5], all).length, 1);
});
