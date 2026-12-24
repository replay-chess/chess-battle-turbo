// CAT-2 `GET /api/openings/{slug}[?v=]` (phase-08 plan §7.2, §5.3 S10/S15): one opening with its teaching line
// (`drillLine ?? pgn` as SAN/UCI/FENs), ideas and user colour, derived in memory from the cached opening volume.
// Unknown slug → 404 `not_found` (never a redirect). Public; tags `openings`, `opening:<slug>`, and `positions` for the
// legends who played it.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getOpeningDetail } from "@/lib/data/catalog/drill";
import { getCatalogVersion } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.opening, async (ctx) => {
  const [detail, version] = await Promise.all([getOpeningDetail(ctx.params.slug), getCatalogVersion()]);
  if (!detail) throw new ApiError("not_found", { message: "That opening does not exist." });
  // An explanation that could not be read just now must not be cached for a year under the current version.
  if (!detail.explanationUrl || detail.prose.length > 0) ctx.cacheVersion(version);
  ctx.cacheTags(`opening:${detail.slug}`, `openings:${detail.family}`, "positions");
  return detail;
});
