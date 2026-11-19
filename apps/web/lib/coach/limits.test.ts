// The effective limits (phase-07 plan §7.11): COACH_LIMITS with the COACH_LIMIT_* overrides, invalid values ignored,
// and the burst bucket the streaming routes pass to route().
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { COACH_BURST_LIMIT } from "@repo/contracts/http/registry/coach";
import { coachBurstRateLimit, COACH_LIMIT_ENV, effectiveLimits, overrideOf, resetLimitWarningsForTests } from "./limits.server";

describe("effectiveLimits", () => {
  it("is COACH_LIMITS without overrides", () => {
    assert.deepEqual(effectiveLimits({}), {
      burst: { ...COACH_LIMITS.burst },
      member: { ...COACH_LIMITS.member },
      trial: { ...COACH_LIMITS.trial },
      lowAt: COACH_LIMITS.lowAt,
    });
  });

  it("applies every override", () => {
    const env = {
      COACH_LIMIT_BURST: "8",
      COACH_LIMIT_MEMBER_DAY: "40",
      COACH_LIMIT_MEMBER_MONTH: "300",
      COACH_LIMIT_MEMBER_COST_MICRO_USD: "2000000",
      COACH_LIMIT_TRIAL_DAY: "12",
      COACH_LIMIT_TRIAL_TOTAL: "50",
      COACH_LIMIT_TRIAL_COST_MICRO_USD: "500000",
    };
    assert.deepEqual(effectiveLimits(env), {
      burst: { limit: 8, windowSec: 60 },
      member: { perDay: 40, perMonth: 300, costMicroUsdPerMonth: 2_000_000 },
      trial: { perDay: 12, perTrial: 50, costMicroUsdPerTrial: 500_000 },
      lowAt: 5,
    });
    assert.deepEqual(Object.values(COACH_LIMIT_ENV).sort(), Object.keys(env).sort());
  });

  it("ignores a value that is not a positive integer (the default stands)", () => {
    resetLimitWarningsForTests();
    for (const raw of ["0", "-3", "1.5", "abc", "1e12", " "]) assert.equal(overrideOf({ X: raw }, "X", 30), 30, raw);
    assert.equal(overrideOf({ X: " 12 " }, "X", 30), 12);
  });
});

describe("coachBurstRateLimit", () => {
  it("is the registry's bucket without an override, and only the limit changes with one", () => {
    assert.equal(coachBurstRateLimit({}), COACH_BURST_LIMIT);
    assert.deepEqual(coachBurstRateLimit({ COACH_LIMIT_BURST: "9" }), { ...COACH_BURST_LIMIT, limit: 9 });
  });
});
