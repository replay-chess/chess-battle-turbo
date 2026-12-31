/**
 * opsFreshness on a real Postgres (phase-13 plan §7.5, §12.1): the four statements as written run in one transaction
 * through the real Prisma client against migrated tables, and the alerts follow the rows. The rows are written the
 * way the product writes them (`backup.completed` audit rows with the worker's meta keys, queued `jobs` rows).
 *
 * Two databases: the shared int database for the statement count (through lib/prisma's timing extension; the rows are
 * dated 30+ days ahead so they are the newest there, and removed afterwards), and a scratch database migrated with
 * every migration for the alert cases. The shared database holds other suites' QUEUED jobs (some hours old), so a
 * queue read there is stale before this test writes anything and its `queue_stale` assertions could never fail
 * (verify-1 re-run tests N1); in the scratch database the only queued rows are this test's, so each alert is caused,
 * and measured, by the row the case inserts. The task's clock is moved to the rows (the backup age is the cron's clock
 * against `at`; the queue and scheduler use the database clock).
 *
 * Skipped without TEST_DATABASE_URL. Local Postgres only.
 */
import "../../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { countQueries } from "../../../test/helpers/query-counter";
import { migrateDeploy } from "../../../scripts/launch/lib/pg-tools";
import type { CronContext } from "./index";
import { createOpsFreshness, OpsFreshness, readOpsRows, type OpsAlertName } from "./ops-freshness";

const url = process.env.TEST_DATABASE_URL;
const H = 3_600_000;

const withDatabase = (base: string, db: string) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};

