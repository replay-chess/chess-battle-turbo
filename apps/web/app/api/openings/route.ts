// CAT-3 `GET /api/openings?q&family&cursor&limit&v` (phase-08 plan §7.2, §8.9; P1's A4 rewritten). In memory over the
// cached opening volumes (D8-6: no SQL search, no pg_trgm; 0 statements when warm):
//   browse (no q)  the family's mainline openings by popularity, 48 a page, `meta {nextCursor, total}` (total on page 1);
//                  a cursor from another catalogue version → 400 `validation_failed {fields.cursor: "cursor_stale"}`
//   search (q)     the 48 best matches (exact ECO > move prefix > name prefix > name), `nextCursor: null`
// Public, Clerk-free; `public-immutable` with the current `v`, else `public-static` (tag `openings`).
import type { Letter } from "@repo/contracts/http/catalog";
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { browseOpenings, searchOpenings, toOpeningCard } from "@/lib/catalog/openings";
import { getCatalogVersion, LETTERS, openingRows } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.openings, async (ctx) => {
  const { q, family, cursor, limit } = ctx.query;
  const letters: readonly Letter[] = family ? [family] : LETTERS;
  const [rows, version] = await Promise.all([openingRows(letters), getCatalogVersion()]);
  ctx.cacheVersion(version);
  if (family) ctx.cacheTags(`openings:${family}`);
  // A search is one capped page (the best 48): it has no next page, so a cursor sent with `q` is ignored.
  if (q) return paged(searchOpenings(rows, q, { family }).map(toOpeningCard), null);
  const page = browseOpenings(rows, { family, cursor, limit, version });
  if ("stale" in page) throw new ApiError("validation_failed", { fields: { cursor: "cursor_stale" } });
  return paged(page.items.map(toOpeningCard), page.nextCursor, page.total);
});
