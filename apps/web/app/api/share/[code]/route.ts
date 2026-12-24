// PATCH / DELETE /api/share/[code] (phase-03 plan §7.2 A11, §5.4, §5.5, §11.3): the owner's username toggle and Stop
// Sharing. Owner only (`shares.ownerId`, 404 otherwise, admins included); not flagged, so an owner can always turn a
// link off. PATCH recomputes only the sharer's name in the frozen snapshot and bumps `imageVersion` (the image URL's
// `?v=`); 410 gone for a revoked or expired link. DELETE sets `revokedAt` once; a repeat is 204 too. A change purges
// the ISR page and its data-cache entry now (`revalidateTag("share:<code>")`) and the image's CDN copy in `after()`.
//
// GET (native 08 B7): the frozen snapshot `/r/<code>` renders, for a link that opens in an app. Public, never reads the
// session (`public-static`, tags `shares` and `share:<code>`: the same purge drops the CDN copy). 404 for an unknown
// code, 410 `gone` for a revoked or expired link and for a shared position (those are at /api/shared-positions/<code>).
import { shareEndpoints } from "@repo/contracts/http/registry";
import { shareCacheTag, shareImagePath, sharePagePath } from "@repo/contracts/http/share";
import { ApiError } from "@/lib/api/api-error";
import { cacheTagHeader } from "@/lib/api/cache";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { siteOrigin } from "@/lib/routes";
import { getPublicShare, purgeShare, revokeShare, updateShare } from "@/lib/services/analysis/share";

export const dynamic = "force-dynamic";

export const GET = route(shareEndpoints.get, async (ctx) => {
  const code = ctx.params.code;
  const share = await getPublicShare(rawDb(prisma), code);
  if (share.state === "not_found") throw new ApiError("not_found", { message: "This review link isn't available." });
  if (share.state === "gone") throw new ApiError("gone", { message: "This review link is no longer available." });
  const origin = siteOrigin();
  return respondWith(
    {
      code,
      url: `${origin}${sharePagePath(code)}`,
      imageUrl: `${origin}${shareImagePath(code, share.imageVersion)}`,
      expiresAt: share.expiresAt,
      review: share.snapshot,
    },
    { headers: { "Vercel-Cache-Tag": cacheTagHeader([...(shareEndpoints.get.publicStatic?.tags ?? []), shareCacheTag(code)]) } },
  );
});

export const PATCH = route(shareEndpoints.update, async (ctx) => {
  const out = await updateShare(rawDb(prisma), ctx.viewer!, ctx.params.code, ctx.body.showUsername);
  if (out.changed) purgeShare(ctx, ctx.params.code);
  return out.dto;
});

export const DELETE = route(shareEndpoints.revoke, async (ctx) => {
  await revokeShare(rawDb(prisma), ctx.viewer!, ctx.params.code);
  purgeShare(ctx, ctx.params.code);
  return undefined;
});
