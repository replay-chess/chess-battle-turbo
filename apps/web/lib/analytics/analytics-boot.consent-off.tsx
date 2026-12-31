// PostHog boot at page start, NEXT_PUBLIC_CONSENT_BAR off (today's code, moved from instrumentation-client.ts unchanged
// by INTEGRATE-3). Variant point (config/build/p11.mjs, tag `consent`): an ON build compiles ./analytics-boot.consent-on
// instead, so its first load carries neither posthog-client nor the consent cookie parser (shared First Load JS budget).
//
// PostHog product analytics. Events go through the /ingest proxy in next.config.js; nothing is sent when the key is unset
// (local dev, CI). The client is its own chunk, loaded here only when the key is set (lib/analytics/posthog-client.ts;
// FIX-1: it used to ship in every route's first load).
import { posthogScrubEvent } from "./url-scrub";
import { loadPosthog } from "./posthog-client";

export function bootAnalytics(): void {
  const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (posthogKey) loadPosthog((posthog) => {
    posthog.init(posthogKey, {
      api_host: "/ingest",
      ui_host: "https://us.posthog.com",
      capture_pageview: "history_change",
      capture_pageleave: true,
      person_profiles: "identified_only",
      // /r/<code> → /r/:code in $current_url, $pathname, $referrer and every other property (FIX-2); fix-r29: only
      // allow-listed query parameters leave the browser (./url-scrub.ts).
      before_send: posthogScrubEvent,
      // Tag every event with the deployment so dev traffic never mixes with prod. fix-r28: in `loaded`, which runs
      // inside init() before the first `$pageview` / `$web_vitals` (registering after init() left those without it).
      loaded: (ph) => ph.register({ app_env: process.env.NEXT_PUBLIC_APP_ENV || process.env.NODE_ENV }),
    });
  });
}
