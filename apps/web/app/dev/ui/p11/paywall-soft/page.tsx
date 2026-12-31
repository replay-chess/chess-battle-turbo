// /dev/ui/p11/paywall-soft (phase-11 plan S4; board V3PaywallSoft): the membership-ended states.
//   state=under_limit|limit_reached|sheet_open   (default limit_reached)
// Fails closed outside dev/test (app/dev/layout.tsx).
//
// B26 (Q14) ships its default, the hard redirect: lapsed members are sent to /pricing?reason=ended by the middleware, and
// a 402 `subscription_required` (trial_used/expired/paused) or `payment_update_required` on an app page goes there too
// (D18 without Phase 7's RenewSheet, lib/api/errors.ts). So `limit_reached` and `sheet_open` exist only here, as the
// plan says: this demo draws them so Phase 7's RenewSheet and Phase 9's Play hub row can match the board; "Renew"
// leads to the D18 fallback target. The real ended state is reached from rows: the `lapsed` persona on /pricing
// (e2e/specs/public/pricing.spec.ts) and a forced 402 on an app page.
import type { Metadata } from "next";
import { PaywallSoftDemo } from "./PaywallSoftDemo";
import { PAYWALL_SOFT_STATES, type PaywallSoftState } from "./states";

export const metadata: Metadata = { title: "Membership Ended Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function PaywallSoftDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const raw = (await searchParams).state;
  const s = Array.isArray(raw) ? raw[0] : raw;
  const state: PaywallSoftState = (PAYWALL_SOFT_STATES as readonly string[]).includes(s ?? "") ? (s as PaywallSoftState) : "limit_reached";
  return <PaywallSoftDemo key={state} state={state} />;
}
