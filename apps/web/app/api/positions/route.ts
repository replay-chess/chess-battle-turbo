// CAT-5 `GET /api/positions?collection&theme&q&cursor&limit&v` (phase-08 plan §7.2, §8.3): the positions of a virtual
// collection (D8-2: `legend-practice`, `featured`, `legend:<slug>`) at `ctx.now` (a future `availableFrom` is hidden,
// D8-17), with `meta {nextCursor, themes, hint?}`. `legend:<unknown>` → 404. P9's Play hub consumes it.
//
// Cache: tag `positions` (+ `legend:<slug>`). `public-immutable` with the current `v` — except with `q`, or while an
// item of the collection is still upcoming (the answer changes when it unlocks, not when content does): then
// `public-short`.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { decodeCursor, encodeCursor } from "@/lib/catalog/openings";
import { positionsForCollection, toPositionCard } from "@/lib/catalog/positions";
import { getCatalogVersion, legendsVolume, positionsVolume } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.positions, async (ctx) => {
  const { collection, theme, q, cursor, limit } = ctx.query;
  const [positions, legends, version] = await Promise.all([positionsVolume(), legendsVolume(), getCatalogVersion()]);
  const result = positionsForCollection(positions.data, collection, {
    now: ctx.now,
    theme,
    q,
    knownLegendSlugs: new Set(legends.data.map((l) => l.slug)),
  });
  if (!result) throw new ApiError("not_found", { message: "That legend does not exist." });
  let offset = 0;
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (!decoded || decoded.version !== version) throw new ApiError("validation_failed", { fields: { cursor: "cursor_stale" } });
    offset = decoded.offset;
  }
  ctx.cacheVersion(version);
  if (collection.startsWith("legend:")) ctx.cacheTags(collection);
  if (q || result.hasUpcoming) ctx.cacheShort();
  const items = result.items.slice(offset, offset + limit);
  const next = offset + items.length;
  return paged(items.map(toPositionCard), next < result.items.length ? encodeCursor(next, version) : null, undefined, {
    themes: result.themes,
    ...(result.hint ? { hint: result.hint } : {}),
  });
});
