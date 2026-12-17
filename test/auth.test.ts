import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AuthService, COOKIE, type AuthOptions } from '../src/auth/AuthService.js';
import { hashPassword, parseCookies, signSession, verifyPassword, verifySession } from '../src/auth/crypto.js';
import { startServer } from '../src/server.js';

const OPTS: AuthOptions = {
  dbPath: ':memory:',
  secret: 'segredo-de-teste-com-tamanho-suficiente',
  sessionDays: 7,
  secureCookies: false,
  adminEmail: 'Chefe@Exemplo.com',
  adminPassword: 'senha-do-admin',
  adminForceReset: false,
  maxFailures: 3,
  lockMs: 60_000,
};

test('senha: hash confere só com a senha certa', async () => {
  const h = await hashPassword('correta-123');
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword('correta-123', h), true);
  assert.equal(await verifyPassword('errada-123', h), false);
  assert.equal(await verifyPassword('x', 'lixo'), false);
});

test('sessão: assinatura rejeita token alterado, segredo errado e expirado', () => {
  const now = Date.now();
  const token = signSession({ uid: 7, v: 1, exp: now + 60_000 }, 's1');
  assert.deepEqual(verifySession(token, 's1', now), { uid: 7, v: 1, exp: now + 60_000 });
  assert.equal(verifySession(token, 's2', now), null);
  assert.equal(verifySession(token, 's1', now + 120_000), null);
  const [payload, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 1, v: 1, exp: now + 60_000 })).toString('base64url');
  assert.equal(verifySession(`${forged}.${sig}`, 's1', now), null);
  assert.equal(verifySession(`${payload}.`, 's1', now), null);
  assert.equal(verifySession('', 's1', now), null);
});

test('cookies: parse simples', () => {
  assert.deepEqual(parseCookies('a=1; hs_session=abc.def; b=x%20y'), { a: '1', hs_session: 'abc.def', b: 'x y' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('bootstrap cria o primeiro admin e o login funciona (e-mail sem diferença de maiúsculas)', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    assert.equal(auth.store.count(), 1);
    const r = await auth.login('  chefe@exemplo.COM ', 'senha-do-admin', '1.1.1.1');
    assert.ok('user' in r);
    assert.equal(r.user.role, 'admin');
    const bad = await auth.login('chefe@exemplo.com', 'errada', '1.1.1.1');
    assert.ok('error' in bad && bad.status === 401);
    const unknown = await auth.login('ninguem', 'qualquer', '1.1.1.1');
    assert.ok('error' in unknown && unknown.status === 401);
    assert.equal(bad.error, unknown.error, 'mesma mensagem para senha errada e usuário inexistente');
  } finally {
    auth.close();
  }
});

test('limite de tentativas bloqueia por e-mail e libera depois do prazo', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) await auth.login('chefe@exemplo.com', 'errada', `10.0.0.${i}`, t0 + i);
    const locked = await auth.login('chefe@exemplo.com', 'senha-do-admin', '10.0.0.9', t0 + 10);
    assert.ok('error' in locked && locked.status === 429, 'senha certa também é recusada durante o bloqueio');
    const later = await auth.login('chefe@exemplo.com', 'senha-do-admin', '10.0.0.9', t0 + 61_000);
    assert.ok('user' in later);
  } finally {
    auth.close();
  }
});

test('conta desativada não entra', async () => {
  const auth = await AuthService.create(OPTS);
  try {
    const u = auth.store.create({ email: 'joao', name: 'João', role: 'user', passwordHash: await hashPassword('senha-joao') });
    auth.store.update(u.id, { active: false });
    const r = await auth.login('joao', 'senha-joao', '2.2.2.2');
    assert.ok('error' in r && /desativada/.test(r.error));
  } finally {
    auth.close();
  }
});

test('ADMIN_FORCE_RESET redefine a senha do admin ao iniciar', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'auth-'));
  const dbPath = path.join(dir, 'auth.db');
  const a = await AuthService.create({ ...OPTS, dbPath });
  a.close();
  const b = await AuthService.create({ ...OPTS, dbPath, adminPassword: 'nova-senha-123', adminForceReset: true });
  try {
    assert.ok('user' in (await b.login('chefe@exemplo.com', 'nova-senha-123', '3.3.3.3')));
    assert.ok('error' in (await b.login('chefe@exemplo.com', 'senha-do-admin', '3.3.3.3')));
  } finally {
    b.close();
  }
});

// ---------------------------------------------------------------- servidor HTTP

