"use client";

// ActivationCard (phase-04 plan 4.7, 4.9; boards DR/V3CheckoutActivating, DR/V3OnbActivating and their iPhone/iPad
// variants). The state card shared by `/checkout/activating` (kind "checkout") and `/onboarding/activating`
// (kind "onboarding", WP-F). Presentational: the page runs useActivation() and passes the phase and the labels.
//
// a11y: only the state line (the eyebrow / tag) is a polite live region; focus moves to the h1 on every phase change
// (the countdown is not announced); the indeterminate bar is a `progressbar` with `aria-valuetext`.
import { useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowRight, Check, CircleDashed, Clock, RotateCw, Search, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tag } from "@/components/ui/tag";
import { activationCopy } from "@/lib/billing/activation-copy";
import { cn } from "@/lib/utils";


/** The onboarding success body of a paid (non-trial) activation: what happens next, never the title again. */
export const PAID_SUCCESS_BODY = "Thanks for joining. Continue to finish setting up.";
export type ActivationCardPhase = "polling" | "stalled" | "success" | "failed" | "not_found" | "unpaid";

/** Tester F2: the activating page's `checkout_id` is not one of the viewer's checkouts. */
// Tester ff067f6b: only the member's latest checkout is recognised (no provider call for any other id, M4), so the copy
// must be true both for a made-up id and for the member's own older checkout that a newer one replaced.
export const NOT_FOUND_TITLE = "No open checkout for this link.";

export type ActivationCardProps = {
  kind: "checkout" | "onboarding";
  phase: ActivationCardPhase;
  /** A trial checkout ("Starting your trial…") or a paid one ("Activating your membership…"). */
  isTrial: boolean;
  /**
   * The provider said the checkout was submitted (or paid, not yet applied). Default false: polling and stalled then
   * word it neutrally ("waiting for the payment page") and never claim a card (tester F3, 6c9fb11e).
   */
  confirming?: boolean;
  /** failed: declined ("Card wasn't accepted.") or cancelled ("Checkout expired."). */
  failReason?: "declined" | "cancelled" | null;
  /** unpaid: the open provider page to finish the checkout on (null: only the plans). */
  resumeHref?: string | null;
  /** Entitled on arrival without a checkout return: "You're already a member." and no countdown. */
  alreadyMember?: boolean;
  /** "6 Nov": the first charge (the trial's end). */
  chargeDateLabel: string | null;
  /** "5 Nov": the trial's last day (checkout success hint). */
  trialEndsLabel?: string | null;
  /** "$5" (checkout success hint). */
  priceLabel?: string | null;
  /** "Play", "My games" (checkout: "Taking you back to …"). */
  destinationLabel?: string | null;
  /** Seconds left on the checkout success countdown (null: none). */
  countdownSeconds?: number | null;
  /** "sub_8F2K…Q1" and "2 min" (stalled hint). */
  reference?: string | null;
  waitedLabel?: string | null;
  /** A forced provider lookup is in flight (Check Again). */
  checking?: boolean;
  supportHref: string;
  /** checkout success: the destination; onboarding success: Done. */
  continueHref?: string;
  membershipHref?: string;
  /** checkout failed. */
  tryAgainHref?: string;
  /** not_found: the way back to the plans (/pricing, or the onboarding plan step). */
  pricingHref?: string;
  homeHref?: string;
  onCheckAgain?: () => void;
  onSupportClick?: () => void;
  onContinue?: () => void;
  /** Onboarding polling: "Continue in Background" → Done. */
  onContinueInBackground?: () => void;
  onCountdownPause?: () => void;
  onCountdownResume?: () => void;
  /**
   * Default true. False: the card renders no action row; the host draws the actions itself (the onboarding frame
   * puts them in its pinned footer, V3OnbActivating `.ofoot`).
   */
  actions?: boolean;
  className?: string;
};

function IndeterminateBar() {
  return (
    <div
      role="progressbar"
      aria-label="Activation"
      aria-valuetext="Waiting for confirmation"
      className="relative h-1 w-full overflow-hidden bg-cb-border"
      data-testid="activation-bar"
    >
      <span className="absolute inset-y-0 left-0 animate-rc-hair bg-cb-accent motion-reduce:w-[62%] motion-reduce:animate-none" />
    </div>
  );
}

const H1 = "m-0 font-serif text-title font-normal text-balance text-cb-text [overflow-wrap:anywhere] max-[600px]:text-[2rem]";
const BODY = "m-0 text-base text-cb-text-soft max-[600px]:text-body";
const HINT = "m-0 text-xs text-cb-text-soft [@media(max-height:640px)]:hidden";
const ROW = "flex flex-wrap gap-2 max-[600px]:flex-col max-[600px]:[&>*]:w-full";

