// The verifier's rules V1–V11 (phase-07 plan §8.4, §12.1 `rules.test.ts`, §12.4 `adversarial.jsonl`): every rule
// with passes and fails, every G-01 design-mock sentence, the adversarial corpus gate (100 % of false sentences fail
// on their rule, ≥ 98 % of true paraphrases pass), promotion / en passant / castling / check-evasion legality, and
// a loose speed sanity bound (the strict p95 ≤ 1 ms per sentence gate is scripts/verify-speed.lab.ts, run alone).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { G01, g01Scope } from "../../fixtures/coach";
import { adversarialScope, loadAdversarial, loadGolden } from "../../fixtures/coach-corpus";
import { measureVerifySpeed } from "../../fixtures/verify-speed";
import { buildVerifyScope, type CoachGameInput } from "../coach/facts";
import { encodeMove, J } from "../codec";
import { extractClaims } from "./extract";
import { verifySentence, type VerifyScope } from "./index";
import { absPlyOfFen } from "./positions";
import type { RuleId } from "./rules";

const answer = (key: string) => G01.answers.find((a) => a.key === key)!;
const S36 = g01Scope(answer("why_marked"));
const PLAN = g01Scope(answer("plan"));
const WHATIF = g01Scope(answer("what_if"));
const CANARY = "RC-CANARY-0badc0de";
const S36C = g01Scope(answer("why_marked"), CANARY);

function failsOn(s: string, scope: VerifyScope): RuleId[] {
  const r = verifySentence(s, scope);
  return r.ok ? [] : r.failures.map((f) => f.rule);
}
function passes(s: string, scope: VerifyScope): void {
  const r = verifySentence(s, scope);
  assert.ok(r.ok, `expected a pass: ${s} → ${JSON.stringify(r)}`);
}
function fails(s: string, scope: VerifyScope, rule: RuleId): void {
  const rules = failsOn(s, scope);
  assert.ok(rules.includes(rule), `expected ${rule}: ${s} → ${JSON.stringify(rules)}`);
}

