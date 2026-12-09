import assert from 'node:assert/strict';
import { test } from 'node:test';
import { betbyBoostListings, findBoostedPrices, isLoginPage, siteHost } from '../src/sources/betbyBoosts.js';

test('Betby aumentadas: acha odd aumentada e original com jogo, mercado e seleção dos ancestrais', () => {
  const json = {
    items: [
      {
        event: { competitors: [{ name: 'Flamengo' }, { name: 'Palmeiras' }], scheduled: 1_900_000_000 },
        market_name: 'Resultado final',
        outcomes: [
          { name: 'Flamengo', boosted_odds: '2,50', original_odds: 2.1 },
          { name: 'Empate', odds: 3.2 },
        ],
      },
      // "Aumentada" menor que a original: não é aumento, fica de fora.
      { event_name: 'A vs B', outcome: { name: 'A', boostedPrice: 1.5, oldPrice: 1.8 } },
    ],
  };
  const found = findBoostedPrices(json);
  assert.equal(found.length, 1);
  assert.deepEqual(
    { eventName: found[0].eventName, market: found[0].market, selection: found[0].selection, odds: found[0].odds, baseOdds: found[0].baseOdds, startTime: found[0].startTime },
    { eventName: 'Flamengo vs Palmeiras', market: 'Resultado final', selection: 'Flamengo', odds: 2.5, baseOdds: 2.1, startTime: 1_900_000_000_000 },
  );

  const now = 1_800_000_000_000;
  const list = betbyBoostListings('bingoemcasa', '/api/boosts', found, 'https://www.bingoemcasa18.com/pt-BR/sportsbook', now);
  assert.equal(list.length, 1);
  assert.equal(list[0].book, 'bingoemcasa');
  assert.equal(list[0].kind, 'boost');
  assert.equal(list[0].coverable, false);
  assert.ok(Math.abs(list[0].boostPct! - (2.5 / 2.1 - 1) * 100) < 1e-9);
  // Mesmo id na próxima varredura (a aba de promoções não pisca).
  assert.equal(betbyBoostListings('bingoemcasa', '/api/boosts', found, 'x', now + 1)[0].id, list[0].id);
});

test('Betby aumentadas: página de login e aba da casa mesmo com troca de domínio', () => {
  const sb = '/pt-BR/sportsbook';
  assert.equal(isLoginPage('https://www.bingoemcasa18.com/pt-BR/login', sb, false), true);
  // Redirecionado para a home (com o modal "Entrar"), como acontece sem login.
  assert.equal(isLoginPage('https://www.bingoemcasa18.com/pt-BR', sb, true), true);
  assert.equal(isLoginPage('https://www.bingoemcasa18.com/pt-BR', sb, false), true);
  assert.equal(isLoginPage('https://www.bingoemcasa18.com/pt-BR/sportsbook?bt-path=/soccer', sb, false), false);
  const host = siteHost('https://www.bingoemcasa18.com');
  assert.ok(host.test('https://www.bingoemcasa19.com/pt-BR/sportsbook'));
  assert.ok(host.test('https://bingoemcasa.com/'));
  assert.ok(!host.test('https://www.google.com/'));
});

test('Betby múltipla do dia: odd = produto das pernas do feed × multiplicador; perna faltando derruba a múltipla', async () => {
  const { parseBetbyCombos } = await import('../src/sources/betbyCombos.js');
  const now = 1_800_000_000_000;
  const widget = {
    home_page_under_popular_section: [
      {
        id: '1', view: 'combo_of_the_day', activate_from: 1_672_531_200, activate_to: 4_102_358_400,
        payload: [
          {
            multiplier: '1.15', bonus_id: 'b1',
            event_bet_data: [
              { event_id: 'e1', market_id: '1', specifier: '', outcome_id: '3', is_bet_builder: false },
              { event_id: 'e2', market_id: '18', specifier: 'total=3.5', outcome_id: '12', is_bet_builder: false },
            ],
          },
          { multiplier: '1.15', bonus_id: 'b2', event_bet_data: [
            { event_id: 'e1', market_id: '1', specifier: '', outcome_id: '1' },
            { event_id: 'sumiu', market_id: '1', specifier: '', outcome_id: '1' },
          ] },
        ],
      },
      { id: '2', view: 'top_match', payload: ['e1'] },
    ],
  };
  const feed: Record<string, { home: string; away: string; odds: Record<string, number> }> = {
    e1: { home: 'Flamengo', away: 'Palmeiras', odds: { '1//3': 3.0, '1//1': 2.2 } },
    e2: { home: 'Bahia', away: 'Vitória', odds: { '18/total=3.5/12': 2.5 } },
  };
  const lookup = (l: { event_id: string; market_id: string; specifier: string; outcome_id: string }) => {
    const ev = feed[l.event_id];
    const odds = ev?.odds[`${l.market_id}/${l.specifier}/${l.outcome_id}`];
    return ev && odds ? { odds, home: ev.home, away: ev.away, startTime: now + 3_600_000, game: 'soccer' as const, url: 'u' } : null;
  };
  const list = parseBetbyCombos(widget, lookup, 'bingoemcasa', 'https://www.bingoemcasa18.com/pt-BR/sportsbook', now);
  assert.equal(list.length, 1);
  const c = list[0];
  assert.equal(c.id, 'bingoemcasa:combo:b1');
  assert.equal(c.kind, 'special');
  assert.ok(Math.abs(c.baseOdds! - 7.5) < 1e-9);
  assert.ok(Math.abs(c.odds - 7.5 * 1.15) < 1e-9);
  assert.ok(Math.abs(c.boostPct! - 15) < 1e-9);
  assert.equal(c.market, 'Múltipla ×1,15');
  assert.equal(c.selection, 'Flamengo vs Palmeiras: Palmeiras + Bahia vs Vitória: Mais de 3.5 (Total de gols 3.5)');
  assert.equal(c.game, 'soccer');
});

test('Betby múltipla do dia: nomes das seleções de basquete (com prorrogação)', async () => {
  const { legLabel } = await import('../src/sources/betbyCombos.js');
  assert.deepEqual(legLabel({ event_id: 'x', market_id: '225', specifier: 'total=176.5', outcome_id: '12' }, 'Napoli', 'Buducnost'), { market: 'Total de pontos 176.5', selection: 'Mais de 176.5' });
  assert.deepEqual(legLabel({ event_id: 'x', market_id: '223', specifier: 'hcp=-4.5', outcome_id: '1715' }, 'Napoli', 'Buducnost'), { market: 'Handicap -4.5', selection: 'Buducnost' });
  assert.deepEqual(legLabel({ event_id: 'x', market_id: '219', specifier: '', outcome_id: '5' }, 'Napoli', 'Buducnost'), { market: 'Vencedor', selection: 'Buducnost' });
});
