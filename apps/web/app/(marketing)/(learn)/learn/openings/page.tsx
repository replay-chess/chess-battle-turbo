// /learn/openings (P8 plan S11, `V3LearnOpenings`): the openings guide. Part 2 is the Italian Game drill on the board
// (the one-viewport frame); parts 1, 3 and 4 render as sections of the same panel (`#why`, `#principles`,
// `#leave-theory`), reached from "In this guide". Public and static (D8-17): no session read; the drill runs locally
// and a signed-out completion sends nothing.
//
// The prose of parts 1, 3 and 4 is the owner's guide text that the legacy page carried
// (app/legacy/learn/openings/page.tsx, "Chess openings: learn plans, not move lists"), regrouped under the design's
// four part titles (plan §3.1: "reuse their prose for guide parts 1, 3 and 4"); nothing new is written here.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DRILL_MIN_PLIES } from "@repo/contracts/http/learn";
import { GuideCtaLink, GuideToc, type GuidePart } from "@/components/learn/GuideToc";
import { MemberDrill as LineDrill } from "@/features/learn/drill/MemberDrill";
import { readCatalog } from "@/components/learn/read-catalog";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { getDrill } from "@/lib/data/catalog/drill";
import { BASE_URL, createMetadata, safeJsonLd } from "@/lib/seo";

export const revalidate = false;

/** The guide's drill (Part 2): the Italian Game, whose drill line and notes WP-0's enrich step loads. */
const GUIDE_DRILL_SLUG = "italian-game";

const PARTS: readonly GuidePart[] = [
  { n: 1, anchor: "why", label: "Why openings matter less than you think" },
  { n: 2, anchor: "drill", label: "Drill: the Italian Game" },
  { n: 3, anchor: "principles", label: "Three principles: centre, development, king safety" },
  { n: 4, anchor: "leave-theory", label: "When to leave theory" },
];

const TITLE = "Chess Openings: Learn Plans, Not Move Lists";
const DESCRIPTION =
  "Learn how to study chess openings through development, king safety, pawn structures, tactical warnings, and middlegame plans instead of memorizing moves.";

export const metadata: Metadata = createMetadata({ title: TITLE, description: DESCRIPTION, path: "/learn/openings", noFollow: false });

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: TITLE,
  description: DESCRIPTION,
  url: `${BASE_URL}/learn/openings`,
  mainEntityOfPage: `${BASE_URL}/learn/openings`,
  datePublished: "2026-07-14T00:00:00+05:30",
  dateModified: "2026-07-14T00:00:00+05:30",
  author: { "@type": "Person", name: "Rohit Pandit", url: `${BASE_URL}/blog/author/rohit-pandit`, sameAs: ["https://x.com/anaestheticdev"] },
  publisher: { "@id": `${BASE_URL}/#organization` },
};

const H2 = "m-0 font-serif text-[1.625rem] leading-[1.15] font-normal";
const H3 = "m-0 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase";
const P = "m-0 text-body leading-[1.6] text-cb-text-soft";
const LINK = "text-cb-text underline decoration-cb-border-strong underline-offset-4";

function Part({ id, n, title, children }: { id: string; n: number; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-3 flex-col gap-3 border-t border-cb-border pt-4" data-testid={`guide-part-${id}`}>
      <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Part {n}</span>
      <h2 id={`${id}-title`} className={H2}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function GuideParts() {
  return (
    <div className="flex flex-col gap-5">
      <GuideToc parts={PARTS} current={2} guide="openings" />
      <Part id="why" n={1} title={PARTS[0]!.label}>
        <p className={P}>
          An opening is successful when it gives you a playable middlegame you understand. Memorization helps only after you can explain what
          each move develops, protects, attacks, or prepares.
        </p>
        <h3 className={H3}>Connect moves to pawn structures</h3>
        <p className={P}>
          Opening names are labels; pawn structures are plans. An isolated queen’s pawn can provide activity and open files but may become a target
          after pieces are exchanged. A Carlsbad structure suggests minority attacks on one wing and central or kingside play on the other. A locked
          center gives both players time to prepare pawn breaks, so the direction of each chain matters.
        </p>
        <p className={P}>
          When studying a line, record the usual pawn breaks, the best and worst pieces, and which exchange helps each side. Those notes remain useful
          across many move orders. The{" "}
          <GuideCtaLink guide="openings" target="catalogue" href="/blog/morphy-anderssen-kings-gambit-rook-invasion" className={LINK}>
            Morphy–Anderssen King&apos;s Gambit
          </GuideCtaLink>{" "}
          shows how a kingside pawn chain can become either an attacking asset or a tactical target.
        </p>
      </Part>
      <Part id="principles" n={3} title={PARTS[2]!.label}>
        <h3 className={H3}>Start with the position’s needs</h3>
        <p className={P}>
          The opening is a race to make your pieces useful without creating weaknesses that follow you into the middlegame. Central influence gives
          pieces routes, development increases the number of pieces participating in the game, and king safety lets you open the position without
          losing to a forcing attack.
        </p>
        <p className={P}>
          These ideas are more durable than any single move order. When an opponent varies early, ask which principle changed. Did they neglect the
          center, move the same piece twice, delay castling, or offer a pawn to gain time? That question gives you a practical response even when you
          have left your preparation.
        </p>
      </Part>
      <Part id="leave-theory" n={4} title={PARTS[3]!.label}>
        <h3 className={H3}>Build a compact opening file</h3>
        <p className={P}>
          Choose one dependable setup against each major first move. Keep the file small enough to review: a main line, the opponent’s most common
          alternatives, one model game, and a short list of tactical warnings. Add moves only when a real game shows that you need them.
        </p>
        <p className={P}>
          After every game, find the first moment you no longer knew the plan. Do not automatically blame the first move that differed from a
          database. The useful correction may be a development decision, a missed pawn break, or an exchange that changed the structure.
        </p>
        <p className={P}>
          For a practical baseline, read the five opening principles and the moments when they can be broken. Then test the ideas from a playable
          position instead of reciting moves from the starting board.
        </p>
        <p className={P}>
          <GuideCtaLink guide="openings" target="catalogue" href="/openings" className={`${LINK} inline-flex min-h-6 items-center`} data-testid="guide-cta-catalogue">
            Browse the openings catalogue
          </GuideCtaLink>
        </p>
        <p className="m-0 text-xs text-cb-text-soft">
          Written by{" "}
          <Link href="/blog/author/rohit-pandit" className={LINK}>
            Rohit Pandit
          </Link>
        </p>
      </Part>
    </div>
  );
}

export default async function OpeningsGuidePage() {
  const drill = await readCatalog(() => getDrill(GUIDE_DRILL_SLUG));
  if (!drill || drill.plies.uci.length < DRILL_MIN_PLIES) notFound();
  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="guide-openings" />} data-testid="openings-guide">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <span id="drill" className="sr-only" tabIndex={-1}>
        Part 2: Drill the Italian
      </span>
      <LineDrill drill={drill} surface="guide" eyebrow="Guide · Openings · Part 2" title="Drill the Italian" extra={<GuideParts />} />
    </ViewportStage>
  );
}
