// GET /api/play/legend/{slug}/resume (native 10 B2): the viewer's unfinished practice game of this legend position, or
// null — the check `/play/legend/<slug>` makes before it starts a game (Q-G1). Member only, `private, no-store`. 404
// for an unknown, unverified or not yet available position and while `learn-v3` is off. Writes nothing, and answers no
// spoiler: the position's own data is GET /api/positions/{slug}.
import { playEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getPositionForPlay } from "@/lib/data/catalog/positions-play";
import { getFlags } from "@/lib/flags";
import { findResumableLegendGame } from "@/lib/games/legend.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(playEndpoints.legendResume, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await getFlags(viewer))["learn-v3"]) throw new ApiError("not_found");
  const position = await getPositionForPlay(ctx.params.slug, { now: ctx.now });
  if (!position) throw new ApiError("not_found", { message: "That position isn't available any more." });
  const open = await findResumableLegendGame(rawDb(prisma), viewer.id, BigInt(position.id));
  return { gameRef: open?.ref ?? null };
});
