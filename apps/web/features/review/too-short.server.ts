// A finished game that will never be analysed (under ANALYSIS_MIN_PLIES, or aborted: the effective SKIPPED of
// status-sql.ts) has no review for the coach to read. /review/<ref>/coach for such a game showed a blank board and
// "The coach can answer once the review is ready" for ever (2026-12-04 staging, tablet 1024×591, a one-move legend
// game): the coach's context reads SKIPPED as `none`, the not-ready state of a review still to come. The coach page now
// sends the member to the review, which shows the board and "This game is too short to review." (UI only: the coach
// pipeline is unchanged).
import { Prisma } from "@repo/db";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { effectiveAnalysisStatusSql } from "@/lib/services/analysis/status-sql";

/** The effective analysis status of game `ref` (SKIPPED for a finished game too short to analyse), null if unknown. */
export async function effectiveAnalysisStatus(db: GamesDb, ref: string): Promise<string | null> {
  const rows = await db.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT ${effectiveAnalysisStatusSql()} AS s FROM games g WHERE g."referenceId" = ${ref} LIMIT 1`);
  return rows[0]?.s ?? null;
}

/**
 * Where the coach page of a game goes instead of waiting: the review, when the coach's context says "not analysed"
 * (`none`) and the game will never be (SKIPPED). Anything else (a live game, a review queued or running) stays.
 */
export function tooShortTarget(ref: string, coachStatus: string, effective: string | null): string | null {
  return coachStatus === "none" && effective === "SKIPPED" ? `/review/${encodeURIComponent(ref)}` : null;
}
