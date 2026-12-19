import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OddsStore } from '../src/core/OddsStore.js';
import { BoostEngine } from '../src/engine/BoostEngine.js';
import { applyBetCounts, parseAltenarDetails, parseAltenarList, parseNativePromos, parseSuperOdds, type AltenarList, type NativePromo } from '../src/sources/play99Boosts.js';
import { HttpClient } from '../src/sources/impit.js';

const SITE = 'https://99play.io';
const NOW = Date.parse('2026-12-07T21:00:00Z');
const START = '2026-12-08T20:00:00Z';

/** GetUpcoming resumido: 1X2 com aumentada de boas-vindas, vencedor de basquete e um total aumentado. */
const upcoming: AltenarList = {
  events: [
    { id: 1, name: 'Manchester United vs. RB Leipzig', startDate: START, sportId: 66, catId: 10, champId: 100, competitorIds: [11, 12], marketIds: [101] },
    { id: 2, name: 'Chicago Bulls vs. Brooklyn Nets', startDate: START, sportId: 67, catId: 20, champId: 200, competitorIds: [21, 22], marketIds: [201, 202] },
  ],
  markets: [
    { id: 101, typeId: 1, name: 'Vencedor do encontro', oddIds: [1001, 1002, 1003] },
    { id: 201, typeId: 219, name: 'Vencedor (incluindo Prorrogação)', oddIds: [2001, 2002] },
    { id: 202, typeId: 18625, name: 'Pontos', sn: 'Coby White (CHI)', oddIds: [2003] },
  ],
  odds: [
    { id: 1001, name: 'Manchester United', price: 1.9334, boostInfo: { id: 77, price: 10, endDate: START, isWelcome: true, prdf: '2026-12-07T15:00:00Z' } },
    { id: 1002, name: 'Empate', price: 4 },
    { id: 1003, name: 'RB Leipzig', price: 3 },
    { id: 2001, name: 'Chicago Bulls', price: 1.6061, boostInfo: { id: 78, price: 1.7, endDate: START, betsLimit: 1000 } },
    { id: 2002, name: 'Brooklyn Nets', price: 2.1 },
    { id: 2003, name: 'Coby White (CHI) mais 19,5', price: 1.2, boostInfo: { id: 79, price: 1.5, endDate: START, betsLimit: 1000 } },
  ],
  competitors: [
    { id: 11, name: 'Manchester United' }, { id: 12, name: 'RB Leipzig' },
    { id: 21, name: 'Chicago Bulls' }, { id: 22, name: 'Brooklyn Nets' },
  ],
  champs: [{ id: 100, name: 'Liga dos Campeões' }, { id: 200, name: 'NBA' }],
  sports: [{ id: 66, name: 'Futebol' }, { id: 67, name: 'Basquete' }],
};

test('99play: aumentadas da lista viram oferta (mercado completo) e item da aba Promoções', () => {
  const p = parseAltenarList(upcoming, SITE, NOW);
  assert.equal(p.listings.length, 3);
  assert.equal(p.offers.length, 2, 'o prop de jogador (só "mais") não é cobrível');
  const mu = p.offers.find((o) => o.home === 'Manchester United')!;
  assert.equal(mu.book, 'play99');
  assert.equal(mu.boostedOdds, 10);
  assert.equal(mu.welcome, true);
  assert.deepEqual(mu.outcomes.map((o) => o.role), ['home', 'draw', 'away']);
  const bulls = p.offers.find((o) => o.home === 'Chicago Bulls')!;
  assert.deepEqual(bulls.outcomes.map((o) => o.role), ['home', 'away']);
  const prop = p.listings.find((l) => l.selection.startsWith('Coby White'))!;
  assert.equal(prop.coverable, false);
  assert.equal(prop.boostPct, 25);
  assert.equal(prop.market, 'Pontos · Coby White (CHI)');
  assert.deepEqual([...p.boostedEvents].sort(), [1, 2]);
  // Depois do início não vale mais.
  assert.equal(parseAltenarList(upcoming, SITE, Date.parse('2026-12-08T21:00:00Z')).listings.length, 0);
});

