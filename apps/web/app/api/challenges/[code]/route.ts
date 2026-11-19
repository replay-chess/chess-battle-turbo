// CHL-2 `GET /api/challenges/{code}` and CHL-5 `DELETE /api/challenges/{code}` (phase-09 plan §7.1, §7.5, §11).
//
// GET is public and never reads the session (route class `api`, auth `public`): the same projection for everyone,
// `public-static` (CDN 10 s + swr 30) tagged `challenges` and `challenge:<code>`, never a Set-Cookie, no email,
// id or billing field. Expiry is derived from the database clock (GETs never write). A malformed or unknown code → 404.
//
// DELETE cancels: the creator only (403 otherwise; ownership checked inside the conditional UPDATE), even when their
// membership lapsed; cancelled again → 204; accepted → 409 already_started + gameRef. A change purges the cached
// projection now and the CDN copy after the response.
import { challengeCacheTag } from "@repo/contracts/http/play-paths";
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` area entry (the tsx route walkers load this file too).
import { cancelChallenge } from "@repo/domain/play/cancelChallenge";
import { getChallengePublic } from "@repo/domain/play/getChallengePublic";
import { ApiError } from "@/lib/api/api-error";
import { cacheTagHeader } from "@/lib/api/cache";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { challengeDeps, purgeChallenge, toApiError } from "@/lib/data/challenges";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = route(playEndpoints.challengeGet, async (ctx) => {
  const record = await getChallengePublic(rawDb(prisma), ctx.params.code, challengeDeps());
  if (!record) throw new ApiError("not_found");
  return respondWith(record.dto, {
    headers: { "Vercel-Cache-Tag": cacheTagHeader(["challenges", challengeCacheTag(ctx.params.code)]) },
  });
});

export const DELETE = route(playEndpoints.challengeCancel, async (ctx) => {
  try {
    const out = await cancelChallenge(rawDb(prisma), { code: ctx.params.code, me: ctx.viewer!.id });
    if (out.changed) purgeChallenge(ctx, ctx.params.code);
    return undefined;
  } catch (err) {
    throw toApiError(err);
  }
});
