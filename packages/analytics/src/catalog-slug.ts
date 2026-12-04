// Published-catalogue slugs in event properties (fix-b 2026-12-04). Phase 8/9 events name a legend practice position,
// a lesson or an opening by its public slug ("kasparov-topalov-1999", "morphy-opera-game"): a closed value naming a
// published row, never free text. The e2e PII guard (`findPii` with `catalogSlugKeysOf`) therefore checks such a value
// for typed text only as an exact match (the typed text sent AS the slug), not as a substring: a member who searches
// "Kasparov" and then plays Kasparov–Topalov sends `slug: "kasparov-topalov-1999"`, which is the catalogue's name for
// that position, not the search. Email, FEN and PGN patterns still apply to every value.
import { z } from "zod";

/** The description that marks a schema as a published-catalogue slug (read back by `catalogSlugKeys`). */
export const CATALOG_SLUG = "catalog-slug";

/** A published-catalogue slug: lower-case kebab (`pattern`), at most `max` characters. */
export function catalogSlug(pattern: RegExp, max: number) {
  return z.string().max(max).regex(pattern).describe(CATALOG_SLUG);
}

const isCatalogSlug = (schema: z.ZodType): boolean => {
  let s: z.ZodType = schema;
  // optional / nullable wrappers around the slug
  while (s instanceof z.ZodOptional || s instanceof z.ZodNullable) s = s.unwrap() as z.ZodType;
  return s.description === CATALOG_SLUG;
};

/** The top-level property keys an event schema declares as catalogue slugs. */
export function catalogSlugKeys(schema: z.ZodType): string[] {
  if (!(schema instanceof z.ZodObject)) return [];
  return Object.entries(schema.shape as Record<string, z.ZodType>)
    .filter(([, v]) => isCatalogSlug(v))
    .map(([k]) => k);
}

/** "Garry Kasparov" → "garry-kasparov": a typed text as a slug would carry it. */
export function slugOf(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
