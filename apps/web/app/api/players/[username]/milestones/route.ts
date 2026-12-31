// PLY-5 `GET /api/players/{username}/milestones` (phase-10 plan §7.1, §8.9): achieved (newest first) and the NEXT goals.
// Public, CDN-cached under `player:{key}`; PRIVATE → 403 `profile_private`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readMilestones } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { publicTarget } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerMilestones, async (ctx) => {
  const target = await publicTarget(ctx);
  if (target instanceof Response) return target;
  return readMilestones(rawDb(prisma), BigInt(target.userId), ctx.now);
});
