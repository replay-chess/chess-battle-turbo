// The zod-free half of the P10 membership contracts (phase-10 plan §7.2 billing.ts, §8.1-8.5; api-perf AP-12):
// the state list, plan keys, action names, pause and cancel constants that both the server and client chunks need.
// billing.ts builds its zod schemas from these and re-exports them; client components import
// `@repo/contracts/http/billing.plain` directly so no zod reaches their first load. This module imports nothing
// (billing.plain.test.ts scans its source). Provider-neutral: nothing here names the payment provider.

/** The 13 membership view states (12 designed + `paused`, D13). `loading` / `error` are client-only states. */
export const MEMBERSHIP_VIEW_STATES = [
  "active",
  "active_yearly",
  "trial",
  "trial_cancelled",
  "cancelling",
  "switching",
  "past_due",
  "lifetime",
  "expired",
  "free",
  "paused",
] as const;
export type MembershipViewStateName = (typeof MEMBERSHIP_VIEW_STATES)[number];

/** The design boards' client-only states (rendered by the screen, never produced by `deriveMembershipView`). */
export const MEMBERSHIP_CLIENT_STATES = ["loading", "error"] as const;

/** Plan keys of the view (`lifetime` = the one-time purchase: no renewal, no switch). */
export const VIEW_PLAN_KEYS = ["monthly", "yearly", "lifetime"] as const;
export type ViewPlanKey = (typeof VIEW_PLAN_KEYS)[number];
/** Plans a member can switch to. */
export const SWITCH_PLAN_KEYS = ["monthly", "yearly"] as const;
export type SwitchPlanKey = (typeof SWITCH_PLAN_KEYS)[number];
/** Display names of the plans (board copy). */
export const VIEW_PLAN_NAMES = ["Coaching", "Coaching Lifetime"] as const;

/** The boolean actions of `MembershipView.actions` (`switchTo` is the list of target plans). */
export const MEMBERSHIP_ACTION_KEYS = [
  "cancel",
  "resume",
  "keepYearly",
  "pause",
  "cancelPause",
  "resumeNow",
  "updatePayment",
  "portal",
  "renew",
  "startTrial",
] as const;
export type MembershipActionKey = (typeof MEMBERSHIP_ACTION_KEYS)[number];

// ── Native store purchases (docs/native; docs/runbooks/store-billing.md) ──────────────────────────────────────────
/** The app stores a membership can be bought in (also users."billingProvider" while one of them holds the row). */
export const STORE_IDS = ["app_store", "google_play"] as const;
export type StoreId = (typeof STORE_IDS)[number];
/** Who bills the membership: only that place can change or cancel it. */
export const MEMBERSHIP_MANAGERS = ["web", ...STORE_IDS] as const;
export type MembershipManager = (typeof MEMBERSHIP_MANAGERS)[number];
/** The store's name as the member knows it (every app and the web print these). */
export const STORE_NAMES: Record<StoreId, string> = { app_store: "App Store", google_play: "Google Play" };
/** The same inside a sentence ("billed by …"). */
export const STORE_IN_SENTENCE: Record<StoreId, string> = { app_store: "the App Store", google_play: "Google Play" };
/** Where a member manages a store subscription (Apple's and Google's own pages; the apps use the system screens). */
export const STORE_MANAGE_URLS: Record<StoreId, string> = {
  app_store: "https://apps.apple.com/account/subscriptions",
  google_play: "https://play.google.com/store/account/subscriptions",
};
/**
 * What a recorded purchase means for the membership: `applied` it is the membership now; `beside_web` / `beside_store`
 * it is valid and recorded, but another live membership holds the account (the app says so: two things are billing);
 * `pending` the store has not taken the payment yet; `not_active` it has expired or was refunded.
 */
export const IAP_RESULTS = ["applied", "beside_web", "beside_store", "pending", "not_active"] as const;
export type IapResult = (typeof IAP_RESULTS)[number];

/** Muted notes on the page: an admin without a membership; the paywall switched off (dev banner). */
export const MEMBERSHIP_NOTES = ["admin_no_membership", "paywall_off"] as const;
export type MembershipNote = (typeof MEMBERSHIP_NOTES)[number];

/** D6: a pause is scheduled (before `from`) or active (inside `[from, until)`). */
export const PAUSE_PHASES = ["scheduled", "active"] as const;
export type PausePhase = (typeof PAUSE_PHASES)[number];
/** v1 pauses one month (BIL-12 `{ months: 1 }`). */
export const PAUSE_MONTHS = [1] as const;
/** A member who paused within this many months is not offered another pause (§4.17 `pauseEligible`). */
export const PAUSE_COOLDOWN_MONTHS = 12;
/** `PAUSE_MODE` (web env, §7.11): D6's implementation after the provider test-mode check; `off` hides the offer. */
export const PAUSE_MODES = ["defer", "provider", "off"] as const;
export type PauseMode = (typeof PAUSE_MODES)[number];
export const PAUSE_MODE_DEFAULT: PauseMode = "defer";

/**
 * Cancellation reasons, in the board's order (= `CANCELLATION_FEEDBACK_VALUES`, `WEB/lib/billing/
 * subscription-action-rules.ts`; the billing contract test asserts both lists agree).
 */
export const CANCEL_FEEDBACK_VALUES = [
  "too_expensive",
  "missing_features",
  "switched_service",
  "unused",
  "customer_service",
  "low_quality",
  "too_complex",
  "other",
] as const;
export type CancelFeedback = (typeof CANCEL_FEEDBACK_VALUES)[number];
/** BIL-10 `comment` limit (board: "Anything we should know? Optional", ≤ 1000). */
export const CANCEL_COMMENT_MAX = 1_000;
/** Which retention offers the cancel flow showed before the member confirmed. */
export const CANCEL_OFFERS = ["pause", "yearly", "both", "none"] as const;
export type CancelOffer = (typeof CANCEL_OFFERS)[number];
/** BIL-11: what `POST /api/subscription/resume` undoes (default `cancellation`). */
export const RESUME_WHAT = ["cancellation", "pause"] as const;
export type ResumeWhat = (typeof RESUME_WHAT)[number];

/** BIL-4 invoice rows (≤ 12) and their statuses. */
export const BILLING_INVOICE_MAX = 12;
export const INVOICE_STATUSES = ["paid", "failed", "no_charge", "refunded"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** `entitlement:changed.cause` (P4's event extended by P10, §5.4). */
export const ENTITLEMENT_CAUSES = [
  "snapshot",
  "payment_failed",
  "payment_succeeded",
  "pause_start",
  "pause_end",
  "scheduled_change",
] as const;
export type EntitlementCauseName = (typeof ENTITLEMENT_CAUSES)[number];

/** The plan switch preview's client timeout before `preview_unavailable` (§5.2). */
export const PLAN_PREVIEW_TIMEOUT_MS = 4_000;
/** BIL-4's provider calls abort after this long and answer the degraded body (§7.3). */
export const BILLING_DETAILS_TIMEOUT_MS = 4_000;
/** BIL-4's server data cache. */
export const BILLING_DETAILS_REVALIDATE_SEC = 300;
/** The fallback polls after a payment update or a plan switch return (§5.5). */
export const MEMBERSHIP_RETURN_POLL_MS = [2_000, 4_000, 8_000] as const;
export const MEMBERSHIP_RETURN_POLL_STOP_MS = 30_000;

/** Path of the membership page (the P11 manage-billing and P7 RenewSheet swaps point here under `account-v3`). */
export const MEMBERSHIP_PATH = "/settings/membership";
