// The coach fair-use caps adapter (phase-11 plan D22, §8.15; phase-07 plan D6): the numbers every P11 surface prints
// (pricing row, Help `fair-use`) and P7's planned COACH_LIMITS shape, so the one-line swap to `@repo/contracts/limits`
// after P7 merges changes nothing that P11 renders.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COACH_LIMITS } from "./coach-limits";

test("members: 30 a day and 150 a month; trial: 10 a day and 40 over the trial (D22)", () => {
  assert.equal(COACH_LIMITS.member.perDay, 30);
  assert.equal(COACH_LIMITS.member.perMonth, 150);
  assert.equal(COACH_LIMITS.trial.perDay, 10);
  assert.equal(COACH_LIMITS.trial.perTrial, 40);
});

test("has P7's planned shape (phase-07 §7.1 CT/limits.ts)", () => {
  assert.deepEqual(COACH_LIMITS, {
    burst: { limit: 5, windowSec: 60 },
    member: { perDay: 30, perMonth: 150, costMicroUsdPerMonth: 1_500_000 },
    trial: { perDay: 10, perTrial: 40, costMicroUsdPerTrial: 400_000 },
    lowAt: 5,
  });
});

test("the caps are consistent: a day never exceeds the month or the trial", () => {
  assert.ok(COACH_LIMITS.member.perDay < COACH_LIMITS.member.perMonth);
  assert.ok(COACH_LIMITS.trial.perDay < COACH_LIMITS.trial.perTrial);
  assert.ok(COACH_LIMITS.trial.perTrial < COACH_LIMITS.member.perMonth);
});
