import assert from "node:assert/strict";
import { test } from "node:test";
import { CronDailyData, HealthData } from "./system";

// The cron route returns per-task `detail` tallies (lib/cron/tasks/index.ts). A strict parse must keep them,
// so moving the route onto route() with response validation can't silently strip them.
test("CronDailyData keeps each task's detail tallies", () => {
  const body = {
    tasks: {
      "rate-limit-sweep": { ok: true, ms: 12, count: 3, detail: { buckets: 2, windows: 1 } },
      "billing-reconcile": { ok: false, ms: 40 },
    },
    durationMs: 55,
  };
  assert.deepEqual(CronDailyData.parse(body), body);
});

test("CronDailyData rejects non-numeric detail values", () => {
  const bad = { tasks: { x: { ok: true, ms: 1, detail: { buckets: "two" } } }, durationMs: 1 };
  assert.equal(CronDailyData.safeParse(bad).success, false);
});

// ── HealthData (P1 A1; P13 §7.1 R1 adds `schema`) ────────────────────────────────────────────────────────────────
const plainHealth = { ok: true, buildId: "f2ac48ad", env: "production", time: "2026-12-16T04:00:00.000Z" } as const;

test("HealthData: the plain answer has neither db nor schema", () => {
  const parsed = HealthData.parse(plainHealth);
  assert.deepEqual(parsed, plainHealth);
  assert.equal("db" in parsed, false);
  assert.equal("schema" in parsed, false);
});

test("HealthData: deep=1 with db and the schema head", () => {
  const body = {
    ...plainHealth,
    db: { ok: true, ms: 3.4 },
    schema: { head: "20261216100100_m13b_schema_head_fn", applied: 49 },
  };
  assert.deepEqual(HealthData.parse(body), body);
});

test("HealthData: deep=1 with db only (schema_head() missing or not granted)", () => {
  const body = { ...plainHealth, db: { ok: true, ms: 1 } };
  const parsed = HealthData.parse(body);
  assert.deepEqual(parsed, body);
  assert.equal("schema" in parsed, false);
});

test("HealthData: schema keeps features and db alongside it", () => {
  const body = { ...plainHealth, db: { ok: true, ms: 2 }, schema: { head: "x", applied: 1 }, features: { learnPlayer: true } };
  assert.deepEqual(HealthData.parse(body), body);
});

test("HealthData: schema.head is a string of at most 200 characters, applied an integer", () => {
  const withSchema = (schema: unknown) => HealthData.safeParse({ ...plainHealth, db: { ok: true, ms: 1 }, schema });
  assert.equal(withSchema({ head: "h".repeat(200), applied: 0 }).success, true);
  assert.equal(withSchema({ head: "h".repeat(201), applied: 1 }).success, false);
  assert.equal(withSchema({ head: "20261216100100_m13b_schema_head_fn", applied: 49.5 }).success, false);
  assert.equal(withSchema({ head: null, applied: 49 }).success, false);
  assert.equal(withSchema({ head: "20261216100100_m13b_schema_head_fn" }).success, false);
  assert.equal(withSchema({ applied: 49 }).success, false);
});
