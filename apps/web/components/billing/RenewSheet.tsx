"use client";

// RenewSheet (phase-07 plan §4.6; board DR/V3CoachPaywall `sheet`): the in-place answer to a 402 while a screen stays
// usable. Not a modal: a `section` that replaces the host's footer, so the board above stays visible; focus moves to
// the heading when it appears. The coach uses it first; P9 (play hub mid-session) and P11 reuse it, so the props are a
// public API, changed only additively (README.md next to this file).
//
// Copy per `reason` comes from the 402 body (P1 F2, `details.reason`). The primary action goes to the B26 paywall page
// through `paywallUrlFor()` (lib/auth/membership.ts), or to the customer portal for a failed payment.
import Link from "next/link";
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { buttonVariants } from "@/components/ui/button";
import { paywallUrlFor } from "@/lib/auth/membership";
import { track } from "@/lib/analytics/track";
import { useFlag } from "@/lib/flags/client";
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { cn } from "@/lib/utils";

/** "$5 / month": the default plan's price as the coach board writes it. */
export const DEFAULT_RENEW_PRICE_LABEL = `${formatPrice(BILLING_PLANS.monthly.priceCents)} / month`;

/** The update-payment target until P10's `POST /api/billing/portal` (WEB/app/api/customer-portal/route.ts). */
export const CUSTOMER_PORTAL_PATH = "/api/customer-portal";

/**
 * P10's membership page (= MEMBERSHIP_PATH of @repo/contracts/http/billing.plain; a literal here because the coach chunk
 * imports no contracts module at runtime, AP-12).
 */
export const MEMBERSHIP_PAGE_PATH = "/settings/membership";

/** "Not now" sublabels (owner decision D1 / B26): the default hard paywall, and the read-only option. */
export const NOT_NOW_SUBLABEL = "Your games and reviews are saved";
export const NOT_NOW_SUBLABEL_READ_ONLY = "Past reviews stay readable";

export type RenewSheetCopy = { heading: string; body: string; primary: string };

/** §4.6 copy table. */
export function renewSheetCopy(reason: SubscriptionReason, priceLabel: string = DEFAULT_RENEW_PRICE_LABEL): RenewSheetCopy {
  switch (reason) {
    case "trial_used":
      return {
        heading: "Your membership has ended",
        body: "Your free trial has been used. Renew to keep asking the coach; your games, reviews and Mistake Bank are saved.",
        primary: `Renew membership · ${priceLabel}`,
      };
    case "expired":
      return {
        heading: "Your membership has ended",
        body: "Renew to keep asking the coach; your games, reviews and Mistake Bank are saved.",
        primary: `Renew membership · ${priceLabel}`,
      };
    case "payment_failed":
      return {
        heading: "Your last payment didn’t go through",
        body: "Update your payment method to keep asking the coach.",
        primary: "Update payment method",
      };
    case "trial_available":
      return {
        heading: "Start your free trial",
        body: `Ask the coach about every game for ${TRIAL_DAYS} days, free. Cancel any time.`,
        primary: `Start ${TRIAL_DAYS}-day free trial`,
      };
    // P10 (phase-10 §11.4): inside a pause window; the primary goes to /settings/membership (paywallUrlFor).
    case "paused":
      return {
        heading: "Your membership is paused",
        body: "Resume your membership to keep asking the coach; your games, reviews and Mistake Bank are saved.",
        primary: "Resume membership",
      };
  }
}

/**
 * Where the primary action goes: the B26 paywall page with `redirect_url`, or the customer portal. P10 (WP4, the P7
 * swap): with `account-v3` on a failed payment goes to Settings › Membership (its Update payment action) instead of the
 * side-effecting portal GET; flag off → exactly today's target.
 */
export function renewHref(reason: SubscriptionReason, redirectUrl: string | null | undefined, accountV3 = false): string {
  if (reason === "payment_failed") return accountV3 ? MEMBERSHIP_PAGE_PATH : CUSTOMER_PORTAL_PATH;
  return paywallUrlFor(reason, redirectUrl);
}

export type RenewSheetSecondary = {
  label: string;
  /** The smaller second line ("Engine only, no explanation"). */
  sublabel?: string;
  onSelect: () => void;
  /** A decorative 18 px icon (aria-hidden); `RenewSheetIcons` has the board's two. */
  icon?: ReactNode;
  /** `data-testid` of the row (the coach: `renew-engine-line`, `renew-not-now`). */
  testId?: string;
  /** fix-r28: this row closes the sheet; with `from` set it sends `renew_sheet_dismissed {method}` ("Not now": `not_now`). */
  dismiss?: RenewDismissMethod;
};

/** Where the sheet was opened (`renew_sheet_opened.from`, the registry's RENEW_SHEET_FROM). */
export type RenewSheetFrom = "play" | "coach" | "api_402" | "dev";
/** How it was closed (`renew_sheet_dismissed.method`, the registry's RENEW_DISMISS_METHODS). */
export type RenewDismissMethod = "esc" | "scrim" | "not_now" | "close";

