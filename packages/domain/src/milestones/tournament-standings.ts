// The podium source of the TOURNAMENT_PODIUM milestone (phase-10 plan §8.9; interface check §2.1), shared by the web's
// adapter (`WEB/lib/milestones/tournament-standings.ts`) and the worker's MILESTONES_EVALUATE / p10-milestones backstop,
// which cannot import apps/web. Pure SQL text, no client: each side runs it with its own driver.
//
// P12 freezes `tournament_participants."finalRank"` at finalize (phase-12 plan §8.7, INT-11b: ROW_NUMBER over
// `score DESC, gamesPlayed, joinOrder`, so ranks are unique) together with `tournaments."finalizedAt"`. The podium is
// read from the frozen rank only: no podium before the finalize, and a COMPLETED legacy tournament that was never
// finalized (slug NULL, before backfill B7) has no podium (P12-C2 swap of P10's adapter; the worker reads the same
// statement: `replay_worker.p12.sql` grants SELECT on "finalRank", "finalizedAt").
//
// A podium place needs at least one game (verify-2 correctness 5; D-P12-16): the D12-13 order ranks 0 points in 0
// games above 0 points in 1 game, so a member who joined and never played can finish third; that place shows on the
// results, but it never earns the "Top 3" milestone.
//
// Parameters: $1 bigint[] user ids; $2, $3 the completion window as UTC timestamps (NULL = unbounded).
// Columns: "userId" (text), "tournamentKey" (the tournament's referenceId: stable for legacy rows too, the milestone's
// key), "tournamentName", rank (int), "atMs" (completedAt, epoch ms), slug (the milestone's link `/t/<slug>/results`,
// phase-12 plan §8.7), fen (position 0, the milestone's mini board). Ordered by user, then completion time. Served by
// `tournament_participants_userId_idx` (≤ tens of rows per member).

export const PODIUM_FINISHES_SQL = `SELECT tp."userId"::text AS "userId", t."referenceId" AS "tournamentKey", t.name AS "tournamentName",
       tp."finalRank"::int AS rank,
       (extract(epoch FROM COALESCE(t."completedAt", t."finalizedAt")) * 1000)::float8 AS "atMs",
       t.slug, (SELECT x.fen FROM tournament_positions x WHERE x."tournamentId" = t.id AND x."order" = 0) AS fen
  FROM tournament_participants tp JOIN tournaments t ON t.id = tp."tournamentId"
 WHERE tp."userId" = ANY($1::bigint[]) AND t.status = 'COMPLETED' AND t."finalizedAt" IS NOT NULL
   AND tp."finalRank" IS NOT NULL AND tp."finalRank" <= 3 AND tp."gamesPlayed" > 0
   AND ($2::timestamp IS NULL OR t."completedAt" >= $2::timestamp)
   AND ($3::timestamp IS NULL OR t."completedAt" < $3::timestamp)
 ORDER BY tp."userId", t."completedAt"`;

/** The rows' shape after mapping. */
export interface PodiumFinish {
  userId: string;
  tournamentKey: string;
  tournamentName: string;
  rank: number;
  at: Date;
  /** null only for a legacy row before B7 (never finalized, so never here in practice) */
  slug: string | null;
  /** position 0's FEN (the mini board), null when the tournament has no position row */
  fen: string | null;
}

/** Maps one row of PODIUM_FINISHES_SQL (driver-neutral: numbers may arrive as strings). */
export function podiumOf(row: Record<string, unknown>): PodiumFinish {
  return {
    userId: String(row.userId),
    tournamentKey: String(row.tournamentKey),
    tournamentName: String(row.tournamentName ?? "").slice(0, 60),
    rank: Number(row.rank),
    at: new Date(Number(row.atMs)),
    slug: typeof row.slug === "string" && row.slug.length > 0 ? row.slug : null,
    fen: typeof row.fen === "string" && row.fen.length > 0 && row.fen.length <= 100 ? row.fen : null,
  };
}

/** `$2`/`$3` as the naive UTC timestamp text the statement compares with (null = unbounded). */
export function podiumWindowParam(at: Date | null | undefined): string | null {
  return at ? at.toISOString().replace("T", " ").replace("Z", "") : null;
}
