import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PAUSE_MODES as CONTRACT_PAUSE_MODES } from "@repo/contracts/http/billing.plain";
import {
  PAUSE_MODES,
  addMonthsUtc,
  decidePause,
  decideUnpause,
  isPauseEligible,
  parsePauseMode,
  pauseCopyValues,
  pauseEdgeJobs,
  pausePhase,
  type PauseRow,
  type PauseView,
} from "./pause-rules";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-10-30T10:00:00Z");
const PERIOD_END = new Date("2026-11-12T00:00:00Z");
const active: PauseView = { state: "active", trial: { active: false } };
const row: PauseRow = { lastPausedAt: null, currentPeriodEnd: PERIOD_END };

describe("addMonthsUtc", () => {
  it("keeps the day of month and the time of day", () => {
    assert.equal(addMonthsUtc(new Date("2026-11-12T00:00:00Z"), 1).toISOString(), "2026-12-12T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-03-15T18:45:12.345Z"), 1).toISOString(), "2026-04-15T18:45:12.345Z");
  });

  it("clamps Jan 31 to Feb 28, and to Feb 29 in 2028", () => {
    assert.equal(addMonthsUtc(new Date("2027-01-31T06:00:00Z"), 1).toISOString(), "2027-02-28T06:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2028-01-31T06:00:00Z"), 1).toISOString(), "2028-02-29T06:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-08-31T00:00:00Z"), 1).toISOString(), "2026-09-30T00:00:00.000Z");
  });

  it("rolls December into January of the next year, and goes back across a year", () => {
    assert.equal(addMonthsUtc(new Date("2026-12-12T00:00:00Z"), 1).toISOString(), "2027-01-12T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2027-01-12T00:00:00Z"), -1).toISOString(), "2026-12-12T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2027-03-31T00:00:00Z"), -1).toISOString(), "2027-02-28T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2027-10-30T00:00:00Z"), -12).toISOString(), "2026-10-30T00:00:00.000Z");
  });
});

describe("decidePause (§8.4)", () => {
  it("starts at the period end and lasts one month; the next charge moves to until", () => {
    const d = decidePause(active, row, NOW);
    assert.deepEqual(d, {
      ok: true,
      from: PERIOD_END,
      until: new Date("2026-12-12T00:00:00Z"),
      newNextBillingDate: new Date("2026-12-12T00:00:00Z"),
    });
  });

  it("works for yearly members, never for a lifetime member", () => {
    assert.equal(decidePause({ ...active, state: "active_yearly" }, row, NOW).ok, true);
    assert.equal(decidePause({ ...active, state: "lifetime" }, row, NOW).ok, false);
  });

  it("rejects in the plan's order", () => {
    const reason = (v: PauseView, r = row) => {
      const d = decidePause(v, r, NOW);
      return d.ok ? "ok" : d.reason;
    };
    assert.equal(reason({ state: "trial", trial: { active: true } }), "trial_active");
    // trial_active wins over every later rule
    assert.equal(reason({ state: "cancelling", trial: { active: true } }), "trial_active");
    assert.equal(reason({ state: "trial_cancelled", trial: { active: true } }), "trial_active");
    assert.equal(reason({ state: "cancelling", trial: { active: false } }), "already_cancelling");
    assert.equal(reason({ state: "past_due", trial: { active: false } }), "past_due");
    assert.equal(reason({ state: "paused", trial: { active: false } }), "already_paused");
    assert.equal(reason(active, { lastPausedAt: new Date(NOW.getTime() - 100 * DAY), currentPeriodEnd: PERIOD_END }), "paused_recently");
    assert.equal(reason({ state: "expired", trial: { active: false } }), "not_active");
    assert.equal(reason({ state: "free", trial: { active: false } }), "not_active");
    assert.equal(reason({ state: "switching", trial: { active: false } }), "not_active");
    assert.equal(reason(active, { lastPausedAt: null, currentPeriodEnd: null }), "not_active");
  });

  it("paused 364 days ago is refused, 366 days ago is allowed", () => {
    const at = (days: number) => decidePause(active, { lastPausedAt: new Date(NOW.getTime() - days * DAY), currentPeriodEnd: PERIOD_END }, NOW).ok;
    assert.equal(at(364), false);
    assert.equal(at(366), true);
  });
});

