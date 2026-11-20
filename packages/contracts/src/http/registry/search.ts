// Phase 11 search endpoints (phase-11 plan §7.1 A1 / A1m, §7.3; D16). Handlers: app/api/search/route.ts and
// app/api/me/search/route.ts (WP-D), logic in lib/data/search.ts.
import { defineEndpoint } from "../endpoint";
import { PublicSearchQuery, SearchQuery, SearchResponse } from "../search";

export const searchEndpoints = {
  /**
   * A1. Public, cookie-free, outside the middleware matcher, CDN-cached 300 s (+1 day SWR, tag `catalog`). Filters P8's
   * cached catalogue loaders in memory: 0 statements on a data-cache hit, at most 1 (`searchOpenings` miss). No DB
   * limiter (the Vercel Firewall caps a scraper at 60/min per IP). `types=game` → 400.
   */
  public: defineEndpoint({
    id: "search.public",
    method: "GET",
    path: "/api/search",
    auth: "public",
    class: "R2",
    cache: "public-static",
    publicStatic: { sMaxAge: 300, swr: 86_400, tags: ["catalog"] },
    query: PublicSearchQuery,
    response: SearchResponse,
    summary: "Searches pages, help answers and the public catalogue (the 404 page, signed-out palette)",
  }),
  /** A1m. The member's palette and in-shell 404: A1 plus their own games (by opponent name). */
  me: defineEndpoint({
    id: "search.me",
    method: "GET",
    path: "/api/me/search",
    auth: "user",
    class: "R2",
    cache: "no-store",
    rateLimit: { bucket: "search-user", limit: 60, windowSec: 60, by: "user", store: "burst" },
    query: SearchQuery,
    response: SearchResponse,
    summary: "Searches pages, help, the catalogue and the member's own games",
  }),
} as const;
