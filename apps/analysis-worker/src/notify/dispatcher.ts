// The notification drain (phase-10 plan §7.8 NOTIFY_DISPATCH, §8.11 "Dispatch rules", D17): claims due rows of
// `notifications_pending_idx` with `FOR UPDATE SKIP LOCKED` (two drains never take the same row) and leases them (runAt
// = now + 5 min, attempts + 1), sends every pending medium, and settles each row in one batch:
//
//   push   every enabled device of the member (TEST: only the device that asked), web-push concurrency 10; 201 → SENT
//          (device failures 0, lastSuccessAt); 404/410 → the device is deleted; 413 → the body is truncated and sent
//          once more; 429/5xx → back-off (60 s, 5 min, 15 min, 1 h) and a failure counted; 5 consecutive failures →
//          the device is disabled (`disabledAt`). A row is SENT when at least one device accepted it. A device of a
//          transport without keys here (APNs, FCM: notify/sender.ts) is left alone, and a fault of our own (a refused
//          credential, no connection to Apple or Google) is tried again without counting against the device.
//   email  the address only from `notification_recipient_email(id)` (the worker cannot read users.email), the daily
//          budget reserved in the same round trip (bulk ≤ 70, transactional ≤ 90, bulk paused at 2,900 a month); over
//          budget → a bulk email waits 24 h, a transactional one retries in 1 h and reports an error; a 5xx/network
//          failure → back-off (60 s, 10 min, 1 h); a 4xx → FAILED.
//   both   quiet hours `[22:00, 08:00)` local defer the media the table marks (to 08:00 local, no attempt used);
//          NOTIFY_SENDING=off marks every pending medium SKIPPED "sending_off"; TRIAL_ENDING is re-checked at send
//          time (§8.17: a cancelled or finished trial is SKIPPED "no_longer_trialing"); a row is tried 4 times at most.
//
// The drain ends with the re-arm (notify/rows.ts): one NOTIFY_DISPATCH row at the earliest notification still pending,
// so every deferral, back-off and an expired lease is picked up again without a timer (D9).
import {
  EMAIL_BUDGET_BULK as BULK_LIMIT,
  EMAIL_BUDGET_TOTAL as TOTAL_LIMIT,
  type NotificationKindName,
  type PushTransport,
} from "@repo/contracts/http/notifications.plain";
import { isBulkEmail, pushOutcome, type Medium } from "@repo/domain/notify/dispatch-rules";
import { overBudgetAction } from "@repo/domain/notify/email-budget";
import { quietHoursDecision } from "@repo/domain/notify/quiet-hours";
import { trialSendDecision } from "@repo/domain/notify/trial-ending";
import type { AccountSettings, AppEnvName } from "../config/env";
import { idStr, num, stmt, type Db, type Row, type Statement } from "../db/client";
import type { Logger } from "../obs/log";
import type { ProductEvents } from "../obs/posthog";
import type { Telemetry } from "../obs/telemetry";
import { monthBulkExhausted, monthTotalStatement, releaseEmailStatement } from "./budget";
import { notificationEmail } from "./email";
import { rearmDispatchStatement, type DeliveryStatusName } from "./rows";
import type { EmailTransport } from "./transport";
import type { PushContent, PushDevice, PushSender } from "./webpush";

/** Rows per claim. */
export const DRAIN_BATCH = 100;
/** A claimed row is leased this long (a drain that dies leaves it to the re-arm after the lease). */
export const DRAIN_LEASE_MS = 5 * 60_000;
/** A row is tried this many times at most (§7.8 "per row: 4 attempts"). */
export const ROW_MAX_ATTEMPTS = 4;
/** Email back-off after the 1st, 2nd and 3rd failed attempt (§7.8: 60 s, 10 min, 1 h). */
export const EMAIL_RETRY_SEC = [60, 600, 3600] as const;
/** The next try after a fault of our own (docs/native R9): at most ROW_MAX_ATTEMPTS of them. */
export const PUSH_OURS_RETRY_SEC = 5 * 60;
/** web-push concurrency (§9.6). */
export const PUSH_CONCURRENCY = 10;
/** Claims per drain before it hands over (the re-arm schedules the rest at once). */
export const DRAIN_MAX_BATCHES = 20;

