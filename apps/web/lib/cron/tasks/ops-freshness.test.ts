// The opsFreshness cron task (phase-13 plan §7.5, §12.1 `ops-freshness.test.ts`) with a fake clock and fake rows: every
// alert's boundary, the switch (off → no read), the Sentry message shape, and the four statements in ONE
// `$transaction` (a spy client: one round trip). The same task on real Postgres rows: ops-freshness.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import type { CronContext } from "./index";
import {
  createOpsFreshness,
  evaluateOps,
  OPS_BACKUPS_SQL,
  OPS_DB_SIZE_SQL,
  OPS_QUEUE_SQL,
  OPS_SCHEDULER_SQL,
  OpsFreshness,
  readOpsRows,
  type OpsAlertName,
  type OpsClient,
  type OpsRows,
} from "./ops-freshness";

const NOW = Date.UTC(2026, 11, 17, 4, 0, 0);
const H = 3_600_000;

function rows(over: Partial<{ ageH: number | null; bytes: number; prev: number | null; total: number; mb: number; queueSec: number | null; backupNext: number; hkNext: number }> = {}): OpsRows {
  const o = { ageH: 7, bytes: 18_200_000, prev: 18_000_000, total: 500_000_000, mb: 120, queueSec: null, backupNext: 1, hkNext: 1, ...over };
  const backups =
    o.ageH === null
      ? []
      : [
          { at: new Date(NOW - o.ageH * H), bytes: BigInt(o.bytes), total: BigInt(o.total) },
          ...(o.prev === null ? [] : [{ at: new Date(NOW - (o.ageH + 24) * H), bytes: BigInt(o.prev), total: BigInt(o.total) }]),
        ];
  return { backups, db: [{ mb: o.mb }], queue: [{ sec: o.queueSec }], scheduler: [{ backup_next: o.backupNext, hk_next: o.hkNext }] };
}

const alertsOf = (r: OpsRows) => evaluateOps(r, NOW).alerts.map((a) => a.alert);

function ctx(): CronContext {
  return { now: new Date(NOW), clock: () => NOW, sleep: async () => undefined, after: () => undefined, deadlineMs: NOW + 45_000 };
}

describe("evaluateOps: the alert boundaries", () => {
  it("a healthy day raises nothing and parses as OpsFreshness", () => {
    const data = evaluateOps(rows(), NOW);
    assert.deepEqual(data.alerts, []);
    assert.deepEqual(OpsFreshness.parse(data), data);
    assert.deepEqual(data.backup, { newestAt: new Date(NOW - 7 * H).toISOString(), ageHours: 7, plainBytes: 18_200_000, previousPlainBytes: 18_000_000, totalBytes: 500_000_000 });
  });

  it("backup age 25.9 h ok, 26.1 h backup_stale; no backup row at all → backup_stale", () => {
    assert.deepEqual(alertsOf(rows({ ageH: 25.9 })), []);
    assert.deepEqual(alertsOf(rows({ ageH: 26.1 })), ["backup_stale"]);
    assert.deepEqual(alertsOf(rows({ ageH: null })), ["backup_stale"]);
  });

  it("size 71 % ok, 69 % backup_shrunk; a single backup has nothing to compare", () => {
    assert.deepEqual(alertsOf(rows({ bytes: 71, prev: 100 })), []);
    assert.deepEqual(alertsOf(rows({ bytes: 69, prev: 100 })), ["backup_shrunk"]);
    assert.deepEqual(alertsOf(rows({ bytes: 1, prev: null })), []);
  });

  it("total 3.9 GB ok, 4.1 GB backup_storage_high (warning)", () => {
    assert.deepEqual(alertsOf(rows({ total: 3_900_000_000 })), []);
    const data = evaluateOps(rows({ total: 4_100_000_000 }), NOW);
    assert.deepEqual(data.alerts, [{ alert: "backup_storage_high", level: "warning" }]);
  });

  it("database 499 MB ok, 501 MB db_size_warn, 701 MB db_size_high only", () => {
    assert.deepEqual(alertsOf(rows({ mb: 499 })), []);
    assert.deepEqual(evaluateOps(rows({ mb: 501 }), NOW).alerts, [{ alert: "db_size_warn", level: "warning" }]);
    assert.deepEqual(evaluateOps(rows({ mb: 701 }), NOW).alerts, [{ alert: "db_size_high", level: "error" }]);
  });

  it("queue 599 s ok, 601 s queue_stale at priority ≥ GAME_ENDED; the read filters BACKLOG out", () => {
    assert.deepEqual(alertsOf(rows({ queueSec: 599 })), []);
    assert.deepEqual(alertsOf(rows({ queueSec: 601 })), ["queue_stale"]);
    // A BACKLOG job of any age never reaches the rows: the statement's priority floor is GAME_ENDED.
    assert.match(OPS_QUEUE_SQL, /priority >= \$1/);
    assert.ok(JOB_PRIORITY.BACKLOG < JOB_PRIORITY.GAME_ENDED);
  });

  it("no future BACKUP row (or HOUSEKEEPING row) → scheduler_gap", () => {
    assert.deepEqual(alertsOf(rows({ backupNext: 0 })), ["scheduler_gap"]);
    assert.deepEqual(alertsOf(rows({ hkNext: 0 })), ["scheduler_gap"]);
  });

  it("several at once, in a fixed order", () => {
    const all: OpsAlertName[] = alertsOf(rows({ ageH: 30, bytes: 1, prev: 100, total: 5e9, mb: 800, queueSec: 900, backupNext: 0 }));
    assert.deepEqual(all, ["backup_stale", "backup_shrunk", "backup_storage_high", "db_size_high", "queue_stale", "scheduler_gap"]);
  });
});

