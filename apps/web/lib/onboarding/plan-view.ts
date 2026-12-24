// The Plan step's copy and state mapping (phase-04 plan §4.6; V3OnbPlan, V3iPhoneOnbPlan, V3iPadOnbPlan). Pure and
// client-safe: the server page and the client step format the same strings, and plan-view.test.ts pins them.
//
// Board states: `default` (trial eligible) and `loading` (checkout POST in flight until the browser leaves for the
// hosted checkout). Not drawn: trial used ("Start your membership."), a failed card (`?status=failed`), a checkout start error
// (inline banner with Retry and the request id), an abandoned checkout (`?resume=abandoned`, the resolver's 30-min
// rule), 503 not_configured ("This plan is not available right now.") and 429 (RetryCountdown on the button).
import { shortDateLabel, trialChargeDateFrom, trialTermsText } from "@/lib/billing/activation-copy";
import { LIFETIME_COPY } from "@/lib/billing/copy";
import {
  BILLING_PLANS,
  DEFAULT_PLAN,
  LIFETIME_PRODUCT,
  PLAN_NAME,
  formatPrice,
  isProductKey,
  monthlyEquivalentCents,
  yearlySavings,
  type PlanKey,
  type ProductKey,
} from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { CTA_LOADING, PLAN_STEP_FEATURES, checkoutErrorView, type CheckoutErrorView, type PlanBanner } from "./plan-checkout";

// The client step's own constants live in plan-checkout.ts (no billing imports); re-exported for the server and tests.
export { CTA_LOADING, PLAN_STEP_FEATURES, checkoutErrorView, type CheckoutErrorView, type PlanBanner };

// One default for every plan picker (phase-11 plan §8.1 `DEFAULT_PLAN`): the constant lives in lib/billing/plans.ts.
export { DEFAULT_PLAN };

/** `?plan=` → the subscription plan (the board's default is monthly; inv-pub Q5). The activating page's failed-card link. */
export function planParam(value: string | null | undefined): PlanKey {
  return value === "yearly" ? "yearly" : DEFAULT_PLAN;
}

/**
 * The plan step's `?plan=` (tester 6c9fb11e F2): a subscription plan, or `lifetime` when the member chose it on /pricing
 * (`/onboarding?plan=lifetime`, carried by the resolver). Only catalogue keys; anything else is the default.
 */
export function planChoiceParam(value: string | null | undefined): ProductKey {
  return isProductKey(value) ? value : DEFAULT_PLAN;
}

/**
 * The billing-period picker's options. Owner decision: the plan step does not advertise Lifetime; it is a third option
 * only for a member who picked it on /pricing (arrived with `plan=lifetime`), so that choice reaches its checkout.
 */
export function planChoices(initial: ProductKey): ProductKey[] {
  return initial === "lifetime" ? ["monthly", "yearly", "lifetime"] : ["monthly", "yearly"];
}

/** A trial comes with this checkout: eligible, and a subscription (lifetime never has one; DESIGN "Lifetime"). */
export function trialOffered(trialEligible: boolean, plan: ProductKey): boolean {
  return trialEligible && plan !== "lifetime";
}

export type PlanCopy = {
  h1: string;
  /** Desktop and iPad portrait. */
  lead: string;
  /** Phones (V3iPhoneOnbPlan). */
  leadShort: string;
  cta: string;
};

/** The checkout hint under the CTA: the provider's name and how tax is shown come from the adapter's static facts. */
export const CHECKOUT_HINT = `Secure checkout by ${BILLING_PROVIDER_INFO.displayName}. Prices in USD${BILLING_PROVIDER_INFO.pricesIncludeTax ? ", tax included" : "; tax added at checkout where it applies"}.`;

export function planCopy(trialEligible: boolean, plan: ProductKey = DEFAULT_PLAN): PlanCopy {
  if (plan === "lifetime") {
    // "Pay once. Yours for life. No renewals." + "No free trial; the 15-day money-back guarantee applies." (copy.ts)
    return {
      h1: "Get lifetime access.",
      lead: `Pay ${LIFETIME_COPY.price} once; nothing renews. ${LIFETIME_COPY.noTrial}`,
      leadShort: `${LIFETIME_COPY.price} once. ${LIFETIME_COPY.noTrial}`,
      cta: LIFETIME_COPY.cta,
    };
  }
  if (trialEligible) {
    return {
      h1: "Start your 7-day free trial.",
      lead: "Pick how you'll be billed after the trial. A card is needed now; nothing is charged today, and your games start importing as soon as the trial begins.",
      leadShort: "A card is needed now; nothing is charged today. One free trial per person.",
      cta: "Start 7-day free trial",
    };
  }
  return {
    h1: "Start your membership.",
    lead: "Your free trial has been used. Billing starts today.",
    leadShort: "Your free trial has been used. Billing starts today.",
    cta: "Start Coaching",
  };
}

/** "−17%": the yearly discount on the billing-period control. */
export function yearlyDiscountLabel(): string {
  return `−${yearlySavings().percent}%`;
}

export type PlanCardView = {
  name: string;
  /** "Cancel any time" | "About $4.17 a month" | "Pay once. Yours for life.". */
  note: string;
  /** "$5" | "$50" | "$200". */
  price: string;
  /** "/ month" | "/ year" | "once". */
  per: string;
};

