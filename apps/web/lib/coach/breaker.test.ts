// The global daily breaker (phase-07 plan §8.9, §12.1 `breaker.test.ts`): today's budget row when present and the
// floor when it is missing; spend ≥ budget → paused; the 60 s per-instance cache; a new UTC day reads again; a local
// charge raises the cached spend at once; the trip is reported once per instance per day.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breakerOf, budgetFloorMicroUsd, createBreaker, spendSql, type SpendRow } from "./breaker.server";

function harness(rows: Record<string, SpendRow | null>, floor = 5_000_000) {
  let clock = 1_000_000;
  const reads: string[] = [];
  const breaker = createBreaker({
    read: async (day) => {
      reads.push(day);
      return rows[day] ?? null;
    },
    floorMicroUsd: () => floor,
    clock: () => clock,
  });
  return { breaker, reads, tick: (ms: number) => (clock += ms), rows };
}

const NOW = new Date("2026-11-18T12:00:00Z");

describe("breakerOf", () => {
  it("uses the row's budget when present, the floor when missing", () => {
    assert.deepEqual(breakerOf({ spentMicroUsd: 6_000_000, budgetMicroUsd: 8_000_000 }, 5_000_000), { tripped: false, spentMicroUsd: 6_000_000, budgetMicroUsd: 8_000_000 });
    assert.deepEqual(breakerOf({ spentMicroUsd: 6_000_000, budgetMicroUsd: null }, 5_000_000), { tripped: true, spentMicroUsd: 6_000_000, budgetMicroUsd: 5_000_000 });
    assert.deepEqual(breakerOf(null, 5_000_000), { tripped: false, spentMicroUsd: 0, budgetMicroUsd: 5_000_000 });
    assert.equal(breakerOf({ spentMicroUsd: 8_000_000, budgetMicroUsd: 8_000_000 }, 1).tripped, true, "spend equal to the budget pauses");
  });

  it("the floor env: COACH_DAILY_BUDGET_FLOOR_USD in USD, default $5, nonsense ignored", () => {
    assert.equal(budgetFloorMicroUsd({}), 5_000_000);
    assert.equal(budgetFloorMicroUsd({ COACH_DAILY_BUDGET_FLOOR_USD: "2.5" }), 2_500_000);
    assert.equal(budgetFloorMicroUsd({ COACH_DAILY_BUDGET_FLOOR_USD: "-1" }), 5_000_000);
    assert.equal(budgetFloorMicroUsd({ COACH_DAILY_BUDGET_FLOOR_USD: "abc" }), 5_000_000);
  });

  it("reads the UTC day's row by its key", () => {
    const sql = spendSql("2026-11-18");
    assert.match(sql.text, /FROM coach_spend_days WHERE day = \$1::date/);
    assert.deepEqual(sql.values, ["2026-11-18"]);
  });
});

describe("createBreaker", () => {
  it("caches today's row for 60 s per instance, then reads again", async () => {
    const h = harness({ "2026-11-18": { spentMicroUsd: 1_000_000, budgetMicroUsd: 8_000_000 } });
    const a = await h.breaker.state(NOW);
    assert.deepEqual([a.tripped, a.cached, a.budgetMicroUsd], [false, false, 8_000_000]);
    h.rows["2026-11-18"] = { spentMicroUsd: 9_000_000, budgetMicroUsd: 8_000_000 };
    h.tick(59_999);
    const b = await h.breaker.state(NOW);
    assert.deepEqual([b.tripped, b.cached], [false, true], "within 60 s the cached row answers");
    h.tick(1);
    const c = await h.breaker.state(NOW);
    assert.deepEqual([c.tripped, c.cached, c.spentMicroUsd], [true, false, 9_000_000]);
    assert.equal(h.reads.length, 2);
  });

  it("a new UTC day reads its own row (missing → the floor)", async () => {
    const h = harness({ "2026-11-18": { spentMicroUsd: 9_000_000, budgetMicroUsd: 8_000_000 } });
    assert.equal((await h.breaker.state(NOW)).tripped, true);
    const next = await h.breaker.state(new Date("2026-11-19T00:00:01Z"));
    assert.deepEqual([next.tripped, next.cached, next.day, next.budgetMicroUsd], [false, false, "2026-11-19", 5_000_000]);
  });

  it("recordSpend adds a local charge to the cached spend at once", async () => {
    const h = harness({ "2026-11-18": { spentMicroUsd: 4_990_000, budgetMicroUsd: null } });
    assert.equal((await h.breaker.state(NOW)).tripped, false);
    h.breaker.recordSpend(10_000, NOW);
    const s = await h.breaker.state(NOW);
    assert.deepEqual([s.tripped, s.cached, s.spentMicroUsd], [true, true, 5_000_000]);
    h.breaker.recordSpend(10_000, new Date("2026-11-19T01:00:00Z"));
    assert.equal((await h.breaker.state(NOW)).spentMicroUsd, 5_000_000, "another day's charge does not touch today's cache");
  });

  it("firstTrip is true once per instance per day", async () => {
    const h = harness({ "2026-11-18": { spentMicroUsd: 9_000_000, budgetMicroUsd: 8_000_000 }, "2026-11-19": { spentMicroUsd: 9_000_000, budgetMicroUsd: 8_000_000 } });
    assert.equal((await h.breaker.state(NOW)).firstTrip, true);
    assert.equal((await h.breaker.state(NOW)).firstTrip, false);
    assert.equal((await h.breaker.state(new Date("2026-11-19T08:00:00Z"))).firstTrip, true);
    h.breaker.reset();
    assert.equal((await h.breaker.state(new Date("2026-11-19T08:00:00Z"))).firstTrip, true);
  });
});
