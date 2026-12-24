// /openings/eco/<letter> (P8 plan S9, `V3OpeningsCatalogue` state `family`): one ECO family's mainline openings by
// popularity, 48 a page. The five letters are prerendered; anything else is a 404 (notFound below). Static,
// tag-revalidated only (`openings:<letter>`), never time-based (D8-17). `dynamicParams` stays true: with `false`, Next
// 15.5 answers every letter with a 404 (NoFallbackError) after any purge of the page's tags until the next deploy
// (P13-K defect D-K4, found by the launch rehearsal; the launch purges `catalog-version` after the data restore).
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { Letter } from "@repo/contracts/http/catalog";
import { loadOpeningsCatalogue, OpeningsCatalogue } from "@/components/learn/OpeningsCatalogue";
import { ECO_CATEGORIES } from "@/lib/catalog/eco";
import { createMetadata, metaDescription } from "@/lib/seo";

export const revalidate = false;
export const dynamicParams = true;

const LETTERS: readonly Letter[] = ["a", "b", "c", "d", "e"];

type Props = { params: Promise<{ letter: string }> };

const asLetter = (s: string): Letter | null => ((LETTERS as readonly string[]).includes(s) ? (s as Letter) : null);

export function generateStaticParams(): { letter: Letter }[] {
  return LETTERS.map((letter) => ({ letter }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const letter = asLetter((await params).letter);
  if (!letter) return { title: "Openings Not Found", robots: { index: false, follow: false } };
  const category = ECO_CATEGORIES[letter.toUpperCase() as keyof typeof ECO_CATEGORIES];
  return createMetadata({
    // seo-r1: ≤ 60 characters with the suffix, the description ≤ 160.
    title: `ECO ${letter.toUpperCase()} Openings: ${category.name}`,
    description: metaDescription(`Chess openings ${category.description}. Browse every ECO ${letter.toUpperCase()} mainline and drill it from memory.`),
    path: `/openings/eco/${letter}`,
    ogType: "opening",
    ogTitle: category.name,
    noFollow: false,
  });
}

export default async function OpeningsFamilyPage({ params }: Props) {
  const letter = asLetter((await params).letter);
  if (!letter) notFound();
  const data = await loadOpeningsCatalogue(letter);
  return <OpeningsCatalogue family={letter} data={data} />;
}
