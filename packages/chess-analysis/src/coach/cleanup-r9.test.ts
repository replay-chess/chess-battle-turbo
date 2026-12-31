// Round 9 clean-up (items 6 and 7): what-if comparisons from one search setting with no band word near a boundary
// (the claim and the verifier read the same rule), and a recapture is never "a pawn break" or "the point" of a line.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { INITIAL_FEN } from "../board";
import { verifySentence } from "../verify/index";
import { buildGameCatalogue, type Catalogue } from "./claims";
import { replayOf, type CoachGameInput } from "./facts";
import { bandWordSafe } from "./words";

const REAL = JSON.parse(readFileSync(new URL("../../fixtures/coach/real-games.json", import.meta.url), "utf8")) as { games: { ref: string; moves: string }[] };

function game(moves: readonly string[], user: "w" | "b", over: { evals?: Record<number, number>; base?: number; lines?: Record<number, string> } = {}): CoachGameInput {
  const n = moves.length;
  return {
    startFen: INITIAL_FEN,
    startPly: 0,
    moves,
    evals: Array.from({ length: n + 1 }, (_, i) => over.evals?.[i] ?? over.base ?? 0),
    best: Array.from({ length: n + 1 }, () => 0),
    judgements: Array.from({ length: n }, () => 0),
    lines: over.lines ? Object.fromEntries(Object.entries(over.lines).map(([p, pv]) => [p, { pv, alts: [], d: 18 }])) : null,
    userColor: user,
    result: null,
    endMethod: null,
    timeClass: "RAPID",
    opening: { eco: "C00", name: "Test Opening" },
    userRating: 1500,
    moments: [],
  };
}
const real = (ref: string, user: "w" | "b", base: number) => game(REAL.games.find((g) => g.ref === ref)!.moves.split(" "), user, { base });
const text = (cat: Catalogue, key: string) => cat.claims.find((c) => c.key === key)?.text;
const H3 = { uci: "h2h3", replyPv: ["e6d5", "c3d5", "c6d5", "c2c4", "g8e7"] } as const;

describe("item 6: the what-if comparison comes from one search setting; no band word near a boundary", () => {
  it("bandWordSafe: 0.3 pawns from a boundary, or two searches in different bands, is not safe", () => {
    assert.equal(bandWordSafe([400], "w"), true);
    assert.equal(bandWordSafe([280], "w"), false, "+2.8 is 0.2 from +3.0");
    assert.equal(bandWordSafe([330], "w"), false, "+3.3 is 0.3 from +3.0");
    assert.equal(bandWordSafe([340], "w"), true);
    assert.equal(bandWordSafe([-150], "w"), false);
    assert.equal(bandWordSafe([-10], "w"), true);
    assert.equal(bandWordSafe([240, 400], "w"), false, "the stored +2.4 (clearly better) and a search's +4.0 (winning) disagree");
    assert.equal(bandWordSafe([400, 420], "w"), true);
    assert.equal(bandWordSafe([], "w"), false);
  });

  it("both sides from the request's searches: the stored eval is never one side of it", () => {
    const input = real("cmxpp6v81", "w", 396);
    const fen = replayOf(input).fens[28]!;
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, ...H3, anchor: null, eval: -10, baseEval: 420 } });
    assert.equal(text(cat, "whatif.compare"), "Here you are winning (+4.2 for White); after 15.h3 the position would be about equal (−0.1 for White).");
    // No search of the position now (it failed): no comparison at all, rather than one built from two search settings.
    const none = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, ...H3, anchor: null, eval: -10 } });
    assert.equal(text(none, "whatif.compare"), undefined);
    assert.equal(text(none, "whatif.eval"), "After 15.h3 the position would be about equal (−0.1 for White).");
  });

  it("#13: the stored +2.4 'clearly better' and the search's +4.0 disagree → the number, neutrally; the verifier refuses either band word", () => {
    const input = real("cmxpp6v81", "w", 240);
    const fen = replayOf(input).fens[28]!;
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, ...H3, anchor: null, eval: -10, baseEval: 400 } });
    const compare = "Here it is about +4.0 for White; after 15.h3 the position would be about equal (−0.1 for White).";
    assert.equal(text(cat, "whatif.compare"), compare);
    assert.ok(verifySentence(compare, cat.verifyScope).ok);
    for (const wrong of [
      "Here you are clearly better (+2.4 for White); after 15.h3 the position would be about equal (−0.1 for White).",
      "Here you are winning (+4.0 for White); after 15.h3 the position would be about equal (−0.1 for White).",
    ]) {
      const v = verifySentence(wrong, cat.verifyScope);
      assert.equal(v.ok, false, wrong);
      assert.ok(v.failures.some((f) => f.rule === "V9"), JSON.stringify(v.failures));
    }
  });

  it("an eval within 0.3 pawns of a boundary (+2.9 after the move, +3.2 now) gets no band word; the verifier agrees", () => {
    const input = real("cmxpp6v81", "w", 320);
    const fen = replayOf(input).fens[28]!;
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, ...H3, anchor: null, eval: 290, baseEval: 320 } });
    const compare = "Here it is about +3.2 for White; after 15.h3 it would be about +2.9 for White.";
    assert.equal(text(cat, "whatif.compare"), compare);
    assert.ok(verifySentence(compare, cat.verifyScope).ok);
    const v = verifySentence("Here you are winning (+3.2 for White); after 15.h3 you would be clearly better (+2.9 for White).", cat.verifyScope);
    assert.equal(v.ok, false);
    assert.deepEqual([...new Set(v.failures.map((f) => f.rule))], ["V9"]);
  });

  it("a sentence that is not a what-if comparison keeps the old band rule (the review's own text is unchanged)", () => {
    const input = real("cmxpp6v81", "w", 290);
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "How am I doing?" } });
    assert.ok(verifySentence("You are clearly better (+2.9 for White).", cat.verifyScope).ok);
  });
});

