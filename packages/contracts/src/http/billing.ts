import { z } from "zod";
import { Entitlement } from "./me";
import {
  BILLING_INVOICE_MAX,
  CANCEL_COMMENT_MAX,
  CANCEL_FEEDBACK_VALUES,
  CANCEL_OFFERS,
  ENTITLEMENT_CAUSES,
  MEMBERSHIP_ACTION_KEYS,
  MEMBERSHIP_MANAGERS,
  MEMBERSHIP_NOTES,
  MEMBERSHIP_VIEW_STATES,
  PAUSE_MONTHS,
  PAUSE_PHASES,
  RESUME_WHAT,
  SWITCH_PLAN_KEYS,
  VIEW_PLAN_KEYS,
  VIEW_PLAN_NAMES,
  INVOICE_STATUSES,
} from "./billing.plain";

/** A plan change waiting for the renewal date (a yearly → monthly downgrade). */
export const ScheduledPlanChange = z.object({
  productId: z.string(),
  /** "monthly" | "yearly" | "legacy", or null for a product outside the catalog. */
  planKey: z.string().nullable(),
  effectiveAt: z.string(),
});
export type ScheduledPlanChange = z.infer<typeof ScheduledPlanChange>;

/** POST /api/billing/refresh */
export const BillingRefreshData = z.object({
  entitlement: Entitlement,
  /** false when the billing provider was unreachable and the stored state was returned. */
  refreshed: z.boolean(),
  /**
   * The primary subscription's scheduled plan change, from the same provider read (null: none). Absent when the
   * provider was not read (unreachable, no customer, or a lost compare-and-set), so the caller keeps what it had.
   * Replaces the Phase 0 `GET /api/subscription/change-plan`, which read the provider on every profile view (P1-18).
   */
  scheduledChange: ScheduledPlanChange.nullable().optional(),
  /** The old SubscriptionResponse shape, for useUserStore until P10 (one release). */
  legacy: z.unknown(),
});
export type BillingRefreshData = z.infer<typeof BillingRefreshData>;

/** GET /api/subscription: the legacy SubscriptionResponse body, unchanged and not enveloped (described loosely). */
export const LegacySubscriptionResponse = z.unknown();

// ── P4 (phase-04 plan §7.1, §7.5, §8.5): checkout rework and the activation read ───────────────────────────────────
/** Where a checkout starts; picks the return URL (`buildActivationReturnUrl`) and whether onboarding advances. */
export const CHECKOUT_SOURCES = ["pricing", "onboarding", "paywall", "renew"] as const;
export type CheckoutSource = (typeof CHECKOUT_SOURCES)[number];

/** What a checkout sells: the two subscriptions and the one-time lifetime purchase (web lib/billing/plans.ts ProductKey). */
export const CheckoutPlan = z.enum(["monthly", "yearly", "lifetime"]);
export type CheckoutPlan = z.infer<typeof CheckoutPlan>;

/** BIL-1 `POST /api/checkout` (Idempotency-Key required; a replay returns the same checkoutUrl). */
export const CheckoutBody = z.strictObject({
  plan: CheckoutPlan,
  source: z.enum(CHECKOUT_SOURCES),
  /** Same-origin path the activating page continues to (allow-listed server-side). */
  returnPath: z.string().max(512).optional(),
  theme: z.enum(["dark", "light", "system"]).optional(),
});
export type CheckoutBody = z.infer<typeof CheckoutBody>;

export const CheckoutData = z.object({
  checkoutUrl: z.url(),
  sessionId: z.string().max(80),
  /** The product of this session (a reused session answers its own). */
  plan: CheckoutPlan,
  /** Never for lifetime. */
  trial: z.boolean(),
  /** now + 7 days with a trial, else null (the card is charged today; always null for lifetime). */
  chargeDate: z.iso.datetime().nullable(),
  priceCents: z.int().min(0),
  currency: z.literal("USD"),
  /** null for lifetime (paid once, no renewal). */
  interval: z.enum(["month", "year"]).nullable(),
});
export type CheckoutData = z.infer<typeof CheckoutData>;

