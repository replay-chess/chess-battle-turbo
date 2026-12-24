// TOU-2 `GET /api/tournaments/{slug}` (phase-12 plan §7.2, §5.4, D12-8, D12-9): the snapshot (card, positions, host,
// top-board hint, standings version, server clock). Public, the same bytes for every viewer at one instant; never the
// invite code; never a write (expiry is the scheduler's job, AA F-22). 404 for an unknown slug or a tournament
// cancelled more than 24 h ago. Data Cache 30 s + CDN 5 s, tag `tournament:<slug>`.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentTag } from "@repo/contracts/http/tournaments";
import { ApiError } from "@/lib/api/api-error";
import { tournamentsV3EnvGate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { getTournamentSnapshot, requireArenaCode } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.get, envGate: tournamentsV3EnvGate }, async (ctx) => {
  // fix-r16 item 1: an invite-only arena answers only with its code (`c`), else 404 as an unknown slug (access.ts).
  const snapshot = await getTournamentSnapshot(ctx.params.slug, ctx.now);
  if (!snapshot) throw new ApiError("not_found");
  await requireArenaCode(ctx.params.slug, ctx.req.url, snapshot.tournament.visibility);
  ctx.cacheTags(tournamentTag(ctx.params.slug));
  return snapshot;
});
