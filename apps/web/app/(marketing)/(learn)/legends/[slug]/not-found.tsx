// S6 not found / hidden legend (phase-08 plan S6): HTTP 404 with the Learn chrome and a way back to the catalogue.
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { LearnScrollFrame } from "../../_lib/LearnFrame";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function LegendNotFound() {
  return (
    <LearnScrollFrame sub="legends" label="Legend not found" className="max-w-[560px] items-start">
      <div role="alert" className="flex flex-col items-start gap-2.5" data-testid="legend-not-found">
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Error</span>
        <h1 className="m-0 font-serif text-[2rem]/none font-normal tracking-[-0.01em]">Legend not found</h1>
        <p className="m-0 text-cb-text-soft">This link may be old, or the legend is not in the catalogue. The other legends are still there.</p>
        <Button asChild variant="secondary">
          <Link href="/legends">Back to Legends</Link>
        </Button>
      </div>
    </LearnScrollFrame>
  );
}
