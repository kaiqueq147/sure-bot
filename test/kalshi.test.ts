import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askLevels,
  eventMarkets,
  parseEventTicker,
  seriesInfo,
  sideOf,
  teamsOf,
  type KalshiBook,
  type KalshiEvent,
} from "../src/sources/kalshi.js";

// Recorte real de /events?with_nested_markets=true e /markets/orderbooks (CS2, 16/12/2026).
const GAME: KalshiEvent = {"event_ticker":"KXCS2GAME-26DEC162030KEEPTALKINGSP","series_ticker":"KXCS2GAME","title":"Keep Talking vs. Swole Patrol","sub_title":"Keep Talking vs. Swole Patrol (Dec 16)","mutually_exclusive":true,"product_metadata":{"competition":"CS2","competition_scope":"Game"},"markets":[{"ticker":"KXCS2GAME-26DEC162030KEEPTALKINGSP-KEEPTALKING","status":"active","title":"Keep Talking wins","yes_sub_title":"Keep Talking"},{"ticker":"KXCS2GAME-26DEC162030KEEPTALKINGSP-SP","status":"active","title":"Swole Patrol wins","yes_sub_title":"Swole Patrol"}]};
const MAP: KalshiEvent = {"event_ticker":"KXCS2MAP-26DEC162030KEEPTALKINGSP-2","series_ticker":"KXCS2MAP","title":"Keep Talking vs. Swole Patrol: Map 2 Winner","mutually_exclusive":true,"markets":[{"ticker":"KXCS2MAP-26DEC162030KEEPTALKINGSP-2-KEEPTALKING","status":"active","title":"Keep Talking wins map 2","yes_sub_title":"Keep Talking"},{"ticker":"KXCS2MAP-26DEC162030KEEPTALKINGSP-2-SP","status":"active","title":"Swole Patrol wins map 2","yes_sub_title":"Swole Patrol"}]};
const SPREAD: KalshiEvent = {"event_ticker":"KXCS2SPREAD-26DEC162100CHIVOC","series_ticker":"KXCS2SPREAD","title":"Chicken Coop Esports vs. Voca: Spread","mutually_exclusive":false,"markets":[{"ticker":"KXCS2SPREAD-26DEC162100CHIVOC-CHI2","status":"active","title":"Chicken Coop Esports wins by over 1.5 maps","yes_sub_title":"Chicken Coop Esports wins by over 1.5 maps","floor_strike":1.5,"strike_type":"greater"},{"ticker":"KXCS2SPREAD-26DEC162100CHIVOC-VOC2","status":"active","title":"Voca wins by over 1.5 maps","yes_sub_title":"Voca wins by over 1.5 maps","floor_strike":1.5,"strike_type":"greater"}]};
const TOTAL: KalshiEvent = {"event_ticker":"KXCS2TOTALMAPS-26DEC162030KEEPTALKINGSP","series_ticker":"KXCS2TOTALMAPS","title":"Keep Talking vs. Swole Patrol: Total Maps","mutually_exclusive":false,"markets":[{"ticker":"KXCS2TOTALMAPS-26DEC162030KEEPTALKINGSP-3","status":"active","title":"Will over 2.5 maps be played?","yes_sub_title":"Over 2.5 maps","floor_strike":2.5,"strike_type":"greater"}]};

const book = (yes: Array<[string, string]>, no: Array<[string, string]>): KalshiBook => ({ yes_dollars: yes, no_dollars: no });

test("séries, ticker e times", () => {
  assert.deepEqual(seriesInfo("KXCS2GAME"), { game: "cs2", scope: "GAME" });
  assert.deepEqual(seriesInfo("KXVALORANTTOTALMAPS"), { game: "valorant", scope: "TOTALMAPS" });
  assert.deepEqual(seriesInfo("KXOWSPREAD"), { game: "overwatch", scope: "SPREAD" });
  assert.equal(seriesInfo("KXDOTA2GAME3WAY"), null);
  assert.equal(seriesInfo("KXLOLFBLOOD"), null);
  // 16/12/2026 20:30 em Nova York (EST, UTC−5) = 17/12 01:30 UTC.
  const p = parseEventTicker("KXCS2MAP-26DEC162030KEEPTALKINGSP-2");
  assert.equal(p?.code, "26DEC162030KEEPTALKINGSP");
  assert.equal(p?.map, 2);
  assert.equal(p?.startTime, Date.UTC(2026, 11, 17, 1, 30));
  // Horário de verão (EDT, UTC−4).
  assert.equal(parseEventTicker("KXCS2GAME-26JUL101500AB")?.startTime, Date.UTC(2026, 6, 10, 19, 0));
  assert.deepEqual(teamsOf("Keep Talking vs. Swole Patrol: Map 2 Winner"), ["Keep Talking", "Swole Patrol"]);
  assert.equal(sideOf("Voca wins by over 1.5 maps", "Chicken Coop Esports", "Voca"), "B");
  assert.equal(sideOf("Team Liquid Brazil", "Team Liquid", "Team Liquid Brazil"), "B");
});

