// Coach round 11 (judge finding 9): one deciding moment per game. The archive / review headline, the template
// summary's turning point and the coach's "decisive" claim name the same move, on the real game cmxpxj6it
// (fixtures/coach/real-games.json) with evals of the kind the analysis stores.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { gradeAnalysis } from "../analysis";
import { INITIAL_FEN } from "../board";
import { encodeMove, moverAt, type Color } from "../codec";
import { buildGameCatalogue } from "../coach/claims";
import type { CoachGameInput } from "../coach/facts";
import { decidingMoment } from "./decided";

const REAL = JSON.parse(readFileSync(new URL("../../fixtures/coach/real-games.json", import.meta.url), "utf8")) as { games: { ref: string; moves: string }[] };
const MOVES = REAL.games.find((g) => g.ref === "cmxpxj6it")!.moves.split(" ");

/** White-POV evals of positions 0 … n from `at` (position → eval), each held until the next entry. */
function evalsOf(at: Record<number, number>): number[] {
  const out: number[] = [];
  let v = 0;
  for (let i = 0; i <= MOVES.length; i++) {
    if (at[i] !== undefined) v = at[i]!;
    out.push(v);
  }
  return out;
}

/** A legal move other than the one played at each ply (the engine's "best" stand-in), and the given ones. */
function bestOf(given: Record<number, string>): number[] {
  const chess = new Chess();
  const out: number[] = [];
  for (let i = 0; i <= MOVES.length; i++) {
    const played = MOVES[i];
    const alt = given[i] ?? chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`).find((u) => u !== played);
    out.push(alt ? encodeMove(alt) : 0);
    if (played) chess.move({ from: played.slice(0, 2), to: played.slice(2, 4), promotion: played[4] });
  }
  return out;
}

function review(member: Color, result: "win" | "loss", evals: number[], best: number[]) {
  return gradeAnalysis({ startFen: INITIAL_FEN, startPly: 0, moves: MOVES, evals, second: [], best, members: [{ side: member, result, legend: null }] }).reviews[member]!;
}

function coachInput(member: Color, result: "win" | "loss", evals: number[], best: number[], judgements: number[]): CoachGameInput {
  return {
    startFen: INITIAL_FEN,
    startPly: 0,
    moves: MOVES,
    evals,
    best,
    judgements,
    lines: null,
    userColor: member,
    result,
    endMethod: "RESIGNATION",
    timeClass: "RAPID",
    opening: null,
    userRating: 1500,
    moments: [],
  };
}

const decisiveKey = (input: CoachGameInput) => buildGameCatalogue(input, { ply: 0, question: { kind: "typed", text: "Summarize the game" } }).claims.find((c) => /^game\.decisive\.\d+$/.test(c.key))?.key ?? null;

describe("round 11 (judge 9): the headline names the move that decided the game", () => {
  it("the win cmxpxj6it: White's 9.Qh3 lost ground, but 12…Qa4 decided the game (+5.6 after it): headline, template summary and the coach's decisive claim name 12…Qa4", () => {
    // 0.0 → after 9.Qh3 (ply 16) −2.2 (the member's worst move); Black better until 12…Qa4 (ply 23), then +5.6 to the end.
    const evals = evalsOf({ 0: 30, 17: -220, 24: 560 });
    const best = bestOf({ 16: "c1d2", 24: "e2f4" });
    const moverOf = (p: number) => moverAt(p, "w");
    assert.deepEqual(decidingMoment(evals, "w", "win", moverOf), { ply: 23, by: "opponent", turned: false });
    const r = review("w", "win", evals, best);
    assert.ok(r.moments.some((m) => m.ply === 16), "9.Qh3 is still a key moment");
    assert.equal(r.headline, "Opponent’s Qa4 decided it · move 12");
    assert.ok(r.summary.some((s) => /move 12\b/.test(s.t) && /Qa4/.test(s.t)), r.summary.map((s) => s.t).join(" | "));
    assert.ok(!r.summary.some((s) => /move 9\b/.test(s.t)), r.summary.map((s) => s.t).join(" | "));
    assert.equal(decisiveKey(coachInput("w", "win", evals, best, Array(MOVES.length).fill(0))), "game.decisive.23");
  });

  it("a loss whose biggest drop was recovered: the headline names the later move after which the game was lost, as the coach does", () => {
    // Black (the member): 7…Qb4 (ply 13) drops to +4.0 but White gives it back (0.0 at ply 15); 11…g6 (ply 21) to +2.5
    // and Black never gets back. Worst moment: ply 13; the move that decided the game: ply 21.
    const evals = evalsOf({ 0: 0, 14: 400, 15: 0, 22: 250, 26: 600 });
    const best = bestOf({});
    const moverOf = (p: number) => moverAt(p, "w");
    assert.deepEqual(decidingMoment(evals, "b", "loss", moverOf), { ply: 21, by: "member", turned: false });
    const r = review("b", "loss", evals, best);
    assert.match(r.headline ?? "", /· move 11$/);
    assert.ok(r.summary.some((s) => /The game turned on move 11\b/.test(s.t)), r.summary.map((s) => s.t).join(" | "));
    assert.equal(decisiveKey(coachInput("b", "loss", evals, best, Array(MOVES.length).fill(0))), "game.decisive.21");
  });

  it("no move decided it (a draw): the member's largest drop over 20 points, else none", () => {
    const moverOf = (p: number) => moverAt(p, "w");
    assert.deepEqual(decidingMoment(evalsOf({ 0: 0, 17: -300, 18: 0 }), "w", "draw", moverOf), { ply: 16, by: "member", turned: true });
    assert.equal(decidingMoment(evalsOf({ 0: 0 }), "w", "draw", moverOf), null);
  });
});