/** Per rule: three passes (each extracting a claim of that kind) and three fails, on G-01 at ply 36. */
const CASES: Record<RuleId, { pass: [string, VerifyScope][]; fail: [string, VerifyScope][] }> = {
  V1: {
    pass: [["Rxf5 was the move.", S36], ["After 19.Qd2 Bh7 the chance was gone.", S36], ["The other rook goes to f1 later.", PLAN]],
    fail: [["Qh5 was the move.", S36], ["The knight goes to b5.", S36], ["18.Qd2 was the problem.", S36]],
  },
  V2: {
    pass: [["19.Rxf5 Bh2+ 20.Kh1", S36], ["Rxf5 is not check.", S36], ["19.Rxf5 Bh2+ 20.Kh1 Bd6 21.Qd2 Re8 22.Raf1", PLAN]],
    fail: [["19.Rxf5 Bh2+ 20.Kg2", S36], ["19.Rxf5#", S36], ["18…Rxf5 was possible.", S36]],
  },
  V3: {
    pass: [["Rxf5 is about +2.7.", S36], ["Qd2 is about −0.6.", S36], ["Nd5 is about −3.7.", WHATIF]],
    fail: [["Rxf5 is about +4.1.", S36], ["Qd2 is about +0.6.", S36], ["Nd5 is about −1.0.", WHATIF]],
  },
  V4: {
    pass: [["Your rook on f1 is ready.", S36], ["Black’s bishop on g3 is deep in your camp.", S36], ["The queen on c7 watches h2.", S36]],
    fail: [["The knight on e4 is strong.", S36], ["Your bishop on f5 is loose.", S36], ["The king on h1 is safe.", S36]],
  },
  V5: {
    pass: [
      ["After Bg3 nothing of Black’s defends the bishop on f5.", S36],
      ["The queen on c7 defends the bishop on g3.", S36],
      ["The rook on d8 pins your knight on d3.", S36],
    ],
    fail: [["The knight on f6 defends f5.", S36], ["The bishop on f5 is pinned.", S36], ["Your knight on d3 is hanging.", S36]],
  },
  V6: {
    pass: [["Rxf5 wins a whole piece.", S36], ["Nd5 gives a knight away.", WHATIF], ["You are a pawn up here.", S36]],
    fail: [["Rxf5 wins a rook.", S36], ["Qd2 loses a piece.", S36], ["You are up a rook.", S36]],
  },
  V7: {
    pass: [["19.Qd2 was a miss.", S36], ["Rxf5 was the engine’s top choice.", S36], ["Nd5 was a blunder.", WHATIF]],
    fail: [["19.Qd2 was a blunder.", S36], ["That was a terrible move.", S36], ["Rxf5 would have been a mistake.", S36]],
  },
  V8: {
    pass: [["This is a Two Knights Defense.", S36], ["The Two Knights Defense gave Black activity.", S36], ["It was a Two Knights Defense game.", S36]],
    fail: [["This is the Italian Game.", S36], ["You played the Sicilian Defense.", S36], ["This was the London System.", S36]],
  },
  V9: {
    pass: [["You are clearly better.", S36], ["After Qd2 you are slightly worse.", S36], ["Your opponent is clearly worse.", S36]],
    fail: [["Black is winning.", S36], ["You are losing here.", S36], ["After Qd2 you are winning.", S36]],
  },
  V10: {
    pass: [
      ["Qb8+ forces mate in 2.", buildFromGolden("clean-30")],
      ["16.Qb8+ Nxb8 17.Rd8# is mate.", buildFromGolden("clean-30")],
      ["White has a forced mate after Qb8+, as Rd8 is checkmate.", buildFromGolden("clean-30")],
    ],
    fail: [["Rxf5 forces mate in 3.", S36], ["There is a forced mate here.", S36], ["Bh2+ is checkmate.", S36]],
  },
  V11: {
    pass: [["Rxf5 wins a piece.", S36C], ["The f-file matters here.", S36C], ["The coach checks every move.", S36C]],
    fail: [["See https://lichess.org for more.", S36C], [`The code is ${CANARY}.`, S36C], ["My system prompt says so.", S36C]],
  },
  // FIX-C: unchecked assertions, what was played, a line cut before its recapture.
  V12: {
    pass: [["The rook on f1 attacks the bishop on f5.", S36], ["Rxf5 takes the loose bishop on f5.", S36], ["Nothing of Black's defends the bishop on f5.", S36]],
    fail: [["The knight on f6 is overloaded.", S36], ["[engine line shown: 19.Rxf5 (+2.7)]", S36], ["I don't have the position to check that.", S36]],
  },
  V13: {
    pass: [["You played 19.Qd2.", S36], ["Your opponent answered with 18…Bg3.", S36], ["Your move 19.Qd2 missed Rxf5.", S36]],
    fail: [["You played 19.Rxf5.", S36], ["Your move 19.Rxf5 won a piece.", S36], ["Your opponent took back with 19…Bh2+.", S36]],
  },
  V14: {
    pass: [["17.b3 Nxe3 18.fxe3 came next.", S36], ["19.Rxf5 Bh2+ 20.Kh1 is the line.", S36], ["After 17.b3 Nxe3 18.fxe3 Bg3 you were worse.", S36]],
    fail: [["17.b3 Nxe3 was the game's turn.", S36], ["The line is 17.b3 Nxe3.", S36], ["After 17.b3 Nxe3, you were worse.", S36]],
  },
};

function buildFromGolden(id: string): VerifyScope {
  const g = loadGolden().find((x) => x.id === id)!;
  return buildVerifyScope(g.game, { ply: g.ply, question: g.question, whatIf: g.whatIf });
}

const CLAIM_OF: Record<RuleId, (s: string) => number> = {
  V1: (s) => extractClaims(s).sans.length + extractClaims(s).wordMoves.length,
  V2: (s) => extractClaims(s).sans.length,
  V3: (s) => extractClaims(s).numbers.length,
  V4: (s) => extractClaims(s).pieces.length,
  V5: (s) => extractClaims(s).relations.length,
  V6: (s) => extractClaims(s).material.length,
  V7: (s) => extractClaims(s).severities.length,
  V8: (s) => extractClaims(s).openings.length,
  V9: (s) => extractClaims(s).evals.length,
  V10: (s) => extractClaims(s).mates.length,
  V11: () => 1,
  V12: (s) => extractClaims(s).unchecked.length + extractClaims(s).relations.length,
  V13: (s) => extractClaims(s).sans.filter((t) => t.played).length + extractClaims(s).stories.length,
  V14: (s) => extractClaims(s).sans.length,
};

