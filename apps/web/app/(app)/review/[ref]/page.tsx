// /review/[ref] (phase-03 plan §5.2): a server component. One statement for the payload (getReview, React cache())
// after the cached viewer; the query cache is seeded and dehydrated, so the client renders the board, both strips
// and the panel with no fetch on mount. No side effects: a router prefetch, a link preview or a crawler rendering it
// queues no engine work (P3-D23); an unanalysed game is enqueued by the client's A3 on mount.
// A missing game and a game the viewer did not play are the same 404 (existence is never revealed).
// P7 (phase-07 §5.6, D24): the one exception is the lazy REVIEW_TEXT enqueue, in `after()` (never on the render path),
// only on a real page render (never a prefetch), with the `review-llm-text` flag on (lib/review/enqueue-review-text.ts).
// The page reads whether the text is due beside the payload, so "writing…" is shown only for text that is queued.
// fix-r28: and the server event `review_rendered {analysis_state}`, also in `after()` and never on a prefetch.
import type { Metadata } from "next";
import { HydrationBoundary } from "@tanstack/react-query";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import type { ReviewDTO } from "@repo/contracts/http/review";
import { ReviewScreen, type ReviewSource } from "@/features/review/components/ReviewScreen";
import { viewFromSearch } from "@/features/review/view-store";
import { reviewGate } from "@/features/review/gate.server";
import { captureServerEvent } from "@/lib/analytics/server-capture";
import { qk } from "@/lib/api/keys";
import { getReview, isNotFound } from "@/lib/data/review";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { coachBreaker } from "@/lib/coach/breaker.server";
import { enqueueReviewTextFor, isPrefetchRequest, reviewTextDecision } from "@/lib/review/enqueue-review-text";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Game Review", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SOURCES: readonly ReviewSource[] = ["game_over", "archive", "home", "deeplink", "share_owner"];

export default async function ReviewPage({ params, searchParams }: { params: Promise<{ ref: string }>; searchParams: Promise<SearchParams> }) {
  const [{ ref }, sp] = await Promise.all([params, searchParams]);
  // The layout already ran the gate; soft navigations skip layouts, so the page repeats it (same cached reads).
  const { viewer, flags } = await reviewGate(ref);

  const qc = getServerQueryClient();
  // Round 9 item K (run 8: an old stored summary kept round 6's faults on every open): with the model text off for the
  // viewer, an outdated text is still rewritten by the server alone (llm:false: no model call, no budget).
  const llmText = flags["review-llm-text"] === true;
  const wantsText = !isPrefetchRequest(await headers());
  // The text decision (one statement, plus the 60 s cached breaker for a gate TEMPLATE) runs beside the payload read.
  const [, decision] = await Promise.all([
    qc.fetchQuery({ queryKey: qk.review.detail(ref), queryFn: () => getReview(viewer, ref) }).catch((err: unknown) => {
      if (isNotFound(err)) notFound();
      throw err;
    }),
    wantsText
      ? reviewTextDecision(rawDb(prisma), { viewerId: viewer.id, ref }, { breakerTripped: async () => (await coachBreaker.state(new Date())).tripped, serverOnly: !llmText }).catch(
          () => null,
        )
      : null,
  ]);

  if (decision?.due) {
    // The page shows "writing…" at once only for text that is really queued (the decision above; dedupe absorbs repeats).
    const key = qk.review.detail(ref);
    const dto = qc.getQueryData<ReviewDTO>(key);
    if ((dto?.review?.textStatus === "template" || dto?.review?.textStatus === "pending") && !dto.review.textJobQueued) {
      qc.setQueryData<ReviewDTO>(key, { ...dto, review: { ...dto.review, textJobQueued: true } });
    }
    after(() => enqueueReviewTextFor(rawDb(prisma), decision).catch(() => undefined));
  }

  // fix-r28: `review_rendered`, the server-side count of review opens (the client's `review_opened` needs analytics
  // consent). Only on a real page render, never a prefetch; sent after the response.
  if (wantsText) {
    const analysisState = qc.getQueryData<ReviewDTO>(qk.review.detail(ref))?.status;
    if (analysisState) after(() => captureServerEvent("review_rendered", { analysis_state: analysisState }, viewer.ref));
  }

  const view = viewFromSearch({ tab: one(sp.tab), ply: one(sp.ply), m: one(sp.m) });
  const from = one(sp.from);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <ReviewScreen
        refId={ref}
        initialTab={view.tab}
        initialPly={view.ply}
        initialMoment={view.momentIndex}
        flags={{ share: flags["review-share"] }}
        source={SOURCES.includes(from as ReviewSource) ? (from as ReviewSource) : undefined}
      />
    </HydrationBoundary>
  );
}
