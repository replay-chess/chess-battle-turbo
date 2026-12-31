// lesson/machine.ts: every S7 transition, autoplay at 2000 / speed ms under fake timers, the drift target (§9.1) and
// the LRN-2 events (phase-08 plan S7, §8.7, §12.1 TRN/lesson/machine.test).
//
// Fixture: the Opera Game as the lesson "plies 19–33, checkpoints 25, 31, 33" (§12.1 build.test, §12.4). The moves are
// replayed from the committed FX PGN (`pgn/rules/checkmate-opera.pgn`); the prompts, hints and narration are the
// design board's (`V3LessonPlayer` NA/PR/HI), used here as test data only. The `alsoAccept` entry at ply 25 (Bxd7+) is
// a legal move picked for the test, not an authored acceptance.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Chess } from "chess.js";
import {
  autoplayDelayMs,
  checkpointPlies,
  createAutoplay,
  createLessonReducer,
  fenAt,
  initLessonState,
  lessonReducer,
  lessonView,
  nextBatch,
  resumePoint,
  SEQ_MAX,
  SEQ_RESERVE,
  type LessonAction,
  type LessonScript,
  type LessonState,
  type LessonStep,
} from "./machine";

const require = createRequire(import.meta.url);

function operaLesson(): LessonScript {
  const pgn = readFileSync(require.resolve("@repo/chess-fixtures/pgn/rules/checkmate-opera.pgn"), "utf8");
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  const NA: Record<number, string> = {
    19: "Morphy gives a knight for two pawns to open lines. Development beats material.",
    20: "Black takes. Now every White piece points at the black king.",
    21: "Check. The bishop will pin whatever blocks on d7.",
    22: "Black blocks with the knight. It is pinned to the king.",
    23: "Castling long brings the rook to the d-file in one move.",
    24: "Black guards d7 a second time.",
    25: "Correct, because the rook removes a defender: Rxd7, rook takes knight.",
    26: "Black takes back with the rook.",
    31: "Correct, because the queen sacrifice drags the knight away from d7: Qb8+!!",
    33: "Correct, because d8 is no longer guarded: Rd8 is mate.",
  };
  const PR: Record<number, [prompt: string, hint: string]> = {
    25: ["Your turn. Black has guarded d7 twice. What did Morphy play?", "Count the attackers and defenders of d7. Can you remove one?"],
    31: ["Your turn. Only one black piece guards d8. What did Morphy play?", "A check that the knight must answer. It is a sacrifice."],
    33: ["Your turn. Finish it the way Morphy did.", "The rook on d1 has a clear path."],
  };
  const steps: LessonStep[] = [];
  for (let ply = 19; ply <= 33; ply++) {
    const m = history[ply - 1]!;
    const pr = PR[ply];
    steps.push({
      ply,
      san: m.san,
      uci: `${m.from}${m.to}${m.promotion ?? ""}`,
      fen: m.after,
      narration: NA[ply] ?? null,
      checkpoint: pr
        ? { prompt: pr[0], hint: pr[1], correctText: NA[ply]!, badge: ply === 31 ? "brilliant" : "best", alsoAccept: ply === 25 ? ["b5d7"] : [] }
        : null,
    });
  }
  return {
    legend: { short: "Morphy" },
    legendColor: "w",
    startPly: 18,
    endPly: 33,
    startFen: history[17]!.after,
    steps,
    intro: "Morphy, playing White, has just seen Black push b5. Press play and watch how fast his pieces arrive.",
    outro: "Rd8 is mate. Development beat material: Morphy was down a queen and a knight.",
    contentVersion: 3,
  };
}

const L = operaLesson();
const T0 = 1_000_000;
const init = (over: Partial<Parameters<typeof initLessonState>[1]> = {}) => initLessonState(L, { runId: "run-1", now: T0, ...over });
const run = (s: LessonState, ...actions: LessonAction[]) => actions.reduce((acc, a) => lessonReducer(acc, a, L), s);
const ticks = (n: number): LessonAction[] => Array.from({ length: n }, () => ({ type: "TICK" }) as const);
/** Played from the start to the first checkpoint (pl 24, next ply 25 = 13.Rxd7). */
const atFirstGuess = () => run(init(), { type: "PLAY" }, ...ticks(7));

