// POST /api/review/[ref]/complete (phase-03 plan §7.2 A7): Finish Review. completedAt is set once; a replay answers
// the same body. 409 analysis_not_done before the review exists.
import { reviewEndpoints } from "@repo/contracts/http/registry";
import { captureServerEvent } from "@/lib/analytics/server-capture";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { completeReview } from "@/lib/services/analysis/walkthrough";

export const dynamic = "force-dynamic";

/** The window in which a stored `completedAt` counts as set by this request (clock difference web ↔ database). */
const FIRST_COMPLETION_WINDOW_MS = 5_000;

/** Whether `completedAt` (ISO) was set by the request that started at `now`. */
function isFirstCompletion(completedAt: string, now: Date): boolean {
  const at = Date.parse(completedAt);
  return Number.isFinite(at) && Math.abs(at - now.getTime()) <= FIRST_COMPLETION_WINDOW_MS;
}

export const POST = route(reviewEndpoints.complete, async (ctx) => {
  const out = await completeReview(rawDb(prisma), ctx.viewer!, ctx.params.ref, ctx.now.getTime());
  if (out === "admin_noop") return new Response(null, { status: 204 });
  // fix-r28: `review_completed_server`, the server-side count of finished reviews (the client's `review_completed`
  // needs analytics consent). Only for the call that set `completedAt`: a replay answers the stored time, which is
  // then older than this request. (The time is the database's, so "this request" is a window, not an equality.)
  if (isFirstCompletion(out.body.completedAt, ctx.now)) {
    const viewer = ctx.viewer!;
    ctx.after(() => captureServerEvent("review_completed_server", {}, viewer.ref));
  }
  return out.body;
});
