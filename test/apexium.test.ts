import assert from "node:assert/strict";
import { test } from "node:test";
import { apexMarkets, apexSpec, buildOutcomeIndex, effectivePrice, type ApexFixture, type ApexMarket } from "../src/sources/apexium.js";

// Recorte real de /public/trade/markets?sportId=17 e /public/trade/odds (CS2, 16/12/2026).
const MARKETS: ApexMarket[] = [{"marketId":171,"marketLength":2,"sportId":17,"playerProp":false,"handicap":0,"period":"result","marketType":"moneyline","outcomes":[{"outcomeId":171,"outcomeName":"1"},{"outcomeId":172,"outcomeName":"2"}]},{"marketId":1725,"marketLength":2,"sportId":17,"playerProp":false,"handicap":-1.5,"period":"result","marketType":"spreads","outcomes":[{"outcomeId":1725,"outcomeName":"1"},{"outcomeId":1726,"outcomeName":"2"}]},{"marketId":172575,"marketLength":2,"sportId":17,"playerProp":false,"handicap":21.5,"period":"p2","marketType":"totals-rounds","outcomes":[{"outcomeId":172575,"outcomeName":"Over"},{"outcomeId":172576,"outcomeName":"Under"}]}];
const FIXTURE: ApexFixture = {"fixtureId":"od174000923539288","status":{"live":true,"statusId":1,"statusName":"Live"},"sport":{"sportId":17,"sportName":"ESport Counter-Strike"},"tournament":{"tournamentId":400092,"tournamentName":"DraculaN","categoryName":"Counter-Strike 2"},"startTime":1797422400,"participants":{"participant1Name":"HOTU","participant2Name":"9INE"},"bookmakers":{"pinnacle":{"hasOdds":true,"staleOdds":false,"suspended":false},"polymarket":{"hasOdds":true,"staleOdds":false,"suspended":false}},"odds":{"pinnacle":{"od174000923539288:pinnacle:172575:0":{"outcomeId":172575,"playerId":0,"price":2.02,"active":true,"marketActive":true,"limit":750},"od174000923539288:pinnacle:172576:0":{"outcomeId":172576,"playerId":0,"price":1.84,"active":true,"marketActive":true,"limit":892}},"polymarket":{"od174000923539288:polymarket:171:0":{"outcomeId":171,"playerId":0,"price":1.333,"active":true,"marketActive":true,"limit":7.5,"meta":{"back":[{"price":1.333,"limit":7.5},{"price":1.316,"limit":574.56},{"price":1.299,"limit":1891}]}},"od174000923539288:polymarket:1725:0":{"outcomeId":1725,"playerId":0,"price":2.041,"active":true,"marketActive":true,"limit":221.02,"meta":{"back":[{"price":2.041,"limit":221.02},{"price":2,"limit":147.57},{"price":1.961,"limit":23.53}]}},"od174000923539288:polymarket:1726:0":{"outcomeId":1726,"playerId":0,"price":1.852,"active":true,"marketActive":true,"limit":139.57,"meta":{"back":[{"price":1.852,"limit":139.57},{"price":1.786,"limit":27.96},{"price":1.724,"limit":11.6}]}},"od174000923539288:polymarket:172:0":{"outcomeId":172,"playerId":0,"price":3.846,"active":true,"marketActive":true,"limit":65.46,"meta":{"back":[{"price":3.846,"limit":65.46},{"price":3.704,"limit":358.26},{"price":3.571,"limit":942.03}]}}}}};

