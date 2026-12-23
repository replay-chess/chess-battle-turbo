// /review/<ref>/** not found, from the [ref] layout's check (a missing game or another member's game, HTTP 404): the
// same UI as review/[ref]/not-found.tsx (plan §11.1), which still serves the page's own notFound().
// Phase 11 (phase-11 plan §4 S16 `missing_game`; owner WP-D): with NEXT_PUBLIC_PUBLIC_V3 on, the v3 "Game Not Found"
// (the review's own test id kept); off, P3's page, unchanged.
import { ReviewNotFound } from "@/features/review/components/ReviewNotFound";
import { NotFoundBody } from "@/components/system/NotFoundBody";
import { NotFoundPath } from "@/components/system/NotFoundPath";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function ReviewSegmentNotFound() {
  if (PUBLIC_V3) {
    return <NotFoundBody kind="missing_game" pathLine={<NotFoundPath prefix="Review" variant="missing_game" />} data-testid="review-not-found" />;
  }
  return <ReviewNotFound />;
}
