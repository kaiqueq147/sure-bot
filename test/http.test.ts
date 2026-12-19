import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { parsePrefs, pickEncoding, startServer, wireJson } from '../src/server.js';
import { workStats } from '../src/core/workQueue.js';
import { JsonFetchWorker } from '../src/core/jsonFetch.js';
import { JsonClient, retryAfterMs } from '../src/sources/http.js';

test('pickEncoding: brotli antes de gzip, respeitando q=0', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip;q=1.0, br;q=0'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding(undefined), null);
});

test('JsonFetchWorker: fetch e parse no worker, só os campos pedidos; status e erro de rede voltam', async () => {
  const events = [
    {
      id: 1,
      slug: 'a-vs-b',
      title: 'A vs B',
      description: 'texto longo '.repeat(500),
      tags: [{ slug: 'soccer', label: 'Soccer', image: 'https://img' }],
      markets: [{ id: 10, outcomes: '["A","B"]', description: 'regras '.repeat(500), feeSchedule: { rate: 0.02, takerOnly: true } }],
    },
    { id: 2, slug: 'c-vs-d', closed: true },
  ];
  const upstream = createServer((req, res) => {
    if (req.url === '/nada') return void res.writeHead(404, 'Not Found').end('{}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(events));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
  const json = new JsonFetchWorker();
  try {
    const keep = { id: true, slug: true, closed: true, tags: { slug: true }, markets: { id: true, outcomes: true, feeSchedule: true } } as const;
    const r = await json.fetch(`${base}/events`, { keep });
    assert.equal(r.ok, true);
    assert.deepEqual(r.data, [
      { id: 1, slug: 'a-vs-b', tags: [{ slug: 'soccer' }], markets: [{ id: 10, outcomes: '["A","B"]', feeSchedule: { rate: 0.02, takerOnly: true } }] },
      { id: 2, slug: 'c-vs-d', closed: true },
    ]);
    const all = await json.fetch(`${base}/events`);
    assert.deepEqual(all.data, events, 'sem keep: o JSON inteiro');
    const miss = await json.fetch(`${base}/nada`);
    assert.deepEqual([miss.ok, miss.status, miss.statusText, miss.data], [false, 404, 'Not Found', undefined]);
    await assert.rejects(json.fetch('http://127.0.0.1:1/x', { timeoutMs: 2_000 }));
  } finally {
    await json.close();
    upstream.close();
  }
});

test('retryAfterMs: segundos, data HTTP ou o padrão', () => {
  assert.equal(retryAfterMs('30', 60_000), 30_000);
  assert.equal(retryAfterMs(new Date(10_000 + 5_000).toUTCString(), 60_000, 10_000), 5_000);
  assert.equal(retryAfterMs('lixo', 60_000), 60_000);
  assert.equal(retryAfterMs(null, 60_000), 60_000);
});

test('JsonClient: pedido condicional devolve a última resposta no 304; 429 traz a espera', async () => {
  let hits = 0;
  const seen: Array<string | undefined> = [];
  const upstream = createServer((req, res) => {
    hits++;
    if (req.url === '/limite') {
      res.writeHead(429, { 'retry-after': '7' }).end('devagar');
      return;
    }
    seen.push(req.headers['if-none-match']);
    if (req.headers['if-none-match'] === '"v1"') return void res.writeHead(304).end();
    res.writeHead(200, { 'content-type': 'application/json', etag: '"v1"' }).end(JSON.stringify({ jogos: [1, 2] }));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  const { port } = upstream.address() as { port: number };
  const client = new JsonClient({ base: `http://127.0.0.1:${port}` });
  try {
    assert.deepEqual(await client.get('/lista'), { jogos: [1, 2] });
    assert.deepEqual(await client.get('/lista'), { jogos: [1, 2] });
    assert.deepEqual(seen, [undefined, '"v1"']);
    assert.equal(client.notModified, 1);
    await assert.rejects(client.get('/limite'), (e: Error & { status?: number; retryAfterMs?: number }) => e.status === 429 && e.retryAfterMs === 7_000);
    assert.equal(hits, 3);
  } finally {
    client.close();
    upstream.close();
  }
});

test('servidor: arquivos com brotli e ETag (304), API compacta e comprimida', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  const js = `const x = ${JSON.stringify('odds '.repeat(2_000))};`;
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  writeFileSync(path.join(pub, 'app.js'), js);
  const big = Array.from({ length: 200 }, (_, i) => ({ id: i, game: 'soccer', odds: 1.5 }));
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, api: { list: () => big }, snapshot: () => ({}) });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  try {
    // `fetch` descomprime sozinho: o tamanho comprimido vem no content-length.
    const first = await fetch(`${base}/app.js`, { headers: { 'accept-encoding': 'br' } });
    assert.equal(first.headers.get('content-encoding'), 'br');
    assert.ok(Number(first.headers.get('content-length')) < js.length / 10);
    assert.equal(await first.text(), js);
    const etag = first.headers.get('etag')!;
    const again = await fetch(`${base}/app.js`, { headers: { 'if-none-match': etag } });
    assert.equal(again.status, 304);

    const api = await fetch(`${base}/api/list`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(api.headers.get('content-encoding'), 'gzip');
    const text = await api.text();
    assert.ok(!text.includes('\n'), 'JSON compacto');
    assert.deepEqual(JSON.parse(text), big);
    assert.ok((await (await fetch(`${base}/api/list?pretty`)).text()).includes('\n  '));

    // Cliente sem compressão recebe o corpo cru.
    const raw = await fetch(`${base}/api/list`, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(raw.headers.get('content-encoding'), null);
    // O tempo síncrono da rota entra no /internal/perf.
    assert.ok((workStats().labels.find((l) => l.label === 'api list')?.n ?? 0) >= 3);
  } finally {
    await server.close();
  }
});

test('servidor: rota interna exige o token, recebe a query e sai comprimida', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  const big = Array.from({ length: 500 }, (_, i) => ({ id: `stake:${i}`, book: 'stake', market: 'Mais de 2,5 gols', odds: 2.1 }));
  let seen = '';
  const promos = (q: URLSearchParams) => {
    seen = q.toString();
    return { promos: big };
  };
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, api: {}, snapshot: () => ({}), internal: { token: 'segredo', routes: { promos } } });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  try {
    assert.equal((await fetch(`${base}/internal/promos`)).status, 404, 'sem token');
    assert.equal((await fetch(`${base}/internal/promos`, { headers: { 'x-internal-token': 'errado!' } })).status, 404);
    const r = await fetch(`${base}/internal/promos?reset`, { headers: { 'x-internal-token': 'segredo', 'accept-encoding': 'br' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-encoding'), 'br');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.ok(Number(r.headers.get('content-length')) < JSON.stringify({ promos: big }).length / 5);
    assert.deepEqual(await r.json(), { promos: big });
    assert.equal(seen, 'reset=');
    assert.ok(workStats().labels.some((l) => l.label === 'internal promos'));
  } finally {
    await server.close();
  }
});

test('servidor: WebSocket comprimido e transmissões agrupadas (só o último estado por chave)', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, api: {}, snapshot: () => ({ type: 'snapshot' }) });
  await server.listening;
  const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`);
  const messages: Array<{ type: string; items?: Array<Record<string, unknown>> }> = [];
  ws.on('message', (d) => messages.push(JSON.parse(String(d))));
  try {
    await new Promise((r) => ws.once('open', r));
    assert.match(ws.extensions, /permessage-deflate/);
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 1; i <= 5; i++) server.broadcast({ type: 'opportunity', opportunity: { id: 'a', profitPct: i } }, 'opp:a');
    server.broadcast({ type: 'opportunity', opportunity: { id: 'b', profitPct: 1 } }, 'opp:b');
    server.broadcast({ type: 'closed', id: 'b' }, 'opp:b');
    server.broadcast({ type: 'taken', id: 'c' });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(messages[0].type, 'snapshot');
    assert.equal(messages.length, 2, 'uma mensagem para a janela inteira');
    assert.equal(messages[1].type, 'batch');
    assert.deepEqual(messages[1].items, [
      { type: 'opportunity', opportunity: { id: 'a', profitPct: 5 } },
      { type: 'closed', id: 'b' },
      { type: 'taken', id: 'c' },
    ]);
  } finally {
    ws.close();
    await server.close();
  }
});

test('parsePrefs: chaves curtas, valores curtos, booleanos viram 1/0', () => {
  assert.deepEqual(parsePrefs(new URLSearchParams('v=2&loss=1.5&focus=stake&type=x&a-b=1')), { v: '2', loss: '1.5', focus: 'stake' });
  assert.deepEqual(parsePrefs({ ev: true, pre: false, n: 3, obj: { x: 1 }, long: 'x'.repeat(600) }), { ev: '1', pre: '0', n: '3' });
  assert.deepEqual(parsePrefs(null), {});
});

test('servidor: cada painel recebe a sua seleção e as preferências trocam na hora', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<!doctype html>');
  let changes = 0;
  const server = startServer({
    port: 0,
    host: '127.0.0.1',
    publicDir: pub,
    api: {},
    snapshot: (c) => ({ type: 'snapshot', loss: c.prefs.loss ?? null }),
    onPrefs: (c) => ({ type: 'ack', loss: c.prefs.loss }),
    onClients: () => changes++,
  });
  await server.listening;
  const open = async (query: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/ws${query}`);
    const got: Array<Record<string, unknown>> = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once('open', r));
    return { ws, got };
  };
  const a = await open('?v=2&loss=2');
  const b = await open('');
  try {
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(a.got[0], { type: 'snapshot', loss: '2' });
    assert.deepEqual(b.got[0], { type: 'snapshot', loss: null });
    assert.equal(changes, 2, 'cada conexão recalcula a demanda');

    // Mensagem com rota: só quem tem perda ligada recebe a operação com perda.
    const loss = { type: 'opportunity', opportunity: { id: 'x', profitPct: -1 } };
    server.broadcast(loss, 'opp:x', (c) => (Number(c.prefs.loss) > 0 ? loss : undefined));
    server.broadcast({ type: 'taken', id: 'y' });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(a.got[1], { type: 'batch', items: [loss, { type: 'taken', id: 'y' }] });
    assert.deepEqual(b.got[1], { type: 'taken', id: 'y' });

    // Preferências novas substituem as antigas; a resposta vai só para quem mudou.
    a.ws.send(JSON.stringify({ type: 'prefs', prefs: { v: '2', loss: '0' } }));
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(a.got[2], { type: 'ack', loss: '0' });
    assert.equal(b.got.length, 2);
    assert.equal(changes, 3);
  } finally {
    a.ws.close();
    b.ws.close();
    await server.close();
  }
});

