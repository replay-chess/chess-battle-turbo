// `/` (phase-11 plan S1). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off (the default)
// renders today's landing exactly as before; on, the build compiles the v3 landing (static, no Clerk, no TanStack Query)
// in place of the off file (config/build/p11.mjs). See _landing/LandingPage.p11-{off,on}.tsx.
import { LandingPage } from "./_landing/LandingPage.p11-off";

export default function HomeRoute() {
  return <LandingPage />;
}
