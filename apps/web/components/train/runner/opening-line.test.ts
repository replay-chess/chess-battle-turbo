// The runner's opening-line helpers (phase-08 plan §4 S15, §8.8): the dispatch test, P5's suggested-grade table for a
// line, the W1 attempt, the Again re-queue and the resume index. Item fixtures only (pure functions).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AttemptIn, type GradePreviews, type SessionPayload, type TrainItem } from "@repo/contracts/http/train";
import { isOpeningSession, itemsAfterGrade, lineAttempt, lineGradeNote, lineProgress, lineResumeIndex, suggestedLineGrade } from "./opening-line";

const previews = (days: number): GradePreviews => ({
  again: { label: "< 10 min", due: "2026-11-12T19:10:00.000Z", days: 0 },
  hard: { label: `${days} days`, due: "2026-11-15T07:00:00.000Z", days },
  good: { label: `${days + 2} days`, due: "2026-11-17T07:00:00.000Z", days: days + 2 },
  easy: { label: `${days + 6} days`, due: "2026-11-21T07:00:00.000Z", days: days + 6 },
});

function item(itemId: string, o: Partial<TrainItem> = {}): TrainItem {
  return {
    itemId,
    kind: "opening_line",
    pass: 1,
    cardRef: "o_abc",
    puzzleId: null,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    setup: [],
    lastMove: null,
    solution: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"],
    accept: [],
    orient: "w",
    theme: { key: "opening", label: "Opening" },
    rating: null,
    sourceLabel: "Opening line · Italian Game · C50",
    context: null,
    text: { hint: "Open games.", look: null, correct: "Line complete.", wrongGameMove: null, verified: false },
    preview: previews(3),
    previewAfterAgain: previews(1),
    cardReps: 2,
    mastery: 1,
    ...o,
  };
}

const NOW = new Date("2026-11-12T19:00:00.000Z");

describe("isOpeningSession", () => {
  it("an OPENINGS session, or a session whose every item is a line", () => {
    assert.equal(isOpeningSession({ kind: "openings", items: [] }), true);
    assert.equal(isOpeningSession({ kind: "practice", items: [item("i1"), item("i2")] }), true);
    assert.equal(isOpeningSession({ kind: "practice", items: [item("i1"), item("i2", { kind: "mistake" })] }), false);
    assert.equal(isOpeningSession({ kind: "bank", items: [] }), false);
  });
});

describe("the suggested grade (P5's table for a line)", () => {
  it("clean → good; a wrong move or a shown move → again", () => {
    assert.equal(suggestedLineGrade({ mistakes: 0, hintsUsed: 0 }), "good");
    assert.equal(suggestedLineGrade({ mistakes: 1, hintsUsed: 0 }), "again");
    assert.equal(suggestedLineGrade({ mistakes: 0, hintsUsed: 1 }), "again");
    assert.equal(lineGradeNote({ mistakes: 0, hintsUsed: 0 }), "Clean run. Good is suggested.");
    assert.equal(lineGradeNote({ mistakes: 2, hintsUsed: 1 }), "2 wrong moves and 1 shown move. Again is suggested.");
  });
});

describe("lineAttempt", () => {
  it("is a valid W1 attempt of the item, with the counts as flags and the hints capped at 2", () => {
    const a = lineAttempt(item("i2"), { mistakes: 1, hintsUsed: 4, timeMs: 30_000.4 }, "hard", "cm5t9s3ss0001slzpbankdrl1", NOW, "4f9a0e43-0d41-4e7e-9a49-2c8d6d1b1c2e");
    assert.ok(AttemptIn.safeParse(a).success, JSON.stringify(AttemptIn.safeParse(a).error?.issues));
    assert.equal(a.kind, "opening_line");
    assert.equal(a.itemId, "i2");
    assert.equal(a.cardRef, "o_abc");
    assert.equal(a.hintsUsed, 2);
    assert.equal(a.solutionShown, true);
    assert.equal(a.solved, false);
    assert.equal(a.firstTry, false);
    assert.deepEqual(a.wrongMovesUci, []);
    assert.equal(a.grade, "hard");
    assert.equal(a.suggestedGrade, "again");
    assert.equal(a.cardReps, 2);
    assert.equal(a.timeMs, 30_000);
    assert.equal(a.reviewedAt, NOW.toISOString());
  });

  it("a clean run is a first-try solve", () => {
    const a = lineAttempt(item("i1"), { mistakes: 0, hintsUsed: 0, timeMs: 12_000 }, "good", "cm5t9s3ss0001slzpbankdrl1", NOW, "4f9a0e43-0d41-4e7e-9a49-2c8d6d1b1c2f");
    assert.equal(a.firstTry, true);
    assert.equal(a.solved, true);
    assert.equal(a.suggestedGrade, "good");
  });
});

describe("itemsAfterGrade", () => {
  const list = [item("i1"), item("i2"), item("i3")];
  it("an Again on pass 1 queues the pass-2 copy with the after-Again intervals", () => {
    const r = itemsAfterGrade(list, 0, "again");
    assert.equal(r.requeued, true);
    assert.deepEqual(
      r.items.map((i) => i.itemId),
      ["i1", "i2", "i3", "i1b"],
    );
    const copy = r.items[3]!;
    assert.equal(copy.pass, 2);
    assert.deepEqual(copy.preview, previews(1));
    assert.equal(copy.previewAfterAgain, null);
  });
  it("Good, a pass-2 item or a practice item (no preview) queues nothing", () => {
    assert.equal(itemsAfterGrade(list, 0, "good").requeued, false);
    assert.equal(itemsAfterGrade([item("i1b", { pass: 2 })], 0, "again").requeued, false);
    assert.equal(itemsAfterGrade([item("i1", { preview: null })], 0, "again").requeued, false);
  });
});

describe("lineResumeIndex and lineProgress", () => {
  it("resumes past the items this device graded but has not flushed yet", () => {
    const payload: Pick<SessionPayload, "items" | "resumeIndex" | "ref"> = { ref: "s1", resumeIndex: 1, items: [item("i1"), item("i2"), item("i3")] };
    assert.equal(lineResumeIndex(payload, []), 1);
    assert.equal(lineResumeIndex(payload, [{ sessionRef: "s1", itemId: "i2" }]), 2);
    assert.equal(lineResumeIndex(payload, [{ sessionRef: "other", itemId: "i2" }]), 1);
  });
  it("says which line of how many", () => {
    assert.equal(lineProgress(0, 3, false), "Line 1 of 3");
    assert.equal(lineProgress(3, 3, true), "Line 3 of 3");
  });
});
