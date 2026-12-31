// review:text_ready (phase-07 plan §4.5, §5.6, §7.9): the frame of the game on screen marks A1 and A2 stale and
// refetches the active ones; frames of other games change nothing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { reviewStatusFixture } from "@repo/contracts/http/fixtures/review";
import { userEventFixtures, worstUserEventFixtures } from "@repo/contracts/socket/fixtures/user";
import { qk } from "@/lib/api/keys";
import { applyReviewTextReady, isTextReadyFor, REVIEW_TEXT_EVENT, TEXT_FALLBACK_REFETCH_MS } from "./coach";

const frame = userEventFixtures()[REVIEW_TEXT_EVENT];
const REF = frame.gameRef;

describe("coach handler: review:text_ready", () => {
  it("matches its game only", () => {
    assert.equal(isTextReadyFor(frame, REF), true);
    assert.equal(isTextReadyFor(frame, "cmother0000000000000000000"), false);
    assert.equal(isTextReadyFor(null, REF), false);
    assert.equal(isTextReadyFor({ gameRef: 7 }, REF), false);
    assert.equal(isTextReadyFor(worstUserEventFixtures()[REVIEW_TEXT_EVENT], worstUserEventFixtures()[REVIEW_TEXT_EVENT].gameRef), true);
  });

  it("invalidates the review payload and the status of that game, and refetches the ones being observed", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let detailFetches = 0;
    let statusFetches = 0;
    qc.setQueryData(qk.review.detail(REF), { status: "done" });
    qc.setQueryData(qk.review.status(REF), reviewStatusFixture("done"));
    qc.setQueryData(qk.review.detail("cmother0000000000000000000"), { status: "done" });
    const detail = new QueryObserver(qc, {
      queryKey: qk.review.detail(REF),
      queryFn: async () => {
        detailFetches++;
        return { status: "done", fresh: true };
      },
      staleTime: Infinity,
    });
    const unsubscribe = detail.subscribe(() => undefined);
    // A2 is cached but not on screen: marked stale, not fetched.
    qc.getQueryCache().find({ queryKey: qk.review.status(REF) })!.setOptions({
      queryKey: qk.review.status(REF),
      queryFn: async () => {
        statusFetches++;
        return reviewStatusFixture("done");
      },
    });

    const keys = applyReviewTextReady(qc, REF);
    assert.deepEqual(keys, [qk.review.detail(REF), qk.review.status(REF)]);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(detailFetches, 1, "the review on screen refetches once");
    assert.equal(statusFetches, 0, "an inactive status is only marked stale");
    assert.equal(qc.getQueryState(qk.review.status(REF))?.isInvalidated, true);
    assert.equal(qc.getQueryState(qk.review.detail("cmother0000000000000000000"))?.isInvalidated, false, "another game is untouched");
    unsubscribe();
    qc.clear();
  });

  it("falls back to two delayed refetches, the plan's +8 s and +20 s", () => {
    assert.deepEqual([...TEXT_FALLBACK_REFETCH_MS], [8_000, 20_000]);
  });
});
