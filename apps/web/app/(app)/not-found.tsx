// The (app) group's 404 (phase-11 plan §4 S16; owner WP-D): `notFound()` from any (app) page without an entity 404 of
// its own (e.g. /train/session/<bad-ref>/summary). HTTP 404, noindex. A Phase 11 variant point (interface check R0.1,
// R0.3): NEXT_PUBLIC_PUBLIC_V3 off → today's root 404 body; on → the v3 404 inside the shell
// (../_p11/app-not-found.p11-on.tsx).
import type { Metadata } from "next";
import { AppNotFound } from "../_p11/app-not-found.p11-off";

export const metadata: Metadata = { title: "Page Not Found", robots: { index: false, follow: false } };

export default function AppGroupNotFound() {
  return <AppNotFound />;
}
