// The v3 landing hero (phase-11 plan S1; boards V3Landing ".hero", V3iPadLanding, V3iPhoneLanding). Server HTML with
// one client island (the CTAs and the trial terms, LandingCtas.tsx). One h1 and one board for every device: the grid
// re-flows by width.
// - Desktop, iPad landscape and desktop zoom up to 150 % (≥ 900 px wide): text | figure, height clamp(540px, 100dvh − 64px, 836px) (480 px and
//   − 48 px at max-height 700), board max(300px, min(100dvh − 250px, 44vw, 600px)) (− 170 px at max-height 640), minus
//   the cookie bar's height while it is shown (`--consent-h`, S21), so the whole board is on screen at every zoom.
// - iPad portrait (640–899 px): one column; the board (460 px) with its caption card on the right.
// - Phone (< 640 px): one screen (the h1, the short lead, the board, the caption, the CTA block with the trial terms);
//   the steps and the footer follow below the fold. The board is min(100%, max(200px, 100dvh − 450px − --consent-h)):
//   450 px is everything else on that screen (the 44 px bar, the text, the caption and the 164 px CTA block; the old
//   380 px left the CTA block 60 px short, verify-2 UI M2). As V3iPhoneLanding pins its CTA block, the block is sticky
//   at the bottom, above the first-visit cookie card (`--consent-h`, V3iPhoneCookie: the card floats above the bottom
//   actions): on a short phone the board keeps a readable 200 px and scrolls under the block (opaque, the page colour:
//   the translucent backdrop let the caption show through the trial line) instead of shrinking away.
// - While the first-visit cookie card or bar is up (review round 3): the actions come before the board, in flow,
//   and the board either fits above the card (≥ 200 px) or starts below the first screen; on a very short screen the
//   actions come first. Measured before the first paint (./hero-fit.ts, ./hero-fit.css), so the card never covers the
//   actions or the board at rest, and nothing moves after the paint.
import Link from "next/link";
import { StaticBoard } from "@/components/board/StaticBoard";
import { MKT_BTN_SECONDARY } from "@/components/marketing/styles";
import { Skeleton } from "@/components/ui/skeleton";
import { TRIAL_PRICE_LINE } from "@/lib/billing/copy";
import { cn } from "@/lib/utils";
import { HERO, HERO_BOARD_LABEL, HERO_FEN } from "./content";
import { HeroActions, TrialTerms } from "./LandingCtas";
import { HeroFit } from "./HeroFit";
import { HERO_FIT_SCRIPT } from "./hero-fit";
import "./hero-fit.css";

export type HeroProps = {
  /** "/dev/ui/p11/landing?state=loading": the board's skeleton (S1 "loading"). */
  boardLoading?: boolean;
  /** The demo route's "signed_in" state; the page itself follows the cookie hint. */
  forceSignedIn?: boolean;
};

