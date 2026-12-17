import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AuthService, type AuthOptions } from '../src/auth/AuthService.js';
import { hashPassword } from '../src/auth/crypto.js';
import { BillingService } from '../src/billing/BillingService.js';
import { startServer } from '../src/server.js';

const OPTS: AuthOptions = {
  dbPath: ':memory:',
  secret: 'segredo-de-teste-com-tamanho-suficiente',
  sessionDays: 7,
  secureCookies: false,
  adminEmail: 'chefe@exemplo.com',
  adminPassword: 'senha-do-admin',
  adminForceReset: false,
  maxFailures: 3,
  lockMs: 60_000,
};
const BILL = {
  priceUsd: 60,
  days: 30,
  evmAddress: '0x1652f0e2CbAD4FBcF3276b5B8cBC43aA4bb6eC97',
  solAddress: '4Y9ksyun583oTKGSxJpX8M9uRpooQFPPb9jsQiXTdVxc',
};
const DAY = 86_400_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const J = async (r: Promise<Response>): Promise<any> => (await r).json();

type Row = { id: number; units: number; amount: number; status: string; user_id: number | null };
const rowOf = (b: BillingService, auth: AuthService, email: string) =>
  auth.store.db.prepare('SELECT * FROM payments WHERE email = ? ORDER BY id DESC').get(email) as unknown as Row;
// markPaid é público; a linha vem do banco como PaymentRow
const pay = (b: BillingService, row: Row) => b.markPaid(row as never, null, 'teste', null);

test('cobrança: só as redes com endereço, valor único com centavos de identificação', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    const off = new BillingService(auth, { ...BILL, evmAddress: '', solAddress: '' });
    assert.equal(off.ready(), false);
    assert.equal(off.methods().length, 0);

    const solOnly = new BillingService(auth, { ...BILL, evmAddress: 'lixo' });
    assert.ok(solOnly.methods().every((m) => m.chain === 'solana'));
    await assert.rejects(solOnly.create('base-usdc', 'a@b.com', null), /não está disponível/);

    const b = new BillingService(auth, BILL);
    assert.equal(b.ready(), true);
    assert.equal(b.methods().length, 16);
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) {
      await b.create('sol-usdc', `p${i}@x.com`, null);
      const r = rowOf(b, auth, `p${i}@x.com`);
      assert.ok(r.amount > 60 && r.amount < 61, `valor ${r.amount}`);
      assert.equal(r.units % 100, 0); // 4 casas decimais
      assert.ok(!seen.has(r.units), 'valor repetido entre cobranças abertas');
      seen.add(r.units);
    }
    await assert.rejects(b.create('doge', 'a@b.com', null), /inválida/);
  } finally {
    auth.close();
  }
});

test('pagamento novo: cria a conta com 30 dias; o link não serve duas vezes', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    const b = new BillingService(auth, BILL);
    const token = await b.create('sol-usdt', 'Novo@Cliente.com', null);
    await assert.rejects(b.register(token, 'Novo', 'senha-boa-123'), /ainda não confirmado/);
    pay(b, rowOf(b, auth, 'novo@cliente.com'));
    await assert.rejects(b.register(token, 'Novo', 'curta'), /pelo menos/);
    const r = await b.register(token, 'Novo', 'senha-boa-123');
    assert.equal(r.existed, false);
    assert.equal(r.user.email, 'novo@cliente.com');
    assert.ok(Math.abs(r.user.paidUntil! - (Date.now() + 30 * DAY)) < 60_000);
    assert.equal(auth.hasAccess(r.user), true);
    await assert.rejects(b.register(token, 'Outro', 'senha-boa-123'), /já foi usado/);
  } finally {
    auth.close();
  }
});

test('renovação: soma ao prazo atual; conta sem prazo continua sem prazo', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    const b = new BillingService(auth, BILL);
    const until = Date.now() + 5 * DAY;
    const u = auth.store.create({ email: 'velho@x.com', name: 'V', role: 'user', passwordHash: await hashPassword('senha-boa-123'), paidUntil: until });
    await b.create('sol-usdc', u.email, u.id);
    const row = rowOf(b, auth, u.email);
    pay(b, row);
    assert.ok(Math.abs(auth.store.byId(u.id)!.paidUntil! - (until + 30 * DAY)) < 1000);
    pay(b, row); // de novo: não soma duas vezes
    assert.ok(Math.abs(auth.store.byId(u.id)!.paidUntil! - (until + 30 * DAY)) < 1000);

    // vencido: conta a partir de agora
    auth.store.setPaidUntil(u.id, Date.now() - 10 * DAY);
    await b.create('sol-usdc', u.email, u.id);
    pay(b, rowOf(b, auth, u.email));
    assert.ok(Math.abs(auth.store.byId(u.id)!.paidUntil! - (Date.now() + 30 * DAY)) < 60_000);

    const free = auth.store.create({ email: 'livre@x.com', name: 'L', role: 'user', passwordHash: await hashPassword('senha-boa-123') });
    await b.create('sol-usdc', free.email, free.id);
    pay(b, rowOf(b, auth, free.email));
    assert.equal(auth.store.byId(free.id)!.paidUntil, null);

    // e-mail com conta que paga deslogado: ganha os dias e entra com a senha dele
    const token = await b.create('sol-usdc', 'velho@x.com', null);
    pay(b, rowOf(b, auth, 'velho@x.com'));
    const before = auth.store.byId(u.id)!.paidUntil!;
    const r = await b.register(token, '', 'qualquer-senha-123');
    assert.equal(r.existed, true);
    assert.ok(Math.abs(auth.store.byId(u.id)!.paidUntil! - (before + 30 * DAY)) < 1000);
  } finally {
    auth.close();
  }
});

