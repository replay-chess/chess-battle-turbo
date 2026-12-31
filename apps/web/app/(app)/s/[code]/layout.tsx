// `/s/<code>` gate (phase-09 plan §4.7, §7.6; interface check §0.1, §0.3). It runs before the page's loading.tsx
// streams (P2 FIX-A rule), so an unknown or revoked share is a real HTTP 404 and an upper-case code a redirect:
//   - the code is normalised (P3's lower-case share codes; O → 0, I/L → 1, hyphens dropped); not a code → 404;
//   - signed-in viewers see shares only with `play-hub-v3` on (404 off: flag off = today's site); signed-out visitors
//     see every live share (only flagged members can create one);
//   - unknown, revoked or a review share's code → 404 (`../not-found.tsx` renders the `not_found` screen).
// The page reads the same request-cached loaders (`getViewer`, `getFlags`, `loadSharePublic`): no second statement.
import { notFound, redirect } from "next/navigation";
import { positionSharePath } from "@repo/contracts/http/play-paths";
import { normaliseCode } from "@repo/game-core/codes/normalise";
import { getViewer } from "@/lib/auth/viewer";
import { loadSharePublic } from "@/lib/data/shares";
import { getFlags } from "@/lib/flags";

export default async function SharedPositionLayout({ params, children }: { params: Promise<{ code: string }>; children: React.ReactNode }) {
  const { code: raw } = await params;
  const code = normaliseCode("share", decodeURIComponent(raw));
  if (!code) notFound();
  if (code !== raw) redirect(positionSharePath(code));
  const viewer = await getViewer();
  if (viewer && !(await getFlags(viewer))["play-hub-v3"]) notFound();
  const read = await loadSharePublic(code);
  if (read.state !== "live") notFound();
  return children;
}
