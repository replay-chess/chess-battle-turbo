"use client";

// The (app) group's error boundary (phase-11 plan §4 S17; owner WP-D): a page of the group threw. A Phase 11 variant
// point (interface check R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → the root boundary renders, as today; on → the v3 500
// inside the shell (../_p11/app-error.p11-on.tsx).
import { AppGroupError } from "../_p11/app-error.p11-off";

export default function AppError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <AppGroupError {...props} />;
}
