"use client";

// fix-r28: `review_complete_viewed {moments, found}`, once per mount of /review/[ref]/complete. The page is a server
// component with plain links, so nothing told product analytics that the end of the review funnel was reached (the
// only event near it, `review_completed`, is sent by Finish Review on the page before, and a direct visit sends none).
// Counts only (0–3): no ref, no names.

import { useEffect, useRef } from "react";
import { trackReview } from "../telemetry";

/** The event's properties: both counts inside the registry's 0–3. */
export function completeViewedProps(moments: number, found: number): { moments: number; found: number } {
  const m = Math.max(0, Math.min(3, Math.trunc(moments)));
  return { moments: m, found: Math.max(0, Math.min(m, Math.trunc(found))) };
}

export function CompleteViewed({ moments, found }: { moments: number; found: number }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    trackReview("review_complete_viewed", completeViewedProps(moments, found));
  }, [moments, found]);
  return null;
}