export interface DrainDeps {
  db: Db;
  settings: AccountSettings;
  appEnv: AppEnvName;
  transport: EmailTransport;
  /** null = push is not configured (no transport's keys or no PUSH_CLICK_SECRET): pending pushes are SKIPPED. */
  push: PushSender | null;
  log: Logger;
  telemetry: Telemetry;
  /** PostHog server events (plan §10.1): `notification_sent {kind, channel, lagSec}` / `notification_failed {kind, channel, code}` per settled medium. */
  events?: ProductEvents | null;
  now: () => number;
  signal: AbortSignal;
  /** The job's lock guard, first in every settle batch (the job still belongs to this worker). */
  guard: Statement | null;
  /**
   * Test seam only (never set by boot): drain only these members' rows, so parallel integration files sharing one
   * database never take each other's notifications.
   */
  scopeUserIds?: readonly string[] | null;
  /**
   * FIX-1 (plan §8.11; verify-1 M7): which members have a live socket. A REVIEW_READY row of an online member is
   * SKIPPED "online" (they see the review land on the site). Absent: nobody is online.
   */
  online?: ((userRefs: readonly string[]) => Promise<Set<string>>) | null;
}

export interface DrainStats {
  claimed: number;
  pushSent: number;
  pushFailed: number;
  emailSent: number;
  emailFailed: number;
  deferred: number;
  skipped: number;
  devicesDeleted: number;
  devicesDisabled: number;
}

interface Claimed {
  id: string;
  ref: string;
  kind: NotificationKindName;
  title: string;
  body: string;
  url: string | null;
  data: Record<string, unknown> | null;
  pushStatus: DeliveryStatusName;
  emailStatus: DeliveryStatusName;
  attempts: number;
  /** The row's `runAt` before this claim leased it: when it was due (planned minute, deferral end or retry time). */
  dueAtMs: number;
  userId: string;
  userRef: string;
  name: string | null;
  isActive: boolean;
  timeZone: string;
  quietEnabled: boolean;
}

const ts = (ms: number) => new Date(ms).toISOString();

/** The claim: due pending rows, oldest first, locked and leased in one statement, with the member's zone and name. */
export function claimStatement(nowMs: number, limit = DRAIN_BATCH, scopeUserIds: readonly string[] | null = null): Statement {
  return stmt(
    `WITH c AS (
  SELECT id, "runAt" AS due FROM notifications
   WHERE ("pushStatus" = 'PENDING' OR "emailStatus" = 'PENDING') AND "runAt" <= ($1::timestamptz AT TIME ZONE 'UTC')
     AND ($4::bigint[] IS NULL OR "userId" = ANY($4::bigint[]))
   ORDER BY "runAt", id
   LIMIT $3
   FOR UPDATE SKIP LOCKED
)
UPDATE notifications n
   SET attempts = n.attempts + 1, "runAt" = ($2::timestamptz AT TIME ZONE 'UTC')
  FROM c JOIN users u ON TRUE LEFT JOIN user_settings s ON s."userId" = u.id
 WHERE n.id = c.id AND u.id = n."userId"
RETURNING n.id::text AS id, n."referenceId" AS ref, n.kind::text AS kind, n.title, n.body, n.url, n.data,
          n."pushStatus"::text AS "pushStatus", n."emailStatus"::text AS "emailStatus", n.attempts,
          (extract(epoch FROM c.due) * 1000)::float8 AS "dueAtMs",
          u.id::text AS "userId", u."referenceId" AS "userRef", u.name, u."isActive", u."timeZone",
          s.prefs -> 'notifications' -> 'quietHours' ->> 'enabled' AS "quietEnabled"`,
    [ts(nowMs), ts(nowMs + DRAIN_LEASE_MS), limit, scopeUserIds ? [...scopeUserIds] : null],
  );
}

