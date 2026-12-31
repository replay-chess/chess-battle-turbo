// `GET /api/legacy/pickers` (FIX-1): the legacy /play page's legend and opening pickers and the admin tournament form,
// as they were before P8 (every active visible legend, every active opening). Public and Clerk-free; `public-static`
// (CDN 1 h + swr 1 day, tags `legends` + `openings`). Retired with the legacy /play page (P9).
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { legacyPickers } from "@/lib/data/catalog/legacy-pickers";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.legacyPickers, async () => legacyPickers());
