// CAT-4 `GET /api/positions/{slug}[?v=]` (phase-08 plan §7.2): one legend position as `PositionDetail`, from the
// cached positions volume. Missing, inactive or unverified → 404 `not_found`. No spoiler keys: the volume never holds
// the legend's move (§11). Public; tags `positions`, `position:<slug>`.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { isPublicPosition, toPositionDetail } from "@/lib/catalog/positions";
import { getCatalogVersion, positionsBySlug } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.position, async (ctx) => {
  const [bySlug, version] = await Promise.all([positionsBySlug(), getCatalogVersion()]);
  const row = bySlug.get(ctx.params.slug);
  if (!row || !isPublicPosition(row)) throw new ApiError("not_found", { message: "That position does not exist." });
  ctx.cacheVersion(version);
  ctx.cacheTags(`position:${row.slug}`);
  return toPositionDetail(row);
});
