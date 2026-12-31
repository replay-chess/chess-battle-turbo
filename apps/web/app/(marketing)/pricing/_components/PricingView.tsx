"use client";

// The v3 pricing page body (phase-11 plan S2-S3; boards V3Pricing, V3PaywallHard, V3iPhonePricing, V3iPadPricing),
// a pure view: `PricingView({ state, model, … })` draws one board state, so the dev demo route reaches every state and
// the page's island only feeds it data.
//
// One viewport (the shell carries `data-rc-lock`): the page is a scrolling panel plus, below 900 px, the bottom CTA
// bar, like the boards' frames.
// - Desktop, iPad landscape and 1440×900 at 80–150 % zoom (≥ 900 px wide): banner → h1 + sub | Monthly/Yearly → the comparison table (price column
//   with the CTA) → the lifetime row → the four questions in two columns → the hint line; centred (`justify-content: safe center`), the
//   panel scrolls only as a fallback.
// - iPad portrait: banner, h1, toggle, the "How it works" and plan cards side by side, the lifetime row, the
//   questions, the hint, the footer; the bottom bar.
// - Phone: banner, h1, toggle, the plan card, the "How it works" card, the lifetime row, the hint, the footer; the
//   bottom bar.
import Link from "next/link";
import { PlanToggle } from "@/components/billing/PlanToggle";
import { PLAN_FEATURE_ROWS, PRICES_TAX_LINE, planPriceNote } from "@/lib/billing/copy";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import type { PlanKey } from "@/lib/billing/plans";
import { pricingHeadline, showsSummary, type MembershipSummary as Summary, type PricingState } from "@/lib/billing/pricing-state";
import { FeatureDetail, FeatureTable } from "./FeatureTable";
import { LifetimeOfferRow, type LifetimeModel } from "./LifetimeOfferRow";
import { MembershipSummary } from "./MembershipSummary";
import { MobileCtaBar } from "./MobileCtaBar";
import { PlanColumn, priceParts, type CtaModel } from "./PlanColumn";
import { PricingBanner, type PricingBannerProps } from "./PricingBanner";
import { PricingFaq } from "./PricingFaq";

const STEPS = [
  { n: "01", title: "Link Chess.com", body: "Your games import on their own." },
  { n: "02", title: "Analyse every game", body: "The coach explains the moments that decided it." },
  { n: "03", title: "Spot your patterns", body: "See the mistakes you make again and again." },
  { n: "04", title: "Solve your puzzles", body: "Daily sets built from those mistakes." },
] as const;

export type PricingViewProps = {
  state: PricingState;
  model: CtaModel;
  /** The lifetime offer under the plans (owned, or its CTA). */
  lifetime: LifetimeModel;
  /** Member (subscription or lifetime): the plan they hold; the `free` base: free for now. */
  membership: Summary | null;
  banner: Omit<PricingBannerProps, "kind">;
  onPlanChange: (plan: PlanKey) => void;
  onFaqOpen?: (id: string) => void;
  /** The full marketing footer, at the end of the narrow layouts' scroll panel (a server component, passed in). */
  footer?: React.ReactNode;
  /** False for the static first paint (the Suspense fallback) and before hydration: `data-island="live"` means interactive. */
  live?: boolean;
};

const PRICE_D = "font-serif text-[2.75rem] leading-none [@media(min-height:641px)_and_(max-height:760px)]:text-[2.25rem] [@media(max-height:640px)]:text-[2rem]";
const PRICE_C = "font-serif text-[2.25rem] leading-none";

function Hint() {
  return (
    <p className="m-0 text-xs leading-[1.4] text-cb-text-soft" data-testid="pricing-hint">
      Secure checkout. Cancel any time; you keep access until the period ends. More questions?{" "}
      <Link href="/help#billing" className="tap-target text-cb-text underline underline-offset-3" data-testid="pricing-help-link">
        Help Center
      </Link>
    </p>
  );
}