test("mercados da Apexium -> mercados do motor", () => {
  const m = (marketType: string, period: string, handicap = 0, playerProp = false) => ({ marketType, period, handicap, playerProp });
  assert.deepEqual(apexSpec(m("moneyline", "result"), "cs2", true), { type: "winner" });
  assert.deepEqual(apexSpec(m("moneyline", "p2"), "cs2", true), { type: "map", line: 2 });
  assert.deepEqual(apexSpec(m("spreads", "result", -1.5), "cs2", true), { type: "handicap", line: -1.5 });
  assert.equal(apexSpec(m("spreads", "result", -1), "cs2", true), null);
  assert.deepEqual(apexSpec(m("totals-rounds", "p1", 21.5), "cs2", true), { type: "map_rounds_total", map: 1, line: 21.5 });
  assert.deepEqual(apexSpec(m("spreads-kills", "p2", 4.5), "dota2", true), { type: "map_kills_hcp", map: 2, line: 4.5 });
  assert.equal(apexSpec(m("totals-kills", "result", 50.5), "cs2", true), null);
  assert.equal(apexSpec(m("playertotals-kills", "result", 20.5, true), "cs2", true), null);
  assert.deepEqual(apexSpec(m("1x2", "fulltime"), "soccer", false), { type: "winner" });
  assert.deepEqual(apexSpec(m("1x2", "p1"), "soccer", false), { type: "result3", period: "h1" });
  assert.deepEqual(apexSpec(m("totals", "p1", 1.5), "soccer", false), { type: "total", line: 1.5, period: "h1" });
  assert.deepEqual(apexSpec(m("bothteamsscore", "fulltime"), "soccer", false), { type: "btts" });
  // Futebol: o "result" inclui prorrogação e pênaltis; só o tempo regulamentar entra.
  assert.equal(apexSpec(m("spreads", "result", 0.5), "soccer", false), null);
  assert.equal(apexSpec(m("totals", "fulltime", 2.25), "soccer", false), null);
  assert.deepEqual(apexSpec(m("moneyline", "p1"), "tennis", false), { type: "winner", period: "set1" });
  assert.deepEqual(apexSpec(m("spreads-games", "result", -3.5), "tennis", false), { type: "handicap", line: -3.5 });
  assert.equal(apexSpec(m("spreads", "result", -1.5), "tennis", false), null);
  assert.equal(apexSpec(m("spreads", "result", -1.5), "mma", false), null);
});

test("odd efetiva desce o livro até cobrir a aposta mínima", () => {
  const poly = FIXTURE.odds!.polymarket["od174000923539288:polymarket:171:0"];
  // Topo de US$ 7,50 não cobre 10: vale o nível seguinte.
  assert.deepEqual(effectivePrice(poly, 10), { odds: 1.316, max: 582.06 });
  assert.deepEqual(effectivePrice(poly, 5), { odds: 1.333, max: 7.5 });
  assert.deepEqual(effectivePrice({ outcomeId: 1, price: 2, limit: 1.19 }, 10), null);
  assert.deepEqual(effectivePrice({ outcomeId: 1, price: 2.02, limit: 750 }, 10), { odds: 2.02, max: 750 });
});

test("melhor odd por seleção entre as casas roteadas", () => {
  const idx = buildOutcomeIndex(MARKETS, "cs2", true);
  const out = apexMarkets(FIXTURE, idx, { minStake: 10 });
  const by = (t: string) => out.find((x) => x.spec.type === t)!;
  const win = by("winner");
  assert.equal(win.a?.odds, 1.316);
  assert.equal(win.a?.bookmaker, "polymarket");
  assert.ok(win.b && win.b.odds > 3);
  const hcp = by("handicap");
  assert.deepEqual(hcp.spec, { type: "handicap", line: -1.5 });
  assert.ok(hcp.a && hcp.b);
  const rt = by("map_rounds_total");
  assert.deepEqual(rt.spec, { type: "map_rounds_total", map: 2, line: 21.5 });
  assert.equal(rt.a?.odds, 2.02);
  assert.equal(rt.b?.odds, 1.84);
  assert.equal(rt.a?.bookmaker, "pinnacle");
  // Filtro de casas: sem a Pinnacle o total de rounds some.
  const semPinnacle = apexMarkets(FIXTURE, idx, { minStake: 10, bookmakers: ["polymarket"] });
  assert.equal(semPinnacle.find((x) => x.spec.type === "map_rounds_total"), undefined);
  // Casa com odds paradas não entra.
  const stale = { ...FIXTURE, bookmakers: { ...FIXTURE.bookmakers, pinnacle: { staleOdds: true } } };
  assert.equal(apexMarkets(stale, idx, { minStake: 10 }).find((x) => x.spec.type === "map_rounds_total"), undefined);
});
