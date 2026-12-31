// Landing events (phase-11 plan §10.1, S1; TST X6). Client events, consent-gated (D6): `track()` is a no-op until
// analytics consent. Closed property sets: enums and booleans only, no ids, no query text.
import { z } from "zod";

/** The landing's tracked CTAs (V3Landing: hero, price cards, How it works links, the signed-in shortcuts). */
export const LANDING_CTAS = [
  "hero_trial",
  "hero_pricing",
  "price_monthly",
  "price_yearly",
  "how_coach_works",
  "how_we_grade",
  "today_training",
  "your_patterns",
] as const;
/** Sections reported once each when they first scroll into view. */
export const LANDING_SECTIONS = ["how", "coach", "pricing"] as const;

export const landingClientEvents = {
  /** S1 mount. */
  landing_viewed: z.object({ signed_in: z.boolean() }).strict(),
  landing_cta_clicked: z.object({ cta: z.enum(LANDING_CTAS), signed_in: z.boolean() }).strict(),
  /** Once per section per page view (IntersectionObserver). */
  landing_section_viewed: z.object({ section: z.enum(LANDING_SECTIONS) }).strict(),
} as const;

export const landingEvents = { ...landingClientEvents } as const;
