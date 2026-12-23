// fix-r14 item 2 (staging 0492a43f): a friend game the friend joined through the web (row IN_PROGRESS) but never
// connected to is cancelled `staleAt` (= the row's lastMoveAt + 30 min) while its session waits in memory: the stale
// sweep's rule, which the sweep itself never applied to a game the socket held.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectState } from "../src/machine/create";
import { deadlines, nextTimer } from "../src/machine/timers";
import { Live, T0 } from "./helpers";

const STALE = T0 + 30 * 60_000;

test("a joined friend game still waiting at staleAt is aborted by the stale rule; the creator's view carries the time", () => {
  const g = new Live({ mode: "FRIEND", staleAt: STALE });
  g.do({ type: "attach", side: "w", socketId: "w1" }, 1_000);
  assert.deepEqual(nextTimer(g.s), { at: STALE, kind: "stale" });
  assert.equal(projectState(g.s, { role: "player", color: "w" }, g.now).staleAt, STALE, "the creator sees when it is cancelled");
  assert.equal(projectState(g.s, { role: "spectator" }, g.now).staleAt, undefined, "spectators do not");
  g.do({ type: "timer", kind: "stale" }, STALE - g.now - 1);
  assert.equal(g.s.phase, "waiting", "not before staleAt");
  g.do({ type: "timer" }, 1);
  assert.equal(g.s.phase, "ended");
  assert.deepEqual(g.s.result, { winner: null, method: "aborted", ply: 0, endedAt: STALE, abortedBy: "stale" });
  assert.equal(projectState(g.s, { role: "player", color: "w" }, g.now).staleAt, undefined, "an ended game has no cancel time");
});

test("the friend connecting in time starts the game: no stale deadline any more", () => {
  const g = new Live({ mode: "FRIEND", staleAt: STALE });
  g.do({ type: "attach", side: "w", socketId: "w1" }, 1_000);
  g.do({ type: "attach", side: "b", socketId: "b1" }, 60_000);
  assert.notEqual(g.s.phase, "waiting");
  assert.ok(!deadlines(g.s).some((d) => d.kind === "stale"));
  g.do({ type: "timer", kind: "stale" }, STALE);
  assert.notEqual(g.s.phase, "ended", "a late stale fire never ends a started game");
});

test("a friend game without staleAt (nobody joined yet) keeps P2's waiting: no deadline", () => {
  const g = new Live({ mode: "FRIEND" });
  g.do({ type: "attach", side: "w", socketId: "w1" }, 1_000);
  assert.equal(nextTimer(g.s), null);
  assert.equal(projectState(g.s, { role: "player", color: "w" }, g.now).staleAt, undefined);
});

test("a joined friend game built from its row is armed at once (no input may ever reach it otherwise)", () => {
  const g = new Live({ mode: "FRIEND", staleAt: STALE });
  assert.deepEqual(g.s.timer, { at: STALE, kind: "stale" });
});
