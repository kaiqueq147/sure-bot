import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoostBot, type SettledEvent } from '../src/bot/BoostBot.js';
import { BotStore, SecretBox } from '../src/bot/BotStore.js';
import { buildPlaceBody, listingTarget, parseBalance, parseBetResult, parseHistoryBet, parseHistoryPage, parsePlaceResponse, type BotSite, type EventDetails } from '../src/bot/altenarBet.js';
import type { HttpClient, HttpResponse } from '../src/sources/impit.js';
import type { PromoListing } from '../src/types.js';

// Recorte do GetEventDetails (formato real: mercados com desktopOddIds) com uma odd aumentada.
const DETAILS: EventDetails = {
  id: 18713014,
  name: 'Dire Dawa vs. Homosha Shenga',
  rc: false,
  sport: { typeId: 1, id: 66, name: 'Futebol' },
  champ: { id: 46082, name: 'Higher League' },
  category: { id: 564, name: 'Etiópia' },
  markets: [{ id: 1890783856, typeId: 1, name: 'Vencedor do encontro', desktopOddIds: [[4986475525], [4986475526], [4986475527]] }],
  odds: [
    { id: 4986475525, typeId: 1, name: 'Dire Dawa', price: 1.4, isMB: false, boostInfo: { id: 77, price: 1.8 } },
    { id: 4986475526, typeId: 2, name: 'Empate', price: 3.9 },
    { id: 4986475527, typeId: 3, name: 'Homosha Shenga', price: 6 },
  ],
};

const SITE: BotSite = {
  book: 'br365',
  name: 'BR365',
  siteUrl: 'https://br365.io',
  apiBase: 'https://api.test',
  integration: '24games2',
  widgetBase: 'https://widget.test/',
};

const listing = (over: Partial<PromoListing> = {}): PromoListing => ({
  id: 'br365:77:4986475525',
  book: 'br365',
  kind: 'boost',
  eventName: 'Dire Dawa vs. Homosha Shenga',
  market: 'Vencedor do encontro',
  selection: 'Dire Dawa',
  baseOdds: 1.4,
  odds: 1.8,
  coverable: true,
  url: 'https://br365.io/sports#/sport/66/category/564/championship/46082/event/18713014',
  startTime: Date.now() + 3_600_000,
  updatedAt: Date.now(),
  ...over,
});

test('bilhete do placeWidget usa a odd aumentada e o formato do widget', () => {
  const body = buildPlaceBody(DETAILS, 4986475525, 25, '24games2', { requestId: 'r1' });
  assert.equal(body.betType, 0);
  assert.deepEqual(body.stakes, [25]);
  assert.equal(body.integration, '24games2');
  const m = body.betMarkets[0];
  assert.equal(m.id, 18713014);
  assert.equal(m.sportTypeId, 1);
  assert.equal(m.champName, 'Higher League');
  assert.deepEqual(
    { id: m.odds[0].id, price: m.odds[0].price, priceType: m.odds[0].priceType, marketId: m.odds[0].marketId, selectionTypeId: m.odds[0].selectionTypeId },
    { id: 4986475525, price: 1.8, priceType: 3, marketId: 1890783856, selectionTypeId: 1 },
  );
});

test('bilhete recusa odd sem aumento, suspensa ou fora da odd alvo', () => {
  assert.throws(() => buildPlaceBody(DETAILS, 4986475526, 10, 'x'), /aumentada acabou/);
  assert.throws(() => buildPlaceBody(DETAILS, 999, 10, 'x'), /não está mais/);
  assert.throws(() => buildPlaceBody(DETAILS, 4986475525, 10, 'x', { targetOdds: 2 }), /diferente do alvo/);
  assert.equal(buildPlaceBody(DETAILS, 4986475525, 10, 'x', { targetOdds: 1.8 }).betMarkets[0]!.odds[0]!.price, 1.8, 'odd alvo igual passa');
  assert.equal(buildPlaceBody(DETAILS, 4986475525, 10, 'x', { targetOdds: [1.5, 1.8] }).betMarkets[0]!.odds[0]!.price, 1.8, 'qualquer uma das odds alvo da casa passa');
  assert.throws(() => buildPlaceBody(DETAILS, 4986475525, 10, 'x', { targetOdds: [1.5, 1.55] }), /diferente do alvo/);
  const susp = { ...DETAILS, odds: DETAILS.odds!.map((o) => (o.id === 4986475525 ? { ...o, oddStatus: 1 } : o)) };
  assert.throws(() => buildPlaceBody(susp, 4986475525, 10, 'x'), /suspensa/);
});