export function Hero({ boardLoading = false, forceSignedIn }: HeroProps) {
  return (
    <>
      <section
        aria-labelledby="hero-h"
        data-testid="landing-hero"
        data-rc-hero=""
        className={cn(
          "relative mx-auto box-border flex w-full max-w-[1280px] flex-col",
          // phone: the first screen (the phone bar is 44 px + the top safe area)
          "min-h-[calc(100dvh-2.75rem-env(safe-area-inset-top)-var(--consent-h,0px))] gap-3 px-4 pt-4",
          // iPad portrait
          "sm:min-h-0 sm:gap-7 sm:px-12 sm:pt-10 sm:pb-8",
          // desktop and iPad landscape
          "min-[56.25rem]:grid min-[56.25rem]:grid-cols-[minmax(0,1fr)_auto] min-[56.25rem]:items-center min-[56.25rem]:gap-14 min-[56.25rem]:px-8 min-[56.25rem]:py-0",
          "min-[56.25rem]:h-[clamp(540px,calc(100dvh_-_64px_-_var(--consent-h,0px)),836px)]",
          "min-[56.25rem]:[@media(max-height:700px)]:h-[clamp(480px,calc(100dvh_-_48px_-_var(--consent-h,0px)),836px)]",
        )}
      >
        <span aria-hidden="true" className={"pointer-events-none absolute top-0 left-0 hidden size-32 border-t border-l border-cb-border min-[56.25rem]:block"} />
        <span aria-hidden="true" className={"pointer-events-none absolute right-0 bottom-0 hidden size-32 border-r border-b border-cb-border min-[56.25rem]:block"} />

        <div data-rc-hero-text="" className={"relative z-[1] flex flex-col gap-3 sm:gap-[18px] min-[56.25rem]:max-w-[600px] min-[56.25rem]:gap-6 min-[56.25rem]:pl-6"}>
          {/* One line at every zoom (it broke into three between its rules at 125–150 %: FIX-1, verify-1 UI m7): tighter
              tracking below 1200 px, where the leading rule goes so the text lines up with the h1 (it had shrunk to an
              empty gap, 14 px in: verify-2 UI m4). */}
          <span className="text-eyebrow whitespace-nowrap max-sm:hidden max-[75rem]:gap-2.5 max-[75rem]:tracking-[0.18em] max-[75rem]:before:hidden max-[75rem]:after:w-6">
            {HERO.eyebrow}
          </span>
          <h1
            id="hero-h"
            className={"m-0 font-serif text-[2.5rem] leading-[0.95] font-normal tracking-[-0.03em] sm:text-[4.5rem] min-[56.25rem]:text-[length:clamp(3.25rem,4.2vw_+_2.2vh,6rem)]"}
          >
            {HERO.h1Top}
            <br className="max-sm:hidden" /> <span className="text-cb-text-secondary">{HERO.h1Bottom}</span>
          </h1>
          <p className="m-0 max-w-[560px] text-[0.9375rem] leading-[1.6] text-cb-text-soft sm:text-[1.0625rem] min-[56.25rem]:max-w-[480px]">
            <span className="max-sm:hidden">{HERO.lead}</span>
            <span className="sm:hidden">{HERO.leadPhone}</span>
          </p>
          <div data-rc-hero-actions="" className="max-sm:hidden">
            <HeroActions layout="row" forceSignedIn={forceSignedIn} />
          </div>
          <p className={"m-0 hidden font-mono text-[0.6875rem] tracking-[0.12em] text-cb-text-soft uppercase min-[56.25rem]:block [@media(max-height:700px)]:hidden"}>
            {TRIAL_PRICE_LINE}
          </p>
        </div>

        <figure
          data-rc-hero-figure=""
          className={cn(
            "relative z-[1] m-0 flex flex-col",
            "sm:grid sm:grid-cols-[minmax(0,460px)_minmax(0,1fr)] sm:items-end sm:gap-6",
            "min-[56.25rem]:flex min-[56.25rem]:flex-col min-[56.25rem]:items-stretch min-[56.25rem]:gap-2.5",
          )}
        >
          <div className={"hidden items-baseline justify-between gap-3 min-[56.25rem]:flex"}>
            <span className="text-overline">{HERO.gameLabel}</span>
            <span className="font-mono text-xs text-cb-text-soft">{HERO.moveLabel}</span>
          </div>
          <div
            data-testid="landing-hero-board"
            data-rc-hero-board=""
            className={cn(
              "w-[min(100%,max(200px,calc(100dvh_-_450px_-_var(--consent-h,0px))))] max-w-full self-center sm:w-full",
              "min-[56.25rem]:w-[max(300px,min(calc(100dvh_-_250px_-_var(--consent-h,0px)),44vw,600px))]",
              "min-[56.25rem]:[@media(max-height:640px)]:w-[max(280px,min(calc(100dvh_-_170px_-_var(--consent-h,0px)),44vw,600px))]",
            )}
          >
            {boardLoading ? (
              <div role="img" aria-label="Loading a position from your game" data-testid="landing-hero-board-loading">
                <Skeleton className="aspect-square w-full" />
              </div>
            ) : (
              <StaticBoard fen={HERO_FEN} label={HERO_BOARD_LABEL} orientation="w" variant="live" />
            )}
          </div>
          <figcaption className="contents">
            <span className={"hidden items-center justify-between gap-3 min-[56.25rem]:flex"}>
              <span>
                <span className="font-serif text-[1.375rem]">{HERO.question}</span>
                <span className="block text-[0.8125rem] text-cb-text-soft">{HERO.explain}</span>
              </span>
              <Link href="/how-we-grade" prefetch={false} className={MKT_BTN_SECONDARY} data-landing-cta="how_coach_works">
                How the Coach Works
              </Link>
            </span>
            <span className={"hidden flex-col gap-2.5 pb-1 sm:flex min-[56.25rem]:hidden"}>
              <span className="text-overline">{HERO.tabletLabel}</span>
              <span className="font-serif text-[1.75rem] leading-[1.1]">{HERO.question}</span>
              <span className="text-cb-text-soft">{HERO.tabletExplain}</span>
              <TrialTerms interval="month" className="font-mono" />
            </span>
            <span data-rc-hero-caption="" className="flex items-center justify-between py-2 sm:hidden">
              <span>
                <span className="font-medium">{HERO.questionPhone}</span>
                <span className="block font-mono text-[11px] tracking-[0.08em] text-cb-text-soft uppercase">{HERO.phoneMeta}</span>
              </span>
            </span>
          </figcaption>
        </figure>

        <div
          data-testid="landing-phone-cta"
          data-rc-hero-cta=""
          className="sticky bottom-[var(--consent-h,0px)] z-[2] -mx-4 mt-auto flex flex-col gap-2 border-t border-cb-border bg-cb-bg px-4 pt-3 pb-[max(8px,env(safe-area-inset-bottom))] sm:hidden"
        >
          <HeroActions layout="phone" forceSignedIn={forceSignedIn} />
        </div>
      </section>
      {/* Before the first paint: where the board goes while the cookie card is up (./hero-fit.ts). */}
      <script dangerouslySetInnerHTML={{ __html: HERO_FIT_SCRIPT }} />
      <HeroFit />
    </>
  );
}
