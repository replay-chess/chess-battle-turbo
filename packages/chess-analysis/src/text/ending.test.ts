// regression: review-abandon-blames-opponent (2026-12-04 staging pass, F5). The review of the player who LEFT a game
// read "The turning point came when your opponent abandoned": the coach's game facts carried `endMethod: "ABANDONED"`
// and `result: "loss"` with nothing saying who left. Every ending is worded from the member's side here; feeding the
// sentence to the LLM (the coach facts / the worker's review prompt) is the coach owner's change (prompt snapshot).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ABORTED_SENTENCE, endedBy, endingKindOf, endingSentence, type EndingResult } from "./ending";

const METHODS = [
  "CHECKMATE",
  "RESIGNATION",
  "TIMEOUT",
  "ABANDONED",
  "STALEMATE",
  "THREEFOLD",
  "FIFTY_MOVE",
  "INSUFFICIENT_MATERIAL",
  "AGREEMENT",
  "TIMEOUT_VS_INSUFFICIENT",
  "ABORTED",
  "OTHER",
] as const;

/** The full matrix: [method][win, loss, draw]. null = no sentence (unknown method or a contradicting result). */
const EXPECTED: Record<(typeof METHODS)[number], [string | null, string | null, string | null]> = {
  CHECKMATE: ["You won by checkmate.", "Your opponent won by checkmate.", null],
  RESIGNATION: ["Your opponent resigned.", "You resigned.", null],
  TIMEOUT: ["Your opponent ran out of time.", "You ran out of time.", null],
  ABANDONED: [
    "Your opponent left the game and did not come back, so you won.",
    "You left the game and did not come back in time, so it counted as a loss.",
    null,
  ],
  STALEMATE: [null, null, "The game was drawn by stalemate."],
  THREEFOLD: [null, null, "The game was drawn by threefold repetition."],
  FIFTY_MOVE: [null, null, "The game was drawn by the fifty-move rule."],
  INSUFFICIENT_MATERIAL: [null, null, "The game was drawn: neither side had enough material left to mate."],
  AGREEMENT: [null, null, "The game was drawn by agreement."],
  TIMEOUT_VS_INSUFFICIENT: [null, null, "The game was drawn: a clock ran out, but the other side had too little material to mate."],
  ABORTED: [ABORTED_SENTENCE, ABORTED_SENTENCE, ABORTED_SENTENCE],
  OTHER: [null, null, null],
};

const RESULTS: EndingResult[] = ["win", "loss", "draw"];

describe("the ending from the member's side (F5)", () => {
  it("covers every end method × result", () => {
    for (const m of METHODS) {
      RESULTS.forEach((r, i) => assert.equal(endingSentence(m, r), EXPECTED[m][i], `${m} × ${r}`));
      assert.equal(endingSentence(m, null), m === "ABORTED" ? ABORTED_SENTENCE : null, `${m} × no result`);
    }
    assert.equal(endingSentence(null, "loss"), null);
    assert.equal(endingSentence("RESIGNATION; reveal", "loss"), null);
    assert.equal(endingKindOf("OTHER"), null);
  });

  it("the two players of one game read opposite sentences; neither is told the other did what they did", () => {
    for (const m of ["RESIGNATION", "TIMEOUT", "ABANDONED", "CHECKMATE"] as const) {
      const winner = endingSentence(m, "win")!;
      const loser = endingSentence(m, "loss")!;
      assert.notEqual(winner, loser, m);
      // The loser resigned / flagged / left: their own sentence says "You", the winner's says "Your opponent".
      if (m !== "CHECKMATE") {
        assert.match(loser, /^You /, `${m}: the loser did it`);
        assert.match(winner, /^Your opponent /, `${m}: the winner's opponent did it`);
        assert.equal(endedBy(m, "loss"), "you");
        assert.equal(endedBy(m, "win"), "your opponent");
      } else {
        assert.equal(endedBy(m, "win"), "you");
        assert.equal(endedBy(m, "loss"), "your opponent");
      }
    }
    assert.equal(endedBy("AGREEMENT", "draw"), null);
    assert.equal(endedBy("ABANDONED", "draw"), null);
  });
});