function toClaimed(r: Row): Claimed {
  return {
    id: idStr(r.id),
    ref: String(r.ref),
    kind: String(r.kind) as NotificationKindName,
    title: String(r.title ?? ""),
    body: String(r.body ?? ""),
    url: typeof r.url === "string" ? r.url : null,
    data: r.data && typeof r.data === "object" ? (r.data as Record<string, unknown>) : null,
    pushStatus: String(r.pushStatus) as DeliveryStatusName,
    emailStatus: String(r.emailStatus) as DeliveryStatusName,
    attempts: num(r.attempts),
    dueAtMs: num(r.dueAtMs),
    userId: idStr(r.userId),
    userRef: String(r.userRef),
    name: typeof r.name === "string" ? r.name : null,
    isActive: r.isActive === true,
    timeZone: typeof r.timeZone === "string" && r.timeZone ? r.timeZone : "UTC",
    quietEnabled: r.quietEnabled !== "false",
  };
}

/** The enabled devices of these members. */
export function devicesStatement(userIds: readonly string[]): Statement {
  return stmt(
    `SELECT id::text AS id, "referenceId" AS ref, "userId"::text AS "userId", endpoint, transport, p256dh, auth, "apnsEnv", "appId", failures
       FROM push_subscriptions WHERE "userId" = ANY($1::bigint[]) AND "disabledAt" IS NULL ORDER BY id`,
    [userIds],
  );
}

/** TRIAL_ENDING's send-time re-read (§8.17): the trial dates, the cancellation and the plan charged at the trial end. */
export function trialStatement(userIds: readonly string[]): Statement {
  return stmt(
    `SELECT id::text AS "userId", (extract(epoch FROM "trialStartedAt") * 1000)::float8 AS "trialStartedAtMs",
            (extract(epoch FROM "trialEndsAt") * 1000)::float8 AS "trialEndsAtMs", "cancelAtPeriodEnd", "planInterval",
            "scheduledPlanKey"
       FROM users WHERE id = ANY($1::bigint[])`,
    [userIds],
  );
}

/** The recipient and the budget reservation, one round trip (no address → nothing reserved). */
export function recipientAndReserveStatements(notificationId: string, isBulk: boolean): Statement[] {
  return [
    stmt(`SELECT notification_recipient_email($1::bigint) AS email`, [notificationId]),
    {
      ...stmt(
        `INSERT INTO email_budget_days (day, total, bulk)
SELECT (now() AT TIME ZONE 'UTC')::date, 1, $1::int WHERE notification_recipient_email($2::bigint) IS NOT NULL
ON CONFLICT (day) DO UPDATE SET total = email_budget_days.total + 1, bulk = email_budget_days.bulk + EXCLUDED.bulk
WHERE email_budget_days.total < CASE WHEN EXCLUDED.bulk = 1 THEN $3::int ELSE $4::int END
RETURNING total`,
        [isBulk ? 1 : 0, notificationId, BULK_LIMIT, TOTAL_LIMIT],
      ),
      retry: "never",
    },
  ];
}
interface Settled {
  id: string;
  push: DeliveryStatusName;
  email: DeliveryStatusName;
  runAtMs: number;
  attempts: number;
  error: string | null;
  sent: boolean;
  emailRecord: unknown;
}

interface DeviceChange {
  id: string;
  failures: number;
  ok: boolean;
  disable: boolean;
}

export function settleStatement(rows: readonly Settled[], nowMs: number): Statement {
  return stmt(
    `UPDATE notifications n
    SET "pushStatus" = t.push::"DeliveryStatus", "emailStatus" = t.email::"DeliveryStatus",
        "runAt" = (t.run AT TIME ZONE 'UTC'), attempts = t.attempts, "lastError" = t.err,
        "sentAt" = COALESCE(n."sentAt", CASE WHEN t.sent THEN ($9::timestamptz AT TIME ZONE 'UTC') END),
        data = CASE WHEN t.rec IS NULL THEN n.data ELSE COALESCE(n.data, '{}'::jsonb) || jsonb_build_object('email', t.rec) END
   FROM unnest($1::bigint[], $2::text[], $3::text[], $4::timestamptz[], $5::int[], $6::text[], $7::boolean[], $8::jsonb[])
        AS t(id, push, email, run, attempts, err, sent, rec)
  WHERE n.id = t.id
RETURNING n.id::text AS id`,
    [
      rows.map((r) => r.id),
      rows.map((r) => r.push),
      rows.map((r) => r.email),
      rows.map((r) => ts(r.runAtMs)),
      rows.map((r) => r.attempts),
      rows.map((r) => (r.error ? r.error.slice(0, 300) : null)),
      rows.map((r) => r.sent),
      rows.map((r) => (r.emailRecord ? JSON.stringify(r.emailRecord) : null)),
      ts(nowMs),
    ],
  );
}

