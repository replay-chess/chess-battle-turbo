// TOU-6 `GET /api/tournaments/{slug}/standings?after=<rank>&limit&minVersion` (phase-12 plan §7.2, §5.4, §9.3,
// D12-13): `{ version, total, rows }` with server-computed ranks (score DESC, gamesPlayed, joinOrder), `meta.nextCursor`
// = the last rank. `minVersion` above the cached version reads past the Data Cache (one CDN miss per version). Public.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentStandingsTag } from "@repo/contracts/http/tournaments";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { getStandings, requireArenaCode, withNextCursor } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.standings, envGate: tournamentsV3EnvGate }, async (ctx) => {
  // fix-r16 item 1: an invite-only arena answers only with its code (`c`), else 404 as an unknown slug (access.ts).
  await requireArenaCode(ctx.params.slug, ctx.req.url);
  const out = await getStandings(ctx.params.slug, ctx.query.after ?? 0, ctx.query.limit, ctx.query.minVersion ?? null);
  if (!out) throw new ApiError("not_found");
  ctx.cacheTags(tournamentStandingsTag(ctx.params.slug));
  return withNextCursor(out.data, out.nextCursor);
});
