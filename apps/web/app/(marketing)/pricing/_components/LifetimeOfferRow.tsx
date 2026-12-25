"use client";

// The lifetime offer (owner decision with the billing provider move: US$200 once, no renewals, no trial; DESIGN
// "Lifetime"): a secondary row under the plan comparison on desktop and under the plan cards on phones and iPads. It
// never replaces the Monthly/Yearly toggle and its trial. States come from `lifetimeOffer()` (lib/billing/pricing-state.ts):
// a lifetime member sees "You have lifetime access" and no buy button; an entitled subscriber gets the switch note (the
// subscription ends, unused days refunded); everyone else the no-trial note. The CTA is the kit's PlanCta (secondary):
// a link (sign-up, onboarding) or the plan column's checkout call with plan `lifetime`.
import { PlanCta } from "@/components/billing/PlanCta";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { LIFETIME_COPY } from "@/lib/billing/copy";
import type { LifetimeOffer } from "@/lib/billing/pricing-state";
import { cn } from "@/lib/utils";

export type LifetimeModel = {
  offer: LifetimeOffer;
  pending: boolean;
  onCheckout: () => void;
  /** Inline checkout error row (not configured, rate limited, failed), under the CTA. */
  error: React.ReactNode;
};

function LifetimeCta({ model }: { model: LifetimeModel }) {
  const { offer } = model;
  switch (offer.kind) {
    case "owned":
    case "none":
      return null;
    case "skeleton":
      return (
        <span className="block" aria-busy="true" data-testid="pricing-lifetime-skeleton">
          <Skeleton className="h-11 w-full min-w-48" />
          <span className="sr-only">Loading your plan…</span>
        </span>
      );
    case "checkout":
      return (
        <PlanCta onClick={model.onCheckout} pending={model.pending} variant="secondary" data-testid="pricing-lifetime-cta">
          {offer.label}
        </PlanCta>
      );
    default:
      return (
        <PlanCta href={offer.href} prefetch={false} variant="secondary" data-testid="pricing-lifetime-cta">
          {offer.label}
        </PlanCta>
      );
  }
}

export function LifetimeOfferRow({ model, className }: { model: LifetimeModel; className?: string }) {
  const { offer } = model;
  // Paywall off and no plan (fix-r23 B): membership is free for now, nothing is on sale.
  if (offer.kind === "none") return null;
  const owned = offer.kind === "owned";
  return (
    <section
      aria-label="Lifetime"
      data-testid="pricing-lifetime"
      data-offer={offer.kind}
      className={cn(
        "flex flex-col gap-3 border border-cb-border bg-cb-surface p-4",
        "sm:flex-row sm:items-center sm:gap-5 sm:px-5 sm:py-3.5 min-[56.25rem]:[@media(max-height:760px)]:py-2.5",
        className,
      )}
    >
      <div className="flex flex-none flex-col gap-1.5 sm:w-44">
        <span className="text-overline flex items-center gap-2">
          {LIFETIME_COPY.label}
          {owned ? <Tag tone="good">Your plan</Tag> : null}
        </span>
        <span className="font-serif text-[1.75rem] leading-none" data-testid="pricing-lifetime-amount">
          {LIFETIME_COPY.price}
          <span className="font-sans text-sm text-cb-text-soft"> {LIFETIME_COPY.per}</span>
        </span>
      </div>
      <p className="m-0 flex flex-auto flex-col gap-0.5 text-[0.9375rem] leading-snug">
        {owned ? (
          <span className="font-medium" data-testid="pricing-lifetime-owned">
            {offer.label}
          </span>
        ) : (
          <span>{LIFETIME_COPY.pitch}</span>
        )}
        {owned ? (
          <span className="text-xs text-cb-text-soft">{LIFETIME_COPY.pitch}</span>
        ) : "note" in offer ? (
          <span className="text-xs text-cb-text-soft" data-testid="pricing-lifetime-note">
            {offer.note}
          </span>
        ) : null}
      </p>
      {owned ? null : (
        <div className="flex flex-none flex-col items-stretch gap-1.5 sm:items-end">
          <LifetimeCta model={model} />
          {model.error}
        </div>
      )}
    </section>
  );
}
