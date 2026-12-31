// /openings/<slug> for an unknown slug (P8 plan S10): a 404 inside the Learn chrome, with the way back to the catalogue
// and its search. Its title is the page's one h1, as on the legend and position not-found pages.
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { LearnScrollFrame } from "../../_lib/LearnFrame";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function OpeningNotFound() {
  return (
    <LearnScrollFrame sub="openings" label="Opening not found" className="max-w-[560px] items-start">
      <div role="alert" className="flex flex-col items-start gap-2.5" data-testid="opening-not-found">
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Error</span>
        <h1 className="m-0 font-serif text-[2rem]/none font-normal tracking-[-0.01em]">We Couldn’t Find That Opening</h1>
        <p className="m-0 text-cb-text-soft">It may have moved. Search the catalogue by name, ECO code or moves.</p>
        <Button asChild>
          <Link href="/openings">Browse Openings</Link>
        </Button>
      </div>
    </LearnScrollFrame>
  );
}
