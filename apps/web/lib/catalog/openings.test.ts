// Phase-08 plan §12.1 `lib/catalog/openings.test.ts` (§8.9): normalise, classify, scoring order, line, placement,
// cursors (round trip, stale version).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  browseOpenings,
  browseOrder,
  classifyQuery,
  decodeCursor,
  encodeCursor,
  normaliseQuery,
  scoreOpening,
  searchOpenings,
  toOpeningCard,
  type OpeningVolumeRow,
} from "./openings";

function op(over: Partial<OpeningVolumeRow> & Pick<OpeningVolumeRow, "slug" | "eco" | "name" | "movesNorm">): OpeningVolumeRow {
  return {
    ref: "cmvy5lged0001slshphrgntv9",
    pgn: "",
    isMainline: true,
    popularity: 0,
    moveNotes: null,
    drillLine: null,
    hasExplanation: false,
    explanationUrl: null,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    plies: 0,
    nameNorm: over.name.toLowerCase(),
    line: "",
    placement: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR",
    sideToMove: "w",
    ...over,
  };
}

const ROWS: OpeningVolumeRow[] = [
  op({ slug: "italian-game", eco: "C50", name: "Italian Game", movesNorm: "e4 e5 nf3 nc6 bc4", popularity: 900 }),
  op({ slug: "italian-game-giuoco-piano", eco: "C50", name: "Italian Game: Giuoco Piano", movesNorm: "e4 e5 nf3 nc6 bc4 bc5", popularity: 500 }),
  op({ slug: "italian-game-c53", eco: "C53", name: "Italian Game", movesNorm: "e4 e5 nf3 nc6 bc4 bc5 c3", isMainline: false, popularity: 300 }),
  op({ slug: "kings-pawn-game", eco: "C20", name: "King's Pawn Game", movesNorm: "e4 e5", popularity: 1000 }),
  op({ slug: "sicilian-defense", eco: "B20", name: "Sicilian Defense", movesNorm: "e4 c5", popularity: 2000 }),
  op({ slug: "the-50-percent", eco: "A00", name: "Odd 50% Opening_Name", movesNorm: "a3", popularity: 1 }),
];

describe("normalise and classify", () => {
  it("strips move numbers, dots, case, diacritics and extra spaces", () => {
    assert.equal(normaliseQuery("  1. e4 e5 2.Nf3  "), "e4 e5 nf3");
    assert.equal(normaliseQuery("1...c5"), "c5");
    assert.equal(normaliseQuery("Réti Opening"), "reti opening");
  });
  it("ECO / moves / name", () => {
    assert.deepEqual(classifyQuery("C50"), { kind: "eco", text: "c50" });
    assert.deepEqual(classifyQuery("1.e4 e5 2.Nf3"), { kind: "moves", text: "e4 e5 nf3" });
    assert.deepEqual(classifyQuery("e4"), { kind: "name", text: "e4" }, "one token is a name search");
    assert.deepEqual(classifyQuery("O-O Nf3"), { kind: "moves", text: "o-o nf3" });
    assert.deepEqual(classifyQuery("italian game"), { kind: "name", text: "italian game" });
    assert.deepEqual(classifyQuery("F50"), { kind: "name", text: "f50" });
  });
});

