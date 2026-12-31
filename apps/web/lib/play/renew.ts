// The 402 "membership ended / start your trial" action for Phase 9's screens (the hub's `limit` state, the accept
// page's `paywalled` state, the queue's bot fallback): the P7 adapter (phase-09 plan §2.3 row P7, §4.1, §4.5; P9
// interface-check §6). Phase 7's `RenewSheet` (the in-place 402 sheet, `WEB/components/billing/RenewSheet.tsx`) is
// built in parallel, so until it lands the action is a link to the pricing page with `redirect_url`, built by P1's
// paywall URL builder (`paywallUrlFor`, the same URL the middleware and `requireMemberPage()` send lapsed members
// to: `/pricing?reason=required|ended&redirect_url=<path>`). The price comes from `lib/billing/plans.ts`, so a legacy
// member sees their own price. Swap (P7 lands): `RenewAction` renders `<RenewSheet reason redirectUrl priceLabel/>`;
// see the hand-back's P7 note. Client-safe.
import { createElement } from "react";
import Link from "next/link";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import type { Entitlement } from "@repo/contracts/http/me";
import { Button } from "@/components/ui/button";
import { paywallUrlFor } from "@/lib/auth/membership";
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";

/** Where the paywall returns to; only a same-site path is kept (anything else drops `redirect_url`). */
export function renewHref(reason: SubscriptionReason, redirectPath: string | null | undefined): string {
  // `paused` → /settings/membership (P10 §11.4; paywallUrlFor answers it).
  return paywallUrlFor(reason, redirectPath ?? null);
}

/** The price the member would pay: their own plan's (legacy $8 members see $8), else the monthly plan. */
export type RenewPrice = Pick<Entitlement, "priceCents" | "interval">;

/** "$4.99 / month" (P7 `priceLabel`). */
export function renewPriceLabel(price?: RenewPrice | null): string {
  if (price?.priceCents != null && price.priceCents > 0 && price.interval) {
    return `${formatPrice(price.priceCents)} / ${price.interval}`;
  }
  const monthly = BILLING_PLANS.monthly;
  return `${formatPrice(monthly.priceCents)} / ${monthly.interval}`;
}

/** The action's label (DS Title Case). `withPrice` adds the price to Renew ("Renew · $4.99 / month", §4.5). */
export function renewLabel(reason: SubscriptionReason, opts: { withPrice?: boolean; price?: RenewPrice | null } = {}): string {
  switch (reason) {
    case "trial_available":
      return "Start Free Trial";
    case "payment_failed":
      return "Update Payment Method";
    case "trial_used":
    case "expired":
      return opts.withPrice ? `Renew · ${renewPriceLabel(opts.price)}` : "Renew";
    case "paused":
      return "Resume Membership";
  }
}

export type RenewActionProps = {
  reason: SubscriptionReason;
  /** The path to come back to after the trial or the renewal (e.g. "/play?tab=bot", "/join/<code>"). */
  redirectPath: string;
  /** The viewer's plan price (`viewer.entitlement`); the monthly plan when absent. */
  price?: RenewPrice | null;
  /** "Renew · $4.99 / month" instead of "Renew". */
  withPrice?: boolean;
  variant?: "primary" | "secondary";
  size?: "md" | "lg";
  block?: boolean;
  className?: string;
  /** Click side effect (telemetry). Pass it only from a client component: a function cannot cross into Link from a server component. */
  onSelect?: () => void;
};

/**
 * The action itself: a kit Button rendered as a link to `renewHref()` (`data-testid="renew-primary"`, as P7's sheet
 * names its primary). No hooks, so server and client components both render it. `prefetch={false}`: the pricing
 * page reads the session and is only wanted on a click.
 */
export function RenewAction({ reason, redirectPath, price, withPrice, variant = "primary", size = "lg", block, className, onSelect }: RenewActionProps) {
  // data-* attributes pass through Link to the <a>; JSX would accept them, createElement's object literal does not.
  const testAttrs = { "data-testid": "renew-primary", "data-reason": reason };
  return createElement(
    Button,
    { asChild: true, variant, size, block, className },
    createElement(Link, { href: renewHref(reason, redirectPath), prefetch: false, onClick: onSelect, ...testAttrs }, renewLabel(reason, { withPrice, price })),
  );
}
