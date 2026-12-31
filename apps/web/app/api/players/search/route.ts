// PLY-6 `GET /api/players/search?q&limit≤8` (phase-10 plan §7.1, §7.3): players whose handle starts with `q`, the exact
// handle first. Public (no block filter: it reads no session), CDN 300 s under `player-search`; `player-search-ip`
// 30 / 60 s on CDN misses. `account-v3` off (anon) → 404.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { searchPlayers } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { requireAccountV3 } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerSearch, async (ctx) => {
  await requireAccountV3(null);
  return { items: await searchPlayers(rawDb(prisma), ctx.query.q, ctx.query.limit, null, ctx.now) };
});
