// The frames of the public legend pages (phase-08 plan §4 "Shell modes" and "One-viewport rule"; D8-1). Server
// components: no session, no headers, no cookies.
//
// - `LearnScrollFrame` (S5, S6, S12 — pages without a large board): `MarketingTopNav` (64 px; 48 px on phones and at
//   `max-height: 640px`) + `LearnSubNav` + one `ScrollRegion`. On desktop and iPad landscape the document never
//   scrolls: the region below the sub-nav does (the boards' `.main`), with the content centred while it fits
//   (`align-items: safe center`). On phones and iPad portrait (tab-bar mode) the page itself scrolls, as the design
//   system allows for marketing pages.
// - `LearnBoardFrame` (S1, S2 — a large board): the same header in `ViewportStage` lock mode; the page passes a
//   `BoardStage` (which carries `data-rc-lock`). `phoneBar` replaces the marketing header in tab-bar mode (S2's
//   "← Legend Position" bar).
import { ViewportStage } from "@/components/layout/ViewportStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { LearnSubNav, type LearnSection } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { cn } from "@/lib/utils";

/** In tab-bar mode the shell's top slot is 44 px; the marketing header is 48 px there (plan §4). */
const STAGE = "tabbar:[--topbar:48px]";
const NAV = "tabbar:h-12";

export function LearnScrollFrame({
  sub,
  label,
  children,
  className,
}: {
  sub: LearnSection;
  /** The scroll region's accessible name. */
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <ViewportStage topbarAlways topbar={<MarketingTopNav current="learn" className={NAV} />} className={STAGE}>
      <div className="flex h-[calc(100dvh-var(--topbar)-var(--safe-top)-var(--safe-bottom))] min-h-0 flex-col tabbar:h-auto" data-testid="learn-frame">
        <LearnSubNav current={sub} />
        <ScrollRegion label={label} className="min-h-0 flex-1 tabbar:overflow-visible" data-testid="learn-scroll">
          <div className="flex min-h-full flex-col justify-center px-8 py-7 narrow:px-5 narrow:py-5 vh640:py-3.5 tabbar:justify-start tabbar:px-4 tabbar:pt-5 tabbar:pb-[calc(24px+var(--safe-bottom))]">
            <div className={cn("mx-auto flex w-full max-w-[1280px] flex-col gap-5", className)}>{children}</div>
          </div>
        </ScrollRegion>
      </div>
    </ViewportStage>
  );
}

export function LearnBoardFrame({
  children,
  phoneBar,
  signedInCta,
}: {
  children: React.ReactNode;
  phoneBar?: React.ReactNode;
  /** AuthHint's signed-in button: "home" on the positions catalogue (V3TryCatalogue), "play" elsewhere. */
  signedInCta?: "home" | "play";
}) {
  return (
    <ViewportStage
      topbarAlways
      topbar={
        <>
          <MarketingTopNav current="learn" signedInCta={signedInCta} className={cn(NAV, phoneBar ? "tabbar:hidden" : undefined)} />
          {phoneBar}
        </>
      }
      className={STAGE}
    >
      {children}
    </ViewportStage>
  );
}
