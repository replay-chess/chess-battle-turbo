// Search through TanStack Query (phase-11 plan §5.1 "Query options", §5.2 S16 in-shell 404, §7.3 "The palette … call
// /api/me/search"): `qk.search(scope, q)` → GET /api/search (`public`) or /api/me/search (`member`) · 5 min ·
// keepPreviousData · no retry · no toast (a search error is silent: the static rows stay). One key per (scope, query):
// the fetch always asks for SEARCH_FETCH_LIMIT rows of every type, and each surface takes what it shows (the 404 page
// four rows, the palette ten minus the pages it already lists), so the 404 and the palette share cached answers.
//
// `usePaletteSearch` is the P1 palette's server search (components/shell/CommandPalette.tsx, one call): with
// NEXT_PUBLIC_PUBLIC_V3 off it is today's legend search (GET /api/legends/search), moved here unchanged; on, the
// member's search (/api/me/search; the `/dev/ui` demo uses the public one, it has no member).
import { useEffect, useRef, useState } from "react";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { SearchResponse, type SearchResult } from "@repo/contracts/http/search";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { normaliseQ } from "@/lib/search/page-index";
import { SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS, searchUrl, type SearchScope } from "@/lib/search/fetch-search";
import {
  CATALOG_LEGENDS_URL,
  LEGEND_SEARCH_DEBOUNCE_MS,
  LEGEND_SEARCH_MIN,
  catalogLegendRows,
  legendRows,
  legendSearchUrl,
  parseCatalogLegends,
  parseLegendSearch,
  type CatalogLegendHit,
  type PaletteRow,
} from "@/lib/shell/palette";
import { api } from "../client";
import { qk } from "../keys";

export const SEARCH_FETCH_LIMIT = 10;
const FIVE_MIN_MS = 5 * 60_000;

/** `q` is the normalised query (use with `enabled: q.length >= 2`). */
export function searchQuery(scope: SearchScope, q: string) {
  return queryOptions({
    queryKey: qk.search(scope, q),
    queryFn: async ({ signal }): Promise<SearchResult[]> => {
      // devSchema written inline (lib/api/schema.ts): only then does webpack drop the schema, and zod, from production chunks.
      const schema = process.env.NODE_ENV === "production" ? undefined : SearchResponse;
      const { data } = await api(searchUrl(scope, q, { limit: SEARCH_FETCH_LIMIT }), { schema, signal });
      return (data as { results: SearchResult[] } | undefined)?.results ?? [];
    },
    enabled: q.length >= SEARCH_MIN_CHARS,
    staleTime: FIVE_MIN_MS,
    gcTime: FIVE_MIN_MS,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    meta: { object: "search", errorUi: "inline" },
  });
}

/** `value` once it has stopped changing for `ms`. */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return settled;
}

export type SearchResultsState = {
  /** The normalised query the results answer (may trail the typed one while a new answer loads). */
  q: string;
  results: SearchResult[];
  /** True while the newest query has no answer yet. */
  loading: boolean;
  failed: boolean;
};

/** The server results for a typed query: debounced 150 ms, ≥ 2 characters, previous rows kept while loading. */
export function useSearchResults(scope: SearchScope, typed: string, opts: { enabled?: boolean } = {}): SearchResultsState {
  const q = useDebouncedValue(normaliseQ(typed), SEARCH_DEBOUNCE_MS);
  const enabled = (opts.enabled ?? true) && q.length >= SEARCH_MIN_CHARS;
  const query = useQuery({ ...searchQuery(scope, q), enabled });
  if (!enabled) return { q, results: [], loading: false, failed: false };
  return {
    q,
    results: query.data ?? [],
    loading: query.isPending || query.isPlaceholderData || normaliseQ(typed) !== q,
    failed: query.isError,
  };
}

// ── The palette ────────────────────────────────────────────────────────────────────────────────────────────────────

