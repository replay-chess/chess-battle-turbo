"use client";

// The pricing page's data island (phase-11 plan S2-S3, §5.2 S2/S3, §5.3 "Pricing CTA", §8.1). The page itself is static;
// this island runs after hydration inside `<Suspense>` (the static fallback is the signed-out view) and feeds
// `PricingView` with:
// - the query string (`plan`, `reason`, `redirect_url` through the return-path allowlist, `checkout`/`status`), read on
//   the client only; a legacy `checkout=success` return is handed to /checkout/activating;
// - the session: Clerk's `useAuth()` (the pricing layout mounts AppProviders), and the cookie hint while Clerk loads, so
//   a signed-out visitor never sees a skeleton;
// - the viewer: `qk.me()` only when signed in, refetched on mount when a 402 or a failed checkout sent the visitor here
//   (a stale entitlement must not decide the page);
// - the return target's label for the required banner (`qk.returnTarget`);
// - checkout: `POST /api/checkout` (P4's `useStartCheckout`, Idempotency-Key, provider-neutral) with `source`
//   pricing/paywall/renew and the return path through /checkout/activating. 409 → me invalidated → the member view;
//   402 payment_update_required → the billing portal (the hook); 503 not_configured, 429 and the rest → inline. The
//   lifetime row starts the same checkout with plan `lifetime` (its own mutation, so each CTA spins on its own).
// Telemetry (§10.1): pricing_viewed, paywall_shown, pricing_plan_toggled, pricing_cta_clicked (plan monthly, yearly or
// lifetime), pricing_faq_opened (P4's checkout_start_failed is sent by the hook).
import { useAuth } from "@clerk/nextjs";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAuthHint } from "@/components/marketing/AuthHint";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { ApiError } from "@/lib/api/errors";
import { useStartCheckout } from "@/lib/api/mutations/billing";
import { meQuery } from "@/lib/api/queries/me";
import { CHECKOUT_RETURN_PARAMS, pricingCheckoutReturnPath } from "@/lib/billing/client";
import { formatShortDate } from "@/lib/billing/copy";
import type { PlanKey, ProductKey } from "@/lib/billing/plans";
import {
  derivePricingState,
  endedOnLabel,
  goBackHref,
  freeForNowSummary,
  isMemberBase,
  lifetimeOffer,
  membershipSummary,
  pricingCheckoutSource,
  pricingCta,
  pricingSignupSource,
  type MeStatus,
  type PricingBase,
} from "@/lib/billing/pricing-state";
import { trackPricing } from "@/lib/billing/public-telemetry";
import { useFlag } from "@/lib/flags/client";
import { isAllowedReturnPath } from "@/lib/billing/return-url";
import type { LifetimeModel } from "./LifetimeOfferRow";
import type { CtaModel } from "./PlanColumn";
import { PricingView } from "./PricingView";
import { useReturnLabel } from "./useReturnLabel";

function shortDate(iso: string): string | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : formatShortDate(d);
}

/** The inline row under the CTA for a failed checkout start (plan S2 "Transitions"). */
function CheckoutError({ error, onReady }: { error: unknown; onReady: () => void }) {
  if (!(error instanceof ApiError)) {
    return (
      <p role="alert" className="m-0 text-xs text-cb-bad" data-testid="pricing-checkout-error">
        Could not start checkout. Try again.
      </p>
    );
  }
  switch (error.code) {
    case "already_subscribed":
    case "payment_update_required":
    case "unauthorized":
      return null; // the viewer is refetched / the portal opens / sign-in opens
    case "rate_limited":
      return <RetryCountdown error={error} onReady={onReady} data-testid="pricing-checkout-countdown" />;
    case "not_configured":
      return (
        <p role="alert" className="m-0 text-xs text-cb-bad" data-testid="pricing-checkout-error">
          This plan is not available right now.
        </p>
      );
    default:
      return (
        <p role="alert" className="m-0 text-xs text-cb-bad" data-testid="pricing-checkout-error">
          {error.message || "Could not start checkout."} Try again.
          {error.requestId ? <span className="font-mono"> · Event {error.requestId.replace(/-/g, "").slice(0, 8)}</span> : null}
        </p>
      );
  }
}

