// PostHog (and Sentry Replay) boot at page start, NEXT_PUBLIC_CONSENT_BAR on (phase-11 plan D6, §8.5; WP-G, moved here
// by INTEGRATE-3). Variant point: compiled in place of ./analytics-boot.consent-off.tsx (config/build/p11.mjs).
//
// They load only for a visitor whose rc_consent cookie allows them, after start-up (lib/consent/apply.ts `bootConsent`);
// a first choice is applied by ConsentRoot. The cookie parser and the apply module are fetched only when an rc_consent
// cookie exists (lib/consent/cookie.ts CONSENT_COOKIE): a first visit (no choice yet) fetches nothing, and neither is in
// any route's first load.
import { rememberLanding } from "./first-touch";

const HAS_CONSENT_COOKIE = /(?:^|;\s*)rc_consent=/;

export function bootAnalytics(): void {
  if (typeof document === "undefined") return;
  // fix-r28: the landing URL, in memory only; it reaches the first-touch cookie if the visitor allows analytics.
  rememberLanding({ pathname: window.location.pathname, search: window.location.search, referrer: document.referrer });
  if (!HAS_CONSENT_COOKIE.test(document.cookie)) return;
  void Promise.all([import("@/lib/consent/store"), import("@/lib/consent/apply")])
    .then(([{ getConsent }, { bootConsent }]) => {
      // Every stored choice, analytics off included: bootConsent deletes PostHog keys a rejected visitor still holds
      // (fix-r2, staging 2026-12-04 major 1: only an allowing choice reached it, so a reload kept the ph_ cookie).
      const consent = getConsent();
      if (consent) bootConsent(consent);
    })
    .catch(() => undefined);
}
