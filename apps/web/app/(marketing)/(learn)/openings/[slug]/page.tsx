// /openings/<slug> (P8 plan S10, `V3OpeningDetail`): one opening's teaching line on a read-only board, stepped by
// the visitor — the idea of each move, the line as buttons, "Legends who played it", Play This Opening (members) and
// Drill the Line. Static (D8-17): the 300 most popular mainlines are prerendered, the rest render on first request
// from the cached volumes (`dynamicParams`); regenerated only through the tags `openings`, `opening:<slug>`.
// No chess.js on this page (§9.5): every FEN comes precomputed from `getOpeningDetail()`. A cuid param (the old
// `/openings/<referenceId>` URLs) redirects to the slug: 307 off production, 308 in production (D8-5, WP-5's
// `catalogRedirect`).
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { BOOK_MOVE_IDEA, DRILL_MIN_PLIES, STANDARD_START_FEN } from "@repo/chess-training/opening/line";
import { readCatalog } from "@/components/learn/read-catalog";
import { OpeningStepper, type StepperLegend } from "@/components/learn/OpeningStepper";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { ecoCategory } from "@/lib/catalog/eco";
import { initialsOf } from "@/lib/catalog/legends";
import { browseOrder } from "@/lib/catalog/openings";
import { heroLegendOf, isPublicPosition } from "@/lib/catalog/positions";
import { isCuid } from "@/lib/catalog/slug";
import { getOpeningDetail } from "@/lib/data/catalog/drill";
import { openingRow, openingRows, positionsVolume } from "@/lib/data/catalog/volumes";
import { BASE_URL, DESCRIPTION_MAX, createMetadata, fitTitle, metaDescription, safeJsonLd } from "@/lib/seo";
import { catalogRedirect } from "@/lib/seo/redirect";

export const revalidate = false;
export const dynamicParams = true;

/** §9.3: the top 300 openings by popularity are built ahead; the rest on demand. */
const PRERENDERED_OPENINGS = 300;

/** The family as the board's sub-line says it ("C50 · Open game · …"). */
const FAMILY_LABEL = { A: "Flank opening", B: "Semi-open game", C: "Open game", D: "Closed game", E: "Indian defence" } as const;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  try {
    return browseOrder(await openingRows())
      .slice(0, PRERENDERED_OPENINGS)
      .map((o) => ({ slug: o.slug }));
  } catch {
    // A build without the catalogue database (CI's verify job) prerenders none; they render on first request.
    return [];
  }
}

/** The authored explanation (R2, B4) as plain paragraphs; parsed before use (plan §11 "Content integrity"). */
const Explanation = z.object({ segments: z.array(z.object({ narration: z.string().max(4000).optional() }).loose()).max(400) }).loose();

async function explanationProse(url: string | null, slug: string): Promise<string[]> {
  if (!url) return [];
  try {
    const res = await fetch(url, { cache: "force-cache", next: { tags: ["openings", `opening:${slug}`] } });
    if (!res.ok) return [];
    const parsed = Explanation.safeParse(await res.json());
    if (!parsed.success) return [];
    return parsed.data.segments.map((s) => (s.narration ?? "").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** "Learn the <name> (<eco>): <line>." plus what the page offers, while it fits DESCRIPTION_MAX (seo-r1). */
function openingDescription(name: string, eco: string, line: string): string {
  const head = `Learn the ${name} (${eco})${line ? `: ${line}` : ""}.`;
  for (const tail of [" Step through the moves with the idea behind each one, then drill the line from memory.", " Step through the moves and drill the line."]) {
    if (head.length + tail.length <= DESCRIPTION_MAX) return head + tail;
  }
  return metaDescription(head);
}

async function cuidTarget(ref: string): Promise<string | null> {
  const rows = await openingRows();
  return rows.find((o) => o.ref === ref)?.slug ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const detail = isCuid(slug) ? null : await readCatalog(() => getOpeningDetail(slug));
  if (!detail) return { title: "Opening Not Found", robots: { index: false, follow: false } };
  const row = await openingRow(slug);
  const line = row?.line ?? "";
  return createMetadata({
    // seo-r1: ≤ 60 characters with the suffix (the long form when the name allows), the description ≤ 160 (a long line
    // drops the closing sentence rather than being cut mid-move).
    title: fitTitle([`${detail.name} (${detail.eco}): Moves and Ideas`, `${detail.name} (${detail.eco})`, detail.name]),
    description: openingDescription(detail.name, detail.eco, line),
    path: `/openings/${detail.slug}`,
    ogType: "opening",
    ogTitle: detail.name,
    noFollow: false,
  });
}

export default async function OpeningDetailPage({ params }: Props) {
  const { slug } = await params;
  if (isCuid(slug)) {
    const target = await readCatalog(() => cuidTarget(slug));
    if (target) catalogRedirect(`/openings/${target}`);
    notFound();
  }
  const data = await readCatalog(async () => {
    const [detail, row, positions] = await Promise.all([getOpeningDetail(slug), openingRow(slug), positionsVolume()]);
    return { detail, row, positions: positions.data };
  });
  const { detail, row } = data;
  if (!detail || !row) notFound();

  const family = ecoCategory(detail.eco);
  const intro = family ? `${family.name}: ${family.description}.` : "";
  const hasNotes = detail.ideas.some((i) => i !== null && i !== BOOK_MOVE_IDEA);
  const legends: StepperLegend[] = data.positions
    .filter((p) => p.ecoCode === detail.eco && isPublicPosition(p) && heroLegendOf(p))
    .slice(0, 3)
    .map((p) => {
      const hero = heroLegendOf(p)!;
      const players = `${p.white.split(/\s+/).at(-1)} vs ${p.black.split(/\s+/).at(-1)}`;
      return { href: `/legends/${hero.slug}`, label: p.year ? `${players}, ${p.year}` : players, initials: initialsOf(hero.name) };
    });
  const prose = await explanationProse(detail.explanationUrl, detail.slug);
  const pageUrl = `${BASE_URL}/openings/${detail.slug}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "LearningResource",
        name: detail.name,
        url: pageUrl,
        learningResourceType: "Chess opening",
        educationalLevel: "Beginner to intermediate",
        teaches: `The ${detail.name} (ECO ${detail.eco}): ${row.line}`,
        isAccessibleForFree: true,
        ...(prose.length ? { description: prose[0] } : {}),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: BASE_URL },
          { "@type": "ListItem", position: 2, name: "Chess Openings", item: `${BASE_URL}/openings` },
          ...(family ? [{ "@type": "ListItem", position: 3, name: family.name, item: `${BASE_URL}/openings/eco/${family.letter.toLowerCase()}` }] : []),
          { "@type": "ListItem", position: family ? 4 : 3, name: detail.name, item: pageUrl },
        ],
      },
    ],
  };

  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="openings" />} data-testid="opening-page">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <OpeningStepper
        slug={detail.slug}
        name={detail.name}
        eco={detail.eco}
        familyLabel={family ? FAMILY_LABEL[family.letter] : "Opening"}
        line={row.line}
        startFen={STANDARD_START_FEN}
        plies={detail.plies}
        ideas={detail.ideas}
        intro={intro}
        hasNotes={hasNotes}
        legends={legends}
        playHref={`/play?opening=${encodeURIComponent(row.ref)}`}
        drillHref={detail.plies.uci.length >= DRILL_MIN_PLIES ? `/learn/openings/drill/${detail.slug}` : null}
        prose={prose}
      />
    </ViewportStage>
  );
}
