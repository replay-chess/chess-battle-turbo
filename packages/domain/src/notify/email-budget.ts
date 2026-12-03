// The durable email budget (phase-10 plan §8.11 D17; Resend free plan: 100 a day, 3,000 a month). One logged row per
// UTC day in `email_budget_days (day, total, bulk)`. Bulk kinds may use the first 70 sends of the day, transactional
// kinds up to 90, so 20 are always left for them; once per drain the dispatcher also reads the month's total and
// treats ≥ 2,900 as over budget for bulk kinds. `reserveDecision` mirrors `EMAIL_BUDGET_RESERVE_SQL` exactly, so the
// unit tests pin the rule the database applies.
import {
  EMAIL_BUDGET_BULK,
  EMAIL_BUDGET_MONTH_BULK,
  EMAIL_BUDGET_TOTAL,
  type NotificationKindName,
} from "@repo/contracts/http/notifications.plain";
import { isBulkEmail } from "./dispatch-rules";

/**
 * Reserves one send for today; no row back = over budget. `$1` = 1 for a bulk email, 0 for a transactional one.
 * The day is the database's UTC date (Prisma `@db.Date`).
 */
export const EMAIL_BUDGET_RESERVE_SQL = `INSERT INTO email_budget_days (day, total, bulk)
VALUES ((now() AT TIME ZONE 'UTC')::date, 1, $1::int)
ON CONFLICT (day) DO UPDATE SET total = email_budget_days.total + 1, bulk = email_budget_days.bulk + EXCLUDED.bulk
WHERE email_budget_days.total < CASE WHEN EXCLUDED.bulk = 1 THEN ${EMAIL_BUDGET_BULK} ELSE ${EMAIL_BUDGET_TOTAL} END
RETURNING total`;

/** The month's total so far (the bulk month guard), read once per drain. */
export const EMAIL_BUDGET_MONTH_SQL = `SELECT COALESCE(sum(total), 0)::int AS total FROM email_budget_days
WHERE day >= date_trunc('month', (now() AT TIME ZONE 'UTC'))::date`;

/** Rows older than this many days are pruned by the `p10-housekeeping` slice. */
export const EMAIL_BUDGET_KEEP_DAYS = 60;

export type BudgetRejection = "day_bulk" | "day_total" | "month_bulk";
export type ReserveDecision = { ok: true; total: number } | { ok: false; reason: BudgetRejection };

/**
 * The same decision as the SQL: a new day always admits its first send; otherwise the send is admitted while today's
 * total is below 70 (bulk) or 90 (transactional). The month guard applies to bulk kinds only.
 */
export function reserveDecision(input: {
  /** Today's row, or null when none exists yet. */
  today: { total: number; bulk: number } | null;
  isBulk: boolean;
  /** `sum(total)` of the month so far. */
  monthTotal: number;
}): ReserveDecision {
  if (input.isBulk && input.monthTotal >= EMAIL_BUDGET_MONTH_BULK) return { ok: false, reason: "month_bulk" };
  if (!input.today) return { ok: true, total: 1 };
  const limit = input.isBulk ? EMAIL_BUDGET_BULK : EMAIL_BUDGET_TOTAL;
  if (input.today.total >= limit) return { ok: false, reason: input.isBulk ? "day_bulk" : "day_total" };
  return { ok: true, total: input.today.total + 1 };
}

/** Bulk emails wait a day when over budget; transactional ones retry within the hour and raise an error. */
export const BULK_DEFER_MS = 24 * 60 * 60 * 1000;
export const TRANSACTIONAL_RETRY_MS = 60 * 60 * 1000;

export type OverBudgetAction =
  | { action: "defer"; runAt: Date; report: false }
  | { action: "retry"; runAt: Date; report: true };

/**
 * What the dispatcher does with an email the budget refused: a bulk email is deferred 24 h (its `runAt` and a dispatch
 * row move to the next day, in user-id order); a transactional one raises a Sentry error and retries in 1 h.
 */
export function overBudgetAction(kind: NotificationKindName, now: Date): OverBudgetAction {
  if (isBulkEmail(kind)) return { action: "defer", runAt: new Date(now.getTime() + BULK_DEFER_MS), report: false };
  return { action: "retry", runAt: new Date(now.getTime() + TRANSACTIONAL_RETRY_MS), report: true };
}