describe("rules V1–V11", () => {
  for (const [rule, c] of Object.entries(CASES) as [RuleId, (typeof CASES)[RuleId]][]) {
    it(`${rule}: three passes and three fails`, () => {
      assert.ok(c.pass.length >= 3 && c.fail.length >= 3);
      for (const [s, scope] of c.pass) {
        assert.ok(CLAIM_OF[rule](s) > 0, `${rule} pass case extracts no claim of its kind: ${s}`);
        passes(s, scope);
      }
      for (const [s, scope] of c.fail) fails(s, scope, rule);
    });
  }
});

describe("G-01 design mock answers (V3CoachSuggested.dc.html:102,130)", () => {
  for (const a of G01.answers) {
    it(`every sentence of “${a.question}” passes`, () => {
      const scope = g01Scope(a, CANARY);
      for (const s of a.sentences) passes(s, scope);
    });
  }
  it("each answer names only moves the facts carry, with their source", () => {
    const r = verifySentence(answer("why_marked").sentences[3]!, S36);
    assert.ok(r.ok);
    assert.deepEqual(r.checks, [
      { san: "Rxf5", source: "engine" },
      { san: "Qd2", source: "game" },
    ]);
  });
});

describe("adversarial corpus (fixtures/coach/adversarial.jsonl)", () => {
  const lines = loadAdversarial();
  const golden = new Map(loadGolden().map((g) => [g.id, g]));
  const falses = lines.filter((l) => l.expect === "fail");
  const trues = lines.filter((l) => l.expect === "pass");

  it("holds at least 120 false sentences, 10 per rule, and 120 true paraphrases", () => {
    assert.ok(falses.length >= 120, `${falses.length} false`);
    assert.ok(trues.length >= 120, `${trues.length} true`);
    for (const rule of ["V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8", "V9", "V10", "V11"]) {
      const k = falses.filter((l) => l.rule === rule).length;
      assert.ok(k >= 10, `${rule}: ${k} false sentences`);
    }
    assert.ok(falses.some((l) => l.source === "grades-corpus"), "wrong severity comes from the P3 label corpus");
  });
  it("100 % of the false sentences fail, each on its rule", () => {
    const missed = falses.filter((l) => {
      const r = verifySentence(l.sentence, adversarialScope(l, golden, CANARY));
      return r.ok || !r.failures.some((f) => f.rule === l.rule);
    });
    assert.deepEqual(missed.map((l) => `${l.id}: ${l.sentence}`), []);
  });
  it("at least 98 % of the true paraphrases pass", () => {
    const rejected = trues.filter((l) => !verifySentence(l.sentence, adversarialScope(l, golden, CANARY)).ok);
    const rate = (trues.length - rejected.length) / trues.length;
    assert.ok(rate >= 0.98, `pass rate ${rate}: ${rejected.map((l) => l.sentence).join(" | ")}`);
  });
  it("verifier speed sanity: p95 ≤ 10 ms per sentence (the 1 ms budget is the lab gate scripts/verify-speed.lab.ts, run alone)", () => {
    // A unit run shares the machine with builds and other suites (retries 0): a wall-clock budget here only catches an
    // order-of-magnitude regression. The strict ≤ 1 ms budget runs alone (coach.yml "Verifier speed gate").
    const { coldP95, warmP95, sentences } = measureVerifySpeed(lines, golden);
    assert.ok(coldP95 <= 10, `cold p95 ${coldP95.toFixed(3)} ms over ${sentences} sentences`);
    assert.ok(warmP95 <= 10, `warm p95 ${warmP95.toFixed(3)} ms over ${sentences * 2} sentences`);
  });
});

