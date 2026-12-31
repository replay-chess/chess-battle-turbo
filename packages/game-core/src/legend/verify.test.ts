// verifyPosition() (phase-08 plan 8.4, 12.1) over the committed learn fixtures (@repo/chess-fixtures/learn) and the
// trusted source scores (apps/web/content/positions/sources).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { epdOf, moveNumberOfPly, plyOfFen, verifyPosition, type OpeningHit } from "./verify";

const require = createRequire(import.meta.url);
const LEARN = path.dirname(require.resolve("@repo/chess-fixtures/learn/positions.json"));
const SOURCES = path.resolve(LEARN, "../../../apps/web/content/positions/sources");
const json = <T>(f: string) => JSON.parse(readFileSync(path.join(LEARN, f), "utf8")) as T;
const source = (f: string) => readFileSync(path.join(SOURCES, f), "utf8");

type Row = { slug: string; fen: string; heroSide: "w" | "b"; legendMoveUci: string | null; practiceOrder: number | null; source: string | null; prefixPlies: number | null };
const { positions } = json<{ positions: Row[] }>("positions.json");
const neg = json<Record<string, Record<string, string | number>>>("negative.json");
const bySlug = (s: string) => positions.find((p) => p.slug === s)!;

describe("verifyPosition: the seven seed positions", () => {
  it("the five with a trusted source verify, with the stored legend move; the two without a source do not", () => {
    const verified: string[] = [];
    const failed: string[] = [];
    for (const p of positions) {
      const src = p.source && existsSync(path.join(SOURCES, p.source)) ? source(p.source) : null;
      const r = verifyPosition({ fen: p.fen, heroSide: p.heroSide, practice: p.practiceOrder !== null, legendMoveUci: p.legendMoveUci, sourcePgn: src });
      (r.ok ? verified : failed).push(p.slug);
      if (r.ok) assert.equal(r.computed.legendMoveUci, p.legendMoveUci, p.slug);
      else assert.deepEqual(r.issues, ["No PGN to verify against"], p.slug);
    }
    assert.deepEqual(verified, ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"]);
    assert.deepEqual(failed, ["morphy-anderssen-1858-game-9", "paulsen-morphy-1857"]);
  });

  it("startPly for White and Black to move; prefixSans for KT (46 SAN) and the Opera Game (18); none for a set-up score", () => {
    const kt = verifyPosition({ fen: bySlug("kasparov-topalov-1999").fen, sourcePgn: source("kasparov-topalov-1999.pgn") });
    assert.equal(kt.computed.startPly, 46);
    assert.equal(kt.computed.prefixSans!.split(" ").length, 46);
    assert.equal(kt.computed.prefixSans!.split(" ").at(-1), "Qd6");
    const bf = verifyPosition({ fen: bySlug("byrne-fischer-1956").fen, sourcePgn: source("byrne-fischer-1956.pgn") });
    assert.equal(bf.computed.startPly, 33);
    assert.equal(bf.computed.sideToMove, "b");
    const ts = verifyPosition({ fen: bySlug("topalov-shirov-1998").fen, sourcePgn: source("topalov-shirov-1998.pgn") });
    assert.equal(ts.computed.startPly, 93);
    assert.equal(ts.computed.prefixSans, null);
    assert.equal(ts.computed.scoreStart, "setup");
    assert.equal(ts.computed.legendMoveSan, "Bh3");
    const opera = verifyPosition({ fen: bySlug("opera-game").fen, sourcePgn: source("opera-game.pgn") });
    assert.equal(opera.computed.prefixSans, "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5");
    assert.equal(plyOfFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"), 0);
    assert.equal(moveNumberOfPly(33), 17);
  });

  it("legendMateMove: 17 for the Opera Game, 23 for the Immortal Game, null for KT (no mate)", () => {
    assert.equal(verifyPosition({ fen: bySlug("opera-game").fen, sourcePgn: source("opera-game.pgn") }).computed.legendMateMove, 17);
    assert.equal(verifyPosition({ fen: bySlug("anderssen-kieseritzky-1851").fen, sourcePgn: source("anderssen-kieseritzky-1851.pgn") }).computed.legendMateMove, 23);
    assert.equal(verifyPosition({ fen: bySlug("kasparov-topalov-1999").fen, sourcePgn: source("kasparov-topalov-1999.pgn") }).computed.legendMateMove, null);
  });

  it("the EPD compare ignores the move counters", () => {
    const fen = bySlug("opera-game").fen.replace(/ 0 10$/, " 7 10");
    assert.equal(epdOf(fen), epdOf(bySlug("opera-game").fen));
    // a different full-move number changes startPly, so the score no longer reaches it at that ply
    const shifted = verifyPosition({ fen: bySlug("opera-game").fen.replace(/ 10$/, " 11"), sourcePgn: source("opera-game.pgn") });
    assert.equal(shifted.ok, false);
  });

  it("the deepest book line along the game names the opening", () => {
    const book = new Map<string, OpeningHit>([
      [epdOf("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2"), { eco: "C40", name: "King's Knight Opening", moveCount: 3 }],
      [epdOf("rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3"), { eco: "C41", name: "Philidor Defense", moveCount: 4 }],
    ]);
    const r = verifyPosition({ fen: bySlug("opera-game").fen, sourcePgn: source("opera-game.pgn") }, { openingAt: (e) => book.get(e) ?? null });
    assert.deepEqual([r.computed.ecoCode, r.computed.openingName], ["C41", "Philidor Defense"]);
  });
});

describe("verifyPosition: refusals", () => {
  it("a PGN that never reaches the FEN", () => {
    const c = neg.pgnLeavesThePathAtPly12!;
    const r = verifyPosition({ fen: c.fen as string, pgn: c.pgn as string });
    assert.equal(r.ok, false);
    assert.deepEqual(r.issues, [c.issue]);
  });
  it("a stored legend move that is not the next move", () => {
    const c = neg.storedLegendMoveIllegal!;
    const r = verifyPosition({ fen: c.fen as string, legendMoveUci: c.storedLegendMoveUci as string, sourcePgn: source(c.source as string) });
    assert.deepEqual(r.issues, [c.issue]);
  });
  it("hero side ≠ side to move for a practice position (allowed outside the set)", () => {
    const c = neg.heroNotToMoveInPractice!;
    const practice = verifyPosition({ fen: c.fen as string, heroSide: "b", practice: true, sourcePgn: source(c.source as string) });
    assert.deepEqual(practice.issues, [c.issue]);
    assert.equal(verifyPosition({ fen: c.fen as string, heroSide: "b", practice: false, sourcePgn: source(c.source as string) }).ok, true);
  });
  it("the side not to move in check, and a FEN with two white kings", () => {
    assert.deepEqual(verifyPosition({ fen: neg.fenSideNotToMoveInCheck!.fen as string, pgn: "1.e4 *" }).issues, ["The side not to move is in check"]);
    assert.equal(verifyPosition({ fen: neg.fenTwoWhiteKings!.fen as string, pgn: "1.e4 *" }).ok, false);
  });
  it("a stored PGN that differs from the source before the position", () => {
    const fen = bySlug("opera-game").fen;
    const stored = source("opera-game.pgn").replace("2.Nf3 d6 3.d4 Bg4", "2.Nf3 d6 3.d4 Bg4").replace("1.e4 e5 2.Nf3", "1.e4 e5 2.Nf3");
    assert.equal(verifyPosition({ fen, pgn: stored, sourcePgn: source("opera-game.pgn") }).ok, true);
    const italian = "[Event \"x\"]\n\n1.e4 e5 2.Nf3 Nc6 3.Bc4 *";
    assert.deepEqual(verifyPosition({ fen, pgn: italian, sourcePgn: source("opera-game.pgn") }).issues, ["Stored PGN differs from the source at ply 4"]);
  });
  it("an unreplayable PGN and a score that ends at the position", () => {
    assert.match(verifyPosition({ fen: bySlug("opera-game").fen, pgn: "1.e4 e5 2.Ke3 Ke6 *" }).issues[0]!, /^PGN does not (replay|reach)/);
    const ends = "1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 *";
    assert.deepEqual(verifyPosition({ fen: bySlug("opera-game").fen, pgn: ends }).issues, ["The PGN ends at the position: there is no legend move"]);
  });
});
