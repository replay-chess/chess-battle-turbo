// `/pricing` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S2-S3; interface check R0.1, R0.3). A variant point:
// compiled in place of ./PricingPage.p11-off.tsx (config/build/p11.mjs), so an on-build ships none of the pre-v3
// pricing page's client code and an off-build none of this.
//
// Static (D5): the page reads no request data (`searchParams` is never awaited), so it is prerendered and served from
// the CDN; the query string is read on the client by PricingStateIsland inside `<Suspense>`, whose fallback is the
// signed-out view (crawlers and no-JS visitors get the whole page). Canonical `/pricing` for every variant (layout
// metadata). One viewport (`data-rc-lock`, §4 "Scroll mode"): the marketing shell is exactly 100dvh and the page's
// panel scrolls; the narrow layouts end their panel with the full footer and keep the CTA bar pinned below it.
import { Suspense } from "react";
import { MarketingFooter } from "@/components/marketing/Footer";
import { PricingFallback, PricingStateIsland } from "./PricingStateIsland";

export type PricingPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the off variant reads them; this one must not (static)
export function PricingPage(_props: PricingPageProps) {
  const footer = <MarketingFooter variant="full" />;
  return (
    <main data-rc-lock="" data-testid="pricing-v3" className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={<PricingFallback footer={footer} />}>
        <PricingStateIsland footer={footer} />
      </Suspense>
      {/* From 900 px wide the panel ends without the full footer (it shows on the narrow layouts only): the compact
          line keeps Terms, Privacy and Cookie settings on the page (staging 2026-12-04: /pricing at 1440 had none). */}
      <MarketingFooter variant="compact" className="max-[899px]:hidden" />
    </main>
  );
}
