/**
 * Pure rules for self-service subscription changes (upgrade, downgrade,
 * cancel, resume). No network or database access, so the module can be used
 * from the client, the API routes, and unit tests alike. The server-only
 * wrappers (`membership-actions.server.ts`, the legacy `subscription-actions.ts`)
 * apply these rules to the billing provider's calls (lib/billing/providers).
 */
import type { StoreSubscription } from "@/lib/stores/useUserStore";
import type { EntitlementSummary } from "./entitlement-rules";
import { formatDateLong } from "./format";
import { BILLING_PLANS, type PlanKey, type ProductKey } from "./plans";
import type { PlanChangeTiming } from "./providers/types";

/** Plan keys as stored on the entitlement summary. */
export type CurrentPlanKey = ProductKey | null;

/** The cancellation reasons we collect (= CT billing.plain `CANCEL_FEEDBACK_VALUES`; the adapter maps them). */
export const CANCELLATION_FEEDBACK_VALUES = [
  "too_expensive",
  "missing_features",
  "switched_service",
  "unused",
  "customer_service",
  "low_quality",
  "too_complex",
  "other",
] as const;

export type CancellationFeedbackValue = (typeof CANCELLATION_FEEDBACK_VALUES)[number];

/** Labels for the cancellation reason select. */
export const CANCELLATION_FEEDBACK_LABELS: Record<CancellationFeedbackValue, string> = {
  too_expensive: "Too expensive",
  missing_features: "Missing features I need",
  switched_service: "Switched to another service",
  unused: "I don't use it enough",
  customer_service: "Customer service",
  low_quality: "Quality was not what I expected",
  too_complex: "Too complicated",
  other: "Other",
};

export function normalizeCancellationFeedback(
  value: unknown,
): CancellationFeedbackValue | undefined {
  return typeof value === "string" &&
    (CANCELLATION_FEEDBACK_VALUES as readonly string[]).includes(value)
    ? (value as CancellationFeedbackValue)
    : undefined;
}

/** A change from one plan to another, with how the provider bills it. */
export interface PlanChange {
  target: PlanKey;
  /** Upgrades apply now with proration; downgrades wait for the renewal date. */
  kind: "upgrade" | "downgrade";
  /** When the switch takes effect (the legacy wire value of `change.effectiveAt`). */
  effectiveAt: "immediately" | "next_billing_date";
  /** The provider's billing of the change: `now` charges the prorated difference today, `period_end` waits. */
  timing: PlanChangeTiming;
}

export interface PlanChangeRejection {
  status: 409;
  code: "same_plan" | "not_active" | "lifetime_member";
  message: string;
}

const UPGRADE: Omit<PlanChange, "target"> = {
  kind: "upgrade",
  effectiveAt: "immediately",
  timing: "now",
};

const DOWNGRADE: Omit<PlanChange, "target"> = {
  kind: "downgrade",
  effectiveAt: "next_billing_date",
  timing: "period_end",
};

/**
 * The plan changes a member on `current` may make (monthly ↔ yearly only).
 *
 * - monthly -> yearly is an upgrade (charged now, prorated)
 * - yearly -> monthly is a downgrade (applies at renewal, nothing billed)
 * - a lifetime purchase has nothing to switch to
 */
export function availablePlanChanges(
  current: CurrentPlanKey,
  options: { inTrial?: boolean } = {},
): PlanChange[] {
  // During the free trial nothing has been paid yet, so every switch takes
  // effect on the first charge date and nothing is billed today. Charging a
  // prorated amount now would end the free week early.
  if (options.inTrial) {
    return availablePlanChanges(current).map((change) => ({
      ...change,
      effectiveAt: "next_billing_date",
      timing: "period_end",
    }));
  }
  switch (current) {
    case "monthly":
      return [{ target: "yearly", ...UPGRADE }];
    case "yearly":
      return [{ target: "monthly", ...DOWNGRADE }];
    default:
      return [];
  }
}

/**
 * Decides how (or whether) to move a subscription to `target`. Only an active
 * subscription can change plans; a paused, on-hold or cancelling one must be
 * fixed or resumed first.
 */
export function decidePlanChange(
  current: CurrentPlanKey,
  status: string | null | undefined,
  target: PlanKey,
  options: { inTrial?: boolean } = {},
): PlanChange | PlanChangeRejection {
  if (current === "lifetime") {
    return { status: 409, code: "lifetime_member", message: "A lifetime membership has no plan to switch." };
  }
  if (current === target) {
    return {
      status: 409,
      code: "same_plan",
      message: `You are already on the ${BILLING_PLANS[target].label.toLowerCase()} plan.`,
    };
  }
  if (status !== "active") {
    return {
      status: 409,
      code: "not_active",
      message:
        status === "on_hold" || status === "past_due"
          ? "Your last payment did not go through. Update your payment method before changing plans."
          : "Only an active subscription can change plans.",
    };
  }
  const change = availablePlanChanges(current, options).find((option) => option.target === target);
  // A subscription on an unknown product is treated like an upgrade so the
  // member lands on a current product immediately (at trial end during a trial).
  if (change) return change;
  return options.inTrial
    ? { target, kind: "upgrade", effectiveAt: "next_billing_date", timing: "period_end" }
    : { target, ...UPGRADE };
}

export function isPlanChangeRejection(
  value: PlanChange | PlanChangeRejection,
): value is PlanChangeRejection {
  return "status" in value;
}