describe("fixture", () => {
  it("matches the §12.4 Opera Game positions and the 15 steps", () => {
    assert.equal(L.startFen, "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10");
    assert.equal(fenAt(L, 33), "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17");
    assert.equal(L.steps.length, 15);
    assert.deepEqual(checkpointPlies(L), [25, 31, 33]);
    assert.deepEqual([25, 31, 33].map((p) => L.steps.find((s) => s.ply === p)!.san), ["Rxd7", "Qb8+", "Rd8#"]);
  });

  it("agrees with WP-0's committed Opera Game fixture (FX/learn/opera-game.json)", () => {
    const fx = JSON.parse(readFileSync(require.resolve("@repo/chess-fixtures/learn/opera-game.json"), "utf8")) as {
      ucis: string[];
      fenAtPly18: string;
      finalFen: string;
      lesson: { startPly: number; endPly: number; steps: number; checkpoints: { ply: number; san: string; badge: string }[] };
    };
    assert.equal(L.startFen, fx.fenAtPly18);
    assert.equal(fenAt(L, L.endPly), fx.finalFen);
    assert.deepEqual([L.startPly, L.endPly, L.steps.length], [fx.lesson.startPly, fx.lesson.endPly, fx.lesson.steps]);
    assert.deepEqual(L.steps.map((s) => s.uci), fx.ucis.slice(L.startPly, L.endPly));
    assert.deepEqual(
      L.steps.filter((s) => s.checkpoint).map((s) => ({ ply: s.ply, san: s.san, badge: s.checkpoint!.badge })),
      fx.lesson.checkpoints,
    );
  });
});

describe("load (watch_paused)", () => {
  it("starts paused at startPly with the intro, Play Lesson, and a start event", () => {
    const s = init();
    assert.equal(s.pl, 18);
    assert.equal(s.phase, "watch");
    assert.equal(s.playing, false);
    const v = lessonView(s, L);
    assert.equal(v.text, L.intro);
    assert.equal(v.primary.label, "Play Lesson");
    assert.equal(v.fen, L.startFen);
    assert.equal(v.lastMove, null);
    assert.equal(v.movable, null);
    assert.equal(v.challenge.label, "Challenge 1 / 3");
    assert.equal(v.starsLine, "3 of 3 stars so far");
    assert.deepEqual(s.events, [{ type: "start", seq: 1, resume: false, contentVersion: 3 }]);
  });
});

describe("watch_playing", () => {
  it("Play then each Tick plays one ply with that ply's narration; Pause stops", () => {
    let s = run(init(), { type: "PLAY" });
    assert.equal(lessonView(s, L).primary.label, "Pause");
    s = run(s, { type: "TICK" });
    assert.equal(s.pl, 19);
    const v = lessonView(s, L);
    assert.equal(v.text, "Morphy gives a knight for two pawns to open lines. Development beats material.");
    assert.deepEqual(v.lastMove, ["c3", "b5"]);
    assert.equal(v.boardLabel, "Lesson board. After 10.Nxb5");
    assert.equal(v.announce, false, "narration is not announced while autoplaying");
    s = run(s, { type: "PAUSE" });
    assert.equal(s.playing, false);
    assert.equal(lessonView(s, L).primary.label, "Resume");
    assert.equal(lessonView(s, L).announce, true);
    assert.equal(run(s, { type: "TICK" }), s, "a paused board ignores ticks");
  });

  it("reaching a checkpoint ply stops in guess with the prompt; the board takes the legend's colour only", () => {
    const s = atFirstGuess();
    assert.equal(s.pl, 24);
    assert.equal(s.phase, "guess");
    assert.equal(s.playing, false);
    const v = lessonView(s, L);
    assert.equal(v.text, "Your turn. Black has guarded d7 twice. What did Morphy play?");
    assert.equal(v.movable, "w");
    assert.equal(v.primary.label, "Play Morphy's Move on the Board");
    assert.equal(v.showMeLabel, "Show Me Morphy's Move");
    assert.deepEqual(v.challenge.chips, ["current", "pending", "pending"]);
    assert.equal(v.challenge.aria, "Challenge 1 of 3");
    assert.equal(v.canNext, false);
    assert.equal(run(s, { type: "PLAY" }), s, "Play does nothing while guessing");
  });
});