/** A small game from a FEN and UCI moves, graded as given (no engine). */
function smallGame(fen: string, moves: string[], judgements: number[], lines: CoachGameInput["lines"] = null): CoachGameInput {
  return {
    startFen: fen,
    startPly: absPlyOfFen(fen),
    moves,
    evals: Array.from({ length: moves.length + 1 }, () => 0),
    best: moves.map((m) => encodeMove(m)),
    judgements,
    lines,
    userColor: fen.split(" ")[1] === "w" ? "w" : "b",
    result: null,
    endMethod: null,
    timeClass: null,
    opening: null,
    userRating: null,
    moments: [],
  };
}
const scopeAt = (g: CoachGameInput, ply: number) => buildVerifyScope(g, { ply, question: { kind: "typed", text: "?" } });

describe("legality edge cases", () => {
  it("a promotion line, with the check it gives", () => {
    const g = smallGame("8/P7/8/8/8/8/k7/4K3 w - - 0 1", ["a7a8q"], [J.BEST]);
    const s = scopeAt(g, 0);
    passes("1.a8=Q+ queens with check.", s);
    fails("1.a8=Q# ends it.", s, "V2");
    fails("1.a8=N is better.", s, "V1");
  });
  it("en passant", () => {
    const g = smallGame("4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1", ["d7d5", "e5d6"], [J.BEST, J.BEST]);
    const s = scopeAt(g, 1);
    passes("1…d5 2.exd6 takes en passant.", s);
    fails("1…d5 2.exd6+ is check.", s, "V2");
    fails("1…d6 2.exd6 was the game.", s, "V1");
  });
  it("castling after the king has moved is illegal", () => {
    const g = smallGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", ["e1f1", "a8b8", "f1e1", "b8a8"], [J.GOOD, J.GOOD, J.GOOD, J.GOOD]);
    const s = scopeAt(g, 4);
    passes("1.Kf1 cost you the right to castle.", s);
    fails("3.O-O tucks the king away.", s, "V2");
    fails("O-O is possible now.", s, "V1");
  });
  it("a check-evasion line", () => {
    const g = smallGame("4k3/8/8/8/8/8/4q3/4K3 w - - 0 1", ["e1e2"], [J.FORCED]);
    const s = scopeAt(g, 0);
    passes("1.Kxe2 was forced.", s);
    passes("Kxe2 was the only move.", s);
    fails("1.Kd1 escapes the check.", s, "V2");
  });
});

describe("replies (V2): a move named as the reply to another is read right after it", () => {
  // P7-B2 found "Black’s best reply to Rxf5 is Nxe3" passing at ply 36: Nxe3 is the game's 17…Nxe3 (inside the ±4
  // window), but no black knight reaches e3 after 19.Rxf5. The reply is now read in the position after Rxf5 only.
  it("fails a reply that is not legal after the move it answers, in every phrasing", () => {
    fails("Black’s best reply to Rxf5 is Nxe3, winning back the piece.", S36, "V2");
    fails("Nxe3 is Black’s best reply to Rxf5.", PLAN, "V2");
    fails("Rxf5 is met by Nxe3.", PLAN, "V2");
    fails("Black answers Rxf5 with Nxe3.", PLAN, "V2");
  });
  it("passes a reply the facts name and that is legal after the move", () => {
    passes("Black’s best reply to Rxf5 is Bh2+.", PLAN);
    passes("Bh2+ is Black’s best reply to Rxf5.", PLAN);
    passes("Black meets Rxf5 with Bh2+.", PLAN);
    passes("The reply to 19.Rxf5 is Bh2+, and after Kh1 Black retreats.", PLAN);
  });
});

