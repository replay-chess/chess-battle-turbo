"use client";

// The landing's client islands (phase-11 plan S1, §9.2 item 8): the hero and price-card CTAs that follow the cookie
// sign-in hint (D3, no Clerk), the trial terms line whose date is rendered after mount (§8.13), and the telemetry
// (§10.1). Everything else on the landing is server HTML. No TanStack Query, no Clerk, no zod (the `/` budget, §9.1).
//
// Signed-in and signed-out CTAs sit in one grid cell and the inactive layer is hidden (visibility + inert), so the hero
// and the price boxes keep identical dimensions when the hint flips on hydration (plan S1 `signed_in`, CLS 0).
import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import { useAuthHint } from "@/components/marketing/AuthHint";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY } from "@/components/marketing/styles";
import { trialChargeLabelSnapshot, trialTermsLine } from "@/lib/billing/copy";
import { isPlanKey, type PlanKey } from "@/lib/billing/plans";
import { trackLanding } from "@/lib/billing/public-telemetry";
import type { EventProps } from "@repo/analytics";
import { cn } from "@/lib/utils";

type Cta = EventProps<"landing_cta_clicked">["cta"];

const noop = () => () => {};

/** `?plan=` on `/` (yearly or monthly), forwarded to the sign-up links (moved here from UserSync). Server: none. */
function usePlanParam(): PlanKey | null {
  return useSyncExternalStore(
    noop,
    () => {
      const raw = new URLSearchParams(window.location.search).get("plan");
      return isPlanKey(raw) ? raw : null;
    },
    () => null,
  );
}

function useSignedIn(force: boolean | undefined): boolean {
  const hint = useAuthHint();
  return force ?? hint.signedIn;
}

function layer(active: boolean, className?: string) {
  return cn("col-start-1 row-start-1", !active && "invisible", className);
}

function ArrowRight() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

const HERO_PRIMARY = cn(
  MKT_BTN_PRIMARY,
  "min-h-[3.25rem] px-6.5 text-[0.8125rem] font-semibold uppercase tracking-[0.1em] max-sm:min-h-[3.125rem] max-sm:tracking-[0.08em]",
);
const HERO_SECONDARY = cn(MKT_BTN_SECONDARY, "min-h-[3.25rem] px-5.5 max-sm:min-h-11");

/**
 * The hero's two actions (V3Landing): signed out "Start 7-day free trial" → `/sign-up?source=landing_hero` and "See
 * Pricing"; signed in "Today's Training" → `/home` and "Your Patterns" → `/train/weakness`. `layout="phone"` stacks
 * them full width with the trial terms between (V3iPhoneLanding).
 */
export function HeroActions({ layout, forceSignedIn }: { layout: "row" | "phone"; forceSignedIn?: boolean }) {
  const signedIn = useSignedIn(forceSignedIn);
  const plan = usePlanParam();
  const signUp = `/sign-up?source=landing_hero${plan ? `&plan=${plan}` : ""}`;
  const out = !signedIn;
  // Phone: full-width buttons whose labels may wrap (a 262 px screen at 150 % zoom overflowed sideways, review round 3).
  const box = layout === "phone" ? "flex flex-col gap-2" : "flex flex-wrap gap-3";
  return (
    <div className="grid" data-testid={`hero-actions-${layout}`} data-signed-in={signedIn ? "1" : "0"}>
      <div className={layer(out, box)} inert={!out}>
        <Link href={signUp} prefetch={false} className={cn(HERO_PRIMARY, layout === "phone" && "w-full whitespace-normal text-center")} data-landing-cta="hero_trial">
          Start 7-day free trial
          <ArrowRight />
        </Link>
        {layout === "phone" ? <TrialTerms interval="month" className="text-center" /> : null}
        <Link href="/pricing" prefetch={false} className={cn(HERO_SECONDARY, layout === "phone" && "w-full whitespace-normal text-center")} data-landing-cta="hero_pricing">
          See Pricing
        </Link>
      </div>
      <div className={layer(signedIn, box)} inert={!signedIn}>
        <Link href="/home" prefetch={false} className={cn(HERO_PRIMARY, layout === "phone" && "w-full whitespace-normal text-center")} data-landing-cta="today_training">
          Today&apos;s Training
          <ArrowRight />
        </Link>
        <Link href="/train/weakness" prefetch={false} className={cn(HERO_SECONDARY, layout === "phone" && "w-full whitespace-normal text-center")} data-landing-cta="your_patterns">
          Your Patterns
        </Link>
      </div>
    </div>
  );
}

