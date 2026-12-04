// The pure rules of the P11 catalogue adapter (phase-08 plan §8.1, §8.2, §8.9 applied by phase-11's adapter): slugs and
// collisions, legend card fields, the opening query classifier and score, and the position prefix that never runs past
// the position (no spoilers).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyOpeningQ,
  colorOf,
  eraKeyOf,
  formatLine,
  initialsOf,
  isLiving,
  moveLabel,
  movesForm,
  prefixToPosition,
  scoreOpening,
  slugAllocator,
  slugify,
  yearsOf,
  assignSlugs,
} from "./p11-catalog-rules";

const KT_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
const KT_PGN = `[Event "Hoogovens"]
[White "Garry Kasparov"]
[Black "Veselin Topalov"]
[Result "1-0"]

1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Be3 Bg7 5. Qd2 c6 6. f3 b5 7. Nge2 Nbd7 8. Bh6 Bxh6 9. Qxh6 Bb7 10. a3 e5
11. O-O-O Qe7 12. Kb1 a6 13. Nc1 O-O-O 14. Nb3 exd4 15. Rxd4 c5 16. Rd1 Nb6 17. g3 Kb8 18. Na5 Ba8 19. Bh3 d5
20. Qf4+ Ka7 21. Rhe1 d4 22. Nd5 Nbxd5 23. exd5 Qd6 24. Rxd4 cxd4 25. Re7+ Kb6 1-0`;

describe("slugs (P8 §8.1)", () => {
  it("strips diacritics, maps & to and, collapses separators", () => {
    assert.equal(slugify("José Raúl Capablanca"), "jose-raul-capablanca");
    assert.equal(slugify("Duke of Brunswick & Count Isouard"), "duke-of-brunswick-and-count-isouard");
    assert.equal(slugify("Italian Game: Giuoco Piano"), "italian-game-giuoco-piano");
    assert.equal(slugify("  --Ruy López!--  "), "ruy-lopez");
  });

  it("cuts at 80 characters on a dash boundary", () => {
    const long = slugify(`${"word ".repeat(30)}end`);
    assert.ok(long.length <= 80);
    assert.ok(!long.endsWith("-"));
    assert.match(long, /^word(-word)*$/);
  });

  it("allocates -2, -3 on collisions in call order", () => {
    const next = slugAllocator();
    assert.equal(next("sicilian-defense"), "sicilian-defense");
    assert.equal(next("sicilian-defense"), "sicilian-defense-2");
    assert.equal(next("sicilian-defense"), "sicilian-defense-3");
    assert.equal(next(""), "item");
  });
});

describe("legend card fields (P8 §8.2)", () => {
  it("era keys, initials, years, living", () => {
    assert.equal(eraKeyOf("Romantic Era"), "romantic");
    assert.equal(eraKeyOf("Hypermodern Era"), "classical");
    assert.equal(eraKeyOf("Soviet Era"), "soviet");
    assert.equal(eraKeyOf("Contemporary Era"), "modern");
    assert.equal(eraKeyOf("Ancient"), null);
    assert.equal(initialsOf("Paul Morphy"), "PM");
    assert.equal(initialsOf("Judit Polgár"), "JP");
    assert.equal(initialsOf("Capablanca"), "C");
    assert.equal(yearsOf(1837, 1884), "1837–1884");
    assert.equal(yearsOf(1963, null), "born 1963");
    assert.equal(yearsOf(null, null), "");
    assert.equal(isLiving(1963, null), true);
    assert.equal(isLiving(1837, null), false, "unknown death of a 19th-century player is not 'living'");
    assert.equal(isLiving(1943, 2008), false);
    assert.equal(colorOf("white"), "w");
    assert.equal(colorOf("Black"), "b");
  });
});

