import assert from 'node:assert/strict';
import test from 'node:test';
import { altenarGame, altenarMarkets, toBetbyEvent } from '../src/sources/altenar.js';
import type { AltenarList } from '../src/sources/play99Boosts.js';

/** Trechos reais (reduzidos) do GetUpcoming/GetLivenow da Altenar, integração 24games2. */
const basket: AltenarList = {
  events: [{ id: 18662681, name: 'Howard Bison vs. Towson Tigers', sportId: 67, catId: 522, champId: 2979, competitorIds: [45176, 44891], marketIds: [1, 2, 3] }],
  markets: [
    { id: 1, typeId: 219, name: 'Vencedor (incluindo Prorrogação)', oddIds: [11, 12] },
    { id: 2, typeId: 223, name: 'Handicap (incluindo Prorrogação)', oddIds: [21, 22], sv: '+15.5' } as never,
    { id: 3, typeId: 225, name: 'Total  (incluindo Prorrogação)', oddIds: [31, 32], sv: '135.5' } as never,
  ],
  odds: [
    { id: 11, typeId: 1, name: 'Howard', price: 4.2, oddStatus: 0 } as never,
    { id: 12, typeId: 3, name: 'Towson', price: 1.22, oddStatus: 0 } as never,
    { id: 21, typeId: 1714, name: 'Howard (+15.5)', price: 1.7692, oddStatus: 0 } as never,
    { id: 22, typeId: 1715, name: 'Towson (-15.5)', price: 2, oddStatus: 7 } as never,
    { id: 31, typeId: 12, name: 'Mais de 135.5', price: 1.8333, oddStatus: 0 } as never,
    { id: 32, typeId: 13, name: 'Menos de 135.5', price: 1.9091, oddStatus: 0 } as never,
  ],
};

test('Altenar: basquete vira vencedor, handicap da casa e total (ids Sportradar)', () => {
  const ev = toBetbyEvent(basket, 18662681)!;
  const out = altenarMarkets(ev, 'basketball');
  const winner = out.find((m) => m.spec.type === 'winner')!;
  assert.deepEqual([winner.a, winner.b, winner.suspended], [4.2, 1.22, false]);
  const hcp = out.find((m) => m.spec.type === 'handicap')!;
  assert.equal(hcp.spec.line, 15.5);
  assert.equal(hcp.a, 1.7692);
  assert.equal(hcp.suspended, true, 'oddStatus != 0 = suspensa');
  const tot = out.find((m) => m.spec.type === 'total')!;
  assert.deepEqual([tot.spec.line, tot.a, tot.b], [135.5, 1.8333, 1.9091]);
});

test('Altenar: 1X2 do futebol com dupla chance como lay', () => {
  const soccer: AltenarList = {
    events: [{ id: 7, name: 'A vs. B', sportId: 66, competitorIds: [1, 2], marketIds: [1, 2] }],
    markets: [
      { id: 1, typeId: 1, name: 'Vencedor do encontro', oddIds: [1, 2, 3] },
      { id: 2, typeId: 10, name: 'Chance dupla', oddIds: [4, 5, 6] },
    ],
    odds: [
      { id: 1, typeId: 1, name: '1', price: 1.7858 } as never,
      { id: 2, typeId: 2, name: 'X', price: 2.6924 } as never,
      { id: 3, typeId: 3, name: '2', price: 5.4 } as never,
      { id: 4, typeId: 9, name: '1X', price: 1.069 } as never,
      { id: 5, typeId: 10, name: '12', price: 1.35 } as never,
      { id: 6, typeId: 11, name: 'X2', price: 1.7858 } as never,
    ],
  };
  const [w] = altenarMarkets(toBetbyEvent(soccer, 7)!, 'soccer');
  assert.deepEqual([w.a, w.draw, w.b], [1.7858, 2.6924, 5.4]);
  assert.deepEqual(w.lay, { a: 1.7858, b: 1.069, draw: 1.35 });
});

test('Altenar: eSports pela categoria, vencedor 30001', () => {
  assert.equal(altenarGame(145, 1534), 'cs2');
  assert.equal(altenarGame(145, 1532), 'valorant');
  assert.equal(altenarGame(145, 9999, 'League of Legends'), 'lol');
  assert.equal(altenarGame(146, 1), null, 'E-Football (virtual) fica de fora');
  assert.equal(altenarGame(66), 'soccer');
  const cs: AltenarList = {
    events: [{ id: 9, name: 'Detonate vs. NuTorious', sportId: 145, catId: 1534, competitorIds: [1, 2], marketIds: [1] }],
    markets: [{ id: 1, typeId: 30001, name: 'Vencedor da partida', oddIds: [1, 2] }],
    odds: [{ id: 1, typeId: 1, name: 'Detonate', price: 1.49 } as never, { id: 2, typeId: 3, name: 'NuTorious', price: 2.46 } as never],
  };
  const out = altenarMarkets(toBetbyEvent(cs, 9)!, 'cs2');
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].spec.type, out[0].a, out[0].b], ['winner', 1.49, 2.46]);
});