test('servidor: acesso vencido vai para /assinar; páginas e rotas de pagamento são públicas', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  for (const f of ['index.html', 'login.html', 'admin.html', 'assinar.html', 'pagamento.html', 'cadastro.html']) writeFileSync(path.join(pub, f), `<!doctype html><title>${f}</title>`);
  const auth = await AuthService.create(OPTS);
  const billing = new BillingService(auth, BILL);
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, auth, billing, api: { ping: () => ({ pong: true }) }, snapshot: () => ({}) });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  const post = (p: string, body: unknown, cookie = '') =>
    fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  try {
    for (const p of ['/assinar', '/pagamento', '/cadastro']) assert.equal((await fetch(base + p, { redirect: 'manual' })).status, 200, p);
    const opts = await J(fetch(`${base}/pay/options`));
    assert.equal(opts.priceUsd, 60);
    assert.equal(opts.days, 30);
    assert.equal(opts.me, null);

    const created = await post('/pay/create', { method: 'sol-usdc', email: 'cli@x.com' });
    assert.equal(created.status, 200);
    const { token, url } = (await created.json()) as { token: string; url: string };
    assert.match(url, /^\/pagamento\?t=/);
    const st = await J(fetch(`${base}/pay/status?t=${token}`));
    assert.equal(st.payment.status, 'pending');
    assert.equal(st.payment.crypto.address, BILL.solAddress);
    assert.match(st.payment.crypto.amount, /^60\.\d{4}$/);
    assert.equal((await post('/pay/create', { method: 'sol-usdc', email: 'nao-e-email' })).status, 400);
    assert.equal((await fetch(`${base}/pay/status?t=nada`)).status, 404);

    // admin confirma; o cadastro cria a conta e já entra
    const login = await post('/auth/login', { email: OPTS.adminEmail, password: OPTS.adminPassword });
    const admin = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const list = await J(fetch(`${base}/api/admin/payments`, { headers: { cookie: admin } }));
    assert.equal(list.payments.length, 1);
    assert.equal((await post(`/api/admin/payments/${list.payments[0].id}/confirm`, {}, admin)).status, 200);
    const reg = await post('/pay/register', { t: token, name: 'Cli', password: 'senha-boa-123' });
    assert.equal(reg.status, 200);
    const cli = (reg.headers.get('set-cookie') ?? '').split(';')[0];
    assert.equal((await fetch(`${base}/api/ping`, { headers: { cookie: cli } })).status, 200);

    // venceu: painel e API barrados, /api/me e /pay continuam
    const id = auth.store.list().find((u) => u.email === 'cli@x.com')!.id;
    auth.store.setPaidUntil(id, Date.now() - 1000);
    const page = await fetch(`${base}/`, { headers: { cookie: cli }, redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/assinar?venceu=1');
    assert.equal((await fetch(`${base}/api/ping`, { headers: { cookie: cli } })).status, 402);
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: cli } })).status, 200);
    const mine = await J(fetch(`${base}/pay/options`, { headers: { cookie: cli } }));
    assert.equal(mine.me.hasAccess, false);

    // admin devolve o acesso
    assert.equal((await post(`/api/admin/users/${id}/access`, { days: 30 }, admin)).status, 200);
    assert.equal((await fetch(`${base}/api/ping`, { headers: { cookie: cli } })).status, 200);
    assert.equal((await post(`/api/admin/users/${id}/access`, { days: 30 }, cli)).status, 403);

    // todos sem prazo -> 30 dias (o admin fica sem prazo; quem já tem prazo não muda)
    const old = auth.store.create({ email: 'antigo@x.com', name: 'Antigo', role: 'user', passwordHash: 'x' });
    const cliUntil = auth.store.byId(id)!.paidUntil;
    assert.equal((await post('/api/admin/users/access-all', { days: 30 }, cli)).status, 403);
    const all = await post('/api/admin/users/access-all', { days: 30 }, admin);
    assert.equal(all.status, 200);
    assert.equal((await all.json()).changed, 1);
    const until = auth.store.byId(old.id)!.paidUntil!;
    assert.ok(Math.abs(until - (Date.now() + 30 * 86_400_000)) < 60_000);
    assert.equal(auth.store.byId(id)!.paidUntil, cliUntil);
    assert.equal(auth.store.list().find((u) => u.role === 'admin')!.paidUntil, null);
  } finally {
    await server.close();
    auth.close();
  }
});
