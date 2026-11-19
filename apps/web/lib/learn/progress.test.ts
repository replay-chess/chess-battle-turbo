// The pure core of LRN-2 (phase-08 plan §12.1 `progress.test.ts`, §8.7): applyLessonEvents() over the Opera Game
// lesson's facts (plies 19–33, checkpoints 25, 31, 33: the J7 build of content/lessons/morphy-opera-game.json), the
// event validation, the plan's lesson-step bit and the `from` of the Referer. The transaction is covered on Postgres in
// test/api/learn/lessons.contract.int.test.ts.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LessonEvent } from "@repo/contracts/http/learn";
import type { ApplyResult, ProgressState } from "./progress.server";

// After the stub (static imports are linked before any module body runs, so the server-only module loads dynamically).
const { applyLessonEvents, emptyProgress, isMilestoneRun, lessonEventIssues, lessonFromOf, lessonSlugOfHref, lessonStepBit, runStars } = await import("./progress.server");

const OPERA = { startPly: 18, endPly: 33, checkpointPlies: [25, 31, 33], contentVersion: 1 };
const NOW = new Date("2026-11-18T10:00:00.000Z");
const RUN_A = "3d6f0c8e-6a51-4c3b-9a7e-0a1b2c3d4e5f";
const RUN_B = "8b1e2f3a-4c5d-4e6f-8a9b-0c1d2e3f4a5b";

const start = (seq: number, o: { resume?: boolean; contentVersion?: number } = {}): LessonEvent => ({
  type: "start",
  seq,
  resume: o.resume ?? false,
  contentVersion: o.contentVersion ?? 1,
});
const cp = (seq: number, ply: number, result: "first_try" | "after_wrong" | "hint" | "shown"): LessonEvent => ({ type: "checkpoint", seq, ply, result });
const pos = (seq: number, ply: number): LessonEvent => ({ type: "position", seq, ply });
const complete = (seq: number, c: { hints?: number; shown?: number; firstTry?: number } = {}): LessonEvent => ({
  type: "complete",
  seq,
  hints: c.hints ?? 0,
  shown: c.shown ?? 0,
  firstTry: c.firstTry ?? 0,
  durationMs: 61_000,
});

function ok(r: ApplyResult): Extract<ApplyResult, { kind: "ok" }> {
  assert.equal(r.kind, "ok");
  return r as Extract<ApplyResult, { kind: "ok" }>;
}

/** The board's run: 13.Rxd7 first try, 16.Qb8+ after a hint, 17.Rd8# first try → 2 stars. */
const DESIGN_RUN: LessonEvent[] = [
  start(1),
  pos(2, 19),
  pos(3, 24),
  cp(4, 25, "first_try"),
  pos(5, 30),
  cp(6, 31, "hint"),
  cp(7, 33, "first_try"),
  complete(8, { hints: 1, firstTry: 2 }),
];