const noopSubscribe = () => () => {};

export function PricingStateIsland({ footer }: { footer?: React.ReactNode }) {
  // True once hydrated (a `next dev` render may serve the island's HTML before its JavaScript runs).
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const params = useSearchParams();
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const reason = params.get("reason");
  const checkoutParam = params.get("checkout");
  const status = params.get("status");
  const rawRedirect = params.get("redirect_url");
  // Unsafe destinations are ignored and never echoed (plan S2 "Edge cases").
  const redirectUrl = isAllowedReturnPath(rawRedirect ?? undefined) ? rawRedirect : null;

  // A pre-P4 checkout return that still lands here goes to the activation page, which confirms the plan (P4 4.9).
  const handedOff = useRef(false);
  const checkoutSuccess = checkoutParam === "success" && status !== "failed";
  useEffect(() => {
    if (!checkoutSuccess || handedOff.current) return;
    handedOff.current = true;
    const out = new URLSearchParams();
    for (const key of CHECKOUT_RETURN_PARAMS) {
      const value = params.get(key);
      if (value !== null) out.set(key, value);
    }
    out.set("source", "pricing");
    if (redirectUrl) out.set("redirect_url", redirectUrl);
    router.replace(`/checkout/activating?${out.toString()}`);
  }, [checkoutSuccess, params, redirectUrl, router]);

  const auth = useAuth();
  const hint = useAuthHint();
  const signedIn = auth.isLoaded ? Boolean(auth.isSignedIn) : hint.signedIn;
  const forced = reason === "required" || reason === "ended" || checkoutParam === "failed" || status === "failed";
  const me = useQuery({
    ...meQuery,
    enabled: auth.isLoaded && Boolean(auth.isSignedIn),
    refetchOnMount: forced ? "always" : true,
    meta: { ...meQuery.meta, errorUi: "inline" },
  });
  const meStatus: MeStatus = !signedIn
    ? "idle"
    : !auth.isLoaded
      ? "loading"
      : me.isError
        ? "error"
        : me.data && (!forced || me.isFetchedAfterMount)
          ? "success"
          : "loading";

  const [plan, setPlan] = useState<PlanKey | null>(null);
  const query = { reason, checkout: checkoutParam, status, plan: plan ?? params.get("plan"), portal: params.get("portal") };
  const previous: PricingBase | undefined = me.data
    ? derivePricingState({ signedIn: true, me: me.data, meStatus: "success", query }).base
    : undefined;
  const state = derivePricingState({ signedIn, me: me.data ?? null, meStatus, query, previous });
  // P10 (WP4, P11 swap): a member's Manage Billing goes to Settings › Membership while `account-v3` is on; without a
  // billing portal (no provider customer, tester F1) the CTA is the support line.
  const accountV3 = useFlag("account-v3");
  // fix-r28: a visitor from a shared review (`/pricing?source=share`) keeps that source through to sign-up.
  const signupSource = pricingSignupSource(params.get("source"));
  const cta = pricingCta(state, me.data ?? null, redirectUrl, { accountV3, signupSource });
  const target = useReturnLabel(state.banner === "required" ? redirectUrl : null);

  const checkout = useStartCheckout();
  const lifetimeCheckout = useStartCheckout();
  const start = (mutation: typeof checkout, plan: ProductKey) => {
    trackPricing("pricing_cta_clicked", { state: state.base, plan });
    const here = `${window.location.pathname}${window.location.search}`;
    const theme = resolvedTheme === "dark" || resolvedTheme === "light" ? resolvedTheme : "system";
    mutation.mutate(
      { plan, source: pricingCheckoutSource(state), returnPath: pricingCheckoutReturnPath(redirectUrl, here), theme },
      {
        onError: (err) => {
          // The session ended between the page view and the click: sign in, then come back to this pricing view.
          if (err instanceof ApiError && err.code === "unauthorized") {
            window.location.assign(`/sign-in?redirect_url=${encodeURIComponent(here)}`);
          }
        },
      },
    );
  };
  const startCheckout = () => start(checkout, state.plan);

  // Telemetry: one pricing_viewed per page view, once the state is known; paywall_shown for required/ended.
  const viewed = useRef(false);
  const paywall = useRef(false);
  const planDefault = useRef(state.plan);
  useEffect(() => {
    if (state.resolving || viewed.current) return;
    viewed.current = true;
    trackPricing("pricing_viewed", {
      state: state.base,
      banner: state.banner ?? "none",
      plan_default: planDefault.current,
      has_redirect: redirectUrl !== null,
    });
  }, [state.resolving, state.base, state.banner, redirectUrl]);
  useEffect(() => {
    if (state.resolving || paywall.current) return;
    if (state.banner !== "required" && state.banner !== "ended") return;
    if (state.banner === "required" && !target.resolved) return;
    paywall.current = true;
    trackPricing("paywall_shown", { reason: state.banner, destination_kind: target.kind });
  }, [state.resolving, state.banner, target.resolved, target.kind]);

  const onPlanChange = (next: PlanKey) => {
    setPlan(next);
    trackPricing("pricing_plan_toggled", { plan: next });
    // View state in the URL (CDL D8) without a navigation or an RSC request.
    const url = new URL(window.location.href);
    url.searchParams.set("plan", next);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };

  const model: CtaModel = {
    cta,
    plan: state.plan,
    pending: checkout.isPending,
    onCheckout: startCheckout,
    onHover: () => router.prefetch("/checkout/activating"),
    staticRender: false,
    error: checkout.isError ? <CheckoutError error={checkout.error} onReady={() => checkout.reset()} /> : null,
  };
  const lifetime: LifetimeModel = {
    offer: lifetimeOffer(state, me.data ?? null, redirectUrl, signupSource),
    pending: lifetimeCheckout.isPending,
    onCheckout: () => start(lifetimeCheckout, "lifetime"),
    error: lifetimeCheckout.isError ? <CheckoutError error={lifetimeCheckout.error} onReady={() => lifetimeCheckout.reset()} /> : null,
  };
  const membership =
    state.base === "free" ? freeForNowSummary() : isMemberBase(state.base) && me.data ? membershipSummary(me.data.entitlement, shortDate) : null;

  return (
    <PricingView
      state={state}
      model={model}
      lifetime={lifetime}
      membership={membership}
      onPlanChange={onPlanChange}
      onFaqOpen={(id) => trackPricing("pricing_faq_opened", { question_id: id })}
      footer={footer}
      live={hydrated}
      banner={{
        destination: target.label,
        startPhrase: state.base === "trial_used" ? "Start your membership" : "Start your 7-day free trial",
        // P10-WP5: /settings is a page exactly with `account-v3` on for the viewer (lib/p11/settings-adapter.ts).
        goBackHref: goBackHref(redirectUrl, { accountV3: me.data?.flags?.["account-v3"] === true }),
        onRetry: cta.kind === "checkout" ? startCheckout : undefined,
        retryHref: cta.kind === "sign_up" || cta.kind === "onboarding" ? cta.href : null,
        endedOn: endedOnLabel(me.data?.entitlement, shortDate),
        continueHref: redirectUrl ?? "/home",
        // Update Payment opens the portal route only when there is a portal to open (tester F1).
        portalAvailable: me.data?.entitlement.hasBillingPortal !== false,
      }}
    />
  );
}

const noop = () => {};

/**
 * The static first paint (the `<Suspense>` fallback, in the page's HTML for crawlers and before hydration): the
 * signed-out board state on the monthly default, with the date-free trial line (a static page must not bake in the
 * build date, plan §8.13). The island replaces it as soon as it renders.
 */
export function PricingFallback({ footer }: { footer?: React.ReactNode }) {
  const state = derivePricingState({ signedIn: false, me: null, meStatus: "idle", query: {} });
  return (
    <PricingView
      state={state}
      model={{ cta: pricingCta(state, null, null), plan: state.plan, pending: false, onCheckout: noop, onHover: noop, staticRender: true, error: null }}
      lifetime={{ offer: lifetimeOffer(state, null, null), pending: false, onCheckout: noop, error: null }}
      membership={null}
      onPlanChange={noop}
      footer={footer}
      live={false}
      banner={{ destination: null, startPhrase: "Start your 7-day free trial", goBackHref: null, endedOn: null, continueHref: "/home", portalAvailable: true }}
    />
  );
}