export function deviceChangesStatement(changes: readonly DeviceChange[], nowMs: number): Statement {
  return stmt(
    `UPDATE push_subscriptions p
    SET failures = t.f,
        "lastSuccessAt" = CASE WHEN t.ok THEN ($5::timestamptz AT TIME ZONE 'UTC') ELSE p."lastSuccessAt" END,
        "disabledAt" = CASE WHEN t.dis THEN COALESCE(p."disabledAt", ($5::timestamptz AT TIME ZONE 'UTC')) ELSE p."disabledAt" END
   FROM unnest($1::bigint[], $2::int[], $3::boolean[], $4::boolean[]) AS t(id, f, ok, dis)
  WHERE p.id = t.id
RETURNING p.id::text AS id`,
    [changes.map((c) => c.id), changes.map((c) => c.failures), changes.map((c) => c.ok), changes.map((c) => c.disable), ts(nowMs)],
  );
}

export function deleteDevicesStatement(ids: readonly string[]): Statement {
  return stmt(`DELETE FROM push_subscriptions WHERE id = ANY($1::bigint[]) RETURNING id::text AS id`, [ids]);
}

/** Runs `work` over `items` with at most `n` in flight. */
async function pool<T>(items: readonly T[], n: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await work(item);
    }
  });
  await Promise.all(runners);
}

const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

interface PushJob {
  row: Claimed;
  device: PushDevice;
}

interface MediumResult {
  status: DeliveryStatusName;
  /** When the medium is still PENDING: the next try. */
  retryAtMs: number | null;
  error: string | null;
  /** True when a send was attempted (a deferral uses no attempt). */
  attempted: boolean;
  record?: unknown;
}

/**
 * One drain: claim → send → settle, until fewer rows than a batch were claimed (or the batch budget is used), then the
 * re-arm. Returns what happened, for the job result and the logs.
 */
export async function drainNotifications(deps: DrainDeps): Promise<DrainStats> {
  const stats: DrainStats = {
    claimed: 0,
    pushSent: 0,
    pushFailed: 0,
    emailSent: 0,
    emailFailed: 0,
    deferred: 0,
    skipped: 0,
    devicesDeleted: 0,
    devicesDisabled: 0,
  };
  for (let batch = 0; batch < DRAIN_MAX_BATCHES; batch++) {
    if (deps.signal.aborted) break;
    const nowMs = deps.now();
    const [claimRows, monthRows] = await deps.db.batch([claimStatement(nowMs, DRAIN_BATCH, deps.scopeUserIds ?? null), monthTotalStatement()]);
    const claimed = (claimRows ?? []).map(toClaimed);
    stats.claimed += claimed.length;
    if (claimed.length === 0) break;
    await settleBatch(deps, claimed, monthBulkExhausted(monthRows), stats);
    if (claimed.length < DRAIN_BATCH) break;
  }
  await deps.db.batch([...(deps.guard ? [deps.guard] : []), rearmDispatchStatement()]);
  // §10.2 `notify.queue.depth`: the rows that were due when this drain ran (what it claimed).
  deps.telemetry.metric("gauge", "notify.queue.depth", stats.claimed);
  return stats;
}

