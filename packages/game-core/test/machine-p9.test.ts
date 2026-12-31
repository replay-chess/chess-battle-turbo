// P9 additions to the server machine (phase-09 plan 8.2.6, 7.3, 8.8, 12.1): queue games wait for `notBefore`, a
// missing player ends the game `no_show` at the join deadline, the rated/casual header, provisional seats and stakes.
// Games without these inputs (every friend game, every game created before P9) keep P2's behaviour.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectState, restoreGame, type CreateGameInput } from "../src/machine/create";
import { reduce } from "../src/machine/reduce";
import { DEFAULT_MACHINE_CONFIG, type Effect } from "../src/machine/state";
import { deadlines, nextTimer } from "../src/machine/timers";
import { LEGEND_FEN, Live, T0, gameInput } from "./helpers";

const STARTS = T0 + 3_000; // queue:matched at T0, startsAt = T0 + MATCH_COUNTDOWN_MS
const DEADLINE = STARTS + 15_000; // phaseEndsAt = startsAt + ONLINE_JOIN_WINDOW_MS
const queue = (over: Partial<CreateGameInput> = {}): Partial<CreateGameInput> => ({
  mode: "ONLINE",
  rated: true,
  source: "queue",
  notBefore: STARTS,
  joinDeadline: DEADLINE,
  ...over,
});
const tracks = (effects: Effect[], event: string) => effects.filter((e) => e.type === "track" && e.event === event);

test("P9 T1: both join before notBefore → still waiting; the start timer begins the game at notBefore", () => {
  const g = new Live(queue());
  g.do({ type: "attach", side: "w", socketId: "w1" }, 400);
  assert.deepEqual(nextTimer(g.s), { at: DEADLINE, kind: "no_show" });
  g.do({ type: "attach", side: "b", socketId: "b1" }, 600);
  assert.equal(g.s.phase, "waiting", "T1 waits for notBefore");
  assert.deepEqual(g.lastNames(), ["presence:update"]);
  assert.deepEqual(g.last.effects.find((e) => e.type === "armTimer"), { type: "armTimer", at: STARTS, kind: "start" });
  g.do({ type: "timer", kind: "start" }, 1_000);
  assert.equal(g.s.phase, "waiting", "an early fire is a no-op");
  g.do({ type: "timer" }, STARTS - g.now);
  assert.equal(g.now, STARTS);
  assert.equal(g.s.phase, "first_move");
  assert.deepEqual(g.s.firstMove, { side: "w", deadlineAt: STARTS + 30_000 });
  assert.deepEqual(g.lastNames(), ["game:phase"]);
  assert.deepEqual(nextTimer(g.s), { at: STARTS + 30_000, kind: "first_move_deadline" });
  assert.ok(!deadlines(g.s).some((d) => d.kind === "no_show"), "no no-show once the game has started");
});

test("P9 T1: a legend queue game studies from notBefore; a join after notBefore starts at once", () => {
  const g = new Live(queue({ startFen: LEGEND_FEN, studySeconds: 30, startKind: "position" })).join();
  assert.equal(g.s.phase, "waiting");
  g.do({ type: "timer" }, STARTS - T0);
  assert.equal(g.s.phase, "study");
  assert.equal(g.s.study?.endsAt, STARTS + 30_000);

  const late = new Live(queue());
  late.do({ type: "attach", side: "w", socketId: "w1" }, 1_000);
  late.do({ type: "attach", side: "b", socketId: "b1" }, 5_000);
  assert.equal(late.now, T0 + 6_000);
  assert.equal(late.s.phase, "first_move", "after notBefore T1 is immediate");
});

