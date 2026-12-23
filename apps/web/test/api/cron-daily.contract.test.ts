/**
 * GET /api/cron/daily contract for Phase 13 (phase-13 plan §12.2; interface check N6): 401 `unauthorized` without the
 * bearer (no header, a wrong one, no CRON_SECRET at all: fail closed), and the run summary's `opsFreshness` entry:
 * registered in CRON_TASKS, its report parses with CT's CronDailyData, and with OPS_FRESHNESS=on its `data` parses with
 * the task file's `OpsFreshness` schema (read from the real Postgres of TEST_DATABASE_URL; that case is skipped
 * without one). The summary is built by `runCronTasks`, the function the route answers with, over the registered
 * opsFreshness entry only: the other thirteen daily tasks prune, sweep and call providers, which a shared test
 * database must not see from a contract test (each has its own tests).
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { CronDailyData } from "@repo/contracts/http/system";
import { CRON_TASKS, runCronTasks, type CronContext } from "@/lib/cron/tasks";
import { OpsFreshness } from "@/lib/cron/tasks/ops-freshness";

const SECRET = "cron-contract-secret-p13";
const saved = { CRON_SECRET: process.env.CRON_SECRET, OPS_FRESHNESS: process.env.OPS_FRESHNESS };

async function GET(headers: Record<string, string>): Promise<Response> {
  const { GET: handler } = await import("@/app/api/cron/daily/route");
  return handler(new Request("http://localhost/api/cron/daily", { headers }));
}

function ctx(): CronContext {
  const now = Date.now();
  return { now: new Date(now), clock: Date.now, sleep: async () => undefined, after: () => undefined, deadlineMs: now + 45_000 };
}

const opsTask = () => {
  const task = CRON_TASKS.find((t) => t.name === "opsFreshness");
  assert.ok(task, "opsFreshness is registered in CRON_TASKS");
  return task;
};

describe("GET /api/cron/daily (P13)", () => {
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("401 unauthorized without the bearer, with a wrong one, and when CRON_SECRET is unset", async () => {
    for (const [secret, headers] of [
      [SECRET, {}],
      [SECRET, { authorization: "Bearer wrong" }],
      [SECRET, { authorization: SECRET }],
      [undefined, { authorization: `Bearer ${SECRET}` }],
    ] as const) {
      if (secret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = secret;
      const res = await GET(headers);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const body = ErrorEnvelope.parse(await res.json());
      assert.equal(body.error.code, "unauthorized");
    }
  });

  it("opsFreshness is the last daily task; with OPS_FRESHNESS off its entry is a skip (no database read)", async () => {
    assert.equal(CRON_TASKS.at(-1)?.name, "opsFreshness");
    delete process.env.OPS_FRESHNESS;
    const report = CronDailyData.parse(await runCronTasks([opsTask()], ctx(), () => assert.fail("no task may fail")));
    assert.deepEqual({ ...report.tasks.opsFreshness, ms: 0 }, { ok: true, ms: 0, count: 0, detail: { skipped: 1 } });
  });

  it("with OPS_FRESHNESS=on the summary's opsFreshness.data parses as OpsFreshness", { skip: process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, async () => {
    process.env.OPS_FRESHNESS = "on";
    const raw = await runCronTasks([opsTask()], ctx(), (_name, err) => assert.fail(String(err)));
    const report = CronDailyData.parse(raw);
    const entry = raw.tasks.opsFreshness!;
    assert.equal(entry.ok, true);
    assert.equal(report.tasks.opsFreshness?.count, OpsFreshness.parse(entry.data).alerts.length);
    const data = OpsFreshness.parse(entry.data);
    assert.ok(data.dbMb > 0, "read from the database");
    assert.equal(entry.detail?.alerts, data.alerts.length);
  });
});