/**
 * BIL-2 query. `checkout_id` is the provider's checkout session id, which the provider appends to our success URL
 * (else the row's pending checkout is used); the server reads that checkout and acts only when it belongs to the
 * viewer. No status hint exists: a declined card stays on the provider's page.
 */
export const ActivationQuery = z.object({
  checkout_id: z
    .string()
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  force: z.literal("1").optional(),
});
export type ActivationQuery = z.infer<typeof ActivationQuery>;

/**
 * `not_found` (tester F2): the URL's `checkout_id` is not the viewer's own pending checkout, the provider does not know
 * it, or it is another customer's. Never a plan, a price or a reference; the page keeps listening quietly, so a second
 * tab's genuine checkout still turns `active` when its webhook lands.
 */
export const ActivationState = z.enum(["pending", "active", "failed", "not_found"]);
export type ActivationState = z.infer<typeof ActivationState>;

/**
 * Why the answer is what it is. failed: declined | cancelled (the checkout expired); active: already_member (a
 * checkout_id that is not this member's own checkout); pending (tester F3, 6c9fb11e): unpaid (the provider says the
 * checkout is still open: nothing was paid) | processing (it was submitted, or paid and not yet applied: the only
 * pending state whose copy may speak of a card or a payment being confirmed). A pending answer whose provider was not
 * asked (the RSC first paint, the first 6 s, a throttled poll, the provider unreachable) has no reason.
 */
export const ACTIVATION_REASONS = ["declined", "cancelled", "already_member", "unpaid", "processing"] as const;

/** BIL-2 `GET /api/billing/activation` (polled; the route sets `rc_act` on the first `active`). */
export const ActivationData = z.object({
  state: ActivationState,
  reason: z.enum(ACTIVATION_REASONS).nullable(),
  /**
   * pending {unpaid} only: the row's own open provider page, while it is still reusable (PENDING_CHECKOUT_TTL_MS),
   * so "Finish Checkout" returns to it; else null (the plans instead).
   */
  resumeUrl: z.url({ protocol: /^https?$/ }).max(512).nullable(),
  entitlement: Entitlement,
  trial: z.object({ active: z.boolean(), endsAt: z.iso.datetime().nullable(), chargeDate: z.iso.datetime().nullable() }),
  /** The plan held or being bought; `interval` null and `lifetime` true for the one-time lifetime purchase. */
  plan: z.object({ interval: z.enum(["month", "year"]).nullable(), priceCents: z.int().min(0), lifetime: z.boolean() }).nullable(),
  /** "k•••@gmail.com" */
  emailMasked: z.string().max(120).nullable(),
  /** "sub_8F2K…Q1": the subscription (or lifetime order) held, else the pending checkout, shortened. */
  reference: z.string().max(16).nullable(),
  /** now − pendingCheckoutAt (0 without a pending checkout). */
  waitedMs: z.int().min(0),
});
export type ActivationData = z.infer<typeof ActivationData>;

/** BIL-1. */
export const CHECKOUT_LIMIT = { bucket: "checkout", limit: 6, windowSec: 60, by: "user" } as const;
/** BIL-2 (the plan's `billing-refresh 40/60`: its own bucket name, because `billing-refresh` is 10/60 on A19). */
export const ACTIVATION_LIMIT = { bucket: "billing-activation", limit: 40, windowSec: 60, by: "user" } as const;
/** BIL-2's provider lookups, applied by the handler only when it would call the provider (§8.5.1 step 4). */
export const PROVIDER_ACTIVATION_LIMIT = { bucket: "billing-provider-activation", limit: 1, windowSec: 5, by: "user" } as const;
/**
 * BIL-2 Check Again (`force=1`) asks the provider at once (a decline may have been followed by a success), so it has
 * its own per-user buckets instead of none (security review M4): at most 1 per 5 s and 6 per minute.
 */