describe("guess → wrong → answered", () => {
  it("a wrong move shows the hint line and red rings; unlimited retries; the correct one is after_wrong", () => {
    let s = run(atFirstGuess(), { type: "MOVE", uci: "b3b4" });
    assert.equal(s.phase, "wrong");
    let v = lessonView(s, L);
    assert.equal(v.text, "Not Morphy's move: Qb4. Count the attackers and defenders of d7. Can you remove one?");
    assert.deepEqual(v.rings, [
      { square: "b3", kind: "wrong" },
      { square: "b4", kind: "wrong" },
    ]);
    s = run(s, { type: "MOVE", uci: "g5f6" });
    assert.equal(s.phase, "wrong");
    assert.equal(s.wrongs, 2);
    s = run(s, { type: "MOVE", uci: "d1d7" });
    assert.equal(s.phase, "answered");
    assert.equal(s.pl, 25);
    assert.equal(s.playing, true, "autoplay resumes");
    assert.deepEqual(s.results, { 25: "after_wrong" });
    v = lessonView(s, L);
    assert.equal(v.text, "Correct, because the rook removes a defender: Rxd7, rook takes knight.");
    assert.deepEqual(v.badge, { square: "d7", quality: "best" });
    assert.equal(v.stars, 3, "after_wrong costs nothing");
    assert.deepEqual(v.challenge.chips, ["done", "pending", "pending"]);
    assert.deepEqual(s.events.slice(-2), [
      { type: "checkpoint", seq: s.seq - 1, ply: 25, result: "after_wrong" },
      { type: "position", seq: s.seq, ply: 25 },
    ]);
  });

  it("an illegal move, a move while watching and a move in an unknown format are ignored", () => {
    const g = atFirstGuess();
    assert.equal(run(g, { type: "MOVE", uci: "d1d8" }), g, "the rook cannot jump the knight on d7");
    assert.equal(run(g, { type: "MOVE", uci: "e8e7" }), g, "not the side to move");
    assert.equal(run(g, { type: "MOVE", uci: "zz" }), g);
    const w = init();
    assert.equal(run(w, { type: "MOVE", uci: "c3b5" }), w);
  });

  it("an alsoAccept move is accepted with the Also strong text and the legend's move is played", () => {
    const s = run(atFirstGuess(), { type: "MOVE", uci: "b5d7" });
    assert.equal(s.phase, "answered");
    assert.equal(s.pl, 25);
    assert.equal(lessonView(s, L).fen, fenAt(L, 25), "the board continues with Morphy's Rxd7");
    assert.deepEqual(s.results, { 25: "first_try" });
    assert.equal(lessonView(s, L).text, "Also strong. Morphy played Rxd7. Correct, because the rook removes a defender: Rxd7, rook takes knight.");
  });

  it("Hint once per checkpoint: a ring on the piece to move; a correct move after it is a hint result", () => {
    let s = run(atFirstGuess(), { type: "HINT" });
    assert.equal(s.hint, true);
    assert.deepEqual(lessonView(s, L).rings, [{ square: "d1", kind: "hint" }]);
    assert.equal(lessonView(s, L).canHint, false);
    assert.equal(run(s, { type: "HINT" }), s, "a second Hint on the same checkpoint does nothing");
    s = run(s, { type: "MOVE", uci: "b3b4" }, { type: "MOVE", uci: "d1d7" });
    assert.deepEqual(s.results, { 25: "hint" }, "hint wins over a wrong move");
    assert.equal(s.hints, 1);
    assert.equal(lessonView(s, L).starsLine, "2 of 3 stars so far");
    s = run(s, ...ticks(6));
    assert.equal(s.phase, "guess");
    assert.equal(s.pl, 30);
    assert.equal(s.hint, false, "the next checkpoint has its own hint");
    assert.equal(lessonView(s, L).canHint, true);
  });

  it("Show me plays the legend's move as shown, costs a star and resumes autoplay", () => {
    const s = run(atFirstGuess(), { type: "HINT" }, { type: "SHOW" });
    assert.equal(s.phase, "answered");
    assert.equal(s.pl, 25);
    assert.deepEqual(s.results, { 25: "shown" });
    assert.equal(s.shown, 1);
    assert.equal(s.hints, 0, "shown after a hint counts as shown only");
    assert.equal(s.playing, true);
    assert.equal(lessonView(s, L).stars, 2);
  });
});