/**
 * A price card's action (V3Landing `#pricing`): signed out "Start 7-day free trial" →
 * `/sign-up?plan=<plan>&source=landing_price_<plan>`; signed in "See Your Plan" → `/pricing` (the landing cannot know
 * the entitlement without a request; /pricing resolves it). Monthly is the secondary button, yearly the primary.
 */
export function PriceCardAction({ plan, forceSignedIn }: { plan: PlanKey; forceSignedIn?: boolean }) {
  const signedIn = useSignedIn(forceSignedIn);
  const cls = cn(plan === "yearly" ? MKT_BTN_PRIMARY : MKT_BTN_SECONDARY, "w-full");
  return (
    <div className="mt-auto grid" data-testid={`price-card-action-${plan}`}>
      <div className={layer(!signedIn, "flex flex-col gap-2")} inert={signedIn}>
        <Link href={`/sign-up?plan=${plan}&source=landing_price_${plan}`} prefetch={false} className={cls} data-landing-cta={`price_${plan}`}>
          Start 7-day free trial
        </Link>
        <TrialTerms interval={plan === "yearly" ? "year" : "month"} />
      </div>
      <div className={layer(signedIn, "flex flex-col gap-2")} inert={!signedIn}>
        <Link href="/pricing" prefetch={false} className={cls} data-landing-cta={`price_${plan}`}>
          See Your Plan
        </Link>
      </div>
    </div>
  );
}

const chargeLabel = trialChargeLabelSnapshot();

/**
 * "Then $4.99/month. Cancel before 6 Nov and you won't be charged." The server HTML (and the hydration render) carry
 * the date-free wording; the visitor's own date appears after mount (a static page would otherwise bake in the build
 * date, §8.13).
 */
export function TrialTerms({ interval, className }: { interval: "month" | "year"; className?: string }) {
  const label = useSyncExternalStore(noop, chargeLabel.client, chargeLabel.server);
  return (
    <span className={cn("text-xs leading-[1.4] text-cb-text-soft", className)} data-testid={`landing-trial-terms-${interval}`}>
      {trialTermsLine(interval, label)}
    </span>
  );
}

const SECTIONS = [
  { id: "how", section: "how" },
  { id: "coach", section: "coach" },
  { id: "pricing", section: "pricing" },
] as const;

/**
 * `landing_viewed` once per mount, `landing_section_viewed` once per section (IntersectionObserver), and
 * `landing_cta_clicked` for every `[data-landing-cta]` link (one delegated listener, so the server-rendered links need
 * no client code of their own).
 */
export function LandingTelemetry({ forceSignedIn }: { forceSignedIn?: boolean }) {
  const signedIn = useSignedIn(forceSignedIn);

  useEffect(() => {
    trackLanding("landing_viewed", { signed_in: signedIn });
    // One view per page load; a hint change after hydration is not a second view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.("[data-landing-cta]");
      const cta = el?.getAttribute("data-landing-cta") as Cta | null | undefined;
      if (cta) trackLanding("landing_cta_clicked", { cta, signed_in: signedIn });
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, [signedIn]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const hit = SECTIONS.find((s) => s.id === entry.target.id);
          if (!hit || seen.has(hit.id)) continue;
          seen.add(hit.id);
          trackLanding("landing_section_viewed", { section: hit.section });
          io.unobserve(entry.target);
        }
      },
      { threshold: 0.35 },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, []);

  return null;
}
