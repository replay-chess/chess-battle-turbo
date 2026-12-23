// The (app) group's 404 (phase-11 plan §4 S16; owner WP-D): `notFound()` from any (app) page without an entity 404 of
// its own (e.g. /train/session/<bad-ref>/summary). HTTP 404, noindex. A Phase 11 variant point (interface check R0.1,
// R0.3): NEXT_PUBLIC_PUBLIC_V3 off → today's root 404 body; on → the v3 404 inside the shell
// (../_p11/app-not-found.p11-on.tsx).
import type { Metadata } from "next";
import { AppNotFound } from "../_p11/app-not-found.p11-off";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { title: "Page Not Found", robots: null };

export default function AppGroupNotFound() {
  return <AppNotFound />;
}
