import { notFound } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { plural } from "@/components/learn/legend-format";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { Navbar } from "@/app/components/Navbar";
import { Footer } from "@/app/components/Footer";
import { ChromeBox, MarketingOnly } from "@/components/shell/chrome-context";

import { OpeningBoardPreview } from "./OpeningBoardPreview";

const ecoCategories: Record<string, { name: string; description: string }> = {
  A: { name: "Flank Openings", description: "characterized by moves like 1.c4, 1.Nf3, or 1.f4, aiming to control the center indirectly" },
  B: { name: "Semi-Open Games", description: "where Black responds to 1.e4 with something other than 1...e5, including the Sicilian Defense, Caro-Kann, and Pirc" },
  C: { name: "Open Games & French Defense", description: "beginning with 1.e4 e5 or 1.e4 e6, including the Italian Game, Ruy Lopez, and French Defense" },
  D: { name: "Closed & Semi-Closed Games", description: "arising from 1.d4 d5, including the Queen's Gambit, Slav Defense, and related systems" },
  E: { name: "Indian Defences", description: "where Black responds to 1.d4 with 1...Nf6, including the Nimzo-Indian, Queen's Indian, and King's Indian" },
};

interface Props {
  params: Promise<{ referenceId: string }>;
}

export default async function OpeningDetailPage({ params }: Props) {
  const { referenceId } = await params;

  // The global omit (packages/db/src/client.ts, phase-08 D8-7) hides `explanation`; this legacy page renders its
  // narration, so it asks for the column explicitly until the page is retired (§13.4).
  const opening = await prisma.opening.findUnique({
    where: { referenceId },
    omit: { explanation: false },
  });

  if (!opening || !opening.isActive) {
    notFound();
  }

  const ecoLetter = opening.eco.charAt(0);
  const ecoCategory = ecoCategories[ecoLetter];
  const fullMoveCount = Math.ceil(opening.moveCount / 2);

  // The explanation JSON drives the narrated analysis view; its narration text
  // is the richest content we have for the opening, so surface it as prose.
  const narration = extractNarration(opening.explanation);

  const pageUrl = `${BASE_URL}/openings/${referenceId}`;
  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: BASE_URL },
      { "@type": "ListItem", position: 2, name: "Chess Openings", item: `${BASE_URL}/openings` },
      ...(ecoCategory
        ? [{ "@type": "ListItem", position: 3, name: `${ecoCategory.name} (ECO ${ecoLetter})`, item: `${BASE_URL}/openings?eco=${ecoLetter}` }]
        : []),
      { "@type": "ListItem", position: ecoCategory ? 4 : 3, name: opening.name, item: pageUrl },
    ],
  };
  const pageJsonLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": pageUrl,
    url: pageUrl,
    name: `${opening.name} (${opening.eco})`,
    description: `The ${opening.name} is a chess opening classified under ECO code ${opening.eco}, reached after ${opening.pgn}.`,
    isPartOf: { "@type": "WebSite", "@id": `${BASE_URL}/#website`, url: BASE_URL, name: "ReplayChess" },
    about: {
      "@type": "Thing",
      name: opening.name,
      identifier: opening.eco,
      description: `ECO ${opening.eco}: ${opening.pgn}`,
    },
    primaryImageOfPage: {
      "@type": "ImageObject",
      url: `${BASE_URL}/og?title=${encodeURIComponent(opening.name)}&subtitle=${encodeURIComponent(opening.eco)}&type=opening`,
      width: 1200,
      height: 630,
    },
  };

  return (
    <div className="min-h-screen bg-cb-bg text-cb-text">
      <MarketingOnly>
        <Navbar />
      </MarketingOnly>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(pageJsonLd) }}
      />

      {/* Grid background */}
      <div
        className="fixed inset-0 opacity-[0.015] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(90deg, var(--cb-grid-line) 1px, transparent 1px), linear-gradient(var(--cb-grid-line) 1px, transparent 1px)`,
          backgroundSize: "60px 60px",
        }}
      />

      <ChromeBox className="relative max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-28 sm:pb-16" marketing="pt-28 sm:pt-36" shell="pt-8 sm:pt-10">
        {/* Back link */}
        <Link
          href="/openings"
          style={{ fontFamily: "'Geist', sans-serif" }}
          className="inline-flex items-center gap-2 text-xs text-cb-text-muted hover:text-cb-text-secondary transition-colors uppercase tracking-widest mb-8"
        >
          ← All Openings
        </Link>

        <div className="lg:grid lg:grid-cols-[1fr_auto] lg:gap-12">
          {/* Left column — text content */}
          <div>
            {/* Header */}
            <div className="mb-8 lg:mb-12 text-center lg:text-left">
              <div className="flex items-center justify-center lg:justify-start gap-3 mb-4">
                <span
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-xs px-2 py-1 border border-cb-border text-cb-text-secondary font-medium"
                >
                  {opening.eco}
                </span>
                <span
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-[10px] text-cb-text-faint uppercase tracking-wider"
                >
                  {plural(opening.moveCount, "ply", "plies")} · {opening.sideToMove} to move
                </span>
              </div>
              <h1
                style={{ fontFamily: "'Instrument Serif', serif" }}
                className="text-4xl sm:text-5xl text-cb-text mb-4"
              >
                {opening.name}
              </h1>

              {/* Definition block — optimized for AI extraction */}
              <p
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-sm text-cb-text-muted leading-relaxed max-w-2xl mx-auto lg:mx-0"
              >
                The {opening.name} is a chess opening classified under ECO code {opening.eco}
                {ecoCategory && <> in the {ecoCategory.name} family, {ecoCategory.description}</>}.
                {" "}It is reached after {fullMoveCount} move{fullMoveCount !== 1 ? "s" : ""}: {opening.pgn}.
                {" "}The resulting position leaves {opening.sideToMove} to move.
              </p>
            </div>

            {/* Mobile: board + play button only */}
            <div className="lg:hidden flex flex-col items-center">
              <OpeningBoardPreview fen={opening.fen} pgn={opening.pgn} />
              <div className="fixed bottom-[var(--rc-fixed-bottom,0px)] left-[var(--rc-nav-w,0px)] right-0 z-50 p-3 pb-[max(0.75rem,var(--rc-fixed-pad-bottom,0px))] bg-cb-backdrop backdrop-blur-sm border-t border-cb-border sm:static sm:bg-transparent sm:p-0 sm:border-0 sm:backdrop-blur-none sm:mt-8 sm:mb-4">
                <Link
                  href={`/play?opening=${opening.referenceId}`}
                  className="group relative overflow-hidden px-8 py-3 bg-cb-accent text-cb-accent-fg transition-all duration-300 block text-center"
                  style={{ fontFamily: "'Geist', sans-serif" }}
                >
                  <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
                  <span className="relative text-sm font-medium text-cb-accent-fg group-hover:text-cb-text transition-colors duration-300">
                    Play from this position
                  </span>
                </Link>
              </div>
            </div>

            {/* Narrated ideas — shown on every viewport when we have them */}
            {narration.length > 0 && (
              <section className="mb-12 mt-10 lg:mt-0">
                <h2
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-xs font-medium uppercase tracking-[0.2em] text-cb-text-secondary mb-4"
                >
                  Ideas in this opening
                </h2>
                <div className="space-y-4 max-w-2xl">
                  {narration.map((paragraph, i) => (
                    <p
                      key={i}
                      style={{ fontFamily: "'Geist', sans-serif" }}
                      className="text-sm text-cb-text-secondary leading-relaxed"
                    >
                      {paragraph}
                    </p>
                  ))}
                </div>
              </section>
            )}

            {/* Desktop: full details */}
            <div className="hidden lg:block">
              <div className="h-px w-full bg-cb-hover mb-12" />

              {/* Moves */}
              <section className="mb-12">
                <h2
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-xs font-medium uppercase tracking-[0.2em] text-cb-text-secondary mb-4"
                >
                  Moves
                </h2>
                <div className="border border-cb-border p-6 bg-cb-hover">
                  <p
                    style={{ fontFamily: "'Geist', sans-serif" }}
                    className="text-lg text-cb-text-secondary font-mono tracking-wide"
                  >
                    {opening.pgn}
                  </p>
                </div>
              </section>

              {/* FEN */}
              <section className="mb-12">
                <h2
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-xs font-medium uppercase tracking-[0.2em] text-cb-text-secondary mb-4"
                >
                  Resulting Position (FEN)
                </h2>
                <div className="border border-cb-border p-4 bg-cb-hover">
                  <code
                    className="text-xs text-cb-text-muted break-all"
                    style={{ fontFamily: "'Geist Mono', monospace" }}
                  >
                    {opening.fen}
                  </code>
                </div>
              </section>

              {/* Play CTA */}
              <div className="flex gap-4">
                <Link
                  href={`/play?opening=${opening.referenceId}`}
                  className="group relative overflow-hidden px-8 py-3 bg-cb-accent text-cb-accent-fg transition-all duration-300"
                  style={{ fontFamily: "'Geist', sans-serif" }}
                >
                  <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
                  <span className="relative text-sm font-medium text-cb-accent-fg group-hover:text-cb-text transition-colors duration-300">
                    Play from this position
                  </span>
                </Link>
              </div>
            </div>
          </div>

          {/* Right column — sticky board (desktop only) */}
          <div className="hidden lg:block lg:sticky lg:top-36 lg:self-start">
            <OpeningBoardPreview fen={opening.fen} />
          </div>
        </div>

        {/* Explore More — internal linking */}
        <div className="mt-16 pt-12 border-t border-cb-hover">
          <h2
            style={{ fontFamily: "'Geist', sans-serif" }}
            className="text-xs font-medium uppercase tracking-[0.2em] text-cb-text-secondary mb-6"
          >
            Explore More
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-cb-hover">
            {ecoCategory && (
              <Link
                href={`/openings?eco=${ecoLetter}`}
                className="group bg-cb-bg p-5 hover:bg-cb-hover transition-colors"
              >
                <p
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-sm text-cb-text group-hover:text-cb-text-secondary transition-colors"
                >
                  {ecoCategory.name} ({ecoLetter})
                </p>
                <p
                  style={{ fontFamily: "'Geist', sans-serif" }}
                  className="text-[11px] text-cb-text-faint mt-1"
                >
                  Browse all ECO {ecoLetter} openings
                </p>
              </Link>
            )}
            <Link
              href="/openings"
              className="group bg-cb-bg p-5 hover:bg-cb-hover transition-colors"
            >
              <p
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-sm text-cb-text group-hover:text-cb-text-secondary transition-colors"
              >
                All Chess Openings
              </p>
              <p
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-[11px] text-cb-text-faint mt-1"
              >
                Browse 3,600+ openings by ECO code
              </p>
            </Link>
            <Link
              href="/legends"
              className="group bg-cb-bg p-5 hover:bg-cb-hover transition-colors"
            >
              <p
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-sm text-cb-text group-hover:text-cb-text-secondary transition-colors"
              >
                Chess Legends
              </p>
              <p
                style={{ fontFamily: "'Geist', sans-serif" }}
                className="text-[11px] text-cb-text-faint mt-1"
              >
                Discover the greatest chess players in history
              </p>
            </Link>
          </div>
        </div>
      </ChromeBox>

      <MarketingOnly>
        <Footer />
      </MarketingOnly>
    </div>
  );
}

/**
 * Pulls the narration paragraphs out of an Opening.explanation JSON blob
 * (shape: { segments: [{ narration: string, ... }] }). Tolerates any other
 * shape by returning nothing, so a malformed row never breaks the page.
 */
function extractNarration(explanation: unknown): string[] {
  if (!explanation || typeof explanation !== "object") return [];
  const segments = (explanation as { segments?: unknown }).segments;
  if (!Array.isArray(segments)) return [];
  return segments
    .map((segment) =>
      segment && typeof segment === "object"
        ? String((segment as { narration?: unknown }).narration ?? "").trim()
        : "",
    )
    .filter((text) => text.length > 0);
}
