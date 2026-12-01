"use client";

// S1 `error` (phase-08 plan S1, `V3TryCatalogue` `error`): the positions volume could not be read and there is no cached
// copy. "Failed to fetch chess positions" + Try Again (re-renders the segment); the list reads "Nothing to show yet."
// Reported to Sentry (lazy SDK) with the error digest. Its height leaves out the safe-area insets, as LearnScrollFrame's
// does: with them the page scrolled by the insets on phones and iPad portrait (layout/learn.one-viewport.spec.ts).
import { useEffect } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { withSentry } from "@/lib/sentry/lazy";
import { LearnBoardFrame } from "../../_lib/LearnFrame";

export default function LegendPositionsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    withSentry((Sentry) => Sentry.captureException(error, { tags: { screen: "legend_positions" } }));
  }, [error]);
  return (
    <LearnBoardFrame signedInCta="home">
    <div className="flex h-[calc(100dvh-var(--topbar)-var(--safe-top)-var(--safe-bottom))] items-center-safe justify-center overflow-y-auto p-6 [@media(max-height:480px)]:p-4" data-testid="positions-error">
      <div className="flex w-full max-w-[440px] flex-col gap-3.5">
        <h1 className="m-0 font-serif text-[2.25rem]/none font-normal tracking-[-0.01em]">Legend Positions</h1>
        <div role="alert" className="flex flex-col gap-2 border border-cb-border bg-cb-surface p-4">
          <span className="font-medium">Failed to fetch chess positions</span>
          <span className="text-cb-text-soft">The position server didn&apos;t answer. Your connection looks fine.</span>
          <Button variant="secondary" size="md" iconStart={<RotateCw />} onClick={reset} className="self-start" data-testid="positions-error-retry">
            Try Again
          </Button>
        </div>
        <div className="border border-cb-border bg-cb-surface">
          <div className="border-b border-cb-border px-3.5 py-2.5 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">
            Featured positions
          </div>
          <p className="m-0 p-4 text-cb-text-soft">Nothing to show yet.</p>
        </div>
      </div>
    </div>
    </LearnBoardFrame>
  );
}
