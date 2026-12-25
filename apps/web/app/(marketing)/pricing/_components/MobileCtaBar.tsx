"use client";

// The bottom bar of the narrow layouts (phase-11 plan S2 P/A/IP; boards V3iPhonePricing, V3iPadPricing): "Coaching ·
// $5" over "/ month", the CTA, and its note right-aligned on a second line. It sits outside the page's scroll panel
// (the page is one viewport with a scrolling panel, like the boards' frames), so a focused element is never hidden
// under it; the bottom safe area pads it (`max(12px, env(safe-area-inset-bottom))`, Android's 48 dp system bar).
import type { MembershipSummary } from "@/lib/billing/pricing-state";
import { CtaButton, CtaNote, priceParts, type CtaModel } from "./PlanColumn";

export function MobileCtaBar({ model, membership }: { model: CtaModel; membership: MembershipSummary | null }) {
  const { price, per } = membership ? { price: membership.price, per: membership.per } : priceParts(model.plan);
  return (
    <div
      data-testid="pricing-mobile-bar"
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-cb-border bg-cb-backdrop px-4 pt-2.5 pb-[max(12px,env(safe-area-inset-bottom))] backdrop-blur-md sm:px-12 min-[56.25rem]:hidden"
    >
      <span className="flex-auto leading-[1.3]">
        <span className="font-medium">
          Coaching · {membership ? (membership.tag ?? "Your plan") : price}
        </span>
        <span className="block text-xs text-cb-text-soft">{membership ? `${price} ${per}` : per}</span>
      </span>
      <CtaButton model={model} className="min-h-12 px-5.5" />
      <CtaNote model={model} className="basis-full text-right" />
      <span className="basis-full empty:hidden">{model.error}</span>
    </div>
  );
}
