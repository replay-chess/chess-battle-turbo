// Pricing, membership-required and membership-ended events (phase-11 plan §10.1, S2-S4; D18; TST X6). Client events,
// consent-gated (D6). P4's `checkout_start_failed` (./billing.ts) is reused on S2 and S4, not declared again here
// (consistency R-18). Closed property sets; the destination is described by its kind only, never its path or slug.
import { z } from "zod";

/**
 * `derivePricingState()` base (plan §8.1; `lifetime`: the member holds the one-time lifetime purchase; `free`: the
 * paywall is off and no plan is held, fix-r23).
 */
export const PRICING_STATES = ["logged_out", "logged_in", "trial_used", "member", "lifetime", "free"] as const;
/** `derivePricingState()` banner (plan §8.1); `none` for null. */
export const PRICING_BANNERS = ["none", "required", "checkout_failed", "payment_issue", "ended", "already_member", "portal_unavailable"] as const;
/** The plan a pricing event is about: the toggle's two subscriptions, or the lifetime offer (pricing_cta_clicked). */
export const PRICING_PLANS = ["monthly", "yearly", "lifetime"] as const;
/** The return target's kind (CT http/return-target ReturnTargetKind) or `none` when there is no destination. */
export const DESTINATION_KINDS = ["legend_position", "legend", "opening", "challenge", "page", "none"] as const;
export const RENEW_SHEET_FROM = ["play", "coach", "api_402", "dev"] as const;
export const RENEW_OPTIONS = ["past_reviews", "update_payment"] as const;
export const RENEW_DISMISS_METHODS = ["esc", "scrim", "not_now", "close"] as const;

/** A pricing FAQ id from lib/billing/copy.ts SALES_FAQS (kebab or snake case, never the question text). */
const questionId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const plan = z.enum(PRICING_PLANS);

export const pricingClientEvents = {
  pricing_viewed: z
    .object({ state: z.enum(PRICING_STATES), banner: z.enum(PRICING_BANNERS), plan_default: plan, has_redirect: z.boolean() })
    .strict(),
  pricing_plan_toggled: z.object({ plan }).strict(),
  pricing_cta_clicked: z.object({ state: z.enum(PRICING_STATES), plan }).strict(),
  pricing_faq_opened: z.object({ question_id: questionId }).strict(),
  /** S2/S3: `/pricing?reason=required|ended` shown. */
  paywall_shown: z.object({ reason: z.enum(["required", "ended"]), destination_kind: z.enum(DESTINATION_KINDS) }).strict(),
  /** S4 (P7's RenewSheet, or the D18 fallback page). */
  renew_sheet_opened: z.object({ from: z.enum(RENEW_SHEET_FROM), payment_first: z.boolean() }).strict(),
  renew_cta_clicked: z.object({ plan }).strict(),
  renew_option_clicked: z.object({ option: z.enum(RENEW_OPTIONS) }).strict(),
  renew_sheet_dismissed: z.object({ method: z.enum(RENEW_DISMISS_METHODS) }).strict(),
} as const;

export const pricingEvents = { ...pricingClientEvents } as const;