test('resposta do placeWidget: aceita, limite com máximo e erros conhecidos', () => {
  assert.deepEqual(parsePlaceResponse({ bets: [{ id: 123, status: 0, totalStake: 25 }] }, 25), { ok: true, betId: '123', status: 'aceita', stake: 25 });
  const lim = parsePlaceResponse({ errorStringCode: 'bets.limits', stakesFormatted: ['5,00'] }, 25);
  assert.equal(lim.ok, false);
  assert.equal(!lim.ok && lim.maxStake, 5);
  const funds = parsePlaceResponse({ error: { errorStringCode: 'bets.insufficient_funds' } }, 25);
  assert.equal(!funds.ok && funds.reason, 'saldo insuficiente');
  const used = parsePlaceResponse({ errorStringCode: 'bets.boosted_bets_count_exceeded' }, 25);
  assert.equal(!used.ok && used.retry, false);
  const rej = parsePlaceResponse({ bets: [{ id: 1, status: 5 }] }, 25);
  assert.equal(rej.ok, false);
});

test('saldo, alvo da aumentada e cofre das senhas', () => {
  assert.equal(parseBalance({ balance: '1.234,56' }), 1234.56);
  assert.equal(parseBalance({ real_balance: 10 }), 10);
  assert.equal(parseBalance(null), undefined);
  assert.deepEqual(listingTarget(listing()), { eventId: 18713014, oddId: 4986475525 });
  assert.equal(listingTarget({ id: 'br365:x:abc', url: 'https://br365.io/' }), null);
  const box = new SecretBox('segredo');
  const sealed = box.seal('minha senha');
  assert.notEqual(sealed, 'minha senha');
  assert.equal(box.open(sealed), 'minha senha');
  assert.throws(() => new SecretBox('outro').open(sealed));
});

