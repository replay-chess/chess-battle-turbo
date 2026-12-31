// `/pricing` and the membership walls (phase-11 plan S2-S3). A Phase 11 variant point (interface check R0.1-R0.3):
// NEXT_PUBLIC_PUBLIC_V3 off (the default) renders today's pricing page exactly as before; on, the build compiles the
// static v3 page in place of the off file (config/build/p11.mjs). See _components/PricingPage.p11-{off,on}.tsx. The
// layout (WP0-SHELL) mounts AppProviders and the JSON-LD.
import { PricingPage, type PricingPageProps } from "./_components/PricingPage.p11-off";

export default function PricingPageRoute(props: PricingPageProps) {
  return <PricingPage {...props} />;
}
