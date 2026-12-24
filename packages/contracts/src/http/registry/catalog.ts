import { defineEndpoint } from "../endpoint";
import {
  AdminLegendsData,
  AdminLegendsQuery,
  LegacyPickersData,
  LegendDetail,
  LegendsData,
  LegendsQuery,
  LessonsData,
  OpeningDetail,
  OpeningIndexData,
  OpeningIndexQuery,
  OpeningsData,
  OpeningsQuery,
  PositionDetail,
  PositionsData,
  PositionsQuery,
  RevalidateBody,
  RevalidateResult,
  SlugParams,
  VerifyPositionBody,
  VerifyPositionResult,
  VersionQuery,
} from "../catalog";

/**
 * The public catalogue (phase-08 plan §7.2). Every read is `auth: "public"`, answers from the cached catalogue volumes
 * (0 statements when they are warm) and is `public-static` (CDN 1 h, swr 1 day, tag-purged) — or `public-immutable`
 * when the request's `v` equals the current catalogue version (`immutableWhenCurrent`, IC §0.11). Per-entity tags
 * (`opening:<slug>`, `position:<slug>`, `openings:<letter>`) are added by the handler (`ctx.cacheTags`). No route
 * limiter: the edge limits (Vercel Firewall rule, or `EDGE_DOC_LIMIT` in the cookie-free middleware branch) apply.
 */
const CATALOG_CDN = { sMaxAge: 3_600, swr: 86_400 } as const;

export const catalogEndpoints = {
  /** CAT-1. Visible legends only (D8-15), ≤ 60 slim cards. */
  legends: defineEndpoint({
    id: "catalog.legends",
    method: "GET",
    path: "/api/legends",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["legends"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    query: LegendsQuery,
    response: LegendsData,
    summary: "Visible legends as catalogue cards",
  }),
  /** CAT-2. `404 not_found` for an unknown slug (never a redirect: redirects live on pages). */
  opening: defineEndpoint({
    id: "catalog.openings.get",
    method: "GET",
    path: "/api/openings/{slug}",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["openings"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    params: SlugParams,
    query: VersionQuery,
    response: OpeningDetail,
    errors: ["not_found"],
    summary: "One opening with its line, positions and ideas",
  }),
  /**
   * CAT-3 (P1's A4 `GET /api/openings`, rewritten). Browse (no `q`): mainline rows of the family by popularity, 48
   * per page, cursor bound to the catalogue version (`cursor_stale` → 400). Search (`q`, 2–64 chars): the 48 best
   * matches in memory, `nextCursor: null`.
   */
  openings: defineEndpoint({
    id: "catalog.openings.list",
    method: "GET",
    path: "/api/openings",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["openings"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    query: OpeningsQuery,
    response: OpeningsData,
    summary: "Opening cards: browse by popularity or search by name, ECO or moves",
  }),
  /** CAT-6. One ECO family's mainline rows as `[slug, eco, name, ref]` tuples (pickers; replaces P1's index). */
  openingsIndex: defineEndpoint({
    id: "catalog.openings.index",
    method: "GET",
    path: "/api/openings/index",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["openings"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    query: OpeningIndexQuery,
    response: OpeningIndexData,
    summary: "One ECO family's mainline openings as compact rows",
  }),
  /**
   * The legacy `/play` pickers and the admin tournament form (FIX-1): every active visible legend and every active
   * opening, in the pre-P8 shapes. Not versioned (one small cached read, purged with the `legends` and `openings`
   * tags); retired with the legacy `/play` page in P9.
   */
  legacyPickers: defineEndpoint({
    id: "catalog.legacy.pickers",
    method: "GET",
    path: "/api/legacy/pickers",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["legends", "openings"] },
    response: LegacyPickersData,
    summary: "The legacy /play pickers: active visible legends and every active opening",
  }),
  /** CAT-4. Unknown, inactive or unverified → `404 not_found`. No spoiler keys. */
  position: defineEndpoint({
    id: "catalog.positions.get",
    method: "GET",
    path: "/api/positions/{slug}",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["positions"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    params: SlugParams,
    query: VersionQuery,
    response: PositionDetail,
    errors: ["not_found"],
    summary: "One legend position (no spoilers)",
  }),
  /**
   * CAT-5. `collection=legend-practice | featured | legend:<slug>` (`legend:<unknown>` → 404), `theme`, `q`; meta
   * `{nextCursor, themes, hint?}`. With `q` the response is `public-short` (the handler asks for it).
   */
  positions: defineEndpoint({
    id: "catalog.positions.list",
    method: "GET",
    path: "/api/positions",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["positions"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    query: PositionsQuery,
    response: PositionsData,
    errors: ["not_found"],
    summary: "Legend positions of a collection, with theme counts",
  }),
  /**
   * Native N1: `/legends/<slug>` as data. Under `/api/catalog`, because `/api/legends/{id}` is the admin's legacy
   * route. Hidden or unknown → `404 not_found`. The handler adds `legend:<slug>`.
   */
  legendDetail: defineEndpoint({
    id: "catalog.legends.get",
    method: "GET",
    path: "/api/catalog/legends/{slug}",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["legends", "lessons", "positions"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    params: SlugParams,
    query: VersionQuery,
    response: LegendDetail,
    errors: ["not_found"],
    summary: "One legend with its lessons, playable positions and articles",
  }),
  /** Native N2: the learning path and every published lesson (no lesson content). */
  lessons: defineEndpoint({
    id: "catalog.lessons.list",
    method: "GET",
    path: "/api/catalog/lessons",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { ...CATALOG_CDN, tags: ["lessons", "legends"] },
    versionParam: "v",
    immutableWhenCurrent: true,
    query: VersionQuery,
    response: LessonsData,
    summary: "The learning path and every published lesson",
  }),
  /** ADM-5. Runs verifyPosition(); with `apply && ok` writes the computed columns, an audit row, and revalidates. */
  verifyPosition: defineEndpoint({
    id: "admin.positions.verify",
    method: "POST",
    path: "/api/admin/positions/{slug}/verify",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: SlugParams,
    body: VerifyPositionBody,
    response: VerifyPositionResult,
    errors: ["not_found"],
    maxBodyBytes: 24_576,
    summary: "Verifies a legend position against its PGN (and applies the computed columns)",
  }),
  /** ADM-6 (GET half, early). Every legend with the columns the admin pages read, hidden ones included. */
  adminLegends: defineEndpoint({
    id: "admin.legends.list",
    method: "GET",
    path: "/api/admin/legends",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    query: AdminLegendsQuery,
    response: AdminLegendsData,
    summary: "Every legend for the admin pages",
  }),
  /** INT-R. `x-internal-token` (INTERNAL_ROUTE_IDS); `revalidateTag` for each tag. Called by the content scripts. */
  revalidate: defineEndpoint({
    id: "learn.revalidate",
    method: "POST",
    path: "/api/internal/revalidate",
    auth: "internal",
    class: "I",
    cache: "no-store",
    body: RevalidateBody,
    response: RevalidateResult,
    maxBodyBytes: 4_096,
    summary: "Revalidates catalogue cache tags after a content change",
  }),
} as const;
