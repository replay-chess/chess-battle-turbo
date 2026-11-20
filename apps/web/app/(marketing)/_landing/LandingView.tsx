// The v3 landing body (phase-11 plan S1; boards V3Landing `default`, `loading`, `signed_in`, V3iPhoneLanding,
// V3iPadLanding): hero, How it works, the coach card, the price cards. The marketing layout draws MarketingTopNav and
// the full footer around it (flow mode: the document scrolls). `LandingView({ state })` is the pure view the dev demo
// route renders for every board state; the page renders `default` and lets the cookie hint pick the signed-in CTAs.
import { CoachCard } from "./CoachCard";
import { Hero } from "./Hero";
import { HowItWorks } from "./HowItWorks";
import { LandingTelemetry } from "./LandingCtas";
import { PriceCards } from "./PriceCards";

export const LANDING_STATES = ["default", "loading", "signed_in"] as const;
export type LandingState = (typeof LANDING_STATES)[number];

export function LandingView({ state = "default", demo = false }: { state?: LandingState; demo?: boolean }) {
  // The page follows the cookie hint (undefined); the demo forces each board state.
  const forceSignedIn = demo ? state === "signed_in" : undefined;
  return (
    <main data-testid="landing-v3" data-state={demo ? state : undefined} className="flex flex-col">
      <Hero boardLoading={state === "loading"} forceSignedIn={forceSignedIn} />
      <HowItWorks />
      <CoachCard />
      <PriceCards forceSignedIn={forceSignedIn} />
      <LandingTelemetry forceSignedIn={forceSignedIn} />
    </main>
  );
}