describe("search scoring (exact ECO > move prefix > name prefix > name contains; mainline tie-break)", () => {
  it("score parts", () => {
    const italian = ROWS[0]!;
    assert.equal(scoreOpening(italian, classifyQuery("c50")), 1010);
    assert.equal(scoreOpening(italian, classifyQuery("e4 e5 nf3")), 510);
    assert.equal(scoreOpening(italian, classifyQuery("italian")), 160);
    assert.equal(scoreOpening(italian, classifyQuery("game")), 110);
    assert.equal(scoreOpening(ROWS[2]!, classifyQuery("game")), 100);
    assert.equal(scoreOpening(italian, classifyQuery("sicilian")), 10, "mainline alone is not a match");
  });
  it("exact ECO first", () => {
    assert.deepEqual(searchOpenings(ROWS, "c50").map((r) => r.slug), ["italian-game", "italian-game-giuoco-piano"]);
  });
  it("move prefix, by popularity", () => {
    assert.deepEqual(searchOpenings(ROWS, "1. e4 e5 2. Nf3").map((r) => r.slug), ["italian-game", "italian-game-giuoco-piano", "italian-game-c53"]);
  });
  it("name prefix ranks above name contains; family filter", () => {
    const names = searchOpenings(ROWS, "game").map((r) => r.slug);
    assert.deepEqual(names, ["kings-pawn-game", "italian-game", "italian-game-giuoco-piano", "italian-game-c53"]);
    assert.deepEqual(searchOpenings(ROWS, "italian").map((r) => r.slug)[0], "italian-game");
    assert.deepEqual(searchOpenings(ROWS, "e4", { family: "b" }).map((r) => r.slug), []);
    assert.deepEqual(searchOpenings(ROWS, "defense", { family: "b" }).map((r) => r.slug), ["sicilian-defense"]);
  });
  it("% and _ are literal characters", () => {
    assert.deepEqual(searchOpenings(ROWS, "50%").map((r) => r.slug), ["the-50-percent"]);
    assert.deepEqual(searchOpenings(ROWS, "opening_name").map((r) => r.slug), ["the-50-percent"]);
    assert.deepEqual(searchOpenings(ROWS, "%%"), []);
  });
  it("at most 48 results", () => {
    const many = Array.from({ length: 60 }, (_, i) => op({ slug: `x-${i}`, eco: "A00", name: `Xyz ${i}`, movesNorm: "a3" }));
    assert.equal(searchOpenings(many, "xyz").length, 48);
  });
});

describe("browse and cursors", () => {
  const many = Array.from({ length: 100 }, (_, i) =>
    op({ slug: `o-${String(i).padStart(3, "0")}`, eco: i % 2 ? "C20" : "B20", name: `O ${i}`, movesNorm: "e4", popularity: i % 10, isMainline: i !== 7 }),
  );
  it("mainline rows of the family by popularity DESC, slug ASC", () => {
    const order = browseOrder(many, "c");
    assert.ok(order.every((r) => r.eco.startsWith("C") && r.isMainline));
    for (let i = 1; i < order.length; i++) {
      const a = order[i - 1]!;
      const b = order[i]!;
      assert.ok(a.popularity > b.popularity || (a.popularity === b.popularity && a.slug < b.slug));
    }
  });
  it("page 1 = 48 + cursor + total; page 2 continues with no duplicate; the last page has no cursor", () => {
    const v = "0a1b2c3d";
    const p1 = browseOpenings(many, { version: v });
    assert.ok(!("stale" in p1));
    if ("stale" in p1) return;
    assert.equal(p1.items.length, 48);
    assert.equal(p1.total, 99);
    assert.ok(p1.nextCursor);
    const p2 = browseOpenings(many, { version: v, cursor: p1.nextCursor! });
    if ("stale" in p2) throw new Error("stale");
    const p3 = browseOpenings(many, { version: v, cursor: p2.nextCursor! });
    if ("stale" in p3) throw new Error("stale");
    const all = [...p1.items, ...p2.items, ...p3.items].map((r) => r.slug);
    assert.equal(new Set(all).size, 99);
    assert.equal(p3.nextCursor, null);
  });
  it("cursor round trip; another version or garbage → stale", () => {
    const c = encodeCursor(48, "0a1b2c3d");
    assert.deepEqual(decodeCursor(c), { offset: 48, version: "0a1b2c3d" });
    assert.match(c, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(browseOpenings(many, { version: "ffffffff", cursor: c }), { stale: true });
    assert.equal(decodeCursor("not-a-cursor"), null);
    assert.equal(decodeCursor(btoa("v2.1.0a1b2c3d")), null);
  });
});

describe("cards", () => {
  it("line, placement and side to move from the precomputed row", () => {
    const card = toOpeningCard(
      op({
        slug: "italian-game",
        eco: "C50",
        name: "Italian Game",
        movesNorm: "",
        line: "1.e4 e5 2.Nf3 Nc6 3.Bc4",
        placement: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R",
        sideToMove: "b",
      }),
    );
    assert.deepEqual(card, {
      slug: "italian-game",
      eco: "C50",
      name: "Italian Game",
      line: "1.e4 e5 2.Nf3 Nc6 3.Bc4",
      placement: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R",
      sideToMove: "b",
    });
  });
});
