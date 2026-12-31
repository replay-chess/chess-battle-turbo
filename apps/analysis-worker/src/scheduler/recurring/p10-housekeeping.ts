// p10-housekeeping (phase-10 plan §7.8, §6.11 storage, §11.3 retention): rides in the daily HOUSEKEEPING batch.
//
//   statements()  (1) notifications older than 90 days, (2) username_history rows older than 90 days (the old handle is
//                 free again and stops redirecting), (3) email_budget_days older than 60 days — each the first batch of
//                 P10_PRUNE_BATCH rows; (4) today's R2_SWEEP row (`cron:R2_SWEEP:<UTC date>`, ON CONFLICT DO NOTHING),
//                 armed only when there is something for it: a READY export past its expiry or a member with an
//                 avatar (both written only with `account-v3`, so with the flag off nothing new is planned).
//   after()       further prune batches while the last one came back full (a backlog), within P10_PRUNE_BUDGET_MS and
//                 P10_PRUNE_MAX_BATCHES; wakes the I/O lane when the sweep row was armed.
// Only the columns replay_worker.p10.sql grants (notifications DELETE, username_history ("oldKey", "changedAt") +
// DELETE, email_budget_days DELETE, jobs, data_export_jobs SELECT, users."avatarKey"). Times are the database clock.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, r2SweepDedupeKey } from "@repo/contracts/internal/jobs";
import { num, stmt, type Statement } from "../../db/client";
import { NOW } from "../../queue/claim";
import type { HousekeepingCtx, RecurringSlice } from "./types";

export const NOTIFICATION_KEEP_DAYS = 90;
export const USERNAME_HISTORY_KEEP_DAYS = 90;
export const EMAIL_BUDGET_KEEP_DAYS = 60;
export const P10_PRUNE_BATCH = 1_000;
export const P10_PRUNE_BUDGET_MS = 30_000;
export const P10_PRUNE_MAX_BATCHES = 50;

const counted = (deleteSql: string, values: unknown[]) => stmt(`WITH d AS (${deleteSql} RETURNING 1) SELECT count(*)::int AS deleted FROM d`, values);

export function pruneNotificationsStatement(batch = P10_PRUNE_BATCH): Statement {
  return counted(
    `DELETE FROM notifications WHERE id IN (SELECT id FROM notifications WHERE "createdAt" < ${NOW} - ($1::int * interval '1 day') LIMIT $2)`,
    [NOTIFICATION_KEEP_DAYS, batch],
  );
}

export function pruneUsernameHistoryStatement(batch = P10_PRUNE_BATCH): Statement {
  return counted(
    `DELETE FROM username_history WHERE "oldKey" IN
       (SELECT "oldKey" FROM username_history WHERE "changedAt" < ${NOW} - ($1::int * interval '1 day') LIMIT $2)`,
    [USERNAME_HISTORY_KEEP_DAYS, batch],
  );
}

export function pruneEmailBudgetStatement(batch = P10_PRUNE_BATCH): Statement {
  return counted(
    `DELETE FROM email_budget_days WHERE day IN (SELECT day FROM email_budget_days WHERE day < (${NOW})::date - $1::int LIMIT $2)`,
    [EMAIL_BUDGET_KEEP_DAYS, batch],
  );
}

/** Today's R2_SWEEP row, when there is anything for it to sweep (the web's `r2SweepJobSql` shape). */
export function armR2SweepStatement(now: Date): Statement {
  const day = now.toISOString().slice(0, 10);
  return stmt(
    `WITH ins AS (
  INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", payload, "runAt", "maxAttempts")
  SELECT 'R2_SWEEP'::"JobKind", $1::smallint, 0, $2, jsonb_build_object('v', 1, 'day', $3::text), ${NOW}, $4::smallint
   WHERE EXISTS (SELECT 1 FROM data_export_jobs WHERE status = 'READY' AND "expiresAt" <= ${NOW})
      OR EXISTS (SELECT 1 FROM users WHERE "avatarKey" IS NOT NULL)
  ON CONFLICT ("dedupeKey") DO NOTHING
  RETURNING 1
)
SELECT count(*)::int AS armed FROM ins`,
    [JOB_PRIORITY.HOUSEKEEPING, r2SweepDedupeKey(day), day, JOB_MAX_ATTEMPTS.R2_SWEEP],
  );
}

const PRUNES = [pruneNotificationsStatement, pruneUsernameHistoryStatement, pruneEmailBudgetStatement] as const;

/** Further batches of one prune while the last came back full, within the time and batch budget. */
export async function drainPrune(ctx: HousekeepingCtx, prune: (batch?: number) => Statement, first: number, startMs: number): Promise<number> {
  let total = first;
  let last = first;
  for (let i = 1; i < P10_PRUNE_MAX_BATCHES && last >= P10_PRUNE_BATCH; i++) {
    if (ctx.signal.aborted || ctx.clock.now() - startMs > P10_PRUNE_BUDGET_MS) break;
    const rows = await ctx.db.query(prune());
    last = num(rows[0]?.deleted ?? 0);
    total += last;
  }
  return total;
}

export const p10Housekeeping: RecurringSlice = {
  id: "p10-housekeeping",
  statements: (ctx) => [...PRUNES.map((p) => p()), armR2SweepStatement(ctx.now)],
  async after(ctx, [notifications, history, budget, armed]) {
    const start = ctx.clock.now();
    const firsts = [notifications, history, budget].map((rows) => num(rows?.[0]?.deleted ?? 0));
    const totals: number[] = [];
    for (let i = 0; i < PRUNES.length; i++) totals.push(await drainPrune(ctx, PRUNES[i]!, firsts[i]!, start));
    const sweepArmed = num(armed?.[0]?.armed ?? 0) > 0;
    if (sweepArmed) ctx.wakeIo?.();
    ctx.log.info("p10 housekeeping", {
      notificationsDeleted: totals[0]!,
      usernameHistoryDeleted: totals[1]!,
      emailBudgetDaysDeleted: totals[2]!,
      r2SweepArmed: sweepArmed,
    });
  },
};
