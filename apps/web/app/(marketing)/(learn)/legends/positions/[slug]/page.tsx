// S2 · Legend position detail (phase-08 plan S2, §5.3, `V3TryPosition` / `V3iPhoneTryPosition` / `V3iPadTryPosition`):
// `/legends/positions/<slug>`. Public, indexable, static (tags `positions`, `position:<slug>` through the volume).
// `generateStaticParams` = the practice set + featured (≤ 60); any other active, verified position renders on demand
// from the cached volume (`dynamicParams`), never from Neon per view. A cuid param redirects to the slug (D8-5:
// `catalogRedirect`, 307 off production). No spoilers: the public DTO has no legend move (§11).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { PositionPreview } from "@/components/learn/PositionPreview";
import { youPlayLine } from "@/components/learn/positions-view";
import { sideName, tcLabel } from "@/components/learn/legend-format";
import { Tag } from "@/components/ui/tag";
import { catalogRedirect } from "@/lib/seo/redirect";
import { articlesForPosition } from "@/lib/blog-related";
import { createMetadata, fitTitle, metaDescription, safeJsonLd } from "@/lib/seo";
import { getPositionPage, positionSlugForRef, positionStaticSlugs } from "../../../_lib/catalogue";
import { breadcrumbJsonLd, eventLine, positionJsonLd, shortName, tcClass } from "../../../_lib/catalogue-view";
import { LearnBoardFrame } from "../../../_lib/LearnFrame";

export const revalidate = false;
export const dynamicParams = true;

type Params = { params: Promise<{ slug: string }> };

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return (await positionStaticSlugs()).map((slug) => ({ slug }));
}

/** "Kasparov vs Topalov" (the position's own title when it has one). */
function heading(d: { title: string | null; white: string; black: string }): string {
  return d.title?.trim() || `${shortName(d.white)} vs ${shortName(d.black)}`;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const data = await getPositionPage(slug);
  if (!data) return { title: "Position Not Found", robots: { index: false, follow: false } };
  const d = data.detail;
  // seo-r1: the title fits 60 characters with the suffix (the long form when the names allow), the description 160.
  const year = d.year ? ` (${d.year})` : "";
  const title = fitTitle([`${heading(d)}${year}: Play the Position`, `${heading(d)}${year}`, heading(d)]);
  const description = metaDescription(`${d.blurb ? `${d.blurb} ` : ""}${youPlayLine(d.heroSide)} Play it against the engine.`);
  const og = new URLSearchParams({
    type: "position",
    fen: d.fen,
    orient: d.heroSide,
    title: heading(d),
    subtitle: eventLine(d),
    v: data.v,
  });
  return createMetadata({ title, description, path: `/legends/positions/${d.slug}`, ogImage: `/og?${og.toString()}` });
}

export default async function LegendPositionPage({ params }: Params) {
  const { slug } = await params;
  const data = await getPositionPage(slug);
  if (!data) {
    const to = await positionSlugForRef(slug);
    if (to) catalogRedirect(`/legends/positions/${to}`);
    notFound();
  }
  const d = data.detail;
  const jsonLd = [
    positionJsonLd(d),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Legend Positions", path: "/legends/positions" },
      { name: heading(d), path: `/legends/positions/${d.slug}` },
    ]),
  ];
  const eyebrow = eventLine(d);
  const articles = articlesForPosition(d.slug);
  // The island gets the card fields only (no prefix SANs in the RSC payload: §9.4 HTML budget).
  const card = {
    slug: d.slug,
    white: d.white,
    black: d.black,
    event: d.event,
    year: d.year,
    fen: d.fen,
    sideToMove: d.sideToMove,
    heroSide: d.heroSide,
    themes: d.themes,
    blurb: d.blurb,
    tc: d.tc,
    label: d.label,
    availableFrom: d.availableFrom,
  };

  const info = (
    <>
      <Link
        href="/legends/positions"
        className="inline-flex min-h-11 items-center gap-1 self-start font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase no-underline hover:text-cb-text tabbar:hidden"
        data-testid="position-back"
      >
        <ChevronLeft aria-hidden="true" className="size-3.5" />
        All positions
      </Link>
      {eyebrow ? <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">{eyebrow}</span> : null}
      <h1 className="m-0 font-serif text-[2.5rem]/none font-normal tracking-[-0.01em] tabbar:text-[2rem]" data-testid="position-title">
        {heading(d)}
      </h1>
      <div className="flex flex-wrap gap-1.5" data-testid="position-tags">
        <Tag>{sideName(d.sideToMove)} to move</Tag>
        <Tag>
          {tcLabel(d.tc)} {tcClass(d.tc)}
        </Tag>
        <Tag>vs engine</Tag>
      </div>
      {/* Short screens clamp the description instead of hiding it: at 1440×682 it was gone and the panel held 200 px of
          empty space (staging pass 8-9-11 m6). The panel scrolls if a clamp still does not fit. */}
      <p className="m-0 text-cb-text-soft vh700:line-clamp-3 vh620:line-clamp-2 tabbar:line-clamp-2" data-testid="position-blurb">
        {d.blurb ? `${d.blurb} ` : ""}
        {youPlayLine(d.heroSide)}
      </p>
      {/* seo-r1: the blog article about this game, when there is one (lib/blog-related.ts). */}
      {articles.map((a) => (
        <Link
          key={a.slug}
          href={`/blog/${a.slug}`}
          prefetch={false}
          className="inline-flex min-h-11 items-center self-start text-ui text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current"
          data-testid="position-article"
        >
          Read the story: {a.title}
        </Link>
      ))}
    </>
  );

  return (
    <LearnBoardFrame
      phoneBar={
        <div className="hidden h-12 items-center gap-2 border-b border-cb-border bg-cb-bg px-1 tabbar:flex" data-testid="position-phone-bar">
          <Link href="/legends/positions" aria-label="Back to all positions" className="inline-flex size-11 items-center justify-center text-cb-text">
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <span className="flex-1 text-center font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Legend Position</span>
          <span className="w-11" />
        </div>
      }
    >
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <PositionPreview position={card} hero={data.hero} info={info} />
    </LearnBoardFrame>
  );
}
