// A1 · GET /api/search (phase-11 plan §7.1 A1, §7.3, §8.10, D16; owner WP-D). Public and cookie-free: route class
// api_no_clerk (no middleware Clerk run), `public-static` (CDN 300 s + 1 day SWR, tag `catalog`), so a cached answer
// can never vary by visitor. Filters the cached catalogue loaders in memory: 0 statements on a Data Cache hit, at most
// the opening volumes on a cold one. No limiter in the function (a limiter write would cost as much as the work it
// protects; the Vercel Firewall rule caps a scraper, plan §7.8). `types=game` is a 400 (PublicSearchQuery).
import { searchEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import { searchCatalog } from "@/lib/data/search";

export const dynamic = "force-dynamic";

export const GET = behindSwitch(
  "publicV3",
  route(searchEndpoints.public, async ({ query }) => ({
    results: await searchCatalog(query, { member: null }),
  })),
);
