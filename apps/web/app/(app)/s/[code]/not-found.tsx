// `/s/<code>` not found (phase-09 plan §4.7 `not_found`, HTTP 404): an unknown or revoked code. The start position,
// dimmed and `aria-hidden` (a revoked share's FEN is never shown), "This Position Isn't Available" and Browse Legend
// Positions. `../not-found.tsx` re-exports it for a 404 thrown by this segment's layout (where the gate runs).
import type { Metadata } from "next";
import { SharedPositionNotFound } from "@/features/play/share/SharedPositionScreen";
import { SHARE_COPY } from "@/features/play/share/copy";
import { getViewer } from "@/lib/auth/viewer";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { title: SHARE_COPY.notFoundTitle, robots: null };

export default async function SharedPositionNotFoundPage() {
  const viewer = await getViewer();
  return <SharedPositionNotFound code={null} signedIn={viewer !== null} />;
}
