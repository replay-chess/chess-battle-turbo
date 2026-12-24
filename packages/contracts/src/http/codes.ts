// The one error-code ledger (phase-01 plan §7.1, CC R-06). Append-only: adding a code is an additive contract change,
// made by the first phase that produces it. P2 added `in_flight` 409, `idempotency_key_reused` 422,
// `illegal_position` 422 and `illegal_moves` 422; P3 added `gone` 410. Codes later phases add (so nobody adds them
// twice): `fair_use_limit` 429 (P7); `reverification_required` 403 (P10, or P12 if it merges first); `precondition_failed` 412 (P12).
// Never codes: `membership_ended`, `origin_mismatch`, `upstream_timeout`, `upstream_error`, `refresh_failed`,
// `upstream_rate_limited`, `unauthenticated`, `bad_request`, `unsupported_media_type` (see the plan for their replacements).

export const ERROR_STATUS = {
  invalid_json: 400,
  validation_failed: 400,
  unauthorized: 401,
  subscription_required: 402,
  payment_update_required: 402,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  already_subscribed: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal: 500,
  upstream_unavailable: 502,
  maintenance: 503,
  not_configured: 503,
  unavailable: 503,
  // P2 (phase-02 plan §0.2, consistency R-06)
  in_flight: 409,
  idempotency_key_reused: 422,
  illegal_position: 422,
  illegal_moves: 422,
  // P3 (phase-03 plan §7.1): a terminal resource. A FAILED analysis whose attempts are used up (A3, A4), a legend
  // comparison whose 3 compute attempts are used up (A9b), a revoked or expired share on the API (A11).
  gone: 410,
  // P7 (phase-07 plan §0 D4, §7.1): a coach fair-use cap (day, month, trial or cost) is reached. Always carries
  // `retryAfterSec` (seconds until the reset) and `details: { resetsAt, scope }` (FAIR_USE_SCOPES). The burst limit
  // stays `rate_limited`; P7 reuses `in_flight` and the conflict reasons `analysis_not_done` / `already_completed`.
  fair_use_limit: 429,
  // P10 (phase-10 plan §5.6, §7.1 ME-15): `DELETE /api/me` without a fresh Clerk step-up (≤ 10 min); the client's
  // `useReverification()` shows Clerk's dialog and retries once. P12 reuses it.
  reverification_required: 403,
  // P12 (phase-12 plan §7.1, §7.3; API §2.9): an admin update whose `If-Match: "<version>"` is not the row's current
  // `updatedAt` (a stale editor); the client reloads the row and shows what changed.
  precondition_failed: 412,
  // Native apps (docs/native, R10): the request names an app version (`x-rc-client: ios|android/<semver> (<build>)`)
  // below the minimum this server serves. `details: { minVersion, storeUrl }`; a request without the header never gets it.
  client_upgrade_required: 426,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** Every code, in ledger order. */
export const ERROR_CODES = Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]];

/** Statuses any phase may use. codes.test.ts asserts every code maps to exactly one of these. */
export const ALLOWED_STATUSES = [400, 401, 402, 403, 404, 409, 410, 412, 413, 422, 426, 429, 500, 502, 503] as const;
export type ErrorStatus = (typeof ALLOWED_STATUSES)[number];

/** details.reason for 402 subscription_required (plan §8.3). P10 appends "paused". */
export const SUBSCRIPTION_REASONS = [
  "trial_available",
  "trial_used",
  "expired",
  "payment_failed",
  // P10 (phase-10 plan §11.4): inside a pause window; `reactToApiError` sends the member to /settings/membership.
  "paused",
] as const;
export type SubscriptionReason = (typeof SUBSCRIPTION_REASONS)[number];

/**
 * details.reason for 409 conflict. Append-only; each phase registers the reasons it introduces (CC R-06 list:
 * P2 already_started, already_completed, not_bot_game, not_finished, rev_gap; P3 and P4 below; P12 …).
 */
