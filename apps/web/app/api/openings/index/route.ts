// CAT-6 `GET /api/openings/index?family&v` (phase-08 plan §7.2): one ECO family's mainline openings as compact
// `[slug, eco, name, ref]` tuples, for pickers (the admin tournament form, the legacy /play opening picker). Replaces
// P1's whole-catalogue `OpeningsIndexData`. Public; tags `openings`, `openings:<letter>`.
import type { OpeningIndexRow } from "@repo/contracts/http/catalog";
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { getCatalogVersion, memoByVersion, openingsVolume } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.openingsIndex, async (ctx) => {
  const family = ctx.query.family;
  const [entry, version] = await Promise.all([openingsVolume(family), getCatalogVersion()]);
  ctx.cacheVersion(version);
  ctx.cacheTags(`openings:${family}`);
  const rows = memoByVersion(`openingIndex:${family}`, entry.v, (): OpeningIndexRow[] =>
    entry.data
      .filter((o) => o.isMainline)
      .sort((a, b) => a.eco.localeCompare(b.eco) || a.name.localeCompare(b.name, "en"))
      .map((o) => [o.slug, o.eco, o.name, o.ref]),
  );
  return { rows };
});