describe("opening search (P8 §8.9)", () => {
  it("classifies an ECO, a move prefix and a name", () => {
    assert.deepEqual(classifyOpeningQ(" C50 "), { kind: "eco", eco: "C50" });
    assert.deepEqual(classifyOpeningQ("1. e4 e5 2.Nf3"), { kind: "moves", moves: "e4 e5 nf3" });
    assert.deepEqual(classifyOpeningQ("e4 c5"), { kind: "moves", moves: "e4 c5" });
    assert.deepEqual(classifyOpeningQ("Sicilian Najdorf"), { kind: "name", name: "sicilian najdorf" });
    assert.deepEqual(classifyOpeningQ("e4"), { kind: "name", name: "e4" }, "one token is a name");
    assert.equal(movesForm("1...c5 2. Nf3"), "c5 nf3");
  });

  it("scores ECO 1000, moves 500, name 100 (+50 prefix), mainline 10; mainline alone is no match", () => {
    const row = { eco: "C50", nameNorm: "italian game", movesNorm: "e4 e5 nf3 nc6 bc4", isMainline: true };
    assert.equal(scoreOpening(row, { kind: "eco", eco: "C50" }), 1010);
    assert.equal(scoreOpening(row, { kind: "moves", moves: "e4 e5 nf3" }), 510);
    assert.equal(scoreOpening(row, { kind: "name", name: "italian" }), 160);
    assert.equal(scoreOpening(row, { kind: "name", name: "game" }), 110);
    assert.equal(scoreOpening(row, { kind: "name", name: "sicilian" }), 0);
    assert.equal(scoreOpening({ ...row, isMainline: false }, { kind: "name", name: "game" }), 100);
  });

  it("formats the first 8 plies", () => {
    assert.equal(formatLine(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6", "d4"]), "1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6");
    assert.equal(formatLine(["d4"]), "1.d4");
  });
});

describe("position prefix (no spoilers)", () => {
  it("stops at the position in a full game: Kasparov–Topalov after 23…Qd6", () => {
    const { sans, reached } = prefixToPosition(KT_PGN, KT_FEN);
    assert.equal(reached, true);
    assert.equal(sans.length, 46);
    assert.equal(sans.at(-1), "Qd6");
    assert.equal(sans.indexOf("cxd4"), -1, "24…cxd4 is after the position");
    assert.equal(moveLabel(46, "Qd6"), "23…Qd6");
    assert.equal(moveLabel(47, "Rxd4"), "24.Rxd4");
  });

  it("reaches the end of a short line, and reports unreachable or unreadable PGNs", () => {
    const italian = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";
    assert.deepEqual(prefixToPosition("1. e4 e5 2. Nf3 Nc6 3. Bc4", italian), { sans: ["e4", "e5", "Nf3", "Nc6", "Bc4"], reached: true });
    assert.deepEqual(prefixToPosition("1. d4 d5", italian), { sans: [], reached: false });
    assert.deepEqual(prefixToPosition("1. e4 e9", italian), { sans: [], reached: false });
    assert.deepEqual(prefixToPosition(null, italian), { sans: [], reached: false });
  });
});

// regression: return-target-p8-slugs (staging pass 8-9-11 m3): the adapter derived "garry-kasparov-veselin-topalov-1999"
// for a position P8 serves as "kasparov-topalov-1999", so /api/return-target answered 204 for /play/legend/<slug> and the
// pricing banner fell back to "you'll come back to Play".
describe("assignSlugs", () => {
  type Row = { slug: string | null; name: string };
  const derive = (r: Row) => slugify(r.name);
  it("keeps a row's stored slug and derives only for rows without one", () => {
    const rows: Row[] = [
      { slug: "kasparov-topalov-1999", name: "Garry Kasparov Veselin Topalov 1999" },
      { slug: null, name: "Some Game" },
    ];
    assert.deepEqual(assignSlugs(rows, (r) => r.slug, derive), ["kasparov-topalov-1999", "some-game"]);
  });
  it("a derived slug never takes a stored one, wherever the stored row sits", () => {
    const rows: Row[] = [
      { slug: null, name: "Opera Game" },
      { slug: "opera-game", name: "Morphy Duke 1858" },
    ];
    assert.deepEqual(assignSlugs(rows, (r) => r.slug, derive), ["opera-game-2", "opera-game"]);
  });
});