test('servidor: HTML aponta CSS/JS com ?v= da versão e essas URLs ficam em cache longo', async () => {
  const pub = mkdtempSync(path.join(tmpdir(), 'pub-'));
  writeFileSync(path.join(pub, 'index.html'), '<link rel="stylesheet" href="/s.css" /><script src="/app.js" type="module"></script><img src="/logo.png">');
  writeFileSync(path.join(pub, 's.css'), 'body{color:red}');
  writeFileSync(path.join(pub, 'app.js'), 'console.log(1)');
  writeFileSync(path.join(pub, 'logo.png'), 'png');
  const server = startServer({ port: 0, host: '127.0.0.1', publicDir: pub, api: {}, snapshot: () => ({}) });
  await server.listening;
  const base = `http://127.0.0.1:${server.port()}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const html = await page.text();
    const js = /src="(\/app\.js\?v=[\w-]+)"/.exec(html)?.[1];
    assert.ok(js, html);
    assert.match(html, /href="\/s\.css\?v=[\w-]+"/);
    assert.match(html, /src="\/logo\.png"/, 'imagem fica como está');
    const versioned = await fetch(`${base}${js}`);
    assert.equal(versioned.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(await versioned.text(), 'console.log(1)');
    // Sem versão (ou versão velha): sempre confere.
    assert.equal((await fetch(`${base}/app.js`)).headers.get('cache-control'), 'no-cache');
    assert.equal((await fetch(`${base}/app.js?v=velha`)).headers.get('cache-control'), 'no-cache');
    assert.match((await fetch(`${base}/logo.png`)).headers.get('cache-control') ?? '', /max-age=3600/);

    // JS mudou: o HTML passa a apontar a versão nova (mesmo sem o HTML mudar no disco).
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(path.join(pub, 'app.js'), 'console.log(2)');
    const html2 = await (await fetch(`${base}/`)).text();
    const js2 = /src="(\/app\.js\?v=[\w-]+)"/.exec(html2)?.[1];
    assert.ok(js2 && js2 !== js, html2);
  } finally {
    await server.close();
  }
});

test('wireJson: números quebrados com 6 casas, inteiros e textos intactos', () => {
  assert.equal(wireJson({ odds: 27.77777777777778, at: 1796800731058, p: 0.03594546205756783, s: 'x' }), '{"odds":27.777778,"at":1796800731058,"p":0.035945,"s":"x"}');
});

test('HttpClient com concurrency: até N requisições juntas, as outras esperam a vez', async () => {
  const { HttpClient } = await import('../src/sources/impit.js');
  const h = new HttpClient({ concurrency: 3 });
  let active = 0;
  let peak = 0;
  (h as unknown as { ensure: () => Promise<unknown> }).ensure = async () => ({
    fetch: async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return { status: 200, headers: { get: () => null }, text: async () => 'ok' };
    },
  });
  const t = Date.now();
  const rs = await Promise.all(Array.from({ length: 9 }, (_, i) => h.get(`https://x/${i}`)));
  assert.equal(rs.every((r) => r.status === 200), true);
  assert.equal(peak, 3);
  assert.ok(Date.now() - t < 9 * 15, 'em paralelo, não uma por vez');
});
