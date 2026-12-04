"use client";

// The (marketing) and (auth) groups' error boundaries with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S17 "Routes":
// marketing chrome; boards V3Error500, V3iPhoneError500). Owner WP-D.
// - (marketing): the group layout (the marketing shell: top nav) keeps rendering; the page is locked to one viewport
//   (`data-rc-lock`) and draws the compact footer itself (`data-rc-own-footer`), as the one-viewport marketing pages do.
// - (auth): the group layout is providers only (each auth page draws its own shell), so this draws the marketing top
//   nav and the compact footer around the body.
// Both report as boundary `marketing` (the analytics registry's closed set: app | marketing | root).
// Variant point: compiled in place of ./marketing-error.p11-off.tsx (config/build/p11.mjs).
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import dynamic from "next/dynamic";
import { ErrorFallback } from "@/components/system/ErrorFallback";

// The 500 body loads when a boundary renders, not with every page: error boundaries are part of each route's first
// load (the root one of every route's), and nothing of the error UI is needed until something fails.
// fix-r3: never nothing while the body loads (or when its request is lost): ErrorFallback is the first frame.
const RouteErrorScreen = dynamic(() => import("@/components/system/ErrorBody").then((m) => m.RouteErrorScreen), { loading: () => <ErrorFallback /> });

export function MarketingGroupError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  return (
    <div data-rc-lock="" data-rc-own-footer="" className="flex min-h-0 flex-1 flex-col">
      <main className="flex min-h-0 flex-1 flex-col">
        <RouteErrorScreen error={error} reset={reset} boundary="marketing" homeHref="/" />
      </main>
      <MarketingFooter variant="compact" />
    </div>
  );
}

export function AuthGroupError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text">
      <MarketingTopNav />
      <main className="flex min-h-0 flex-1 flex-col">
        <RouteErrorScreen error={error} reset={reset} boundary="marketing" homeHref="/" />
      </main>
      <MarketingFooter variant="compact" />
    </div>
  );
}
