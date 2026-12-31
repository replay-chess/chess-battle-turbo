// PLY-3 `GET /api/players/{username}/games?result&legend&q&pool&cursor&limit≤30` (phase-10 plan §7.1, §7.3; §14 Q3):
// the player's Replay games, newest first (P3's archive statement on the target's rows with `source = 'REPLAY'`).
// `meta.total` (capped) on page 1 or `limit=0` only (AP-38); `src` is ignored (Replay only). Public, CDN-cached under
// `player:{key}`; PRIVATE → 403 `profile_private`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { readPublicGames } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { publicTarget } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerGames, async (ctx) => {
  const target = await publicTarget(ctx);
  if (target instanceof Response) return target;
  const page = await readPublicGames(rawDb(prisma), BigInt(target.userId), ctx.query, ctx.now);
  return paged(page.rows, page.meta.nextCursor, page.meta.total);
});
