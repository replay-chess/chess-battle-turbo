// The zod-free half of the P10 notification contracts (phase-10 plan §4.10, §7.2, §8.11; api-perf AP-12): kinds,
// channel keys, reminder times, quiet hours and platform names that the Notifications screen, the prompt and the
// service worker need without zod. notifications.ts and preferences.ts build their schemas from these. This module
// imports nothing (notifications.plain.test.ts scans its source).

/** `NotificationKind` (Prisma enum, §6.1): every kind P10-P12 need, declared once. */
export const NOTIFICATION_KINDS = [
  "CHALLENGE",
  "TOURNAMENT_STARTING",
  "TOURNAMENT_NEW",
  "REVIEW_READY",
  "MISTAKES_DUE",
  "WEEKLY_PROGRESS",
  "IMPORT_DONE",
  "TRIAL_ENDING",
  "PAYMENT_FAILED",
  "PRODUCT_NEWS",
  "ACCOUNT",
  "TEST",
] as const;
export type NotificationKindName = (typeof NOTIFICATION_KINDS)[number];

/** The rows of the channel table (`prefs.notifications.channels`), in the board's order. */
export const CHANNEL_KEYS = [
  "challenge",
  "tournament_start",
  "tournament_new",
  "review_ready",
  "mistakes_due",
  "weekly_progress",
  "product_news",
] as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[number];

/** Defaults per row (plan §7.2). */
export const CHANNEL_DEFAULTS: Readonly<Record<ChannelKey, { push: boolean; email: boolean }>> = {
  challenge: { push: true, email: false },
  tournament_start: { push: true, email: true },
  tournament_new: { push: false, email: false },
  review_ready: { push: true, email: false },
  mistakes_due: { push: true, email: false },
  weekly_progress: { push: false, email: true },
  product_news: { push: false, email: false },
};

/** The channel row each kind is governed by (kinds without a row ignore the switches: TEST, ACCOUNT, billing). */
export const KIND_CHANNEL: Readonly<Partial<Record<NotificationKindName, ChannelKey>>> = {
  CHALLENGE: "challenge",
  TOURNAMENT_STARTING: "tournament_start",
  TOURNAMENT_NEW: "tournament_new",
  REVIEW_READY: "review_ready",
  MISTAKES_DUE: "mistakes_due",
  WEEKLY_PROGRESS: "weekly_progress",
  PRODUCT_NEWS: "product_news",
};

/** The two tournament rows show only under P12's `tournaments-v3` flag (interface check §2.2). */
export const TOURNAMENT_CHANNEL_KEYS: readonly ChannelKey[] = ["tournament_start", "tournament_new"];

/** The reminder time select (local time). 08:00 and 21:30 lie outside the quiet window by construction. */
export const REMINDER_TIMES = ["08:00", "13:00", "19:00", "21:30"] as const;
export type ReminderTime = (typeof REMINDER_TIMES)[number];
export const REMINDER_TIME_DEFAULT: ReminderTime = "19:00";

/** Quiet hours are fixed in v1: `[22:00, 08:00)` local. */
export const QUIET_START = "22:00" as const;
export const QUIET_END = "08:00" as const;

/** The platforms a browser's push subscription may name (ME-9b). */
export const WEB_PUSH_PLATFORMS = ["web", "ios_pwa", "android", "desktop"] as const;
/** Push subscription platforms: the browser's, then the native apps' (set by the server from the transport). */
export const PUSH_PLATFORMS = [...WEB_PUSH_PLATFORMS, "ios_app", "android_app"] as const;
export type PushPlatformName = (typeof PUSH_PLATFORMS)[number];

/** How a stored device is reached (`push_subscriptions.transport`): the browser's push service, APNs or FCM. */
export const PUSH_TRANSPORTS = ["webpush", "apns", "fcm"] as const;
export type PushTransport = (typeof PUSH_TRANSPORTS)[number];
export const APNS_ENVS = ["sandbox", "production"] as const;
export type ApnsEnv = (typeof APNS_ENVS)[number];

/** What an unsubscribe token can switch off: one email channel, or every email channel (`all`). */
export const UNSUBSCRIBE_KINDS = [...CHANNEL_KEYS, "all"] as const;
export type UnsubscribeKind = (typeof UNSUBSCRIBE_KINDS)[number];
/** Unsubscribe tokens live one year. */
export const UNSUBSCRIBE_TOKEN_TTL_SEC = 365 * 24 * 3600;

/** The pre-permission prompt's entry points (telemetry `notif_prompt_shown.entry`). */
export const NOTIF_PROMPT_ENTRIES = ["settings", "review_complete", "bank_add", "challenge"] as const;
export type NotifPromptEntry = (typeof NOTIF_PROMPT_ENTRIES)[number];

/** A push subscription is disabled after this many consecutive failures (§8.11). */
export const PUSH_MAX_FAILURES = 5;
/** Daily email budget (D17): bulk kinds may use the first 70, transactional up to 90, month cap 2,900 for bulk. */
export const EMAIL_BUDGET_BULK = 70;
export const EMAIL_BUDGET_TOTAL = 90;
export const EMAIL_BUDGET_MONTH_BULK = 2_900;
/** Reminder copy: 36 s a card, rounded up to whole minutes. */
export const REMINDER_SECONDS_PER_CARD = 36;

/**
 * The push services a browser's subscription endpoint may live on (verify-1 F1: a member registers the endpoint, and
 * the worker POSTs to it, so an arbitrary URL would let a member make the worker call internal hosts). Chrome, Opera,
 * Samsung Internet and Android → FCM; Firefox → Mozilla autopush; Safari → Apple; Edge → WNS. A host matches itself or
 * any subdomain.
 */
export const PUSH_SERVICE_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"] as const;
/** Reserved names that never resolve on the public internet (RFC 2606 / 6761): the tests' fake endpoints. */
const RESERVED_TEST_SUFFIXES = [".test", ".invalid", ".example"] as const;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const hostMatches = (host: string, base: string) => host === base || host.endsWith(`.${base}`);

/**
 * Where a push subscription may point (the web's ME-9b refuses anything else; the worker's sender treats anything else
 * as a dead endpoint):
 *   - everywhere: https on a PUSH_SERVICE_HOSTS host, default port, no credentials;
 *   - with `testHosts` (APP_ENV test or local only, never the deployed dev or production): also https on a reserved test
 *     name (`*.test`, `*.invalid`, `*.example`), and http or https on a loopback host (the tests' local push sink).
 * IP literals other than that loopback are never allowed, so neither metadata addresses nor private ranges can be named.
 */
export function pushEndpointAllowed(endpoint: string, opts: { testHosts: boolean }): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (u.protocol === "https:" && u.port === "" && PUSH_SERVICE_HOSTS.some((h) => hostMatches(host, h))) return true;
  if (!opts.testHosts) return false;
  if (LOOPBACK_HOSTS.has(host)) return u.protocol === "https:" || u.protocol === "http:";
  return u.protocol === "https:" && RESERVED_TEST_SUFFIXES.some((s) => host.endsWith(s));
}
