// Which registered events the server sends, and which of those may go out without consent (phase-11 plan §10.2;
// changed for the apps' store reviews, docs/native/BACKEND-COMPLIANCE.md C1). Owner WP-G.
//
// Client events are consent-gated in the browser: with NEXT_PUBLIC_CONSENT_BAR on, nothing is captured before the
// visitor allows analytics. Server events (posthog-node in the web app, the socket server and the worker) are gated by
// the account's STORED consent (@repo/domain/consent/analytics), since carrying a public reference is still carrying a
// person's data. The few in ./service-events.ts are "consent-exempt": without consent they still go out, but with no
// reference to the account. `consent-reject.spec.ts` checks both. A new server registry is added here; the test beside
// this file fails when a registry of EVENTS is neither listed here nor a client registry.
import { accountServerEvents } from "./events/account";
import { adminServerEvents } from "./events/admin";
import { accountsServerEvents } from "./events/accounts";
import { authServerEvents } from "./events/auth";
import { billingServerEvents } from "./events/billing";
import { coachServerEvents } from "./events/coach";
import { gameServerEvents, gameSocketEvents } from "./events/game";
import { importServerEvents } from "./events/import";
import { learnServerEvents } from "./events/learn";
import { onboardingServerEvents } from "./events/onboarding";
import { playServerEvents } from "./events/play";
import { reviewServerEvents } from "./events/review";
import { systemServerEvents } from "./events/system";
import { trainServerEvents } from "./events/train";
import { tournamentsServerEvents } from "./events/tournaments";
import { weaknessServerEvents } from "./events/weakness";
import { SERVICE_EVENT_REASONS } from "./service-events";

export { SERVICE_EVENT_REASONS, isConsentExempt, type ServiceEventName } from "./service-events";

/** The server-side registries (posthog-node in the web app, the socket server and the worker). */
export const SERVER_EVENT_REGISTRIES = {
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
} as const;

/** Every event a server sends. */
export const SERVER_EVENTS: ReadonlySet<string> = new Set(Object.values(SERVER_EVENT_REGISTRIES).flatMap((registry) => Object.keys(registry)));

/** The server events that may be sent without consent, and then without a reference to the account. */
export const CONSENT_EXEMPT: ReadonlySet<string> = new Set(Object.keys(SERVICE_EVENT_REASONS));

/** Whether `name` is sent by a server (gated by the stored consent, not by the browser's). */
export function isServerEvent(name: string): boolean {
  return SERVER_EVENTS.has(name);
}
