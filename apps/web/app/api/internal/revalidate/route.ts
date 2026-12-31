// INT-R `POST /api/internal/revalidate` (phase-08 plan §7.4, D8-13): the content scripts (B3, B4, B11, B12, J7, J8)
// purge the catalogue tags they touched after `--apply`. Auth `internal`: `x-internal-token` compared timing-safe
// with INTERNAL_API_SECRET, honoured only for ids in INTERNAL_ROUTE_IDS (lib/auth/internal.ts). Tags follow
// `/^[a-z-]+(:[a-z0-9-]+)?$/`, 1–20 per call (400 otherwise). No rate limit (internal). `no-store`.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { revalidateCatalog } from "@/lib/catalog/revalidate";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(catalogEndpoints.revalidate, async (ctx) => {
  const outcome = revalidateCatalog(ctx.body.tags);
  if (outcome.revalidated.length === 0 && outcome.failed.length > 0) {
    throw new ApiError("unavailable", { details: { failed: outcome.failed.length } });
  }
  return { revalidated: outcome.revalidated };
});