/**
 * fix-r28: the sheet's four events had a schema but no call site. What the primary action reports: a failed payment
 * goes to the payment update (`renew_option_clicked {option: "update_payment"}`); every other reason is the renew /
 * trial call to action, which names the default plan the button shows (`renew_cta_clicked {plan: "monthly"}`).
 */
export function renewPrimaryEvent(reason: SubscriptionReason): { name: "renew_option_clicked"; props: { option: "update_payment" } } | { name: "renew_cta_clicked"; props: { plan: "monthly" } } {
  return reason === "payment_failed" ? { name: "renew_option_clicked", props: { option: "update_payment" } } : { name: "renew_cta_clicked", props: { plan: "monthly" } };
}

export type RenewSheetProps = {
  /** From the 402 body's `details.reason`. */
  reason: SubscriptionReason;
  /** Where pricing returns to (a same-site path; anything else is dropped by `paywallUrlFor`). */
  redirectUrl: string;
  /** Rows under the primary action, in order. */
  secondary?: readonly RenewSheetSecondary[];
  /** Default `DEFAULT_RENEW_PRICE_LABEL`; a caller that knows the member's own plan passes its label. */
  priceLabel?: string;
  /** Runs before the primary link navigates (telemetry). */
  onPrimary?: () => void;
  /**
   * fix-r28: the screen that opened the sheet. With it the sheet sends `renew_sheet_opened` once when it appears,
   * `renew_cta_clicked` / `renew_option_clicked` on the primary action and `renew_sheet_dismissed` for a row that has
   * `dismiss`. Absent (the default): no event, as before (the `/dev` demos).
   */
  from?: RenewSheetFrom;
  /** Move focus to the heading when the sheet appears. Default true. */
  autoFocus?: boolean;
  /** The decorative grab handle of the phone sheet. Default true (the boards draw it on every device). */
  grab?: boolean;
  className?: string;
};

function EngineLineIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  );
}

function LaterIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

/** The board's row icons: the engine line (bars) and "Not now" (clock). */
export const RenewSheetIcons = { engineLine: <EngineLineIcon />, later: <LaterIcon /> } as const;

export function RenewSheet({
  reason,
  redirectUrl,
  secondary = [],
  priceLabel = DEFAULT_RENEW_PRICE_LABEL,
  onPrimary,
  from,
  autoFocus = true,
  grab = true,
  className,
}: RenewSheetProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const copy = renewSheetCopy(reason, priceLabel);
  const accountV3 = useFlag("account-v3");
  const href = renewHref(reason, redirectUrl, accountV3);

  useEffect(() => {
    if (autoFocus) headingRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // fix-r28: once per appearance of the sheet (a change of `reason` while it is open is the same sheet).
  const opened = useRef(false);
  useEffect(() => {
    if (!from || opened.current) return;
    opened.current = true;
    track("renew_sheet_opened", { from, payment_first: reason === "payment_failed" });
  }, [from, reason]);
  const primaryClicked = () => {
    if (from) {
      const e = renewPrimaryEvent(reason);
      if (e.name === "renew_cta_clicked") track(e.name, e.props);
      else track(e.name, e.props);
    }
    onPrimary?.();
  };

  const primaryClass = cn(buttonVariants({ variant: "primary", size: "lg", block: true }), "h-auto whitespace-normal py-2 text-center");

  return (
    <section
      aria-labelledby={headingId}
      data-testid="renew-sheet"
      data-reason={reason}
      className={cn("flex animate-rc-fade flex-col gap-2.5 px-0.5 py-1 motion-reduce:animate-none", className)}
    >
      {grab ? <div aria-hidden="true" className="h-1 w-9 self-center bg-cb-border-strong" /> : null}
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="m-0 font-serif text-[1.375rem] leading-[1.15] font-normal text-balance text-cb-text outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cb-accent"
      >
        {copy.heading}
      </h2>
      <p className="m-0 text-sm text-cb-text/70">{copy.body}</p>
      {href === CUSTOMER_PORTAL_PATH ? (
        <a href={href} className={primaryClass} data-testid="renew-primary" onClick={primaryClicked}>
          {copy.primary}
        </a>
      ) : (
        <Link href={href} prefetch={false} className={primaryClass} data-testid="renew-primary" onClick={primaryClicked}>
          {copy.primary}
        </Link>
      )}
      {secondary.length > 0 ? (
        <div className="flex flex-col">
          {secondary.map((row, i) => (
            <button
              key={row.label}
              type="button"
              onClick={() => {
                if (from && row.dismiss) track("renew_sheet_dismissed", { method: row.dismiss });
                row.onSelect();
              }}
              data-testid={row.testId}
              className={cn(
                "flex min-h-13 w-full cursor-pointer items-center gap-3 border-0 border-b border-solid border-cb-border bg-transparent px-3.5 py-1.5 text-left text-body text-cb-text transition-colors duration-150 hover:bg-cb-fill focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cb-accent",
                i === 0 && "border-t",
              )}
            >
              {row.icon ? <span className="flex shrink-0 text-cb-text" aria-hidden="true">{row.icon}</span> : null}
              <span className="min-w-0 flex-1">
                {row.label}
                {row.sublabel ? <span className="block text-ui text-cb-text-soft">{row.sublabel}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