describe("the whole lesson", () => {
  it("the design's run {25: first_try, 31: hint, 33: first_try} ends done with 2 stars and one complete", () => {
    let s = atFirstGuess();
    s = run(s, { type: "MOVE", uci: "d1d7" });
    s = run(s, ...ticks(6));
    assert.equal(s.phase, "guess");
    assert.equal(s.pl, 30);
    s = run(s, { type: "HINT" }, { type: "MOVE", uci: "b3b8" });
    assert.deepEqual(lessonView(s, L).badge, { square: "b8", quality: "brilliant" });
    s = run(s, { type: "TICK" }, { type: "TICK" });
    assert.equal(s.phase, "guess");
    assert.equal(s.pl, 32);
    s = run(s, { type: "MOVE", uci: "d1d8", at: T0 + 95_000 });
    assert.equal(s.phase, "done");
    assert.equal(s.pl, 33);
    assert.equal(s.playing, false);
    assert.deepEqual(s.results, { 25: "first_try", 31: "hint", 33: "first_try" });
    const v = lessonView(s, L);
    assert.equal(v.text, L.outro);
    assert.equal(v.doneLine, "Lesson finished · 2 of 3 stars");
    assert.equal(v.primary.label, "Finish Lesson");
    assert.deepEqual(v.badge, { square: "d8", quality: "best" });
    assert.equal(v.progress, 1);
    const complete = s.events.filter((e) => e.type === "complete");
    assert.deepEqual(complete, [{ type: "complete", seq: s.seq, hints: 1, shown: 0, firstTry: 2, durationMs: 95_000 }]);
    assert.deepEqual(
      s.events.filter((e) => e.type === "checkpoint").map((e) => e.type === "checkpoint" && [e.ply, e.result]),
      [
        [25, "first_try"],
        [31, "hint"],
        [33, "first_try"],
      ],
    );
    const seqs = s.events.map((e) => e.seq);
    assert.deepEqual(seqs, seqs.map((_, i) => i + 1), "seqs are 1..n in order");
  });

  it("a watch ply at endPly ends the lesson by Tick", () => {
    const short: LessonScript = { ...L, endPly: 30, steps: L.steps.filter((s) => s.ply <= 30) };
    let s = initLessonState(short, { runId: "r", now: T0 });
    s = [{ type: "PLAY" } as const, ...ticks(7)].reduce((acc, a) => lessonReducer(acc, a, short), s);
    s = lessonReducer(s, { type: "SHOW" }, short);
    s = [...ticks(5)].reduce((acc, a) => lessonReducer(acc, a, short), s);
    assert.equal(s.phase, "done");
    assert.equal(s.pl, 30);
    assert.equal(s.events.filter((e) => e.type === "complete").length, 1);
  });
});

