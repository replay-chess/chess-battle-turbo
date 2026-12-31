"use client";

// `review_text_viewed`, once per surface per page view, with the FINAL source (fix-r29). The coach line first shows the
// template and swaps to the coach's text when it arrives (`review:text_ready`); each component reported every source
// it showed, so one view of a review counted twice (template, then llm).
//   - the coach's text is on screen, or no text is being written: reported now;
//   - the template is on screen while the coach's text may still come: reported when it arrives (as `llm`), or with
//     `template` when the reader leaves first (the component unmounts, or the page is hidden for good).
import { useEffect, useRef } from "react";
import { trackCoach } from "@/lib/analytics/coach-events";
import { markLeaving } from "@/lib/analytics/posthog-client";

export type ReviewTextView = {
  /** The flag is on, not a demo, and a line is on screen. */
  enabled: boolean;
  surface: "review" | "game_over";
  source: "llm" | "template";
  verified: boolean;
  /** The template is shown and the coach's text may still replace it. */
  pending: boolean;
};

/** What to do with the current state: report it now, or wait for the swap (pure; unit-tested). */
export function reviewTextViewStep(view: ReviewTextView, reported: boolean): "report" | "wait" | "none" {
  if (reported || !view.enabled) return "none";
  return view.source === "llm" || !view.pending ? "report" : "wait";
}

export function useReviewTextViewed(view: ReviewTextView): void {
  const { enabled, surface, source, verified, pending } = view;
  const reported = useRef(false);
  const latest = useRef<ReviewTextView | null>(null);

  useEffect(() => {
    const now: ReviewTextView = { enabled, surface, source, verified, pending };
    latest.current = now;
    if (reviewTextViewStep(now, reported.current) !== "report") return;
    reported.current = true;
    trackCoach("review_text_viewed", { source, verified, surface });
  }, [enabled, surface, source, verified, pending]);

  // The reader left while the template was still the text: that is what they saw.
  useEffect(() => {
    const flush = (leaving: boolean) => {
      const last = latest.current;
      if (!last || reviewTextViewStep(last, reported.current) !== "wait") return;
      reported.current = true;
      trackCoach("review_text_viewed", { source: last.source, verified: last.verified, surface: last.surface });
      if (leaving) markLeaving();
    };
    const onHide = () => flush(true);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flush(false);
    };
  }, []);
}
