// P10 wave 1 against a real Postgres (phase-10 plan §13 WP0 task 0.5; build plan WP0-SCHEMA "worker boots with the
// stubs and claims none of the new kinds while account-v3 is off"): the worker boots with the `deps.account` group
// (/ready 200), its boot batch (reap + DAILY_PLAN with the five P10 slices) writes no row of a P10 kind, and with no
// producer running (account-v3 off) the I/O lane claims nothing of them. A row of each kind that does exist (written
// here as the producers will write them, through @repo/db's enqueue with the P10 dedupe keys and JOB_PRIORITY names)
// is claimed by the I/O lane and ended DONE `{ skipped: "not_built" }` by the stubs, never FAILED.
// Runs as replay_worker when TEST_WORKER_DATABASE_URL is set. Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import {
  JOB_MAX_ATTEMPTS,
  JOB_PRIORITY,
  P10_JOB_KINDS,
  accountPurgeDedupeKey,
  accountSyncDedupeKey,
  exportDedupeKey,
  milestonesDedupeKey,
  notifyDrainDedupeKey,
  pauseEdgeDedupeKey,
  r2SweepDedupeKey,
  remindersDedupeKey,
  weeklyDedupeKey,
  type P10JobKind,
} from "@repo/contracts/internal/jobs";
import { bootWorker, type RunningWorker } from "../../boot";
import { loadEnv, type WorkerEnv } from "../../config/env";
import { silentLogger } from "../../obs/log";
import { jobRow, makeUser, run, setupInt, skipInt, type IntEnv } from "../../testing/pg";

const k = () => randomBytes(32).toString("base64");
/**
 * The kinds whose real handlers replaced the stubs (P10-WP3A; P10-WP5: EXPORT_BUILD ends `no_export` without its
 * data_export_jobs row, ACCOUNT_PURGE `no_deletion` without its account_deletions row, R2_SWEEP `r2: "off"` without R2).
 */
const BUILT: ReadonlySet<string> = new Set([
  "MILESTONES_EVALUATE",
  "NOTIFY_DISPATCH",
  "NOTIFY_REMINDERS",
  "NOTIFY_WEEKLY",
  "EXPORT_BUILD",
  "ACCOUNT_PURGE",
  "R2_SWEEP",
]);
/**
 * P10-WP4: these call the web (INT-P2/P3, signed `wk`); this boot has no WEB_APP_URL, so the claim fails retryably and
 * the row goes back to QUEUED with the reason (pause-edge.int.test.ts runs them against a verifying web endpoint).
 */
const WEB_CALLS: ReadonlySet<string> = new Set(["MEMBERSHIP_PAUSE_EDGE", "BILLING_CUSTOMER_SYNC"]);

