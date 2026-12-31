"use client";

// The (app) group's error boundary with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S17 "Routes": inside the shell, the
// nav keeps working; boards V3Error500, V3iPhoneError500, V3iPadPError500). Owner WP-D. The (app) layout keeps rendering
// (the shell for members, the page's own chrome otherwise), so this draws the 500 body only; members get "Go home" →
// /home and, on iPad portrait, "Your saved work is safe" from the device's data. Signed-out visitors on the group's
// public catalogue pages get the marketing chrome around it.
// Variant point: compiled in place of ./app-error.p11-off.tsx (config/build/p11.mjs).
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import dynamic from "next/dynamic";
import { ErrorFallback } from "@/components/system/ErrorFallback";

// The 500 body loads when a boundary renders, not with every page: error boundaries are part of each route's first
// load (the root one of every route's), and nothing of the error UI is needed until something fails.
// fix-r3: never nothing while the body loads (or when its request is lost): ErrorFallback is the first frame.
const RouteErrorScreen = dynamic(() => import("@/components/system/ErrorBody").then((m) => m.RouteErrorScreen), { loading: () => <ErrorFallback /> });
const PickUpWhereYouLeftOff = dynamic(() => import("@/components/system/PickUpWhereYouLeftOff").then((m) => m.PickUpWhereYouLeftOff));
import { useChrome } from "@/components/shell/chrome-context";

export function AppGroupError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  const chrome = useChrome();
  if (chrome === "shell") {
    return <RouteErrorScreen error={error} reset={reset} boundary="app" homeHref="/home" after={<PickUpWhereYouLeftOff heading="500" />} />;
  }
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text">
      <MarketingTopNav />
      <main className="flex min-h-0 flex-1 flex-col">
        <RouteErrorScreen error={error} reset={reset} boundary="app" homeHref="/" />
      </main>
      <MarketingFooter variant="compact" />
    </div>
  );
}
