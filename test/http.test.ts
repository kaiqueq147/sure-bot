import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { pickEncoding, startServer, wireJson } from '../src/server.js';
import { JsonClient, retryAfterMs } from '../src/sources/http.js';

test('pickEncoding: brotli antes de gzip, respeitando q=0', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip;q=1.0, br;q=0'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding(undefined), null);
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

test('wireJson: números quebrados com 6 casas, inteiros e textos intactos', () => {
  assert.equal(wireJson({ odds: 27.77777777777778, at: 1796800731058, p: 0.03594546205756783, s: 'x' }), '{"odds":27.777778,"at":1796800731058,"p":0.035945,"s":"x"}');
});
