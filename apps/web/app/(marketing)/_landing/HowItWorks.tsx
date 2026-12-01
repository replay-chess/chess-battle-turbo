// "How it works" (phase-11 plan S1 `#how`; boards V3Landing `.steps`, V3iPadLanding 2×2 grid). Server HTML. Four
// steps: four columns from 1100 px, 2×2 below (the iPad portrait board's short texts under 900 px), one column on phones (below
// the first screen). `#how` is deep-linkable (the top nav's "Coaching" and "How It Works").
import Link from "next/link";
import { STEPS } from "./content";

export function HowItWorks() {
  return (
    <section
      id="how"
      aria-labelledby="how-h"
      className="mx-auto box-border flex w-full max-w-[1280px] scroll-mt-16 flex-col gap-7 px-4 py-12 sm:px-12 min-[56.25rem]:px-8 min-[56.25rem]:py-18"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h2 id="how-h" className="m-0 font-serif text-[2rem] leading-none font-normal sm:text-[2.75rem]">
          How it works
        </h2>
        <Link href="/how-we-grade" prefetch={false} className="text-overline inline-flex min-h-11 items-center no-underline" data-landing-cta="how_we_grade">
          How we grade moves
        </Link>
      </div>
      <ol className="m-0 grid list-none grid-cols-1 gap-px border border-cb-border bg-cb-border p-0 sm:grid-cols-2 min-[68.75rem]:grid-cols-4">
        {STEPS.map((step) => (
          <li key={step.n} className="flex flex-col gap-2 bg-cb-bg p-[18px] min-[56.25rem]:p-6">
            <span className="font-mono text-xs text-cb-text-soft" aria-hidden="true">
              {step.n}
            </span>
            <h3 className="m-0 text-[0.9375rem] font-medium min-[56.25rem]:text-base">{step.title}</h3>
            <p className="m-0 text-cb-text-soft">
              <span className="sm:max-[56.25rem]:hidden">{step.body}</span>
              <span className="hidden sm:max-[56.25rem]:inline">{step.bodyShort}</span>
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}
