// PLY-2 `GET /api/players/{username}/rating-history?pool` (phase-10 plan §7.1, §8.14): ≤ 60 points over 90 days of
// Replay games. Public, CDN-cached under `player:{key}`; PRIVATE → 403 `profile_private`. No `pool` → the player's
// default pool (most rated games in 90 days, else blitz).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readDefaultPool, readRatingHistory } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { publicTarget } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerRatingHistory, async (ctx) => {
  const target = await publicTarget(ctx);
  if (target instanceof Response) return target;
  const db = rawDb(prisma);
  const userId = BigInt(target.userId);
  const pool = ctx.query.pool ?? (await readDefaultPool(db, userId, ctx.now, true));
  return readRatingHistory(db, userId, pool, ctx.now, true);
});