describe("the task", () => {
  it("OPS_FRESHNESS off (unset, or any value but on): no read, no alert, skipped", async () => {
    for (const value of [undefined, "off", "1", ""]) {
      let reads = 0;
      const task = createOpsFreshness({
        env: () => ({ OPS_FRESHNESS: value }),
        read: async () => (reads++, rows()),
        alert: () => assert.fail("no alert when off"),
      });
      assert.deepEqual(await task.run(ctx()), { count: 0, detail: { skipped: 1 } });
      assert.equal(reads, 0);
    }
  });

  it("on: one read, a Sentry message per alert, the object in `data`", async () => {
    const sent: { name: string; level: string }[] = [];
    let reads = 0;
    const task = createOpsFreshness({
      env: () => ({ OPS_FRESHNESS: "on" }),
      read: async () => (reads++, rows({ ageH: 27, backupNext: 0 })),
      alert: (name, level) => void sent.push({ name, level }),
    });
    const out = await task.run(ctx());
    assert.equal(task.name, "opsFreshness");
    assert.equal(reads, 1);
    assert.deepEqual(sent, [
      { name: "backup_stale", level: "error" },
      { name: "scheduler_gap", level: "error" },
    ]);
    assert.equal(out.count, 2);
    assert.deepEqual(out.detail, { alerts: 2, dbMb: 120, backupNext: 0, housekeepingNext: 1, backupAgeHours: 27 });
    assert.deepEqual(OpsFreshness.parse(out.data), out.data);
  });

  it("the four statements go in ONE $transaction (one round trip)", async () => {
    const queued: { sql: string; values: unknown[] }[] = [];
    let transactions = 0;
    const fixture = rows();
    const answers = new Map<string, unknown>([
      [OPS_BACKUPS_SQL, fixture.backups],
      [OPS_DB_SIZE_SQL, fixture.db],
      [OPS_QUEUE_SQL, fixture.queue],
      [OPS_SCHEDULER_SQL, fixture.scheduler],
    ]);
    const spy = {
      $queryRawUnsafe(sql: string, ...values: unknown[]) {
        queued.push({ sql, values });
        // A Prisma query is lazy: it runs only inside the transaction; resolving here would be a second round trip.
        return { then: () => assert.fail("a statement ran outside the $transaction"), sql } as unknown;
      },
      async $transaction(list: { sql: string }[]) {
        transactions++;
        return list.map((q) => answers.get(q.sql));
      },
    } as unknown as OpsClient;
    const out = await readOpsRows(spy);
    assert.equal(transactions, 1);
    assert.deepEqual(queued.map((q) => q.sql), [OPS_BACKUPS_SQL, OPS_DB_SIZE_SQL, OPS_QUEUE_SQL, OPS_SCHEDULER_SQL]);
    assert.deepEqual(queued[2]!.values, [JOB_PRIORITY.GAME_ENDED]);
    assert.deepEqual(out, fixture);
  });
});