async function settleBatch(deps: DrainDeps, claimed: Claimed[], monthExhausted: boolean, stats: DrainStats): Promise<void> {
  const nowMs = deps.now();
  const now = new Date(nowMs);
  const userIds = [...new Set(claimed.map((c) => c.userId))];
  const needsDevices = claimed.some((c) => c.pushStatus === "PENDING");
  const needsTrial = claimed.some((c) => c.kind === "TRIAL_ENDING");
  const reads = await deps.db.batch([
    ...(needsDevices ? [devicesStatement(userIds)] : []),
    ...(needsTrial ? [trialStatement(userIds)] : []),
  ]);
  const deviceRows = needsDevices ? (reads[0] ?? []) : [];
  const trialRows = needsTrial ? (reads[needsDevices ? 1 : 0] ?? []) : [];
  const devicesOf = new Map<string, (PushDevice & { ref: string })[]>();
  for (const d of deviceRows) {
    const list = devicesOf.get(idStr(d.userId)) ?? [];
    list.push({
      id: idStr(d.id),
      ref: String(d.ref),
      endpoint: String(d.endpoint),
      transport: String(d.transport) as PushTransport,
      p256dh: textOrNull(d.p256dh),
      auth: textOrNull(d.auth),
      apnsEnv: textOrNull(d.apnsEnv) as PushDevice["apnsEnv"],
      appId: textOrNull(d.appId),
      failures: num(d.failures),
    });
    devicesOf.set(idStr(d.userId), list);
  }
  const trialOf = new Map(trialRows.map((t) => [idStr(t.userId), t]));
  const reviewReady = claimed.filter((c) => c.kind === "REVIEW_READY" && c.data?.longWait !== true).map((c) => c.userRef);
  const online = reviewReady.length && deps.online ? await deps.online(reviewReady) : new Set<string>();

  const settled = new Map<string, Settled>();
  const results = new Map<string, { push?: MediumResult; email?: MediumResult }>();
  const skipAll = (row: Claimed, reason: string) => {
    results.set(row.id, {
      ...(row.pushStatus === "PENDING" ? { push: { status: "SKIPPED", retryAtMs: null, error: reason, attempted: false } } : {}),
      ...(row.emailStatus === "PENDING" ? { email: { status: "SKIPPED", retryAtMs: null, error: reason, attempted: false } } : {}),
    });
  };

  // 1. The row-level checks (kill switch, account, trial), then the quiet-hours deferrals.
  const pushJobs: PushJob[] = [];
  const emailRows: Claimed[] = [];
  for (const row of claimed) {
    if (!deps.settings.sending) {
      skipAll(row, "sending_off");
      continue;
    }
    if (!row.isActive) {
      skipAll(row, "inactive");
      continue;
    }
    // §8.11: a member on the site gets a quick review live; a long wait (`data.longWait`) is sent anyway (verify-2 M5).
    if (row.kind === "REVIEW_READY" && online.has(row.userRef) && row.data?.longWait !== true) {
      skipAll(row, "online");
      continue;
    }
    if (row.kind === "TRIAL_ENDING") {
      const t = trialOf.get(row.userId);
      const decision = trialSendDecision(
        t
          ? {
              trialStartedAt: t.trialStartedAtMs === null ? null : new Date(num(t.trialStartedAtMs)),
              trialEndsAt: t.trialEndsAtMs === null ? null : new Date(num(t.trialEndsAtMs)),
              cancelAtPeriodEnd: t.cancelAtPeriodEnd === true,
              planKey: t.planInterval === "year" ? "yearly" : t.planInterval === "month" ? "monthly" : null,
              scheduledPlanKey: typeof t.scheduledPlanKey === "string" ? t.scheduledPlanKey : null,
            }
          : null,
        now,
      );
      if (!decision.send) {
        skipAll(row, decision.reason);
        continue;
      }
    }
    const r: { push?: MediumResult; email?: MediumResult } = {};
    for (const medium of ["push", "email"] as const) {
      const pending = medium === "push" ? row.pushStatus === "PENDING" : row.emailStatus === "PENDING";
      if (!pending) continue;
      const quiet = quietHoursDecision({ kind: row.kind, medium, at: now, timeZone: row.timeZone, enabled: row.quietEnabled });
      if (quiet.defer) {
        r[medium] = { status: "PENDING", retryAtMs: quiet.runAt.getTime(), error: "quiet_hours", attempted: false };
        stats.deferred += 1;
      }
    }
    results.set(row.id, r);
    if (row.pushStatus === "PENDING" && !r.push) {
      if (!deps.push) {
        r.push = { status: "SKIPPED", retryAtMs: null, error: "push_not_configured", attempted: false };
      } else {
        const all = devicesOf.get(row.userId) ?? [];
        const asked = row.kind === "TEST" ? all.filter((d) => d.ref === row.data?.subscriptionRef) : all;
        const target = asked.filter((d) => deps.push!.supports?.(d) ?? true);
        if (target.length === 0) {
          r.push = { status: "SKIPPED", retryAtMs: null, error: asked.length === 0 ? "no_device" : "push_not_configured", attempted: false };
        }
        for (const device of target) pushJobs.push({ row, device });
      }
    }
    if (row.emailStatus === "PENDING" && !r.email) emailRows.push(row);
  }

  // 2. Push, concurrency 10, one outcome per device.
  const deviceChanges = new Map<string, DeviceChange>();
  const deletes = new Set<string>();
  const perRow = new Map<string, { accepted: number; retryInSec: number | null; errors: string[] }>();
  if (deps.push) {
    const sender = deps.push;
    await pool(pushJobs, PUSH_CONCURRENCY, async ({ row, device }) => {
      const content: PushContent = { ref: row.ref, kind: row.kind, title: row.title, body: row.body, url: row.url };
      let res = await sender.send(device, content);
      let outcome = pushOutcome(res.status ?? 0, device.failures);
      if (outcome.action === "truncate_and_retry_once") {
        res = await sender.send(device, content, { truncated: true });
        outcome = pushOutcome(res.status ?? 0, device.failures, true);
      }
      const acc = perRow.get(row.id) ?? { accepted: 0, retryInSec: null, errors: [] };
      perRow.set(row.id, acc);
      if (res.status === null && res.ours) {
        acc.retryInSec = acc.retryInSec === null ? PUSH_OURS_RETRY_SEC : Math.min(acc.retryInSec, PUSH_OURS_RETRY_SEC);
        acc.errors.push(`push_${res.error}`);
        return;
      }
      switch (outcome.action) {
        case "sent":
          acc.accepted += 1;
          deviceChanges.set(device.id, { id: device.id, failures: 0, ok: true, disable: false });
          break;
        case "delete_subscription":
          deletes.add(device.id);
          acc.errors.push(`gone_${res.status ?? 0}`);
          break;
        case "retry":
          acc.retryInSec = acc.retryInSec === null ? outcome.retryInSec : Math.min(acc.retryInSec, outcome.retryInSec);
          deviceChanges.set(device.id, { id: device.id, failures: outcome.failures, ok: false, disable: outcome.disable });
          acc.errors.push(res.status === null ? `push_${"error" in res ? res.error : "error"}` : `push_${res.status}`);
          break;
        case "failed":
          deviceChanges.set(device.id, { id: device.id, failures: outcome.failures, ok: false, disable: outcome.disable });
          acc.errors.push(res.status === null ? `push_${"error" in res ? res.error : "error"}` : `push_${res.status}`);
          break;
        case "truncate_and_retry_once":
          break;
      }
    });
  }
  for (const row of claimed) {
    const r = results.get(row.id);
    if (!r || r.push || row.pushStatus !== "PENDING") continue;
    const acc = perRow.get(row.id);
    if (!acc) continue;
    if (acc.accepted > 0) {
      r.push = { status: "SENT", retryAtMs: null, error: null, attempted: true };
      stats.pushSent += 1;
    } else if (acc.retryInSec !== null && row.attempts < ROW_MAX_ATTEMPTS) {
      r.push = { status: "PENDING", retryAtMs: nowMs + acc.retryInSec * 1000, error: acc.errors[0] ?? "push_retry", attempted: true };
    } else {
      r.push = { status: "FAILED", retryAtMs: null, error: acc.errors[0] ?? "push_failed", attempted: true };
      stats.pushFailed += 1;
    }
  }
  stats.devicesDeleted += deletes.size;
  stats.devicesDisabled += [...deviceChanges.values()].filter((c) => c.disable).length;

  // 3. Email, one at a time (budget reservation and the address in one round trip each).
  for (const row of emailRows) {
    if (deps.signal.aborted) break;
    const r = results.get(row.id)!;
    r.email = await sendEmail(deps, row, now, monthExhausted, stats);
  }

  // 4. Settle the rows and the devices in one batch.
  for (const row of claimed) {
    const r = results.get(row.id) ?? {};
    const push = r.push ?? null;
    const email = r.email ?? null;
    const pushStatus = push?.status ?? row.pushStatus;
    const emailStatus = email?.status ?? row.emailStatus;
    const retries = [push, email].filter((m): m is MediumResult => !!m && m.status === "PENDING" && m.retryAtMs !== null).map((m) => m.retryAtMs!);
    const attemptedAny = !!(push?.attempted || email?.attempted);
    const error = [push?.error, email?.error].filter(Boolean).join("; ") || null;
    if (pushStatus !== "PENDING" && emailStatus !== "PENDING" && (pushStatus === "SKIPPED" || emailStatus === "SKIPPED")) {
      if (pushStatus !== "SENT" && emailStatus !== "SENT") stats.skipped += 1;
    }
    settled.set(row.id, {
      id: row.id,
      push: pushStatus,
      email: emailStatus,
      // Still pending: the earliest next try; done: the claim time (the lease no longer matters).
      runAtMs: retries.length ? Math.min(...retries) : nowMs,
      // A deferral or a skip used no attempt.
      attempts: attemptedAny ? row.attempts : Math.max(0, row.attempts - 1),
      error,
      sent: pushStatus === "SENT" || emailStatus === "SENT",
      emailRecord: email?.record ?? null,
    });
  }
  await deps.db.batch([
    ...(deps.guard ? [deps.guard] : []),
    settleStatement([...settled.values()], nowMs),
    ...(deviceChanges.size ? [deviceChangesStatement([...deviceChanges.values()].filter((c) => !deletes.has(c.id)), nowMs)] : []),
    ...(deletes.size ? [deleteDevicesStatement([...deletes])] : []),
  ]);
  // 5. The §10.2 metrics and the server events, once the outcome is stored (a lost lease above throws first: nothing
  // is reported twice).
  for (const row of claimed) {
    const r = results.get(row.id);
    if (r) for (const m of deliveryMetrics(row, r, nowMs)) deps.telemetry.metric(m.kind, m.name, m.value, m.attributes);
  }
  if (deps.events) {
    for (const row of claimed) {
      const r = results.get(row.id);
      if (r) for (const e of deliveryEvents(row, r, nowMs)) deps.events.capture(e.event, row.userRef, e.props as never);
    }
  }
}

