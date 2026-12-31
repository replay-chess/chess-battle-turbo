// /learn/openings/drill/<slug> (P8 plan S11): the line drill of any opening whose line has at least 4 plies. Public;
// the drill runs locally and a signed-out completion sends nothing (saving to the review queue lights up for members
// in P8b through LineDrill's `completion` prop). Static: the curated drills (openings with an authored drill line,
// ≤ 20) are prerendered, the rest render on first request from the cached volumes. Only the curated drills are
// indexable; the rest are `noindex, follow` (3,000+ near-identical pages would only dilute the catalogue).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DRILL_MIN_PLIES } from "@repo/contracts/http/learn";
import { MemberDrill as LineDrill } from "@/features/learn/drill/MemberDrill";
import { readCatalog } from "@/components/learn/read-catalog";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { getDrill } from "@/lib/data/catalog/drill";
import { openingRow, openingRows } from "@/lib/data/catalog/volumes";
import { createMetadata } from "@/lib/seo";

export const revalidate = false;
export const dynamicParams = true;

const CURATED_MAX = 20;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  try {
    return (await openingRows())
      .filter((o) => o.drillLine)
      .sort((a, b) => b.popularity - a.popularity || (a.slug < b.slug ? -1 : 1))
      .slice(0, CURATED_MAX)
      .map((o) => ({ slug: o.slug }));
  } catch {
    return [];
  }
}

async function load(slug: string) {
  return readCatalog(async () => {
    const [drill, row] = await Promise.all([getDrill(slug), openingRow(slug)]);
    return drill && row && drill.plies.uci.length >= DRILL_MIN_PLIES ? { drill, curated: row.drillLine !== null } : null;
  });
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await load((await params).slug);
  if (!found) return { title: "Drill Not Found", robots: { index: false, follow: false } };
  const { drill, curated } = found;
  return createMetadata({
    title: `Drill the ${drill.name} (${drill.eco})`,
    description: `Play the ${drill.name} from memory: your moves on the board, the replies by themselves, and the idea behind each move.`,
    path: `/learn/openings/drill/${drill.slug}`,
    ogType: "opening",
    ogTitle: `Drill the ${drill.name}`,
    noIndex: !curated,
    noFollow: false,
  });
}

export default async function OpeningDrillPage({ params }: Props) {
  const found = await load((await params).slug);
  if (!found) notFound();
  const { drill } = found;
  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="openings" />} data-testid="opening-drill-page">
      <LineDrill
        drill={drill}
        surface="drill_page"
        eyebrow={`Openings · ${drill.eco} · Drill`}
        extra={
          <p className="m-0 text-ui text-cb-text-soft">
            New to this line?{" "}
            <Link href={`/openings/${drill.slug}`} className="text-cb-text underline decoration-cb-border-strong underline-offset-4" data-testid="drill-study-link">
              Step through the {drill.name} first
            </Link>
            .
          </p>
        }
      />
    </ViewportStage>
  );
}
