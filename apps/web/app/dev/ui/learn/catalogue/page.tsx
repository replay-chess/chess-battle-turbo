import type { Metadata } from "next";
import Link from "next/link";
import { getPositionsPage } from "@/app/(marketing)/(learn)/_lib/catalogue";
import { LearnBoardFrame } from "@/app/(marketing)/(learn)/_lib/LearnFrame";
import LegendPositionsLoading from "@/app/(marketing)/(learn)/legends/positions/(catalogue)/loading";
import { GalleryFrame } from "../../_components/Specimen";
import { CATALOGUE_DEMO_STATES, stressPositions, upcomingPositions, type CatalogueDemoState } from "../learn-demo";
import { PositionsBrowser } from "@/components/learn/PositionsBrowser";
import { CatalogueErrorDemo } from "./CatalogueErrorDemo";

export const metadata: Metadata = { title: "Legend Positions Demo", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";


type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * `/dev/ui/learn/catalogue` (phase-08 plan §12.3 demo routes, S1 `V3TryCatalogue`): the states of the legend positions
 * catalogue a real visit cannot hold on demand, drawn by the real page parts over the real practice set (the cached
 * positions volume read from Postgres, the rows `seed-content` and B11 wrote). Fails closed outside dev/test
 * (app/dev/layout.tsx). Params:
 *   state=default   the page's own island over the practice set (the reference for the others)
 *         loading   the route's loading.tsx (a client navigation before the RSC payload)
 *         error     the route's error.tsx (the volume failed and no cached copy exists)
 *         empty     the island with an empty practice set
 *         upcoming  the second position's `availableFrom` two minutes ahead of the render: hidden, then shown
 *   stress=1        20-character player names and the longest titles (80 characters) on every row
 */
export default async function CatalogueDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const raw = one(p.state);
  const stress = one(p.stress) === "1";
  if (!raw && !stress) return <StateIndex />;
  const state: CatalogueDemoState = (CATALOGUE_DEMO_STATES as readonly string[]).includes(raw ?? "") ? (raw as CatalogueDemoState) : "default";
  if (state === "loading") return <LegendPositionsLoading />;
  if (state === "error") return <CatalogueErrorDemo />;
  const page = await getPositionsPage();
  const now = Date.now();
  const base = state === "empty" ? { items: [], titles: {} } : state === "upcoming" ? upcomingPositions(page, now) : page;
  const { items, titles } = stress ? stressPositions(base) : base;
  return (
    <LearnBoardFrame signedInCta="home">
      <div data-testid="learn-demo" data-demo-state={state} style={{ display: "contents" }}>
        <PositionsBrowser key={`${state}-${stress}`} items={items} titles={titles} renderedAt={now} />
      </div>
    </LearnBoardFrame>
  );
}

function StateIndex() {
  return (
    <GalleryFrame title="Legend Positions Demo">
      <p className="mb-4 text-body text-cb-text-soft">/legends/positions (phase-08 plan S1) in each state, over the real practice set.</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1" data-testid="learn-catalogue-demo-index">
        {CATALOGUE_DEMO_STATES.map((s) => (
          <li key={s}>
            <Link className="font-mono text-label underline" href={`/dev/ui/learn/catalogue?state=${s}`} prefetch={false}>
              {s}
            </Link>
          </li>
        ))}
        <li>
          <Link className="font-mono text-label underline" href="/dev/ui/learn/catalogue?stress=1" prefetch={false}>
            stress=1
          </Link>
        </li>
      </ul>
    </GalleryFrame>
  );
}
