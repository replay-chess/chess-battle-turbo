// The member column (phase-11 plan S2 `member`; board V3Pricing `is.member`; and the lifetime purchase): "Your plan",
// the plan the viewer holds ($200 once for lifetime), its renewal line (or the trial's days left and first charge;
// nothing for lifetime, which never renews), and "Manage Billing" → /settings/membership. Admin and BILLING_PAYWALL=off get the same view with a dev tag.
import { Tag } from "@/components/ui/tag";
import { PlanCta } from "@/components/billing/PlanCta";
import type { MembershipSummary as Summary } from "@/lib/billing/pricing-state";
import { useManageBilling } from "@/lib/billing/useManageBilling";

export function MembershipSummary({
  summary,
  devTag,
  priceClassName,
  compact = false,
}: {
  summary: Summary;
  devTag: "admin" | "paywall_off" | null;
  priceClassName?: string;
  /** The phone/iPad plan card: no Manage Billing here (the bottom bar carries it). */
  compact?: boolean;
}) {
  // P10 (WP4, P11 swap): Settings › Membership with `account-v3` on, today's portal link with it off.
  const manage = useManageBilling();
  return (
    <div className="flex flex-col gap-2" data-testid="pricing-membership">
      <span className="text-overline flex items-center justify-between gap-2">
        Coaching
        <span className="flex items-center gap-1.5">
          {devTag ? <Tag tone="warn">{devTag === "admin" ? "Admin" : "Paywall off"}</Tag> : null}
          <Tag tone="good">Your plan</Tag>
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
      {compact ? null : (
        <PlanCta href={manage.href} variant="secondary" icon={manage.external ? "external" : "forward"} data-testid="pricing-manage">
          Manage Billing
        </PlanCta>
      )}
    </div>
  );
}
