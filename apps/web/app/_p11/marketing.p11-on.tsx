// The (marketing) layout body with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan D1, D2, D5, §4.0). Owner WP0-SHELL.
//
// The marketing shell: MarketingTopNav, the page, MarketingFooter (full). No Clerk and no TanStack Query: signed-in
// state comes from the cookie hint (D3); pages that need Clerk (pricing) mount AppProviders in their own layout.
// Pages steer the shell with markers, no JavaScript (CSS `:has()`):
// - `data-rc-lock` on the page root: a one-viewport page (§4 "Scroll mode: lock"): the shell is exactly 100dvh and does
//   not scroll; the page's named panels scroll;
// - `data-rc-own-footer`: the page draws its own footer (the compact one), so the shell's full footer is hidden;
// - `data-rc-legacy-page` (LegacyPublicPage): a pre-v3 page that draws its own Navbar and Footer: the shell's chrome is
//   hidden until the page's v3 variant replaces it (WP-A, WP-B).
// Variant point: compiled in place of ./marketing.p11-off.tsx (config/build/p11.mjs).
import { Fragment } from "react";
import { MarketingFooter } from "@/components/marketing/Footer";
import { SkipLink } from "@/components/marketing/SkipLink";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { SEGMENT_SLOT_KEY } from "@/lib/react/segment-slot";

const MKT_CONTENT_ID = "mkt-content";

export function MarketingLayoutBody({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-rc-mkt=""
      className="group/mkt flex min-h-dvh flex-col bg-cb-bg font-sans text-cb-text has-[[data-rc-lock]]:h-dvh has-[[data-rc-lock]]:overflow-hidden"
    >
      <div className="contents group-has-[[data-rc-legacy-page]]/mkt:hidden">
        <SkipLink target={MKT_CONTENT_ID} />
        <MarketingTopNav />
      </div>
      {/* The skip link's target: the page starts here (a zero-size focus point; Tab goes on into the page). */}
      <span id={MKT_CONTENT_ID} tabIndex={-1} className="sr-only" />
      {/* The page segment in a keyed Fragment, not straight under this div: see lib/react/segment-slot.ts (FIX-1, #418). */}
      <Fragment key={SEGMENT_SLOT_KEY}>{children}</Fragment>
      <div className="contents group-has-[[data-rc-legacy-page]]/mkt:hidden group-has-[[data-rc-own-footer]]/mkt:hidden group-has-[[data-rc-lock]]/mkt:hidden">
        <MarketingFooter variant="full" />
      </div>
    </div>
  );
}
