// ME-19 `GET /api/me/rating-history?pool` (phase-10 plan §7.1, §7.3, §8.14): the viewer's own history, every source.
// `private-etag` (default data-hash ETag).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readDefaultPool, readRatingHistory } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meRatingHistory, gate: accountV3Gate }, async (ctx) => {
  const db = rawDb(prisma);
  const viewer = ctx.viewer!;
  const pool = ctx.query.pool ?? (await readDefaultPool(db, viewer.id, ctx.now, false));
  return readRatingHistory(db, viewer.id, pool, ctx.now, false);
});
