// trial-reminder-backstop (phase-10 plan §7.7, §8.17): the candidate window is 24–72 h ahead, still trialing and not
// cancelled; each candidate goes through the producer; created rows count, flag-off members are reported, the soft
// deadline stops the loop.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runTrialBackstop, trialBackstopCandidatesSql } from "./trial-reminder-backstop";

const now = new Date("2026-12-02T09:00:00.000Z");

describe("trial-reminder-backstop", () => {
  it("selects trials ending between now + 24 h and now + 72 h, started, not cancelling, active", () => {
    const sql = trialBackstopCandidatesSql(now);
    assert.match(sql.sql, /"trialEndsAt" >= .* AND "trialEndsAt" <= /);
    assert.match(sql.sql, /NOT "cancelAtPeriodEnd" AND "isActive"/);
    assert.deepEqual(sql.values.slice(0, 2), ["2026-12-03T09:00:00.000Z", "2026-12-05T09:00:00.000Z"]);
  });

  it("counts created rows, reports flag-off members, and stops at the deadline", async () => {
    const seen: bigint[] = [];
    const out = await runTrialBackstop(
      { now, clock: () => 0, deadlineMs: 1 },
      {
        candidates: async () => [1n, 2n, 3n],
        schedule: async (id) => {
          seen.push(id);
          return id === 2n ? { created: false, skipped: "flag_off" } : id === 3n ? { created: false, skipped: "exists" } : { created: true, skipped: null };
        },
      },
    );
    assert.deepEqual(seen, [1n, 2n, 3n]);
    assert.deepEqual(out, { count: 1, detail: { candidates: 3, inserted: 1, flagOff: 1 } });
    const late = await runTrialBackstop({ now, clock: () => 2, deadlineMs: 1 }, { candidates: async () => [1n], schedule: async () => ({ created: true, skipped: null }) });
    assert.equal(late.count, 0);
  });
});