/** `notification_sent.lagSec` is capped by the registry (7 days); a failure `code` is a snake_case token ≤ 40 chars. */
const LAG_CAP_SEC = 7 * 86_400;
const eventCode = (error: string | null): string => {
  const c = (error ?? "failed").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 40);
  return c || "failed";
};

export interface DeliveryMetric {
  kind: "count" | "distribution";
  name: "notify.push.result" | "notify.email.result" | "notify.lag_s";
  value: number;
  attributes: Record<string, string>;
}

/**
 * The plan §10.2 metrics of one settled row (verify-1 M10): `notify.push.result{status}` / `notify.email.result{status}`
 * per medium handled in this drain (`sent`, `failed`, `skipped`, `retry`, `deferred`), and `notify.lag_s{kind}` for each
 * medium sent (send time − due minute). Exported for the unit test.
 */
export function deliveryMetrics(
  row: Pick<Claimed, "kind" | "dueAtMs">,
  result: { push?: Pick<MediumResult, "status" | "attempted">; email?: Pick<MediumResult, "status" | "attempted"> },
  nowMs: number,
): DeliveryMetric[] {
  const out: DeliveryMetric[] = [];
  for (const channel of ["push", "email"] as const) {
    const m = result[channel];
    if (!m) continue;
    const status = m.status === "PENDING" ? (m.attempted ? "retry" : "deferred") : m.status.toLowerCase();
    out.push({ kind: "count", name: channel === "push" ? "notify.push.result" : "notify.email.result", value: 1, attributes: { status } });
    if (m.status === "SENT") {
      out.push({ kind: "distribution", name: "notify.lag_s", value: Math.min(LAG_CAP_SEC, Math.max(0, Math.round((nowMs - row.dueAtMs) / 1000))), attributes: { kind: row.kind } });
    }
  }
  return out;
}