export const PROVIDER_FORCE_ACTIVATION_LIMITS = [
  { bucket: "billing-provider-force", limit: 1, windowSec: 5, by: "user" },
  { bucket: "billing-provider-force-min", limit: 6, windowSec: 60, by: "user" },
] as const;
/**
 * Security review M4: one budget shared by every user-facing provider call (activation, refresh, portal, card, invoices,
 * billing details, checkout create, the membership actions), across all members and all instances (the Postgres
 * limiter's one `global` key), spent per call before it is made. The provider's organization quota is 500 requests per
 * minute for every caller of the token: 250 leaves the other half to the webhook's own calls, the reconcile cron,
 * account deletion and the worker's internal hops, which never spend from it. Spent → 429 `rate_limited` with
 * Retry-After (an activation poll answers its stored state instead).
 */
export const PROVIDER_CALL_BUDGET = { bucket: "billing-provider-calls", limit: 250, windowSec: 60, by: "global" } as const;
/** A pending checkout older than this is abandoned (the resolver sends the user back to plan). Zod-free source. */
export { PENDING_CHECKOUT_TTL_MS } from "./p04-plain";
/** BIL-2 asks the provider only after the return has waited this long (the webhook usually wins). */
export const ACTIVATION_PROVIDER_AFTER_MS = 6_000;

// ── P10 (phase-10 plan §7.1 BIL-3…15, §7.2, §8.1-8.5; D6, D13): the membership view model, billing details and the
// membership action bodies. Provider-neutral by construction (payments move to another provider after the feature
// phases): nothing here names the provider. The zod-free halves (state list, plan keys, pause months, cancel
// offers, feedback values) live in ./billing.plain.ts so client chunks import them without zod.
export * from "./billing.plain";

/**
 * The 13-state view (12 designed + `paused`). `loading` / `error` are client states. P1's `MembershipState`
 * (me.ts) is a different, coarser enum and keeps its name (plan §0.2).
 */
export const MembershipViewState = z.enum(MEMBERSHIP_VIEW_STATES);
export type MembershipViewState = z.infer<typeof MembershipViewState>;

const IsoNullable = z.iso.datetime().nullable();
const SwitchPlanKey = z.enum(SWITCH_PLAN_KEYS);

/** BIL-3 `GET /api/billing/membership` (DB only) and the `membership` of every action response. */
export const MembershipView = z.strictObject({
  state: MembershipViewState,
  plan: z.strictObject({
    key: z.enum(VIEW_PLAN_KEYS).nullable(),
    name: z.enum(VIEW_PLAN_NAMES).nullable(),
    priceCents: z.number().int().nullable(),
    currency: z.literal("USD"),
    interval: z.enum(["month", "year"]).nullable(),
  }),
  periodEnd: IsoNullable,
  cancelAtPeriodEnd: z.boolean(),
  cancelledAt: IsoNullable,
  trial: z.strictObject({
    active: z.boolean(),
    used: z.boolean(),
    startedAt: IsoNullable,
    endsAt: IsoNullable,
    /** 1-based day of the trial in the viewer's zone (§8.2); null outside a trial. */
    day: z.number().int().nullable(),
    daysLeft: z.number().int(),
  }),
  scheduledChange: z.strictObject({ planKey: SwitchPlanKey, effectiveAt: z.iso.datetime() }).nullable(),
  /** D6: `[from, until)` is "no access"; `scheduled` until `from`. */
  pause: z.strictObject({ phase: z.enum(PAUSE_PHASES), from: z.iso.datetime(), until: z.iso.datetime() }).nullable(),
  payment: z.strictObject({ lastFailedAt: IsoNullable, reason: z.string().max(200).nullable(), nextRetryAt: IsoNullable }),
  actions: z.strictObject({
    switchTo: z.array(SwitchPlanKey).max(2),
    ...(Object.fromEntries(MEMBERSHIP_ACTION_KEYS.map((k) => [k, z.boolean()])) as Record<
      (typeof MEMBERSHIP_ACTION_KEYS)[number],
      z.ZodBoolean
    >),
  }),
  /**
   * Who bills it: `web` (our payment provider), a store (every action except `renew` / `startTrial` is false and
   * `plan.priceCents` is null: only the store knows its price), or null when the account never held a membership.
   */
  managedBy: z.enum(MEMBERSHIP_MANAGERS).nullable(),
  notes: z.array(z.enum(MEMBERSHIP_NOTES)).max(MEMBERSHIP_NOTES.length),
  /** "Coaching · monthly" (the Settings row). */
  summary: z.string().max(80),
  freshness: z.strictObject({ source: z.literal("db"), subscriptionUpdatedAt: IsoNullable }),
});
export type MembershipView = z.infer<typeof MembershipView>;

