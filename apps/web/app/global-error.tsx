"use client";

// The global error page (phase-11 plan §4 S18; owner WP-D): the root layout itself failed, so this renders its own
// <html> and <body>. A Phase 11 variant point (interface check R0.1, R0.3): NEXT_PUBLIC_PUBLIC_V3 off → today's page;
// on → the self-contained v3 page (inline styles, system fonts, works with every stylesheet blocked:
// ./_p11/global-error.p11-on.tsx).
import { GlobalErrorPage } from "./_p11/global-error.p11-off";

export default function GlobalError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <GlobalErrorPage {...props} />;
}
