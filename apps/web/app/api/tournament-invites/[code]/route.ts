// TOU-12 `GET /api/tournament-invites/{code}?i=<tag>` (phase-12 plan §7.2, §5.3, §8.8, D12-2): what an invite link
// shows before joining. An unknown code is 404; a bad, foreign or missing tag only drops the inviter line (the tag never
// grants anything: the code does). Public; the URL includes `i`, so the CDN keeps one copy per link (30 s).
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentTag } from "@repo/contracts/http/tournaments";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { getInvite } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.invite, envGate: tournamentsV3EnvGate }, async (ctx) => {
  const invite = await getInvite(ctx.params.code, ctx.query.i ?? null, ctx.now);
  if (!invite) throw new ApiError("not_found");
  ctx.cacheTags(tournamentTag(invite.tournament.slug));
  return invite;
});