/** BIL-4 `GET /api/billing/details`: degraded `{card:null, invoices:[], degraded:true}` on a provider timeout (still 200). */
export const BillingDetails = z.strictObject({
  card: z
    .strictObject({
      network: z.string().max(40),
      last4: z.string().length(4),
      expMonth: z.string().max(2),
      expYear: z.string().max(4),
      declined: z.boolean(),
    })
    .nullable(),
  invoices: z
    .array(
      z.strictObject({
        paymentId: z.string().max(80),
        date: z.iso.datetime(),
        description: z.string().max(120),
        amountCents: z.number().int(),
        currency: z.string().max(3),
        status: z.enum(INVOICE_STATUSES),
        invoiceUrl: z.url().nullable(),
      }),
    )
    .max(BILLING_INVOICE_MAX),
  degraded: z.boolean(),
});
export type BillingDetails = z.infer<typeof BillingDetails>;

/** BIL-5 path params. */
export const InvoiceParams = z.object({ paymentId: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/) });
export type InvoiceParams = z.infer<typeof InvoiceParams>;

/** BIL-14 `POST /api/billing/portal`. */
export const PortalBody = z.strictObject({ returnPath: z.string().max(512).regex(/^\/(?!\/)/).optional() });
export type PortalBody = z.infer<typeof PortalBody>;
export const PortalData = z.object({ url: z.url() });
export type PortalData = z.infer<typeof PortalData>;

/** BIL-7 / BIL-8 body. */
export const ChangePlanBody = z.strictObject({ plan: SwitchPlanKey });
export type ChangePlanBody = z.infer<typeof ChangePlanBody>;

/** BIL-7 answer. `paymentLink` when the provider needs the member to confirm a charge. */
export const ChangePlanData = z.object({
  membership: MembershipView,
  message: z.string().max(300),
  change: z.enum(["upgrade", "downgrade"]),
  paymentLink: z.url().nullable(),
});
export type ChangePlanData = z.infer<typeof ChangePlanData>;

/** The provider preview as the switch modal shows it (`PlanChangePreview`, subscription-action-rules.ts). */
export const PlanChangePreviewDTO = z.object({
  immediateChargeCents: z.number().int().nullable(),
  currency: z.string().max(3).nullable(),
  taxCents: z.number().int().nullable(),
  customerCreditsCents: z.number().int().nullable(),
  effectiveAt: z.string().nullable(),
  lineItems: z
    .array(
      z.object({
        type: z.string(),
        name: z.string().nullable(),
        description: z.string().nullable(),
        quantity: z.number().nullable(),
        unitPriceCents: z.number().int().nullable(),
        prorationFactor: z.number().nullable(),
        taxCents: z.number().int().nullable(),
      }),
    )
    .max(20),
  newPlan: z.object({
    productId: z.string().nullable(),
    planKey: z.enum(VIEW_PLAN_KEYS).nullable(),
    interval: z.enum(["month", "year"]).nullable(),
    priceCents: z.number().int().nullable(),
    nextBillingDate: z.string().nullable(),
    status: z.string().nullable(),
  }),
});
export type PlanChangePreviewDTO = z.infer<typeof PlanChangePreviewDTO>;

