/**
 * The P10 job rows (phase-10 plan §7.8; build plan WP0-SCHEMA) against a real Postgres with every migration: each
 * builder writes its kind with the planned dedupe key, JOB_PRIORITY name, payload and attempts; the conflict rules
 * (keep, the dispatch drain revived after DONE, the MILESTONES_EVALUATE debounce, the purge requeue) hold on real rows;
 * kickAt sends one signed kick naming only the I/O kinds, with the job's runAt.
 *
 * Users are written by the product's onboarding path shape (the users columns the Clerk webhook writes); jobs rows by
 * the builders under test. Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres ONLY: never Neon.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { parseKeyRing, verifyInternal } from "@repo/contracts/internal/auth";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { KICK_PATH, KickBodyV1 } from "@repo/contracts/internal/kick";
import { PrismaClient } from "@repo/db";
import { setKickTransport } from "@/lib/services/analysis/kick";
import { installTestDeps } from "../../test/helpers/route-harness";
import {
  MILESTONES_DEBOUNCE_MS,
  accountPurgeJobSql,
  accountSyncJobSql,
  exportBuildJobSql,
  kickAt,
  milestonesJobSql,
  notifyDispatchJobSql,
  notifyRemindersJobSql,
  pauseEdgeJobSql,
  r2SweepJobSql,
  runJobSql,
} from "./jobs.server";

const url = process.env.TEST_DATABASE_URL;
const k = () => randomBytes(32).toString("base64");

describe("P10 job rows (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let userId: bigint;
  // A far-future base so these keys never meet another suite's rows (the jobs table is shared).
  const base = new Date(Date.UTC(2031, 0, 1 + (Date.now() % 3000), 9, 0, 0));
  const created: bigint[] = [];

  const row = async (id: bigint) =>
    (
      await db.$queryRaw<
        { kind: string; status: string; priority: number; dedupeKey: string; payload: Record<string, unknown>; attempts: number; maxAttempts: number; runAt: Date; userId: bigint | null }[]
      >`SELECT kind::text AS kind, status::text AS status, priority, "dedupeKey", payload, attempts, "maxAttempts", "runAt", "userId" FROM jobs WHERE id = ${id}`
    )[0]!;

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    const u = await db.user.create({
      data: { googleId: `p10jobs-${run}`, email: `p10jobs-${run}@example.test`, name: "P10 Jobs", code: `J${run}`.slice(0, 12).toUpperCase() },
      select: { id: true },
    });
    userId = u.id;
  });
  after(async () => {
    if (created.length) await db.$executeRaw`DELETE FROM jobs WHERE id = ANY(${created}::bigint[])`;
    await db.user.delete({ where: { id: userId } }).catch(() => undefined);
    await db.$disconnect();
  });

  async function insert(sql: Parameters<typeof runJobSql>[1]) {
    const j = await runJobSql(db, sql);
    if (j) created.push(j.id);
    return j;
  }

  it("each builder writes its kind, key, priority, payload and attempt cap; `keep` kinds insert once", async () => {
    const day = base.toISOString().slice(0, 10);
    const cases = [
      { sql: () => notifyRemindersJobSql(810, base), kind: "NOTIFY_REMINDERS", key: `rem:${day}:810`, prio: JOB_PRIORITY.NOTIFY, payload: { v: 1, day, minute: 810 } },
      { sql: () => exportBuildJobSql(userId, `cx${run}`, base), kind: "EXPORT_BUILD", key: `export:${userId}:${day}`, prio: JOB_PRIORITY.EXPORT_BUILD, payload: { v: 1, userId: String(userId), exportRef: `cx${run}` } },
      { sql: () => pauseEdgeJobSql(userId, "end", base), kind: "MEMBERSHIP_PAUSE_EDGE", key: `pause:${userId}:end:${day}`, prio: JOB_PRIORITY.PAUSE_EDGE, payload: { v: 1, userId: String(userId), edge: "end" } },
      { sql: () => r2SweepJobSql(base), kind: "R2_SWEEP", key: `cron:R2_SWEEP:${day}`, prio: JOB_PRIORITY.HOUSEKEEPING, payload: { v: 1, day } },
    ] as const;
    for (const c of cases) {
      const j = await insert(c.sql());
      assert.ok(j?.created, c.kind);
      const r = await row(j.id);
      assert.equal(r.kind, c.kind);
      assert.equal(r.dedupeKey, c.key);
      assert.equal(r.priority, c.prio);
      assert.deepEqual(r.payload, c.payload);
      assert.equal(r.maxAttempts, JOB_MAX_ATTEMPTS[c.kind]);
      assert.equal(r.status, "QUEUED");
      assert.equal(r.runAt.getTime(), base.getTime());
      assert.equal(await runJobSql(db, c.sql()), null, `${c.kind}: a second upsert keeps the row`);
    }
  });

  it("NOTIFY_DISPATCH: one drain per runAt minute, revived after it ran", async () => {
    const at = new Date(base.getTime() + 5 * 60_000 + 12_000);
    const j = (await insert(notifyDispatchJobSql(at)))!;
    const r = await row(j.id);
    assert.equal(r.dedupeKey, `notify-drain:${at.toISOString().slice(0, 16)}`);
    assert.equal(r.priority, JOB_PRIORITY.NOTIFY);
    const again = await runJobSql(db, notifyDispatchJobSql(new Date(at.getTime() + 30_000)));
    assert.equal(again?.id, j.id, "same minute, same row");
    assert.equal(again?.created, false);
    await db.$executeRaw`UPDATE jobs SET status = 'DONE', attempts = 1, "finishedAt" = now() WHERE id = ${j.id}`;
    const revived = await runJobSql(db, notifyDispatchJobSql(at));
    assert.equal(revived?.status, "QUEUED", "a new notification for a drained minute re-arms the drain");
    assert.equal(revived?.attempts, 0);
  });

  it("MILESTONES_EVALUATE: debounced on one row, silent only if every trigger was, rerun while RUNNING, re-armed after", async () => {
    const t0 = new Date(base.getTime() + 3_600_000);
    const first = (await insert(milestonesJobSql(userId, "backfill", { now: t0, silent: true })))!;
    let r = await row(first.id);
    assert.equal(r.dedupeKey, `ms:${userId}`);
    assert.equal(r.priority, JOB_PRIORITY.MILESTONES);
    assert.equal(r.runAt.getTime(), t0.getTime() + MILESTONES_DEBOUNCE_MS);
    assert.deepEqual(r.payload, { v: 1, userId: String(userId), trigger: "backfill", silent: true });

    const t1 = new Date(t0.getTime() + 30_000);
    const second = await runJobSql(db, milestonesJobSql(userId, "analysis", { now: t1 }));
    assert.equal(second?.id, first.id);
    r = await row(first.id);
    assert.equal(r.runAt.getTime(), t1.getTime() + MILESTONES_DEBOUNCE_MS, "the later trigger pushes runAt (GREATEST)");
    assert.equal(r.payload.silent, false, "a non-silent trigger wins");
    assert.equal(r.payload.trigger, "analysis");
    await runJobSql(db, milestonesJobSql(userId, "session", { now: t0 }));
    assert.equal((await row(first.id)).runAt.getTime(), t1.getTime() + MILESTONES_DEBOUNCE_MS, "an earlier trigger never pulls it forward");

    await db.$executeRaw`UPDATE jobs SET status = 'RUNNING', attempts = 1, "lockedBy" = 'int-p10-abcdefi1', "lockedAt" = now() WHERE id = ${first.id}`;
    await runJobSql(db, milestonesJobSql(userId, "import", { now: t1 }));
    r = await row(first.id);
    assert.equal(r.status, "RUNNING");
    assert.equal(r.payload.rerun, true, "a RUNNING row is flagged to run again");

    await db.$executeRaw`UPDATE jobs SET status = 'DONE', "finishedAt" = now() WHERE id = ${first.id}`;
    const t2 = new Date(t1.getTime() + 600_000);
    const rearmed = await runJobSql(db, milestonesJobSql(userId, "backstop", { now: t2 }));
    assert.equal(rearmed?.status, "QUEUED");
    assert.equal(rearmed?.attempts, 0);
    r = await row(first.id);
    assert.deepEqual(r.payload, { v: 1, userId: String(userId), trigger: "backstop" });
    assert.equal(r.runAt.getTime(), t2.getTime() + MILESTONES_DEBOUNCE_MS);
  });

  it("ACCOUNT_PURGE and the customer sync requeue a finished row; the purge row carries no userId", async () => {
    const deletionId = `c${run}`.padEnd(25, "0").slice(0, 25);
    const p = (await insert(accountPurgeJobSql(deletionId, base)))!;
    let r = await row(p.id);
    assert.equal(r.dedupeKey, `purge:${deletionId}`);
    assert.equal(r.priority, JOB_PRIORITY.ACCOUNT_PURGE);
    assert.equal(r.userId, null);
    assert.equal(r.maxAttempts, 10);
    await db.$executeRaw`UPDATE jobs SET status = 'FAILED', attempts = 10 WHERE id = ${p.id}`;
    const later = new Date(base.getTime() + 6 * 3_600_000);
    const again = await runJobSql(db, accountPurgeJobSql(deletionId, later));
    assert.equal(again?.status, "QUEUED");
    r = await row(p.id);
    assert.equal(r.attempts, 0);
    assert.equal(r.runAt.getTime(), later.getTime());

    const s = (await insert(accountSyncJobSql(userId, base)))!;
    r = await row(s.id);
    assert.equal(r.kind, "BILLING_CUSTOMER_SYNC");
    assert.equal(r.dedupeKey, `billingcust:${userId}`);
    assert.equal(r.priority, JOB_PRIORITY.ACCOUNT_SYNC);
  });

  it("kickAt: one signed kick (webwk) naming only the reason's I/O kinds, with the runAt", async () => {
    const webwk = k();
    const kicks: { url: string; body: string; headers: Record<string, string> }[] = [];
    const t = installTestDeps({ clock: Date.now() });
    const prevUrl = process.env.ANALYSIS_WORKER_URL;
    const prevSecret = process.env.INTERNAL_API_SECRET;
    process.env.ANALYSIS_WORKER_URL = "http://analysis-worker.test:3003";
    process.env.INTERNAL_API_SECRET = `web:${k()},webwk:${webwk}`;
    const restore = setKickTransport(async (target, init) => {
      kicks.push({ url: target, body: String(init.body), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
    });
    try {
      const at = new Date(base.getTime() + 120_000);
      const res = await kickAt(at, "notify");
      assert.deepEqual(res, { ok: true, status: 202 });
      await kickAt(at, "purge");
      assert.equal(kicks.length, 2);
      assert.equal(kicks[0]!.url, `http://analysis-worker.test:3003${KICK_PATH}`);
      const body = KickBodyV1.parse(JSON.parse(kicks[0]!.body));
      assert.deepEqual(body, { v: 1, reason: "notify", kinds: ["NOTIFY_DISPATCH", "NOTIFY_REMINDERS"], runAt: at.toISOString() });
      assert.deepEqual(KickBodyV1.parse(JSON.parse(kicks[1]!.body)).kinds, ["ACCOUNT_PURGE"]);
      const verified = verifyInternal({
        keys: parseKeyRing(`webwk:${webwk}`),
        method: "POST",
        path: KICK_PATH,
        body: kicks[0]!.body,
        headers: kicks[0]!.headers,
        nowMs: Date.now(),
      });
      assert.equal(verified.ok, true);
    } finally {
      restore();
      t.restore();
      process.env.ANALYSIS_WORKER_URL = prevUrl;
      process.env.INTERNAL_API_SECRET = prevSecret;
    }
  });
});
