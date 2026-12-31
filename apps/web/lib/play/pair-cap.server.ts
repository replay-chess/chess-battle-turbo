// The pair cap, told before and during the game (fix-r3, staging 2026-12-04: a friend challenge card said RATED and
// the game came out casual because the pair had already played PAIR_RATED_CAP rated games in 24 h; the queue's
// match-found card already said "Casual: you've played 3 rated games with them today.").
//   - `pairCapsThisLink`: the accept page, before the click: the same 24 h count the accept's checks use;
//   - `gamePairCapped`: the game page, for both players: the game's `meta.pairCap` (written by the accept).
// Server-only; one indexed statement each, run only when the answer can change what is shown.
import "server-only";
import { Prisma } from "@repo/db";
import { pairRatedCountSql } from "@repo/domain/play/acceptChallenge";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

/** True when accepting this rated link now would make a casual game (the viewer and the creator hit the cap). */
export async function pairCapsThisLink(viewerId: bigint, creatorId: string): Promise<boolean> {
  try {
    const rows = await rawDb(prisma).$queryRaw<{ n: number }[]>(pairRatedCountSql(viewerId, BigInt(creatorId)));
    return Number(rows[0]?.n ?? 0) >= PAIR_RATED_CAP;
  } catch {
    return false; // the note is informative only: the accept decides, and the game page says it either way
  }
}

/**
 * True when this casual game is a rated pairing the pair cap made casual: a friend challenge's accept wrote
 * `meta.pairCap`; a queue match (the matchmaker decides rated in its own statement and writes no flag) is casual only
 * by the cap when it was eligible, so the pair's finished rated games in the last 24 h (this game is not finished)
 * reaching the cap tell it. Reads the game row once, the count only for a casual queue game.
 */
export async function gamePairCapped(ref: string): Promise<boolean> {
  try {
    const db = rawDb(prisma);
    const rows = await db.$queryRaw<{ capped: boolean | null; source: string | null; rated: boolean; w: bigint | null; b: bigint | null }[]>(
      Prisma.sql`SELECT (meta->>'pairCap') = 'true' AS capped, meta->>'source' AS source, rated, "whitePlayerId" AS w, "blackPlayerId" AS b
        FROM games WHERE "referenceId" = ${ref} LIMIT 1`,
    );
    const g = rows[0];
    if (!g || g.rated) return false;
    if (g.capped === true) return true;
    if (g.source !== "queue" || g.w === null || g.b === null) return false;
    const n = await db.$queryRaw<{ n: number }[]>(pairRatedCountSql(BigInt(g.w), BigInt(g.b)));
    return Number(n[0]?.n ?? 0) >= PAIR_RATED_CAP;
  } catch {
    return false;
  }
}
