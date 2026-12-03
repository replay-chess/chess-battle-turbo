// p10-milestones (phase-10 plan §7.8): the backstop. One set-based statement in HOUSEKEEPING's batch: a debounced
// MILESTONES_EVALUATE (trigger `backstop`, `ms:<userId>`) for every member enrolled in P10 (jobs/account/after-analysis
// ENROLLED_SQL) who has a training_days row for yesterday or today (UTC dates; the session-end hook normally got there
// first) or played in a tournament COMPLETED in the last 26 h (the P12 podium adapter decides the rank at evaluation).
// An existing row of the member is merged by the debounce rule, so the backstop costs nothing when the hooks ran.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { num, stmt, type Statement } from "../../db/client";
import { AFTER_ANALYSIS_DEBOUNCE_MS, ENROLLED_SQL, MILESTONES_CONFLICT_SQL } from "../../jobs/account/after-analysis";
import { PLAN_WINDOW_MS } from "../daily-plan";
import type { RecurringSlice } from "./types";

export function milestonesBackstopStatement(now: Date): Statement {
  const ts = (ms: number) => new Date(ms).toISOString();
  return stmt(
    `WITH m AS (
  SELECT DISTINCT d."userId" AS uid FROM training_days d
   WHERE d.day >= (($1::timestamptz AT TIME ZONE 'UTC')::date - 1)
  UNION
  SELECT DISTINCT tp."userId" FROM tournament_participants tp JOIN tournaments t ON t.id = tp."tournamentId"
   WHERE tp."userId" IS NOT NULL AND t.status = 'COMPLETED'
     AND t."completedAt" >= ($2::timestamptz AT TIME ZONE 'UTC') AND t."completedAt" < ($1::timestamptz AT TIME ZONE 'UTC')
), ins AS (
  INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", "userId", payload, "runAt", "maxAttempts")
  SELECT 'MILESTONES_EVALUATE'::"JobKind", $3::smallint, 0, 'ms:' || m.uid::text, m.uid,
         jsonb_build_object('v', 1, 'userId', m.uid::text, 'trigger', 'backstop'),
         ($4::timestamptz AT TIME ZONE 'UTC'), $5::smallint
    FROM m WHERE ${ENROLLED_SQL}
  ${MILESTONES_CONFLICT_SQL}
  RETURNING 1
)
SELECT count(*)::int AS armed FROM ins`,
    [ts(now.getTime()), ts(now.getTime() - PLAN_WINDOW_MS), JOB_PRIORITY.MILESTONES, ts(now.getTime() + AFTER_ANALYSIS_DEBOUNCE_MS), JOB_MAX_ATTEMPTS.MILESTONES_EVALUATE],
  );
}

export const p10Milestones: RecurringSlice = {
  id: "p10-milestones",
  statements: (ctx) => [milestonesBackstopStatement(ctx.now)],
  async after(ctx, [rows]) {
    const armed = num(rows?.[0]?.armed ?? 0);
    if (armed > 0) ctx.log.info("milestones backstop", { armed });
  },
};
