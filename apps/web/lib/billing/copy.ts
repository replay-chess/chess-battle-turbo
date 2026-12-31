/**
 * Marketing and support copy for the Coaching plan.
 *
 * Pure data with no React or browser dependencies, so it can be imported from
 * server components (JSON-LD in layouts) and client components alike.
 */
import {
  BILLING_PLANS,
  LIFETIME_PRODUCT,
  formatPrice,
  monthlyEquivalentCents,
  yearlySavings,
} from "./plans";
import { COACH_LIMITS } from "./coach-limits";
import { BILLING_PROVIDER_INFO } from "./providers/info";
import { TRIAL_DAYS } from "./trial-rules";
import { periodEndPassed, RENEWAL_BEING_CONFIRMED } from "./renewal-copy";
import { SUPPORT_INBOX } from "@/lib/support-inbox";
// The renewal rule lives in ./renewal-copy.ts (no FAQ strings, so the activating chunk can import it); re-exported here.
export { ENDING_NOW, periodEndPassed, RENEWAL_BEING_CONFIRMED, renewalPhrase } from "./renewal-copy";

const SAVINGS = yearlySavings();
const MONTHLY_PRICE = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY_PRICE = formatPrice(BILLING_PLANS.yearly.priceCents);
const YEARLY_PER_MONTH = formatPrice(monthlyEquivalentCents(BILLING_PLANS.yearly));
/** "$200": the one-time lifetime price. */
export const LIFETIME_PRICE = formatPrice(LIFETIME_PRODUCT.priceCents);

export const SUPPORT_EMAIL = SUPPORT_INBOX; // fix-r22 C: lib/support-inbox.ts
/**
 * Tester F1 (975dac41): where Manage Billing would only bounce (no provider customer: a membership set up by hand), the
 * pages say who handles billing instead. The lead is followed by SUPPORT_EMAIL (a mailto link on the pages).
 */
export const BILLING_BY_SUPPORT_LEAD = "Billing for this membership is handled by support:";
export const BILLING_BY_SUPPORT = `${BILLING_BY_SUPPORT_LEAD} ${SUPPORT_EMAIL}`;
/** The pricing notice after GET /api/customer-portal found no billing account (`/pricing?portal=unavailable`). */
export const PORTAL_UNAVAILABLE_LEAD = "There's no online billing account for this membership.";

/**
 * The money-back guarantee, in days (owner decision, phase-11 interface check R0.7, confirmed with the billing provider
 * move): a full refund on request within this many days of the first paid charge of a membership (a trial's conversion,
 * or a purchase without a trial, lifetime included), once per person. Every page that mentions it (pricing FAQ, Help,
 * Terms, the membership screens, the pre-v3 pages) reads this one constant.
 */
export const MONEY_BACK_DAYS = 15;

/** The guarantee in one sentence (Help, the pricing FAQ and the membership screens agree with the Terms' definition). */
export const MONEY_BACK_SENTENCE = `A full refund within ${MONEY_BACK_DAYS} days of your first payment, once per person: write to ${SUPPORT_EMAIL}.`;

/**
 * The tax line next to every price list. The provider is the merchant of record and prices are shown exactly as charged:
 * tax included (`BILLING_PROVIDER_INFO.pricesIncludeTax`), else added at checkout.
 */
export const PRICES_TAX_LINE = BILLING_PROVIDER_INFO.pricesIncludeTax ? "Prices in USD, tax included." : "Prices in USD, plus tax where applicable.";

/** The lifetime offer (pricing page, membership card): one price, paid once, no renewals and no trial. */
export const LIFETIME_COPY = {
  label: LIFETIME_PRODUCT.label,
  price: LIFETIME_PRICE,
  per: "once",
  /** "Pay once. Yours for life. No renewals." */
  pitch: `${LIFETIME_PRODUCT.billingNote} No renewals.`,
  /** Under the CTA for a visitor who could start a trial instead. */
  noTrial: `No free trial; the ${MONEY_BACK_DAYS}-day money-back guarantee applies.`,
  cta: `Get lifetime · ${LIFETIME_PRICE}`,
  /** A member who already holds it: no buy buttons. */
  owned: "You have lifetime access",
  /** An entitled subscriber: what happens to the subscription (DESIGN "Lifetime": cancelled now, unused days refunded). */
  switchNote: "Your subscription ends when you switch; unused days of your last payment are refunded.",
} as const;

/** What every Coaching member gets. Pre-v3 pricing card and subscriber view, and the activation aside (P4). */
export const PLAN_FEATURES: string[] = [
  "Analysis of every Chess.com game you play",
  "Your recurring mistakes, found and ranked",
  "Daily puzzles built from your own mistakes",
  "Your Weakness Profile",
  "Ask the coach about any move, fair use applies",
];

