// Hint templates (phase-07 plan §8.12, §12.1 `hint.test.ts`): levels 1 and 2, every motif phrase, the refusals, and
// every level-2 text passing the verifier against the position and its best move.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { encodeMove, J } from "../codec";
import { verifySentence } from "../verify/index";
import { absPlyOfFen } from "../verify/positions";
import { buildVerifyScope } from "./facts";
import { hintText, motifPhrase } from "./hint";

const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

const hint = (fen: string, bestUci: string, level: 1 | 2) => {
  const r = hintText({ fen, bestUci, level });
  assert.ok(r.ok, JSON.stringify(r));
  return r.hint;
};

/** The hint position as a one-move game, graded BEST: the facts CO-6's hint is checked against. */
function scopeOf(fen: string, bestUci: string) {
  const color = fen.split(" ")[1] === "w" ? "w" : "b";
  return buildVerifyScope(
    {
      startFen: fen,
      startPly: absPlyOfFen(fen),
      moves: [bestUci],
      evals: [0, 0],
      best: [encodeMove(bestUci)],
      judgements: [J.BEST],
      lines: null,
      userColor: color,
      result: null,
      endMethod: null,
      timeClass: null,
      opening: null,
      userRating: null,
      moments: [],
    },
    { ply: 0, question: { kind: "typed", text: "hint" } },
  );
}

const CASES: [string, string, string][] = [
  [G01_36, "f1f5", "Rxf5 wins the loose bishop on f5."],
  ["6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "d1d8", "Rd8# is mate."],
  ["r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7", "Nc7+ forks the king and the rook."],
  ["4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5 wins material."],
  ["4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8+ gives check."],
  ["4k3/4n3/8/8/8/8/8/R5K1 w - - 0 1", "a1e1", "Re1 pins the knight on e7."],
  ["8/P5k1/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q promotes to a queen."],
  ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4", "e4 is the engine’s move here."],
];

describe("hintText", () => {
  it("level 1 names the piece to look at", () => {
    assert.deepEqual(hint(G01_36, "f1f5", 1), { text: "Look at your rook on f1.", highlight: ["f1"] });
  });
  it("level 2 names the move and its motif", () => {
    for (const [fen, uci, text] of CASES) {
      const h = hint(fen, uci, 2);
      assert.equal(h.text, text);
      assert.deepEqual(h.highlight, [uci.slice(0, 2), uci.slice(2, 4)]);
    }
    assert.equal(motifPhrase("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "g1f3"), null);
  });
  it("every level-2 hint passes the verifier", () => {
    for (const [fen, uci, text] of CASES) {
      const r = verifySentence(text, scopeOf(fen, uci));
      assert.ok(r.ok, `${text}: ${JSON.stringify(r)}`);
    }
  });
  it("refuses an invalid FEN and a best move that is not legal in it", () => {
    assert.deepEqual(hintText({ fen: "not a fen", bestUci: "e2e4", level: 1 }), { ok: false, code: "illegal_position" });
    assert.deepEqual(hintText({ fen: G01_36, bestUci: "f1f7", level: 2 }), { ok: false, code: "illegal_moves" });
    assert.deepEqual(hintText({ fen: G01_36, bestUci: "d8d1", level: 1 }), { ok: false, code: "illegal_moves" });
  });
});
