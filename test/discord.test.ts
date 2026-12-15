import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DiscordPromoAlerts, promoMessage } from '../src/core/discordAlerts.js';
import type { PromoListing } from '../src/types.js';

const promo = (id: string, odds: number): PromoListing => ({
  id, book: 'betou', kind: 'boost', eventName: 'A vs B', market: 'Vencedor', selection: 'A',
  baseOdds: 1.25, odds, boostPct: 20, coverable: false, url: 'https://betou.fun/x', updatedAt: 0,
});

test('mensagem do Discord traz @here, casa com ícone e link', () => {
  const m = promoMessage(promo('1', 1.5), { mentionHere: true, publicUrl: 'https://herosures.app' });
  assert.match(m.content, /^@here /);
  assert.deepEqual(m.allowed_mentions.parse, ['everyone']);
  assert.equal(m.embeds[0].author.name, 'Betou');
  assert.equal(m.embeds[0].author.icon_url, 'https://herosures.app/icons/books/betou.png');
  assert.equal(m.embeds[0].url, 'https://betou.fun/x');
});

test('alerta só a odd exata e uma vez por promoção', () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).content);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsc-'));
    const a = new DiscordPromoAlerts({ webhookUrl: 'http://x', promoOdds: [1.5], mentionHere: false, publicUrl: 'https://h', seenPath: path.join(dir, 's.json') });
    a.check([promo('1', 1.5), promo('2', 1.55), promo('3', 1.499)]);
    a.check([promo('1', 1.5)]);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /1,50/);
    // Depois de reiniciar, a mesma promoção não repete.
    const b = new DiscordPromoAlerts({ webhookUrl: 'http://x', promoOdds: [1.5], mentionHere: false, publicUrl: 'https://h', seenPath: path.join(dir, 's.json') });
    b.check([promo('1', 1.5)]);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
