// The rating line of a finished rated game after a reload (phase-09 plan §4.9, §8.8; verify-1 plan minor 8: the
// result card read `game:result.ratings` only, so a reloaded ended game showed no "Blitz 1184 → 1192 (+8)"). The finish
// statement stored each player's change on its game_players row (ratingBefore / ratingAfter / ratingDelta), so the
// page reads them once, by the game's ref (games_referenceId_key → game_players by gameId). `provisional` is the
// player's state now (player_ratings.games < 5): after the game it can only have grown, so a line stops showing "?"
// once the player is established.
import { Prisma } from "@repo/db";
import type { RatingChange } from "@repo/game-core/machine/types";
import { isProvisional } from "@repo/game-core/rating";
import type { GamesDb } from "@/lib/games/snapshot.server";

export type FinishedRatingPair = { w: RatingChange; b: RatingChange };

type Row = { color: string; before: number | null; after: number | null; delta: number | null; pool: string; games: number | null };

export function finishedRatingsSql(ref: string): Prisma.Sql {
  return Prisma.sql`
    SELECT gp.color, gp."ratingBefore" AS before, gp."ratingAfter" AS after, gp."ratingDelta" AS delta,
           lower(CASE g."timeClass" WHEN 'CLASSICAL' THEN 'RAPID' ELSE g."timeClass"::text END) AS pool, pr.games
      FROM games g
      JOIN game_players gp ON gp."gameId" = g.id AND gp.rated
      LEFT JOIN player_ratings pr ON pr."userId" = gp."userId"
            AND pr.pool = (CASE g."timeClass" WHEN 'CLASSICAL' THEN 'RAPID' ELSE g."timeClass" END)
     WHERE g."referenceId" = ${ref} AND g.rated AND g.status = 'COMPLETED'`;
}

/** Both players' changes, or null (casual, unfinished, or a change not written yet). Pure (unit-tested). */
export function finishedRatingsOf(rows: readonly Row[]): FinishedRatingPair | null {
  const side = (c: "w" | "b"): RatingChange | null => {
    const r = rows.find((x) => x.color === c);
    if (!r || r.before == null || r.after == null || r.delta == null) return null;
    if (r.pool !== "bullet" && r.pool !== "blitz" && r.pool !== "rapid") return null;
    return { pool: r.pool, before: r.before, after: r.after, delta: r.delta, provisional: isProvisional(r.games ?? 0) };
  };
  const w = side("w");
  const b = side("b");
  return w && b ? { w, b } : null;
}

export async function readFinishedRatings(db: GamesDb, ref: string): Promise<FinishedRatingPair | null> {
  return finishedRatingsOf(await db.$queryRaw<Row[]>(finishedRatingsSql(ref)));
}