test('aumentada da lista do site só fica na casa se o widget dela confirma o aumento', async () => {
  const { Play99BoostSource } = await import('../src/sources/play99Boosts.js');
  const listing = (odd: number, odds: number, over: Record<string, unknown> = {}) => ({
    id: `velvetspin:${odd}:${odd}`, book: 'velvetspin', kind: 'boost', eventName: 'A vs. B', market: 'Vencedor', selection: 'A', odds, url: 'https://x/event/1', ...over,
  });
  const src = new Play99BoostSource({ book: 'velvetspin', siteUrl: 'https://x', apiBase: 'https://w/', integration: 'apuesterapido4', countsUrl: '', sports: [], intervalMs: 1, maxDetails: 0, http: {} as never } as never) as unknown as {
    get: (m: string, p: Record<string, string>) => Promise<unknown>;
    ownBoosts: (l: unknown[]) => Promise<Array<{ id: string; odds: number }>>;
  };
  // Widget desta casa: 1 aumentada igual, 2 aumentada com outra odd, 3 sem aumento (é de outra casa), 4 não volta (jogo fechado).
  src.get = async () => ({ odds: [{ id: 1, price: 1.3, boostInfo: { price: 1.5 } }, { id: 2, price: 1.3, boostInfo: { price: 1.55 } }, { id: 3, price: 1.25 }] });
  const builder = listing(9, 6.4, { market: 'Criar aposta (2 seleções)', selection: 'x + y' });
  const out = await src.ownBoosts([listing(1, 1.5), listing(2, 1.5), listing(3, 1.5), listing(4, 1.5), builder]);
  assert.deepEqual(out.map((l) => [l.id.split(':')[1], l.odds]), [['1', 1.5], ['2', 1.55]], 'a 3 é de outra casa; a 2 vai com a odd daqui; "Criar aposta" sai porque a lista não é desta casa');
  // Lista desta casa (tudo confirmado): "Criar aposta" fica.
  src.get = async () => ({ odds: [{ id: 1, price: 1.3, boostInfo: { price: 1.5 } }] });
  assert.equal((await src.ownBoosts([listing(1, 1.5), builder])).length, 2);
  // Widget fora do ar: a lista passa como veio.
  src.get = async () => {
    throw new Error('HTTP 500');
  };
  assert.equal((await src.ownBoosts([listing(1, 1.5), listing(3, 1.5)])).length, 2);
});

test('aumentada cortada da lista do site é achada na lista de outra casa e entra com o id daqui', async () => {
  const { Play99BoostSource } = await import('../src/sources/play99Boosts.js');
  const promo = (promoId: string, oddId: number, name: string) => ({
    id: promoId, price: 1.5, basePrice: 1.2,
    action: { selections: [{ odd: { id: oddId, name, price: 1.2, preBoostedPrice: 1.2, boostInfo: { id: Number(promoId), price: 1.5 } }, market: { id: 1, name: 'Chutes' }, event: { id: 10, name: 'Pafos FC vs. Hearts', sportId: 66, catId: 1, champId: 2, startDate: new Date(Date.now() + 3_600_000).toISOString() } }] },
  });
  const src = new Play99BoostSource({ book: 'betou', siteUrl: 'https://betou.fun', apiBase: 'https://w/', integration: 'apuesterapido5', countsUrl: '', sports: [], intervalMs: 1, maxDetails: 0, poolUrls: ['https://99play.io/lista'], http: {} as never } as never) as unknown as {
    get: (m: string, p: Record<string, string>) => Promise<unknown>;
    request: (url: string) => Promise<{ status: number; text: string }>;
    poolBoosts: (have: Set<string>) => Promise<Array<{ id: string; odds: number; betsLimit?: number; url: string }>>;
  };
  // Lista da 99play: 3 odds. A 100 já está na lista da Betou; a 200 é aumentada aqui; a 300 não.
  src.request = async () => ({ status: 200, text: JSON.stringify({ data: [promo('1', 100, 'A'), promo('2', 200, 'Mais de 1,5'), promo('3', 300, 'C')] }) });
  src.get = async () => ({ odds: [{ id: 200, price: 1.2, boostInfo: { id: 777, price: 1.5, betsLimit: 500 } }, { id: 300, price: 1.25 }] });
  const out = await src.poolBoosts(new Set(['100']));
  assert.deepEqual(out.map((l) => [l.id, l.odds, l.betsLimit]), [['betou:777:200', 1.5, 500]], 'só a 200, com o id e o limite da Betou');
  assert.match(out[0].url, /^https:\/\/betou\.fun\//, 'link da própria casa');
});