describe("applyLessonEvents", () => {
  it("applies the design run: 2 stars, completed, the answers kept, the resume point cleared", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    assert.equal(r.row.status, "COMPLETED");
    assert.equal(r.row.lastStars, 2);
    assert.equal(r.row.bestStars, 2);
    assert.equal(r.row.attempts, 1);
    assert.deepEqual(r.row.checkpoints, { "25": "first_try", "31": "hint", "33": "first_try" });
    assert.equal(r.row.lastPly, null);
    assert.equal(r.row.lastSeq, 8);
    assert.equal(r.row.runCompletedAt?.getTime(), NOW.getTime());
    assert.equal(r.row.completedAt?.getTime(), NOW.getTime());
    assert.equal(r.completed, true);
    assert.equal(r.firstEver, true);
    assert.equal(r.touchDay, true);
    assert.deepEqual(r.started, { resume: false, attemptNo: 1 });
    assert.deepEqual(r.completion, { stars: 2, hints: 1, shown: 0, firstTry: 2, durationMs: 61_000 });
    assert.equal(runStars(r.row, RUN_A), 2);
    assert.equal(runStars(r.row, RUN_B), null);
  });

  it("ignores a duplicate seq: the same batch twice is a no-op the second time", () => {
    const first = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    const again = ok(applyLessonEvents(first.row, RUN_A, DESIGN_RUN, OPERA, new Date(NOW.getTime() + 60_000)));
    assert.equal(again.changed, false);
    assert.equal(again.completed, false);
    assert.equal(again.touchDay, false);
    assert.equal(again.started, null);
    assert.deepEqual(again.checkpoints, []);
    assert.deepEqual(again.row, first.row);
  });

  it("ignores a repeated seq inside one batch and applies events in seq order whatever their order on the wire", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [pos(3, 24), start(1), pos(2, 20), pos(3, 22)], OPERA, NOW));
    assert.equal(r.row.lastPly, 24);
    assert.equal(r.row.lastSeq, 3);
    assert.equal(r.row.status, "IN_PROGRESS");
  });

  it("a new run resets the answers, restarts the sequence and counts an attempt", () => {
    const first = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    const r = ok(applyLessonEvents(first.row, RUN_B, [start(1), pos(2, 19)], OPERA, NOW));
    assert.equal(r.row.runId, RUN_B);
    assert.deepEqual(r.row.checkpoints, {});
    assert.equal(r.row.runCompletedAt, null);
    assert.equal(r.row.attempts, 2);
    assert.equal(r.row.lastSeq, 2);
    assert.equal(r.row.status, "COMPLETED", "a completed lesson stays completed while it is replayed");
    assert.equal(r.row.lastPly, 19);
    assert.deepEqual(r.started, { resume: false, attemptNo: 2 });
  });

  it("a new run after a finished one applies its events from seq 1 (lastSeq resets on a run change)", () => {
    const first = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    const replay = [start(1), cp(2, 25, "first_try"), cp(3, 31, "first_try"), cp(4, 33, "first_try"), complete(5, { firstTry: 3 })];
    const r = ok(applyLessonEvents(first.row, RUN_B, replay, OPERA, NOW));
    assert.equal(r.completed, true);
    assert.equal(r.row.lastStars, 3);
    assert.equal(r.row.bestStars, 3);
    assert.equal(r.firstEver, false);
    assert.deepEqual(r.row.checkpoints, { "25": "first_try", "31": "first_try", "33": "first_try" });
  });

  it("bestStars keeps the best run: a 1-star replay after a 3-star run leaves Best at 3", () => {
    const three = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), cp(2, 25, "first_try"), cp(3, 31, "first_try"), cp(4, 33, "first_try"), complete(5)], OPERA, NOW));
    const one = ok(applyLessonEvents(three.row, RUN_B, [start(1), cp(2, 25, "shown"), cp(3, 31, "hint"), cp(4, 33, "shown"), complete(5)], OPERA, NOW));
    assert.equal(one.row.lastStars, 1);
    assert.equal(one.row.bestStars, 3);
    assert.equal(one.completion?.stars, 1);
  });

  it("a resume (resume: true) does not count an attempt and keeps the previous run's answers up to the resume point", () => {
    const half = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 24), cp(3, 25, "hint"), pos(4, 28)], OPERA, NOW));
    assert.equal(half.row.attempts, 1);
    const resumed = ok(applyLessonEvents(half.row, RUN_B, [start(1, { resume: true }), pos(2, 29)], OPERA, NOW));
    assert.equal(resumed.row.attempts, 1);
    assert.deepEqual(resumed.row.checkpoints, { "25": "hint" });
    assert.deepEqual(resumed.started, { resume: true, attemptNo: 1 });
    const done = ok(applyLessonEvents(resumed.row, RUN_B, [cp(3, 31, "first_try"), cp(4, 33, "first_try"), complete(5, { firstTry: 2 })], OPERA, NOW));
    assert.equal(done.row.lastStars, 2, "the hint of the earlier run still costs its star");
    assert.deepEqual(done.completion, { stars: 2, hints: 1, shown: 0, firstTry: 2, durationMs: 61_000 });
  });

  it("a resume after a content change keeps nothing", () => {
    const half = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 24), cp(3, 25, "hint"), pos(4, 28)], OPERA, NOW));
    const v2 = { ...OPERA, contentVersion: 2 };
    const resumed = ok(applyLessonEvents(half.row, RUN_B, [start(1, { resume: true, contentVersion: 2 })], v2, NOW));
    assert.deepEqual(resumed.row.checkpoints, {});
    assert.equal(resumed.row.contentVersion, 2);
  });

  it("ignores a stale run's late events (a beacon of the run before)", () => {
    const a = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 22)], OPERA, NOW));
    const b = ok(applyLessonEvents(a.row, RUN_B, [start(1), pos(2, 19)], OPERA, NOW));
    const late = ok(applyLessonEvents(b.row, RUN_A, [pos(3, 30), cp(4, 25, "first_try"), complete(5)], OPERA, NOW));
    assert.equal(late.changed, false);
    assert.equal(late.completed, false);
    assert.equal(late.row.runId, RUN_B);
    assert.equal(late.row.lastPly, 19);
  });

  it("complete twice in one run applies once", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [...DESIGN_RUN, complete(9, { shown: 3 })], OPERA, NOW));
    assert.equal(r.row.lastStars, 2);
    assert.equal(r.row.lastSeq, 9);
    const later = ok(applyLessonEvents(r.row, RUN_A, [complete(10, { shown: 3 })], OPERA, NOW));
    assert.equal(later.completed, false);
    assert.equal(later.row.lastStars, 2);
  });

  it("a content mismatch on start is a conflict with the lesson's version", () => {
    const r = applyLessonEvents(emptyProgress(), RUN_A, [start(1, { contentVersion: 2 }), pos(2, 20)], OPERA, NOW);
    assert.deepEqual(r, { kind: "conflict", contentVersion: 1 });
  });

  it("a replayed start of a stale version is skipped as a duplicate, not a conflict", () => {
    const a = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 20)], OPERA, NOW));
    const r = applyLessonEvents(a.row, RUN_A, [start(1, { contentVersion: 2 })], OPERA, NOW);
    assert.equal(r.kind, "ok");
  });

  it("missing checkpoint entries: the client's counts are clamped to the lesson's three checkpoints", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), cp(2, 31, "hint"), complete(3, { hints: 9, shown: 9, firstTry: 9 })], OPERA, NOW));
    assert.deepEqual(r.completion, { stars: 1, hints: 3, shown: 0, firstTry: 0, durationMs: 61_000 });
    const s = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), complete(2, { hints: 0, shown: 1, firstTry: 2 })], OPERA, NOW));
    assert.equal(s.completion?.stars, 2);
  });

  it("the first result of a checkpoint in a run stands", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), cp(2, 25, "after_wrong"), cp(3, 25, "first_try")], OPERA, NOW));
    assert.deepEqual(r.row.checkpoints, { "25": "after_wrong" });
    assert.deepEqual(r.checkpoints, [{ ply: 25, result: "after_wrong" }]);
  });

  it("firstEver is set only when the row had never been completed", () => {
    const first = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    assert.equal(first.firstEver, true);
    const second = ok(applyLessonEvents(first.row, RUN_B, DESIGN_RUN, OPERA, NOW));
    assert.equal(second.completed, true);
    assert.equal(second.firstEver, false);
  });

  it("position-only batches move the resume point without touching the training day", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 19), pos(3, 20)], OPERA, NOW));
    assert.equal(r.touchDay, false);
    assert.equal(r.row.lastPly, 20);
  });

  it("an event before any start of a fresh row is ignored (no run to attach it to)", () => {
    const r = ok(applyLessonEvents(emptyProgress(), RUN_A, [pos(2, 20)], OPERA, NOW));
    assert.equal(r.changed, false);
    const s: ProgressState = r.row;
    assert.equal(s.runId, null);
  });
});

