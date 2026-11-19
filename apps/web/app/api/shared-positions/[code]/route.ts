// SP-2 `GET` and SP-3 `DELETE /api/shared-positions/{code}` (phase-09 plan §7.1, §8.10, §11.1–§11.3).
//
// SP-2 is public and never reads the session (`public-static`: CDN 1 h + stale 1 day, tags `shared-positions` and
// `share:<code>`; no Set-Cookie). 404 for an unknown code (or a review share's code), 410 `gone` (`revoked`) after Stop
// Sharing. Its body never carries the source game, the ply, the colour or the opponent.
// SP-3 is the owner's Stop Sharing (any signed-in owner, even lapsed; 403 for anyone else, 404 unknown; a repeat is
// 204). It purges the page data now and the CDN copies of SP-2 and OG-2 after the response.
import { playEndpoints } from "@repo/contracts/http/registry";
import { shareCacheTag } from "@repo/contracts/http/share";
import { ApiError } from "@/lib/api/api-error";
import { cacheTagHeader } from "@/lib/api/cache";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { purgePositionShare, readSharePublic, revokePositionShare } from "@/lib/data/shares.api";

export const dynamic = "force-dynamic";

export const GET = route(playEndpoints.sharedPositionGet, async (ctx) => {
  const code = ctx.params.code;
  const read = await readSharePublic(code);
  if (read.state === "unknown") throw new ApiError("not_found", { message: "This position isn't available." });
  if (read.state === "revoked") throw new ApiError("gone", { message: "This position isn't available.", details: { reason: "revoked" } });
  return respondWith(read.share, {
    headers: { "Vercel-Cache-Tag": cacheTagHeader([...(playEndpoints.sharedPositionGet.publicStatic?.tags ?? []), shareCacheTag(code)]) },
  });
});

export const DELETE = route(playEndpoints.sharedPositionRevoke, async (ctx) => {
  await revokePositionShare(ctx.viewer!, ctx.params.code);
  purgePositionShare(ctx, ctx.params.code);
  return undefined;
});
