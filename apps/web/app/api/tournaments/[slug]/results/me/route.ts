// TOU-11m `GET /api/tournaments/{slug}/results/me` (phase-12 plan §7.2, §5.6): the viewer's scored games of the
// tournament (`game_players_tournament_idx`), points, rating delta (Σ P9 `ratingDelta`), best game (the most accurate
// win) and analysis progress (`pendingAnalyses`; coach moments once every game is analysed). One statement.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { codeParam, getMyResultsFor } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.resultsMe, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  // fix-r17 F3: an invite-only arena answers as an unknown slug to a viewer without access (no code, not in it, not its host).
  const mine = await getMyResultsFor(ctx.viewer!, ctx.params.slug, codeParam(ctx.req.url));
  if (!mine) throw new ApiError("not_found");
  return mine;
});
