// Phase 11 return-target endpoint (phase-11 plan §7.1 A2, §7.3 A2, §8.2-§8.3; D23). Handler:
// app/api/return-target/route.ts (WP-C), logic in lib/navigation/return-to.ts.
import { defineEndpoint } from "../endpoint";
import { RETURN_TARGET_S_MAXAGE, ReturnTarget, ReturnTargetQuery } from "../return-target";

export const returnTargetEndpoints = {
  /**
   * A2. 200 `{ data: ReturnTarget }`, or 204 for an unsafe or unknown path (never a 4xx for an unsafe path: no oracle;
   * the 204 is CDN-cached as long). Outside the middleware matcher; the cache key is the normalised path.
   */
  get: defineEndpoint({
    id: "returnTarget.get",
    method: "GET",
    path: "/api/return-target",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: { sMaxAge: RETURN_TARGET_S_MAXAGE, swr: 86_400, tags: ["catalog"] },
    query: ReturnTargetQuery,
    response: ReturnTarget,
    summary: "Label and board for the page a visitor returns to after signing in (204 when unknown or unsafe)",
  }),
} as const;