export type DeliveryEvent =
  | { event: "notification_sent"; props: { kind: NotificationKindName; channel: Medium; lagSec: number } }
  | { event: "notification_failed"; props: { kind: NotificationKindName; channel: Medium; code: string } };

/**
 * The plan §10.1 server events of one settled row: `notification_sent {kind, channel, lagSec}` for each medium that
 * became SENT in this drain (lagSec = send time − the minute the row was due), `notification_failed {kind, channel,
 * code}` for each that became FAILED. Deferrals, retries and skips report nothing. Exported for the unit test.
 */
export function deliveryEvents(
  row: Pick<Claimed, "kind" | "dueAtMs">,
  result: { push?: Pick<MediumResult, "status" | "error">; email?: Pick<MediumResult, "status" | "error"> },
  nowMs: number,
): DeliveryEvent[] {
  const out: DeliveryEvent[] = [];
  for (const channel of ["push", "email"] as const) {
    const m = result[channel];
    if (!m) continue;
    if (m.status === "SENT") {
      const lagSec = Math.min(LAG_CAP_SEC, Math.max(0, Math.round((nowMs - row.dueAtMs) / 1000)));
      out.push({ event: "notification_sent", props: { kind: row.kind, channel, lagSec } });
    } else if (m.status === "FAILED") {
      out.push({ event: "notification_failed", props: { kind: row.kind, channel, code: eventCode(m.error) } });
    }
  }
  return out;
}

