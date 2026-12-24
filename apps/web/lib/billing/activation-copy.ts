// Pure copy helpers of the activating pages and the plan step (phase-04 plan 4.6, 4.7, 4.9). No React, no I/O: the
// server components and the client views format the same strings, and activation-copy.test.ts pins them.
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice, type BillingInterval } from "./plans";
import { renewalPhrase } from "./renewal-copy";
import { TRIAL_DAYS } from "./trial-rules";

/**
 * The plan aside's four rows (board DR/V3CheckoutActivating): copy.ts PLAN_FEATURES without the Weakness Profile row.
 * Kept here, not imported from copy.ts, so the activating chunk does not carry the pricing FAQs (activation-copy.test.ts
 * keeps the two lists in step).
 */
export const ACTIVATION_FEATURES: readonly string[] = [
  "Analysis of every Chess.com game you play",
  "Your recurring mistakes, found and ranked",
  "Daily puzzles built from your own mistakes",
  "Ask the coach about any move, fair use applies",
];

/** First-charge date of a trial that starts at `now`: day 8 (copy.ts trialChargeDate). */
export function trialChargeDateFrom(now: Date): Date {
  return new Date(now.getTime() + TRIAL_DAYS * 86_400_000);
}

/** "6 Nov" in the viewer's time zone (`users."timeZone"`; an unknown zone falls back to UTC). */
export function shortDateLabel(value: string | Date | null | undefined, timeZone = "UTC"): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const format = (tz: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: tz }).format(date);
  try {
    return format(timeZone);
  } catch {
    return format("UTC");
  }
}

/**
 * The activating aside's renewal phrase for an active paid member ("renews 5 Jan"), by the shared rule (renewal-copy.ts
 * renewalPhrase): a period end already past is "renewal being confirmed" / "ending now", never a date to come (tester
 * F3, 975dac41). Null for a trial, the lifetime purchase, or a viewer who is not entitled.
 */
export function activationRenewal(
  e: { entitled: boolean; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean },
  opts: { trial: boolean; lifetime: boolean; timeZone: string; now?: number },
): string | null {
  if (!e.entitled || opts.trial || opts.lifetime) return null;
  return renewalPhrase(e.currentPeriodEnd, e.cancelAtPeriodEnd, (iso) => shortDateLabel(iso, opts.timeZone), opts.now ?? Date.now());
}

/** "$5 / month" pieces for an interval (the catalogue's price, or the price the member actually holds). */
export function priceLabel(interval: BillingInterval, priceCents?: number | null): { price: string; per: "month" | "year" } {
  const cents = priceCents ?? (interval === "year" ? BILLING_PLANS.yearly.priceCents : BILLING_PLANS.monthly.priceCents);
  return { price: formatPrice(cents), per: interval };
}

/**
 * TrialTermsLine (plan 4.6): with a trial "Then $5/month. Cancel before 6 Nov and you won't be charged.";
 * trial used "Billed $5 today, then monthly. Cancel any time."; the lifetime purchase (`interval: null`)
 * "Billed $200 once today. No renewals."
 */
export function trialTermsText(input: { trial: boolean; interval: BillingInterval | null; chargeDateLabel: string | null; priceCents?: number | null }): string {
  if (input.interval === null) return `Billed ${formatPrice(input.priceCents ?? LIFETIME_PRODUCT.priceCents)} once today. No renewals.`;
  const { price, per } = priceLabel(input.interval, input.priceCents);
  if (input.trial && input.chargeDateLabel) return `Then ${price}/${per}. Cancel before ${input.chargeDateLabel} and you won't be charged.`;
  return `Billed ${price} today, then ${per === "year" ? "yearly" : "monthly"}. Cancel any time.`;
}

export type ActivationCopyInput = {
  kind: "checkout" | "onboarding";
  phase: "polling" | "stalled" | "unpaid" | "failed";
  /**
   * The provider said the checkout was submitted, or paid and not yet applied (activation reason `processing`). Only
   * then may the copy speak of a card or a payment being confirmed (tester F3, 6c9fb11e).
   */
  confirming: boolean;
  isTrial: boolean;
  /** "6 Nov": the first charge of a confirming trial (the stalled line). */
  chargeDateLabel: string | null;
  /** unpaid: the open payment page can still be resumed (`resumeUrl`). */
  resumable?: boolean;
  /** failed: declined (the card or payment was refused) | cancelled (the checkout expired). */
  failReason?: "declined" | "cancelled" | null;
};

