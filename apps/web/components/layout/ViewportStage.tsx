import { Fragment } from "react";
import { ConsentSlotReady } from "@/components/consent/ConsentSlotReady";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { SEGMENT_SLOT_KEY } from "@/lib/react/segment-slot";
import { cn } from "@/lib/utils";

export type ViewportStageProps = {
  /** Sidebar or rail; its column is var(--nav) wide. */
  nav?: React.ReactNode;
  /** Shown in tab-bar mode (or always with topbarAlways). */
  topbar?: React.ReactNode;
  /** Phone tab bar; pass nothing on game screens. */
  tabbar?: React.ReactNode;
  /** Rows above the page; they shrink the page and never overlay it. */
  banner?: React.ReactNode;
  /** 64px top bar on desktop too (48px at <= 640 tall). */
  topbarAlways?: boolean;
  /**
   * Phase 11 (plan §4 S21, WP-G): the cookie bar's in-flow row at the bottom of the main column on desktop and iPad
   * landscape, so the page (and a locked board) shrinks instead of being covered. Rendered only with
   * NEXT_PUBLIC_CONSENT_BAR on; ConsentRoot (root layout) portals the bar into `[data-rc-consent-slot]` when no
   * `consentSlot` is passed. Empty, it takes no space.
   */
  consentSlot?: React.ReactNode;
  /**
   * Phase 11 (verify-2 UI M3): the server-rendered room for a bar that will show (ConsentSlotReserve), right after the
   * slot; it gives way to the live bar in the same frame (components/consent/consent.css).
   */
  consentReserve?: React.ReactNode;
  /** Exactly one page child. */
  children: React.ReactNode;
  className?: string;
  "data-testid"?: string;
};

/**
 * The root viewport primitive (SPEC 3.4). Server-compatible: no hooks.
 * Slots render only when passed; CSS in viewport.css drops their sizes to 0
 * otherwise. A page opts into lock mode by containing `[data-rc-lock]`.
 */
export function ViewportStage({
  nav,
  topbar,
  tabbar,
  banner,
  topbarAlways,
  consentSlot,
  consentReserve,
  children,
  className,
  "data-testid": testId,
}: ViewportStageProps) {
  const hasNav = nav != null && nav !== false;
  const hasTopbar = topbar != null && topbar !== false;
  const hasTabbar = tabbar != null && tabbar !== false;
  return (
    <div
      className={cn("rc-vs", topbarAlways && "rc-vs--topbar-always", className)}
      data-rc-viewport=""
      data-has-nav={hasNav ? "" : undefined}
      data-testid={testId}
    >
      {hasNav || hasTopbar ? (
        <a className="rc-skip" href="#main" data-testid="skip-link">
          Skip to Content
        </a>
      ) : null}
      {hasNav ? (
        <div className="rc-vs__nav" data-rc-nav="">
          {nav}
        </div>
      ) : null}
      {hasTopbar ? (
        <div className="rc-vs__top" data-rc-topbar="">
          {topbar}
        </div>
      ) : null}
      <main id="main" className="rc-vs__main" data-rc-main="" tabIndex={-1}>
        <div className="rc-vs__banner" data-rc-banner="">
          {banner}
        </div>
        {/* Keyed Fragment, not a bare {children} under the div: the (app) layout's page segment arrives as a lazy RSC
            row, see lib/react/segment-slot.ts (FIX-1, #418). */}
        <div className="rc-vs__page">
          <Fragment key={SEGMENT_SLOT_KEY}>{children}</Fragment>
        </div>
        {CONSENT_BAR ? (
          <div className="sticky bottom-0 z-(--cb-z-nav) min-w-0 empty:hidden" data-rc-consent-slot="">
            {consentSlot}
          </div>
        ) : null}
        {/* The slot's hydration marker: the lazy bar portals into the slot only after it (P10 FIX-1, #418). */}
        {CONSENT_BAR ? <ConsentSlotReady /> : null}
        {CONSENT_BAR && consentReserve ? (
          <div className="sticky bottom-0 min-w-0" data-rc-consent-reserve="">
            {consentReserve}
          </div>
        ) : null}
      </main>
      {hasTabbar ? (
        <div className="rc-vs__tab" data-rc-tabbar="">
          {tabbar}
        </div>
      ) : null}
    </div>
  );
}