/** HTTP falso: responde login, sessão, SignIn, saldo, jogo e aposta; o bilhete com mais de R$ 5 cai no limite. */
function fakeHttp(calls: string[], opts: { badLogin?: boolean; balance?: number; bets?: Record<number, unknown>; history?: number[] } = {}) {
  const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body) });
  const jwt = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.y`;
  const http = {
    async get(url: string) {
      calls.push(`GET ${new URL(url).pathname}`);
      if (url.includes('/bonus/balance')) return ok({ data: { balance: opts.balance ?? 50 } });
      if (url.includes('GetEventDetails')) return ok(DETAILS);
      return { status: 404, text: '' };
    },
    async post(url: string, body: string) {
      calls.push(`POST ${new URL(url).pathname}`);
      if (url.endsWith('/auth/login'))
        return opts.badLogin ? { status: 401, text: JSON.stringify({ user_message: 'E-mail ou senha incorretos.' }) } : ok({ data: { accessToken: 'site-jwt' } });
      if (url.endsWith('/sportsbook/altenar/session')) return ok({ data: { token: 'alt' } });
      if (url.endsWith('WidgetAuth/SignIn')) return ok({ accessToken: jwt });
      if (url.endsWith('WidgetReports/WidgetGetBetDetails')) {
        const id = (JSON.parse(body) as { id: number }).id;
        const bet = opts.bets?.[id];
        return bet ? ok({ bet }) : ok({ error: { errorStringCode: 'internal_error' } });
      }
      if (url.endsWith('WidgetReports/widgetBetHistory')) {
        const q = JSON.parse(body) as { pageNumber: number; pageSize: number };
        if (q.pageSize > 10) return ok({ isLastPage: true, bets: [] });
        const all = opts.history ?? [];
        return ok({ isLastPage: q.pageNumber * q.pageSize >= all.length, bets: all.slice((q.pageNumber - 1) * q.pageSize, q.pageNumber * q.pageSize).map((id) => ({ id })) });
      }
      if (url.endsWith('widget/placeWidget')) {
        const stake = (JSON.parse(body) as { stakes: number[] }).stakes[0];
        return stake > 5 ? ok({ errorStringCode: 'bets.limits', stakesFormatted: ['5,00'] }) : ok({ bets: [{ id: 999, status: 0, totalStake: stake }] });
      }
      return { status: 404, text: '' };
    },
  };
  return http as unknown as HttpClient;
}

const OPTS = { intervalMs: 60_000, retryMs: 300_000, maxAttempts: 3, probeStake: 1000, floorOdds: 1.01 };

async function waitIdle(bot: BoostBot) {
  for (let i = 0; i < 100 && (bot as unknown as { running: boolean }).running; i++) await new Promise((r) => setTimeout(r, 5));
}

test('bot aposta o máximo da promoção, uma vez por conta, e lista o que ficou de fora', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const list = [listing(), listing({ id: 'br365:78:4986475525', odds: 1.3 }), listing({ id: 'play99:1:4986475525', book: 'play99' })];
  const bot = new BoostBot(store, [SITE], () => list, () => fakeHttp(calls), OPTS);

  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw', maxStake: '' });
  assert.ok('ok' in add && add.test.ok);
  assert.equal(bot.saveSettings(1, { enabled: true }).error, 'aceite os termos antes de ligar o bot');
  bot.saveSettings(1, { enabled: true, acceptTerms: true, targetOdds: 1.8 });
  await waitIdle(bot);

  const bets = store.bets(1, 0);
  assert.equal(bets.length, 1, 'só a aumentada na odd alvo do site da conta');
  assert.equal(bets[0].status, 'placed');
  assert.equal(bets[0].stake, 5, 'saldo 50, limite da casa 5 -> aposta 5');
  assert.equal(bets[0].betId, '999');
  const places = calls.filter((c) => c.endsWith('placeWidget')).length;
  assert.equal(places, 2, 'primeiro com o saldo (50), depois com o máximo (5)');

  // Segunda varredura: nada de novo (já pega).
  calls.length = 0;
  bot.kick();
  await waitIdle(bot);
  assert.equal(calls.filter((c) => c.endsWith('placeWidget')).length, 0);

  const view = bot.view(1);
  assert.equal(view.ignored.length, 1);
  assert.match(view.ignored[0].reason, /diferente do alvo/);
  assert.ok(!JSON.stringify(view).includes('pw'), 'a senha nunca sai na API');
  // Outro usuário não mexe na conta.
  assert.equal(bot.removeAccount(2, { id: view.accounts[0].id }).error, 'conta não encontrada');
  store.close();
});

test('filtro do modelo: só pega com valor (mínimo ajustável), e confere de novo na hora da aposta', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const good = listing({ id: 'br365:77:4986475525', odds: 1.8 });
  const weak = listing({ id: 'br365:78:4986475525', odds: 1.8, selection: 'Dire Dawa 2' });
  const none = listing({ id: 'br365:79:4986475525', odds: 1.8, selection: 'Dire Dawa 3' });
  const outP = listing({ id: 'br365:80:4986475525', odds: 1.8, selection: 'Luka Doncic (LAL) mais 29,5' });
  const gone = listing({ id: 'br365:81:4986475526', odds: 1.8, selection: 'Dire Dawa 4' }); // odd normal de agora: 3,90
  const model = (l: PromoListing, market: number, out = false) =>
    store.saveModel({ listingId: l.id, eventId: 18713014, site: 'br365', eventName: l.eventName, market: l.market, selection: l.selection, sport: 'Futebol', pick: null, odds: l.odds, baseOdds: 1.4, pMarket: market, pHist: 0.6, histGames: 10, p: market, ev: null, verdict: null, signals: { market, quality: 'justa', hist: market, histGames: 10, books: null, booksN: 0 }, notes: [], form: out ? { home: '', away: '', player: { name: 'Luka Dončić', stat: 'pts', label: 'pontos', line: 29.5, over: true, hits: 9, n: 10, avg: 31, games: [], out: true } as never } : null, lrId: null, startTime: l.startTime ?? null, at: Date.now() });
  model(good, 0.66); // 1,8 × 66% = +19%
  model(outP, 0.9, true); // valor ótimo, mas está fora do jogo
  model(weak, 0.57); // +2,6%
  model(gone, 0.66);
  const bot = new BoostBot(store, [SITE], () => [weak, gone, good, none, outP], () => fakeHttp(calls), OPTS, {} as never);
  await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw', maxStake: '' });
  bot.saveSettings(1, { enabled: true, acceptTerms: true, targetOdds: 1.8 });
  await waitIdle(bot);
  const bets = new Map(store.bets(1, 0).map((b) => [b.listingId, b]));
  assert.deepEqual([...bets.keys()].sort(), [good.id, gone.id].sort());
  assert.equal(bets.get(good.id)!.status, 'placed');
  assert.equal(bets.get(gone.id)!.status, 'pending', 'a odd normal subiu: não aposta');
  assert.match(bets.get(gone.id)!.reason ?? '', /na hora da aposta/);
  const reasons = new Map(bot.view(1).ignored.map((i) => [i.listingId, i.reason]));
  assert.match(reasons.get(weak.id) ?? '', /valor de 2,6%.*abaixo do mínimo de 5%/);
  assert.equal(reasons.get(none.id), 'modelo ainda analisando', 'sem análise não pega');
  assert.equal(reasons.get(outP.id), 'modelo: Luka Dončić está fora do jogo (desfalque)', 'desfalque não pega, mesmo com valor');
  // O mínimo é do usuário: baixou para 2,5, a de 2,6% deixa de ser recusada na lista.
  assert.ok('error' in bot.saveSettings(1, { minEv: 80 }));
  assert.ok('error' in bot.saveSettings(1, { minEv: '' }));
  bot.saveSettings(1, { minEv: '2,5' });
  await waitIdle(bot);
  assert.equal(store.settings(1).minEv, 2.5);
  assert.ok(store.bets(1, 0).some((b) => b.listingId === weak.id));
  store.close();
});

test('senha errada pausa a conta em vez de insistir', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const bot = new BoostBot(store, [SITE], () => [listing()], () => fakeHttp(calls, { badLogin: true }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'errada' });
  assert.ok('ok' in add && !add.test.ok);
  store.updateAccount(add.account!.id, { enabled: true });
  bot.saveSettings(1, { enabled: true, acceptTerms: true, targetOdds: 1.8 });
  await waitIdle(bot);
  const acc = store.account(add.account!.id)!;
  assert.equal(acc.enabled, false);
  assert.match(acc.status ?? '', /pausada/);
  assert.equal(store.bets(1, 0).length, 0);
  store.close();
});

test('depósito gera PIX, consulta status e saque vai só para o CPF do titular', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const sent: Array<{ url: string; body: string }> = [];
  const jwt = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.y`;
  const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body) });
  let needDoc = true;
  const http = {
    async get(url: string) {
      if (url.includes('/bonus/balance')) return ok({ data: { balance: 80 } });
      if (url.includes('/balance/deposit/tx-1')) return ok({ data: 'Approved' });
      return { status: 404, text: '' };
    },
    async post(url: string, body: string) {
      sent.push({ url, body });
      if (url.endsWith('/auth/login')) return ok({ data: { accessToken: 'site-jwt' } });
      if (url.endsWith('/sportsbook/altenar/session')) return ok({ data: { token: 'alt' } });
      if (url.endsWith('WidgetAuth/SignIn')) return ok({ accessToken: jwt });
      if (url.endsWith('/balance/deposit')) {
        const b = JSON.parse(body) as { document?: string };
        if (needDoc && !b.document) return { status: 400, text: JSON.stringify({ status: 400, error: 'document_required' }) };
        return ok({ data: { key: '00020126PIXCOPIAECOLA', tx_id: 'tx-1' } });
      }
      if (url.endsWith('/withdraw/request')) return ok({ status: 200, user_message: 'Saque em processamento' });
      return { status: 404, text: '' };
    },
  } as unknown as HttpClient;
  const bot = new BoostBot(store, [SITE], () => [], () => http, OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('account' in add && add.account);
  const id = add.account.id;

  const first = await bot.deposit(1, { id, value: '50' });
  assert.equal(first.ok, false);
  assert.equal('needsDocument' in first && first.needsDocument, true);
  const dep = await bot.deposit(1, { id, value: '50', document: '123.456.789-09' });
  assert.ok(dep.ok && 'pix' in dep && dep.pix === '00020126PIXCOPIAECOLA');
  assert.match(('qr' in dep && dep.qr) || '', /^<svg[\s\S]*<\/svg>\s*$/, 'QR code do PIX em SVG');
  assert.equal(JSON.parse(sent.filter((x) => x.url.endsWith('/balance/deposit')).pop()!.body).document, '12345678909');
  assert.deepEqual(await bot.depositStatus(1, { id, txId: 'tx-1' }), { ok: true, status: 'Approved' });
  assert.equal(store.account(id)!.balance, 80);

  const w = await bot.withdraw(1, { id, value: '30,50' });
  assert.equal(w.ok, true);
  const wb = JSON.parse(sent.find((x) => x.url.endsWith('/withdraw/request'))!.body);
  assert.deepEqual(wb, { gateway_id: 1, money_type_id: 1, value: 30.5 }, 'sem chave PIX: vai para o CPF do titular');

  // Conta de outro usuário: nada.
  assert.equal((await bot.withdraw(2, { id, value: 10 })).error, 'conta não encontrada');
  assert.equal((await bot.deposit(1, { id, value: '0' })).error, 'valor inválido (mínimo R$ 1)');
  store.close();
  needDoc = false;
});