describe("lessonEventIssues", () => {
  it("accepts the lesson's checkpoint plies and positions within [startPly, endPly]", () => {
    assert.deepEqual(lessonEventIssues(DESIGN_RUN, OPERA), []);
    assert.deepEqual(lessonEventIssues([pos(1, 18), pos(2, 33)], OPERA), []);
  });

  it("rejects a checkpoint ply that is not a checkpoint and a position outside the lesson", () => {
    const issues = lessonEventIssues([cp(1, 24, "first_try"), pos(2, 17), pos(3, 34)], OPERA);
    assert.deepEqual(
      issues.map((i) => i.path),
      ["events.0.ply", "events.1.ply", "events.2.ply"],
    );
  });
});

describe("lessonStepBit", () => {
  const plan = (steps: { kind: string; href: string }[]) => ({
    v: 1,
    createdAt: NOW.toISOString(),
    basis: "bank",
    focusTheme: "fork",
    steps: steps.map((s) => ({ ...s, title: "t", subtitle: "s", estMin: 4 })),
  });

  it("is the bit of the plan's lesson step for this slug", () => {
    const p = plan([
      { kind: "bank", href: "/train/bank/session" },
      { kind: "puzzles", href: "/train/puzzles?theme=fork" },
      { kind: "lesson", href: "/learn/lessons/morphy-opera-game?from=plan" },
    ]);
    assert.equal(lessonStepBit(p, "morphy-opera-game"), 4);
  });

  it("is 0 when the lesson step is another lesson, when there is no lesson step, and for no plan", () => {
    const p = plan([
      { kind: "puzzles", href: "/train/puzzles?theme=fork" },
      { kind: "lesson", href: "/learn/lessons/anderssen-immortal-game?from=plan" },
    ]);
    assert.equal(lessonStepBit(p, "morphy-opera-game"), 0);
    assert.equal(lessonStepBit(plan([{ kind: "puzzles", href: "/train/puzzles" }]), "morphy-opera-game"), 0);
    assert.equal(lessonStepBit(null, "morphy-opera-game"), 0);
    assert.equal(lessonStepBit({ v: 2 }, "morphy-opera-game"), 0);
  });

  it("matches the slug exactly, not a prefix", () => {
    const p = plan([{ kind: "lesson", href: "/learn/lessons/morphy-opera-game-2?from=plan" }]);
    assert.equal(lessonStepBit(p, "morphy-opera-game"), 0);
    assert.equal(lessonSlugOfHref("/learn/lessons/morphy-opera-game"), "morphy-opera-game");
    assert.equal(lessonSlugOfHref("/learn/lessons/morphy-opera-game/complete?run=x"), "morphy-opera-game");
    assert.equal(lessonSlugOfHref("/learn/legends"), null);
  });
});