describe("opsFreshness (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set", timeout: 300_000 }, () => {
  let owner: PrismaClient;
  let scratch: PrismaClient;
  const tag = `ops-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  const scratchDb = `p13_ops_fresh_${process.pid}_${Date.now() % 100000}`;
  // The newest backup row of this test: 30 days ahead of the database clock (newer than any real row).
  let newestMs = 0;

  const backupRow = async (db: PrismaClient, atMs: number, plainBytes: number, totalBytes: number) =>
    db.$executeRawUnsafe(
      `INSERT INTO audit_logs (at, category, action, "actorKind", "targetType", "targetId", meta)
       VALUES (($1::timestamptz AT TIME ZONE 'UTC'), 'SYSTEM', 'backup.completed', 'WORKER', 'backup', $2, $3::jsonb)`,
      new Date(atMs).toISOString(),
      tag,
      JSON.stringify({ key: `neon/test/daily/${tag}.dump.age`, plainBytes, cipherBytes: plainBytes + 64, backupsTotalBytes: totalBytes }),
    );
  const job = async (db: PrismaClient, kind: string, priority: number, runAtSec: number, n: string) =>
    db.$executeRawUnsafe(
      `INSERT INTO jobs (kind, priority, "dedupeKey", payload, "runAt", "maxAttempts")
       VALUES ($1::"JobKind", $2::smallint, $3, $4::jsonb, (now() AT TIME ZONE 'UTC') + ($5::int * interval '1 second'), 2)`,
      kind,
      priority,
      `t:${tag}:${n}`,
      JSON.stringify({ v: 1, day: "2027-02-01" }),
      runAtSec,
    );
  /** The task with its real read, on the scratch database. */
  const run = async (atMs: number) => {
    const ctx: CronContext = { now: new Date(atMs), clock: () => atMs, sleep: async () => undefined, after: () => undefined, deadlineMs: atMs + 45_000 };
    const sent: OpsAlertName[] = [];
    const task = createOpsFreshness({ env: () => ({ OPS_FRESHNESS: "on" }), read: () => readOpsRows(scratch as never), alert: (name) => void sent.push(name) });
    const out = await task.run(ctx);
    return { out, sent, data: OpsFreshness.parse(out.data) };
  };
  const seed = async (db: PrismaClient) => {
    await backupRow(db, newestMs - 24 * H, 18_000_000, 3_000_000_000);
    await backupRow(db, newestMs, 18_200_000, 3_100_000_000);
    // tonight's rows as DAILY_PLAN / seed-recurring leave them (far ahead: never due while this test runs)
    await job(db, "BACKUP", JOB_PRIORITY.HOUSEKEEPING, 40 * 86_400, "backup");
    await job(db, "HOUSEKEEPING", JOB_PRIORITY.HOUSEKEEPING, 40 * 86_400, "hk");
  };

  before(async () => {
    const host = new URL(url!).hostname;
    if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
    owner = new PrismaClient({ datasourceUrl: url });
    const rows = await owner.$queryRawUnsafe<{ ms: number }[]>(`SELECT (extract(epoch FROM now()) * 1000)::float8 AS ms`);
    newestMs = Math.floor(rows[0]!.ms) + 30 * 24 * H;
    await seed(owner);
    // The scratch database: every migration, then the same rows and nothing else.
    await owner.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${scratchDb} WITH (FORCE)`);
    await owner.$executeRawUnsafe(`CREATE DATABASE ${scratchDb}`);
    migrateDeploy({ url: withDatabase(url!, scratchDb) } as Parameters<typeof migrateDeploy>[0], "all");
    scratch = new PrismaClient({ datasourceUrl: withDatabase(url!, scratchDb) });
    await seed(scratch);
  });
  after(async () => {
    await owner?.$executeRawUnsafe(`DELETE FROM audit_logs WHERE "targetId" = $1`, tag).catch(() => undefined);
    await owner?.$executeRawUnsafe(`DELETE FROM jobs WHERE "dedupeKey" LIKE $1`, `t:${tag}:%`).catch(() => undefined);
    await scratch?.$disconnect();
    await owner?.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${scratchDb} WITH (FORCE)`).catch(() => undefined);
    await owner?.$disconnect();
  });

  it("the four statements run in one transaction through Prisma and read the real tables", async () => {
    const q = await countQueries(() => readOpsRows());
    assert.equal(q.statements, 4);
    assert.equal(q.writes, 0);
    assert.equal(q.result.backups.length, 2);
    assert.equal(Number(q.result.backups[0]!.bytes), 18_200_000);
    assert.ok(Number(q.result.scheduler[0]!.backup_next) >= 1 && Number(q.result.scheduler[0]!.hk_next) >= 1);
    assert.ok(Number(q.result.db[0]!.mb) > 1);
  });

  it("an hour after a good backup with tonight's rows planned: no backup, storage or scheduler alert", async () => {
    const { out, sent, data } = await run(newestMs + H);
    assert.equal(data.backup.ageHours, 1);
    assert.equal(data.backup.plainBytes, 18_200_000);
    assert.equal(data.backup.previousPlainBytes, 18_000_000);
    assert.equal(data.backup.totalBytes, 3_100_000_000);
    assert.ok(data.scheduler.backupNext >= 1 && data.scheduler.housekeepingNext >= 1);
    assert.ok(data.dbMb > 1 && data.dbMb < 500);
    assert.equal(data.queueOldestSec ?? 0, 0, "nothing high-priority is queued in the scratch database");
    assert.deepEqual(sent, []);
    assert.equal(out.count, 0);
  });

  it("a BACKLOG job waiting for a month (the launch's enqueue-analysis backlog) is not a stale queue", async () => {
    await job(scratch, "HOUSEKEEPING", JOB_PRIORITY.BACKLOG, -30 * 86_400, "backlog");
    const after = await run(newestMs + H);
    // the queue read only looks at priority >= GAME_ENDED: the month-old BACKLOG row is invisible to it
    assert.equal(after.data.queueOldestSec ?? 0, 0, `queueOldestSec ${after.data.queueOldestSec}`);
    assert.ok(!after.sent.includes("queue_stale"));
  });

  it("a GAME_ENDED job 9 minutes old is not stale yet; past 10 minutes it is, and the wait is its own", async () => {
    await job(scratch, "HOUSEKEEPING", JOB_PRIORITY.GAME_ENDED, -9 * 60, "fresh");
    const fresh = await run(newestMs + H);
    assert.ok(!fresh.sent.includes("queue_stale"), "540 s is under the 600 s threshold");
    assert.ok(Math.abs((fresh.data.queueOldestSec ?? 0) - 540) <= 30, `queueOldestSec ${fresh.data.queueOldestSec}`);
    await scratch.$executeRawUnsafe(`DELETE FROM jobs WHERE "dedupeKey" = $1`, `t:${tag}:fresh`);
  });

  it("27 h later: backup_stale; a newer copy at 60 %: backup_shrunk; a waiting GAME_ENDED job past 10 min: queue_stale", async () => {
    assert.deepEqual((await run(newestMs + 27 * H)).sent, ["backup_stale"]);

    await backupRow(scratch, newestMs + 2 * H, 10_920_000, 3_100_000_000); // 60 % of 18.2 MB
    const shrunk = await run(newestMs + 3 * H);
    assert.deepEqual(shrunk.sent, ["backup_shrunk"]);

    await job(scratch, "HOUSEKEEPING", JOB_PRIORITY.GAME_ENDED, -11 * 60, "stale");
    const queue = await run(newestMs + 3 * H);
    assert.deepEqual([...queue.sent].sort(), ["backup_shrunk", "queue_stale"]);
    // the oldest wait is the inserted row's own 660 s (plus the seconds this case took)
    assert.ok(Math.abs((queue.data.queueOldestSec ?? 0) - 660) <= 30, `queueOldestSec ${queue.data.queueOldestSec}`);
  });
});
