// The review DAL for server components (phase-03 plan §5.2, §5.3, §7.3): React cache() per request around the same
// one-statement reads the API routes use (lib/services/analysis/read.ts), so the RSC first paint and A1 / A2 agree
// byte for byte. Server-only. Pages call these after `requireMemberPage()` (the layout gate) and turn a DataError
// `not_found` into notFound() (`isNotFound` from ./errors). No function here writes, except getReviewStatus's
// declared lazy legend-facts insert; nothing here enqueues (P3-D23).
import "server-only";
import { cache } from "react";
import type { ReviewCompleteView, ReviewDTO, ReviewStatusDTO } from "@repo/contracts/http/review";
import type { Viewer } from "@/lib/auth/viewer";
import { requestNow } from "@/lib/api/now";
import { getFlags } from "@/lib/flags";
import { withOwnReviewProvisional } from "@/lib/games/displayed-rating";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import {
  getReview as readReview,
  getReviewComplete as readReviewComplete,
  getReviewStatus as readReviewStatus,
  probeReview,
} from "@/lib/services/analysis/read";

export { DataError, isNotFound } from "./errors";

/**
 * Whether the viewer may see the game's review (a player, or an admin): the one-statement probe. The /review/[ref]
 * layout calls it before anything streams, so a missing game and another member's game answer HTTP 404 (the page's
 * own notFound() runs after loading.tsx has sent a 200).
 */
export const reviewVisible = cache(
  async (viewer: Viewer, ref: string): Promise<boolean> => (await probeReview(rawDb(prisma), viewer, ref)) !== null,
);

/**
 * ReviewDTO for `qk.review.detail(ref)`; throws DataError not_found for an unknown game or a non-player. The viewer's
 * own card carries the pool's provisional mark with `play-hub-v3` on (fix-r3; A1 does the same, so a refetch agrees).
 */
export const getReview = cache(async (viewer: Viewer, ref: string): Promise<ReviewDTO> => {
  const [{ dto, row }, flags] = await Promise.all([readReview(rawDb(prisma), viewer, ref, (await requestNow()).getTime()), getFlags(viewer)]);
  return flags["play-hub-v3"] ? withOwnReviewProvisional(dto, viewer.ratings, row.ratedSinceStart) : dto;
});

/** ReviewStatusDTO for `qk.review.status(ref)` (the game-over card's server seed). */
export const getReviewStatus = cache(async (viewer: Viewer, ref: string): Promise<ReviewStatusDTO> => {
  const { dto } = await readReviewStatus(rawDb(prisma), viewer, ref, (await requestNow()).getTime());
  return dto;
});

/**
 * The `/review/[ref]/complete` view (RSC only, no client query). Throws DataError not_found (non-player) or
 * `conflict {reason: analysis_not_done}` (the page redirects to the review). `shareEnabled` = the `review-share` flag.
 */
export const getReviewComplete = cache(
  async (viewer: Viewer, ref: string, shareEnabled: boolean): Promise<ReviewCompleteView> =>
    readReviewComplete(rawDb(prisma), viewer, ref, (await requestNow()).getTime(), { shareEnabled }),
);
