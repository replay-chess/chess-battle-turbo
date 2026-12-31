/**
 * AD-2's queue read (LAUNCH_QUEUE_SQL) against a real Postgres (Docker, every migration). Skipped unless
 * TEST_DATABASE_URL is set; never point it at Neon. Jobs are written by the product's own enqueue (`enqueueJob` of
 * @repo/db/jobs) inside a transaction that is rolled back, so the shared test database keeps no row. Also proves that
 * replay_app (the web's role; TEST_APP_DATABASE_URL) may run the statement.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { JOB_PRIORITY, enqueueJob } from "@repo/db/jobs";
import { LAUNCH_QUEUE_SQL, readQueueHealth, type QueueReader, type QueueSample } from "./admin-health";

const url = process.env.TEST_DATABASE_URL;
const appUrl = process.env.TEST_APP_DATABASE_URL;

class Rollback extends Error {}

describe("admin-health queue read (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const now = () => new Date();

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    await db.$connect();
  });
  after(async () => {
    await db.$disconnect();
  });

  it("counts only due QUEUED jobs at priority >= 80 and ages the oldest like the worker's gauge", async () => {
    const run = Date.now().toString(36);
    let before: QueueSample | null = null;
    let after1: QueueSample | null = null;
    let after2: QueueSample | null = null;
    try {
      await db.$transaction(async (tx) => {
        const reader: QueueReader = async (sql, params) => (await tx.$queryRawUnsafe<QueueSample[]>(sql, ...params))[0]!;
        before = (await readQueueHealth(reader, now)).queued !== null ? await reader(LAUNCH_QUEUE_SQL, [80]) : null;
        const job = (priority: number, key: string, runAt?: Date) =>
          enqueueJob(tx, {
            kind: "ANALYZE_GAME",
            priority: priority as (typeof JOB_PRIORITY)[keyof typeof JOB_PRIORITY],
            payload: { v: 1, gameId: "1", gameRef: `d3-${key}`, reason: "opened" },
            dedupeKey: `d3-health:${run}:${key}`,
            // A moment in the past: "runAt" is a timestamp(3), so a row enqueued with the default now() inside this
            // transaction rounds up past the transaction's now() and is not due yet (true for the worker's read too).
            runAt: runAt ?? new Date(Date.now() - 2_000),
          });
        await job(JOB_PRIORITY.GAME_ENDED, "ended");
        await job(JOB_PRIORITY.USER_OPENED, "opened");
        await job(JOB_PRIORITY.BACKLOG, "backlog"); // below the band: not counted
        await job(JOB_PRIORITY.GAME_ENDED, "later", new Date(Date.now() + 3_600_000)); // not due: not counted
        after1 = await reader(LAUNCH_QUEUE_SQL, [80]);
        // Age one of ours by 20 minutes: the oldest due job drives the status.
        await tx.$executeRawUnsafe(`UPDATE jobs SET "createdAt" = now() - interval '20 minutes', "runAt" = now() - interval '20 minutes' WHERE "dedupeKey" = $1`, `d3-health:${run}:ended`);
        after2 = await reader(LAUNCH_QUEUE_SQL, [80]);
        const health = await readQueueHealth(reader, now);
        assert.equal(health.status, "backed_up");
        throw new Rollback("rollback");
      });
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
    assert.ok(before && after1 && after2);
    const b = before as QueueSample;
    assert.equal(Number((after1 as QueueSample).queued) - Number(b.queued), 2);
    // now() is the transaction's start in both statements, so the aged job is exactly 1,200 s old, except that
    // "createdAt"/"runAt" are timestamp(3): storing now() - 20 min rounds to the millisecond, half the time upwards,
    // which reads as up to 0.5 ms under 1,200 s.
    const oldest = Number((after2 as QueueSample).oldestSec);
    assert.ok(oldest > 1_200 - 0.001 && oldest < 1_300, `oldestSec ${oldest}`);
    const left = await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM jobs WHERE "dedupeKey" LIKE $1`, `d3-health:${run}:%`);
    assert.equal(left[0]!.n, 0, "the transaction left no row");
  });

  it("replay_app (the web's role) can run the statement", { skip: appUrl ? false : "TEST_APP_DATABASE_URL not set" }, async () => {
    const app = new PrismaClient({ datasourceUrl: appUrl });
    try {
      const reader: QueueReader = async (sql, params) => (await app.$queryRawUnsafe<QueueSample[]>(sql, ...params))[0]!;
      const h = await readQueueHealth(reader, now);
      assert.notEqual(h.status, "unknown", h.detail ?? "");
      assert.equal(typeof h.queued, "number");
    } finally {
      await app.$disconnect();
    }
  });
});
