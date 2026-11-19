// Domain `catalog`: the public Learn catalogue (phase-08 plan §5.2). Every key ends with the catalogue version `v`
// (`getCatalogVersion()`, passed to the islands as a prop), so a content change makes new keys and new JSON URLs and
// nothing needs invalidating; the reads are `staleTime: Infinity`.
import { norm } from "./norm";

/** An ECO family letter on the wire (`CT/http/catalog.ts` `Letter`). */
type Letter = "a" | "b" | "c" | "d" | "e";

export const catalogKeys = {
  catalog: {
    all: () => ["catalog"] as const,
    /** CAT-1 `GET /api/legends?v=` (⌘K, prefetched when the palette opens). */
    legends: (v: string) => ["catalog", "legends", v] as const,
    /** CAT-3 `GET /api/openings?q&family&cursor&v` (search island; load-more pages share the key without `q`). */
    openings: (f: { q?: string; family?: Letter; v: string }) =>
      ["catalog", "openings", norm({ q: f?.q, family: f?.family, v: f?.v })] as const,
    /** CAT-6 `GET /api/openings/index?family&v` (replaces P1's `openingsIndex()`). */
    openingIndex: (family: Letter, v: string) => ["catalog", "openingIndex", family, v] as const,
    /** CAT-2 `GET /api/openings/{slug}?v=` (runner opening item, prefetched 2 items early). */
    opening: (slug: string, v: string) => ["catalog", "opening", slug, v] as const,
    /** CAT-5 `GET /api/positions?collection&theme&q&v` (P9's Play hub). */
    positions: (f: { collection: string; theme?: string; q?: string; v: string }) =>
      ["catalog", "positions", norm({ collection: f?.collection, theme: f?.theme, q: f?.q, v: f?.v })] as const,
    /** CAT-4 `GET /api/positions/{slug}?v=`. */
    position: (slug: string, v: string) => ["catalog", "position", slug, v] as const,
  },
};