test('odds alvo: lista padrão 1,50 e 1,55, adicionar, remover e validar', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp([]), OPTS);
  assert.deepEqual(store.settings(1).targetOdds, [1.5, 1.55], 'quem nunca mexeu fica com 1,50 e 1,55');
  const r = bot.saveSettings(1, { targetOdds: [1.55, '1,6', 1.5, 1.551] });
  assert.ok('ok' in r);
  assert.deepEqual(store.settings(1).targetOdds, [1.5, 1.55, 1.6], 'ordena, aceita vírgula e tira repetida');
  bot.saveSettings(1, { targetOdds: 1.8 });
  assert.deepEqual(store.settings(1).targetOdds, [1.8], 'uma odd só ainda funciona');
  assert.match(bot.saveSettings(1, { targetOdds: [] }).error ?? '', /pelo menos uma/);
  assert.match(bot.saveSettings(1, { targetOdds: [1.5, 'x'] }).error ?? '', /entre/);
  assert.deepEqual(store.settings(1).targetOdds, [1.8], 'erro não altera');
  store.close();
});

test('verificador de atividade: pendente com a aumentada fora da casa vem como encerrada', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const bot = new BoostBot(store, [SITE], () => [listing()], () => fakeHttp([]), OPTS);
  const base = { userId: 1, accountId: 1, site: 'br365', eventName: 'A vs B', market: 'Vencedor', selection: 'A', odds: 1.5, stake: null, status: 'pending' as const, reason: 'saldo insuficiente', betId: null, url: '#', startTime: null };
  store.recordBet({ ...base, listingId: 'br365:77:4986475525' });
  store.recordBet({ ...base, listingId: 'br365:99:1' });
  const bets = bot.view(1).bets;
  assert.equal(bets.find((b) => b.listingId === 'br365:77:4986475525')?.active, true, 'ainda aberta na casa');
  assert.equal(bets.find((b) => b.listingId === 'br365:99:1')?.active, false, 'saiu da casa');
  store.close();
});

