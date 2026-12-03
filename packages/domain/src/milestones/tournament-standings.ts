// The podium source of the TOURNAMENT_PODIUM milestone (phase-10 plan §8.9; interface check §2.1), shared by the web's
// adapter (`WEB/lib/milestones/tournament-standings.ts`) and the worker's MILESTONES_EVALUATE / p10-milestones backstop,
// which cannot import apps/web. Pure SQL text, no client: each side runs it with its own driver.
//
// P12 (not built) will freeze `tournament_participants."finalRank"` at finalize. Until then the rank is derived from
// today's tables exactly as P12 will freeze it: `dense_rank() OVER (PARTITION BY "tournamentId" ORDER BY points DESC,
// wins DESC)` over the participants of COMPLETED tournaments. The swap when P12 merges is this one statement:
//
//   SELECT … FROM tournament_participants tp JOIN tournaments t ON t.id = tp."tournamentId"
//    WHERE tp."userId" = ANY($1) AND t.status = 'COMPLETED' AND tp."finalRank" <= 3 AND <window>
//
// Parameters: $1 bigint[] user ids; $2, $3 the completion window as UTC timestamps (NULL = unbounded).
// Columns: "userId" (text), "tournamentKey" (the tournament's referenceId: tournaments have no slug), "tournamentName",
// rank (int), "atMs" (completedAt, epoch ms). Ordered by user, then completion time.

export const PODIUM_FINISHES_SQL = `WITH mine AS (
  SELECT DISTINCT tp."tournamentId" FROM tournament_participants tp
    JOIN tournaments t ON t.id = tp."tournamentId"
   WHERE tp."userId" = ANY($1::bigint[]) AND t.status = 'COMPLETED'
     AND ($2::timestamp IS NULL OR t."completedAt" >= $2::timestamp)
     AND ($3::timestamp IS NULL OR t."completedAt" < $3::timestamp)
), ranked AS (
  SELECT tp."tournamentId", tp."userId",
         dense_rank() OVER (PARTITION BY tp."tournamentId" ORDER BY tp.points DESC, tp.wins DESC)::int AS rank
    FROM tournament_participants tp JOIN mine ON mine."tournamentId" = tp."tournamentId"
)
SELECT r."userId"::text AS "userId", t."referenceId" AS "tournamentKey", t.name AS "tournamentName", r.rank,
       (extract(epoch FROM COALESCE(t."completedAt", t."updatedAt")) * 1000)::float8 AS "atMs"
  FROM ranked r JOIN tournaments t ON t.id = r."tournamentId"
 WHERE r."userId" = ANY($1::bigint[]) AND r.rank <= 3
 ORDER BY r."userId", t."completedAt"`;

/** The rows' shape after mapping. */
export interface PodiumFinish {
  userId: string;
  tournamentKey: string;
  tournamentName: string;
  rank: number;
  at: Date;
}

/** Maps one row of PODIUM_FINISHES_SQL (driver-neutral: numbers may arrive as strings). */
export function podiumOf(row: Record<string, unknown>): PodiumFinish {
  return {
    userId: String(row.userId),
    tournamentKey: String(row.tournamentKey),
    tournamentName: String(row.tournamentName ?? "").slice(0, 60),
    rank: Number(row.rank),
    at: new Date(Number(row.atMs)),
  };
}

/** `$2`/`$3` as the naive UTC timestamp text the statement compares with (null = unbounded). */
export function podiumWindowParam(at: Date | null | undefined): string | null {
  return at ? at.toISOString().replace("T", " ").replace("Z", "") : null;
}
