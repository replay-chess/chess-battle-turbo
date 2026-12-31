// PLY-4 `GET /api/players/{username}/stats?pool` (phase-10 plan §7.1, §8.15; D3: computed on read over 90 days of
// Replay games, one statement). Public, CDN-cached under `player:{key}`; PRIVATE → 403 `profile_private`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readPlayerStats } from "@/lib/data/player-stats";
import { readDefaultPool } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { publicTarget } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerStats, async (ctx) => {
  const target = await publicTarget(ctx);
  if (target instanceof Response) return target;
  const db = rawDb(prisma);
  const userId = BigInt(target.userId);
  const pool = ctx.query.pool ?? (await readDefaultPool(db, userId, ctx.now, true));
  return readPlayerStats(db, userId, pool, ctx.now, { replayOnly: true, subject: { self: false, name: target.displayName } });
});