/**
 * The state line, title and body of the activating card while nothing is settled (tester F3, 6c9fb11e: an abandoned
 * checkout read "Card saved, nothing charged today", then "Your card was saved, but…" forever). The rule: a card or a
 * payment is named only once the provider said the checkout was submitted or paid (`confirming`), or the row says so
 * (success, drawn by the card itself). Before the provider is asked: "waiting for the payment page". An open checkout
 * (`unpaid`): "Checkout wasn't finished. Nothing was charged." An expired one is not called a declined card.
 */
export function activationCopy(i: ActivationCopyInput): { eyebrow: string; title: string; body: string } {
  const checkout = i.kind === "checkout";
  const what = i.isTrial ? "trial" : "membership";
  const leave = checkout ? " You can leave this page; we'll finish in the background." : "";
  if (i.phase === "unpaid") {
    return {
      eyebrow: "Not finished",
      title: "Checkout wasn't finished.",
      body: i.resumable
        ? `Nothing was charged. Go back to the payment page to finish where you left off, or pick a plan again. If you've just paid in another tab, this page updates by itself.`
        : `Nothing was charged. Pick a plan to start again. If you've just paid in another tab, this page updates by itself.`,
    };
  }
  if (i.phase === "failed") {
    if (i.failReason === "cancelled") {
      return {
        eyebrow: "Not charged",
        title: "Checkout expired.",
        body: `The payment page closed before checkout was finished, so nothing was charged. Your account is saved; start checkout again to begin your ${i.isTrial ? "free trial" : "membership"}.`,
      };
    }
    return {
      eyebrow: "Not charged",
      title: "Card wasn't accepted.",
      body: `The payment didn't go through, so nothing was charged. Your account is saved; finish checkout to start your ${i.isTrial ? "free trial" : "membership"}.`,
    };
  }
  if (i.phase === "polling") {
    if (!i.confirming) {
      return {
        eyebrow: "Waiting for the payment page",
        title: "Checking your checkout…",
        body: `This usually takes a few seconds. If you left the payment page before paying, nothing was charged.`,
      };
    }
    return {
      eyebrow: i.isTrial ? "Confirming your card" : "Confirming your payment",
      title: i.isTrial ? "Starting your trial…" : "Activating your membership…",
      body: `${i.isTrial ? "Your card is being checked. Nothing is charged today." : "Your payment is being confirmed."} This usually takes a few seconds.${leave}`,
    };
  }
  // stalled
  if (!i.confirming) {
    return {
      eyebrow: "Still waiting",
      title: "This is taking longer than usual.",
      body: `We haven't heard back from the payment page yet. If you left it before paying, nothing was charged. Check again, or carry on: your ${what} starts by itself once it's confirmed.`,
    };
  }
  return {
    eyebrow: "Still activating",
    title: "This is taking longer than usual.",
    body: `Your ${i.isTrial ? "card" : "payment"} was submitted, but the confirmation hasn't reached us yet.${i.isTrial && i.chargeDateLabel ? ` Nothing is charged before ${i.chargeDateLabel}.` : ""} Check again in a moment, or tell us and we'll activate it by hand.`,
  };
}

/** "2 min", "45 s": how long the activating page has waited (the stalled hint). */
export function waitedLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

const DESTINATIONS: readonly [prefix: string, label: string][] = [
  ["/games", "My games"],
  ["/review", "Your review"],
  ["/play", "Play"],
  ["/queue", "Play"],
  ["/game", "Your game"],
  ["/legends", "Legends"],
  ["/openings", "Openings"],
  ["/position", "Position"],
  ["/practice", "Practice"],
  ["/analysis", "Analysis"],
  ["/tournaments", "Tournaments"],
  ["/tournament", "Tournament"],
  ["/join-tournament", "Tournament"],
  // Phase 12: the v3 tournament pages and the invite (`/t/<slug>/join?…&autojoin=1`).
  ["/t", "Tournament"],
  ["/challenge", "Your challenge"],
  ["/join", "Your challenge"],
  ["/profile", "Profile"],
  ["/settings", "Settings"],
  ["/pricing", "Pricing"],
  ["/onboarding", "Setup"],
  ["/home", "Home"],
  ["/train", "Train"],
  ["/learn", "Learn"],
];

/**
 * "You'll return to <label>": the destination's section name. (P1's resolveReturnTarget(), which would also name the
 * object, e.g. "Play · Kasparov vs Topalov", is not built yet; P11 swaps it in.)
 */
export function destinationLabel(path: string | null | undefined): string {
  if (!path) return "My games";
  const pathname = path.split(/[?#]/)[0] ?? "";
  const hit = DESTINATIONS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return hit ? hit[1] : "My games";
}
