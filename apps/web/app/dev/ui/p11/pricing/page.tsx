// /dev/ui/p11/pricing (phase-11 plan S2-S3; allocation §1.1.4): the v3 pricing view in every board state, on fixtures
// (no network, no checkout). Fails closed outside dev/test (app/dev/layout.tsx).
//   state=logged_out|logged_in|required|member|checkout_failed|trial_used   V3Pricing (+ V3PaywallHard = required)
//   state=payment_issue|ended|already_member|resolving|pending|not_configured|trial_member|admin   not drawn, required
//   state=lifetime|lifetime_pending   the lifetime purchase (owned; a subscriber's lifetime checkout starting)
//   plan=monthly|yearly                                                             the toggle's starting value
// Each state is also reached from real rows on /pricing (e2e/specs/public/pricing.spec.ts): users R (logged_in), Q
// (trial_used), A (member), leased personas (payment_banner → payment_issue, lapsed → ended).
import type { Metadata } from "next";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { MarketingFooter } from "@/components/marketing/Footer";
import { PricingDemo } from "./PricingDemo";
import { PRICING_DEMO_STATES, type PricingDemoState } from "./states";

export const metadata: Metadata = { title: "Pricing Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function PricingDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const raw = one(p.state) ?? "logged_out";
  const state: PricingDemoState = (PRICING_DEMO_STATES as readonly string[]).includes(raw) ? (raw as PricingDemoState) : "logged_out";
  const plan = one(p.plan) === "yearly" ? "yearly" : "monthly";
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text" data-testid="pricing-demo" data-demo={`V3Pricing.${state}`}>
      <MarketingTopNav />
      <main data-rc-lock="" className="flex min-h-0 flex-1 flex-col">
        <PricingDemo state={state} plan={plan} footer={<MarketingFooter variant="full" />} />
      </main>
    </div>
  );
}