async function withServer(fn: (base: string, auth: AuthService) => Promise<void>) {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  for (const f of ['index.html', 'login.html', 'admin.html']) writeFileSync(path.join(pub, f), `<!doctype html><title>${f}</title>`);
  const auth = await AuthService.create(OPTS);
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, auth, api: { ping: () => ({ pong: true }) }, snapshot: () => ({}) });
  await server.listening;
  try {
    await fn(`http://127.0.0.1:${server.port()}`, auth);
  } finally {
    await server.close();
    auth.close();
  }
}

const post = (url: string, body: unknown, cookie = '', extra: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', cookie, ...extra }, body: JSON.stringify(body) });

async function loginCookie(base: string, email: string, password: string): Promise<string> {
  const res = await post(`${base}/auth/login`, { email, password });
  assert.equal(res.status, 200);
  const set = res.headers.get('set-cookie') ?? '';
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  return set.split(';')[0];
}

test('servidor: sem login, página vai para /login e API dá 401', async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
    const admin = await fetch(`${base}/admin`, { redirect: 'manual' });
    assert.equal(admin.headers.get('location'), '/login?next=%2Fadmin');
    // Leitor de prévia de link: a página principal responde a prévia direto, sem redirecionar.
    const bot = await fetch(`${base}/`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' } });
    assert.equal(bot.status, 200);
    assert.match(await bot.text(), /og:image" content="https:\/\/herosures\.app\/landing\/og-assinar\.jpg"/);
    const wa = await fetch(`${base}/`, { redirect: 'manual', headers: { 'user-agent': 'WhatsApp/2.23.20.0' } });
    assert.equal(wa.status, 200);
    // Painel continua fechado para o robô em outras páginas.
    assert.equal((await fetch(`${base}/admin`, { redirect: 'manual', headers: { 'user-agent': 'Discordbot/2.0' } })).status, 302);
    assert.equal((await fetch(`${base}/api/ping`)).status, 401);
    assert.equal((await fetch(`${base}/login`)).status, 200);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test('servidor: login abre o painel; usuário comum não vê o admin; logout derruba', async () => {
  await withServer(async (base, auth) => {
    const adminCookie = await loginCookie(base, 'chefe@exemplo.com', 'senha-do-admin');
    assert.equal((await fetch(`${base}/`, { headers: { cookie: adminCookie }, redirect: 'manual' })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/api/ping`, { headers: { cookie: adminCookie } })).json(), { pong: true });

    // admin cria um usuário comum pela API
    const created = await post(`${base}/api/admin/users`, { email: 'Maria', name: 'Maria', password: 'senha-maria', role: 'user' }, adminCookie);
    assert.equal(created.status, 201);
    const maria = (await created.json()) as { id: number; email: string };
    assert.equal(maria.email, 'maria');
    assert.equal('passwordHash' in maria, false);

    const userCookie = await loginCookie(base, 'maria', 'senha-maria');
    assert.equal((await fetch(`${base}/api/admin/users`, { headers: { cookie: userCookie } })).status, 403);
    assert.equal((await fetch(`${base}/admin`, { headers: { cookie: userCookie }, redirect: 'manual' })).headers.get('location'), '/');
    const meRes = await fetch(`${base}/api/me`, { headers: { cookie: userCookie } });
    assert.deepEqual(await meRes.json(), { id: maria.id, email: 'maria', name: 'Maria', role: 'user', paidUntil: null, hasAccess: true, hiddenBooks: [] });

    // revogar as sessões derruba o cookie antigo na hora
    assert.equal((await post(`${base}/api/admin/users/${maria.id}/revoke`, {}, adminCookie)).status, 200);
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: userCookie } })).status, 401);

    // logout limpa o cookie
    const out = await post(`${base}/auth/logout`, {}, adminCookie);
    assert.match(out.headers.get('set-cookie') ?? '', new RegExp(`${COOKIE}=;.*Max-Age=0`));
    assert.ok(auth.store.recentLogins().some((e) => e.ok && e.email === 'maria'));
  });
});

test('servidor: protege o último admin, a própria conta e pedidos de outra origem', async () => {
  await withServer(async (base, auth) => {
    const cookie = await loginCookie(base, 'chefe@exemplo.com', 'senha-do-admin');
    const meId = auth.store.list()[0].id;
    const selfDemote = await fetch(`${base}/api/admin/users/${meId}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ role: 'user' }) });
    assert.equal(selfDemote.status, 400);
    const selfDelete = await fetch(`${base}/api/admin/users/${meId}`, { method: 'DELETE', headers: { 'content-type': 'application/json', cookie } });
    assert.equal(selfDelete.status, 400);

    const csrf = await post(`${base}/api/admin/users`, { email: 'x', password: 'senha-xxxxx' }, cookie, { origin: 'https://site-malicioso.com' });
    assert.equal(csrf.status, 403);
    const form = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
    assert.equal(form.status, 415);

    const shortPw = await post(`${base}/api/admin/users`, { email: 'curta', password: '123' }, cookie);
    assert.equal(shortPw.status, 400);
    const dup = await post(`${base}/api/admin/users`, { email: 'CHEFE@exemplo.com', password: 'senha-xxxxx' }, cookie);
    assert.equal(dup.status, 409);

    // troca a própria senha: a sessão atual continua (cookie novo), a senha antiga deixa de valer
    const change = await post(`${base}/api/me/password`, { current: 'senha-do-admin', next: 'outra-senha-1' }, cookie);
    assert.equal(change.status, 200);
    const fresh = (change.headers.get('set-cookie') ?? '').split(';')[0];
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: fresh } })).status, 200);
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie } })).status, 401);
    assert.equal((await post(`${base}/auth/login`, { email: 'chefe@exemplo.com', password: 'senha-do-admin' })).status, 401);
  });
});

