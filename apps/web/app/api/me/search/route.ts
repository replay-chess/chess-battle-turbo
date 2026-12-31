// A1m · GET /api/me/search (phase-11 plan §7.1 A1m, §7.3, §8.10; owner WP-D). The member's palette and in-shell 404:
// A1's results plus their own finished games by opponent name (one statement). `auth: "user"`, `no-store`, limited to
// 60 a minute per user (`search-user`, burst store).
import { searchEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import { searchCatalog } from "@/lib/data/search";
import { archiveTimeZone } from "@/lib/services/analysis/archive";

export const dynamic = "force-dynamic";

export const GET = behindSwitch(
  "publicV3",
  route(searchEndpoints.me, async ({ query, viewer }) => ({
    results: await searchCatalog(query, { member: viewer, timeZone: viewer ? archiveTimeZone(viewer) : undefined }),
  })),
);