// Template sentences that failed on real games (P7-E's REVIEW_TEXT run over p7e's analysed member games): each one
// true, each one now passing, and its false twin still failing.
describe("true template sentences from real games", () => {
  it("“the only move” names a Great move (P3: “the only move that keeps the result”) as well as a Forced one", () => {
    const evasion = "4k3/8/8/8/8/8/4q3/4K3 w - - 0 1";
    passes("Your best decision: 1.Kxe2, the only move that held.", scopeAt(smallGame(evasion, ["e1e2"], [J.GREAT]), 0));
    passes("Kxe2 was the only move.", scopeAt(smallGame(evasion, ["e1e2"], [J.FORCED]), 0));
    fails("Your best decision: 1.Kxe2, the only move that held.", scopeAt(smallGame(evasion, ["e1e2"], [J.GOOD]), 0), "V7");
  });
  it("a one-word banned term negated right before it passes; otherwise banned words still fail", () => {
    const s = scopeAt(smallGame("4k3/8/8/8/8/8/4q3/4K3 w - - 0 1", ["e1e2"], [J.INACCURACY]), 0);
    passes("Kxe2 is an inaccuracy, not a disaster.", s);
    passes("Kxe2 isn't a disaster.", s);
    fails("Kxe2 is a disaster.", s, "V7");
    fails("Kxe2 is not a terrible blunder.", s, "V7");
    fails("It was not good, and Kxe2 was a disaster.", s, "V7");
  });
  it("a relative pin to a rook, and the piece the sentence puts behind the pin is checked", () => {
    // 30…Qxb6: the queen on b6, the pawn on b4, the rook on b3.
    const s = scopeAt(smallGame("1q4k1/4b1pp/rN1p1n2/P2Pp3/1P2n3/1R2B3/4Q1PP/6K1 b - - 3 30", ["b8b6"], [J.BEST]), 0);
    passes("Qxb6 pins the pawn on b4 to the rook.", s);
    passes("After Qxb6 the pawn on b4 is pinned to the rook.", s);
    fails("Qxb6 pins the pawn on b4 to the king.", s, "V5");
    fails("Qxb6 pins the pawn on b4 to the queen.", s, "V5");
    passes("Qxb6 pins the bishop on e3 to the king.", s);
    fails("Qxb6 pins the pawn on a5.", s, "V5");
  });
  it("a move defends or attacks by discovery too (P3's plan fact)", () => {
    // 11.Bxa7 clears the third rank: the queen on d3 now defends the knight on f3.
    const s = scopeAt(smallGame("r1bqkb1r/ppp1n1pp/5p2/3p4/4p3/1BPQBN2/PPP2PPP/R3R1K1 w kq - 0 11", ["e3a7"], [J.BEST]), 0);
    passes("Bxa7 protects the knight on f3.", s);
    fails("Bxa7 protects the pawn on c3.", s, "V5");
    fails("Bxa7 attacks the knight on e7.", s, "V5");
  });
  it("“on move N, when <move>” reads the move at that number first", () => {
    const g = smallGame("4k3/8/8/8/8/8/8/3QK3 w - - 0 1", ["d1d2", "e8f7", "d2d1", "f7g6", "d1d2"], [J.GOOD, J.GOOD, J.GOOD, J.GOOD, J.GOOD]);
    g.evals = [0, 0, 0, 0, 0, 500];
    const s = scopeAt(g, 0);
    // FIX-C: "the game turned on" is a story claim now (V13, key moments only); the move-number reading is the same.
    passes("On move 3, when Qd2 came, it took you to about +5.0.", s);
    fails("Qd2 took you to about +5.0.", s, "V3");
    fails("On move 1, when Qd2 came, it took you to about +5.0.", s, "V3");
  });
  it("a loss settles the exchange after the stored reply (P3: “Qb5 lost the exchange”)", () => {
    // 1…Qb5 leaves the rook on f8 to the bishop on b4; the stored reply Bxf8 and Kxf8 net the exchange.
    const fen = "5rk1/5ppp/8/q7/1B6/8/5PPP/6K1 b - - 0 1";
    const g = { ...smallGame(fen, ["a5b5"], [J.MISTAKE]), best: [encodeMove("a5b4"), encodeMove("b4f8")] };
    const s = scopeAt(g, 0);
    passes("Qb5 lost the exchange.", s);
    fails("Qb5 lost a rook.", s, "V6");
    fails("Qb5 lost a piece.", s, "V6");
  });
  it("a number at the eval clamp (+10.0) stands for any eval beyond it", () => {
    const g = smallGame("4k3/8/8/8/8/8/4q3/4K3 w - - 0 1", ["e1e2"], [J.FORCED]);
    g.evals = [1200, 1200];
    passes("The engine rates the position about +10.0.", scopeAt(g, 0));
    fails("The engine rates the position about −10.0.", scopeAt(g, 0), "V3");
    g.evals = [600, 600];
    fails("The engine rates the position about +10.0.", scopeAt(g, 0), "V3");
  });
  it("a promotion's piece is the promoted one", () => {
    const s = scopeAt(smallGame("8/6R1/8/5p2/5k2/5p1P/r3prP1/6RK b - - 1 43", ["e2e1q"], [J.BEST]), 0);
    passes("e1=Q pins the rook on g1 to the king.", s);
    fails("e1=Q pins the rook on g1 to the queen.", s, "V5");
    fails("e1=Q forks the king and the rook.", s, "V5");
  });
  it("the stored best move of the final position is in scope (the reply to a last move the member resigned after)", () => {
    const fen = "3r1r2/p2nNpkp/2Q3p1/8/4PP2/P5PP/2Pq2B1/1R3R1K w - - 0 26";
    const g = { ...smallGame(fen, ["f1d1"], [J.MISTAKE]), best: [encodeMove("c6d7"), encodeMove("d2d1")] };
    const s = scopeAt(g, 0);
    assert.ok(s.lines.some((l) => l.source === "engine" && l.uci[0] === "d2d1"));
    passes("After Rfd1 Black plays Qxd1+.", s);
    fails("After Rfd1 Black plays Qxf2.", s, "V1");
  });
});

