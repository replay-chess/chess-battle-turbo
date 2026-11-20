// Landing and pricing telemetry (phase-11 plan §10.1: `landing_*`, `pricing_*`, `paywall_shown`, `renew_*`). The
// events are declared in `@repo/analytics` (src/events/{landing,pricing}.ts) and sent through WP-G's `track()`
// (lib/analytics/track.ts): types only from the registry, so zod never reaches the marketing chunks; nothing before
// analytics consent when NEXT_PUBLIC_CONSENT_BAR is on (D6); the e2e sink first, PostHog through the lazy client and
// never from a `/dev/**` demo route; never throws. Properties are closed sets: states, plans, CTA ids; never a path, a
// slug or a question's text.
import type { EventProps, P11ClientEventName } from "@repo/analytics";
import { track } from "@/lib/analytics/track";

type LandingEventName = Extract<P11ClientEventName, `landing_${string}`>;
type PricingEventName = Extract<P11ClientEventName, `pricing_${string}` | "paywall_shown" | `renew_${string}`>;

export function trackLanding<N extends LandingEventName>(name: N, props: EventProps<N>): void {
  track(name, props);
}

export function trackPricing<N extends PricingEventName>(name: N, props: EventProps<N>): void {
  track(name, props);
}
