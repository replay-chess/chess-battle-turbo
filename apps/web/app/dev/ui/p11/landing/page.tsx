// /dev/ui/p11/landing (phase-11 plan S1; allocation §1.1.4): the v3 landing in every V3Landing state, on the page's own
// components (no network). Fails closed outside dev/test (app/dev/layout.tsx; prod-guard.spec.ts proves the 404).
//   state=default|loading|signed_in   loading: the hero board's skeleton; signed_in: the hero and price-card CTAs
// The real page reaches `default` signed out and `signed_in` with a member's cookie (e2e/specs/public/landing.spec.ts);
// the header here follows the visitor's own cookie hint (the top nav is the shared chrome, not part of the demo).
import type { Metadata } from "next";
import { LANDING_STATES, LandingView, type LandingState } from "@/app/(marketing)/_landing/LandingView";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";

export const metadata: Metadata = { title: "Landing Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;

function stateOf(v: string | string[] | undefined): LandingState {
  const s = Array.isArray(v) ? v[0] : v;
  return (LANDING_STATES as readonly string[]).includes(s ?? "") ? (s as LandingState) : "default";
}

export default async function LandingDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const state = stateOf((await searchParams).state);
  return (
    <div className="flex min-h-dvh flex-col bg-cb-bg font-sans text-cb-text" data-testid="landing-demo" data-demo={`V3Landing.${state}`}>
      <MarketingTopNav />
      <LandingView state={state} demo />
      <MarketingFooter variant="full" />
    </div>
  );
}