export const CONFLICT_REASONS = [
  "already_started",
  "already_completed",
  "not_bot_game",
  "not_finished",
  "rev_gap",
  // P3 (phase-03 plan §7.1, §7.2): `skipped` A3 on a game under 6 plies or aborted; `already_running` A4 while the
  // job runs; `not_failed` A4 on a done job; `analysis_not_done` A7, A8 and A10 before the analysis is done;
  // `already_ready` A9b when the comparison is already READY.
  "skipped",
  "already_running",
  "not_failed",
  "analysis_not_done",
  "already_ready",
  // P4 (phase-04 plan §0.2 D4-05, §7.3, §7.4): `linked_elsewhere` ACC-2/ACC-3 when another user holds a verified
  // link to the account; `already_linked` ACC-3 when this user links a different account of the provider;
  // `sync_running` ACC-4/ACC-8 while a run is active; `plan_required` ME-4 `complete` without entitlement;
  // `profile_closed` ACC-3 for a closed Chess.com account. P4 also uses P3's `not_failed` (ACC-8 on a run that did
  // not fail), so it is not listed twice.
  "linked_elsewhere",
  "already_linked",
  "sync_running",
  "plan_required",
  "profile_closed",
  // P5 (phase-05 plan §0, §5.6): W3 extend on a session that is no longer ACTIVE.
  "session_ended",
  // P8 (phase-08 plan §7.3): LRN-2 `start.contentVersion` ≠ the lesson's (`details.contentVersion`); LRN-3 on a line
  // shorter than 4 plies.
  "content_version_mismatch",
  "drill_not_available",
  // P9 (phase-09 plan §7.1, §7.2, R19): `own_link` CHL-3/CHL-4 on the creator's own challenge; `live_game` SP-1 from a
  // game still in progress; `already_in_game` CHL-3 when either player has a live rated game (+ `gameRef`). P9 also
  // returns P2's `already_started` (+ `gameRef`) from CHL-3 and CHL-5.
  "own_link",
  "live_game",
  "already_in_game",
  // P10 (phase-10 plan §5.6): ME-7 `username_taken`; ME-15 `in_game` / `last_admin` / `hosting_tournament`; BIL-7…13
  // `already_paused`, `paused_recently`, `trial_active`, `not_active`, `same_plan`, `already_cancelling`,
  // `nothing_to_resume`, `ended`, `no_scheduled_change`, `payment_declined` (an answer from the provider, not an
  // outage); ME-10b `subscription_disabled`; ME-6b `avatar_missing` (the uploaded object is not there).
  "username_taken",
  "in_game",
  "last_admin",
  "hosting_tournament",
  "already_paused",
  "paused_recently",
  "trial_active",
  "not_active",
  "same_plan",
  "already_cancelling",
  "nothing_to_resume",
  "ended",
  "no_scheduled_change",
  "subscription_disabled",
  "avatar_missing",
  "payment_declined",
  // P7 coach round 11 (judge 13): CO-4 on an answer it cannot answer again (written under an older prompt version).
  "not_retryable",
  // P12 (phase-12 plan §7.1): TOU-4a `tournament_full`, `registration_closed`; `already_joined` (the plan's name for a
  // repeated join, which TOU-4a answers 200 with the existing state instead); TOU-9a `not_enough_players`; TOU-9b and ADM-8e
  // `already_ended`; ADM-3b/4a `fen_taken` (+ `details: { ref, title }`); ADM-8b `slug_taken`; ADM-6b/7 `name_taken`;
  // ADM-13 `already_resolved`. Reused: P2's `already_started`, `not_finished`; P10's `last_admin`.
  "tournament_full",
  "registration_closed",
  "already_joined",
  "not_enough_players",
  "already_ended",
  "fen_taken",
  "slug_taken",
  "name_taken",
  "already_resolved",
  // Billing provider move: `lifetime_member` (a lifetime purchase has no switch, cancel, resume or pause) and
  // `renewal_unconfirmed` (P10: the plan switch is refused while a renewal charge is unconfirmed).
  "lifetime_member",
  "renewal_unconfirmed",
  // Native store purchases (docs/runbooks/store-billing.md): `purchase_in_use` the purchase belongs to another account;
  // `purchase_unbound` it carries no account id (not bought in our apps by a signed-in member); `purchase_stale` an old
  // signed transaction the server never saw (the app syncs with the store and sends the fresh one); `managed_by_store`
  // a web billing action on a membership only the App Store or Google Play can change (`details.managedBy`).
  "purchase_in_use",
  "purchase_unbound",
  "purchase_stale",
  "managed_by_store",
] as const;
export type ConflictReason = (typeof CONFLICT_REASONS)[number];

/**
 * details.reason for 410 gone (P9, phase-09 plan §7.2, R19). Append-only. `expired` / `cancelled` / `declined` /
 * `creator_unavailable` from CHL-3 and CHL-4 (a challenge link that can no longer be accepted), `revoked` from SP-2.
 * P3's terminal analyses and review shares answer `gone` without a reason.
 */
export const GONE_REASONS = ["expired", "cancelled", "declined", "creator_unavailable", "revoked"] as const;
export type GoneReason = (typeof GONE_REASONS)[number];

