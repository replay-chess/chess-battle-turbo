"use client";

// The pricing banner row (phase-11 plan S2/S3; boards V3Pricing / V3PaywallHard `.banner`, V3iPhonePricing,
// V3iPadPricing). One banner at most, from `derivePricingState().banner`, plus the inline checkout error:
// - required (info, `role="status"`): "Coaching needs a membership. Start your 7-day free trial and you'll come back
//   to <destination> after." + Go back; phones and iPad portrait drop the destination ("…to keep going.");
// - checkout_failed (bad, `role="alert"`): "Payment didn't go through. You weren't charged. Try again, or use another
//   card." + Try Again;
// - payment_issue (warn): the last renewal failed → the billing portal (copy kept from the pre-v3 page); without a
//   billing portal (no provider customer, tester F1) the support line instead of a link that could only bounce;
// - portal_unavailable (info): GET /api/customer-portal had no billing account to open (`?portal=unavailable`, tester
//   F1): says so and who handles billing;
// - ended (info): "Your membership ended on 12 Nov. Renew to pick up where you left off.";
// - already_member (good): a member who arrived from a stale 402 → Continue.
import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { BILLING_BY_SUPPORT_LEAD, PORTAL_UNAVAILABLE_LEAD, SUPPORT_EMAIL } from "@/lib/billing/copy";
import type { PricingBanner as PricingBannerKind } from "@/lib/billing/pricing-state";
import { storeBillingCopy } from "@/lib/billing/stores/copy";
import type { StoreId } from "@/lib/billing/stores/ids";

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="11" width="14" height="10" rx="1" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export type PricingBannerProps = {
  kind: PricingBannerKind;
  /** required: the destination label ("Play · Kasparov vs Topalov"), or null. */
  destination: string | null;
  /** required: "Start your 7-day free trial" or, trial used, "Start your membership". */
  startPhrase: string;
  /** required: the parent of the destination; null → history.back(). */
  goBackHref: string | null;
  /** checkout_failed: re-run the checkout (signed in) … */
  onRetry?: () => void;
  /** … or follow the CTA's link (signed out, not onboarded). */
  retryHref?: string | null;
  /** ended: "12 Nov". */
  endedOn: string | null;
  /** already_member: where Continue goes. */
  continueHref: string;
  /** payment_issue: the viewer has a billing portal (Entitlement.hasBillingPortal); false → the support line. */
  portalAvailable: boolean;
  /** payment_issue: the App Store or Google Play bills the membership; the payment method is there. */
  store?: StoreId | null;
};

const ACTION_LINK = buttonVariants({ variant: "secondary", size: "sm" });
const TEXT_LINK = buttonVariants({ variant: "text", size: "sm" });

/**
 * The required banner's lead: the tournament pages ask for a membership to join, so a visitor sent from one reads
 * "Tournaments need a membership." rather than the coaching line (P12, verify-1 UI finding 15).
 */
export function requiredLead(destination: string | null): string {
  return destination === "Tournament" || destination === "Tournaments" ? "Tournaments need a membership." : "Coaching needs a membership.";
}

function SupportMail() {
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className="underline underline-offset-3">
      {SUPPORT_EMAIL}
    </a>
  );
}

export function PricingBanner(props: PricingBannerProps) {
  const { kind } = props;
  if (!kind) return null;

  if (kind === "required") {
    return (
      <Banner tone="info" icon={<LockIcon />} live="polite" data-testid="pricing-banner-required"
        action={
          props.goBackHref ? (
            <Link href={props.goBackHref} className={TEXT_LINK}>
              Go back
            </Link>
          ) : (
            <Button variant="text" size="sm" onClick={() => window.history.back()}>
              Go back
            </Button>
          )
        }
      >
        <span className="max-[56.25rem]:hidden">
          <strong className="font-medium">{requiredLead(props.destination)}</strong> {props.startPhrase}
          {props.destination ? (
            <>
              {" "}and you&apos;ll come back to <span className="font-mono" data-testid="pricing-destination">{props.destination}</span> after.
            </>
          ) : (
            " to keep going."
          )}
        </span>
        <span className="min-[56.25rem]:hidden">
          {requiredLead(props.destination)} {props.startPhrase} to keep going.
        </span>
      </Banner>
    );
  }

  if (kind === "checkout_failed") {
    const retry = props.onRetry ? (
      <Button variant="secondary" size="sm" onClick={props.onRetry} data-testid="pricing-retry">
        Try Again
      </Button>
    ) : props.retryHref ? (
      <Link href={props.retryHref} prefetch={false} className={ACTION_LINK} data-testid="pricing-retry">
        Try Again
      </Link>
    ) : null;
    return (
      <Banner tone="bad" live="assertive" action={<span className="max-[56.25rem]:hidden">{retry}</span>} data-testid="pricing-banner-checkout-failed">
        <span className="max-[56.25rem]:hidden">
          <strong className="font-medium">Payment didn&apos;t go through.</strong> You weren&apos;t charged. Try again, or use another card.
        </span>
        <span className="min-[56.25rem]:hidden">Payment didn&apos;t go through. You weren&apos;t charged.</span>
      </Banner>
    );
  }

  if (kind === "portal_unavailable") {
    return (
      <Banner tone="info" live="polite" data-testid="pricing-banner-portal-unavailable">
        {PORTAL_UNAVAILABLE_LEAD} {BILLING_BY_SUPPORT_LEAD} <SupportMail />
      </Banner>
    );
  }

  if (kind === "payment_issue" && props.store) {
    const store = storeBillingCopy(props.store);
    return (
      <Banner
        tone="warn"
        live="polite"
        data-testid="pricing-banner-payment"
        action={
          <a href={store.href} target="_blank" rel="noopener noreferrer" className={ACTION_LINK}>
            Update Payment
          </a>
        }
      >
        {store.paymentFailed} Update your payment method there.
      </Banner>
    );
  }

  if (kind === "payment_issue" && !props.portalAvailable) {
    return (
      <Banner tone="warn" live="polite" data-testid="pricing-banner-payment">
        The last renewal payment failed. {BILLING_BY_SUPPORT_LEAD} <SupportMail />
      </Banner>
    );
  }

  if (kind === "payment_issue") {
    return (
      <Banner
        tone="warn"
        live="polite"
        data-testid="pricing-banner-payment"
        action={
          // A route handler that redirects to the provider's portal: a plain anchor, never prefetched.
          <a href="/api/customer-portal" className={ACTION_LINK} data-testid="pricing-portal-link">
            Update Payment
          </a>
        }
      >
        The last renewal payment failed. Update your payment method.
      </Banner>
    );
  }

  if (kind === "ended") {
    return (
      <Banner tone="info" live="polite" data-testid="pricing-banner-ended">
        {props.endedOn ? `Your membership ended on ${props.endedOn}.` : "Your membership has ended."} Renew to pick up where you left off.
      </Banner>
    );
  }

  return (
    <Banner
      tone="good"
      live="polite"
      data-testid="pricing-banner-already-member"
      action={
        <Link href={props.continueHref} className={ACTION_LINK}>
          Continue
        </Link>
      }
    >
      You&apos;re already a member.
    </Banner>
  );
}
