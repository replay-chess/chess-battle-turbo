// TOU-13 `GET /api/me/tournaments?status=lobby,active,completed&limit` (phase-12 plan §7.2, §5.2, D12-8): the viewer's
// registrations with phase, rank and score; `card` only for invite-only tournaments (unlisted, so the list page can
// show them). One statement over `tournament_participants_userId_idx`.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { listMyTournaments } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.mine, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const items = await listMyTournaments(ctx.viewer!, ctx.query.status, ctx.query.limit, ctx.now);
  return { items };
});