/** Whether a subscription can still be cancelled at the end of its period. */
export function cancellationRejection(
  status: string | null | undefined,
  cancelAtPeriodEnd: boolean,
): { status: 409; message: string } | null {
  if (cancelAtPeriodEnd) {
    return { status: 409, message: "Your subscription is already set to cancel." };
  }
  if (status === "cancelled" || status === "expired" || status === "failed") {
    return { status: 409, message: "This subscription has already ended." };
  }
  return null;
}

/** Whether a scheduled cancellation can be undone. */
export function resumeRejection(
  status: string | null | undefined,
  cancelAtPeriodEnd: boolean,
): { status: 409; message: string } | null {
  if (status === "cancelled" || status === "expired" || status === "failed") {
    return {
      status: 409,
      message: "This subscription has already ended. Start a new plan from the pricing page.",
    };
  }
  if (!cancelAtPeriodEnd) {
    return { status: 409, message: "Your subscription is not scheduled to cancel." };
  }
  return null;
}

/** One line of a plan-change preview, flattened for the client. */
export interface PreviewLineItem {
  type: string;
  name: string | null;
  description: string | null;
  quantity: number | null;
  unitPriceCents: number | null;
  prorationFactor: number | null;
  taxCents: number | null;
}

/** What the upgrade modal shows before the member confirms. */
export interface PlanChangePreview {
  /** Amount charged right now, in minor units (cents for USD). */
  immediateChargeCents: number | null;
  currency: string | null;
  taxCents: number | null;
  /** Net credit movement, in minor units (negative = credit consumed). Null: not known. */
  customerCreditsCents: number | null;
  effectiveAt: string | null;
  lineItems: PreviewLineItem[];
  newPlan: {
    productId: string | null;
    planKey: CurrentPlanKey;
    interval: "month" | "year" | null;
    priceCents: number | null;
    nextBillingDate: string | null;
    status: string | null;
  };
  /**
   * True when the amounts are our local estimate (proration-estimate.ts), not a provider quote: the billing provider
   * has no exact preview (`capabilities.planChangePreview` false). The charge itself is the provider's.
   */
  estimate?: true;
}

/**
 * The legacy preview body (`POST /api/subscription/change-plan/preview`, account-v3 off) from the local estimate: an
 * upgrade outside a trial charges about `estimateCents` today; a downgrade or a switch during a trial charges nothing
 * today and takes effect at `periodEnd`.
 */
export function estimatedPlanChangePreview(input: {
  change: PlanChange;
  target: { productId: string | null; planKey: PlanKey; interval: "month" | "year"; priceCents: number };
  estimateCents: number | null;
  periodEnd: Date | null;
  now: Date;
}): PlanChangePreview {
  const now = input.change.timing === "now";
  return {
    immediateChargeCents: now ? Math.max(0, input.estimateCents ?? input.target.priceCents) : 0,
    currency: "USD",
    taxCents: null,
    customerCreditsCents: null,
    effectiveAt: now ? input.now.toISOString() : (input.periodEnd?.toISOString() ?? null),
    lineItems: [],
    newPlan: {
      productId: input.target.productId,
      planKey: input.target.planKey,
      interval: input.target.interval,
      priceCents: input.target.priceCents,
      nextBillingDate: null,
      status: null,
    },
    estimate: true,
  };
}

/** Formats a minor-unit amount in the given currency, e.g. "$12.34". */
export function formatMinorUnits(amount: number, currency: string | null): string {
  const code = currency ?? "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(
      amount / 100,
    );
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`;
  }
}

/**
 * Formats an ISO timestamp as a membership date in the viewer's locale and time zone (P10 §8.1): "12 Nov 2026"
 * (en-GB), "Nov 12, 2026" (en-US). The defaults keep the legacy call `formatMembershipDate(iso)` exactly as before
 * (en-US in the runtime's zone). Returns "—" for bad input.
 */
export function formatMembershipDate(
  iso: string | null | undefined,
  locale: string = "en-US",
  timeZone?: string,
): string {
  return formatDateLong(iso, locale, timeZone);
}

// P10 pure rules, re-exported so the subscription routes keep one import for every self-service decision.
export { decidePause, decideUnpause, isPauseEligible, addMonthsUtc, type PauseDecision, type UnpauseDecision } from "./pause-rules";
export { estimateProration, type ProrationEstimate, type ProrationInput } from "./proration-estimate";

/**
 * Folds the entitlement a membership route returned into the user store's
 * subscription shape, keeping fields the summary does not carry (customer ID,
 * product ID, paywall flag) from what is already stored.
 */
export function mergeEntitlementIntoStore(
  current: StoreSubscription | null,
  entitlement: EntitlementSummary,
): StoreSubscription {
  const nested =
    entitlement.subscriptionId && entitlement.status
      ? {
          id: entitlement.subscriptionId,
          status: entitlement.status,
          productId: current?.subscription?.productId ?? "",
          nextBillingDate: entitlement.currentPeriodEnd ?? "",
          planKey: entitlement.planKey,
          interval: entitlement.interval,
          priceCents: entitlement.priceCents,
        }
      : undefined;

  return {
    ...current,
    plan: entitlement.plan,
    entitled: entitlement.entitled,
    status: entitlement.status,
    currentPeriodEnd: entitlement.currentPeriodEnd,
    cancelAtPeriodEnd: entitlement.cancelAtPeriodEnd,
    subscriptionId: entitlement.subscriptionId,
    subscription: nested,
  };
}