describe("isPauseEligible", () => {
  const base = { state: "active" as const, cancelAtPeriodEnd: false, lastPausedAt: null, currentPeriodEnd: PERIOD_END, mode: "defer" as const, now: NOW };
  it("true for a paid, not-cancelling membership", () => assert.equal(isPauseEligible(base), true));
  it("false when cancelling, off, unknown product, no period, recently paused or not paid", () => {
    assert.equal(isPauseEligible({ ...base, cancelAtPeriodEnd: true }), false);
    assert.equal(isPauseEligible({ ...base, mode: "off" }), false);
    assert.equal(isPauseEligible({ ...base, state: "active", knownProduct: false }), false);
    assert.equal(isPauseEligible({ ...base, state: "lifetime" }), false);
    assert.equal(isPauseEligible({ ...base, currentPeriodEnd: null }), false);
    assert.equal(isPauseEligible({ ...base, lastPausedAt: new Date(NOW.getTime() - 30 * DAY) }), false);
    assert.equal(isPauseEligible({ ...base, state: "trial" }), false);
    assert.equal(isPauseEligible({ ...base, state: "past_due" }), false);
  });
});

describe("decideUnpause", () => {
  const window = { pausedFrom: PERIOD_END, pausedUntil: new Date("2026-12-12T00:00:00Z") };
  it("scheduled: cancel the pause, the next charge goes back to from", () => {
    const d = decideUnpause(window, NOW);
    assert.deepEqual(d, { ok: true, kind: "cancel_pause", nextBillingDate: PERIOD_END, clearWindow: true, deleteEdgeJobs: true });
  });
  it("active: resume now, the next charge stays on until", () => {
    const d = decideUnpause(window, new Date("2026-11-20T00:00:00Z"));
    assert.deepEqual(d, {
      ok: true,
      kind: "resume_now",
      keepNextBillingDate: window.pausedUntil,
      clearWindow: true,
      deleteEdgeJobs: true,
    });
  });
  it("no window or a finished window: not paused", () => {
    assert.deepEqual(decideUnpause({ pausedFrom: null, pausedUntil: null }, NOW), { ok: false, reason: "not_paused" });
    assert.deepEqual(decideUnpause(window, window.pausedUntil), { ok: false, reason: "not_paused" });
  });
  it("pausePhase boundaries", () => {
    assert.equal(pausePhase(window, new Date(PERIOD_END.getTime() - 1)), "scheduled");
    assert.equal(pausePhase(window, PERIOD_END), "active");
    assert.equal(pausePhase(window, new Date(window.pausedUntil.getTime() - 1)), "active");
    assert.equal(pausePhase(window, window.pausedUntil), null);
  });
});

describe("edge jobs and copy values", () => {
  it("start at from, end 6 h after until", () => {
    const until = new Date("2026-12-12T00:00:00Z");
    assert.deepEqual(pauseEdgeJobs(PERIOD_END, until), [
      { edge: "start", runAt: PERIOD_END },
      { edge: "end", runAt: new Date("2026-12-12T06:00:00Z") },
    ]);
  });

  it("'No charge in {month}' uses from in the member's zone (12 Nov 00:30 IST = 11 Nov UTC)", () => {
    const from = new Date("2026-11-11T19:00:00Z"); // 12 Nov 00:30 IST
    const until = addMonthsUtc(from, 1);
    assert.deepEqual(pauseCopyValues({ from, until }, "en-GB", "Asia/Kolkata"), {
      skippedMonth: "November",
      fromDate: "12 Nov 2026",
      resumesOn: "12 Dec 2026",
    });
    assert.equal(pauseCopyValues({ from, until }, "en-GB", "UTC").fromDate, "11 Nov 2026");
  });

  it("the month follows the zone across a month boundary (1 Dec 00:30 IST = 30 Nov UTC)", () => {
    const from = new Date("2026-11-30T19:00:00Z");
    const until = addMonthsUtc(from, 1);
    assert.equal(pauseCopyValues({ from, until }, "en-GB", "Asia/Kolkata").skippedMonth, "December");
    assert.equal(pauseCopyValues({ from, until }, "en-GB", "UTC").skippedMonth, "November");
  });

  it("the mode list agrees with the contract", () => {
    assert.deepEqual([...PAUSE_MODES], [...CONTRACT_PAUSE_MODES]);
  });

  it("parsePauseMode defaults to defer", () => {
    assert.equal(parsePauseMode(undefined), "defer");
    assert.equal(parsePauseMode("PROVIDER"), "provider");
    assert.equal(parsePauseMode("provider"), "provider");
    assert.equal(parsePauseMode("off"), "off");
    assert.equal(parsePauseMode("bogus"), "defer");
  });
});