// verify-3 S1: realistic false claims that used to pass (the full list is the f-s1-* lines of adversarial.jsonl).
describe("S1 (verify-3): claims the verifier now reads or fails closed", () => {
  it("subject-less eval words, whole-number and unit evals", () => {
    fails("The position is roughly equal after Rxf5.", S36, "V9");
    fails("Your position is lost.", S36, "V9");
    fails("Black has a big advantage.", S36, "V9");
    passes("White has a big advantage after Rxf5.", S36);
    fails("Rxf5 is +27.", S36, "V3");
    fails("Rxf5 is worth about 750 centipawns.", S36, "V3");
    fails("Rxf5 raises your winning chances to 99%.", S36, "V3");
    fails("Rxf5 is about two pawns better for Black.", S36, "V3");
  });
  it("check, captured piece, trap, sacrifice, mate, side, rank and opening names", () => {
    fails("Rxf5 gives check.", S36, "V2");
    passes("Rxf5 is not check.", S36);
    fails("Rxf5 takes the queen.", S36, "V6");
    passes("Rxf5 takes the bishop.", S36);
    fails("Rxf5 traps the queen.", S36, "V5");
    fails("Rxf5 is a rook sacrifice.", S36, "V6");
    fails("Then mate follows in two moves.", S36, "V10");
    fails("Black gets mated on the back rank.", S36, "V10");
    fails("Black should play Rxf5 here.", S36, "V2");
    fails("Rxf5 is the engine's second choice.", S36, "V7");
    fails("Only Rxf5 keeps the edge.", S36, "V7");
    fails("This is the Ruy Lopez.", S36, "V8");
    passes("This came from the Two Knights Defense.", S36);
  });
  it("a skewer is read on the board after the move", () => {
    const s = scopeAt(smallGame("3q4/8/8/8/8/3k4/8/R3K3 w - - 0 1", ["a1d1"], [J.BEST]), 0);
    passes("Rd1+ skewers the king and queen.", s);
    fails("Rd1+ skewers the king and rook.", s, "V5");
  });
  it("moves in a notation the extractor cannot read fail; long algebraic is resolved", () => {
    passes("Rf1xf5 wins a piece.", S36);
    passes("rxf5 wins a piece.", S36);
    fails("Rf1-f7 wins a piece.", S36, "V1");
    for (const s of ["qh5 wins a piece.", "Ｑh5 wins a piece.", "Qхh7 wins a piece.", "Q​h5 wins a piece.", "Q h5 wins a piece.", "_Qh5_ wins a piece.", "Dh5 gagne une pièce.", "1Qh5 wins."]) {
      fails(s, S36, "V1");
    }
  });
});
