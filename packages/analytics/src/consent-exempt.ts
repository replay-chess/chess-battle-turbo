// The registry's `consentExempt` field (phase-11 plan §10.2, §12.0 X6, D6, Q10; interface check §3.10). Owner WP-G.
//
// Client events are consent-gated: with NEXT_PUBLIC_CONSENT_BAR on, nothing is captured (PostHog or the e2e sink)
// before the visitor allows analytics. Server events are not: they are sent by posthog-node from the app, the socket
// server and the worker as part of operating the service (billing truths, `account_created`, job outcomes), carry
// only refs, and run without browser consent (architecture §3.3.3, Q10 default). Every server-side registry below is
// therefore consent-exempt, and no client registry is; `consent-reject.spec.ts` uses this to tell the two apart
// ("the server sink holds only consentExempt events"). A new server registry is added here; the test beside this file
// fails when a registry of EVENTS is neither listed here nor a client registry.
import { accountServerEvents } from "./events/account";
import { adminServerEvents } from "./events/admin";
import { accountsServerEvents } from "./events/accounts";
import { authServerEvents } from "./events/auth";
import { billingServerEvents } from "./events/billing";
import { coachServerEvents } from "./events/coach";
import { gameServerEvents, gameSocketEvents } from "./events/game";
import { homeServerEvents } from "./events/home";
import { importServerEvents } from "./events/import";
import { learnServerEvents } from "./events/learn";
import { marketingServerEvents } from "./events/marketing";
import { onboardingServerEvents } from "./events/onboarding";
import { playServerEvents } from "./events/play";
import { reviewServerEvents } from "./events/review";
import { systemServerEvents } from "./events/system";
import { trainServerEvents } from "./events/train";
import { tournamentsServerEvents } from "./events/tournaments";
import { weaknessServerEvents } from "./events/weakness";

/** The server-side registries (posthog-node in the web app, the socket server and the worker). */
export const CONSENT_EXEMPT_REGISTRIES = {
  system: systemServerEvents,
  game: gameServerEvents,
  gameSocket: gameSocketEvents,
  review: reviewServerEvents,
  billing: billingServerEvents,
  onboarding: onboardingServerEvents,
  accounts: accountsServerEvents,
  import: importServerEvents,
  train: trainServerEvents,
  weakness: weaknessServerEvents,
  auth: authServerEvents,
  // Phases 7, 8 and 9 (merged after Phase 11 was built): their server-side registries.
  coach: coachServerEvents,
  learn: learnServerEvents,
  play: playServerEvents,
  // Phase 10 (phase-10 plan §10.1 "S" events).
  account: accountServerEvents,
  // Phase 12 (phase-12 plan §10.1 "(server)" events).
  tournaments: tournamentsServerEvents,
  admin: adminServerEvents,
  // fix-r28: the server "rendered" / API events of Home and the contact form.
  home: homeServerEvents,
  marketing: marketingServerEvents,
} as const;

/** Every event name with `consentExempt: true`. */
export const CONSENT_EXEMPT: ReadonlySet<string> = new Set(
  Object.values(CONSENT_EXEMPT_REGISTRIES).flatMap((registry) => Object.keys(registry)),
);

/** Whether `name` may be sent without browser consent (a server-side event). */
export function isConsentExempt(name: string): boolean {
  return CONSENT_EXEMPT.has(name);
}