export function planCard(plan: ProductKey): PlanCardView {
  if (plan === "lifetime") {
    return { name: PLAN_NAME, note: LIFETIME_PRODUCT.billingNote, price: formatPrice(LIFETIME_PRODUCT.priceCents), per: LIFETIME_COPY.per };
  }
  const p = BILLING_PLANS[plan];
  return {
    name: PLAN_NAME,
    note: p.interval === "year" ? `About ${formatPrice(monthlyEquivalentCents(p))} a month` : "Cancel any time",
    price: formatPrice(p.priceCents),
    per: p.interval === "year" ? "/ year" : "/ month",
  };
}

/** The line under Start for the lifetime purchase ("Billed $200 once today. No renewals."); null = TrialTermsLine. */
export function planTermsText(plan: ProductKey): string | null {
  return plan === "lifetime" ? trialTermsText({ trial: false, interval: null, chargeDateLabel: null }) : null;
}

export type TimelineRow = {
  when: string;
  what: string;
  /** The phone table's shorter copy; null = not on phones (V3iPhoneOnbPlan shows three rows). */
  short: string | null;
  /** Hidden at heights ≤ 760 (`.tall`, §4.0). */
  tall: boolean;
};

/** "Chess.com", "Lichess", "Chess.com and Lichess", or null with no link. */
export function providersLabel(providers: readonly ("chesscom" | "lichess")[]): string | null {
  const names = [...new Set(providers)].sort().map((p) => (p === "chesscom" ? "Chess.com" : "Lichess"));
  return names.length ? names.join(" and ") : null;
}

/** The aside table "What happens after you start" (§4.6). */
export function planTimeline(input: { trialEligible: boolean; chargeDateLabel: string | null; providers: string | null }): TimelineRow[] {
  const rows: TimelineRow[] = [
    {
      when: "Today",
      what: input.providers ? `Your recent ${input.providers} games are analysed` : "Your games are analysed as you play them",
      short: input.providers ? "Recent games analysed" : "Games analysed as you play",
      tall: false,
    },
    { when: "Tomorrow", what: "Your first puzzle set, built from your mistakes", short: "First puzzles from your mistakes", tall: false },
    { when: "Week 1", what: "Your Weakness Profile shows your top patterns", short: "Weakness Profile ready", tall: false },
    { when: "Every game", what: "A coach review within a minute", short: null, tall: true },
  ];
  if (input.trialEligible) {
    rows.push({
      when: "Day 8",
      what: input.chargeDateLabel ? `First charge, unless you cancel before ${input.chargeDateLabel}` : "First charge, unless you cancel before then",
      short: null,
      tall: false,
    });
  }
  return rows;
}

/** The banner above the plan card: a failed card wins over an abandoned checkout. */
export function planBanner(query: { status?: string | null; resume?: string | null }): PlanBanner | null {
  if (query.status === "failed") return { tone: "bad", text: "Card wasn't accepted. Nothing was charged.", testId: "onb-plan-failed" };
  if (query.resume === "abandoned") return { tone: "info", text: "Checkout wasn't finished. Pick a plan to try again.", testId: "onb-plan-abandoned" };
  return null;
}

/** One billing-period option's strings, formatted on the server (the client step only switches between them). */
export type PlanStepView = {
  copy: PlanCopy;
  card: PlanCardView;
  timeline: TimelineRow[];
  /** The line under Start: TrialTermsLine's text for a subscription, "Billed $200 once today. No renewals." for lifetime. */
  terms: string;
};

export type PlanStepViews = {
  /** One entry per option of planChoices(initialPlan). */
  plans: Partial<Record<ProductKey, PlanStepView>>;
  /** "−17%" on the Yearly option. */
  yearlyDiscount: string;
  checkoutHint: string;
};

/**
 * Every string the plan step shows, per option it offers (ci-resume, bundle budgets): the server page formats them with
 * the billing catalogue and copy, so the client chunk carries neither. `chargeDateLabel` is the timeline's "Day 8" date
 * (null when the viewer has no trial); the terms line always uses today + 7 days in `timeZone`, as TrialTermsLine does.
 */
export function planStepViews(input: {
  trialEligible: boolean;
  initialPlan: ProductKey;
  chargeDateLabel: string | null;
  providers: string | null;
  timeZone: string;
  now: Date;
}): PlanStepViews {
  const termsDate = shortDateLabel(trialChargeDateFrom(input.now), input.timeZone);
  const plans: Partial<Record<ProductKey, PlanStepView>> = {};
  for (const plan of planChoices(input.initialPlan)) {
    plans[plan] = {
      copy: planCopy(input.trialEligible, plan),
      card: planCard(plan),
      timeline: planTimeline({ trialEligible: trialOffered(input.trialEligible, plan), chargeDateLabel: input.chargeDateLabel, providers: input.providers }),
      terms:
        plan === "lifetime"
          ? trialTermsText({ trial: false, interval: null, chargeDateLabel: null })
          : trialTermsText({ trial: input.trialEligible, interval: BILLING_PLANS[plan].interval, chargeDateLabel: termsDate }),
    };
  }
  return { plans, yearlyDiscount: yearlyDiscountLabel(), checkoutHint: CHECKOUT_HINT };
}