describe("P10 worker stubs (Postgres, ENGINE=fake)", { skip: skipInt }, () => {
  let env: IntEnv;
  let workerEnv: WorkerEnv;
  const ring = `wk:${k()},webwk:${k()},ws:${k()}`;
  const web = parseKeyRing(ring);

  before(async () => {
    env = await setupInt("p10stubs");
    workerEnv = loadEnv({
      APP_ENV: "test",
      IMPORT_PAUSED: "on",
      WORKER_DATABASE_URL: env.workerUrl,
      INTERNAL_API_SECRET: ring,
      ENGINE: "fake",
      WORKER_ID: "int-p10",
      PORT: "0",
      EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-p10-")), "evals.sqlite"),
    });
  });
  after(async () => {
    await env?.close();
  });

  async function until(check: () => Promise<boolean>, ms = 15_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("timed out");
  }

  const p10Rows = async () =>
    (
      await env.owner.query<{ kind: string; status: string }>(
        `SELECT kind::text AS kind, status::text AS status FROM ${env.schema}.jobs WHERE kind::text = ANY($1)`,
        [[...P10_JOB_KINDS]],
      )
    ).rows;

  async function kick(base: string, kinds: readonly string[]) {
    const body = JSON.stringify({ v: 1, reason: "test", kinds, runAt: new Date().toISOString() });
    const res = await fetch(`${base}/internal/analysis/kick`, {
      method: "POST",
      headers: {
        ...signInternal({ keys: web, kid: "webwk", method: "POST", path: "/internal/analysis/kick", body, nowMs: Date.now() }),
        "content-type": "application/json",
      },
      body,
    });
    assert.equal(res.status, 202);
  }

  it("boots with the account group, plans and claims no P10 row while none is produced, ends produced rows not_built", async () => {
    let worker: RunningWorker | null = await bootWorker(workerEnv, { log: silentLogger });
    try {
      const base = `http://127.0.0.1:${worker.port}`;
      await until(async () => ((await (await fetch(`${base}/ready`)).json()) as { draining: boolean }).draining === false);
      const ready = await fetch(`${base}/ready`);
      assert.equal(ready.status, 200);
      assert.deepEqual(await ready.json(), { ready: true, engine: "fake", evalCache: "open", draining: false });

      // account-v3 off: no producer wrote anything, the five P10 slices planned nothing, the lane claimed nothing.
      assert.deepEqual(await p10Rows(), [], "no P10 row after boot (DAILY_PLAN with the P10 slices)");
      await kick(base, P10_JOB_KINDS);
      await new Promise((r) => setTimeout(r, 500));
      assert.deepEqual(await p10Rows(), [], "a kick finds nothing of the P10 kinds to claim");

      // The rows the producers will write (flag on, waves 2-3), with their planned dedupe keys and priorities.
      const user = await makeUser(env.owner, "p10stub");
      const today = new Date().toISOString().slice(0, 10);
      const deletionId = `c${run}`.padEnd(25, "0").slice(0, 25);
      const rows: Record<P10JobKind, { priority: number; dedupeKey: string; payload: Record<string, unknown> }> = {
        MILESTONES_EVALUATE: { priority: JOB_PRIORITY.MILESTONES, dedupeKey: milestonesDedupeKey(user.id), payload: { v: 1, userId: user.id, trigger: "backfill", silent: true } },
        NOTIFY_DISPATCH: { priority: JOB_PRIORITY.NOTIFY, dedupeKey: notifyDrainDedupeKey(new Date()), payload: { v: 1, minute: new Date().toISOString().slice(0, 16) } },
        NOTIFY_REMINDERS: { priority: JOB_PRIORITY.NOTIFY, dedupeKey: remindersDedupeKey(today, 810), payload: { v: 1, day: today, minute: 810 } },
        NOTIFY_WEEKLY: { priority: JOB_PRIORITY.NOTIFY, dedupeKey: weeklyDedupeKey("Asia/Kolkata", "2026-W49"), payload: { v: 1, timeZone: "Asia/Kolkata", isoWeek: "2026-W49" } },
        MEMBERSHIP_PAUSE_EDGE: { priority: JOB_PRIORITY.PAUSE_EDGE, dedupeKey: pauseEdgeDedupeKey(user.id, "start", today), payload: { v: 1, userId: user.id, edge: "start" } },
        R2_SWEEP: { priority: JOB_PRIORITY.HOUSEKEEPING, dedupeKey: r2SweepDedupeKey(today), payload: { v: 1, day: today } },
        EXPORT_BUILD: { priority: JOB_PRIORITY.EXPORT_BUILD, dedupeKey: exportDedupeKey(user.id, today), payload: { v: 1, userId: user.id, exportRef: `cx${run}` } },
        ACCOUNT_PURGE: { priority: JOB_PRIORITY.ACCOUNT_PURGE, dedupeKey: accountPurgeDedupeKey(deletionId), payload: { v: 1, deletionId } },
        BILLING_CUSTOMER_SYNC: { priority: JOB_PRIORITY.ACCOUNT_SYNC, dedupeKey: accountSyncDedupeKey(user.id), payload: { v: 1, userId: user.id } },
      };
      const ids: string[] = [];
      for (const kind of P10_JOB_KINDS) {
        const r = rows[kind];
        const { rows: inserted } = await env.owner.query<{ id: string }>(
          `INSERT INTO ${env.schema}.jobs (kind, priority, "dedupeKey", "userId", payload, "runAt", "maxAttempts")
           VALUES ($1::"JobKind", $2, $3, $4::bigint, $5::jsonb, (now() AT TIME ZONE 'UTC') - interval '1 second', $6)
           RETURNING id::text AS id`,
          [kind, r.priority, r.dedupeKey, user.id, JSON.stringify(r.payload), JOB_MAX_ATTEMPTS[kind]],
        );
        ids.push(inserted[0]!.id);
      }
      await kick(base, P10_JOB_KINDS);
      await until(async () =>
        (await Promise.all(ids.map((id) => jobRow(env, id)))).every((j) => (WEB_CALLS.has(j.kind) ? j.attempts === 1 && j.status === "QUEUED" : j.status === "DONE")),
      );
      for (const id of ids) {
        const j = await jobRow(env, id);
        if (WEB_CALLS.has(j.kind)) {
          assert.equal(j.status, "QUEUED", j.kind);
          assert.equal(j.attempts, 1, j.kind);
          continue;
        }
        // P10-WP3A built the notification and milestone kinds: they end DONE with their own result; the rest are stubs.
        if (BUILT.has(j.kind)) assert.notDeepEqual(j.result, { skipped: "not_built" }, j.kind);
        else assert.deepEqual(j.result, { skipped: "not_built" }, j.kind);
        assert.equal(j.attempts, 1, j.kind);
        // Claimed by an I/O slot (`<workerId>-<6 chars>i<k>`), never the engine lane.
        assert.match(j.lockedBy ?? "", /^int-p10-[a-z0-9]{6}i[12]$/, j.kind);
      }

      await worker.shutdown();
      worker = null;
    } finally {
      await worker?.shutdown();
    }
  });
});
