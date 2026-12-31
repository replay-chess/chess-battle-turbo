// S6 · Legend detail (phase-08 plan S6, §5.3, `V3LegendDetail`): `/legends/<slug>`. Public, indexable, static (tags
// `legends`, `legend:<slug>`, `lessons`, `positions` through the volumes). Composed in memory from the legends, lessons
// and positions volumes (0 statements when warm). `generateStaticParams` = every visible legend; a cuid param
// redirects to the slug (D8-5). Visitor-dependent bits are islands: the play CTA, the lesson progress pill (`LRN-1`
// for members only) and the famous-game links. D8-18: a living legend's CTA reads "Play This Position"; no portrait
// without a licence (initials).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LegendHero } from "@/components/learn/LegendHero";
import { LegendLessons, LegendPlayCta, LegendViewed, LessonProgressIsland } from "@/components/learn/LessonProgressIsland";
import { playAsLabel } from "@/components/learn/legend-detail-view";
import { PositionRow } from "@/components/learn/PositionRow";
import { articlesForLegend } from "@/lib/blog-related";
import { shortNameOf } from "@/lib/catalog/legends";
import { catalogRedirect } from "@/lib/seo/redirect";
import { createMetadata, fitTitle, metaDescription, safeJsonLd } from "@/lib/seo";
import { getLegendPage, legendSlugForRef, legendStaticSlugs } from "../../_lib/catalogue";
import { breadcrumbJsonLd, legendJsonLd } from "../../_lib/catalogue-view";
import { LearnScrollFrame } from "../../_lib/LearnFrame";

export const revalidate = false;
export const dynamicParams = true;

type Params = { params: Promise<{ slug: string }> };

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return (await legendStaticSlugs()).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const data = await getLegendPage(slug);
  if (!data) return { title: "Legend Not Found", robots: { index: false, follow: false } };
  const { row, card } = data;
  // seo-r1: "<name>: famous chess games" for the searches the page answers, ≤ 60 characters with the suffix (the years
  // when they fit); the description ≤ 160, the bio or short description plus what the page offers when it is short.
  const short = shortNameOf(row.name);
  const about = row.bio ?? row.shortDescription ?? `${row.name}: famous games and positions.`;
  const offer = card.positionsCount > 0 ? ` Play ${short}'s famous positions against the engine on ReplayChess.` : "";
  const description = metaDescription(about.length < 110 ? `${about.trim()}${offer}` : about);
  return createMetadata({
    title: fitTitle([
      `${row.name}${card.years ? ` (${card.years})` : ""}: Famous Chess Games`,
      `${row.name}: Famous Chess Games`,
      `${row.name}: Chess Legend`,
    ]),
    description,
    path: `/legends/${row.slug}`,
    ogType: "legend",
    ogTitle: row.name,
  });
}

const CARD = "border border-cb-border bg-cb-surface";
const SECTION_H = "m-0 px-4 pt-3.5 pb-1.5 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase";

export default async function LegendPage({ params }: Params) {
  const { slug } = await params;
  const data = await getLegendPage(slug);
  if (!data) {
    const to = await legendSlugForRef(slug);
    if (to) catalogRedirect(`/legends/${to}`);
    notFound();
  }
  const { row, card, lessons, positions } = data;
  const short = shortNameOf(row.name);
  const jsonLd = [
    legendJsonLd({
      slug: row.slug,
      name: row.name,
      description: row.bio ?? row.shortDescription,
      birthYear: row.birthYear,
      deathYear: row.deathYear,
      nationality: row.nationality,
      image: card.portrait?.url256 ?? null,
    }),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Chess Legends", path: "/legends" },
      { name: row.name, path: `/legends/${row.slug}` },
    ]),
  ];
  const playSlug = positions[0]?.position.slug ?? card.playSlug;
  const firstLesson = lessons[0] ?? null;
  // seo-r1: articles about this legend's games (lib/blog-related.ts), linked from the page.
  const articles = articlesForLegend(row.slug);

  return (
    <LearnScrollFrame sub="legends" label={row.name}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <LegendViewed slug={row.slug} lessonsCount={card.lessonsCount} positionsCount={card.positionsCount} living={card.living} />
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-cb-text-soft" data-testid="legend-breadcrumb">
        <Link href="/legends" className="tap-target inline-flex min-h-6 items-center text-cb-text-soft">
          Legends
        </Link>{" "}
        / <span aria-current="page">{row.name}</span>
      </nav>
      <div className="grid grid-cols-2 items-start gap-12 narrow:grid-cols-1 narrow:gap-6">
        <LegendHero
          name={row.name}
          initials={card.initials}
          portrait={card.portrait}
          years={card.years}
          birthPlace={row.birthPlace}
          eraKey={card.eraKey}
          style={card.style}
          bio={row.bio ?? row.shortDescription}
          positionsCount={card.positionsCount}
          lessonsCount={card.lessonsCount}
          themes={row.themes}
          actions={
            playSlug || firstLesson ? (
              <>
                {playSlug ? <LegendPlayCta slug={playSlug} legendSlug={row.slug} label={playAsLabel(short, card.living)} kind="hero" /> : null}
                {firstLesson ? <LessonProgressIsland legendSlug={row.slug} legendShort={short} firstLessonSlug={firstLesson.slug} /> : null}
              </>
            ) : null
          }
        />
        <div className="flex flex-col gap-4">
          {lessons.length > 0 ? (
            <section aria-labelledby="famous-h" className={CARD} data-testid="legend-famous">
              <h2 id="famous-h" className={SECTION_H}>
                Famous games
              </h2>
              <LegendLessons lessons={lessons} />
            </section>
          ) : (
            <section aria-labelledby="famous-h" className={`${CARD} flex flex-col gap-1.5 p-4`} data-testid="legend-lessons-soon">
              <h2 id="famous-h" className="m-0 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">
                Famous games
              </h2>
              <p className="m-0 font-serif text-2xl/[1.15]">Lessons Coming Soon</p>
              <p className="m-0 text-ui text-cb-text-soft">
                Narrated lessons on {short}&apos;s games are being written.{positions.length > 0 ? " The positions below are ready to play." : ""}
              </p>
            </section>
          )}
          {positions.length > 0 ? (
            <section aria-labelledby="play-h" className={CARD} data-testid="legend-positions">
              <h2 id="play-h" className={SECTION_H}>
                Positions to play
              </h2>
              {positions.map((p) => (
                <PositionRow
                  key={p.position.slug}
                  layout="compact"
                  position={p.position}
                  title={p.title}
                  action={<LegendPlayCta slug={p.position.slug} legendSlug={row.slug} label="Play" kind="row" data-testid="legend-row-play" />}
                />
              ))}
            </section>
          ) : null}
          {articles.length > 0 ? (
            <section aria-labelledby="read-h" className={CARD} data-testid="legend-articles">
              <h2 id="read-h" className={SECTION_H}>
                From the blog
              </h2>
              <ul className="m-0 flex list-none flex-col p-0 px-4 pb-2">
                {articles.map((a) => (
                  <li key={a.slug}>
                    <Link
                      href={`/blog/${a.slug}`}
                      prefetch={false}
                      className="inline-flex min-h-11 items-center font-serif text-xl/[1.2] text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current"
                    >
                      {a.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </LearnScrollFrame>
  );
}