export const TRIAL_DAYS_COPY = `${TRIAL_DAYS}-day free trial`;

/**
 * The line under every "Start free trial" button. `chargeDate` null: the date-free wording, for a render that cannot
 * know the viewer's zone (the server render and its hydration; the client then shows the viewer's own date).
 */
export function trialTermsLine(interval: "month" | "year", chargeDate: Date | string | null): string {
  const price = interval === "year" ? `${YEARLY_PRICE}/year` : `${MONTHLY_PRICE}/month`;
  if (chargeDate === null) return `Then ${price}. Cancel before your trial ends and you won't be charged.`;
  const label = typeof chargeDate === "string" ? chargeDate : formatShortDate(chargeDate);
  return `Then ${price}. Cancel before ${label} and you won't be charged.`;
}

/**
 * The trial's first-charge day in the viewer's zone, for a client component: null on the server and during hydration
 * (so both render the same date-free line), then the device's date. A string, so the snapshot is stable by value.
 * Regression (P5 INTEGRATE-2): PricingCard formatted the date in the server's zone on the server and in the browser's
 * on the client, and around midnight the two days differ ("20 Nov" vs "21 Nov"): a hydration error on `/` and /pricing.
 */
export function trialChargeLabelSnapshot(now: () => Date = () => new Date()): { client: () => string; server: () => null } {
  return { client: () => formatShortDate(trialChargeDate(now())), server: () => null };
}

