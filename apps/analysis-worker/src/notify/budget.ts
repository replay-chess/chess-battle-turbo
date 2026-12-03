// The durable email budget on the worker side (phase-10 plan §8.11 D17, §9.6): the statements around
// `email_budget_days`, a LOGGED table (the counter survives a Neon suspend, unlike rate_limit_buckets). The rule itself
// (bulk ≤ 70 a day, transactional ≤ 90, bulk paused at 2,900 a month) is @repo/domain/notify/email-budget, whose
// `reserveDecision` mirrors EMAIL_BUDGET_RESERVE_SQL exactly.
import { EMAIL_BUDGET_MONTH_SQL, EMAIL_BUDGET_RESERVE_SQL } from "@repo/domain/notify/email-budget";
import { EMAIL_BUDGET_MONTH_BULK } from "@repo/contracts/http/notifications.plain";
import { num, stmt, type Row, type Statement } from "../db/client";

/** Reserves one send of today's budget: one row back = admitted (its new total), no row = over budget. */
export function reserveEmailStatement(isBulk: boolean): Statement {
  // Not idempotent: an ambiguous failure must not count the send twice (the budget errs on the safe side).
  return { ...stmt(EMAIL_BUDGET_RESERVE_SQL, [isBulk ? 1 : 0]), retry: "never" };
}

/** The month's total so far (read once per drain for the bulk month guard). */
export function monthTotalStatement(): Statement {
  return stmt(EMAIL_BUDGET_MONTH_SQL);
}

/** Gives a reservation back (the send it was made for did not happen: a transport failure before delivery). */
export function releaseEmailStatement(isBulk: boolean): Statement {
  return {
    ...stmt(
      `UPDATE email_budget_days SET total = GREATEST(total - 1, 0), bulk = GREATEST(bulk - $1::int, 0)
        WHERE day = (now() AT TIME ZONE 'UTC')::date RETURNING total`,
      [isBulk ? 1 : 0],
    ),
    retry: "never",
  };
}

export function reserved(rows: readonly Row[] | undefined): boolean {
  return (rows?.length ?? 0) > 0;
}

/** True when bulk emails are paused for the rest of the month. */
export function monthBulkExhausted(rows: readonly Row[] | undefined): boolean {
  return num(rows?.[0]?.total ?? 0) >= EMAIL_BUDGET_MONTH_BULK;
}
