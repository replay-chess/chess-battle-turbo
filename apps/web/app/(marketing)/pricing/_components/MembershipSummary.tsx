// The member column (phase-11 plan S2 `member`; board V3Pricing `is.member`; and the lifetime purchase): "Your plan",
// the plan the viewer holds ($200 once for lifetime), its renewal line (or the trial's days left and first charge;
// nothing for lifetime, which never renews), and the member's CTA from `pricingCta()`: "Manage Billing" (the portal route,
// or Settings › Membership with `account-v3` on), or for a member without a billing portal the support line (tester F1:
// the portal route could only bounce them). Admin and BILLING_PAYWALL=off get the same view with a dev tag; with the
// paywall off and no plan held (the `free` base, fix-r23 B) it is "Free for now" with the way on, not a plan price.
import { BillingSupportLine } from "@/components/billing/BillingSupportLine";
import { Tag } from "@/components/ui/tag";
import { PlanCta } from "@/components/billing/PlanCta";
import type { PricingCta, MembershipSummary as Summary } from "@/lib/billing/pricing-state";

export function MembershipSummary({
  summary,
  cta,
  devTag,
  priceClassName,
  compact = false,
}: {
  summary: Summary;
  /** The member's CTA (`pricingCta()`): `manage`, `billing_support`, or `open` (free for now). */
  cta: PricingCta;
  devTag: "admin" | "paywall_off" | null;
  priceClassName?: string;
  /** The phone/iPad plan card: no Manage Billing here (the bottom bar carries it). */
  compact?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="pricing-membership">
      <span className="text-overline flex items-center justify-between gap-2">
        Coaching
        <span className="flex items-center gap-1.5">
          {devTag ? <Tag tone="warn">{devTag === "admin" ? "Admin" : "Paywall off"}</Tag> : null}
          <Tag tone="good">{summary.tag ?? "Your plan"}</Tag>
        </span>
      </span>
      <span className={priceClassName} data-testid="pricing-amount">
        {summary.price}
        <span className="font-sans text-sm text-cb-text-soft"> {summary.per}</span>
      </span>
      <span className="text-[0.8125rem] text-cb-text-soft" data-testid="pricing-membership-line">
        {summary.line}
      </span>
      {summary.note ? <span className="text-xs text-cb-text-soft">{summary.note}</span> : null}
      {compact ? null : cta.kind === "open" ? (
        <PlanCta href={cta.href} variant="secondary" icon="forward" data-testid="pricing-continue">
          {cta.label}
        </PlanCta>
      ) : cta.kind === "manage" ? (
        <PlanCta href={cta.href} variant="secondary" icon={cta.external ? "external" : "forward"} data-testid="pricing-manage">
          {cta.label}
        </PlanCta>
      ) : cta.kind === "billing_support" ? (
        <BillingSupportLine />
      ) : null}
    </div>
  );
}