export function ActivationCard(props: ActivationCardProps) {
  const { kind, phase, isTrial } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  const firstPhase = useRef(phase);
  useEffect(() => {
    // Focus follows the state (plan 4.7), but never steals it on the first paint.
    if (firstPhase.current === phase) return;
    firstPhase.current = phase;
    heading.current?.focus();
  }, [phase]);

  const checkout = kind === "checkout";
  let state: React.ReactNode;
  let title: string;
  let body: React.ReactNode;
  let actions: React.ReactNode = null;
  let hint: React.ReactNode = null;

  // Tester F3 (6c9fb11e): one copy chooser for every unsettled state (activation-copy.ts activationCopy).
  const copy =
    phase === "polling" || phase === "stalled" || phase === "unpaid" || phase === "failed"
      ? activationCopy({
          kind,
          phase,
          confirming: props.confirming === true,
          isTrial,
          chargeDateLabel: props.chargeDateLabel,
          resumable: !!props.resumeHref,
          failReason: props.failReason ?? null,
        })
      : null;

  if (phase === "polling" && copy) {
    state = (
      <span className="inline-flex items-center gap-2 text-overline">
        <Spinner />
        {copy.eyebrow}
      </span>
    );
    title = copy.title;
    body = copy.body;
    if (!checkout && props.onContinueInBackground) {
      actions = (
        <div className={ROW}>
          <Button variant="secondary" onClick={props.onContinueInBackground}>
            Continue in Background
          </Button>
        </div>
      );
    }
  } else if (phase === "stalled" && copy) {
    state = (
      <Tag tone="warn" icon={<Clock aria-hidden="true" />} className="self-start">
        {copy.eyebrow}
      </Tag>
    );
    title = copy.title;
    body = copy.body;
    const checkAgain = (
      <Button
        key="again"
        onClick={props.onCheckAgain}
        loading={props.checking}
        loadingLabel="Checking…"
        iconStart={<RotateCw aria-hidden="true" />}
        data-testid="activation-check-again"
      >
        Check Again
      </Button>
    );
    const support = (
      <Link key="support" href={props.supportHref} onClick={props.onSupportClick} className={buttonVariants({ variant: "secondary" })}>
        {checkout ? "Get Support" : "Contact Support"}
      </Link>
    );
    actions = <div className={ROW}>{checkout ? [checkAgain, support] : [support, checkAgain]}</div>;
    if (checkout && (props.reference || props.waitedLabel)) {
      hint = (
        <p className={HINT}>
          {props.reference ? (
            <>
              Reference <span className="font-mono">{props.reference}</span>
            </>
          ) : null}
          {props.reference && props.waitedLabel ? " · " : null}
          {props.waitedLabel ? `waited ${props.waitedLabel}` : null}
        </p>
      );
    }
  } else if (phase === "success") {
    state = (
      <Tag tone="good" icon={<Check aria-hidden="true" />} className="self-start">
        Active
      </Tag>
    );
    title = props.alreadyMember ? "You're already a member." : isTrial ? "Your free trial has started." : "Your membership is active.";
    if (checkout) {
      const lead = props.alreadyMember
        ? "Your membership is active."
        : isTrial && props.chargeDateLabel
          ? `7 days free, first charge on ${props.chargeDateLabel}.`
          : "Thanks for joining.";
      const tail =
        props.countdownSeconds != null && props.destinationLabel ? (
          <>
            {" "}Taking you back to <span className="font-mono text-cb-text">{props.destinationLabel}</span> in {props.countdownSeconds}{" "}
            {props.countdownSeconds === 1 ? "second" : "seconds"}.
          </>
        ) : props.destinationLabel ? (
          <>
            {" "}Continue to <span className="font-mono text-cb-text">{props.destinationLabel}</span>.
          </>
        ) : null;
      body = (
        <>
          {lead}
          {tail}
        </>
      );
      actions = (
        <div className={ROW}>
          {props.continueHref ? (
            <Link href={props.continueHref} onClick={props.onContinue} className={buttonVariants()} data-testid="activation-continue">
              Continue Now
              <ArrowRight aria-hidden="true" />
            </Link>
          ) : null}
          {props.membershipHref ? (
            <Link href={props.membershipHref} className={buttonVariants({ variant: "secondary" })}>
              See Membership
            </Link>
          ) : null}
        </div>
      );
      if (isTrial && props.trialEndsLabel && props.chargeDateLabel && props.priceLabel && !props.alreadyMember) {
        hint = (
          <p className={HINT}>
            Trial ends {props.trialEndsLabel}; first charge {props.priceLabel} on {props.chargeDateLabel}.
          </p>
        );
      }
    } else {
      // A paid (non-trial) activation must not repeat the title (FIX-1: "Your membership is active." twice).
      body = isTrial && props.chargeDateLabel ? `7 days free. First charge on ${props.chargeDateLabel} unless you cancel before then.` : PAID_SUCCESS_BODY;
      actions = props.continueHref ? (
        <div className={ROW}>
          <Link href={props.continueHref} onClick={props.onContinue} className={buttonVariants()} data-testid="activation-continue">
            Continue
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      ) : null;
    }
  } else if (phase === "unpaid" && copy) {
    // Tester F3 (6c9fb11e): the provider says the checkout is still open (left at the card form). Nothing was paid:
    // back to that payment page while it is reusable, else the plans. Polled quietly (finished in another tab).
    state = (
      <Tag tone="neutral" icon={<CircleDashed aria-hidden="true" />} className="self-start">
        {copy.eyebrow}
      </Tag>
    );
    title = copy.title;
    body = copy.body;
    const plans = props.pricingHref ? (
      <Link key="plans" href={props.pricingHref} className={buttonVariants({ variant: props.resumeHref ? "secondary" : "primary" })} data-testid="activation-see-plans">
        See Plans
      </Link>
    ) : null;
    actions = (
      <div className={ROW}>
        {props.resumeHref ? (
          // The provider's own page: a plain link (another origin), never next/link.
          <a href={props.resumeHref} className={buttonVariants()} data-testid="activation-resume">
            Finish Checkout
            <ArrowRight aria-hidden="true" />
          </a>
        ) : null}
        {plans}
        {props.resumeHref ? null : (
          <Link href={props.supportHref} onClick={props.onSupportClick} className={buttonVariants({ variant: "secondary" })}>
            {checkout ? "Get Support" : "Contact Support"}
          </Link>
        )}
      </div>
    );
  } else if (phase === "not_found") {
    // Tester F2 (975dac41): a checkout_id that is not the viewer's own (made up, someone else's, or one the provider
    // does not know). Neutral: no plan, no price, nothing about a card. The page keeps listening quietly, so a second
    // tab's genuine checkout still turns this into success when its webhook lands.
    state = (
      <Tag tone="neutral" icon={<Search aria-hidden="true" />} className="self-start">
        Checkout not found
      </Tag>
    );
    title = NOT_FOUND_TITLE;
    body = "This link isn't the checkout you started most recently, so there is nothing to finish here. If you paid with it, this page updates by itself once the payment is confirmed; otherwise, pick a plan to start again.";
    actions = (
      <div className={ROW}>
        {props.pricingHref ? (
          <Link href={props.pricingHref} className={buttonVariants()} data-testid="activation-see-plans">
            See Plans
          </Link>
        ) : null}
        <Link href={props.supportHref} onClick={props.onSupportClick} className={buttonVariants({ variant: "secondary" })}>
          {checkout ? "Get Support" : "Contact Support"}
        </Link>
      </div>
    );
  } else {
    // failed: a refused card or payment, or an expired checkout (failReason cancelled), told apart (tester F3).
    const failed = copy ?? activationCopy({ kind, phase: "failed", confirming: false, isTrial, chargeDateLabel: null, failReason: props.failReason ?? null });
    state = (
      <Tag tone="bad" icon={<X aria-hidden="true" />} className="self-start">
        {failed.eyebrow}
      </Tag>
    );
    title = failed.title;
    body = failed.body;
    actions = (
      <div className={ROW}>
        {props.tryAgainHref ? (
          <Link href={props.tryAgainHref} className={buttonVariants()} data-testid="activation-try-again">
            Try Again
          </Link>
        ) : null}
        {props.homeHref ? (
          <Link href={props.homeHref} className={buttonVariants({ variant: "secondary" })}>
            Back to Home
          </Link>
        ) : null}
      </div>
    );
  }

  const countdownActive = phase === "success" && props.countdownSeconds != null;
  return (
    <section
      aria-labelledby="activation-title"
      data-testid="activation-card"
      data-state={phase}
      data-kind={kind}
      // The card's own focus move to the h1 (on the phase change to success) is not the member's: it must not pause the
      // countdown, or a checkout never leaves this page by itself (P12 INTEGRATE-FULL, regression: activation-countdown-
      // paused-by-heading-focus). Focus on the actions (Tab, a click) still pauses it.
      onFocusCapture={countdownActive ? (e) => (e.target === heading.current ? undefined : props.onCountdownPause?.()) : undefined}
      onBlurCapture={countdownActive ? props.onCountdownResume : undefined}
      onPointerEnter={countdownActive ? props.onCountdownPause : undefined}
      onPointerLeave={countdownActive ? props.onCountdownResume : undefined}
      className={cn(
        "flex min-w-0 flex-col justify-center gap-[18px] border border-cb-border bg-cb-surface p-10 text-cb-text",
        "max-[900px]:p-7 max-[600px]:gap-3.5 max-[600px]:p-5 [@media(max-height:640px)]:gap-3 [@media(max-height:640px)]:p-6",
        props.className,
      )}
    >
      <div aria-live="polite" aria-atomic="true" className="flex" data-testid="activation-state-line">
        {state}
      </div>
      <h1 id="activation-title" ref={heading} tabIndex={-1} className={cn(H1, "outline-none")}>
        {title}
      </h1>
      <p className={BODY}>{body}</p>
      {phase === "polling" ? <IndeterminateBar /> : null}
      {props.actions === false ? null : actions}
      {hint}
    </section>
  );
}
