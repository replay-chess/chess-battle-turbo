// Auth telemetry (phase-11 plan §10.1 "auth", S11–S15). Every event is declared in `@repo/analytics`
// (src/events/auth.ts) and sent through WP-G's `track()` (lib/analytics/track.ts): types only from the registry, so zod
// never reaches the auth chunks; consent-gated (D6); the test sink first, PostHog through the lazy client and not on a
// `/dev/**` demo route; never throws. Properties carry Clerk error codes only: never the email, the identifier or a
// Clerk message.
import type { AuthClientEventName, EventProps } from "@repo/analytics";
import { track } from "./track";

export type { AuthClientEventName };

export function trackAuth<N extends AuthClientEventName>(name: N, props: EventProps<N>): void {
  track(name, props);
}
