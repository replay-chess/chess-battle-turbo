// verify-counts' pure parts: the drill's "existed at the dump" basis per table and the CLI (verify-1 correctness F1).
// The database behaviour is verify-counts.int.test.ts and scripts/ops/restore-drill.int.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { basisWhere, drillAllowance, drillBasis, parseArgs, ROLLING_TABLES } from "./verify-counts";

const AT = "2026-12-16T21:00:05.000Z";
const col = (name: string, type: string) => ({ name, type });

test("drillBasis: rolling tables first, then an integer id, a creation time, a day column, else all rows", () => {
  for (const t of ROLLING_TABLES) assert.deepEqual(drillBasis(t, ["key"], [col("key", "character varying")], AT), { kind: "rolling" });
  assert.deepEqual(drillBasis("jobs", ["id"], [col("id", "bigint"), col("createdAt", "timestamp without time zone")], AT), { kind: "rows-up-to-drill-max-id" });
  assert.deepEqual(drillBasis("player_reviews", ["gameId", "color"], [col("createdAt", "timestamp without time zone")], AT), {
    kind: "created-before-dump",
    column: "createdAt",
    withTimeZone: false,
  });
  assert.deepEqual(drillBasis("username_history", ["oldKey"], [col("changedAt", "timestamp with time zone")], AT), {
    kind: "created-before-dump",
    column: "changedAt",
    withTimeZone: true,
  });
  assert.deepEqual(drillBasis("weakness_snapshots", ["userId", "weekStart"], [col("weekStart", "date")], AT), { kind: "days-before-dump", column: "weekStart" });
  // without the dump's time only the id basis exists
  assert.deepEqual(drillBasis("player_reviews", ["gameId", "color"], [col("createdAt", "timestamp without time zone")], null), { kind: "all-rows" });
  assert.deepEqual(drillBasis("lesson_steps", ["lessonId", "ply"], [col("lessonId", "bigint")], AT), { kind: "all-rows" });
  // a text id is not an integer id
  assert.deepEqual(drillBasis("account_deletions", ["id"], [col("id", "text")], null), { kind: "all-rows" });
});

test("basisWhere: UTC literals for timestamp columns, a 7-day margin for day columns", () => {
  assert.equal(basisWhere({ kind: "created-before-dump", column: "createdAt", withTimeZone: false }, AT), ` WHERE "createdAt" <= '2026-12-16 21:00:05.000'::timestamp`);
  assert.equal(basisWhere({ kind: "created-before-dump", column: "changedAt", withTimeZone: true }, AT), ` WHERE "changedAt" <= '2026-12-16T21:00:05.000Z'::timestamptz`);
  assert.equal(basisWhere({ kind: "days-before-dump", column: "day" }, AT), ` WHERE "day" < '2026-12-09'::date`);
  assert.equal(basisWhere({ kind: "rows-up-to-drill-max-id" }, AT), "");
  assert.equal(basisWhere({ kind: "created-before-dump", column: "createdAt", withTimeZone: false }, null), "");
  assert.throws(() => basisWhere({ kind: "day" as never, column: "x" } as never, "not a date"), /ISO instant/);
});

test("drillAllowance: ±1 % rounded up", () => {
  assert.equal(drillAllowance(0), 0);
  assert.equal(drillAllowance(1), 1);
  assert.equal(drillAllowance(1400), 14);
});

test("parseArgs: --dump-counts reads { table: rows }, --dumped-at must be an ISO instant", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vc-args-"));
  const good = path.join(dir, "counts.json");
  writeFileSync(good, JSON.stringify({ users: 104, jobs: 0 }));
  const o = parseArgs(["--mode", "drill", "--dump-counts", good, "--dumped-at", "2026-12-16T21:00:05Z"]);
  assert.deepEqual(o.dumpCounts, { users: 104, jobs: 0 });
  assert.equal(o.dumpedAt, AT);
  assert.equal(o.stage, null);
  const bad = path.join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ users: -1 }));
  assert.throws(() => parseArgs(["--mode", "drill", "--dump-counts", bad]), /whole row counts/);
  assert.throws(() => parseArgs(["--mode", "drill", "--dump-counts", path.join(dir, "missing.json")]), /readable JSON/);
  assert.throws(() => parseArgs(["--mode", "drill", "--dumped-at", "yesterday"]), /ISO instant/);
});
