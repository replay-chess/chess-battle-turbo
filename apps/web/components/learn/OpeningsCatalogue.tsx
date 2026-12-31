/**
 * The openings catalogue page body (P8 plan S9, `V3OpeningsCatalogue`), shared by `/openings` (all families, the 48
 * most popular mainlines) and `/openings/eco/<letter>` (one family). Server component: it reads the cached opening
 * volumes (no statement once warm, D8-6), builds the first page in browse order and hands it to the
 * `OpeningsSearch` island with the catalogue version. Never reads headers, cookies or searchParams (static page).
 *
 * Frame: `ViewportStage` (marketing top nav + the Learn sub-nav) in lock mode with one `ScrollRegion`, so the document
 * never scrolls on desktop and iPad (plan §12.3 scroll-regions: S9 scrolls its region); on phones the same region
 * scrolls the whole list.

 */
import type { Letter } from "@repo/contracts/http/catalog";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { ECO_CATEGORIES } from "@/lib/catalog/eco";
import { browseOpenings, toOpeningCard } from "@/lib/catalog/openings";
import { getCatalogVersion, openingRows } from "@/lib/data/catalog/volumes";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { OpeningsSearch, type OpeningsPageData } from "./OpeningsSearch";
import { readCatalog } from "./read-catalog";
// The catalogue card's short class names (CatalogueOpeningCard); imported here, not by the client island, which the
// unit tests load under node.
import "./openings-catalogue.css";

/** The attribution the Lichess CC0 data asks for (plan §7.7, §11 "Third-party content"). */
export const LICHESS_ATTRIBUTION = "Opening names and lines from the Lichess chess-openings database (CC0). Opening popularity from the Lichess open database (CC0).";

export type OpeningsCatalogueData = { v: string; first: OpeningsPageData };

/** The first browse page (48 mainlines by popularity) of one family or of all of them, and the catalogue version. */
export async function loadOpeningsCatalogue(family: Letter | null): Promise<OpeningsCatalogueData> {
  return readCatalog(async () => {
    const [rows, v] = await Promise.all([openingRows(family ? [family] : undefined), getCatalogVersion()]);
    const page = browseOpenings(rows, { family: family ?? undefined, version: v });
    if ("stale" in page) throw new Error("unreachable: page 1 has no cursor");
    return { v, first: { items: page.items.map(toOpeningCard), nextCursor: page.nextCursor, total: page.total } };
  });
}

export function OpeningsCatalogue({ family, data }: { family: Letter | null; data: OpeningsCatalogueData }) {
  const category = family ? ECO_CATEGORIES[family.toUpperCase() as keyof typeof ECO_CATEGORIES] : null;
  const path = family ? `/openings/eco/${family}` : "/openings";
  const title = category ? `${family!.toUpperCase()} · ${category.name}` : "Openings, by family";
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: category ? `${category.name} (ECO ${family!.toUpperCase()})` : "Chess openings",
        url: `${BASE_URL}${path}`,
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: data.first.items.length,
          // Position and URL only: the names are on the page, and this list is in the HTML twice (the tag and the RSC
          // payload), against the §9.4 budget of 200 KB.
          itemListElement: data.first.items.map((o, i) => ({ "@type": "ListItem", position: i + 1, url: `${BASE_URL}/openings/${o.slug}` })),
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: BASE_URL },
          { "@type": "ListItem", position: 2, name: "Chess Openings", item: `${BASE_URL}/openings` },
          ...(category ? [{ "@type": "ListItem", position: 3, name: category.name, item: `${BASE_URL}${path}` }] : []),
        ],
      },
    ],
  };
  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="openings" />} data-testid="openings-page">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <div className="grid min-h-0 grid-rows-[minmax(0,1fr)]" data-rc-lock="">
        <ScrollRegion label="Openings" className="px-8 py-7 narrow:px-5 narrow:py-5 vh640:py-3.5 tabbar:px-4 tabbar:py-4">
          <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5">
            <header className="flex flex-col gap-1.5">
              <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Learn · Chess openings</span>
              <h1 className="m-0 font-serif text-[clamp(2rem,4.9vh,3rem)] leading-[1.05] font-normal tracking-[-0.01em]" data-testid="openings-title">
                {title}
              </h1>
              {category ? (
                <p className="m-0 max-w-[60ch] text-cb-text-soft">
                  {category.name}: {category.description}.
                </p>
              ) : null}
            </header>
            <OpeningsSearch v={data.v} family={family} initial={data.first} />
            <p className="m-0 border-t border-cb-border pt-3 text-xs text-cb-text-soft" data-testid="lichess-attribution">
              {LICHESS_ATTRIBUTION}
            </p>
          </div>
        </ScrollRegion>
      </div>
    </ViewportStage>
  );
}
