// "Learn from your mistakes" (phase-11 plan S1 "Content"; board V3Landing `coach-h` section). Server HTML. The coach
// card's grade line ("Mistake · loses about 10 win% points") is generated from the grading constants
// (`@repo/chess-analysis/classify` SEVERITY.MISTAKE, §8.14), so it cannot drift from How We Grade. "Verified" is a text
// tag, not a colour only. Shown on desktop and iPad landscape (the iPad portrait and phone boards end the page with the
// steps, plan S1 IP/P).
import Link from "next/link";
import { SEVERITY } from "@repo/chess-analysis/classify";
import { MKT_BTN_SECONDARY } from "@/components/marketing/styles";
import { COACH } from "./content";

/** "Mistake · loses about 10 win% points" from the grading thresholds (pub §2.5). */
export const COACH_GRADE_LINE = `Mistake · loses about ${SEVERITY.MISTAKE} win% points`;

export function CoachCard() {
  return (
    <section id="coach" aria-labelledby="coach-h" className="hidden border-y border-cb-border bg-cb-surface min-[56.25rem]:block">
      <div className="mx-auto box-border grid max-w-[1280px] grid-cols-2 items-center gap-14 px-8 py-18">
        <div className="flex flex-col gap-4">
          <span className="text-overline">{COACH.label}</span>
          <h2 id="coach-h" className="m-0 font-serif text-[2.75rem] leading-[1.05] font-normal">
            {COACH.h2}
          </h2>
          <p className="m-0 max-w-[480px] text-cb-text-soft">{COACH.body}</p>
          <div>
            <Link href="/how-we-grade" prefetch={false} className={MKT_BTN_SECONDARY} data-landing-cta="how_we_grade">
              How We Grade
            </Link>
          </div>
        </div>
        <div className="flex flex-col gap-3.5 border border-cb-border bg-cb-surface p-5" data-testid="landing-coach-card">
          <div className="flex justify-between gap-3">
            <span className="text-overline">{COACH.moment}</span>
            <span className="inline-flex items-center border border-cb-good/45 px-1.5 py-0.5 font-mono text-[0.625rem] leading-[1.4] font-medium tracking-[0.12em] whitespace-nowrap text-cb-good uppercase">
              Verified
            </span>
          </div>
          <p className="m-0 text-base">
            Black&apos;s bishop on f5 had no defender. <span className="font-mono">19.Rxf5</span> wins a piece; you played{" "}
            <span className="font-mono">19.Qd2</span>. Third loose piece you missed this month.
          </p>
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- static SVG icon from /public, decorative */}
            <img src="/board_icons/svg/mistake.svg" alt="" aria-hidden="true" width={22} height={22} className="size-[22px] shrink-0" />
            <span className="text-[0.8125rem]">{COACH_GRADE_LINE}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