test('sem saldo: confere antes e não tenta apostar nem entra de novo até a próxima conferência', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const bot = new BoostBot(store, [SITE], () => [listing({ odds: 1.5 })], () => fakeHttp(calls, { balance: 0.4 }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  bot.saveSettings(1, { enabled: true, acceptTerms: true, modelFilter: false });
  await waitIdle(bot);
  assert.equal(calls.filter((c) => c.endsWith('placeWidget') || c.includes('GetEventDetails')).length, 0, 'não abre o jogo nem tenta apostar');
  assert.equal(store.bets(1, 0).length, 0, 'não registra tentativa');
  assert.match(store.account(add.account!.id)!.status ?? '', /^saldo insuficiente \(R\$ 0,40\)/);
  // Próxima varredura: nem entra na conta.
  calls.length = 0;
  bot.kick();
  await waitIdle(bot);
  assert.equal(calls.length, 0, 'não loga nem consulta saldo antes da próxima conferência');
  store.close();
});

test('atualizar todas: entra em cada conta ativa, lê o saldo e pula as pausadas', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp(calls), OPTS);
  const a1 = await bot.addAccount(1, { site: 'br365', login: 'um@x.com', password: 'pw' });
  const a2 = await bot.addAccount(1, { site: 'br365', login: 'dois@x.com', password: 'pw' });
  assert.ok('ok' in a1 && 'ok' in a2);
  store.updateAccount(a2.account!.id, { enabled: false });
  const r = await bot.refreshAccounts(1);
  assert.equal(r.results.length, 1, 'a pausada fica de fora');
  assert.equal(r.skipped, 1);
  assert.ok(r.results[0].ok);
  assert.equal(r.results[0].balance, 50);
  assert.equal(store.account(a1.account!.id)!.status, 'ok');
  store.close();
});

