// HOUSEKEEPING slice `challenges` (phase-09 plan §7.8, §6.4 `challenges_open_idx`, data-model P14; R13): friend challenge
// links are expired and pruned once a day inside P3's HOUSEKEEPING batch — no hourly sweeper, no extra wake.
//
//   challenges.expire  OPEN links past `expiresAt` → EXPIRED (readers already derive `expired` from the clock; this
//                      keeps the open set, and the 6th-link auto-cancel's scan, small)
//   challenges.prune   EXPIRED / DECLINED / CANCELLED links created more than 30 days ago are deleted (accepted links
//                      stay: they point at their game)
//
// Timestamps are `timestamp(3)` holding UTC: compared with `NOW` = `(now() AT TIME ZONE 'UTC')` (P9 interface-check
// §0.6). The worker role's grants are packages/db/scripts/roles/replay_worker.p9.sql: SELECT (id, status, "expiresAt",
// "createdAt"), UPDATE (status), DELETE on challenges — exactly what these two statements touch.
import { CHALLENGE_PRUNE_AFTER_DAYS } from "@repo/contracts/http/play-paths";
import { num, stmt, type Statement } from "../../db/client";
import { NOW } from "../../queue/claim";
import type { RecurringSlice } from "./types";

export function expireChallengesStatement(): Statement {
  return stmt(
    `WITH u AS (
  UPDATE challenges SET status = 'EXPIRED'
   WHERE status = 'OPEN' AND "expiresAt" < ${NOW}
  RETURNING 1
)
SELECT count(*)::int AS expired FROM u`,
  );
}

export function pruneChallengesStatement(): Statement {
  return stmt(
    `WITH d AS (
  DELETE FROM challenges
   WHERE status IN ('EXPIRED', 'DECLINED', 'CANCELLED') AND "createdAt" < ${NOW} - ($1::int * interval '1 day')
  RETURNING 1
)
SELECT count(*)::int AS deleted FROM d`,
    [CHALLENGE_PRUNE_AFTER_DAYS],
  );
}

export const challengesSlice: RecurringSlice = {
  id: "challenges",
  statements: () => [expireChallengesStatement(), pruneChallengesStatement()],
  async after(ctx, [expired, pruned]) {
    ctx.log.info("challenges housekeeping", {
      expired: num(expired?.[0]?.expired ?? 0),
      deleted: num(pruned?.[0]?.deleted ?? 0),
    });
  },
};
