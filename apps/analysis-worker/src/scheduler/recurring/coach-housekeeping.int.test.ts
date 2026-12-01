// The coach housekeeping slice against Postgres (phase-07 plan §12.1 `WK/src/jobs/housekeeping.coach.test.ts`, §7.8;
// task E3), inside a real HOUSEKEEPING job through the runner, as role replay_worker (TEST_WORKER_DATABASE_URL after
// replay_worker.p7.sql). The coach tables are this file's private copies (testing/pg.ts), so the retention and the
// sweep touch no other suite's rows; `users` is the real table, so the entitled count is compared with the web's rule
// in SQL (@repo/db countEntitledSql) on the same rows at the same moment. Checks:
//   - coach_messages older than 180 days deleted in batches of 5,000 (10,050 old rows: the batch, then after()'s two
//     more), younger kept;
//   - a STREAMING answer older than 90 s → FAILED, a fresh one and finished ones untouched;
//   - coach_usage_days / coach_spend_days / coach_review_text_days older than 400 days deleted;
//   - FIX-3 M8: a thread the retention emptied (no message, last message older than 180 days) deleted; an old thread
//     that still has a message, and a young empty one, kept;
//   - tomorrow's budget row = LEAST(max, GREATEST(floor, perMember × entitled)), the floor and the ceiling both bind,
//     re-running updates the row instead of adding one.
// Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { countEntitledSql } from "@repo/db/billing/entitled-sql";
import { housekeepingHandler } from "../../jobs/housekeeping";
import { runJob } from "../../jobs/runner";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { RecordingTelemetry } from "../../obs/telemetry";
import { claimJob } from "../../queue/claim";
import { RecordingEmitter } from "../../socket/emit";
import { realClock } from "../clock";
import { insertJob, jobRow, makeUser, setupInt, skipInt, type IntEnv } from "../../testing/pg";
import { budgetFor, coachHousekeeping, type CoachBudget } from "./coach-housekeeping";
import { housekeepingPlan } from "./housekeeping-plan";

const ME = "int-chk-00000001";

