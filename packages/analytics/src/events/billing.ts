// Billing events of phase 4 (phase-04 plan 10.1, TST X6): the checkout start, the activation pages (`/checkout/activating`
// and the onboarding activating step share ActivationCard) and the server events of the checkout and the billing
// webhook fan-out. Closed property sets: no email, subscription id, reference or amount beyond the plan and its
// interval; waited times are milliseconds capped at 30 minutes. P4 owns `checkout_start_failed`; P11 reuses it
// (consistency R-18).
import { z } from "zod";

/** Where a checkout started (CT/http/billing CHECKOUT_SOURCES), or `unknown` for a return without one (legacy URLs). */
export const CHECKOUT_EVENT_SOURCES = ["pricing", "onboarding", "paywall", "renew", "unknown"] as const;
/**
 * A `status` return parameter, folded to a closed set. The billing provider sends none (it appends only the checkout
 * id), so `checkout_returned.status_param` is optional and, when sent, "none"; kept for older returns.
 */
export const CHECKOUT_STATUS_PARAMS = ["active", "succeeded", "failed", "cancelled", "pending", "none", "other"] as const;
/** How the activation page learned the membership was active. */
export const ACTIVATION_VIA = ["socket", "poll", "self_heal", "already"] as const;
/** `url_status` is no longer produced (no status hint exists); kept so older dashboards' values stay valid. */
export const ACTIVATION_FAIL_REASONS = ["declined", "cancelled", "url_status"] as const;
/** What a checkout sells (CT/http/billing CheckoutPlan): the two subscriptions and the one-time lifetime purchase. */
export const PLAN_KEYS = ["monthly", "yearly", "lifetime"] as const;
export const PLAN_INTERVALS = ["month", "year"] as const;
/** `membership_ended.plan`: the plan that ended, or `unknown` when the stored row names none. */
export const PLAN_KEYS_OR_UNKNOWN = [...PLAN_KEYS, "unknown"] as const;
/** The person property `member_state` (fix-r28), also on the coach's cost events. */
export const PERSON_MEMBER_STATES = ["free", "trial", "member"] as const;
/** The person properties `plan` and `plan_interval`: `none` once the membership has lapsed (or for lifetime's interval). */
export const PERSON_PLANS = [...PLAN_KEYS, "none"] as const;
export const PERSON_PLAN_INTERVALS = [...PLAN_INTERVALS, "none"] as const;

const source = z.enum(CHECKOUT_EVENT_SOURCES);
/** 0 .. 30 min. */
const waitedMs = z.number().int().min(0).max(1_800_000);
/** An `ErrorCode` of CT/http/codes (snake_case) or a client-only code (network, timeout, offline). */
const errorCode = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);

/** A `status` return parameter as a CHECKOUT_STATUS_PARAMS value (absent → "none"). */
export function checkoutStatusParam(raw: string | null | undefined): (typeof CHECKOUT_STATUS_PARAMS)[number] {
  if (!raw) return "none";
  const v = raw.trim().toLowerCase();
  return (CHECKOUT_STATUS_PARAMS as readonly string[]).includes(v) ? (v as (typeof CHECKOUT_STATUS_PARAMS)[number]) : "other";
}

// ── Client events (`trackBilling()`, apps/web/lib/billing/telemetry.ts) ──────────────────────────────────────────
export const billingClientEvents = {
  checkout_started: z.object({ source, plan: z.enum(PLAN_KEYS), is_trial: z.boolean() }).strict(),
  checkout_start_failed: z.object({ code: errorCode }).strict(),
  /** Once per activating-page mount. */
  checkout_returned: z.object({ status_param: z.enum(CHECKOUT_STATUS_PARAMS).optional(), source, plan: z.enum(PLAN_KEYS).optional() }).strict(),
  checkout_activation_succeeded: z
    .object({ waited_ms: waitedMs, via: z.enum(ACTIVATION_VIA), is_trial: z.boolean(), source })
    .strict(),
  checkout_activation_stalled: z.object({ waited_ms: waitedMs, source }).strict(),
  checkout_activation_failed: z.object({ reason: z.enum(ACTIVATION_FAIL_REASONS), source }).strict(),
  checkout_check_again_clicked: z.object({ source }).strict(),
  checkout_support_clicked: z.object({ source }).strict(),
} as const;

// ── Server events (posthog-node in `after()`, distinct_id = User.referenceId) ────────────────────────────────────
export const billingServerEvents = {
  /** The webhook fan-out, on the first trialing snapshot (plan 8.5.4 step 3). */
  trial_started: z.object({ plan_interval: z.enum(PLAN_INTERVALS), source, plan: z.enum(PLAN_KEYS) }).strict(),
  /**
   * The fan-out, when the first paid period starts (trial → paid, or a paid first subscription), or a lifetime purchase
   * is granted (`plan: "lifetime"`, no `plan_interval`).
   */
  subscription_activated: z.object({ plan_interval: z.enum(PLAN_INTERVALS).optional(), source, plan: z.enum(PLAN_KEYS) }).strict(),
  /** The checkout refused a trial because the ledger knew the person (fraud signal, plan 8.4). */
  trial_ledger_hit: z.object({ kind: z.enum(["email", "handle"]) }).strict(),
  /**
   * fix-r28: the server created a checkout session (lib/billing/checkout.ts), so a visitor who declined analytics still
   * counts in the checkout funnel. No amount (owner 2026-12-31: money is read on the Polar dashboard).
   */
  checkout_started_server: z
    .object({ source, plan: z.enum(PLAN_KEYS), plan_interval: z.enum(PLAN_INTERVALS).optional(), is_trial: z.boolean() })
    .strict(),
  /** fix-r28: the fan-out, when the entitlement is lost (the plan that ended; `was_trial`: it ended inside the trial). */
  membership_ended: z
    .object({ plan: z.enum(PLAN_KEYS_OR_UNKNOWN), plan_interval: z.enum(PLAN_INTERVALS).optional(), was_trial: z.boolean() })
    .strict(),
  /**
   * fix-r28: the fan-out, once per applied entitlement change. It carries the person properties `plan`, `plan_interval`
   * and `member_state` (`$set`), so every PostHog person can be split by them.
   */
  entitlement_changed: z
    .object({ member_state: z.enum(PERSON_MEMBER_STATES), plan: z.enum(PERSON_PLANS), plan_interval: z.enum(PERSON_PLAN_INTERVALS) })
    .strict(),
} as const;

export const billingEvents = { ...billingClientEvents, ...billingServerEvents } as const;
