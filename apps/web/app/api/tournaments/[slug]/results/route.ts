// TOU-11 `GET /api/tournaments/{slug}/results` (phase-12 plan §7.2, §5.6): the standings frozen at finalize (one PK
// read of `finalStandings`); 409 `not_finished` before that, 404 for an unknown or cancelled tournament. Public; Data
// Cache an hour and CDN a day, tag `tournament:<slug>` (purged at finalize and by admin edits).
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentTag } from "@repo/contracts/http/tournaments";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { getResults, requireArenaCode } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.results, envGate: tournamentsV3EnvGate }, async (ctx) => {
  // fix-r16 item 1: an invite-only arena answers only with its code (`c`), else 404 as an unknown slug (access.ts).
  await requireArenaCode(ctx.params.slug, ctx.req.url);
  const results = await getResults(ctx.params.slug);
  if (results === null) throw new ApiError("not_found");
  if (results === "not_finished") throw new ApiError("conflict", { details: { reason: "not_finished" } });
  ctx.cacheTags(tournamentTag(ctx.params.slug));
  return results;
});
