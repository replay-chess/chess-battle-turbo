"use client";

// The openings catalogue's error boundary (P8 plan S9; the `/dev/ui/learn/catalogue?state=error` demo shows the same
// state): reports to Sentry (lazy-loaded), then offers a retry and a way back to the legends. Inside the marketing frame, so the
// visitor keeps the navigation.
import Link from "next/link";
import { useEffect } from "react";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withSentry } from "@/lib/sentry/lazy";

export default function OpeningsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    withSentry((sentry) => sentry.captureException(error, { tags: { surface: "openings" }, extra: { digest: error.digest } }));
  }, [error]);
  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="openings" />}>
      <div className="flex min-h-[60dvh] items-center justify-center p-6" data-testid="openings-error">
        <EmptyState
          title="The Openings Didn’t Load"
          body="Something went wrong on our side. Try again in a moment."
          primary={<Button onClick={reset}>Try Again</Button>}
          secondary={
            <Link href="/legends" className="text-sm underline underline-offset-4">
              Browse the Legends
            </Link>
          }
        />
      </div>
    </ViewportStage>
  );
}