test('resultados: lê green, red e aberta na casa, calcula o lucro e confere a aberta de novo depois', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const houseBets: Record<number, unknown> = {
    11: { status: 1, totalStake: 100, totalWin: 150, selections: [{ eventScore: '1:3' }] },
    12: { status: 2, totalStake: 50, totalWin: 75, selections: [{ eventScore: '0:0' }] },
    13: { status: 0, totalStake: 40, totalWin: 60, selections: [{ eventScore: '1:0' }] },
  };
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp(calls, { bets: houseBets }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  const now = Date.now();
  const base = { userId: 1, accountId: add.account!.id, site: 'br365', market: 'Vencedor', odds: 1.5, url: '#', reason: null, status: 'placed' as const };
  store.recordBet({ ...base, listingId: 'br365:1:1', eventName: 'A vs B', selection: 'A', stake: 100, betId: '11', startTime: now - 3_600_000 });
  store.recordBet({ ...base, listingId: 'br365:2:2', eventName: 'C vs D', selection: 'D', stake: 50, betId: '12', startTime: now - 3_600_000 });
  store.recordBet({ ...base, listingId: 'br365:3:3', eventName: 'E vs F', selection: 'E', stake: 40, betId: '13', startTime: now - 600_000 });
  store.recordBet({ ...base, listingId: 'br365:4:4', eventName: 'G vs H', selection: 'G', stake: 30, betId: '14', startTime: now + 3_600_000 });
  store.recordBet({ ...base, listingId: 'br365:5:5', eventName: 'I vs J', selection: 'I', stake: null, betId: null, startTime: null, status: 'failed' });

  for (const k of [1, 2, 3])
    store.saveModel({ listingId: `br365:${k}:${k}`, eventId: k, site: 'br365', eventName: 'x', market: 'Vencedor', selection: 'x', sport: null, pick: null, odds: 1.5, baseOdds: null, pMarket: null, pHist: 0.8, histGames: 20, p: 0.8, ev: null, verdict: null, signals: null, notes: [], form: null, lrId: null, startTime: null, at: now });
  assert.equal(await bot.checkResults(now), 3, 'o jogo que não começou fica para depois');
  assert.deepEqual([1, 2, 3].map((k) => store.model(`br365:${k}:${k}`)!.result), [1, 0, null], 'o resultado da casa fica na análise');
  const { rows } = await bot.results(1, { days: 7 });
  assert.equal(rows.length, 4, 'só as pegas');
  const by = (e: string) => rows.find((r) => r.eventName === e)!;
  assert.deepEqual([by('A vs B').result, by('A vs B').profit, by('A vs B').score], ['green', 50, '1:3']);
  assert.deepEqual([by('C vs D').result, by('C vs D').profit], ['red', -50]);
  assert.deepEqual([by('E vs F').result, by('E vs F').profit], ['open', null]);
  assert.equal(by('G vs H').checkedAt, null);

  // A aberta só volta a ser conferida depois do intervalo; aí a casa já fechou.
  calls.length = 0;
  houseBets[13] = { status: 1, totalStake: 40, totalWin: 60, selections: [{ eventScore: '2:0' }] };
  assert.equal(await bot.checkResults(now + 60_000), 0, 'conferida há pouco');
  assert.equal(await bot.checkResults(now + 11 * 60_000), 1);
  assert.equal((await bot.results(1)).rows.find((r) => r.eventName === 'E vs F')!.profit, 20);
  // Aba "Ao vivo": só as que a casa ainda não fechou.
  const all = (await bot.results(1)).rows;
  assert.deepEqual((await bot.results(1, { open: true })).rows.map((r) => r.id), all.filter((r) => r.result === 'open').map((r) => r.id));
  assert.ok(all.some((r) => r.result === 'open') && all.some((r) => r.result !== 'open'));
  store.close();
});

// Bilhete real (recorte do WidgetGetBetDetails): aposta feita à mão na 99play, perdida.
const MANUAL_BET = {
  id: 5799062028,
  status: 2,
  totalStake: 50,
  totalWin: 0,
  totalOdds: 3,
  createdDate: '2026-12-19T13:01:17.01Z',
  selections: [{ name: 'AZ Alkmaar/AZ Alkmaar e mais 1,5', marketName: 'Intervalo/Tempo Regulamentar e Total 1,5', eventName: 'Excelsior vs. AZ Alkmaar', eventScore: '1:3', eventDate: '2026-12-19T15:30:00Z', price: 3 }],
};

test('histórico da casa: lê o bilhete e a página de ids', () => {
  assert.deepEqual(parseHistoryPage({ isLastPage: false, bets: [{ id: 5 }, { id: 'x' }, { id: 7 }] }), { ids: ['5', '7'], last: false });
  assert.deepEqual(parseHistoryPage({ isLastPage: true, bets: [] }), { ids: [], last: true });
  assert.deepEqual(parseHistoryPage(null), { ids: [], last: true });
  const b = parseHistoryBet({ bet: MANUAL_BET })!;
  assert.deepEqual([b.eventName, b.market, b.selection, b.odds, b.stake, b.result, b.payout, b.score], ['Excelsior vs. AZ Alkmaar', 'Intervalo/Tempo Regulamentar e Total 1,5', 'AZ Alkmaar/AZ Alkmaar e mais 1,5', 3, 50, 'red', 0, '1:3']);
  assert.equal(b.startTime, Date.parse('2026-12-19T15:30:00Z'));
  const multi = parseHistoryBet({ bet: { ...MANUAL_BET, status: 1, totalWin: 150, selections: [...MANUAL_BET.selections, { name: 'Sim', marketName: 'Ambos', eventName: 'A vs B', eventDate: '2026-12-19T12:00:00Z' }] } })!;
  assert.deepEqual([multi.market, multi.result, multi.startTime], ['Múltipla (2)', 'green', Date.parse('2026-12-19T12:00:00Z')]);
  assert.equal(parseHistoryBet({ bet: { ...MANUAL_BET, selections: [] } }), null);
  assert.equal(parseHistoryBet({}), null);
});

