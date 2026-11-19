// S5 · Legends catalogue (phase-08 plan S5, §5.3, `V3LegendsCatalogue` / `V3LegendsEmpty`): `/legends`. Public,
// indexable, static (tag `legends`). The visible legends (D8-15) come from the cached legends volume and are all in the
// HTML (≤ 60 cards); the `LegendsBrowser` island searches and filters them in memory (`?q=&era=`, no request).
import type { Metadata } from "next";
import Link from "next/link";
import { LegendsBrowser } from "@/components/learn/LegendsBrowser";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { createMetadata, safeJsonLd } from "@/lib/seo";
import { getLegendsPage } from "../../_lib/catalogue";
import { breadcrumbJsonLd, collectionJsonLd } from "../../_lib/catalogue-view";
import { LearnScrollFrame } from "../../_lib/LearnFrame";

export const revalidate = false;
export const dynamicParams = true;

const DESCRIPTION =
  "Play through the games that shaped chess. Meet the legends, from the Romantic attackers to the modern world champions, and play their most famous positions against the engine.";

export const metadata: Metadata = createMetadata({
  title: "Chess Legends: Play Through the Games That Shaped Chess",
  description: DESCRIPTION,
  path: "/legends",
  ogType: "legend",
  ogTitle: "Chess Legends",
});

export default async function LegendsPage() {
  const { cards, minPositions } = await getLegendsPage();
  const jsonLd = [
    collectionJsonLd({
      name: "Chess Legends",
      description: DESCRIPTION,
      path: "/legends",
      items: cards.map((c) => ({ name: c.name, path: `/legends/${c.slug}` })),
    }),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Chess Legends", path: "/legends" },
    ]),
  ];
  return (
    <LearnScrollFrame sub="legends" label="Legends">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <header className="flex flex-col gap-1.5">
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Learn · Chess legends</span>
        <h1 className="m-0 font-serif text-title font-normal">Play through the games that shaped chess</h1>
      </header>
      {cards.length > 0 ? (
        <LegendsBrowser cards={cards} minPositions={minPositions} />
      ) : (
        <EmptyState
          title="No Legends Yet"
          body="The legends are being prepared. The legend positions are ready to play."
          primary={
            <Button asChild>
              <Link href="/legends/positions">Legend Positions</Link>
            </Button>
          }
          data-testid="legends-none"
        />
      )}
    </LearnScrollFrame>
  );
}
