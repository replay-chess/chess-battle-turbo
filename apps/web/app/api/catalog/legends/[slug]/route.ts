// GET /api/catalog/legends/{slug}[?v=] (native N1): one legend with its published lessons, playable positions and
// articles — the data of `/legends/<slug>` — composed in memory from the cached catalogue volumes. Hidden or unknown →
// 404 `not_found`. Public and Clerk-free (route class p08 `noClerkApi`); no spoiler keys (PositionCard has none).
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getLegendPage, toLegendDetail } from "@/lib/data/catalog/legend-page";
import { getCatalogVersion } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.legendDetail, async (ctx) => {
  const [page, version] = await Promise.all([getLegendPage(ctx.params.slug), getCatalogVersion()]);
  if (!page) throw new ApiError("not_found", { message: "That legend does not exist." });
  ctx.cacheVersion(version);
  ctx.cacheTags(`legend:${page.row.slug}`);
  return toLegendDetail(page);
});