/** details.reason for 403 forbidden. Append-only. */
export const FORBIDDEN_REASONS = [
  "cooldown",
  // P10 (phase-10 plan §5.6, §8.7): PLY-2…5 for a PRIVATE target (the client shows the lock card).
  "profile_private",
  // P12 (phase-12 plan §7.1): TOU-4a on an invite-only tournament without its code (`invite_required`); TOU-9a/b by
  // someone who is neither the host nor an admin (`not_host`); a participant-only action (`not_participant`); ADM-14
  // on the admin's own account (`self`).
  "invite_required",
  "not_host",
  "not_participant",
  "self",
  // Native apps (docs/native, R16): a native client asked the AI coach before the person allowed it (preferences
  // `ai.permission`); `details.version` is the consent version to ask for. COACH_AI_PERMISSION=everyone asks the web too.
  "ai_permission_required",
] as const;
export type ForbiddenReason = (typeof FORBIDDEN_REASONS)[number];

/**
 * details.reason for 400 validation_failed beyond field errors. Append-only (P2: LEGEND_BOT before P8's flag; P3:
 * PR1's `?fen=` that parses but is not a legal position, phase-03 §7.2).
 */
export const VALIDATION_REASONS = [
  "mode_not_available",
  "illegal_position",
  // P5 (phase-05 plan §7.2): R2 a cursor minted for other filters; W8 `newPerDay` above the stored `bankDailyCap`.
  "cursor_filter_mismatch",
  "new_per_day_above_cap",
  // P10 (phase-10 plan §7.1): ME-7 `reserved` / `invalid` usernames; ME-12a and SYS-6 `self` (blocking or reporting
  // yourself); ME-15 `confirm_mismatch` (the typed username does not match).
  "reserved",
  "invalid",
  "self",
  "confirm_mismatch",
  // Native store purchases: the transaction or token did not verify (`purchase_invalid`: signature, app, expiry of its
  // certificates, or a token the store does not know), is of a product we do not sell (`purchase_product_unknown`), or
  // is a test purchase on a server that does not take them, or the reverse (`purchase_wrong_environment`).
  "purchase_invalid",
  "purchase_product_unknown",
  "purchase_wrong_environment",
] as const;
export type ValidationReason = (typeof VALIDATION_REASONS)[number];

/**
 * details.reason for 429 rate_limited when a handler (not the route limiter) counts a durable window from its own
 * source rows (P5, phase-05 plan §7.2, api-perf AP-11): the daily puzzle fair use (W2/W3), the hourly session limit
 * (W2 and the page-level create) and the 20-a-day report limit (W7). Append-only.
 */
export const RATE_LIMIT_REASONS = [
  "daily_puzzle_limit",
  "session_limit",
  "report_limit",
  // P9 (phase-09 plan §5.6, §7.1): the durable daily caps counted from `challenges` (50 / 24 h, CHL-1) and from
  // `shares` of kind POSITION (20 / 24 h, SP-1); the body also carries `details.window: "day"`.
  "challenge_daily_limit",
  "share_daily_limit",
  // P10 (phase-10 plan §7.3 ME-13a): one data export per 24 h, counted from the `data_export_jobs` row.
  "export_daily_limit",
] as const;
export type RateLimitReason = (typeof RATE_LIMIT_REASONS)[number];

/** details.scope for 429 fair_use_limit (P7, phase-07 plan §8.9): which coach cap was reached. Append-only. */
export const FAIR_USE_SCOPES = ["day", "month", "trial", "cost"] as const;
export type FairUseScope = (typeof FAIR_USE_SCOPES)[number];

/** details.reason for 422 illegal_moves. Append-only (P2: claimed result not consistent with the board, §8.16). */
export const ILLEGAL_MOVES_REASONS = ["claim_mismatch"] as const;
export type IllegalMovesReason = (typeof ILLEGAL_MOVES_REASONS)[number];

/**
 * Codes a bare status never maps to (codeForStatus): each names one specific situation, so a legacy 409 stays
 * `conflict` and a legacy 422 stays `internal` instead of borrowing a P2 meaning.
 */
const NOT_INFERRED_FROM_STATUS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "in_flight",
  "idempotency_key_reused",
  "illegal_position",
  "illegal_moves",
  "fair_use_limit",
  "reverification_required",
]);

/** The HTTP status for a code. */
export function statusFor(code: ErrorCode): (typeof ERROR_STATUS)[ErrorCode] {
  return ERROR_STATUS[code];
}

/** Narrowing guard for a string read off the wire. */
export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ERROR_STATUS, value);
}

/** The first ledger code for a status, used to map legacy bodies that carry no code (lib/api/legacy.ts). */
export function codeForStatus(status: number): ErrorCode {
  for (const code of ERROR_CODES) if (ERROR_STATUS[code] === status && !NOT_INFERRED_FROM_STATUS.has(code)) return code;
  return "internal";
}