test('99play: aumentadas dos detalhes do jogo e Super Odds', () => {
  const det = parseAltenarDetails({
    id: 2, name: 'Chicago Bulls vs. Brooklyn Nets', startDate: START, sport: { id: 67, name: 'Basquete' }, champ: { id: 200, name: 'NBA' }, category: { id: 20 },
    markets: [{ id: 301, typeId: 227, name: 'Chicago Bulls Pontos Totais', oddIds: [3001] }],
    odds: [{ id: 3001, name: 'Menos de 108,5', price: 1.6897 }],
    boosts: [
      { id: 900, price: 1.6897, odds: [{ marketId: 301, selectionId: 3001 }], boostInfo: { price: 1.73, endDate: START } },
      { id: 901, price: 3, odds: [{ marketId: 301, selectionId: 3001 }, { marketId: 301, selectionId: 3001 }], boostInfo: { price: 4 } },
    ],
  }, SITE, NOW);
  assert.equal(det.length, 1, 'aumentada de combinada fica de fora');
  assert.equal(det[0].odds, 1.73);
  assert.equal(det[0].game, 'basketball');
  const sup = parseSuperOdds({
    events: [{ id: 5, name: 'Barcelona vs Manchester City : Gol Relâmpago ⚡', startDate: START, sportId: 115, catId: 1365, champId: 64344, marketIds: [501] }],
    markets: [{ id: 501, name: 'Barcelona vs Manchester City : Gol Relâmpago ⚡', oddIds: [5001] }],
    odds: [{ id: 5001, name: 'Gol nos primeiros 5 minutos.', price: 8 }],
  }, SITE, NOW);
  assert.equal(sup.length, 1);
  assert.equal(sup[0].kind, 'special');
  assert.equal(sup[0].eventName, 'Barcelona vs Manchester City');
  assert.equal(sup[0].market, 'Gol Relâmpago ⚡');
});

test('BoostEngine: aumentada do 99play não é coberta na própria casa', async () => {
  const store = new OddsStore();
  const engine = new BoostEngine(store, {
    minProfitPct: 0, confirmMs: 0, commissionPct: {}, match: { threshold: 0.78, maxStartDiffMs: 6 * 3_600_000 }, siteUrl: 'https://stake.com/pt', staleMs: 10 * 60_000,
  });
  const start = Date.now() + 86_400_000;
  const offers = parseAltenarList(upcoming, SITE, Date.now()).offers.map((o) => ({ ...o, startTime: start, endsAt: start }));
  engine.setOffers(offers, 'play99');
  engine.setOffers([], 'stake');
  await new Promise((r) => setTimeout(r, 50));
  const list = engine.list();
  // 10,00 + empate 4,00 + Leipzig 3,00 fecharia +46%, mas só com as odds da própria 99play: nada.
  assert.equal(list.length, 0);
  engine.stop();
});

test('99play: contador de apostas esconde as aumentadas esgotadas e guarda quantas restam', () => {
  const p = parseAltenarList(upcoming, SITE, NOW);
  const counts = { '77': 18, '78': 581, '79': 1001 };
  const listings = applyBetCounts(p.listings, counts, (l) => l.id.split(':')[1]);
  assert.equal(listings.length, 2, 'o prop com 1001/1000 apostas esgotou');
  const bulls = listings.find((l) => l.selection === 'Chicago Bulls')!;
  assert.equal(bulls.betsLimit, 1000);
  assert.equal(bulls.betsUsed, 581);
  const offers = applyBetCounts(p.offers, counts, (o) => o.promoId);
  const mu = offers.find((o) => o.home === 'Manchester United')!;
  assert.equal(mu.betsUsed, 18);
  assert.equal(mu.betsLimit, undefined);
  assert.equal(mu.welcomeSince, Date.parse('2026-12-07T15:00:00Z'));
});

