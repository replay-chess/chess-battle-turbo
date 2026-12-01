// /openings (P8 plan S9, `V3OpeningsCatalogue` state `default`): the 48 most popular mainline openings across the
// five ECO families, the search island and the family chips. Static (D8-17): no time-based revalidation; the page is
// regenerated only through its tags (`openings`, `openings:<letter>`, via the catalogue volumes) when content changes.
// Served at /openings only while LEARN_PUBLIC_V3=on (config/rewrites/p08.mjs); `/openings?eco=C` redirects to
// /openings/eco/c (config/redirects/p08.mjs, WP-5).
import type { Metadata } from "next";
import { loadOpeningsCatalogue, OpeningsCatalogue } from "@/components/learn/OpeningsCatalogue";
import { createMetadata } from "@/lib/seo";

export const revalidate = false;

export const metadata: Metadata = createMetadata({
  title: "Chess Openings, by Family",
  description:
    "Browse 3,600+ chess openings by ECO family. Search by name, ECO code or moves, step through each line and drill it from memory on ReplayChess.",
  path: "/openings",
  ogType: "opening",
  ogTitle: "Chess Openings",
  noFollow: false,
});

export default async function OpeningsPage() {
  const data = await loadOpeningsCatalogue(null);
  return <OpeningsCatalogue family={null} data={data} />;
}