test('servidor: status das fontes só para administradores (API e WebSocket)', async () => {
  const { WebSocket } = await import('ws');
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  const auth = await AuthService.create(OPTS);
  const server = startServer({
    port: 0,
    host: '127.0.0.1',
    publicDir: pub,
    auth,
    api: { sources: () => [{ book: 'stake' }], health: () => [], ping: () => ({ pong: true }) },
    snapshot: () => ({ type: 'snapshot', opportunities: [], sources: [{ book: 'stake' }], health: [{ book: 'stake' }] }),
  });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  try {
    const adminCookie = await loginCookie(base, 'chefe@exemplo.com', 'senha-do-admin');
    await post(`${base}/api/admin/users`, { email: 'ana', password: 'senha-da-ana', role: 'user' }, adminCookie);
    const userCookie = await loginCookie(base, 'ana', 'senha-da-ana');

    assert.equal((await fetch(`${base}/api/sources`, { headers: { cookie: userCookie } })).status, 403);
    assert.equal((await fetch(`${base}/api/health`, { headers: { cookie: userCookie } })).status, 403);
    assert.equal((await fetch(`${base}/api/ping`, { headers: { cookie: userCookie } })).status, 200);
    assert.equal((await fetch(`${base}/api/sources`, { headers: { cookie: adminCookie } })).status, 200);

    const firstMessage = (cookie: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`, { headers: { cookie } });
        ws.once('message', (d) => {
          resolve(JSON.parse(String(d)));
          ws.close();
        });
        ws.once('error', reject);
      });
    const forUser = await firstMessage(userCookie);
    assert.equal(forUser.type, 'snapshot');
    assert.deepEqual(forUser.opportunities, []);
    assert.equal('sources' in forUser, false);
    assert.equal('health' in forUser, false);
    const forAdmin = await firstMessage(adminCookie);
    assert.deepEqual(forAdmin.sources, [{ book: 'stake' }]);
  } finally {
    await server.close();
    auth.close();
  }
});

test('casas exclusivas: só o usuário liberado vê; admin vê todas; mudança derruba o painel', async () => {
  const { WebSocket } = await import('ws');
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  const auth = await AuthService.create(OPTS);
  const server = startServer({
    port: 0,
    host: '127.0.0.1',
    publicDir: pub,
    auth,
    api: { seen: (_p, v) => ({ hidden: [...v.hidden], admin: v.admin }) },
    snapshot: (c) => ({ type: 'snapshot', hiddenBooks: [...c.hidden] }),
  });
  auth.onAccessChange = (users) => server.dropClients((c) => (users === 'all' ? !c.admin : c.userId != null && users.includes(c.userId)));
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  const put = (url: string, body: unknown, cookie: string) =>
    fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  try {
    const adminCookie = await loginCookie(base, 'chefe@exemplo.com', 'senha-do-admin');
    const ana = (await (await post(`${base}/api/admin/users`, { email: 'ana', password: 'senha-da-ana', role: 'user' }, adminCookie)).json()) as { id: number };
    const bia = (await (await post(`${base}/api/admin/users`, { email: 'bia', password: 'senha-da-bia', role: 'user' }, adminCookie)).json()) as { id: number };
    const anaCookie = await loginCookie(base, 'ana', 'senha-da-ana');
    const biaCookie = await loginCookie(base, 'bia', 'senha-da-bia');
    const seen = async (cookie: string) => (await (await fetch(`${base}/api/seen`, { headers: { cookie } })).json()) as { hidden: string[] };

    // sem casa exclusiva, ninguém tem nada escondido
    assert.deepEqual((await seen(anaCookie)).hidden, []);

    // casa desconhecida é recusada; usuário comum não mexe nisso
    assert.equal((await put(`${base}/api/admin/books`, { exclusive: ['naoexiste'] }, adminCookie)).status, 400);
    assert.equal((await put(`${base}/api/admin/books`, { exclusive: ['spartans'] }, anaCookie)).status, 403);

    // painel da ana aberto: tornar uma casa exclusiva o derruba (ele reconecta com o acesso novo)
    const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`, { headers: { cookie: anaCookie } });
    await new Promise((r) => ws.once('message', r));
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    assert.equal((await put(`${base}/api/admin/books`, { exclusive: ['spartans', 'altenar'] }, adminCookie)).status, 200);
    assert.equal(await closed, 4001);

    assert.equal((await put(`${base}/api/admin/users/${ana.id}/books`, { books: ['spartans'] }, adminCookie)).status, 200);
    assert.deepEqual((await seen(anaCookie)).hidden, ['altenar']);
    assert.deepEqual((await seen(biaCookie)).hidden.sort(), ['altenar', 'spartans']);
    assert.deepEqual((await seen(adminCookie)).hidden, []);
    const me = (await (await fetch(`${base}/api/me`, { headers: { cookie: biaCookie } })).json()) as { hiddenBooks: string[] };
    assert.deepEqual(me.hiddenBooks.sort(), ['altenar', 'spartans']);

    // o snapshot do WebSocket leva as casas escondidas do usuário
    const snap = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const w = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`, { headers: { cookie: anaCookie } });
      w.once('message', (d) => {
        resolve(JSON.parse(String(d)));
        w.close();
      });
      w.once('error', reject);
    });
    assert.deepEqual(snap.hiddenBooks, ['altenar']);

    const list = (await (await fetch(`${base}/api/admin/books`, { headers: { cookie: adminCookie } })).json()) as { exclusive: string[]; grants: Record<string, string[]> };
    assert.deepEqual(list.exclusive, ['altenar', 'spartans']);
    assert.deepEqual(list.grants[ana.id], ['spartans']);
    assert.equal(list.grants[bia.id], undefined);

    // excluir o usuário apaga as liberações dele
    assert.equal((await fetch(`${base}/api/admin/users/${ana.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json', cookie: adminCookie } })).status, 200);
    assert.deepEqual(auth.store.userBooks(ana.id), []);
  } finally {
    await server.close();
    auth.close();
  }
});

test('casas removidas: admin desliga/religa, fica guardado no banco e avisa o servidor', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  const auth = await AuthService.create(OPTS);
  auth.sourceBooks = () => ['fut365', 'br365', 'spartans'];
  const toggles: string[][] = [];
  auth.onBooksToggle = (disabled) => {
    toggles.push(disabled);
  };
  const server = startServer({
    port: 0,
    host: '127.0.0.1',
    publicDir: pub,
    auth,
    api: {},
    snapshot: () => ({ type: 'snapshot' }),
  });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  const put = (url: string, body: unknown, cookie: string) =>
    fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  try {
    assert.equal(auth.store.disabledBooks(), null, 'sem lista salva: vale o DISABLED_BOOKS do ambiente');
    const adminCookie = await loginCookie(base, 'chefe@exemplo.com', 'senha-do-admin');
    const ana = (await (await post(`${base}/api/admin/users`, { email: 'ana', password: 'senha-da-ana', role: 'user' }, adminCookie)).json()) as { id: number };
    const anaCookie = await loginCookie(base, 'ana', 'senha-da-ana');

    assert.equal((await put(`${base}/api/admin/books/disabled`, { disabled: ['naoexiste'] }, adminCookie)).status, 400);
    assert.equal((await put(`${base}/api/admin/books/disabled`, { disabled: ['br365'] }, anaCookie)).status, 403);

    const off = await put(`${base}/api/admin/books/disabled`, { disabled: ['fut365', 'br365'] }, adminCookie);
    assert.equal(off.status, 200);
    assert.deepEqual(((await off.json()) as { disabled: string[] }).disabled, ['br365', 'fut365']);
    assert.deepEqual(toggles.at(-1), ['fut365', 'br365']);
    assert.deepEqual(auth.store.disabledBooks(), ['br365', 'fut365']);

    const list = (await (await fetch(`${base}/api/admin/books`, { headers: { cookie: adminCookie } })).json()) as { disabled: string[]; configured: string[] };
    assert.deepEqual(list.disabled, ['br365', 'fut365']);
    assert.deepEqual(list.configured, ['br365', 'fut365', 'spartans']);

    // religar: some da lista de removidas
    const on = await put(`${base}/api/admin/books/disabled`, { disabled: [] }, adminCookie);
    assert.equal(on.status, 200);
    assert.deepEqual(((await on.json()) as { disabled: string[] }).disabled, []);
    assert.deepEqual(toggles.at(-1), []);
    assert.equal(ana.id > 0, true);
  } finally {
    await server.close();
    auth.close();
  }
});
