// The root 404 (phase-11 plan §4 S16, §9.1 "root 404 static"; owner WP-D): unmatched URLs and notFound() outside a
// group with its own not-found. A Phase 11 variant point (interface check R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → today's
// "Off the Board" page; on → the static v3 404 with both chromes (./_p11/not-found.p11-on.tsx). Static either way: no
// auth(), no cookies, no dynamic API, so the build prerenders it and the CDN serves it.
import { NotFoundPage, notFoundMetadata } from "./_p11/not-found.p11-off";

export const metadata = notFoundMetadata;

export default function NotFound() {
  return <NotFoundPage />;
}