test('resultados: aposta feita à mão na casa entra como red/green, sem repetir e sem duplicar as do bot', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const houseBets: Record<number, unknown> = {
    5799062028: MANUAL_BET,
    5799062029: { ...MANUAL_BET, id: 5799062029, status: 1, totalStake: 20, totalWin: 60, totalOdds: 3 },
    5799062030: { ...MANUAL_BET, id: 5799062030, status: 0 },
    11: { status: 1, totalStake: 100, totalWin: 150, selections: [{ eventScore: '1:3' }] },
  };
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp(calls, { bets: houseBets, history: [5799062028, 5799062029, 5799062030, 11] }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  // O bilhete 11 foi o bot que fez: não entra de novo.
  store.recordBet({ userId: 1, accountId: add.account!.id, site: 'br365', market: 'Vencedor', odds: 1.5, url: '#', reason: null, status: 'placed', listingId: 'br365:1:1', eventName: 'A vs B', selection: 'A', stake: 100, betId: '11', startTime: Date.now() - 3_600_000 });

  assert.equal(await bot.syncHistory(1), 2, 'a vermelha e a verde; a aberta fica de fora');
  assert.equal(await bot.syncHistory(1), 0, 'já estão no banco');
  const { rows } = await bot.results(1, { days: 7, check: true });
  const manual = rows.filter((r) => r.betId !== '11');
  assert.equal(manual.length, 2);
  const red = manual.find((r) => r.betId === '5799062028')!;
  assert.deepEqual([red.result, red.profit, red.stake, red.odds, red.eventName, red.score], ['red', -50, 50, 3, 'Excelsior vs. AZ Alkmaar', '1:3']);
  assert.equal(manual.find((r) => r.betId === '5799062029')!.profit, 40);
  assert.equal(rows.filter((r) => r.betId === '11').length, 1);
  // Fora da aba Apostas do bot (já fechadas) e sem virar aposta aberta para conferir.
  assert.equal(store.toCheck(Date.now() + 86_400_000, 0, 30).filter((b) => b.betId !== '11').length, 0);
  store.close();
});

test('status do bilhete da Altenar vira green, red, anulada, cashout ou aberta', () => {
  const r = (status: number, extra = {}) => parseBetResult({ bet: { status, totalStake: 50, totalWin: 75, ...extra } });
  assert.deepEqual(r(1), { result: 'green', payout: 75, score: null });
  assert.deepEqual(r(2), { result: 'red', payout: 0, score: null });
  assert.deepEqual(r(12), { result: 'red', payout: 25, score: null }, 'meio red devolve metade');
  assert.deepEqual(r(8), { result: 'void', payout: 50, score: null });
  assert.deepEqual(r(4, { cashOutValue: 30 }), { result: 'cashout', payout: 30, score: null });
  assert.equal(r(0)!.result, 'open');
  assert.equal(r(3)!.result, 'open');
  assert.equal(parseBetResult({ error: { errorStringCode: 'internal_error' } }), null);
});

test('resultados: aposta em aberto guarda o andamento ao vivo; quando fecha, some', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const houseBets: Record<number, unknown> = { 21: { status: 0, totalStake: 50, totalWin: 75, selections: [{ eventScore: '90:96' }] } };
  const analyzer = { live: async (b: { score?: string | null }) => ({ state: 'behind', text: `placar ${b.score}`, current: 5, target: 10, at: 1 }) };
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp([], { bets: houseBets }), OPTS, analyzer as never);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  const now = Date.now();
  store.recordBet({ userId: 1, accountId: add.account!.id, listingId: 'br365:9:9', site: 'br365', eventName: 'A vs B', market: 'Rebotes', selection: 'X mais 9,5', odds: 1.5, stake: 50, status: 'placed', reason: null, betId: '21', url: '#', startTime: now - 600_000 });
  await bot.checkResults(now);
  assert.deepEqual((await bot.results(1)).rows[0]!.live, { state: 'behind', text: 'placar 90:96', current: 5, target: 10, at: 1 });
  houseBets[21] = { status: 1, totalStake: 50, totalWin: 75 };
  await bot.checkResults(now + 4 * 60_000);
  const row = (await bot.results(1)).rows[0]!;
  assert.equal(row.result, 'green');
  assert.equal(row.live, null);
  store.close();
});

