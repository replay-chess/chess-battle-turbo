"use client";

// The (marketing) group's error boundary (phase-11 plan §4 S17; owner WP-D). A Phase 11 variant point (interface check
// R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → the root boundary renders, as today; on → the v3 500 in the marketing shell
// (../_p11/marketing-error.p11-on.tsx).
import { MarketingGroupError } from "../_p11/marketing-error.p11-off";

export default function MarketingError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <MarketingGroupError {...props} />;
}
