// The worker's notification rows (phase-10 plan §6.3 `notifications`, §7.8 NOTIFY_*, §8.11): the batched insert every
// worker producer uses (reminders, weekly digest, REVIEW_READY from the analysis hook, and P10-WP5's export emails),
// the NOTIFY_DISPATCH drain row that wakes the dispatcher at a notification's `runAt`, and the drain's re-arm (one
// drain row at the earliest notification still pending, so a deferral, a retry or a lease that outlived a crash is
// always picked up again without a timer, D9).
//
// Every producer is idempotent: `notifications."dedupeKey"` is unique and the insert is `ON CONFLICT DO NOTHING`.
// Timestamps are `timestamp(3)` holding UTC (`NOW` from queue/claim).
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, notifyDrainDedupeKey } from "@repo/contracts/internal/jobs";
import type { NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { newGameRef } from "@repo/db/games";
import { enqueueJobSql } from "@repo/db/jobs";
import { fromPrisma, stmt, type Statement } from "../db/client";
import { NOW } from "../queue/claim";

export type DeliveryStatusName = "PENDING" | "SENT" | "SKIPPED" | "FAILED";

/** One notification row as a producer writes it. Title ≤ 120, body ≤ 300, url ≤ 300 (the columns). */
export interface NotificationInsert {
  userId: string;
  kind: NotificationKindName;
  dedupeKey: string;
  title: string;
  body: string;
  url: string | null;
  /** Template parameters (≤ 1 KB): `template`, ids, counts. Never an email address. */
  data: Record<string, unknown> | null;
  runAt: Date;
  pushStatus: DeliveryStatusName;
  emailStatus: DeliveryStatusName;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** A new notification reference (the cuid shape of `Ref`; the signed click carries it). */
export function newNotificationRef(nowMs: number): string {
  return newGameRef(nowMs);
}

/**
 * ONE statement for any number of rows: `INSERT … SELECT FROM unnest(…) ON CONFLICT ("dedupeKey") DO NOTHING`, returning
 * the rows it created (id, ref, dedupe key, runAt as epoch ms). A row whose both media are SKIPPED is the producer's
 * bug (nothing would ever be sent): it is refused here.
 */
export function insertNotificationsStatement(rows: readonly NotificationInsert[], nowMs: number): Statement {
  for (const r of rows) {
    if (r.pushStatus !== "PENDING" && r.emailStatus !== "PENDING") {
      throw new Error(`insertNotificationsStatement: ${r.kind} ${r.dedupeKey} has no pending medium`);
    }
    if (r.dedupeKey.length > 120) throw new Error(`insertNotificationsStatement: dedupe key too long (${r.dedupeKey.length})`);
    if (Number.isNaN(r.runAt.getTime())) throw new Error("insertNotificationsStatement: invalid runAt");
  }
  return stmt(
    `INSERT INTO notifications ("referenceId", "userId", kind, "dedupeKey", title, body, url, data, "runAt", "pushStatus", "emailStatus", "createdAt")
SELECT t.ref, t.uid, t.kind::"NotificationKind", t.dk, t.title, t.body, t.url, t.data,
       (t.run AT TIME ZONE 'UTC'), t.push::"DeliveryStatus", t.email::"DeliveryStatus", ${NOW}
  FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::jsonb[],
              $9::timestamptz[], $10::text[], $11::text[])
       AS t(ref, uid, kind, dk, title, body, url, data, run, push, email)
ON CONFLICT ("dedupeKey") DO NOTHING
RETURNING id::text AS id, "referenceId" AS ref, "userId"::text AS "userId", "dedupeKey",
          (extract(epoch FROM "runAt") * 1000)::float8 AS "runAtMs"`,
    [
      rows.map(() => newNotificationRef(nowMs)),
      rows.map((r) => r.userId),
      rows.map((r) => r.kind),
      rows.map((r) => r.dedupeKey),
      rows.map((r) => clip(r.title, 120)),
      rows.map((r) => clip(r.body, 300)),
      rows.map((r) => (r.url === null ? null : clip(r.url, 300))),
      rows.map((r) => (r.data === null ? null : JSON.stringify(r.data))),
      rows.map((r) => r.runAt.toISOString()),
      rows.map((r) => r.pushStatus),
      rows.map((r) => r.emailStatus),
    ],
  );
}

/**
 * The NOTIFY_DISPATCH drain of the notifications due at `runAt` (`notify-drain:<UTC minute>`, `raise` + revive DONE: a
 * drain that already ran for that minute runs again for a new row). Same row as the web's `notifyDispatchJobSql`.
 */
export function dispatchJobStatement(runAt: Date): Statement {
  return fromPrisma(
    enqueueJobSql({
      kind: "NOTIFY_DISPATCH",
      priority: JOB_PRIORITY.NOTIFY,
      payload: { v: 1, minute: runAt.toISOString().slice(0, 16) },
      dedupeKey: notifyDrainDedupeKey(runAt),
      runAt,
      maxAttempts: JOB_MAX_ATTEMPTS.NOTIFY_DISPATCH,
      onConflict: "raise",
      reviveDone: true,
    }),
  );
}

/**
 * The drain's re-arm (last statement of every drain and of every producer batch): one NOTIFY_DISPATCH row at the
 * earliest notification still pending after `now` (a quiet-hours deferral, a back-off, a budget deferral, a lease of a
 * drain that died). Index-only on `notifications_pending_idx`; inserts nothing when nothing is pending.
 */
export function rearmDispatchStatement(): Statement {
  return stmt(
    `WITH m AS (
  SELECT min("runAt") AS at FROM notifications
   WHERE ("pushStatus" = 'PENDING' OR "emailStatus" = 'PENDING') AND "runAt" > ${NOW}
), due AS (
  -- Rounded UP to the minute: the drain's key minute is then always later than the running drain's own (whose key
  -- minute is at or before now), so the re-arm never meets the RUNNING row it is written from.
  SELECT date_trunc('minute', m.at) + CASE WHEN m.at = date_trunc('minute', m.at) THEN interval '0' ELSE interval '1 minute' END AS at
    FROM m
)
INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", payload, "runAt", "maxAttempts")
SELECT 'NOTIFY_DISPATCH'::"JobKind", $1::smallint, 0,
       'notify-drain:' || to_char(due.at, 'YYYY-MM-DD"T"HH24:MI'),
       jsonb_build_object('v', 1, 'minute', to_char(due.at, 'YYYY-MM-DD"T"HH24:MI')),
       due.at, $2::smallint
  FROM due WHERE due.at IS NOT NULL
ON CONFLICT ("dedupeKey") DO UPDATE SET
  status = 'QUEUED'::"JobStatus", attempts = 0, "runAt" = EXCLUDED."runAt", "lockedBy" = NULL, "lockedAt" = NULL,
  "heartbeatAt" = NULL, "lastError" = NULL, result = NULL, "startedAt" = NULL, "finishedAt" = NULL
  WHERE jobs.status IN ('DONE', 'FAILED', 'CANCELLED')
RETURNING (extract(epoch FROM "runAt") * 1000)::float8 AS "runAtMs"`,
    [JOB_PRIORITY.NOTIFY, JOB_MAX_ATTEMPTS.NOTIFY_DISPATCH],
  );
}
