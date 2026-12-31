// The opening deck's pure core (phase-08 plan §8.8, D8-10): what one finished drill writes. Fixtures are a card row
// and the Italian Game's line (pure inputs; the database path is test/api/learn/drill.contract.int.test.ts).
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openingItemKey } from "@repo/chess-training/items";
import type { CardRowDb } from "./dto.server";
import { openingSourceLabel } from "./dto.server";

// After the stub (a static import would be linked before the stub's resolve hook is registered).
const { drillReviewedAt, planDrillWrite } = await import("./opening-cards.server");

const NOW = new Date("2026-11-12T19:00:00.000Z");
const ITALIAN_UCI = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5", "c2c3", "g8f6", "d2d4", "e5d4"];
const drill = { plies: { san: [], uci: ITALIAN_UCI, fens: [] }, userColor: "w" as const };
const prefs = { timeZone: "Europe/Berlin", releaseHour: 8, dayStartHour: 4 };
const day = { key: "2026-11-12", timeZone: "Europe/Berlin", dayStartHour: 4, streak: { dayStreak: 3, dayStreakBest: 5, lastActiveDay: "2026-11-11" } };
const OPENING_ID = 4_211n;

function storedCard(o: { due: Date; reps: number; suspendedUntil?: Date | null }): CardRowDb {
  return {
    cardId: 77n,
    itemKey: openingItemKey(OPENING_ID),
    deck: "OPENING",
    kind: "OPENING_LINE",
    mistakeId: null,
    puzzleId: null,
    cardFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    cardSolution: ITALIAN_UCI.join(" "),
    cardOrient: "w",
    puzzleRating: null,
    theme: "opening",
    cardPhase: null,
    due: o.due,
    stability: 3.2,
    difficulty: 5.1,
    elapsedDays: 0,
    scheduledDays: 3,
    learningSteps: 0,
    reps: o.reps,
    lapses: 0,
    state: "REVIEW",
    lastReview: new Date(o.due.getTime() - 3 * 86_400_000),
    mastery: 1,
    suspendedUntil: o.suspendedUntil ?? null,
  } as CardRowDb;
}

const body = (o: { mistakes?: number; hintsUsed?: number } = {}) => ({
  clientAttemptId: "4f9a0e43-0d41-4e7e-9a49-2c8d6d1b1c2e",
  mistakes: o.mistakes ?? 0,
  hintsUsed: o.hintsUsed ?? 0,
  timeMs: 38_500,
});

describe("drillReviewedAt (P5's window: now − 7 d … now + 5 min)", () => {
  it("keeps a time inside the window, clamps the rest, and falls back to now for garbage", () => {
    assert.equal(drillReviewedAt("2026-11-12T18:00:00.000Z", NOW).toISOString(), "2026-11-12T18:00:00.000Z");
    assert.equal(drillReviewedAt("2026-11-01T00:00:00.000Z", NOW).toISOString(), "2026-11-05T19:00:00.000Z");
    assert.equal(drillReviewedAt("2026-11-13T19:00:00.000Z", NOW).toISOString(), "2026-11-12T19:05:00.000Z");
    assert.equal(drillReviewedAt("not a date", NOW).toISOString(), NOW.toISOString());
  });
});

describe("planDrillWrite", () => {
  it("no card + a clean run → create a GOOD card on the release hour; the attempt is a first try; the day and streak move", () => {
    const { write, grading, itemKey } = planDrillWrite({ card: null, openingId: OPENING_ID, drill, body: body(), reviewedAt: NOW, prefs, day });
    assert.equal(itemKey, openingItemKey(OPENING_ID));
    assert.equal(grading.grade, "good");
    assert.equal(grading.created, true);
    assert.equal(grading.rescheduled, true);
    assert.ok(write.create);
    assert.equal(write.update, null);
    assert.equal(write.cardId, null);
    assert.equal(write.create.solution, ITALIAN_UCI.join(" "));
    assert.equal(write.create.orient, "w");
    assert.equal(write.create.theme, "opening");
    assert.equal(write.create.card.reps, 1);
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(write.create.card.due);
    assert.equal(local, "08:00");
    assert.ok(write.create.card.due.getTime() > NOW.getTime() + 12 * 3_600_000);
    assert.equal(write.attempt.grade, "good");
    assert.equal(write.attempt.firstTry, true);
    assert.equal(write.attempt.solutionShown, false);
    assert.equal(write.attempt.timeMs, 38_500);
    assert.deepEqual(write.day.streak, { dayStreak: 4, dayStreakBest: 5, lastActiveDay: "2026-11-12" });
    assert.equal(write.day.activeMs, 38_500);
  });

  it("a due card + a hint → a HARD review of that card (reps guard), no create", () => {
    const card = storedCard({ due: new Date(NOW.getTime() - 3_600_000), reps: 2 });
    const { write, grading } = planDrillWrite({ card, openingId: OPENING_ID, drill, body: body({ hintsUsed: 1 }), reviewedAt: NOW, prefs, day });
    assert.equal(grading.grade, "hard");
    assert.equal(grading.created, false);
    assert.equal(grading.rescheduled, true);
    assert.equal(write.create, null);
    assert.ok(write.update);
    assert.equal(write.update.cardId, 77n);
    assert.equal(write.update.repsBefore, 2);
    assert.equal(write.update.card.reps, 3);
    assert.equal(write.attempt.grade, "hard");
    assert.equal(write.attempt.firstTry, false);
    assert.equal(write.attempt.solutionShown, true);
  });

  it("a card not due (or skipped for today) → practice: no card write, the attempt logged without a grade", () => {
    for (const card of [
      storedCard({ due: new Date(NOW.getTime() + 2 * 86_400_000), reps: 1 }),
      storedCard({ due: new Date(NOW.getTime() - 3_600_000), reps: 1, suspendedUntil: new Date(NOW.getTime() + 3_600_000) }),
    ]) {
      const { write, grading } = planDrillWrite({ card, openingId: OPENING_ID, drill, body: body({ mistakes: 1 }), reviewedAt: NOW, prefs, day });
      assert.equal(grading.rescheduled, false);
      assert.equal(write.create, null);
      assert.equal(write.update, null);
      assert.equal(write.cardId, 77n);
      assert.equal(write.attempt.grade, null);
      assert.equal(write.attempt.suggestedGrade, "hard");
      assert.equal(write.attempt.after, null);
      assert.equal(write.attempt.wrongTries, 1);
    }
  });

  it("a line longer than the column keeps at most its first 20 plies, ≤ 120 characters", () => {
    const long = Array.from({ length: 30 }, (_, i) => (i % 2 ? "g8f6" : "g1f3"));
    const { write } = planDrillWrite({ card: null, openingId: OPENING_ID, drill: { ...drill, plies: { ...drill.plies, uci: long } }, body: body(), reviewedAt: NOW, prefs, day });
    assert.ok(write.create);
    assert.ok(write.create.solution.length <= 120);
    assert.equal(write.create.solution.split(" ").length, 20);
  });
});

describe("openingSourceLabel", () => {
  it("names the line and its ECO code, cut to the 80-character label", () => {
    assert.equal(openingSourceLabel({ name: "Italian Game", eco: "C50" }), "Opening line · Italian Game · C50");
    const label = openingSourceLabel({ name: "Sicilian Defense: Najdorf Variation, English Attack, Anti-English with a very long tail", eco: "B90" });
    assert.ok(label.length <= 80);
    assert.ok(label.endsWith(" · B90"));
  });
});
