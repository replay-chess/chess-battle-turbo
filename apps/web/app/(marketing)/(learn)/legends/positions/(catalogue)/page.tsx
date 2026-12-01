// S1 · Legend positions catalogue (phase-08 plan S1, §5.3, `V3TryCatalogue`): `/legends/positions`. Public, indexable,
// static. Data: the practice set from the cached positions volume (0 statements when warm; tag `positions`), handed to
// the `PositionsBrowser` island, which does selection, filter, availability and the offline banner with no request.
// No `revalidate` seconds (D8-17): the page changes only through `revalidateTag` from admin writes and INT-R.
import type { Metadata } from "next";
import { PositionsBrowser } from "@/components/learn/PositionsBrowser";
import { createMetadata, safeJsonLd } from "@/lib/seo";
import { getPositionsPage } from "../../../_lib/catalogue";
import { breadcrumbJsonLd, collectionJsonLd } from "../../../_lib/catalogue-view";
import { LearnBoardFrame } from "../../../_lib/LearnFrame";

export const revalidate = false;
export const dynamicParams = true;

const TITLE = "Legend Positions: Play Famous Chess Positions";
const DESCRIPTION =
  "Play the critical moments of famous games against the engine: Kasparov's rook sacrifice, Fischer's Game of the Century, the Immortal Game and more. Every game is reviewed by the coach.";

export const metadata: Metadata = createMetadata({ title: TITLE, description: DESCRIPTION, path: "/legends/positions", ogType: "legend", ogTitle: "Legend Positions" });

export default async function LegendPositionsPage() {
  const { items, titles } = await getPositionsPage();
  const jsonLd = [
    collectionJsonLd({
      name: "Legend Positions",
      description: DESCRIPTION,
      path: "/legends/positions",
      items: items.map((p) => ({ name: titles[p.slug] ?? `${p.white} vs ${p.black}`, path: `/legends/positions/${p.slug}` })),
    }),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Legends", path: "/legends" },
      { name: "Legend Positions", path: "/legends/positions" },
    ]),
  ];
  return (
    <LearnBoardFrame signedInCta="home">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <PositionsBrowser items={items} titles={titles} renderedAt={Date.now()} />
    </LearnBoardFrame>
  );
}
