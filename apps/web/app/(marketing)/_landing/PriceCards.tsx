// The landing's price section (phase-11 plan S1 `#pricing`; board V3Landing `price-h`). Server HTML; each card's action
// is a small client island (PriceCardAction: the sign-up link or, signed in, "See Your Plan" → /pricing, plus the trial
// terms with the visitor's date). Prices from the billing catalog (`BILLING_PLANS`, `yearlySavings()`), never typed
// here. Desktop and iPad landscape only (the narrower boards send visitors to /pricing from the hero).
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import { LANDING_PRICE_NOTES, YEARLY_SAVING_LABEL } from "@/lib/billing/copy";
import { PRICE_LEAD } from "./content";
import { PriceCardAction } from "./LandingCtas";

const CARD = "flex flex-col gap-2 border bg-cb-surface p-5";

export function PriceCards({ forceSignedIn }: { forceSignedIn?: boolean }) {
  return (
    <section
      id="pricing"
      aria-labelledby="price-h"
      className="mx-auto box-border hidden w-full max-w-[1280px] scroll-mt-16 grid-cols-3 items-stretch gap-6 px-8 py-18 min-[56.25rem]:grid"
    >
      <div className="flex flex-col gap-3">
        <h2 id="price-h" className="m-0 font-serif text-[2.75rem] leading-none font-normal">
          Try 7 days free.
        </h2>
        <p className="m-0 text-cb-text-soft">{PRICE_LEAD}</p>
      </div>
      <div className={`${CARD} border-cb-border`} data-testid="landing-price-monthly">
        <span className="text-overline">Monthly</span>
        <span className="font-serif text-[2.25rem] leading-none">
          {formatPrice(BILLING_PLANS.monthly.priceCents)}
          <span className="font-sans text-sm text-cb-text-soft"> / month</span>
        </span>
        <p className="m-0 text-cb-text-soft">{LANDING_PRICE_NOTES.monthly}</p>
        <PriceCardAction plan="monthly" forceSignedIn={forceSignedIn} />
      </div>
      <div className={`${CARD} border-cb-accent`} data-testid="landing-price-yearly">
        <span className="text-overline flex justify-between">
          Yearly<span className="font-mono tracking-normal">{YEARLY_SAVING_LABEL}</span>
        </span>
        <span className="font-serif text-[2.25rem] leading-none">
          {formatPrice(BILLING_PLANS.yearly.priceCents)}
          <span className="font-sans text-sm text-cb-text-soft"> / year</span>
        </span>
        <p className="m-0 text-cb-text-soft">{LANDING_PRICE_NOTES.yearly}</p>
        <PriceCardAction plan="yearly" forceSignedIn={forceSignedIn} />
      </div>
    </section>
  );
}