async function sendEmail(deps: DrainDeps, row: Claimed, now: Date, monthExhausted: boolean, stats: DrainStats): Promise<MediumResult> {
  const bulk = isBulkEmail(row.kind);
  // The message must be buildable before anything is reserved (links, unsubscribe secret, template).
  const probe = notificationEmail({ ...row, to: "probe@example.invalid" }, deps.settings, now);
  if (!probe.ok) {
    stats.skipped += 1;
    return { status: "SKIPPED", retryAtMs: null, error: probe.skip, attempted: false };
  }
  if (bulk && monthExhausted) {
    const a = overBudgetAction(row.kind, now);
    stats.deferred += 1;
    return { status: "PENDING", retryAtMs: a.runAt.getTime(), error: "email_budget_month", attempted: false };
  }
  const [recipient, reserve] = await deps.db.batch(recipientAndReserveStatements(row.id, bulk));
  const to = typeof recipient?.[0]?.email === "string" ? (recipient[0].email as string) : null;
  if (!to) return { status: "SKIPPED", retryAtMs: null, error: "no_address", attempted: false };
  if (reserve && reserve.length > 0) {
    // §10.2 `email.budget.used{bucket}`: the day's total after this reservation.
    deps.telemetry.metric("gauge", "email.budget.used", num(reserve[0]!.total), { bucket: bulk ? "bulk" : "transactional" });
  }
  if (!reserve || reserve.length === 0) {
    const a = overBudgetAction(row.kind, now);
    if (a.report) {
      deps.log.error("transactional email over the daily budget", { kind: row.kind, notification: row.ref });
      deps.telemetry.captureException(new Error("email budget exhausted for a transactional email"), { kind: row.kind });
    }
    stats.deferred += 1;
    return { status: "PENDING", retryAtMs: a.runAt.getTime(), error: bulk ? "email_budget_day" : "email_budget_transactional", attempted: false };
  }
  const built = notificationEmail({ ...row, to }, deps.settings, now);
  if (!built.ok) return { status: "SKIPPED", retryAtMs: null, error: built.skip, attempted: false };
  const res = await deps.transport.send(built.message);
  if (res.ok) {
    stats.emailSent += 1;
    deps.log.info("email sent", { kind: row.kind, notification: row.ref, transport: deps.transport.name });
    return { status: "SENT", retryAtMs: null, error: null, attempted: true, record: res.record };
  }
  // Nothing was delivered: the reservation goes back.
  await deps.db.query(releaseEmailStatement(bulk)).catch(() => undefined);
  if (res.retryable && row.attempts < ROW_MAX_ATTEMPTS) {
    const wait = EMAIL_RETRY_SEC[Math.min(row.attempts - 1, EMAIL_RETRY_SEC.length - 1)]!;
    return { status: "PENDING", retryAtMs: now.getTime() + wait * 1000, error: `email_${res.status ?? res.error}`, attempted: true };
  }
  stats.emailFailed += 1;
  deps.log.warn("email failed", { kind: row.kind, notification: row.ref, status: res.status, error: res.error });
  return { status: "FAILED", retryAtMs: null, error: `email_${res.status ?? res.error}`, attempted: true };
}

/** The media of a kind that a row may still need (exported for the tests' expectations). */
export function pendingMedia(row: { pushStatus: string; emailStatus: string }): Medium[] {
  return [...(row.pushStatus === "PENDING" ? (["push"] as const) : []), ...(row.emailStatus === "PENDING" ? (["email"] as const) : [])];
}
