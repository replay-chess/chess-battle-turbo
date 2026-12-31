// PlanSummaryAside (phase-04 plan 4.9; board DR/V3CheckoutActivating `aside[aria-label="Your trial"]`): the plan the
// checkout is activating, with the return hint while it waits. Server-renderable (no state, no handlers). The lifetime
// purchase (`interval` null) reads "$200 once" and "Paid once · no renewals" under "Your membership". Until the
// provider confirms the checkout (`confirmed` false) it is the plan picked: "Selected plan", its terms without a charge
// date or "from today" (tester F3, 6c9fb11e: an abandoned checkout read "YOUR TRIAL … then yearly from 31 Dec").
import { Check } from "lucide-react";
import { Overline } from "@/components/ui/divider";
import { LIFETIME_PRODUCT, PLAN_NAME, formatPrice } from "@/lib/billing/plans";
import { ACTIVATION_FEATURES, priceLabel } from "@/lib/billing/activation-copy";
import { cn } from "@/lib/utils";

export type PlanSummaryAsideProps = {
  isTrial: boolean;
  /** null: the one-time lifetime purchase (no renewal interval). */
  interval: "month" | "year" | null;
  /** The price the member pays (from the activation data); null = the catalogue price. */
  priceCents?: number | null;
  /** "6 Nov": when the paid period starts (trial) or null. */
  chargeDateLabel: string | null;
  /**
   * An active paid membership's renewal phrase (activation-copy.ts activationRenewal: "renews 5 Dec", "ends 5 Dec",
   * or for a period end already past "renewal being confirmed", tester F3) instead of "from today".
   */
  renewal?: string | null;
  /** "Play" etc.; shown while the page is still waiting (`showReturn`). */
  destinationLabel?: string | null;
  showReturn: boolean;
  /** The provider confirmed the checkout, or the member holds it. Default true. */
  confirmed?: boolean;
  className?: string;
};

/** The overline: what the member holds once confirmed, else the plan they picked. */
export function planSummaryHeading(p: { isTrial: boolean; confirmed: boolean }): string {
  if (!p.confirmed) return "Selected plan";
  return p.isTrial ? "Your trial" : "Your membership";
}

/** The terms line under the price. */
export function planSummaryTerms(p: {
  lifetime: boolean;
  isTrial: boolean;
  cadence: "monthly" | "yearly";
  chargeDateLabel: string | null;
  renewal: string | null | undefined;
  confirmed?: boolean;
}): string {
  if (p.lifetime) return "Paid once · no renewals";
  if (p.confirmed === false) return p.isTrial ? `7 days free · then ${p.cadence}` : `Billed ${p.cadence}`;
  if (p.isTrial) return `7 days free · then ${p.cadence} from ${p.chargeDateLabel ?? "day 8"}`;
  return p.renewal ? `Billed ${p.cadence} · ${p.renewal}` : `Billed ${p.cadence} from today`;
}

export function PlanSummaryAside({ isTrial: trialProp, interval, priceCents, chargeDateLabel, renewal, destinationLabel, showReturn, confirmed = true, className }: PlanSummaryAsideProps) {
  const lifetime = interval === null;
  // Lifetime has no trial (DESIGN "Lifetime").
  const isTrial = trialProp && !lifetime;
  const { price, per } = lifetime ? { price: formatPrice(priceCents ?? LIFETIME_PRODUCT.priceCents), per: null } : priceLabel(interval, priceCents);
  const cadence = per === "year" ? "yearly" : "monthly";
  const terms = planSummaryTerms({ lifetime, isTrial, cadence, chargeDateLabel, renewal, confirmed });
  const heading = planSummaryHeading({ isTrial, confirmed });
  return (
    <aside
      aria-label={heading}
      data-testid="plan-summary-aside"
      className={cn("flex min-w-0 flex-col gap-3.5 border border-cb-border bg-cb-surface p-8 text-sm text-cb-text max-[900px]:p-6 max-[600px]:p-5", className)}
    >
      <Overline>{heading}</Overline>
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-serif text-[2.25rem] leading-none">{PLAN_NAME}</span>
        <span>
          <span className="font-serif text-[2.25rem] leading-none">{price}</span>
          <span className="text-cb-text-soft">{per ? ` / ${per}` : " once"}</span>
        </span>
      </div>
      <span className="-mt-1.5 text-cb-text-soft" data-testid="plan-summary-terms">
        {terms}
      </span>
      <ul className="m-0 mt-1 flex list-none flex-col p-0 [@media(max-height:640px)]:hidden">
        {ACTIVATION_FEATURES.map((feature) => (
          <li key={feature} className="flex items-start gap-2.5 border-t border-cb-border py-2.5">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{feature}</span>
          </li>
        ))}
      </ul>
      {showReturn && destinationLabel ? (
        <p className="m-0 mt-auto border-t border-cb-border pt-3 text-ui text-cb-text-soft" data-testid="plan-summary-return">
          You&apos;ll return to <span className="font-mono text-cb-text">{destinationLabel}</span> when this finishes.
        </p>
      ) : null}
    </aside>
  );
}