export type PaletteSearchState = "none" | "loading" | "offline" | "rows";
export type PaletteSearch = { state: PaletteSearchState; rows: PaletteRow[]; heading: string; loadingLabel: string };
/** `catalogLegends`: the viewer has `learn-v3` (Phase 8 L7), so legend rows come from the catalogue. */
export type PaletteSearchInput = { open: boolean; query: string; demo: boolean; online: boolean; catalogLegends?: boolean };

const TYPE_HINT: Record<SearchResult["type"], string> = {
  page: "Page",
  help: "Help",
  legend: "Legend",
  position: "Position",
  opening: "Opening",
  game: "Game",
};

/** Server results as palette rows (pages are already the palette's own rows). Ids keep P1's `legend-<…>` form. */
export function paletteRowsOf(results: readonly SearchResult[]): PaletteRow[] {
  return results
    .filter((r) => r.type !== "page")
    .map((r) => ({ id: `${r.type}-${r.ref}`, group: "legends" as const, title: r.title, hint: TYPE_HINT[r.type], href: r.href }));
}

type LegendResult = { query: string; status: "ok" | "failed"; rows: PaletteRow[] };

/**
 * NEXT_PUBLIC_PUBLIC_V3 off: the legend search, as it was in CommandPalette.tsx. Phase 8 L7: with `learn-v3` on the
 * legends come from the catalogue (CAT-1, fetched once while the shell is mounted, filtered here) and link to
 * `/legends/<slug>`; off, P1's name search and `/legends/<cuid>`.
 */
function usePaletteLegendSearch({ open, query, online, catalogLegends = false }: PaletteSearchInput): PaletteSearch {
  const q = query.trim();
  const [legends, setLegends] = useState<LegendResult | null>(null);
  const catalog = useRef<Promise<CatalogLegendHit[]> | null>(null);

  useEffect(() => {
    if (!open || q.length < LEGEND_SEARCH_MIN) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        if (catalogLegends) {
          catalog.current ??= fetch(CATALOG_LEGENDS_URL).then(async (res) => {
            if (!res.ok) throw new Error(`legends ${res.status}`);
            return parseCatalogLegends(await res.json());
          });
          const all = await catalog.current;
          if (!controller.signal.aborted) setLegends({ query: q, status: "ok", rows: catalogLegendRows(all, q) });
          return;
        }
        const res = await fetch(legendSearchUrl(q), { signal: controller.signal });
        if (!res.ok) throw new Error(`legend search ${res.status}`);
        const hits = parseLegendSearch(await res.json());
        if (!controller.signal.aborted) setLegends({ query: q, status: "ok", rows: legendRows(hits) });
      } catch {
        catalog.current = null;
        if (!controller.signal.aborted) setLegends({ query: q, status: "failed", rows: [] });
      }
    }, LEGEND_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, q, catalogLegends]);

  const searching = q.length >= LEGEND_SEARCH_MIN;
  const state: PaletteSearchState = !searching
    ? "none"
    : !online
      ? "offline"
      : legends?.query !== q
        ? "loading"
        : legends.status === "failed"
          ? "offline"
          : "rows";
  return { state, rows: state === "rows" ? (legends?.rows ?? []) : [], heading: "Legends", loadingLabel: "Searching legends…" };
}

/** NEXT_PUBLIC_PUBLIC_V3 on: the member's search (legends, positions, openings, help answers and their own games). */
function usePaletteServerSearch({ open, query, demo, online }: PaletteSearchInput): PaletteSearch {
  const search = useSearchResults(demo ? "public" : "member", query, { enabled: open });
  const searching = normaliseQ(query).length >= SEARCH_MIN_CHARS;
  const state: PaletteSearchState = !searching
    ? "none"
    : !online || search.failed
      ? "offline"
      : search.loading && search.results.length === 0
        ? "loading"
        : "rows";
  return { state, rows: state === "rows" ? paletteRowsOf(search.results) : [], heading: "Search", loadingLabel: "Searching…" };
}

export const usePaletteSearch: (input: PaletteSearchInput) => PaletteSearch = PUBLIC_V3 ? usePaletteServerSearch : usePaletteLegendSearch;
