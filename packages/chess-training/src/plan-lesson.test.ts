// Plan step 3, the legend lesson (phase-08 plan §4 S13 L2): appended after the puzzles when the server resolved a
// lesson, omitted otherwise (P5's two-step plan, "0 of 2"); the step fits DailyPlanV1 (80-character lines, ≤ 3 steps,
// estMin 1–60) and its href carries the slug LRN-2's `lessonStepBit` matches.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { DailyPlanV1 } from "../../db/src/json/training";
import { buildDailyPlan, lessonStep, planCta, planMinutes, type PlanInputs, type PlanLesson } from "./plan";

const NOW = new Date("2026-11-12T09:00:00Z");
const base: PlanInputs = {
  now: NOW,
  timeZone: "UTC",
  dueShown: 2,
  bankQueue: [
    { key: "m_a", game: "g1", playedAt: new Date("2026-11-11T18:00:00Z"), opponent: "tal_fan_77" },
    { key: "m_b", game: "g1", playedAt: new Date("2026-11-11T18:00:00Z"), opponent: "tal_fan_77" },
  ],
  bankTotal: 5,
  lastGame: null,
  themes: [{ key: "fork", attempts: 14, ewma: 0.62, bankCount: 6 }],
  puzzleRating: 1500,
};
const OPERA: PlanLesson = {
  slug: "morphy-opera-game",
  title: "Morphy’s Opera Game",
  idea: "Development beats material",
  minutes: 4,
  href: "/learn/lessons/morphy-opera-game?from=plan",
};

describe("lesson step (S13 L2)", () => {
  it("is step 3 after the bank and the puzzles, worded as the board", () => {
    const plan = buildDailyPlan({ ...base, lesson: OPERA });
    assert.deepEqual(
      plan.steps.map((s) => s.kind),
      ["bank", "puzzles", "lesson"],
    );
    assert.deepEqual(plan.steps[2], {
      kind: "lesson",
      title: "Legend lesson: Morphy’s Opera Game",
      subtitle: "Development beats material · ~4 min",
      estMin: 4,
      href: "/learn/lessons/morphy-opera-game?from=plan",
    });
    assert.ok(DailyPlanV1.safeParse(plan).success, "the frozen plan validates");
  });

  it("is omitted when the server resolved none (P5's plan: two steps)", () => {
    for (const lesson of [null, undefined]) {
      const plan = buildDailyPlan({ ...base, lesson });
      assert.deepEqual(
        plan.steps.map((s) => s.kind),
        ["bank", "puzzles"],
      );
    }
  });

  it("counts in the planned minutes and the CTA", () => {
    const plan = buildDailyPlan({ ...base, lesson: OPERA });
    const without = buildDailyPlan(base);
    assert.equal(planMinutes(plan), planMinutes(without) + 4);
    assert.equal(planCta(plan, 0b011).label, "Continue Today's Plan · ~4 min");
    assert.equal(planCta(plan, 0b111).kind, "keep_going");
  });

  it("follows an empty bank's review step too", () => {
    const plan = buildDailyPlan({ ...base, bankQueue: [], bankTotal: 0, dueShown: 0, lesson: OPERA });
    assert.deepEqual(
      plan.steps.map((s) => s.kind),
      ["import", "puzzles", "lesson"],
    );
    assert.ok(DailyPlanV1.safeParse(plan).success);
  });

  it("cuts a long idea to fit the 80-character subtitle and keeps the minutes", () => {
    const idea = "A very long idea that an author wrote for the lesson card and that runs well past the limit of the line";
    const step = lessonStep({ ...OPERA, idea, minutes: 0.4 });
    assert.ok(step.subtitle.length <= 80, step.subtitle);
    assert.ok(step.subtitle.endsWith("… · ~1 min"), step.subtitle);
    assert.equal(step.estMin, 1);
    assert.equal(lessonStep({ ...OPERA, minutes: 95 }).estMin, 60);
  });

  it("cuts a long title to 80 characters", () => {
    const step = lessonStep({ ...OPERA, title: "x".repeat(90) });
    assert.equal(step.title.length, 80);
    assert.ok(step.title.endsWith("…"));
  });
});