test("P9 no_show: a player who never joins ends the game aborted at phaseEndsAt, unrated, with abortedBy no_show", () => {
  const g = new Live(queue());
  g.do({ type: "attach", side: "b", socketId: "b1" }, 2_000);
  g.do({ type: "timer" }, DEADLINE - g.now - 1);
  assert.equal(g.s.phase, "waiting");
  g.do({ type: "timer" }, 1);
  assert.equal(g.s.phase, "ended");
  assert.deepEqual(g.s.result, { winner: null, method: "aborted", ply: 0, endedAt: DEADLINE, abortedBy: "no_show" });
  assert.equal(g.s.abortedBy, "no_show");
  const ended = g.last.events.find((e) => e.room === "game" && e.event.name === "game:ended");
  assert.ok(ended && ended.event.name === "game:ended");
  assert.equal(ended.event.payload.abortedBy, "no_show");
  assert.equal(ended.event.payload.abortReason, "no_show");
  assert.equal(ended.event.payload.rated, true, "the game's rated flag is reported; abortPersist never rates it");
  const ab = g.last.effects.find((e) => e.type === "abortPersist");
  assert.deepEqual(ab, {
    type: "abortPersist",
    result: { winner: null, method: "aborted", ply: 0, endedAt: DEADLINE, abortedBy: "no_show" },
    abortedBy: "no_show",
    absent: ["w"],
  });
  assert.ok(!g.last.effects.some((e) => e.type === "finish"), "no stats, no ratings");
  assert.deepEqual(
    tracks(g.last.effects, "game_aborted").map((e) => e.type === "track" && [e.side, e.props.reason, e.props.by]),
    [
      ["w", "timeout", "self"],
      ["b", "timeout", "opponent"],
    ],
  );
  assert.equal(projectState(g.s, { role: "player", color: "b" }, g.now).result?.abortedBy, "no_show");
  assert.equal(nextTimer(g.s), null);
});

test("P9 no_show: nobody joined → both are absent; a player who joined and left before the start is absent too", () => {
  const nobody = new Live(queue());
  nobody.do({ type: "timer" }, DEADLINE - T0);
  const ab = nobody.last.effects.find((e) => e.type === "abortPersist");
  assert.deepEqual(ab && ab.type === "abortPersist" && ab.absent, ["w", "b"]);

  const left = new Live(queue());
  left.do({ type: "attach", side: "w", socketId: "w1" }, 500);
  left.do({ type: "attach", side: "b", socketId: "b1" }, 500);
  left.do({ type: "detach", side: "w", socketId: "w1" }, 500);
  assert.deepEqual(nextTimer(left.s), { at: DEADLINE, kind: "no_show" }, "one side gone: no start timer");
  left.do({ type: "timer" }, STARTS - left.now);
  assert.equal(left.s.phase, "waiting");
  left.do({ type: "timer" }, DEADLINE - left.now);
  const ab2 = left.last.effects.find((e) => e.type === "abortPersist");
  assert.deepEqual(ab2 && ab2.type === "abortPersist" && ab2.absent, ["w"]);
  assert.equal(left.s.result?.abortedBy, "no_show");
});

test("P9 no_show: a player who comes back before the deadline starts the game", () => {
  const g = new Live(queue());
  g.do({ type: "attach", side: "w", socketId: "w1" }, 500);
  g.do({ type: "timer" }, STARTS - g.now);
  assert.equal(g.s.phase, "waiting");
  g.do({ type: "attach", side: "b", socketId: "b2" }, 4_000);
  assert.equal(g.s.phase, "first_move");
  g.do({ type: "timer", kind: "no_show" }, DEADLINE - g.now);
  assert.equal(g.s.phase, "first_move", "the no-show check is gone once the game started");
});

test("P9: friend games without notBefore keep P2's T1 and arm no queue timers", () => {
  const g = new Live({ source: "challenge", rated: true });
  g.do({ type: "attach", side: "w", socketId: "w1" });
  assert.deepEqual(deadlines(g.s), []);
  g.do({ type: "attach", side: "b", socketId: "b1" }, 500);
  assert.equal(g.s.phase, "first_move");
  const p2 = new Live();
  p2.do({ type: "attach", side: "w", socketId: "w1" });
  assert.equal(p2.s.timer, null);
  assert.equal("notBefore" in p2.s || "joinDeadline" in p2.s || "source" in p2.s || "stakes" in p2.s, false);
});

