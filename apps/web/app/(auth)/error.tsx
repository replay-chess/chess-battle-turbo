"use client";

// The (auth) group's error boundary (phase-11 plan §4 S17; owner WP-D). A Phase 11 variant point (interface check R0.1,
// R0.3): NEXT_PUBLIC_PUBLIC_V3 off → the root boundary renders, as today; on → the v3 500 in the marketing chrome
// (../_p11/marketing-error.p11-on.tsx).
import { AuthGroupError } from "../_p11/marketing-error.p11-off";

export default function AuthError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <AuthGroupError {...props} />;
}