describe("Prev and Next", () => {
  it("Prev never goes before startPly", () => {
    const s = init();
    assert.equal(run(s, { type: "PREV" }), s);
    const p = run(s, { type: "NEXT" }, { type: "PREV" }, { type: "PREV" }, { type: "PREV" });
    assert.equal(p.pl, 18);
    assert.equal(lessonView(p, L).canPrev, false);
  });

  it("Next skips one ply but never a guess", () => {
    let s = run(init(), ...Array.from({ length: 6 }, () => ({ type: "NEXT" }) as const));
    assert.equal(s.pl, 24);
    assert.equal(s.phase, "watch");
    s = run(s, { type: "NEXT" });
    assert.equal(s.phase, "guess", "Next stops at the checkpoint");
    assert.equal(s.pl, 24);
    assert.equal(run(s, { type: "NEXT" }), s, "Next in guess does nothing");
  });

  it("Next pauses a playing board", () => {
    const s = run(init(), { type: "PLAY" }, { type: "NEXT" });
    assert.equal(s.pl, 19);
    assert.equal(s.playing, false);
  });

  it("Prev from done clears done; finishing again keeps the first results and emits no second complete", () => {
    let s = run(atFirstGuess(), { type: "MOVE", uci: "d1d7" }, ...ticks(6), { type: "MOVE", uci: "b3b8" }, ...ticks(2), { type: "SHOW" });
    assert.equal(s.phase, "done");
    const completeSeq = s.seq;
    s = run(s, { type: "PREV" });
    assert.equal(s.phase, "watch");
    assert.equal(s.pl, 32);
    assert.equal(lessonView(s, L).doneLine, null);
    s = run(s, { type: "NEXT" });
    assert.equal(s.phase, "guess");
    s = run(s, { type: "MOVE", uci: "d1d8" });
    assert.equal(s.phase, "done");
    assert.deepEqual(s.results, { 25: "first_try", 31: "first_try", 33: "shown" }, "the first result of a checkpoint stands");
    assert.equal(s.events.filter((e) => e.type === "complete").length, 1);
    assert.equal(s.events.filter((e) => e.type === "checkpoint").length, 3);
    assert.ok(s.events.find((e) => e.type === "complete")!.seq <= completeSeq);
  });

  it("Prev out of a guess goes back one ply in watch", () => {
    const s = run(atFirstGuess(), { type: "HINT" }, { type: "PREV" });
    assert.equal(s.phase, "watch");
    assert.equal(s.pl, 23);
    assert.equal(s.hint, false);
  });
});

describe("resume", () => {
  it("a resume at a checkpoint starts in guess, with start {resume: true}", () => {
    const s = init({ resume: { ply: 24 } });
    assert.equal(s.pl, 24);
    assert.equal(s.phase, "guess");
    assert.deepEqual(s.events, [{ type: "start", seq: 1, resume: true, contentVersion: 3 }]);
  });

  it("fix-r3: a resume between challenges starts at the current challenge's prompt, named in the header", () => {
    const mid = init({ resume: { ply: 21 } });
    assert.equal(mid.pl, 24, "the start of challenge 1 (its prompt), never a few moves before or after");
    assert.equal(mid.phase, "guess");
    assert.equal(lessonView(mid, L).challenge.label, "Challenge 1 / 3");
    // Left mid-challenge 2 with the saved ply lagging (after 14…Qe6, ply 28): back at challenge 2's prompt.
    const second = init({ resume: { ply: 28 } });
    assert.equal(second.pl, 30);
    assert.equal(second.phase, "guess");
    assert.equal(lessonView(second, L).challenge.label, "Challenge 2 / 3");
    assert.deepEqual(lessonView(second, L).challenge.chips, ["done", "current", "pending"]);
  });

  it("fix-r3: the header names the challenge being worked on (watching toward it, guessing it, or its answer)", () => {
    const watch = init({ resume: { ply: 32 } });
    assert.equal(watch.pl, 32);
    assert.equal(lessonView(watch, L).challenge.label, "Challenge 3 / 3");
    const answered = { ...init({}), pl: 25, phase: "answered" as const };
    assert.equal(lessonView(answered, L).challenge.label, "Challenge 1 / 3");
    const between = { ...init({}), pl: 27, phase: "watch" as const };
    assert.equal(lessonView(between, L).challenge.label, "Challenge 2 / 3", "after challenge 1 was solved");
  });

  it("an out-of-range ply starts at startPly (still a resume)", () => {
    for (const ply of [null, 5, 33, 40, 21.5]) {
      const s = init({ resume: { ply } });
      assert.equal(s.pl, 18, String(ply));
      assert.equal(s.events[0]!.type === "start" && s.events[0]!.resume, true);
    }
  });

  it("resumePoint: an in-progress row, or an unfinished replay of a completed one, of the same contentVersion resumes", () => {
    assert.deepEqual(resumePoint({ status: "in_progress", lastPly: 24, contentVersion: 3 }, L), { ply: 24 });
    assert.deepEqual(resumePoint({ status: "IN_PROGRESS", lastPly: null, contentVersion: 3 }, L), { ply: null });
    assert.equal(resumePoint({ status: "in_progress", lastPly: 24, contentVersion: 2 }, L), undefined, "a content change resets the resume point");
    assert.equal(resumePoint({ status: "completed", lastPly: null, contentVersion: 3 }, L), undefined);
    assert.equal(resumePoint(null, L), undefined);
    // regression: lesson-replay-restarts (2026-12-04 staging, Learn minor 5): a member who had finished the lesson left a
    // replay mid-challenge and came back to the intro. `complete` clears lastPly; a later run's position sets it again.
    assert.deepEqual(resumePoint({ status: "COMPLETED", lastPly: 24, contentVersion: 3 }, L), { ply: 24 }, "an unfinished replay resumes");
    assert.equal(resumePoint({ status: "COMPLETED", lastPly: 24, contentVersion: 2 }, L), undefined, "a content change still resets it");
  });
});

