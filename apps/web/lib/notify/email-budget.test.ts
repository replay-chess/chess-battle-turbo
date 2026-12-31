import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EMAIL_BUDGET_BULK, EMAIL_BUDGET_MONTH_BULK, EMAIL_BUDGET_TOTAL } from "@repo/contracts/http/notifications.plain";
import { EMAIL_BUDGET_RESERVE_SQL, overBudgetAction, reserveDecision } from "./email-budget";

/** Applies `reserveDecision` the way the database applies the upsert: one statement after another on one row. */
function simulate(start: { total: number; bulk: number } | null, sends: boolean[], monthTotal = 0) {
  let row = start;
  const results: boolean[] = [];
  for (const isBulk of sends) {
    const d = reserveDecision({ today: row, isBulk, monthTotal });
    results.push(d.ok);
    if (d.ok) row = { total: d.total, bulk: (row?.bulk ?? 0) + (isBulk ? 1 : 0) };
  }
  return { results, row };
}

describe("daily email budget (§8.11, D17)", () => {
  it("the limits are the contract's: bulk 70, transactional 90, month guard 2,900", () => {
    assert.equal(EMAIL_BUDGET_BULK, 70);
    assert.equal(EMAIL_BUDGET_TOTAL, 90);
    assert.equal(EMAIL_BUDGET_MONTH_BULK, 2_900);
    assert.match(EMAIL_BUDGET_RESERVE_SQL, /THEN 70 ELSE 90 END/);
    assert.match(EMAIL_BUDGET_RESERVE_SQL, /ON CONFLICT \(day\) DO UPDATE/);
    assert.match(EMAIL_BUDGET_RESERVE_SQL, /RETURNING total/);
  });

  it("a new day admits its first send", () => {
    assert.deepEqual(reserveDecision({ today: null, isBulk: true, monthTotal: 0 }), { ok: true, total: 1 });
  });

  it("20 bulk reservations at total = 68: exactly 2 succeed", () => {
    const { results, row } = simulate({ total: 68, bulk: 60 }, Array(20).fill(true));
    assert.equal(results.filter(Boolean).length, 2);
    assert.deepEqual(row, { total: 70, bulk: 62 });
  });

  it("transactional reservations go on up to 90, so 20 are always left after bulk stops", () => {
    const { results, row } = simulate({ total: 70, bulk: 70 }, Array(25).fill(false));
    assert.equal(results.filter(Boolean).length, 20);
    assert.equal(row!.total, 90);
    assert.deepEqual(reserveDecision({ today: { total: 90, bulk: 70 }, isBulk: false, monthTotal: 0 }), { ok: false, reason: "day_total" });
    assert.deepEqual(reserveDecision({ today: { total: 70, bulk: 70 }, isBulk: true, monthTotal: 0 }), { ok: false, reason: "day_bulk" });
  });

  it("the month guard (≥ 2,900) stops bulk kinds only", () => {
    assert.deepEqual(reserveDecision({ today: { total: 3, bulk: 1 }, isBulk: true, monthTotal: 2_900 }), { ok: false, reason: "month_bulk" });
    assert.deepEqual(reserveDecision({ today: { total: 3, bulk: 1 }, isBulk: true, monthTotal: 2_899 }), { ok: true, total: 4 });
    assert.deepEqual(reserveDecision({ today: { total: 3, bulk: 1 }, isBulk: false, monthTotal: 2_950 }), { ok: true, total: 4 });
  });
});

describe("over budget", () => {
  const now = new Date("2026-12-02T10:00:00Z");
  it("a bulk email is deferred 24 h without an error report", () => {
    assert.deepEqual(overBudgetAction("WEEKLY_PROGRESS", now), { action: "defer", runAt: new Date("2026-12-03T10:00:00Z"), report: false });
    assert.equal(overBudgetAction("MISTAKES_DUE", now).action, "defer");
  });
  it("a transactional email retries in 1 h and is reported", () => {
    assert.deepEqual(overBudgetAction("ACCOUNT", now), { action: "retry", runAt: new Date("2026-12-02T11:00:00Z"), report: true });
    assert.equal(overBudgetAction("TRIAL_ENDING", now).action, "retry");
    assert.equal(overBudgetAction("PAYMENT_FAILED", now).action, "retry");
  });
});
