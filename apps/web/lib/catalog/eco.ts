// ECO categories (phase-08 plan 3.1, S9/S10): the copy of today's opening detail page (app/(app)/openings/
// [referenceId]/page.tsx `ecoCategories`, kept word for word) shared by the new catalogue, its filters and the guide.

export type EcoLetter = "A" | "B" | "C" | "D" | "E";
export const ECO_LETTERS: readonly EcoLetter[] = ["A", "B", "C", "D", "E"];

export const ECO_CATEGORIES: Readonly<Record<EcoLetter, { name: string; description: string }>> = {
  A: { name: "Flank Openings", description: "characterized by moves like 1.c4, 1.Nf3, or 1.f4, aiming to control the center indirectly" },
  B: { name: "Semi-Open Games", description: "where Black responds to 1.e4 with something other than 1...e5, including the Sicilian Defense, Caro-Kann, and Pirc" },
  C: { name: "Open Games & French Defense", description: "beginning with 1.e4 e5 or 1.e4 e6, including the Italian Game, Ruy Lopez, and French Defense" },
  D: { name: "Closed & Semi-Closed Games", description: "arising from 1.d4 d5, including the Queen's Gambit, Slav Defense, and related systems" },
  E: { name: "Indian Defences", description: "where Black responds to 1.d4 with 1...Nf6, including the Nimzo-Indian, Queen's Indian, and King's Indian" },
};

/** A valid ECO code: one letter A–E and two digits ("C50"). */
export const ECO_RE = /^[A-E]\d{2}$/;

export function isEco(code: string): boolean {
  return ECO_RE.test(code.trim().toUpperCase());
}

/** The ECO letter of a code, or null for anything that is not an ECO code. */
export function ecoLetter(code: string | null | undefined): EcoLetter | null {
  if (!code) return null;
  const c = code.trim().toUpperCase();
  return ECO_RE.test(c) ? (c[0] as EcoLetter) : null;
}

/** The category of a code ("C50" → Open Games & French Defense), or null. */
export function ecoCategory(code: string | null | undefined): { letter: EcoLetter; name: string; description: string } | null {
  const letter = ecoLetter(code);
  return letter ? { letter, ...ECO_CATEGORIES[letter] } : null;
}