test('aposta decidida no ao vivo: confere na casa na hora e avisa o green com o saldo novo', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const houseBets: Record<number, unknown> = { 31: { status: 1, totalStake: 20, totalWin: 50 } };
  const bot = new BoostBot(store, [SITE], () => [], () => fakeHttp([], { bets: houseBets, balance: 130 }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  const id = add.account!.id;
  const now = Date.now();
  store.recordBet({ userId: 1, accountId: id, listingId: 'br365:7:7', site: 'br365', eventName: 'A vs B', market: 'Pontos', selection: 'X mais 20,5', odds: 2.5, stake: 20, status: 'placed', reason: null, betId: '31', url: '#', startTime: now - 600_000 });
  // Conferida há pouco (fora do intervalo normal), mas o ao vivo disse que bateu: confere mesmo assim.
  store.touchChecked(store.openFor(['br365:7:7'])[0]!.id);
  const got: unknown[] = [];
  bot.onSettled = (userId, ev) => got.push({ userId, ...ev });
  bot.checkListings(['br365:7:7'], [0]);
  for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 5));
  const betId = (got[0] as { bets: { id: number }[] }).bets[0]!.id;
  assert.deepEqual(got, [
    {
      userId: 1,
      bets: [{ id: betId, listingId: 'br365:7:7', accountId: id, site: 'br365', eventName: 'A vs B', selection: 'X mais 20,5', odds: 2.5, stake: 20, result: 'green', payout: 50, profit: 30, was: null }],
      accounts: [{ id, balance: 130, pending: 0 }],
    },
  ]);
  assert.equal(store.account(id)!.balance, 130);
  assert.equal(store.openFor(['br365:7:7']).length, 0);
  store.close();
});

test('bateu no ao vivo: green na hora (a receber no saldo) e a casa confirma depois sem somar duas vezes', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const houseBets: Record<number, unknown> = { 41: { status: 0, totalStake: 20, totalWin: 50 }, 42: { status: 0, totalStake: 10, totalWin: 20 } };
  let balance = 100;
  const http = () => {
    const h = fakeHttp([], { bets: houseBets });
    const get = h.get.bind(h);
    h.get = async (url: string) => (url.includes('/bonus/balance') ? { status: 200, text: JSON.stringify({ data: { balance } }) } : get(url));
    return h;
  };
  const bot = new BoostBot(store, [SITE], () => [], http, OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'pw' });
  assert.ok('ok' in add);
  const id = add.account!.id;
  const now = Date.now();
  const base = { userId: 1, accountId: id, site: 'br365', market: 'Pontos', odds: 2.5, status: 'placed' as const, reason: null, url: '#', startTime: now - 600_000 };
  store.recordBet({ ...base, listingId: 'L-won', eventName: 'A vs B', selection: 'X mais 20,5', stake: 20, betId: '41' });
  store.recordBet({ ...base, listingId: 'L-lost', eventName: 'A vs B', selection: 'Y menos 5,5', odds: 2, stake: 10, betId: '42' });
  const got: SettledEvent[] = [];
  bot.onSettled = (_u, ev) => got.push(ev);

  // O ao vivo decide as duas: green e red provisórios, com 50 a receber na conta.
  bot.decided([
    { listingId: 'L-won', live: { state: 'won', text: '21 pontos · já bateu', current: 21, target: 21, at: now } },
    { listingId: 'L-lost', live: { state: 'lost', text: '6 pontos · passou', current: 6, target: 5, at: now } },
  ]);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0]!.bets.map((b) => [b.listingId, b.result, b.payout, b.profit, b.provisional]).sort(), [
    ['L-lost', 'red', 0, -10, true],
    ['L-won', 'green', 50, 30, true],
  ]);
  assert.deepEqual(got[0]!.accounts, [{ id, balance: 100, pending: 50 }]);
  assert.equal(bot.view(1).accounts[0]!.pending, 50);
  const rows = (await bot.results(1)).rows;
  assert.deepEqual(rows.map((r) => [r.listingId, r.result, r.profit, r.provisional]).sort(), [
    ['L-lost', 'red', -10, true],
    ['L-won', 'green', 30, true],
  ]);
  // Repetir a mesma decisão não avisa de novo.
  bot.decided([{ listingId: 'L-won', live: { state: 'won', text: '22 pontos · já bateu', at: now } }]);
  assert.equal(got.length, 1);

  // A casa paga: saldo lido nela já tem os 50, e o "a receber" zera (não soma duas vezes).
  houseBets[41] = { status: 1, totalStake: 20, totalWin: 50 };
  balance = 150;
  bot.checkListings(['L-won'], [0]);
  for (let i = 0; i < 100 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(got.length, 2);
  assert.deepEqual(got[1]!.bets.map((b) => [b.listingId, b.result, b.was]), [['L-won', 'green', 'won']]);
  assert.deepEqual(got[1]!.accounts, [{ id, balance: 150, pending: 0 }]);
  store.close();
});