test('br365: lista de promoções do site vira aumentadas de uma seleção (combinadas ficam de fora)', () => {
  const sel = (id: number, name: string, price: number, base: number, welcome = false) => ({
    odd: { id, name, price, preBoostedPrice: base, boostInfo: { id: 0, price, endDate: START, isWelcome: welcome, betsLimit: 0 } },
    market: { id: id + 1, name: 'Ambas equipes marcam', typeId: 29 },
    event: { id: 18305577, name: 'Barcelona vs. Manchester City', sportId: 66, catId: 1133, champId: 16808, startDate: START },
  });
  const list: NativePromo[] = [
    { id: '1', title: 'Barcelona vs. Manchester City', subtitle: 'Champions League', badge: 'Novos jogadores', price: 10, basePrice: 1.3077, action: { selections: [sel(10, 'Sim', 10, 1.3077, true)] } },
    { id: '2', title: 'Combinada', price: 3, basePrice: 2.5, action: { selections: [sel(20, 'A', 1.5, 1.4), sel(30, 'B', 2, 1.8)] } },
  ];
  const out = parseNativePromos(list, 'https://br365.io', { 66: 'Futebol' }, NOW);
  assert.equal(out.length, 1);
  const [p] = out;
  assert.equal(p.book, 'br365');
  assert.equal(p.id, 'br365:1:10');
  assert.equal(p.odds, 10);
  assert.equal(p.baseOdds, 1.3077);
  assert.equal(p.boostPct, 664.7);
  assert.equal(p.welcome, true);
  assert.equal(p.currency, 'BRL');
  assert.equal(p.market, 'Ambas equipes marcam · Novos jogadores');
  assert.equal(p.url, 'https://br365.io/sports#/sport/66/category/1133/championship/16808/event/18305577');
});

test('br365: as aumentadas do widget saem com a casa br365', () => {
  const { listings, offers } = parseAltenarList(upcoming, 'https://br365.io', NOW, 'br365');
  assert.ok(listings.length > 0 && listings.every((l) => l.book === 'br365' && l.id.startsWith('br365:')));
  assert.ok(offers.every((o) => o.book === 'br365' && o.name.startsWith('Aumentada BR365')));
});

test('br365: "criar aposta" turbinada mostra as pernas com o mercado de cada uma', () => {
  const list: NativePromo[] = [{
    id: '9', title: 'Lens vs. Bodo/Glimt', badge: 'Odds Turbinadas', price: 10.32, basePrice: 7.5,
    legs: [{ label: 'Mais de 0,5', market: 'Chutes a Gol - Kadile' }, { label: 'Mais de 0,5', market: 'Chutes a Gol - Auklend' }],
    action: { selections: [{
      odd: { id: 7, name: 'Mais de 0,5 + Mais de 0,5', price: 10.32, preBoostedPrice: 7.5, boostInfo: { id: 0, price: 10.32, endDate: START } },
      market: { id: 8, name: 'Chutes a Gol - Kadile', typeId: 15734 },
      event: { id: 1, name: 'Lens vs. Bodo/Glimt', sportId: 66, startDate: START },
    }] },
  }];
  const [p] = parseNativePromos(list, 'https://br365.io', {}, NOW);
  assert.equal(p.market, 'Criar aposta (2 seleções) · Odds Turbinadas');
  assert.equal(p.selection, 'Chutes a Gol - Kadile: Mais de 0,5 + Chutes a Gol - Auklend: Mais de 0,5');
});

test('br365 sem navegador: widget recusado (403) não impede a lista de promoções do site; o painel mostra o bloqueio', async () => {
  const { createServer } = await import('node:http');
  const { Play99BoostSource } = await import('../src/sources/play99Boosts.js');
  const start = new Date(Date.now() + 86_400_000).toISOString();
  const promo = {
    id: '1', title: 'Barcelona vs. Manchester City', price: 10, basePrice: 1.3077,
    action: { selections: [{
      odd: { id: 10, name: 'Sim', price: 10, preBoostedPrice: 1.3077, boostInfo: { id: 0, price: 10, endDate: start, isWelcome: false, betsLimit: 0 } },
      market: { id: 11, name: 'Ambas equipes marcam', typeId: 29 },
      event: { id: 18305577, name: 'Barcelona vs. Manchester City', sportId: 66, catId: 1133, champId: 16808, startDate: start },
    }] },
  };
  const seen: string[] = [];
  const srv = createServer((req, res) => {
    seen.push(`${req.method} ${req.url?.split('?')[0]} origin=${req.headers.origin}`);
    if (req.url?.startsWith('/api/widget/')) {
      res.writeHead(403, { server: 'cloudflare', 'content-type': 'text/html' }).end('<title>Attention Required! | Cloudflare</title>');
      return;
    }
    if (req.url?.startsWith('/promos')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [promo] }));
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"itemCounts":{}}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const src = new Play99BoostSource({
    book: 'br365', siteUrl: base, apiBase: `${base}/api/widget/`, countsUrl: `${base}/counts`, promotionsPath: '/promos',
    integration: '24games2', sports: [66], superOddsSportId: 0, intervalMs: 60_000, maxDetails: 0, http: new HttpClient({ browser: '' }),
  });
  const listings = new Promise<Array<{ id: string; odds: number }>>((r) => src.once('listings', r));
  src.start();
  try {
    const list = await listings;
    assert.equal(list.length, 1);
    assert.equal(list[0].odds, 10);
    const st = src.status();
    assert.equal(st.state, 'connecting');
    assert.match(String(st.detail), /widget da Altenar bloqueia o IP deste servidor/);
    assert.match(String(st.detail), /Cloudflare/);
    assert.ok(seen.some((s) => s.startsWith('GET /api/widget/GetUpcoming') && s.endsWith(`origin=${base}`)), 'cabeçalhos do widget (origem do site)');
    assert.equal(st.blockedPerMin, 1);
  } finally {
    await src.stop();
    srv.close();
  }
});