test("comprar Sim casa com o lance de Não a 1−p", () => {
  const b = book([["0.41", "10"], ["0.43", "5"]], [["0.55", "20"], ["0.56", "100"]]);
  assert.deepEqual(askLevels(b, "yes"), [[0.44, 100], [0.45, 20]]);
  assert.deepEqual(askLevels(b, "no"), [[0.57, 5], [0.59, 10]]);
});

test("vencedor: o mais barato entre Sim A e Não B", () => {
  const books = new Map<string, KalshiBook>([
    // Sim KEEPTALKING a 0,44 (lance de Não a 0,56)
    ["KXCS2GAME-26DEC162030KEEPTALKINGSP-KEEPTALKING", book([["0.41", "500"]], [["0.56", "500"]])],
    // Não SP a 0,42 (lance de Sim SP a 0,58): mais barato que o Sim KEEPTALKING
    ["KXCS2GAME-26DEC162030KEEPTALKINGSP-SP", book([["0.58", "500"]], [["0.55", "500"]])],
  ]);
  const [m] = eventMarkets(GAME, "GAME", "Keep Talking", "Swole Patrol", books, 10);
  assert.deepEqual(m.spec, { type: "winner" });
  assert.ok(Math.abs(m.a!.odds - 1 / 0.42) < 1e-9);
  // B: Sim SP a 0,45 contra Não KEEPTALKING a 0,59 -> 0,45
  assert.ok(Math.abs(m.b!.odds - 1 / 0.45) < 1e-9);
});

test("livro que não cobre o mínimo não vira odd", () => {
  const books = new Map<string, KalshiBook>([
    ["KXCS2MAP-26DEC162030KEEPTALKINGSP-2-KEEPTALKING", book([["0.20", "5"]], [["0.76", "5"]])],
    ["KXCS2MAP-26DEC162030KEEPTALKINGSP-2-SP", book([["0.77", "91"]], [["0.19", "26"]])],
  ]);
  const [m] = eventMarkets(MAP, "MAP", "Keep Talking", "Swole Patrol", books, 10);
  assert.deepEqual(m.spec, { type: "map", line: 2 });
  // Lado A: Sim KT (5 × 0,24 = US$ 1,20) e Não SP (91 × 0,23 = US$ 21) -> só o Não SP cobre US$ 10.
  assert.ok(Math.abs(m.a!.odds - 1 / 0.23) < 1e-9);
  // Lado B: Sim SP (26 × 0,81) cobre; Não KT (5 × 0,80 = US$ 4) não.
  assert.ok(Math.abs(m.b!.odds - 1 / 0.81) < 1e-9);
  assert.equal(eventMarkets(MAP, "MAP", "Keep Talking", "Swole Patrol", new Map(), 10)[0].a, null);
});

test("handicap e total de mapas", () => {
  const books = new Map<string, KalshiBook>([
    ["KXCS2SPREAD-26DEC162100CHIVOC-CHI2", book([["0.04", "2000"]], [["0.91", "100"]])],
    ["KXCS2SPREAD-26DEC162100CHIVOC-VOC2", book([["0.11", "100"]], [["0.18", "100"]])],
    ["KXCS2TOTALMAPS-26DEC162030KEEPTALKINGSP-3", book([["0.73", "40"]], [["0.16", "40"]])],
  ]);
  const sp = eventMarkets(SPREAD, "SPREAD", "Chicken Coop Esports", "Voca", books, 1);
  assert.deepEqual(sp.map((m) => m.spec), [{ type: "handicap", line: -1.5 }, { type: "handicap", line: 1.5 }]);
  // CHI −1.5 = Sim CHI2 (0,09); VOC +1.5 = Não CHI2 (0,96)
  assert.ok(Math.abs(sp[0].a!.odds - 1 / 0.09) < 1e-9);
  assert.ok(Math.abs(sp[0].b!.odds - 1 / 0.96) < 1e-9);
  // CHI +1.5 = Não VOC2 (0,89); VOC −1.5 = Sim VOC2 (0,82)
  assert.ok(Math.abs(sp[1].a!.odds - 1 / 0.89) < 1e-9);
  assert.ok(Math.abs(sp[1].b!.odds - 1 / 0.82) < 1e-9);
  const [tot] = eventMarkets(TOTAL, "TOTALMAPS", "Keep Talking", "Swole Patrol", books, 1);
  assert.deepEqual(tot.spec, { type: "total", line: 2.5 });
  assert.ok(Math.abs(tot.a!.odds - 1 / 0.84) < 1e-9);
  assert.ok(Math.abs(tot.b!.odds - 1 / 0.27) < 1e-9);
});
