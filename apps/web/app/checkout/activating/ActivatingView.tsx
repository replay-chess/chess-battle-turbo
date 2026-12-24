"use client";

// The /checkout/activating screen (phase-04 plan 4.9; board DR/V3CheckoutActivating, states polling / success /
// stalled / failed, not_found for a checkout_id that is not the viewer's, tester F2, and unpaid for a checkout the
// provider says is still open, tester F3 6c9fb11e: "Checkout wasn't finished", Finish Checkout / See Plans). useActivation() runs the poll
// + socket + machine; this view lays out ActivationCard and the plan aside (one column at ≤ 900 px wide; no aside for
// not_found: there is no plan or price to show) and follows the countdown to the destination.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { ActivationData, ActivationQuery } from "@repo/contracts/http/billing";
import { ActivationCard } from "@/components/billing/ActivationCard";
import { PlanSummaryAside } from "@/components/billing/PlanSummaryAside";
import { activationRenewal, priceLabel, shortDateLabel, waitedLabel } from "@/lib/billing/activation-copy";
import { LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { countdownSeconds } from "@/lib/billing/activation-machine";
import { eventSourceOf, trackBilling } from "@/lib/billing/telemetry";
import { useActivation } from "@/lib/billing/useActivation";

export type ActivatingViewProps = {
  params: ActivationQuery;
  initial: ActivationData;
  isReturn: boolean;
  source: string | null;
  /** The checkout's product from the return URL, when known (`lifetime`: the one-time purchase). */
  plan: "monthly" | "yearly" | "lifetime" | null;
  destination: string;
  destinationLabel: string;
  timeZone: string;
};

/** Trial or paid: what the member has (entitled), else what this pending checkout offered. */
export function isTrialActivation(data: ActivationData): boolean {
  return data.entitlement.entitled ? data.entitlement.trial.active : data.trial.chargeDate !== null;
}

export function ActivatingView(props: ActivatingViewProps) {
  const router = useRouter();
  const a = useActivation({ kind: "checkout", params: props.params, initial: props.initial, isReturn: props.isReturn, source: props.source });
  const { state, data } = a;

  useEffect(() => {
    if (state.navigate) router.replace(props.destination);
  }, [state.navigate, router, props.destination]);

  // The lifetime purchase (DESIGN "Lifetime"): no trial, no interval, nothing renews.
  const lifetime = data.plan?.lifetime === true || (!data.plan && props.plan === "lifetime");
  const isTrial = !lifetime && isTrialActivation(data);
  const chargeDateLabel = shortDateLabel(data.trial.chargeDate ?? data.trial.endsAt, props.timeZone);
  const trialEndsLabel = data.trial.endsAt ? shortDateLabel(new Date(Date.parse(data.trial.endsAt) - 86_400_000), props.timeZone) : null;
  const interval = lifetime ? null : (data.plan?.interval ?? (props.plan === "yearly" ? "year" : "month"));
  const price = interval === null ? formatPrice(data.plan?.priceCents ?? LIFETIME_PRODUCT.priceCents) : priceLabel(interval, data.plan?.priceCents ?? null).price;
  const plan = props.plan ?? (lifetime ? "lifetime" : data.plan?.interval === "year" ? "yearly" : data.plan ? "monthly" : null);
  const source = eventSourceOf(props.source);
  const notFound = state.phase === "not_found";
  // Tester F3 (6c9fb11e): a card, a trial or a charge date is spoken of only once the provider confirmed the checkout
  // (pending {processing}) or the member holds it (success).
  const confirmed = state.phase === "success" || state.confirming;

  return (
    <main className="flex min-h-0 flex-1 overflow-y-auto px-8 py-6 max-[600px]:px-4 max-[600px]:py-4 [@media(max-height:640px)]:py-3">
      <div
        className={
          notFound
            ? "m-auto grid w-[min(640px,100%)] grid-cols-1"
            : "m-auto grid w-[min(1000px,100%)] grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] items-stretch gap-6 max-[900px]:grid-cols-1 max-[600px]:gap-3"
        }
      >
        <ActivationCard
          kind="checkout"
          phase={state.phase}
          isTrial={isTrial}
          confirming={state.confirming}
          failReason={state.failReason}
          resumeHref={data.resumeUrl}
          alreadyMember={state.alreadyMember}
          chargeDateLabel={chargeDateLabel}
          trialEndsLabel={trialEndsLabel}
          priceLabel={price}
          destinationLabel={props.destinationLabel}
          countdownSeconds={countdownSeconds(state)}
          reference={data.reference}
          waitedLabel={waitedLabel(data.waitedMs)}
          checking={a.checking}
          supportHref={`/contact?topic=billing${data.reference ? `&ref=${encodeURIComponent(data.reference)}` : ""}`}
          continueHref={props.destination}
          membershipHref="/pricing"
          tryAgainHref={`/pricing?checkout=failed${plan ? `&plan=${plan}` : ""}`}
          pricingHref="/pricing"
          homeHref="/"
          onCheckAgain={a.checkAgain}
          onSupportClick={() => trackBilling("checkout_support_clicked", { source })}
          onCountdownPause={a.pauseCountdown}
          onCountdownResume={a.resumeCountdown}
        />
        {notFound ? null : (
          <PlanSummaryAside
            isTrial={isTrial}
            interval={interval}
            priceCents={data.plan?.priceCents ?? null}
            chargeDateLabel={chargeDateLabel}
            // Tester F3: a period end already past is "renewal being confirmed", never "renews <past date>".
            renewal={activationRenewal(data.entitlement, { trial: isTrial, lifetime, timeZone: props.timeZone })}
            destinationLabel={props.destinationLabel}
            showReturn={state.phase === "polling" || state.phase === "stalled"}
            confirmed={confirmed}
          />
        )}
      </div>
    </main>
  );
}
