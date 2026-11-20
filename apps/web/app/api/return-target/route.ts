// A2 · GET /api/return-target?path= (phase-11 plan §7.1 A2, §7.3 A2, §8.2-§8.3; D23; owner WP-C). Public and
// CDN-cached (public-static 3600 s + swr, tag `catalog`), outside the middleware matcher (route class api_no_clerk):
// no cookie read, no viewer, no limiter (the Vercel Firewall rule caps it, plan §7.8).
//
// The handler drops `?…` and `#…` from `path` (so the CDN key and the answer agree), runs safeReturnPath(): unsafe →
// 204 (never a 4xx, no oracle; the 204 is cached as long). Private resources get fixed `page` labels without a lookup
// and without a FEN; public catalogue rows come from the cached P8-named loaders (0 statements on a Data Cache hit).
// The catalogue binding (server-only) is imported on the first catalogue lookup, so this module also loads in the
// plain-Node contract tests.
import { returnTargetEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import {
  resolveReturnTargetWith,
  returnTargetPath,
  safeReturnPath,
  type ReturnTargetLoaders,
} from "@/lib/navigation/return-to";

export const dynamic = "force-dynamic";

const catalog = () =>
  import("@/lib/navigation/return-target.server").then(
    (m) => m.catalogReturnLoaders,
  );

const loaders: ReturnTargetLoaders = {
  position: async (slug) => (await catalog()).position(slug),
  legend: async (slug) => (await catalog()).legend(slug),
  opening: async (slug) => (await catalog()).opening(slug),
};

export const GET = behindSwitch(
  "publicV3",
  route(returnTargetEndpoints.get, async ({ query }) => {
    const safe = safeReturnPath(returnTargetPath(query.path));
    const target = safe ? await resolveReturnTargetWith(safe, loaders) : null;
    return target ?? new Response(null, { status: 204 });
  }),
);
