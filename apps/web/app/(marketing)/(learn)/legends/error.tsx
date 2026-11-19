"use client";

// S5 error: the legends volume could not be read and there is no cached copy. Try Again re-renders the segment;
// reported to Sentry (lazy SDK).
import { useEffect } from "react";
import Link from "next/link";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { withSentry } from "@/lib/sentry/lazy";
import { LearnScrollFrame } from "../_lib/LearnFrame";

export default function LegendsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    withSentry((Sentry) => Sentry.captureException(error, { tags: { screen: "legends" } }));
  }, [error]);
  return (
    <LearnScrollFrame sub="legends" label="Legends" className="max-w-[560px] items-start">
      <div role="alert" className="flex flex-col items-start gap-2.5" data-testid="legends-error">
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Error</span>
        <h1 className="m-0 font-serif text-[2rem]/none font-normal tracking-[-0.01em]">Failed to fetch the legends</h1>
        <p className="m-0 text-cb-text-soft">The catalogue server didn&apos;t answer. Your connection looks fine.</p>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="secondary" iconStart={<RotateCw />} onClick={reset} data-testid="legends-error-retry">
            Try Again
          </Button>
          <Button asChild variant="text">
            <Link href="/legends/positions">Legend Positions</Link>
          </Button>
        </div>
      </div>
    </LearnScrollFrame>
  );
}
