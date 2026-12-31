// The top board (phase-12 plan §8.12, §12.1 TopBoard row): the best-ranked player's game, the tie rules, ≤ 1 emit per
// second with a trailing emit, and the switch when the top game ends.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TopBoardView } from "@repo/contracts/http/tournaments";
import { TopBoard } from "../../src/tournaments/TopBoard";
import { FakeClock } from "./support";

function setup(ranks: Record<string, number | null>, scores: Record<string, number> = {}) {
  const clock = new FakeClock();
  const emits: { ref: string; at: number; moveNo: number; movedAt: number | null }[] = [];
  const moves = new Map<string, number>();
  const board = new TopBoard({
    clock,
    minIntervalMs: 1_000,
    rankOf: (ref) => ranks[ref] ?? null,
    scoreOf: (ref) => scores[ref] ?? 0,
    build: (gameRef) => ({ gameRef, moveNo: moves.get(gameRef) ?? 0 }) as unknown as TopBoardView,
    emit: (view, movedAt) => emits.push({ ref: view.gameRef, at: clock.now(), moveNo: view.moveNo, movedAt }),
  });
  return { clock, emits, board, moves };
}

describe("TopBoard", () => {
  test("the game of the best-ranked player wins; unknown ranks sort last", () => {
    const { board, clock } = setup({ a: 4, b: 7, c: 1, d: null, e: null, f: null });
    board.gameStarted({ ref: "g1", whiteRef: "a", blackRef: "b", startedAt: clock.now() });
    board.gameStarted({ ref: "g2", whiteRef: "d", blackRef: "c", startedAt: clock.now() + 1 });
    board.gameStarted({ ref: "g3", whiteRef: "e", blackRef: "f", startedAt: clock.now() - 1 });
    assert.equal(board.current, "g2");
  });

  test("ties: the higher combined score, then the earlier start", () => {
    const { board, clock } = setup({ a: 1, b: null, c: 1, d: null, e: 1, f: null }, { a: 10, b: 4, c: 10, d: 6, e: 10, f: 6 });
    board.gameStarted({ ref: "g1", whiteRef: "a", blackRef: "b", startedAt: clock.now() });
    board.gameStarted({ ref: "g2", whiteRef: "c", blackRef: "d", startedAt: clock.now() + 5 });
    board.gameStarted({ ref: "g3", whiteRef: "e", blackRef: "f", startedAt: clock.now() + 1 });
    assert.equal(board.choose(), "g3", "16 beats 14; the earlier of the two 16s");
  });

  test("≤ 1 emit per second, with a trailing emit carrying the final position", async () => {
    const { board, clock, emits, moves } = setup({ a: 1, b: 2 });
    board.gameStarted({ ref: "g1", whiteRef: "a", blackRef: "b", startedAt: clock.now() });
    assert.equal(emits.length, 1, "the choice is emitted at once");
    for (let ply = 1; ply <= 8; ply++) {
      await clock.advance(200);
      moves.set("g1", ply);
      board.moved("g1");
    }
    await clock.advance(1_000);
    const gaps = emits.slice(1).map((e, i) => e.at - emits[i]!.at);
    assert.ok(gaps.every((g) => g >= 1_000), `gaps ${gaps.join(",")}`);
    assert.equal(emits.at(-1)!.moveNo, 8, "the trailing emit has the last move");
    assert.ok(emits.slice(1).every((e) => e.movedAt !== null), "move emits carry the apply time (lag metric)");
    board.moved("other");
    await clock.advance(2_000);
    const before = emits.length;
    board.moved("g-not-top");
    assert.equal(emits.length, before, "moves of other games are ignored");
  });

  test("switches when the top game ends; nothing to emit with no live game", async () => {
    const { board, clock, emits } = setup({ a: 1, b: 2, c: 3, d: 4 });
    board.gameStarted({ ref: "g1", whiteRef: "a", blackRef: "b", startedAt: clock.now() });
    board.gameStarted({ ref: "g2", whiteRef: "c", blackRef: "d", startedAt: clock.now() });
    await clock.advance(1_500);
    board.gameEnded("g1");
    assert.equal(board.current, "g2");
    assert.equal(emits.at(-1)!.ref, "g2");
    board.gameEnded("g2");
    assert.equal(board.current, null);
    assert.equal(board.view(), null);
    assert.equal(board.liveCount, 0);
  });
});