describe("speed, story, restart", () => {
  it("cycles 1× → 1.5× → 2× → 1×; SET_SPEED sets it", () => {
    const s = init();
    assert.deepEqual([1, 2, 3].map((n) => run(s, ...Array.from({ length: n }, () => ({ type: "CYCLE_SPEED" }) as const)).speed), [1.5, 2, 1]);
    assert.equal(run(s, { type: "SET_SPEED", speed: 2 }).speed, 2);
  });

  it("the story toggles; Esc closes it", () => {
    const s = run(init(), { type: "TOGGLE_STORY" });
    assert.equal(s.story, true);
    assert.equal(run(s, { type: "TOGGLE_STORY" }).story, false);
    assert.equal(run(s, { type: "CLOSE_STORY" }).story, false);
  });

  it("Restart is a new run: seq 1, start {resume: false}, speed kept", () => {
    const s = run(atFirstGuess(), { type: "SHOW" }, { type: "SET_SPEED", speed: 1.5 }, { type: "RESTART", runId: "run-2", at: T0 + 5000 });
    assert.equal(s.runId, "run-2");
    assert.equal(s.pl, 18);
    assert.equal(s.speed, 1.5);
    assert.deepEqual(s.results, {});
    assert.deepEqual(s.events, [{ type: "start", seq: 1, resume: false, contentVersion: 3 }]);
    assert.equal(s.startedAt, T0 + 5000);
  });

  it("createLessonReducer binds the lesson", () => {
    const r = createLessonReducer(L);
    assert.equal(r(init(), { type: "NEXT" }).pl, 19);
  });
});

describe("events", () => {
  it("nextBatch returns the events after the last sent seq, superseded positions dropped, at most 20", () => {
    const s = run(init(), ...Array.from({ length: 5 }, () => ({ type: "NEXT" }) as const));
    assert.deepEqual(nextBatch(s, 0), [
      { type: "start", seq: 1, resume: false, contentVersion: 3 },
      { type: "position", seq: 6, ply: 23 },
    ]);
    assert.deepEqual(nextBatch(s, 6), []);
    const g = run(atFirstGuess(), { type: "MOVE", uci: "d1d7" });
    const batch = nextBatch(g, 1);
    assert.deepEqual(
      batch.map((e) => e.type),
      ["checkpoint", "position"],
    );
    assert.ok(nextBatch(run(init(), ...Array.from({ length: 40 }, (_, i) => ({ type: i % 2 ? "PREV" : "NEXT" }) as const)), 0, 20).length <= 20);
  });

  it("position events stop short of the wire's seq maximum so the checkpoints and complete always fit", () => {
    let s = init();
    for (let i = 0; i < 2 * SEQ_MAX; i++) s = run(s, { type: i % 2 ? "PREV" : "NEXT" });
    assert.ok(s.seq <= SEQ_MAX - SEQ_RESERVE);
    s = run(s, ...Array.from({ length: 7 }, () => ({ type: "NEXT" }) as const), { type: "SHOW" }, ...ticks(6), { type: "SHOW" }, ...ticks(2), { type: "SHOW" });
    assert.equal(s.phase, "done");
    assert.equal(s.events.filter((e) => e.type === "checkpoint").length, 3);
    assert.equal(s.events.filter((e) => e.type === "complete").length, 1);
    assert.ok(s.seq <= SEQ_MAX);
  });

  it("durationMs is 0 without a timestamp and capped at 4 h", () => {
    const done = (at?: number) => run(atFirstGuess(), { type: "SHOW" }, ...ticks(6), { type: "SHOW" }, ...ticks(2), { type: "SHOW", ...(at === undefined ? {} : { at }) });
    const dur = (s: LessonState) => s.events.find((e) => e.type === "complete")!;
    assert.equal((dur(done()) as { durationMs: number }).durationMs, 0);
    assert.equal((dur(done(T0 + 20 * 3_600_000)) as { durationMs: number }).durationMs, 14_400_000);
    assert.equal((dur(done(T0 - 5)) as { durationMs: number }).durationMs, 0);
  });
});

