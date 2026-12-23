// The EXPLAIN gate's plan readers (scripts/explain-hot-queries.ts; P13 rows verify-1 plan-completeness F9). The gate
// itself runs on the int database in `regress.sh int` (explain-p2) and ci.yml's integration job.
import assert from "node:assert/strict";
import { test } from "node:test";
import { indexesUsed, P13_OPS_HOT_QUERIES, planProblems } from "../explain-hot-queries";

const plan = {
  "Node Type": "Limit",
  Plans: [{ "Node Type": "Index Scan", "Relation Name": "audit_logs", "Index Name": "audit_logs_category_at_idx" }],
};

test("indexesUsed lists every index of the plan tree; planProblems flags a Seq Scan on a listed table", () => {
  assert.deepEqual(indexesUsed(plan), ["audit_logs_category_at_idx"]);
  assert.deepEqual(indexesUsed({ "Node Type": "Seq Scan", "Relation Name": "jobs" }), []);
  assert.deepEqual(planProblems({ "Node Type": "Seq Scan", "Relation Name": "jobs" }, { noSeqScan: ["jobs"], noSort: [] }), ["Seq Scan on jobs"]);
});

test("the P13 rows name the plan's indexes and plan the production statements (no bind placeholder left)", () => {
  assert.deepEqual(P13_OPS_HOT_QUERIES.map((q) => q.useIndex ?? null), ["audit_logs_category_at_idx", "jobs_ready_idx", null]);
  for (const q of P13_OPS_HOT_QUERIES) assert.ok(typeof q.sql === "string" && !q.sql.includes("$1"), q.name);
});
