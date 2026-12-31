// A 404 thrown by `/s/[code]/layout.tsx` (the gate) is caught by this parent segment's boundary (a layout's errors go
// to its parent): the same `not_found` screen as `./[code]/not-found.tsx`, with HTTP 404.
import type { Metadata } from "next";
import { SHARE_COPY } from "@/features/play/share/copy";
import { SharedPositionNotFound } from "@/features/play/share/SharedPositionScreen";
import { getViewer } from "@/lib/auth/viewer";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { title: SHARE_COPY.notFoundTitle, robots: null };

export default async function SharedPositionsNotFound() {
  const viewer = await getViewer();
  return <SharedPositionNotFound code={null} signedIn={viewer !== null} />;
}
