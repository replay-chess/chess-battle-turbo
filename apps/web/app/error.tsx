"use client";

// The root error boundary (phase-11 plan §4 S17; owner WP-D): errors that no group boundary caught, i.e. those thrown by
// a group layout itself. A Phase 11 variant point (interface check R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → today's
// "Position Lost" page; on → the v3 500 without a shell (./_p11/root-error.p11-on.tsx).
import { RootErrorPage } from "./_p11/root-error.p11-off";

export default function RootError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RootErrorPage {...props} />;
}
