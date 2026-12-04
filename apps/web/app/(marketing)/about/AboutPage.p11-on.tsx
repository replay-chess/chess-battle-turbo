// `/about` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S5; board V3About). A variant point: compiled in place of
// ./AboutPage.p11-off.tsx by config/build/p11.mjs. Static server page, no client code but the telemetry island.
//
// Desktop, iPad landscape and 1440×900 up to 150 % zoom (≥ 900 px wide): one viewport (`data-rc-lock`), two columns
// (the pitch | "What we believe" and the team card), the compact footer; below 700 px of height the founding story,
// the team card and the footer hide (the board's `.tall`). iPad portrait and phones: one column that scrolls, the full
// footer at the end. The founding story and the team member are owner-authored (OwnerContent, R0.11). JSON-LD:
// AboutPage about the root's Organization, whose founder Person is already in the root graph.
import Link from "next/link";
import { MarketingFooter } from "@/components/marketing/Footer";
import { OwnerContent, ownerContentOf } from "@/components/marketing/OwnerContent";
import { PageTelemetry } from "@/components/marketing/PageTelemetry";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY, MKT_LABEL } from "@/components/marketing/styles";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { cn } from "@/lib/utils";

const ABOUT_PRINCIPLES = [
  { title: "The board is sacred", body: "The board and both clocks fit on one screen at every size. Nothing covers them." },
  { title: "One decision per screen", body: "Each screen has one primary action. Everything else is quieter." },
  { title: "Explain, don't flatter", body: "A few honest labels, each with a plain reason. Celebration is for real milestones." },
  { title: "Verified, then spoken", body: "Every coach sentence is checked against the board before you read or hear it." },
] as const;

const aboutJsonLd = {
  "@context": "https://schema.org",
  "@type": "AboutPage",
  "@id": `${BASE_URL}/about#page`,
  url: `${BASE_URL}/about`,
  name: "About ReplayChess",
  about: { "@id": `${BASE_URL}/#organization` },
  publisher: { "@id": `${BASE_URL}/#organization` },
};

/** `.tall` of the boards: hidden below 700 px of height, on the wide (one-viewport) layout only. */
const TALL = "min-[900px]:vh700:hidden";

export function AboutPage() {
  return (
    <main data-rc-lock="" data-rc-own-footer="" data-testid="about-v3" className="flex min-h-0 flex-1 flex-col">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(aboutJsonLd) }} />
      <PageTelemetry view={{ name: "about_viewed", props: {} }} cta="about_cta_clicked" />
      <div className="min-h-0 flex-1 overflow-y-auto min-[900px]:flex min-[900px]:flex-col min-[900px]:justify-center min-[900px]:overflow-hidden">
        <div className="mx-auto grid w-full max-w-[1180px] gap-10 px-8 py-6 max-sm:px-4 min-[900px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] min-[900px]:items-center min-[900px]:gap-14">
          <div className="flex flex-col gap-5">
            <span className="flex items-center gap-3.5 font-mono text-label font-medium uppercase tracking-[0.4em] text-cb-text-soft before:h-px before:w-12 before:bg-cb-border-strong after:h-px after:w-12 after:bg-cb-border-strong">
              About ReplayChess
            </span>
            <h1 className="m-0 font-serif text-[clamp(2.75rem,calc(3vw+2vh),4.25rem)] leading-[0.98] font-normal tracking-[-0.02em] max-sm:text-[2.5rem]">
              Your own games are the best teacher. <span className="text-cb-text-soft">We help you learn from them.</span>
            </h1>
            <p className="m-0 max-w-[540px] text-base text-cb-text-secondary">
              ReplayChess is a chess coach for players who want to stop losing the same way twice. It analyses your
              Chess.com games, finds the mistakes you keep making, explains them in plain words and turns them into
              puzzles you practise until they stick.
            </p>
            <OwnerContent slot="founding-story" className={cn("max-w-[540px]", TALL)} />
            <div className="flex flex-wrap gap-2.5">
              <Link href="/#how" className={MKT_BTN_PRIMARY} data-mkt-cta="how_coaching">
                How Coaching Works
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </Link>
              <Link href="/contact" className={MKT_BTN_SECONDARY} data-mkt-cta="contact">
                Contact Us
              </Link>
            </div>
          </div>
          <section aria-labelledby="about-principles" className="flex flex-col gap-3">
            <h2 id="about-principles" className={cn(MKT_LABEL, "m-0")}>
              What we believe
            </h2>
            <div className="grid grid-cols-2 gap-px border border-cb-border bg-cb-border max-sm:grid-cols-1" data-testid="about-principles">
              {ABOUT_PRINCIPLES.map((p) => (
                <div key={p.title} className="flex flex-col gap-1.5 bg-cb-bg p-[18px] vh700:p-3">
                  <h3 className="m-0 text-[0.9375rem] font-medium">{p.title}</h3>
                  <p className="m-0 text-ui text-cb-text-secondary">{p.body}</p>
                </div>
              ))}
            </div>
            {/* fix-r3 (staging 2026-12-04 item 11): the framed card only while the owner's team line exists; without it the
                card held a lone link and looked empty, so the link stands as a plain line under the principles. */}
            <div
              className={cn(ownerContentOf("team-member") ? "flex items-center gap-3.5 border border-cb-border bg-cb-surface px-4 py-3.5" : "flex", TALL)}
              data-testid="about-press"
            >
              <OwnerContent slot="team-member" className="flex-auto" />
              <Link
                href="/contact?topic=other"
                className="inline-flex min-h-11 items-center text-ui text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current"
                data-mkt-cta="press"
              >
                Press &amp; partnerships
              </Link>
            </div>
          </section>
        </div>
        <MarketingFooter className="min-[900px]:hidden" />
      </div>
      <MarketingFooter variant="compact" className="max-[899px]:hidden" />
    </main>
  );
}