describe("lessonFromOf", () => {
  const origin = "http://localhost:3805";
  it("reads ?from= of the player page on the same origin", () => {
    assert.equal(lessonFromOf(`${origin}/learn/lessons/morphy-opera-game?from=summary`, origin), "summary");
    assert.equal(lessonFromOf(`${origin}/learn/lessons/morphy-opera-game?from=legend`, origin), "legend");
  });
  it("is null without a Referer, from another origin or page, or for an unknown entry", () => {
    assert.equal(lessonFromOf(null, origin), null);
    assert.equal(lessonFromOf("https://evil.example/learn/lessons/x?from=plan", origin), null);
    assert.equal(lessonFromOf(`${origin}/train?from=plan`, origin), null);
    assert.equal(lessonFromOf(`${origin}/learn/lessons/morphy-opera-game?from=nowhere`, origin), null);
    assert.equal(lessonFromOf("not a url", origin), null);
  });
});

describe("isMilestoneRun (S8 'first legend lesson finished', derived)", () => {
  it("only for the run that completed the lesson first, and only when no other lesson is completed", () => {
    const first = ok(applyLessonEvents(emptyProgress(), RUN_A, DESIGN_RUN, OPERA, NOW));
    assert.equal(isMilestoneRun(first.row, RUN_A, 0), true);
    assert.equal(isMilestoneRun(first.row, RUN_A, 1), false, "another lesson was completed before");
    assert.equal(isMilestoneRun(first.row, RUN_B, 0), false);
    const replay = ok(applyLessonEvents(first.row, RUN_B, DESIGN_RUN, OPERA, new Date(NOW.getTime() + 60_000)));
    assert.equal(isMilestoneRun(replay.row, RUN_B, 0), false, "a replay is not the first completion");
    const half = ok(applyLessonEvents(emptyProgress(), RUN_A, [start(1), pos(2, 20)], OPERA, NOW));
    assert.equal(isMilestoneRun(half.row, RUN_A, 0), false);
  });
});
