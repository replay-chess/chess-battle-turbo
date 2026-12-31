// Catalogue queries (phase-08 plan §5.2, §5.3). Every key carries the catalogue version `v` the static page passed
// down, so the JSON URL changes whenever content changes: the responses are `public-immutable` and the queries never
// go stale (`staleTime: Infinity`, no focus refetch). Schemas only outside production builds (no zod in client chunks).
import {
  AdminLegendsData,
  LegacyPickersData,
  LegendsData,
  OpeningDetail,
  OpeningIndexData,
  PositionDetail,
  type AdminLegendRow,
  type Letter,
} from "@repo/contracts/http/catalog";
import { fillPath } from "@repo/contracts/http/endpoint";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../client";
import { learnPaths as endpoints } from "../endpoints-learn";
import { qk } from "../keys";

const HOUR_MS = 60 * 60_000;

/** CAT-1: the visible legends (⌘K, prefetched when the palette opens). */
export const legendsQuery = (v: string) =>
  queryOptions({
    queryKey: qk.catalog.legends(v),
    queryFn: async ({ signal }): Promise<LegendsData> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : LegendsData;
      const { data } = await api(endpoints.legends, { query: { v }, schema, signal });
      return data;
    },
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    meta: { object: "legends" },
  });

/** CAT-6: one ECO family's mainline rows `[slug, eco, name, ref]` (pickers). */
export const openingIndexQuery = (family: Letter, v: string) =>
  queryOptions({
    queryKey: qk.catalog.openingIndex(family, v),
    queryFn: async ({ signal }): Promise<OpeningIndexData> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : OpeningIndexData;
      const { data } = await api(endpoints.openingIndex, { query: { family, v }, schema, signal });
      return data;
    },
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    meta: { object: "openings" },
  });

/** CAT-2: one opening (the runner's opening item prefetches the next two). */
export const openingQuery = (slug: string, v: string) =>
  queryOptions({
    queryKey: qk.catalog.opening(slug, v),
    queryFn: async ({ signal }): Promise<OpeningDetail> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : OpeningDetail;
      const { data } = await api(fillPath(endpoints.opening, { slug }), { query: { v }, schema, signal });
      return data;
    },
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    meta: { object: "opening" },
  });

/** CAT-4: one legend position (no spoilers). */
export const positionQuery = (slug: string, v: string) =>
  queryOptions({
    queryKey: qk.catalog.position(slug, v),
    queryFn: async ({ signal }): Promise<PositionDetail> => {
      const schema = process.env.NODE_ENV === "production" ? undefined : PositionDetail;
      const { data } = await api(fillPath(endpoints.position, { slug }), { query: { v }, schema, signal });
      return data;
    },
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    meta: { object: "position" },
  });

/**
 * The legacy `/play` pickers and the admin tournament form (FIX-1): every active visible legend and every active
 * opening, in the pre-P8 shapes. One request (the old store made two and persisted them).
 */
export async function fetchLegacyPickers(signal?: AbortSignal): Promise<LegacyPickersData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : LegacyPickersData;
  const { data } = await api(endpoints.legacyPickers, { schema, signal });
  return data;
}

/** ADM-6: every legend (hidden ones included) for the admin pages, following `nextCursor`. Admin only. */
export async function fetchAdminLegends(signal?: AbortSignal): Promise<AdminLegendRow[]> {
  const schema = process.env.NODE_ENV === "production" ? undefined : AdminLegendsData;
  const out: AdminLegendRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page++) {
    const res: { data: AdminLegendRow[]; meta?: { nextCursor?: unknown } } = await api(endpoints.adminLegends, {
      query: cursor ? { limit: "100", cursor } : { limit: "100" },
      schema,
      signal,
    });
    out.push(...res.data);
    cursor = typeof res.meta?.nextCursor === "string" ? res.meta.nextCursor : null;
    if (!cursor) break;
  }
  return out;
}
