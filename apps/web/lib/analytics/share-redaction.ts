// Share codes never reach telemetry (phase-03 plan §10, §11.3; FIX-2). A `/r/<code>` link is a bearer capability: anyone
// holding the URL can read the review, so the code must not land in PostHog (`$current_url`, `$pathname`,
// `$referrer`, the pageview of the island) or Sentry (request URLs, navigation breadcrumbs and spans, Replay's
// recording events). Every telemetry path rewrites `/r/<code>` to `/r/:code` before anything is sent:
//   - PostHog: `before_send` (instrumentation-client.ts posthog.init);
//   - Sentry, browser: `beforeSend`, `beforeSendTransaction`, `beforeBreadcrumb` and Replay's `beforeAddRecordingEvent`;
//   - Sentry, server and edge: lib/sentry/scrub.ts scrubEvent.
// The /r page itself also sends `Referrer-Policy: no-referrer`, so the next page never learns the code (next.config.js).
// Phase 4 (plan §11.3, FIX-1): the same hooks drop provider usernames and emails — the Confirm/Link steps carry `?u=`,
// Dodo's return adds `email=`, and provider API URLs (`/pub/player/<u>`, `/api/games/user/<u>`) appear in fetch spans
// and breadcrumbs (`redactUsernames` from @repo/chess-import/redact).
// Phase 9 (plan §10, §11.3; verify-1 security F1): challenge codes and position-share codes are bearer capabilities too.
// `/join/<code>`, `/play/friend/<code>`, `/s/<code>`, `/api/challenges/<code>`, `/api/shared-positions/<code>`,
// `/og/challenge/<code>` and `/og/position/<code>` become `…/:code` the same way, also URL-encoded (`redirect_url=
// %2Fjoin%2F<code>`). Those prefixes count only as the first path segment(s) (start of the string, after a host, or
// after a quote, space, `(`, `=`, `[`, `,`), so prose and other routes keep their text.
// Pure and dependency-free (besides that pure module): it ships in the browser's instrumentation chunk.
import { redactDeep, redactUsernames } from "@repo/chess-import/redact";

/** The path segment that replaces every share code. */
export const SHARE_CODE_PLACEHOLDER = ":code";

/** `/r/<code>` with what may follow a path segment (end, `/`, `?`, `#`, `&`, quotes, whitespace, brackets). */
const SHARE_PATH = /\/r\/[A-Za-z0-9_-]{1,40}(?=$|[/?#&"'\s)\]<>,])/g;

/**
 * Phase 9 bearer routes (plan §7.1, §7.6): `<anchor>/<prefix>/<code>`, the prefix starting the path (string start, a
 * host, or a delimiter before it). Prefixes: join, s, play/friend, api/challenges, api/shared-positions, og/challenge,
 * og/position. Literal patterns (no runtime construction): this module ships in every page's instrumentation chunk.
 */
const BEARER_PATH =
  /(^|\/\/[^/\s?#"']+|[\s"'(=[,])\/(join|s|play\/friend|api\/challenges|api\/shared-positions|og\/challenge|og\/position)\/[\w-]{1,40}(?=$|[/?#&"'\s)\]<>,])/g;
/**
 * The URL-encoded forms (`redirect_url=%2Fjoin%2FXTX4FXM1`), for the same prefixes and `/r/`, also encoded again
 * (`%252F…`: a sign-in redirect whose own `redirect_url` held one; verify-2 R2-3). The placeholder keeps the layer.
 */
const ENCODED_PATH =
  /(%(?:25)*)2F(r|join|s|play%(?:25)*2Ffriend|api%(?:25)*2F(?:challenges|shared-positions)|og%(?:25)*2F(?:challenge|position))%(?:25)*2F[\w-]{1,40}(?=$|[%&#"'\s)\]<>,])/gi;

/** `https://x/r/7kd0cbpz/og?v=2` → `https://x/r/:code/og?v=2`, `/join/XTX4FXM1` → `/join/:code`; others unchanged. */
export function redactSharePath(value: string): string {
  let out = value.includes("/r/") ? value.replace(SHARE_PATH, `/r/${SHARE_CODE_PLACEHOLDER}`) : value;
  if (out.includes("/")) out = out.replace(BEARER_PATH, "$1/$2/:code");
  if (out.includes("%")) out = out.replace(ENCODED_PATH, (_m, e: string, p: string) => `${e}2F${p}${e}2F${e}3Acode`);
  return out;
}

/** Share codes, then provider usernames and personal query values (`?u=`, `email=`; @repo/chess-import/redact). */
export function redactTelemetryString(value: string): string {
  return redactUsernames(redactSharePath(value));
}

/**
 * Rewrites every string inside `value` (objects and arrays are changed in place, so telemetry hooks can return the
 * same event) and returns the redacted value: share codes (FIX-2, P3) and, since P4 FIX-1, provider usernames and the
 * `u` / `email` query values (plan §11.3). Depth-limited; non-plain objects (Date, Error, typed arrays) are kept.
 */
export function redactShareDeep<T>(value: T, depth = 0): T {
  return redactDeep(value, redactTelemetryString, depth);
}

/** PostHog `before_send`: the event's properties, `$set` and `$set_once` (URLs, paths, referrers, initial ones). */
export function posthogRedactShareCodes<E extends { properties?: unknown; $set?: unknown; $set_once?: unknown } | null>(event: E): E {
  if (!event) return event;
  redactShareDeep(event.properties);
  redactShareDeep(event.$set);
  redactShareDeep(event.$set_once);
  return event;
}

/** Sentry browser hooks: every event, transaction, breadcrumb and Replay recording event. */
export const sentryShareRedaction = {
  beforeSend: <E>(event: E): E => redactShareDeep(event),
  beforeSendTransaction: <E>(event: E): E => redactShareDeep(event),
  beforeBreadcrumb: <B>(breadcrumb: B): B => redactShareDeep(breadcrumb),
};

/** Replay option: the recording's own copies of URLs (navigation events, the page's meta href, span descriptions). */
export const replayShareRedaction = {
  beforeAddRecordingEvent: <E>(event: E): E => redactShareDeep(event),
};
