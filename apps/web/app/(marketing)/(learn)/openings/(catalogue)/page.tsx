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
  // seo-r1: "chess opening trainer" intent. Every character here is repeated about eight times in the HTML of a page that
  // is over its 200 KB budget on the base build (openings-search.spec.ts): keep the pair no longer than before.
  title: "Chess Opening Trainer",
  description: "Browse 3,600+ chess openings by ECO family. Search by name, ECO code or moves, step through each line and drill it from memory.",
  path: "/openings",
  ogType: "opening",
  ogTitle: "Chess Openings",
  noFollow: false,
});

export default async function OpeningsPage() {
  const data = await loadOpeningsCatalogue(null);
  return <OpeningsCatalogue family={null} data={data} />;
}
