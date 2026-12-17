import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoostBot } from '../src/bot/BoostBot.js';
import { BotStore, SecretBox } from '../src/bot/BotStore.js';
import { buildPlaceBody, listingTarget, parseBalance, parsePlaceResponse, type BotSite, type EventDetails } from '../src/bot/altenarBet.js';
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
    { id: 4986475525, price: 1.8, priceType: 0, marketId: 1890783856, selectionTypeId: 1 },
  );
});

test('bilhete recusa odd sem aumento, suspensa ou abaixo da mínima', () => {
  assert.throws(() => buildPlaceBody(DETAILS, 4986475526, 10, 'x'), /aumentada acabou/);
  assert.throws(() => buildPlaceBody(DETAILS, 999, 10, 'x'), /não está mais/);
  assert.throws(() => buildPlaceBody(DETAILS, 4986475525, 10, 'x', { minOdds: 2 }), /abaixo da mínima/);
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
function fakeHttp(calls: string[], opts: { badLogin?: boolean } = {}) {
  const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body) });
  const jwt = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.y`;
  const http = {
    async get(url: string) {
      calls.push(`GET ${new URL(url).pathname}`);
      if (url.includes('/bonus/balance')) return ok({ data: { balance: 50 } });
      if (url.includes('GetEventDetails')) return ok(DETAILS);
      return { status: 404, text: '' };
    },
    async post(url: string, body: string) {
      calls.push(`POST ${new URL(url).pathname}`);
      if (url.endsWith('/auth/login'))
        return opts.badLogin ? { status: 401, text: JSON.stringify({ user_message: 'E-mail ou senha incorretos.' }) } : ok({ data: { accessToken: 'site-jwt' } });
      if (url.endsWith('/sportsbook/altenar/session')) return ok({ data: { token: 'alt' } });
      if (url.endsWith('WidgetAuth/SignIn')) return ok({ accessToken: jwt });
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
  bot.saveSettings(1, { enabled: true, acceptTerms: true });
  await waitIdle(bot);

  const bets = store.bets(1, 0);
  assert.equal(bets.length, 1, 'só a aumentada >= 1.50 do site da conta');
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
  assert.match(view.ignored[0].reason, /abaixo da mínima/);
  assert.ok(!JSON.stringify(view).includes('pw'), 'a senha nunca sai na API');
  // Outro usuário não mexe na conta.
  assert.equal(bot.removeAccount(2, { id: view.accounts[0].id }).error, 'conta não encontrada');
  store.close();
});

test('senha errada pausa a conta em vez de insistir', async () => {
  const store = await BotStore.open(':memory:', 'segredo');
  const calls: string[] = [];
  const bot = new BoostBot(store, [SITE], () => [listing()], () => fakeHttp(calls, { badLogin: true }), OPTS);
  const add = await bot.addAccount(1, { site: 'br365', login: 'eu@x.com', password: 'errada' });
  assert.ok('ok' in add && !add.test.ok);
  store.updateAccount(add.account!.id, { enabled: true });
  bot.saveSettings(1, { enabled: true, acceptTerms: true });
  await waitIdle(bot);
  const acc = store.account(add.account!.id)!;
  assert.equal(acc.enabled, false);
  assert.match(acc.status ?? '', /pausada/);
  assert.equal(store.bets(1, 0).length, 0);
  store.close();
});