/** BIL-8 answer: the provider preview plus the change kind and the local estimate (§8.3) for `preview_unavailable`. */
export const PlanChangePreviewData = z.object({
  preview: PlanChangePreviewDTO.nullable(),
  change: z.enum(["upgrade", "downgrade"]),
  estimate: z.object({ amountCents: z.number().int(), currency: z.literal("USD"), effectiveAt: z.iso.datetime() }).nullable(),
});
export type PlanChangePreviewData = z.infer<typeof PlanChangePreviewData>;

/** BIL-9 / BIL-11 / BIL-12 / BIL-10 answers. */
export const MembershipActionData = z.object({ membership: MembershipView, message: z.string().max(300) });
export type MembershipActionData = z.infer<typeof MembershipActionData>;
export const MembershipOnlyData = z.object({ membership: MembershipView });
export type MembershipOnlyData = z.infer<typeof MembershipOnlyData>;

/** BIL-10 `POST /api/subscription/cancel`. */
export const CancelBody = z.strictObject({
  feedback: z.enum(CANCEL_FEEDBACK_VALUES),
  comment: z.string().trim().max(CANCEL_COMMENT_MAX).optional(),
  offerShown: z.enum(CANCEL_OFFERS),
});
export type CancelBody = z.infer<typeof CancelBody>;

/** BIL-11 `POST /api/subscription/resume`: a cancellation (default) or a scheduled/active pause. */
export const ResumeBody = z.strictObject({ what: z.enum(RESUME_WHAT).optional() });
export type ResumeBody = z.infer<typeof ResumeBody>;

/** BIL-12 `POST /api/subscription/pause` (D6: one month in v1). */
export const PauseBody = z.strictObject({ months: z.literal(PAUSE_MONTHS) });
export type PauseBody = z.infer<typeof PauseBody>;

/** BIL-13 `POST /api/subscription/payment-method`. */
export const PaymentMethodBody = z.strictObject({});
export type PaymentMethodBody = z.infer<typeof PaymentMethodBody>;
export const PaymentMethodData = z.object({ paymentLink: z.url(), expiresOn: z.iso.datetime().nullable() });
export type PaymentMethodData = z.infer<typeof PaymentMethodData>;

/** BIL-15 `POST /api/billing/refresh` body (`{}`; strict so a typo is a 400). */
export const BillingRefreshBody = z.strictObject({});

/** `502 upstream_unavailable` details for the billing routes (provider-neutral: `provider` is always "billing"). */
export const BillingUpstreamDetails = z.object({
  kind: z.enum(["timeout", "refresh", "error"]),
  provider: z.literal("billing"),
  membership: MembershipView.optional(),
});
export type BillingUpstreamDetails = z.infer<typeof BillingUpstreamDetails>;

/** DEV-1 `POST /api/dev/billing/simulate?state=` (test hook). */
export const SIMULATE_STATES = ["past_due", "paused", "switching", "expired"] as const;
export const SimulateQuery = z.object({ state: z.enum(SIMULATE_STATES) });
export type SimulateQuery = z.infer<typeof SimulateQuery>;
export const SimulateData = z.object({ membership: MembershipView });

/** The causes `entitlement:changed` may carry (socket/user.ts extends P4's event with them). */
export const EntitlementCause = z.enum(ENTITLEMENT_CAUSES);
export type EntitlementCause = z.infer<typeof EntitlementCause>;

/**
 * BIL-15 answer under P10: P4's `BillingRefreshData` plus the derived `membership` (optional, so the P4 handler stays
 * valid until WP4 extends it; the membership screen reads `membership` when present).
 */
export const BillingRefreshDataV10 = BillingRefreshData.extend({ membership: MembershipView.optional() });
export type BillingRefreshDataV10 = z.infer<typeof BillingRefreshDataV10>;
