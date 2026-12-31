"use client";

// The plan's price column (phase-11 plan S2; board V3Pricing `thead .pl`): "Coaching", the price for the chosen
// interval (`aria-live="polite"`: the toggle changes it in place), the note, the CTA and the line under it (the trial
// terms with the visitor's date, or "Your free trial has been used. Billing starts today."). While the viewer
// resolves, the CTA area keeps its height with a skeleton (no layout shift). Members get MembershipSummary instead.
import { BillingSupportLine } from "@/components/billing/BillingSupportLine";
import { PlanCta } from "@/components/billing/PlanCta";
import { TrialTermsLine } from "@/components/billing/TrialTermsLine";
import { Skeleton } from "@/components/ui/skeleton";
import { planPriceNote, trialTermsLine } from "@/lib/billing/copy";
import { BILLING_PLANS, formatPrice, type PlanKey } from "@/lib/billing/plans";
import { TRIAL_USED_NOTE, type PricingCta } from "@/lib/billing/pricing-state";
import { cn } from "@/lib/utils";

export type CtaModel = {
  cta: PricingCta;
  plan: PlanKey;
  pending: boolean;
  onCheckout: () => void;
  onHover: () => void;
  /** The static first paint (Suspense fallback): the trial line is date-free (a static page must not bake a date). */
  staticRender: boolean;
  /** Inline checkout error row (not configured, rate limited, failed), under the CTA. */
  error: React.ReactNode;
};

export function priceParts(plan: PlanKey): { price: string; per: string } {
  return { price: formatPrice(BILLING_PLANS[plan].priceCents), per: plan === "yearly" ? "/ year" : "/ month" };
}

/** The line under the CTA: trial terms (with the visitor's date after mount), or the trial-used note. */
export function CtaNote({ model, className }: { model: CtaModel; className?: string }) {
  const { cta, plan, staticRender } = model;
  if (cta.kind === "skeleton" || cta.kind === "manage" || cta.kind === "billing_support" || cta.kind === "open") return null;
  const interval = plan === "yearly" ? "year" : "month";
  if (!cta.trial) {
    return (
      <p className={cn("m-0 text-xs text-cb-text-soft", className)} data-testid="pricing-trial-terms">
        {TRIAL_USED_NOTE}
      </p>
    );
  }
  if (staticRender) {
    return (
      <p className={cn("m-0 text-xs text-cb-text-soft", className)} data-testid="pricing-trial-terms">
        {trialTermsLine(interval, null)}
      </p>
    );
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div data-testid="pricing-trial-terms" className={className}>
      <TrialTermsLine trial interval={interval} timeZone={timeZone} />
    </div>
  );
}

/** The CTA itself (link or checkout button); a skeleton of the same height while the viewer resolves. */
export function CtaButton({ model, block = false, className }: { model: CtaModel; block?: boolean; className?: string }) {
  const { cta } = model;
  if (cta.kind === "skeleton") {
    return (
      <span className={cn("block", block && "w-full", className)} aria-busy="true" data-testid="pricing-cta-skeleton">
        <Skeleton className="h-11 w-full min-w-48" />
        <span className="sr-only">Loading your plan…</span>
      </span>
    );
  }
  if (cta.kind === "checkout") {
    return (
      <PlanCta onClick={model.onCheckout} onPointerEnter={model.onHover} pending={model.pending} block={block} className={className} data-testid="pricing-cta">
        {cta.label}
      </PlanCta>
    );
  }
  if (cta.kind === "manage") {
    return (
      <PlanCta href={cta.href} variant="secondary" icon={cta.external ? "external" : "forward"} block={block} className={className} data-testid="pricing-cta">
        {cta.label}
      </PlanCta>
    );
  }
  if (cta.kind === "billing_support") {
    // No billing portal for this member (tester F1): who handles billing, in place of a button that could only bounce.
    // Text, not a button: the caller's button sizing (the phone bar's min height and padding) does not apply.
    return <BillingSupportLine className="max-w-72" data-testid="pricing-cta" />;
  }
  return (
    <PlanCta href={cta.href} prefetch={false} block={block} className={className} data-testid="pricing-cta">
      {cta.label}
    </PlanCta>
  );
}

export function PlanColumn({ model, priceClassName }: { model: CtaModel; priceClassName?: string }) {
  const { price, per } = priceParts(model.plan);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-overline">Coaching</span>
      <span className={priceClassName} aria-live="polite" data-testid="pricing-amount">
        {price}
        <span className="font-sans text-sm text-cb-text-soft"> {per}</span>
      </span>
      <span className="text-[0.8125rem] text-cb-text-soft [@media(max-height:700px)]:hidden" data-testid="pricing-note">
        {planPriceNote(model.plan)}
      </span>
      <CtaButton model={model} />
      <CtaNote model={model} />
      {model.error}
    </div>
  );
}