describe("item 7: a recapture is never a pawn break, nor the point of a line", () => {
  // 1.d4 d5 2.c4 e6 3.cxd5: Black to move; the engine's line takes back first, then plays …c5 against d4.
  const qgd = game(["d2d4", "d7d5", "c2c4", "e7e6", "c4d5"], "w", { lines: { 5: "e6d5 b1c3 c7c5 g1f3 b8c6 c1g5" } });
  const plan = (input: CoachGameInput, ply: number) => buildGameCatalogue(input, { ply, question: { kind: "typed", text: "What is the usual plan in this opening?" } });

  it("3…exd5 takes back on d5: not a break; 4…c5, which attacks the pawn on d4, is", () => {
    const cat = plan(qgd, 5);
    const breaks = cat.claims.filter((c) => c.key.startsWith("struct.break."));
    assert.ok(!breaks.some((c) => /3…exd5 is a pawn break/.test(c.text)), breaks.map((c) => c.text).join(" | "));
    assert.ok(breaks.some((c) => /4…c5 is a pawn break: it attacks your pawn on d4/.test(c.text)), breaks.map((c) => c.text).join(" | "));
  });

  it("the point of a line is never a plain recapture (4…dxc6 after 4.Bxc6 only restores the balance)", () => {
    // 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Bxc6: Black's line delays the recapture by two moves.
    const input = game(["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5c6"], "w", { lines: { 7: "g8f6 e1g1 d7c6 d2d3 f8d6 b1c3" } });
    const cat = buildGameCatalogue(input, { ply: 7, question: { kind: "typed", text: "What's the plan here?" } });
    assert.ok(cat.claims.some((c) => c.key === "line.best.7.line"), "the line itself is said");
    assert.equal(text(cat, "line.best.7.point"), undefined);
    assert.ok(!cat.claims.some((c) => /point (?:of that line )?is 4…dxc6/.test(c.text) || /point is 5…dxc6/.test(c.text)));
  });

  it("a recapture that wins more than was taken is still the point (a knight taken back where a pawn was lost)", () => {
    // 1.e4 e5 2.Nf3 Nf6 3.Nxe5 Nxe4: White's line takes the knight on e4 with the queen after a queen move: a knight
    // for nothing net of the exchange that began with 3…Nxe4 (a pawn).
    const input = game(["e2e4", "e7e5", "g1f3", "g8f6", "f3e5", "f6e4"], "w", { lines: { 6: "d1e2 d8e7 e2e4 d7d6 e4e7 f8e7 e5f3" } });
    const cat = buildGameCatalogue(input, { ply: 6, question: { kind: "typed", text: "What's the plan here?" } });
    assert.match(text(cat, "line.best.6.point") ?? "", /the point is 5\.Qxe4, which takes your opponent's knight on e4/);
  });
});