describe("autoplay (fake timers)", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 }));
  afterEach(() => mock.timers.reset());

  /** Advances the fake clock 1 ms at a time, so a timer scheduled inside a timer callback fires on time. */
  const advance = (ms: number) => {
    for (let i = 0; i < ms; i++) mock.timers.tick(1);
  };

  function harness(start: LessonState) {
    let state = start;
    const tickAt: number[] = [];
    const clock = createAutoplay(
      () => state,
      (a) => {
        if (a.type === "TICK") tickAt.push(a.at ?? Number.NaN);
        state = lessonReducer(state, a, L);
      },
    );
    const act = (a: LessonAction) => {
      state = lessonReducer(state, a, L);
      clock.sync();
    };
    clock.sync();
    return { get: () => state, act, tickAt, clock };
  }

  it("autoplayDelayMs is 2000 / speed while playing in watch/answered, else null", () => {
    assert.equal(autoplayDelayMs({ playing: true, phase: "watch", speed: 1 }), 2000);
    assert.equal(autoplayDelayMs({ playing: true, phase: "answered", speed: 2 }), 1000);
    assert.equal(autoplayDelayMs({ playing: true, phase: "watch", speed: 1.5 }), 2000 / 1.5);
    assert.equal(autoplayDelayMs({ playing: false, phase: "watch", speed: 1 }), null);
    assert.equal(autoplayDelayMs({ playing: true, phase: "guess", speed: 1 }), null);
  });

  it("plays one ply every 2000 ms at 1×, stops at the checkpoint and resumes 2000 ms after the answer", () => {
    const h = harness(init());
    h.act({ type: "PLAY" });
    advance(1999);
    assert.equal(h.get().pl, 18);
    advance(1);
    assert.equal(h.get().pl, 19);
    advance(2000 * 5);
    assert.equal(h.get().pl, 24);
    advance(2000);
    assert.equal(h.get().phase, "guess");
    assert.deepEqual(
      h.tickAt.map((t) => t - T0),
      [2000, 4000, 6000, 8000, 10000, 12000, 14000],
    );
    advance(60_000);
    assert.equal(h.get().pl, 24, "nothing plays while guessing");
    h.act({ type: "MOVE", uci: "d1d7" });
    assert.equal(h.get().phase, "answered");
    advance(1999);
    assert.equal(h.get().pl, 25);
    advance(1);
    assert.equal(h.get().pl, 26);
    h.clock.stop();
  });

  it("runs at 1000 ms at 2× and 1333 ms at 1.5×; a speed change re-anchors", () => {
    const h = harness(init({ speed: 2 }));
    h.act({ type: "PLAY" });
    advance(1000);
    assert.equal(h.get().pl, 19);
    advance(1000);
    assert.equal(h.get().pl, 20);
    h.act({ type: "SET_SPEED", speed: 1.5 });
    advance(1333);
    assert.equal(h.get().pl, 20);
    advance(1);
    assert.equal(h.get().pl, 21);
    h.clock.stop();
  });

  it("Pause cancels the pending ply; Play starts a fresh 2000 ms", () => {
    const h = harness(init());
    h.act({ type: "PLAY" });
    advance(1500);
    h.act({ type: "PAUSE" });
    advance(10_000);
    assert.equal(h.get().pl, 18);
    h.act({ type: "PLAY" });
    advance(1999);
    assert.equal(h.get().pl, 18);
    advance(1);
    assert.equal(h.get().pl, 19);
    h.clock.stop();
    advance(10_000);
    assert.equal(h.get().pl, 19, "stop() cancels");
  });

  it("drift stays ≤ 50 ms per step: a late timer shortens the next delay instead of accumulating (§9.1)", () => {
    let state = init();
    const delays: number[] = [];
    const tickAt: number[] = [];
    const clock = createAutoplay(
      () => state,
      (a) => {
        tickAt.push(a.at!);
        state = lessonReducer(state, a, L);
      },
      {
        // Every timer fires 30 ms after it was asked to (a busy main thread); the clock reads the real time.
        setTimeout: (fn, ms) => {
          delays.push(ms);
          return setTimeout(fn, ms + 30);
        },
      },
    );
    state = lessonReducer(state, { type: "PLAY" }, L);
    clock.sync();
    advance(2000 * 6 + 30);
    assert.equal(tickAt.length, 6, "six plies in 12 s even though every timer is late (no accumulated drift)");
    tickAt.forEach((t, i) => assert.ok(Math.abs(t - T0 - 2000 * (i + 1)) <= 50, `tick ${i + 1} at +${t - T0}`));
    assert.equal(delays[0], 2000);
    assert.ok(delays.slice(1).every((d) => d === 1970), `later delays absorb the lateness: ${delays.join(",")}`);
    clock.stop();
  });

  it("a timer a whole step late (background tab) re-anchors instead of catching up in a burst", () => {
    let state = run(init(), { type: "PLAY" });
    let late = 0;
    const delays: number[] = [];
    const clock = createAutoplay(
      () => state,
      (a) => (state = lessonReducer(state, a, L)),
      { now: () => Date.now() + late, setTimeout: (fn, ms) => (delays.push(ms), setTimeout(fn, ms)) },
    );
    clock.sync();
    late = 5000;
    advance(2000);
    assert.equal(state.pl, 19);
    assert.equal(delays[1], 2000, "the next ply is a full step after the late one");
    clock.stop();
  });
});

