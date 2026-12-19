// TOU-7 `GET /api/tournaments/{slug}/me` (phase-12 plan §7.2, §5.4): the viewer's state (participant, seed, live row,
// current game, own tagged invite link for participants and admins, entitlement). One statement; never cached.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { getMyTournamentState } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.me, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const me = await getMyTournamentState(ctx.viewer!, ctx.params.slug);
  if (!me) throw new ApiError("not_found");
  return me;
});