/** First-charge date for a trial that starts now: day 8. */
export function trialChargeDate(now: Date = new Date()): Date {
  return new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

/** The pre-v3 pricing card's guarantee line (NEXT_PUBLIC_PUBLIC_V3 off only). */
export const MONEY_BACK_COPY = `${MONEY_BACK_DAYS}-day money-back guarantee. Cancel anytime.`;

export interface FaqItem {
  question: string;
  answer: string;
}

/** A v3 pricing question: `id` is what `pricing_faq_opened.question_id` sends (never the question text). */
export interface SalesFaq extends FaqItem {
  id: "cancel" | "trial" | "payment" | "switch";
}

/**
 * The pricing questions (V3Pricing, V3iPadPricing: four `<details>` in two columns). The single source for the v3
 * pricing page, its FAQPage JSON-LD and the Help center's Billing topic (phase-11 plan S2). The payment answer names the
 * merchant of record through `BILLING_PROVIDER_INFO` (never a hard-coded provider name).
 */
export const SALES_FAQS: SalesFaq[] = [
  {
    id: "cancel",
    question: "Can I cancel any time?",
    answer: `Yes. You keep access until the end of the period you paid for, and you can resume before then. New memberships have a ${MONEY_BACK_DAYS}-day money-back guarantee: a full refund within ${MONEY_BACK_DAYS} days of your first payment, once per person. Write to ${SUPPORT_EMAIL} to ask for it.`,
  },
  {
    id: "trial",
    question: "Is there a free trial?",
    answer: `Yes, ${TRIAL_DAYS} days, once per person. Checkout needs a card; it is charged on day ${TRIAL_DAYS + 1} (${MONTHLY_PRICE} a month or ${YEARLY_PRICE} a year) unless you cancel before then.`,
  },
  {
    id: "payment",
    question: "Who handles payment?",
    answer: `Checkout runs on the secure page of ${BILLING_PROVIDER_INFO.displayName}, our merchant of record: it takes the payment and handles sales tax and VAT. ${PRICES_TAX_LINE} We never see your card number.`,
  },
  {
    id: "switch",
    question: "Switching monthly ↔ yearly?",
    answer: `Upgrading to yearly applies now, prorated. Moving to monthly starts at your renewal date. Lifetime (${LIFETIME_PRICE} once) ends your subscription at once and refunds the unused days of your last payment.`,
  },
];

/** One row of the v3 plan comparison (V3Pricing `v.feat`; the phones use the short pair, V3iPhonePricing). */
export interface PlanFeatureRow {
  id: "games" | "review" | "bank" | "weakness" | "puzzles" | "coach" | "lessons";
  title: string;
  detail: string;
  shortTitle: string;
  shortDetail: string;
  /** Part of `detail` (and `shortDetail`) that links somewhere: the coach row's "fair use" → /help#fair-use (D22). */
  link?: { text: string; href: string };
}

/**
 * The coach's fair-use caps in one sentence, from COACH_LIMITS (phase-11 plan D22, §8.15): never a hard-coded number.
 * The pricing row links to the Help answer that prints it; the row's link carries it as its title.
 */
export function fairUseSummary(
  limits: { member: { perDay: number; perMonth: number }; trial: { perDay: number; perTrial: number } } = COACH_LIMITS,
): string {
  return `Members can ask up to ${limits.member.perDay} questions a day and ${limits.member.perMonth} a month; during the free trial, ${limits.trial.perDay} a day and ${limits.trial.perTrial} in total.`;
}

/**
 * The seven v3 plan rows (V3Pricing). "Ask the coach" is never "Unlimited questions": it reads "About any move, fair use
 * applies" with "fair use" linking to /help#fair-use (D22, Q11), whose answer renders COACH_LIMITS.
 */
export const PLAN_FEATURE_ROWS: readonly PlanFeatureRow[] = [
  { id: "games", title: "Chess.com games", detail: "Imported and analysed automatically", shortTitle: "Chess.com games", shortDetail: "Auto-analysed" },
  { id: "review", title: "Coach review", detail: "Every game, key moments explained", shortTitle: "Coach review", shortDetail: "Every game" },
  { id: "bank", title: "Mistake Bank", detail: "Every mistake saved to replay", shortTitle: "Mistake Bank", shortDetail: "Every mistake" },
  { id: "weakness", title: "Weakness Profile", detail: "Your recurring patterns, ranked", shortTitle: "Weakness Profile", shortDetail: "All patterns" },
  { id: "puzzles", title: "Puzzles from your mistakes", detail: "A new set every day", shortTitle: "Mistake puzzles", shortDetail: "New set daily" },
  {
    id: "coach",
    title: "Ask the coach",
    detail: "About any move, fair use applies",
    shortTitle: "Ask the coach",
    shortDetail: "Any move, fair use",
    link: { text: "fair use", href: "/help#fair-use" },
  },
  { id: "lessons", title: "Legend and opening lessons", detail: "The full library", shortTitle: "Legend lessons", shortDetail: "Full library" },
];

/** The price-card note per interval (V3Pricing `v.note`). */
export function planPriceNote(plan: "monthly" | "yearly"): string {
  return plan === "yearly"
    ? `About ${YEARLY_PER_MONTH} a month, billed yearly. Save ${SAVINGS.percent}%.`
    : "Billed monthly. Cancel any time.";
}

/** The landing's mono line under the hero CTAs (V3Landing). */
export const TRIAL_PRICE_LINE = `${TRIAL_DAYS} days free · then ${MONTHLY_PRICE}/month · cancel any time`;

/** The landing price cards' notes (V3Landing `#pricing`). */
export const LANDING_PRICE_NOTES = {
  monthly: "Billed monthly. Everything included.",
  yearly: `About ${YEARLY_PER_MONTH} a month, billed once a year.`,
} as const;

/** "−17%": the yearly saving as the toggle and the yearly card print it (from yearlySavings(), never hard-coded). */
export const YEARLY_SAVING_LABEL = `−${SAVINGS.percent}%`;

/**
 * The pre-v3 pricing page's questions (NEXT_PUBLIC_PUBLIC_V3 off): today's list, unchanged, read by PricingContent.tsx
 * and the off-build FAQPage JSON-LD. Deleted with the legacy page in the post-flip cleanup.
 */
export const LEGACY_SALES_FAQS: FaqItem[] = [
  {
    question: "How much does ReplayChess cost?",
    answer: `Coaching is ${MONTHLY_PRICE} per month, or ${YEARLY_PRICE} per year. Yearly billing works out to ${YEARLY_PER_MONTH} a month and saves ${SAVINGS.percent}% compared with paying monthly. Or pay ${LIFETIME_PRICE} once for lifetime access, with no renewals.`,
  },
  {
    question: "Is there a free trial?",
    answer: `Yes. Your first ${TRIAL_DAYS} days are free. You add a card when you start, and nothing is charged until day ${TRIAL_DAYS + 1}. Cancel any time before then and you won't be charged. Each person gets one trial.`,
  },
  {
    question: "Do you offer refunds?",
    answer: `New memberships have a ${MONEY_BACK_DAYS}-day money-back guarantee under the ReplayChess Terms of Service: a full refund within ${MONEY_BACK_DAYS} days of your first payment, once per person. Contact ${SUPPORT_EMAIL} to request it.`,
  },
  {
    question: "What does Coaching include?",
    answer:
      "Coaching analyses your Chess.com games, finds the mistakes you keep repeating, turns them into daily puzzles, builds your Weakness Profile, and lets you ask the coach about any move. Monthly, yearly and lifetime members get the same features.",
  },
  {
    question: "Is there a free version?",
    answer: `No. ReplayChess is a paid coaching app. The ${TRIAL_DAYS}-day free trial lets you try everything first.`,
  },
  {
    question: "How do I manage or cancel a subscription?",
    answer:
      "Open Membership in your profile. Cancelling during the trial means you are never charged; cancelling later keeps your access until the end of the period you paid for.",
  },
];

/** Questions an existing member asks about their subscription. */
export const SUBSCRIBER_FAQS: FaqItem[] = [
  {
    question: "How do I cancel my subscription?",
    answer:
      "You can cancel anytime from the Manage Billing page. Your access continues until the end of your current billing period. No questions asked.",
  },
  {
    question: "When am I billed?",
    answer:
      "Monthly members are billed on the same date each month as their original subscription date. Yearly members are billed once a year on their anniversary date. Your next billing date is shown above.",
  },
  {
    question: "Can I switch between monthly and yearly billing?",
    answer: `Yes. Open the Membership section of your profile to change plans. Switching to yearly saves ${SAVINGS.percent}% and the unused part of your current period is credited.`,
  },
  {
    question: "Can I get a refund?",
    answer: `New memberships have a ${MONEY_BACK_DAYS}-day money-back guarantee under the ReplayChess Terms of Service: a full refund within ${MONEY_BACK_DAYS} days of your first payment, once per person. Contact ${SUPPORT_EMAIL} to request it.`,
  },
  {
    question: "What happens when my trial ends?",
    answer: `On day ${TRIAL_DAYS + 1} your card is charged for the plan you picked and your membership continues. We email you two days before. Cancel before then and you won't be charged.`,
  },
  {
    question: "How do I update my payment method?",
    answer:
      'Click "Manage Billing" above to access the customer portal. From there you can update your credit card, view invoices, and manage all billing details.',
  },
];


/**
 * The label of an active plan's renewal field. fix-r7/fix-r8/fix-r9 (staging: a past "Renews on", then "Renewal due",
 * then "PERIOD ENDED Nov 22 · STATUS Active", which read as a contradiction): a period end already past while the plan is
 * still `active` means the renewal has not been confirmed yet (a provider event still to come, a charge being retried;
 * access continues, isEntitled). The field then says so instead of showing a stale date: "Renewal · Being confirmed"
 * (renewalValue), with the plain line RENEWAL_UNCONFIRMED under the card. Provider-neutral: the stored period end only.
 */
export function renewalLabel(periodEnd: string | null | undefined, now: number = Date.now()): "Renews on" | "Renewal" {
  return periodEndPassed(periodEnd, now) ? "Renewal" : "Renews on";
}

/** The renewal field's value: the date while it is ahead, else "Being confirmed" (never a past date as a field). */
export function renewalValue(periodEnd: string | null | undefined, format: (iso: string) => string, now: number = Date.now()): string {
  if (!periodEnd) return "—";
  return periodEndPassed(periodEnd, now) ? RENEWAL_BEING_CONFIRMED : format(periodEnd);
}

/** The one line an active plan with an unconfirmed renewal shows (fix-r9 item 5). */
export const RENEWAL_UNCONFIRMED = "We haven't been able to confirm your renewal yet. Your access continues.";

/** Formats an ISO timestamp as "Sep 10, 2026". Returns "—" for bad input. */
export function formatBillingDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Formats a date as "8 Nov". */
export function formatShortDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export interface TrialCopyInput {
  trial?: { active: boolean; endsAt: string | null; daysLeft: number } | null;
  cancelAtPeriodEnd?: boolean;
  interval?: "month" | "year" | null;
  priceCents?: number | null;
}

export interface TrialCopy {
  /** Short status chip, e.g. "Trial · 5 days left". */
  badge: string;
  /** Label for the date tile. */
  dateLabel: string;
  /** The trial end / first charge date, e.g. "8 Nov". */
  dateValue: string;
  /** One sentence for banners and the membership card. */
  note: string;
}

/**
 * Copy for a member who is inside their free trial, or null when they are
 * not. Cancelling during the trial means they are never charged.
 */
export function trialMembershipCopy(input: TrialCopyInput): TrialCopy | null {
  const trial = input.trial;
  if (!trial?.active || !trial.endsAt) return null;
  const end = new Date(trial.endsAt);
  if (Number.isNaN(end.getTime())) return null;
  const date = formatShortDate(end);
  if (input.cancelAtPeriodEnd) {
    return {
      badge: `Trial · ends ${date}`,
      dateLabel: "Trial ends",
      dateValue: date,
      note: `Your trial ends on ${date}. You won't be charged.`,
    };
  }
  const days = trial.daysLeft;
  const price =
    input.priceCents != null
      ? `${formatPrice(input.priceCents)}${input.interval === "year" ? "/year" : "/month"}`
      : input.interval === "year"
        ? `${YEARLY_PRICE}/year`
        : `${MONTHLY_PRICE}/month`;
  return {
    badge: `Trial · ${days} day${days === 1 ? "" : "s"} left`,
    dateLabel: "First charge",
    dateValue: date,
    note: `Your ${TRIAL_DAYS}-day free trial is on. First charge ${price} on ${date}. Cancel before then and you won't be charged.`,
  };
}