describe("2026-12-15 staging: a hint used on a checkpoint stays used until it resolves", () => {
  it("Previous and back to the same checkpoint keeps the hint: the move counts as a hint, not a first try", () => {
    let s = run(atFirstGuess(), { type: "HINT" }, { type: "PREV" });
    assert.equal(s.hint, false, "watching, no hint ring");
    s = run(s, { type: "NEXT" }, { type: "NEXT" });
    assert.equal(s.phase, "guess");
    assert.equal(s.pl, 24);
    assert.equal(s.hint, true, "the same checkpoint: its hint is still used");
    s = run(s, { type: "MOVE", uci: "d1d7" });
    assert.deepEqual(s.results, { 25: "hint" });
    assert.equal(lessonView(s, L).starsLine, "2 of 3 stars so far");
  });

  it("a resume restores the hints used before leaving (RESTORE_HINTS): challenge 2 resolves as a hint", () => {
    // Left at challenge 2 (prompt at ply 30) after using its hint; the server kept challenge 1's first try.
    let s: LessonState = { ...init({ resume: { ply: 28 } }), results: { 25: "first_try" }, firstTry: 1 };
    assert.equal(s.pl, 30);
    s = run(s, { type: "RESTORE_HINTS", plies: [31, 25, 99] });
    assert.equal(s.hint, true);
    assert.deepEqual(s.hinted, [31], "resolved and non-checkpoint plies are ignored");
    s = run(s, { type: "MOVE", uci: "b3b8" });
    assert.equal(s.results[31], "hint");
    assert.equal(s.hints, 1);
    assert.deepEqual(s.hinted, [], "resolved: nothing left to restore");
    const checkpoint = s.events.find((e) => e.type === "checkpoint");
    assert.deepEqual(checkpoint && { ply: checkpoint.ply, result: checkpoint.result }, { ply: 31, result: "hint" });
  });

  it("a fresh run has no hints to restore; Hint twice records one ply", () => {
    const s = run(atFirstGuess(), { type: "HINT" }, { type: "HINT" });
    assert.deepEqual(s.hinted, [25]);
    assert.deepEqual(run(atFirstGuess(), { type: "RESTORE_HINTS", plies: [] }), atFirstGuess());
  });
});
