// opening/grade.ts: drill → OPENING card (phase-08 plan D8-10, §8.8). FSRS through the package wrapper; exact
// intervals with a fuzz-off scheduler, production's fuzz checked for determinism (P5-FX-3).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { createScheduler, scheduleCard, newCardRow, type CardRow } from "../fsrs";
import { decodeOpeningItemKey, openingItemKey } from "../items";
import { localParts } from "../tz";
import {
  drillGrade,
  gradeOpeningDrill,
  isOpeningCardDue,
  OPENING_SOLUTION_MAX,
  openingCardSeed,
  openingSolution,
} from "./grade";
import { replaySans, STANDARD_START_FEN } from "./line";

const at = (s: string) => new Date(s);
const NO_FUZZ = createScheduler({ fuzz: false });
const KEY = openingItemKey(4217n);
const UTC = { timeZone: "UTC" };

describe("drillGrade (D8-10)", () => {
  it("clean → good; a mistake or a hint → hard; never again", () => {
    assert.equal(drillGrade({ mistakes: 0, hintsUsed: 0 }), "good");
    assert.equal(drillGrade({ mistakes: 1, hintsUsed: 0 }), "hard");
    assert.equal(drillGrade({ mistakes: 0, hintsUsed: 1 }), "hard");
    assert.equal(drillGrade({ mistakes: 7, hintsUsed: 3 }), "hard");
  });
});

