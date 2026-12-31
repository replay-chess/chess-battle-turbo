// The legend play seam's client-safe rules (phase-09 plan §4.1 Legend tab, §2.3 row P8): a Phase 8 catalogue slug
// (`practice`, the hub with `learn-v3` on) plays through P8's entry route /play/legend/<slug>; a referenceId (learn-v3
// off, challenges, shares, the queue) is P2's POST /api/games from the position; the Legend search filters the shipped
// list. Pure: the card data here is the shape only (the real rows are checked in legend-source.int.test.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameCreateBody, LEGEND_ENTRIES } from "@repo/contracts/http/games";
import {
  fenKey,
  filterPositions,
  legendPlayHref,
  legendPlayTarget,
  startLegendBotBody,
  tcKey,
  type PositionCard,
} from "./legend-play";

const REF = "cmwlpq4ci0009sl68rkpyh937";
const BLITZ = { initialSeconds: 300, incrementSeconds: 3 };
const heads = () => 0.1;
const tails = () => 0.9;

describe("legend play target: Phase 8's practice route (learn-v3)", () => {
  it("legendPlayHref is P8's entry route with entry=playhub and a resolved colour, no clock (P8 plays the position's)", () => {
    assert.equal(legendPlayHref("opera-game", { color: "b" }), "/play/legend/opera-game?entry=playhub&color=b");
    assert.equal(legendPlayHref("opera-game", { color: "random" }, heads), "/play/legend/opera-game?entry=playhub&color=w");
    assert.equal(legendPlayHref("opera-game", { color: "random" }, tails), "/play/legend/opera-game?entry=playhub&color=b");
    assert.ok((LEGEND_ENTRIES as readonly string[]).includes("playhub"), "P8 accepts entry=playhub");
  });

  it("legendPlayTarget navigates to P8's route when the slug is a practice slug (P8 creates or resumes the game)", () => {
    assert.deepEqual(legendPlayTarget("kasparov-topalov-1999", { color: "w", tc: BLITZ, from: "playhub", practice: true }), {
      kind: "navigate",
      href: "/play/legend/kasparov-topalov-1999?entry=playhub&color=w",
    });
  });
});

describe("legend play target: a bot game from the position (learn-v3 off, challenges, shares, the queue)", () => {
  it("startLegendBotBody is a valid P2 GameCreateBody: BOT from the position, colour, time control, strength", () => {
    const body = startLegendBotBody(REF, { color: "b", tc: BLITZ, from: "playhub", botElo: 1600 });
    assert.deepEqual(body, {
      mode: "BOT",
      start: { kind: "position", positionRef: REF },
      color: "b",
      tc: BLITZ,
      botElo: 1600,
      reason: "new",
    });
    const parsed = GameCreateBody.parse(body);
    assert.equal(parsed.mode, "BOT");
    assert.deepEqual(parsed.start, { kind: "position", positionRef: REF });
  });

  it("omits botElo when absent (the server picks the viewer's level) and resolves a random colour", () => {
    assert.equal("botElo" in startLegendBotBody(REF, { color: "w", tc: BLITZ, from: "playhub" }), false);
    assert.equal(startLegendBotBody(REF, { color: "random", tc: BLITZ, from: "playhub" }, heads).color, "w");
    assert.equal(startLegendBotBody(REF, { color: "random", tc: BLITZ, from: "playhub" }, tails).color, "b");
  });

  it("legendPlayTarget without `practice` creates the game here and goes to /game/<ref>", () => {
    for (const practice of [undefined, false]) {
      const t = legendPlayTarget(REF, { color: "w", tc: { initialSeconds: 600, incrementSeconds: 0 }, from: "playhub", ...(practice === undefined ? {} : { practice }) });
      assert.equal(t.kind, "create");
      if (t.kind !== "create") return;
      assert.equal(t.body.mode, "BOT");
      assert.deepEqual(t.body.tc, { initialSeconds: 600, incrementSeconds: 0 });
      assert.equal(t.gameHref("cabc123def456ghi789jkl012"), "/game/cabc123def456ghi789jkl012");
    }
  });

  it("fenKey ignores the move counters (one position across the two slug spaces)", () => {
    assert.equal(fenKey("8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47"), "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - -");
    assert.equal(fenKey(" 8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 3 50 "), fenKey("8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47"));
  });

  it("tcKey prints minutes+increment", () => {
    assert.equal(tcKey(BLITZ), "5+3");
    assert.equal(tcKey({ initialSeconds: 60, incrementSeconds: 0 }), "1+0");
    assert.equal(tcKey({ initialSeconds: 1800, incrementSeconds: 0 }), "30+0");
  });
});

describe("filterPositions (Legend search)", () => {
  const card = (white: string, black: string, event: string | null, year: number | null, themes: string[]) =>
    ({ white, black, event, year, themes }) satisfies Pick<PositionCard, "white" | "black" | "event" | "year" | "themes">;
  const items = [
    card("Garry Kasparov", "Veselin Topalov", "Wijk aan Zee", 1999, ["sacrifice"]),
    card("Paul Morphy", "Duke Karl of Brunswick and Count Isouard", "Paris Opera", 1858, ["attack"]),
    card("Veselin Topalov", "Alexei Shirov", "Linares", 1998, ["endgame"]),
    card("José Raúl Capablanca", "Frank Marshall", null, null, []),
  ];

  it("matches token prefixes across players, event, year and themes", () => {
    assert.deepEqual(filterPositions(items, "topa").map((p) => p.white), ["Garry Kasparov", "Veselin Topalov"]);
    assert.deepEqual(filterPositions(items, "paris 1858").map((p) => p.white), ["Paul Morphy"]);
    assert.deepEqual(filterPositions(items, "endg").map((p) => p.black), ["Alexei Shirov"]);
    assert.deepEqual(filterPositions(items, "  MORPHY ").map((p) => p.white), ["Paul Morphy"]);
  });

  it("is accent-insensitive both ways", () => {
    assert.equal(filterPositions(items, "jose raul").length, 1);
    assert.equal(filterPositions(items, "José").length, 1);
  });

  it("returns everything under 2 characters and nothing for a miss (search_empty)", () => {
    assert.equal(filterPositions(items, "").length, 4);
    assert.equal(filterPositions(items, "k").length, 4);
    assert.deepEqual(filterPositions(items, "carlsen"), []);
  });
});