test('99play: Golden Boost que a lista do site corta vêm da lista de cada jogo (as turbinadas desses jogos ficam de fora)', async () => {
  const { createServer } = await import('node:http');
  const { Play99BoostSource, eventPromotionUrls, isSpecialPromo } = await import('../src/sources/play99Boosts.js');
  const urls = eventPromotionUrls('https://99play.io/sports-native-api/api/v2/promotions?integration=24games1')!;
  assert.equal(urls.map, 'https://99play.io/sports-native-api/api/v2/promotions/boosts?integration=24games1');
  assert.equal(urls.event(17845488), 'https://99play.io/sports-native-api/api/v2/promotions?integration=24games1&eventId=17845488');
  assert.equal(eventPromotionUrls('https://x.io/promos'), null);
  assert.equal(isSpecialPromo({ betsLimit: 2000, badge: 'Golden Boost' }), true);
  assert.equal(isSpecialPromo({ betsLimit: null, badge: 'Golden Boost' }), true);
  assert.equal(isSpecialPromo({ betsLimit: null, badge: 'Odds Turbinadas' }), false);
  assert.equal(isSpecialPromo({ betsLimit: 0, badge: 'Odds Turbinadas' }), false);

  // Jogos 1 e 2 daqui a 2 h, jogo 3 daqui a 40 h. A lista principal só traz a turbinada do jogo 1
  // (como a da 99play, que corta a Golden Boost "Mais de 1,5" do AC Milan x Como).
  const soon = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const far = new Date(Date.now() + 40 * 3_600_000).toISOString();
  const promo = (id: number, eventId: number, start: string, price: number, base: number, badge: string, betsLimit: number | null) => ({
    id: String(id), kind: 'promotion', title: `Jogo ${eventId}`, subtitle: 'Série A', startsAt: start, price, basePrice: base, betsLimit, badge, eventId, sportId: 66,
    action: { selections: [{
      odd: { id: id * 10, name: 'Mais de 1,5', price, preBoostedPrice: base, boostInfo: { id: 0, price, endDate: start, isWelcome: false, betsLimit: betsLimit ?? 0 } },
      market: { id: id * 10 + 1, name: 'Total de gols', typeId: 18 },
      event: { id: eventId, name: `Jogo ${eventId}`, sportId: 66, catId: 1, champId: 2, startDate: start },
    }] },
  });
  const byEvent: Record<number, unknown[]> = {
    1: [promo(11, 1, soon, 2.5, 2.3, 'Odds Turbinadas', null), promo(12, 1, soon, 1.5, 1.2223, 'Golden Boost', 2000)],
    2: [promo(21, 2, soon, 7.4, 6.3334, 'Odds Turbinadas', null), promo(22, 2, soon, 1.5, 1.3077, 'Golden Boost', 2000)],
    3: [promo(31, 3, far, 1.6, 1.4167, 'Golden Boost', 2000)],
  };
  const hits: string[] = [];
  let refuse = false;
  const srv = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const ev = Number(u.searchParams.get('eventId'));
    hits.push(ev ? `jogo ${ev}` : u.pathname);
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      void res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    if (u.pathname.startsWith('/api/widget/')) return void res.writeHead(403, { 'content-type': 'text/html' }).end('<title>Attention Required! | Cloudflare</title>');
    if (u.pathname === '/api/v2/promotions/boosts') return json({ data: { 1: 20, 2: 24, 3: 15 } });
    if (u.pathname === '/api/v2/promotions' && !ev) return json({ data: [byEvent[1][0]] });
    if (u.pathname === '/api/v2/promotions') return refuse ? json({ error: 'devagar' }, 429, { 'retry-after': '120' }) : json({ data: byEvent[ev] ?? [] });
    // Golden do jogo 2 esgotada (2000 de 2000): o site esconde e a fonte também.
    if (u.pathname === '/counts') return json({ itemCounts: { 12: 10, 22: 2000, 31: 5 } });
    json({});
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const src = new Play99BoostSource({
    siteUrl: base, apiBase: `${base}/api/widget/`, countsUrl: `${base}/counts`, promotionsPath: '/api/v2/promotions?integration=24games1', eventPromotions: true,
    integration: '24games1', sports: [66], superOddsSportId: 0, intervalMs: 60_000, maxDetails: 0, http: new HttpClient({ browser: '' }),
  });
  const sweep = (now: number) => (src as unknown as { eventPromotions(now: number): Promise<unknown[]> }).eventPromotions(now);
  const eventHits = () => hits.filter((h) => h.startsWith('jogo ')).sort();
  const listings = new Promise<Array<{ id: string; odds: number; market: string; betsLimit?: number; betsUsed?: number }>>((r) => src.once('listings', r));
  src.start();
  try {
    const list = await listings;
    assert.deepEqual(list.map((l) => l.id).sort(), ['play99:11:110', 'play99:12:120', 'play99:31:310']);
    const golden = list.find((l) => l.id === 'play99:12:120')!;
    assert.equal(golden.odds, 1.5);
    assert.equal(golden.market, 'Total de gols · Golden Boost');
    assert.equal(golden.betsLimit, 2000);
    assert.equal(golden.betsUsed, 10);
    assert.deepEqual(eventHits(), ['jogo 1', 'jogo 2', 'jogo 3'], 'uma lista por jogo do mapa');

    // Próximas varreduras: os jogos das próximas 24 h são relidos sempre; o de daqui a 40 h, a cada 15 min.
    hits.length = 0;
    await sweep(Date.now() + 60_000);
    assert.deepEqual(eventHits(), ['jogo 1', 'jogo 2']);
    hits.length = 0;
    await sweep(Date.now() + 16 * 60_000);
    assert.deepEqual(eventHits(), ['jogo 1', 'jogo 2', 'jogo 3']);

    // 429: para só as listas de jogo pelo Retry-After (sem bloquear a fonte) e o que já foi lido vale.
    refuse = true;
    hits.length = 0;
    const t = Date.now() + 20 * 60_000;
    assert.equal((await sweep(t)).length, 3);
    assert.deepEqual(eventHits(), ['jogo 1'], 'para na primeira recusa');
    hits.length = 0;
    assert.equal((await sweep(t + 60_000)).length, 3);
    assert.equal(hits.length, 0, 'pausada pelo Retry-After (120 s)');
    await sweep(t + 121_000);
    assert.ok(hits.length > 0, 'volta depois da pausa');
  } finally {
    await src.stop();
    srv.close();
  }
});

test('aumentada para 10,00 ou 20,00 passa só R$ 1 quando a casa não informa o limite', async () => {
  const { withOddsCap: withTenCap } = await import('../src/sources/play99Boosts.js');
  assert.equal(withTenCap({} as { maxStake?: number }, 10).maxStake, 1);
  assert.equal(withTenCap({} as { maxStake?: number }, 9.99).maxStake, undefined);
  assert.equal(withTenCap({ maxStake: 50 }, 10).maxStake, 50);
  assert.equal(withTenCap({} as { maxStake?: number }, 20).maxStake, 1);
  assert.equal(withTenCap({} as { maxStake?: number }, 15).maxStake, undefined);
});
