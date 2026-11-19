// The general thread's suggested questions (phase-07 plan §4.3, §4.4, §5.5, §8.7; CO-8 for the palette's Ask mode).
// Deterministic templates (no LLM, free and safe) from one statement on `game_players_userId_endedAt_gameId_idx`:
// the member's newest analysed game (its result and opening) and whether they played a BRILLIANT or GREAT move in
// the last 7 days. Phase 6 is not in this branch, so "What should I study this week?" stays hidden (`hasWeakness`
// false; cross-phase swap in the P7-D1 hand-back).
import type { CoachSuggestions } from "@repo/contracts/http/coach";
import { generalSuggestions } from "@repo/chess-analysis/coach/suggest";
import { Prisma } from "@repo/db";
import type { Viewer } from "@/lib/auth/viewer";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { at } from "@/lib/train/db.server";

type Db = Pick<GamesDb, "$queryRaw">;

/** One statement: the newest analysed game's result and opening, and the week's best-move flag. */
export function suggestionFactsSql(viewerId: bigint, now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT last.result, last."openingName",
           EXISTS (SELECT 1 FROM game_players w
                    WHERE w."userId" = ${viewerId} AND w."endedAt" >= ${at(now)} - interval '7 days'
                      AND (w.counts[2] > 0 OR w.counts[3] > 0)) AS "bestThisWeek"
      FROM (SELECT 1) one
      LEFT JOIN LATERAL (
        SELECT gp.result::text AS result, g."openingName"
          FROM game_players gp JOIN games g ON g.id = gp."gameId"
         WHERE gp."userId" = ${viewerId} AND gp."endedAt" IS NOT NULL AND g."analysisStatus" = 'DONE'::"AnalysisStatus"
         ORDER BY gp."endedAt" DESC, gp."gameId" DESC
         LIMIT 1) last ON true`;
}

type FactsRow = { result: string | null; openingName: string | null; bestThisWeek: boolean };

const RESULTS: Readonly<Record<string, "win" | "loss" | "draw">> = { WIN: "win", LOSS: "loss", DRAW: "draw" };

/** CO-8: at most 4 chips, `[]` for a member with no analysed game. */
export async function buildGeneralSuggestions(db: Db, viewer: Pick<Viewer, "id">, now: Date): Promise<CoachSuggestions> {
  const rows = await db.$queryRaw<FactsRow[]>(suggestionFactsSql(viewer.id, now));
  const r = rows[0];
  return {
    suggestions: generalSuggestions({
      lastResult: r?.result ? (RESULTS[r.result] ?? null) : null,
      hasWeakness: false,
      lastOpening: r?.openingName ?? null,
      bestMoveThisWeek: r?.bestThisWeek === true,
    }),
  };
}
