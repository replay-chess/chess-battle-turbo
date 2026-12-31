// Share codes never reach telemetry (phase-03 plan §10, §11.3; FIX-2). A `/r/<code>` link is a bearer capability: anyone
// holding the URL can read the review, so the code must not land in PostHog (`$current_url`, `$pathname`,
// `$referrer`, the pageview of the island) or Sentry (request URLs, navigation breadcrumbs and spans, Replay's
// recording events). Every telemetry path rewrites `/r/<code>` to `/r/:code` before anything is sent:
//   - PostHog: `before_send` (instrumentation-client.ts posthog.init);
//   - Sentry, browser: `beforeSend`, `beforeSendTransaction`, `beforeBreadcrumb` and Replay's `beforeAddRecordingEvent`;
//   - Sentry, server and edge: lib/sentry/scrub.ts scrubEvent.
// The /r page itself also sends `Referrer-Policy: no-referrer`, so the next page never learns the code (next.config.js).
// Phase 4 (plan §11.3, FIX-1): the same hooks drop provider usernames and emails — the Confirm/Link steps carry `?u=`,
// a payment return may carry `email=` / `customer_email=`, and provider API URLs (`/pub/player/<u>`,
// `/api/games/user/<u>`) appear in fetch spans and breadcrumbs (`redactUsernames` from @repo/chess-import/redact).
// Phase 7 (plan §10.2, D11, DoD "no question text in PostHog"): the palette's Ask puts the member's question in `?q=` on
// `/coach` and `/review/<ref>/coach`; the same hooks replace its value with `[redacted]` (`redactCoachQuestion`), also
// percent-encoded inside another URL (a sign-in `redirect_url`).
// Phase 9 (plan §10, §11.3; verify-1 security F1): challenge codes and position-share codes are bearer capabilities too.
// `/join/<code>`, `/play/friend/<code>`, `/s/<code>`, `/api/challenges/<code>`, `/api/shared-positions/<code>`,
// `/og/challenge/<code>` and `/og/position/<code>` become `…/:code` the same way, also URL-encoded (`redirect_url=
// %2Fjoin%2F<code>`). Those prefixes count only as the first path segment(s) (start of the string, after a host, or
// after a quote, space, `(`, `=`, `[`, `,`), so prose and other routes keep their text.
// Phase 10 (verify-1 security F3): the one-click unsubscribe token (`/email/unsubscribe?t=…`, `/api/email/unsubscribe?t=…`)
// is a one-year bearer capability over the member's email settings; its `t` value becomes `[redacted]` the same way
// (plain or percent-encoded inside another URL).
// Phase 12 (verify-1-cycle-2 security 1): a tournament invite code admits anyone to an invite-only arena (D12-8), so it
// is a bearer capability too: `/join-tournament/<code>` and `/api/tournament-invites/<code>` become `…/:code` (also
// URL-encoded), and the `c` of the join page (`/t/<slug>/join?c=<code>`, plain or percent-encoded inside a sign-in
// `redirect_url`) becomes `[redacted]`. The inviter tag `i` is opaque, not secret (D12-2), and is kept.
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
  /(^|\/\/[^/\s?#"']+|[\s"'(=[,])\/(join|join-tournament|s|play\/friend|api\/challenges|api\/shared-positions|api\/tournament-invites|og\/challenge|og\/position)\/[\w-]{1,40}(?=$|[/?#&"'\s)\]<>,])/g;
/**
 * The URL-encoded forms (`redirect_url=%2Fjoin%2FXTX4FXM1`), for the same prefixes and `/r/`, also encoded again
 * (`%252F…`: a sign-in redirect whose own `redirect_url` held one; verify-2 R2-3). The placeholder keeps the layer.
 */
const ENCODED_PATH =
  /(%(?:25)*)2F(r|join|join-tournament|s|play%(?:25)*2Ffriend|api%(?:25)*2F(?:challenges|shared-positions|tournament-invites)|og%(?:25)*2F(?:challenge|position))%(?:25)*2F[\w-]{1,40}(?=$|[%&#"'\s)\]<>,])/gi;

/** `https://x/r/7kd0cbpz/og?v=2` → `https://x/r/:code/og?v=2`, `/join/XTX4FXM1` → `/join/:code`; others unchanged. */
export function redactSharePath(value: string): string {
  let out = value.includes("/r/") ? value.replace(SHARE_PATH, `/r/${SHARE_CODE_PLACEHOLDER}`) : value;
  if (out.includes("/")) out = out.replace(BEARER_PATH, "$1/$2/:code");
  if (out.includes("%")) out = out.replace(ENCODED_PATH, (_m, e: string, p: string) => `${e}2F${p}${e}2F${e}3Acode`);
  return out;
}

/** What replaces the coach's question. */
export const COACH_QUESTION_PLACEHOLDER = "[redacted]";

/**
 * `q` of a coach URL (`/coach`, `/review/<ref>/coach`, `/api/coach/…`; plain or percent-encoded, `/` as `%2f`): group 1
 * is everything up to `q=`, the value runs to the next `&` / `#` (or their encoded forms) or the end of the URL. A regex
 * literal (not `String.raw`): it ships in every route's shared instrumentation chunk.
 */
const COACH_Q = /((?:\/|%2f)coach(?:(?:\/|%2f)[\w.~-]*)*(?:\?|%3f)(?:[^#\s"'<>]*?(?:&|%26))?q(?:=|%3d))(?:[^&#\s"'<>%]|%(?!26|23)[0-9a-f]{2})*/gi;

/** `/coach?q=Why%20did%20I%20lose&from=palette` → `/coach?q=[redacted]&from=palette`; any other string unchanged. */
export function redactCoachQuestion(value: string): string {
  return /coach/i.test(value) ? value.replace(COACH_Q, `$1${COACH_QUESTION_PLACEHOLDER}`) : value;
}

/**
 * `t` of an unsubscribe URL (`/email/unsubscribe`, `/api/email/unsubscribe`; plain or percent-encoded): group 1 is
 * everything up to `t=`, the value runs to the next `&` / `#` (or their encoded forms) or the end of the URL.
 */
const UNSUBSCRIBE_T = /((?:\/|%2f)unsubscribe(?:\?|%3f)(?:[^#\s"'<>]*?(?:&|%26))?t(?:=|%3d))(?:[^&#\s"'<>%]|%(?!26|23)[0-9a-f]{2})*/gi;

/** `/email/unsubscribe?t=Y21…&x=1` → `/email/unsubscribe?t=[redacted]&x=1`; any other string unchanged. */
export function redactUnsubscribeToken(value: string): string {
  return /unsubscribe/i.test(value) ? value.replace(UNSUBSCRIBE_T, `$1${COACH_QUESTION_PLACEHOLDER}`) : value;
}

/**
 * `c` of a tournament join URL (`/t/<slug>/join?…c=<code>`; plain, percent-encoded or encoded again): group 1 is
 * everything up to `c=`; the value is the invite code (Crockford characters), up to the next delimiter.
 */
const TOURNAMENT_JOIN_C =
  /((?:\/|%(?:25)*2f)t(?:\/|%(?:25)*2f)[\w-]{1,80}(?:\/|%(?:25)*2f)join(?:\?|%(?:25)*3f)(?:[^#\s"'<>]*?(?:&|%(?:25)*26))?c(?:=|%(?:25)*3d))[\w.~-]*/gi;

/** `/t/<slug>/join?c=7Q2KX9MD&i=k3m9x2.TQ4HZM` → `/t/<slug>/join?c=[redacted]&i=k3m9x2.TQ4HZM`; any other string unchanged. */
export function redactTournamentInvite(value: string): string {
  return /join/i.test(value) ? value.replace(TOURNAMENT_JOIN_C, `$1${COACH_QUESTION_PLACEHOLDER}`) : value;
}

/**
 * fix-r29: the value of a query (or fragment) parameter that is a credential, wherever the URL is: a payment return's
 * `customer_session_token` and `checkout_id`, an OAuth `code` / `state`, Clerk's `__clerk_ticket` / `__clerk_status`,
 * `session_id`, `key`, `sig`, and any name containing token, secret, ticket, signature or password. Plain,
 * percent-encoded inside another parameter (`redirect_url=%2Fa%3Ftoken%3D…`) or encoded again. Group 1 is everything up
 * to the `=`. The deny-list half of the URL scrub: Sentry (browser, server, edge, Replay) relies on it; PostHog also
 * applies the allow-list of ./url-scrub.ts.
 */
const SECRET_PARAM =
  /((?:[?&#]|%(?:25)*(?:3f|26|23))(?:[\w.-]*(?:token|secret|ticket|signature|password|passwd)[\w.-]*|checkout_id|code|state|session_id|key|sig|otp|__clerk_status)(?:=|%(?:25)*3d))(?:[^&#\s"'<>%]|%(?!(?:25)*(?:26|23))[0-9a-f]{2})*/gi;

/** `/a?checkout=success&customer_session_token=polar_cst_x` → `/a?checkout=success&customer_session_token=[redacted]`. */
export function redactSecretParams(value: string): string {
  return value.includes("=") || /%3d/i.test(value) ? value.replace(SECRET_PARAM, `$1${COACH_QUESTION_PLACEHOLDER}`) : value;
}

/**
 * Share codes, the coach's question, unsubscribe tokens, tournament invite codes, credential-like query values, then
 * provider usernames and personal query values (`?u=`, `email=`, `customer_email=`).
 */
export function redactTelemetryString(value: string): string {
  return redactUsernames(redactSecretParams(redactTournamentInvite(redactUnsubscribeToken(redactCoachQuestion(redactSharePath(value))))));
}

/**
 * Rewrites every string inside `value` (objects and arrays are changed in place, so telemetry hooks can return the
 * same event) and returns the redacted value: share codes (FIX-2, P3) and, since P4 FIX-1, provider usernames and the
 * `u` / `email` / `customer_email` query values (plan §11.3). Depth-limited; non-plain objects (Date, Error, typed arrays) are kept.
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
