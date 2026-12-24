// POST /api/review/[ref]/complete (phase-03 plan §7.2 A7): Finish Review. completedAt is set once; a replay answers
// the same body. 409 analysis_not_done before the review exists.
//
// GET (native 08 B1): what `/review/[ref]/complete` renders, for a client that does not render it. The reader gate of A1
// (requireReviewReader), 404 for a non-player, the same 409. `private-etag` over the body. Writes nothing.
import { reviewEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { getReviewComplete } from "@/lib/services/analysis/read";
import { requireReviewReader } from "@/lib/services/analysis/reader";
import { completeReview } from "@/lib/services/analysis/walkthrough";

export const dynamic = "force-dynamic";

export const GET = route(reviewEndpoints.completeView, async (ctx) => {
  const viewer = await requireReviewReader(ctx);
  const flags = await getFlags(viewer);
  return getReviewComplete(rawDb(prisma), viewer, ctx.params.ref, ctx.now.getTime(), { shareEnabled: flags["review-share"] === true });
});

export const POST = route(reviewEndpoints.complete, async (ctx) => {
  const out = await completeReview(rawDb(prisma), ctx.viewer!, ctx.params.ref, ctx.now.getTime());
  if (out === "admin_noop") return new Response(null, { status: 204 });
  return out.body;
});