describe("card seed", () => {
  it("itemKey = o_ + sqid(openingId), the start FEN, the line, the user colour, theme opening", () => {
    const ucis = replaySans(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6", "d4", "exd4"]).map((p) => p.uci);
    const seed = openingCardSeed({ openingId: 4217n, lineUcis: ucis, userColor: "w" });
    assert.deepEqual(seed, {
      itemKey: KEY,
      deck: "OPENING",
      kind: "OPENING_LINE",
      openingId: 4217n,
      fen: STANDARD_START_FEN,
      solution: "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4",
      orient: "w",
      theme: "opening",
    });
    assert.match(seed.itemKey, /^o_[A-Za-z0-9]+$/);
    assert.equal(decodeOpeningItemKey(seed.itemKey), 4217);
    assert.equal(openingCardSeed({ openingId: 4217, lineUcis: ucis, userColor: "b" }).itemKey, KEY, "number and bigint ids agree");
    assert.ok(seed.itemKey.length <= 40, "training_cards.itemKey is VARCHAR(40)");
  });

  it("solution fits VARCHAR(120): a longer line is cut to its first 20 plies", () => {
    const long = Array.from({ length: 30 }, (_, i) => (i % 2 ? "g8f6" : "g1f3"));
    const s = openingSolution(long);
    assert.equal(s.split(" ").length, 20);
    assert.ok(s.length <= OPENING_SOLUTION_MAX);
    const promos = Array.from({ length: 24 }, () => "a7a8q");
    assert.ok(openingSolution(promos).length <= OPENING_SOLUTION_MAX, "5-char promotions are cut further");
    assert.equal(openingSolution(["e2e4"]), "e2e4");
  });
});

describe("isOpeningCardDue", () => {
  const now = at("2026-11-19T10:00:00Z");
  it("due ≤ now and not suspended", () => {
    assert.equal(isOpeningCardDue({ due: at("2026-11-19T08:00:00Z") }, now), true);
    assert.equal(isOpeningCardDue({ due: now }, now), true);
    assert.equal(isOpeningCardDue({ due: at("2026-11-19T10:00:01Z") }, now), false);
    assert.equal(isOpeningCardDue({ due: at("2026-11-19T08:00:00Z"), suspendedUntil: at("2026-11-20T08:00:00Z") }, now), false);
    assert.equal(isOpeningCardDue({ due: at("2026-11-19T08:00:00Z"), suspendedUntil: at("2026-11-19T09:00:00Z") }, now), true);
  });
});

describe("gradeOpeningDrill", () => {
  const now = at("2026-11-19T10:00:00Z");

  it("no card → created and graded: Good 4 days, Hard 2 days, both at 08:00", () => {
    const good = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    assert.equal(good.created, true);
    assert.equal(good.rescheduled, true);
    assert.equal(good.grade, "good");
    assert.equal(good.scheduled!.scheduledDays, 4);
    assert.equal(good.due.toISOString(), "2026-11-23T08:00:00.000Z");
    assert.equal(good.scheduled!.card.state, "REVIEW");
    assert.equal(good.scheduled!.stateBefore, "NEW");
    const hard = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 1, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    assert.equal(hard.grade, "hard");
    assert.equal(hard.scheduled!.scheduledDays, 2);
    assert.equal(hard.due.toISOString(), "2026-11-21T08:00:00.000Z");
  });

  it("equals the P5 scheduler on a new card graded at now (LRN-3 = scheduler.repeat(newCard, now)[grade])", () => {
    const g = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC });
    const direct = scheduleCard({ ...newCardRow(now), fuzzKey: KEY }, "good", now, UTC);
    assert.deepEqual(g.scheduled, direct);
  });

  it("snaps to 08:00 local across the Europe/London DST change (25 Oct 2026)", () => {
    const fri = at("2026-10-23T18:00:00Z"); // Friday 19:00 BST
    const prefs = { timeZone: "Europe/London" };
    const hard = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 1 }, now: fri, prefs, sched: NO_FUZZ });
    assert.equal(hard.due.toISOString(), "2026-10-25T08:00:00.000Z", "Sunday 08:00 GMT, the day the clocks go back");
    const good = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now: fri, prefs, sched: NO_FUZZ });
    assert.equal(good.due.toISOString(), "2026-10-27T08:00:00.000Z", "Tuesday 08:00 GMT");
    // A review the day before the change lands on 08:00 BST (07:00Z): the snap follows the local clock.
    const thu = at("2026-10-21T18:00:00Z");
    const early = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 1 }, now: thu, prefs, sched: NO_FUZZ });
    assert.equal(early.due.toISOString(), "2026-10-23T07:00:00.000Z");
    for (const d of [hard.due, good.due, early.due]) {
      const p = localParts(d, "Europe/London");
      assert.equal(`${p.h}:${p.min}`, "8:0");
    }
  });

  it("snaps to the member's release hour in their zone (Kolkata 08:00 = 02:30Z; a 10:00 release)", () => {
    const g = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: { timeZone: "Asia/Kolkata" }, sched: NO_FUZZ });
    assert.equal(g.due.toISOString(), "2026-11-23T02:30:00.000Z");
    const ten = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: { timeZone: "UTC", releaseHour: 10 }, sched: NO_FUZZ });
    assert.equal(ten.due.toISOString(), "2026-11-23T10:00:00.000Z");
  });

  it("a due card is reviewed (not created) and moves further out", () => {
    const first = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    const card: CardRow = first.scheduled!.card;
    const later = new Date(card.due.getTime() + 60_000);
    const second = gradeOpeningDrill({ card, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now: later, prefs: UTC, sched: NO_FUZZ });
    assert.equal(second.created, false);
    assert.equal(second.rescheduled, true);
    assert.equal(second.scheduled!.card.reps, 2);
    assert.ok(second.scheduled!.scheduledDays > 4);
    assert.equal(localParts(second.due, "UTC").h, 8);
  });

  it("a card that is not due is practice: no reschedule, the attempt still logged without a grade", () => {
    const first = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    const card = first.scheduled!.card;
    const again = gradeOpeningDrill({ card, itemKey: KEY, outcome: { mistakes: 2, hintsUsed: 1 }, now: at("2026-11-20T10:00:00Z"), prefs: UTC, sched: NO_FUZZ });
    assert.equal(again.created, false);
    assert.equal(again.rescheduled, false);
    assert.equal(again.scheduled, null);
    assert.equal(again.due.getTime(), card.due.getTime(), "the card keeps its due");
    assert.deepEqual(again.attempt, {
      deck: "OPENING",
      kind: "OPENING_LINE",
      theme: "opening",
      solved: true,
      firstTry: false,
      hintsUsed: 1,
      wrongTries: 2,
      solutionShown: true,
      grade: null,
      suggestedGrade: "hard",
      scheduledDays: null,
    });
  });

  it("a suspended card past its due is practice until the suspension ends", () => {
    const first = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    const card = { ...first.scheduled!.card, suspendedUntil: at("2026-11-24T08:00:00Z") };
    const during = gradeOpeningDrill({ card, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now: at("2026-11-23T09:00:00Z"), prefs: UTC, sched: NO_FUZZ });
    assert.equal(during.rescheduled, false);
    const after = gradeOpeningDrill({ card, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now: at("2026-11-24T09:00:00Z"), prefs: UTC, sched: NO_FUZZ });
    assert.equal(after.rescheduled, true);
  });

  it("a graded attempt carries the grade, firstTry and scheduledDays", () => {
    const g = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC, sched: NO_FUZZ });
    assert.equal(g.attempt.grade, "good");
    assert.equal(g.attempt.suggestedGrade, "good");
    assert.equal(g.attempt.firstTry, true);
    assert.equal(g.attempt.solutionShown, false);
    assert.equal(g.attempt.scheduledDays, 4);
  });

  it("production fuzz is seeded by the card, not the review instant: the same drill gives the same due (P5-FX-3)", () => {
    const a = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now, prefs: UTC });
    const b = gradeOpeningDrill({ card: null, itemKey: KEY, outcome: { mistakes: 0, hintsUsed: 0 }, now: new Date(now.getTime() + 3_600_000), prefs: UTC });
    assert.equal(a.due.toISOString(), b.due.toISOString());
    assert.equal(localParts(a.due, "UTC").h, 8);
    assert.ok(a.scheduled!.scheduledDays >= 3 && a.scheduled!.scheduledDays <= 5, `fuzzed Good interval ${a.scheduled!.scheduledDays}`);
  });
});
