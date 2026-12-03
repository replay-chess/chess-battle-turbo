// ME-20 `GET /api/me/stats?pool` (phase-10 plan §7.1, §8.15; D3): the viewer's own 90-day stats over every source,
// worded in the second person. `private-etag`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readPlayerStats } from "@/lib/data/player-stats";
import { readDefaultPool } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meStats, gate: accountV3Gate }, async (ctx) => {
  const db = rawDb(prisma);
  const viewer = ctx.viewer!;
  const pool = ctx.query.pool ?? (await readDefaultPool(db, viewer.id, ctx.now, false));
  return readPlayerStats(db, viewer.id, pool, ctx.now, { replayOnly: false, subject: { self: true, name: viewer.user.name } });
});
