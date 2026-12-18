import assert from "node:assert/strict";
import { test } from "node:test";
import { jugabetGame, jugabetMarkets, jugabetUrl, type JbEvent } from "../src/sources/jugabet.js";

// Jogos reais de /api/v1/lineup/events/<Esporte>/ordered, reduzidos.
const sevilla: JbEvent = {"id":"19753202","startsAt":1797685200,"sportId":"Football","stage":1,"status":1,"category":{"name":"Espanha"},"tournament":{"name":"LaLiga"},"competitors":[{"name":"Sevilla","slug":"sevilla"},{"name":"Racing Santander","slug":"racing-santander"}],"markets":[{"id":"19753202_2_0_-_1_-","status":1,"type":2,"outcomes":[{"type":0,"price":1.54,"status":1,"values":[]},{"type":1,"price":4.75,"status":1,"values":[]},{"type":3,"price":5.1,"status":1,"values":[]}]}]};
const denver: JbEvent = {"id":"20224953","startsAt":1797559200,"sportId":"Basketball","stage":2,"status":2,"category":{"name":"NBA"},"tournament":{"name":"Temporada regular"},"competitors":[{"name":"Denver Nuggets","slug":"denver-nuggets"},{"name":"Atlanta Hawks","slug":"atlanta-hawks"}],"markets":[{"id":"20224953_145_0_-_1_-","status":1,"type":145,"outcomes":[{"type":0,"price":1.17,"status":1,"values":[]},{"type":3,"price":4.65,"status":1,"values":[]}]}]};
const acend: JbEvent = {"id":"20325049","startsAt":1797584400,"sportId":"CyberSport","stage":1,"status":1,"category":{"name":"Counter-Strike"},"tournament":{"name":"European Pro League"},"competitors":[{"name":"Acend","slug":"acend"},{"name":"Natus Vincere Junior","slug":"natus-vincere-junior"}],"markets":[{"id":"20325049_1_0_-_1_-","status":1,"type":1,"outcomes":[{"type":0,"price":1.5,"status":1,"values":[]},{"type":3,"price":2.19,"status":1,"values":[]}]}]};
const vandy: JbEvent = {"id":"20243722","startsAt":1797631200,"sportId":"Basketball","category":{"name":"Estados Unidos"},"tournament":{"name":"NCAA"},"competitors":[{"name":"Vanderbilt","slug":"vanderbilt"},{"name":"Southern Indiana","slug":"southern-indiana"}],"markets":[{"id":"20243722_5_0_-_1_-","status":1,"type":5,"outcomes":[{"type":5,"price":3.02,"status":1,"values":[],"marketValues":["140.5"]},{"type":4,"price":1.29,"status":1,"values":[],"marketValues":["140.5"]}]}]};

test("futebol: 1X2 vira vencedor com empate", () => {
  assert.equal(jugabetGame(sevilla), "soccer");
  assert.deepEqual(jugabetMarkets(sevilla, "soccer"), [{ spec: { type: "winner" }, a: 1.54, b: 5.1, draw: 4.75, suspended: false }]);
  assert.equal(jugabetUrl("https://jugabet-brazil.com", sevilla), "https://jugabet-brazil.com/events/sevilla_racing-santander_19753202");
});

test("basquete: vencedor com prorrogação (145) e total x.5", () => {
  assert.deepEqual(jugabetMarkets(denver, "basketball"), [{ spec: { type: "winner" }, a: 1.17, b: 4.65, suspended: false }]);
  assert.deepEqual(jugabetMarkets(vandy, "basketball"), [{ spec: { type: "total", line: 140.5 }, a: 1.29, b: 3.02, suspended: false }]);
});

test("eSports: jogo pela categoria; vencedor de 2 vias", () => {
  assert.equal(jugabetGame(acend), "cs2");
  assert.deepEqual(jugabetMarkets(acend, "cs2"), [{ spec: { type: "winner" }, a: 1.5, b: 2.19, suspended: false }]);
});

test("fica de fora: período que não é o jogo inteiro, virtuais, linha inteira, preço fechado", () => {
  const mapa = { ...acend, markets: [{ ...acend.markets![0]!, id: "20325049_1_2_-_1_-" }] };
  assert.deepEqual(jugabetMarkets(mapa, "cs2"), []);
  assert.equal(jugabetGame({ ...sevilla, category: { name: "E-Futebol" } }), null);
  assert.equal(jugabetGame({ ...sevilla, tournament: { name: "Replays - VI. Highlights. England. Premier League" } }), null);
  assert.equal(jugabetGame({ ...sevilla, sportId: "Volleyball" }), null);
  const inteira = { ...vandy, markets: [{ ...vandy.markets![0]!, outcomes: vandy.markets![0]!.outcomes!.map((o) => ({ ...o, marketValues: ["140"] })) }] };
  assert.deepEqual(jugabetMarkets(inteira, "basketball"), []);
  const fechado = { ...sevilla, markets: [{ ...sevilla.markets![0]!, status: 2, outcomes: sevilla.markets![0]!.outcomes!.map((o) => (o.type === 1 ? { ...o, status: 2 } : o)) }] };
  assert.deepEqual(jugabetMarkets(fechado, "soccer"), [{ spec: { type: "winner" }, a: 1.54, b: 5.1, draw: null, suspended: true }]);
});