export function PricingView({ state, model, lifetime, membership, banner, onPlanChange, onFaqOpen, footer, live = true }: PricingViewProps) {
  const member = showsSummary(state.base) && membership !== null;
  // A member (or free) base always comes with its summary; without one the page falls back to the non-member copy.
  const headline = pricingHeadline(member || !showsSummary(state.base) ? state.base : "logged_out");
  const planHeader = member ? (
    <MembershipSummary summary={membership} cta={model.cta} devTag={state.devTag} priceClassName={PRICE_D} />
  ) : (
    <PlanColumn model={model} priceClassName={PRICE_D} />
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="pricing-panel" data-island={live ? "live" : "static"}>
        <div
          className={[
            "mx-auto box-border flex w-full max-w-[1120px] flex-col gap-3.5 px-4 pt-2 pb-3 sm:px-12",
            "min-[56.25rem]:min-h-full min-[56.25rem]:gap-3 min-[56.25rem]:px-8 min-[56.25rem]:py-4 min-[56.25rem]:[justify-content:safe_center]",
            "min-[56.25rem]:[@media(max-height:760px)]:pb-2.5",
          ].join(" ")}
        >
          <PricingBanner kind={state.banner} {...banner} />

          <div className="flex flex-col gap-3.5 min-[56.25rem]:flex-row min-[56.25rem]:flex-wrap min-[56.25rem]:items-end min-[56.25rem]:gap-4">
            <div className="flex flex-auto flex-col gap-1.5">
              <h1 className="m-0 font-serif text-[2.25rem] leading-none font-normal sm:text-[3.25rem] min-[56.25rem]:text-[3rem] [@media(min-height:641px)_and_(max-height:760px)]:min-[56.25rem]:text-[2.5rem] [@media(max-height:640px)]:min-[56.25rem]:text-[2rem]">
                {headline.h1}
              </h1>
              <p className="m-0 hidden text-cb-text-soft min-[56.25rem]:block [@media(max-height:760px)]:hidden" data-testid="pricing-sub">
                {headline.sub}
              </p>
            </div>
            {member ? null : <PlanToggle value={state.plan} onValueChange={onPlanChange} className="self-start min-[56.25rem]:self-auto" />}
          </div>

          <div className="hidden min-[56.25rem]:block">
            <FeatureTable planHeader={planHeader} member={member} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 min-[56.25rem]:hidden">
            <section
              aria-label="Coaching plan"
              className="flex flex-col gap-2 border border-t-2 border-cb-accent bg-cb-surface p-4 max-sm:order-first sm:order-2 sm:p-5"
              data-testid="pricing-plan-card"
            >
              {member ? (
                <MembershipSummary summary={membership} cta={model.cta} devTag={state.devTag} priceClassName={PRICE_C} compact />
              ) : (
                <>
                  <span className="text-overline">Coaching</span>
                  <span className={PRICE_C} aria-live="polite" data-testid="pricing-amount">
                    {priceParts(model.plan).price}
                    <span className="font-sans text-sm text-cb-text-soft"> {priceParts(model.plan).per}</span>
                  </span>
                  <span className="text-[0.8125rem] text-cb-text-soft" data-testid="pricing-note">
                    {planPriceNote(model.plan)}
                  </span>
                </>
              )}
              <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0 sm:gap-0">
                {PLAN_FEATURE_ROWS.map((row) => (
                  <li
                    key={row.id}
                    className="flex justify-between gap-3 border-b border-cb-border-subtle pb-1.5 text-[0.8125rem] sm:min-h-12 sm:items-center sm:pb-0 sm:text-[0.9375rem]"
                  >
                    <span className="text-cb-text-soft">{row.shortTitle}</span>
                    <span className="text-right font-medium">
                      <FeatureDetail row={row} short />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <section aria-label="How coaching works" className="flex flex-col gap-2 border border-cb-border bg-cb-surface p-4 sm:order-1 sm:p-5">
              <span className="text-overline">How it works</span>
              <span className="hidden font-serif text-[2.25rem] leading-none sm:block">Your games, coached</span>
              <ol className="m-0 flex list-none flex-col gap-1.5 p-0 sm:gap-0">
                {STEPS.map((s) => (
                  <li
                    key={s.n}
                    className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-1.5 border-b border-cb-border-subtle pb-1.5 text-[0.8125rem] leading-[1.4] sm:min-h-12 sm:grid-cols-[28px_minmax(0,1fr)] sm:content-center sm:pb-0 sm:text-[0.9375rem]"
                  >
                    <span className="pt-0.5 font-mono text-[11px] text-cb-text-soft sm:text-xs" aria-hidden="true">
                      {s.n}
                    </span>
                    <span>
                      <span className="font-medium">{s.title}.</span> <span className="text-cb-text-soft">{s.body}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <span className="text-xs text-cb-text-soft">
                Everything is included from day one.{member ? null : ` Try it free for ${TRIAL_DAYS} days; a card is needed at checkout. ${PRICES_TAX_LINE}`}
              </span>
            </section>
          </div>

          <LifetimeOfferRow model={lifetime} />

          {/* One row of four below 940 px of height. Never hidden (FIX-1, verify-1 UI m3: at 150 % zoom the four questions
              vanished): on a short screen the pricing panel scrolls, the document still does not. */}
          <PricingFaq
            onOpen={onFaqOpen}
            className="max-sm:hidden min-[56.25rem]:[@media(max-height:940px)]:grid-cols-4 min-[56.25rem]:[@media(max-height:940px)]:[&_summary]:text-[0.8125rem]"
          />
          <Hint />
        </div>
        <div className="min-[56.25rem]:hidden">{footer}</div>
      </div>
      <MobileCtaBar model={model} membership={member ? membership : null} />
    </>
  );
}
