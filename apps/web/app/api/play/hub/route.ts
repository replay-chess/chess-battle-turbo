// GET /api/play/hub (native 10 B1): what `/play` renders on the server, for a client that does not render it — the
// Legend tab's positions, the position of the day, the slugs a Friend game may be rated from, the viewer's pool ratings
// and their open human game. Member only, `private, no-store` (the answer changes the moment a game starts or ends).
// 404 while `play-hub-v3` is off (the page then renders the pre-P9 hub). Writes nothing.
import { playEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { loadHubData } from "@/features/play/hub/load-hub.server";
import { getFlags } from "@/lib/flags";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(playEndpoints.hub, async (ctx) => {
  const viewer = ctx.viewer!;
  const flags = await getFlags(viewer);
  if (!flags["play-hub-v3"]) throw new ApiError("not_found");
  const { initial, liveGame } = await loadHubData(viewer, flags, {}, ctx.now);
  return {
    legendPractice: initial.legendPractice,
    positions: initial.positions,
    ratedSlugs: initial.ratedSlugs,
    pod: initial.pod,
    ratings: initial.ratings,
    liveGame,
    serverNow: ctx.now.getTime(),
  };
});