test("P9: the projection says rated/casual for P9 games and keeps P2's header otherwise", () => {
  const rated = new Live(queue()).join();
  assert.equal(rated.view("w").header.right, "Blitz 5+3 · rated");
  assert.equal(rated.view().header.right, "Watching · Blitz 5+3");
  const casual = new Live({ mode: "FRIEND", rated: false, source: "challenge" }).join();
  assert.equal(casual.view("b").header.right, "Blitz 5+3 · casual");
  assert.equal(new Live({ mode: "FRIEND" }).join().view("w").header.right, "Friend game · 5+3");
  assert.equal(new Live({ mode: "ONLINE" }).join().view("w").header.right, "Blitz 5+3 · unrated");
});

test("P9: provisional seats and the viewer's stakes on a rated game; none on casual games or for spectators", () => {
  const stakes = { w: { win: 9, draw: 1, loss: -8 }, b: { win: 8, draw: -1, loss: -9 } };
  const seats = {
    w: { ref: "cuserwhite0000000000000001", name: "knightowl_88", avatarUrl: null, rating: 1184, provisional: true },
    b: { ref: "cuserblack0000000000000001", name: "martin_k", avatarUrl: null, rating: 1212, provisional: false },
  };
  const g = new Live(queue({ seats, stakes })).join();
  const w = g.view("w");
  assert.deepEqual(w.stakes, stakes.w);
  assert.deepEqual(g.view("b").stakes, stakes.b);
  assert.equal(w.players.w.provisional, true);
  assert.equal(w.players.b.provisional, false);
  assert.equal("stakes" in g.view(), false, "spectators get no stakes");
  const casual = new Live(queue({ rated: false, stakes: null })).join();
  assert.equal(casual.view("w").stakes, null);
  const p2 = new Live().join().view("w");
  assert.equal("stakes" in p2, false);
  assert.equal("provisional" in p2.players.w, false);
});

test("P9: a restored waiting queue game re-arms its timers from the input; the join deadline moves with the freeze", () => {
  const input = gameInput(queue());
  const restored = restoreGame(
    input,
    { moves: [], clocksMs: [], phase: "waiting", phaseEndsAt: null, clocks: { w: 300_000, b: 300_000, run: null }, savedAt: T0 + 1_000 },
    T0 + 2_000,
    DEFAULT_MACHINE_CONFIG.resumeMaxWaitMs,
  );
  assert.ok(restored.ok);
  let s = restored.state;
  assert.equal(s.notBefore, STARTS);
  assert.equal(s.joinDeadline, DEADLINE);
  assert.equal(nextTimer(s)?.kind, "resume", "frozen until both attach");
  let now = T0 + 2_000;
  s = reduce(s, { type: "attach", side: "w", socketId: "w1" }, now).state;
  now += 500;
  s = reduce(s, { type: "attach", side: "b", socketId: "b1" }, now).state;
  assert.equal(s.frozen, null, "both back: resumed");
  assert.equal(s.phase, "waiting", "still before notBefore");
  assert.equal(s.joinDeadline, DEADLINE + (now - (T0 + 1_000)), "the join window moved by the frozen time");
  assert.deepEqual(nextTimer(s), { at: STARTS, kind: "start" });
  s = reduce(s, { type: "timer" }, STARTS).state;
  assert.equal(s.phase, "first_move");
});

test("P9: reduce never mutates a queue game's input state", () => {
  const g = new Live(queue());
  const before = JSON.stringify(g.s);
  const snap = g.s;
  reduce(snap, { type: "attach", side: "w", socketId: "w1" }, T0 + 1);
  reduce(snap, { type: "timer" }, DEADLINE);
  assert.equal(JSON.stringify(snap), before);
});
