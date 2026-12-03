// PLY-8 `GET /api/me/players/search?q&limit≤8` (phase-10 plan §7.1, §7.3): PLY-6's search for a signed-in viewer,
// without users who blocked the viewer (never returns block lists). `no-store`; `player-search` 30 / 60 s.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { searchPlayers } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.mePlayerSearch, gate: accountV3Gate }, async (ctx) => ({
  items: await searchPlayers(rawDb(prisma), ctx.query.q, ctx.query.limit, ctx.viewer!.id, ctx.now),
}));