describe("coach housekeeping (Postgres, replay_worker)", { skip: skipInt }, () => {
  let env: IntEnv;
  before(async () => {
    env = await setupInt("chk");
  });
  after(async () => {
    await env?.close();
  });

  const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await env.owner.query(text, values)).rows as T[];

  async function housekeeping(budget: CoachBudget, day: string) {
    const hk = await insertJob(env, { kind: "HOUSEKEEPING", priority: JOB_PRIORITY.HOUSEKEEPING, maxAttempts: 2, dedupeKey: `housekeeping:${day}`, payload: { v: 1, day } });
    const clock = realClock();
    const job = await claimJob(env.db, ME, ["HOUSEKEEPING"], 1);
    assert.equal(job?.id, hk);
    const result = await runJob(job!, {
      db: env.db,
      clock,
      log: silentLogger,
      metrics: new Metrics({ workerId: ME, bootId: "00000001", version: "0", profile: "sf18-v1" }, clock.now()),
      telemetry: new RecordingTelemetry(),
      emitter: new RecordingEmitter(),
      me: ME,
      appEnv: "test",
      handlers: { HOUSEKEEPING: housekeepingHandler([coachHousekeeping(() => budget), housekeepingPlan]) },
      engine: null,
      evalCache: null,
      evalCacheMaxBytes: 0,
      lag: null,
      stopSignal: new AbortController().signal,
      isWatched: () => false,
      takeFault: () => null,
    });
    assert.equal(result, "done");
    assert.equal((await jobRow(env, hk)).status, "DONE");
  }

  const tomorrow = async () =>
    q<{ budget: string; n: number }>(
      `SELECT "budgetMicroUsd"::text AS budget, (SELECT count(*)::int FROM ${env.schema}.coach_spend_days) AS n
         FROM ${env.schema}.coach_spend_days WHERE day = (now() AT TIME ZONE 'UTC')::date + 1`,
    );

  it("retention in batches of 5,000, the STREAMING sweep, the 400-day prunes and tomorrow's budget", async () => {
    const u = await makeUser(env.owner, "chk");
    const msg = `INSERT INTO ${env.schema}.coach_messages ("referenceId", "threadId", "userId", role, kind, status, "createdAt")`;
    await q(
      `${msg} SELECT 'old' || g || '-' || $1, 1, $1::bigint, 'COACH', 'CHIP', 'COMPLETE', (now() AT TIME ZONE 'UTC') - interval '181 days' - g * interval '1 second'
         FROM generate_series(1, 10050) g`,
      [u.id],
    );
    await q(`${msg} SELECT 'new' || g || '-' || $1, 1, $1::bigint, 'COACH', 'CHIP', 'COMPLETE', (now() AT TIME ZONE 'UTC') - interval '179 days' FROM generate_series(1, 5) g`, [u.id]);
    const u2 = await makeUser(env.owner, "chk2");
    await q(`${msg} VALUES ('stale-${u.id}', 2, $1, 'COACH', 'TYPED', 'STREAMING', (now() AT TIME ZONE 'UTC') - interval '91 seconds')`, [u.id]);
    await q(`${msg} VALUES ('fresh-${u2.id}', 3, $1, 'COACH', 'TYPED', 'STREAMING', (now() AT TIME ZONE 'UTC') - interval '10 seconds')`, [u2.id]);
    for (const [t, cols] of [
      ["coach_usage_days", `("userId", day) VALUES (${u.id}, (now() AT TIME ZONE 'UTC')::date - 401), (${u.id}, (now() AT TIME ZONE 'UTC')::date - 399)`],
      ["coach_spend_days", `(day) VALUES ((now() AT TIME ZONE 'UTC')::date - 401), ((now() AT TIME ZONE 'UTC')::date - 399)`],
      ["coach_review_text_days", `("userId", day) VALUES (${u.id}, (now() AT TIME ZONE 'UTC')::date - 401), (${u.id}, (now() AT TIME ZONE 'UTC')::date - 399)`],
    ] as const) {
      await q(`INSERT INTO ${env.schema}.${t} ${cols}`);
    }

    // M8: thread ids 1 (holds the old and the young messages above), 2 and 3 (hold the stale/fresh rows), 4 (old, keeps
    // a young message), 5 (empty but young), 6 (empty and old: an earlier day's retention took its last message).
    const thread = `INSERT INTO ${env.schema}.coach_threads (id, "referenceId", "userId", kind, "subjectKey", "lastMessageAt")`;
    for (const [id, age] of [
      [1, "179 days"],
      [2, "200 days"],
      [3, "1 day"],
      [4, "400 days"],
      [5, "10 days"],
      [6, "181 days"],
    ] as const) {
      await q(
        `${thread} VALUES ($1::bigint, 'thr-' || $1::text || '-' || $2::text, $2::bigint, 'GENERAL', 'general-' || $1::text, (now() AT TIME ZONE 'UTC') - $3::interval)`,
        [id, u.id, age],
      );
    }
    await q(`${msg} VALUES ('keep4-${u.id}', 4, $1, 'COACH', 'CHIP', 'COMPLETE', (now() AT TIME ZONE 'UTC') - interval '10 days')`, [u.id]);

    const budget = { floorMicroUsd: 5_000_000, perMemberMicroUsd: 80_000, maxMicroUsd: 50_000_000 };
    const trips0 = env.db.counters.roundTrips;
    await housekeeping(budget, "2020-01-01");
    // claim + the day's batch + two backlog retention batches
    assert.equal(env.db.counters.roundTrips - trips0, 4);

    const counts = (
      await q<{ old: number; young: number; stale: string; fresh: string }>(
        `SELECT count(*) FILTER (WHERE "referenceId" LIKE 'old%')::int AS old, count(*) FILTER (WHERE "referenceId" LIKE 'new%')::int AS young,
                max(status::text) FILTER (WHERE "referenceId" LIKE 'stale-%') AS stale, max(status::text) FILTER (WHERE "referenceId" LIKE 'fresh-%') AS fresh
           FROM ${env.schema}.coach_messages`,
      )
    )[0]!;
    assert.deepEqual(counts, { old: 0, young: 5, stale: "FAILED", fresh: "STREAMING" });
    const usage = await q<{ age: number }>(`SELECT ((now() AT TIME ZONE 'UTC')::date - day) AS age FROM ${env.schema}.coach_usage_days`);
    assert.deepEqual(usage.map((r) => r.age), [399]);
    const rtd = await q<{ age: number }>(`SELECT ((now() AT TIME ZONE 'UTC')::date - day) AS age FROM ${env.schema}.coach_review_text_days`);
    assert.deepEqual(rtd.map((r) => r.age), [399]);
    // M8: only thread 6 (old and empty) goes; 2 and 4 are old but still hold a message; 1, 3 and 5 are young.
    const threads = await q<{ id: string }>(`SELECT id::text FROM ${env.schema}.coach_threads ORDER BY id`);
    assert.deepEqual(threads.map((r) => r.id), ["1", "2", "3", "4", "5"]);

    const entitled = (await q<{ n: number }>(countEntitledSql().text, countEntitledSql().values))[0]!.n;
    const row = (await tomorrow())[0]!;
    assert.equal(Number(row.budget), budgetFor(entitled, budget), `entitled members now: ${entitled}`);
    assert.equal(row.n, 2, "the 399-day row and tomorrow's");
  });

  it("the floor and the ceiling bind; a second run updates tomorrow's row in place", async () => {
    const entitled = (await q<{ n: number }>(countEntitledSql().text, countEntitledSql().values))[0]!.n;
    await housekeeping({ floorMicroUsd: 7_000_000, perMemberMicroUsd: 0, maxMicroUsd: null }, "2020-01-02");
    assert.equal(Number((await tomorrow())[0]!.budget), 7_000_000, "the floor");
    await housekeeping({ floorMicroUsd: 1, perMemberMicroUsd: 1_000_000_000, maxMicroUsd: 9_000_000 }, "2020-01-03");
    const row = (await tomorrow())[0]!;
    assert.equal(Number(row.budget), entitled > 0 ? 9_000_000 : 1, "the ceiling (or the floor without entitled members)");
    assert.equal(row.n, 2, "updated, not added");
  });
});
