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
import { failureKindOf, type FailureKind } from "../errors";
import { qk } from "../keys";

export const SEARCH_FETCH_LIMIT = 10;
/**
 * A search answers in ≤ 250 ms cold (phase-11 plan §9): one that takes 8 s is stuck (staging 2026-12-03 M3: a query
 * sat pending for more than 10 s), so the palette says so and offers Retry instead of api()'s 15 s default.
 */
export const SEARCH_TIMEOUT_MS = 8_000;
const FIVE_MIN_MS = 5 * 60_000;

/** `q` is the normalised query (use with `enabled: q.length >= 2`). */
export function searchQuery(scope: SearchScope, q: string) {
  return queryOptions({
    queryKey: qk.search(scope, q),
    queryFn: async ({ signal }): Promise<SearchResult[]> => {
      // devSchema written inline (lib/api/schema.ts): only then does webpack drop the schema, and zod, from production chunks.
      const schema = process.env.NODE_ENV === "production" ? undefined : SearchResponse;
      const { data } = await api(searchUrl(scope, q, { limit: SEARCH_FETCH_LIMIT }), { schema, signal, timeoutMs: SEARCH_TIMEOUT_MS });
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
  return useFlushableDebounce(value, ms)[0];
}

/** useDebouncedValue plus `flush()`, which settles on the current value now (Enter before the debounce fired). */
export function useFlushableDebounce<T>(value: T, ms: number): [T, () => void] {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return [settled, () => setSettled(value)];
}

export type SearchResultsState = {
  /** The normalised query the results answer (may trail the typed one while a new answer loads). */
  q: string;
  results: SearchResult[];
  /** True while the newest query has no answer yet (the debounce not fired yet included). */
  loading: boolean;
  /**
   * True when `results` answer the TYPED query itself (fix-r2, staging 2026-12-04 major 3): with keepPreviousData the
   * results of the previous query stay while the next loads, and acting on them opened the wrong page.
   */
  current: boolean;
  failed: boolean;
  /** The failure (an ApiError) while `failed`. */
  error: unknown;
  /** True while a Retry after a failure is in flight. */
  retrying: boolean;
  /** Asks again now (a Retry control). */
  retry: () => void;
  /** Searches the typed query now, without waiting for the debounce. */
  searchNow: () => void;
};

const noop = () => {};

/** The server results for a typed query: debounced 150 ms, ≥ 2 characters, previous rows kept while loading. */
export function useSearchResults(scope: SearchScope, typed: string, opts: { enabled?: boolean } = {}): SearchResultsState {
  const typedQ = normaliseQ(typed);
  const [q, flush] = useFlushableDebounce(typedQ, SEARCH_DEBOUNCE_MS);
  const on = opts.enabled ?? true;
  const enabled = on && q.length >= SEARCH_MIN_CHARS;
  const query = useQuery({ ...searchQuery(scope, q), enabled });
  // A typed query long enough to search whose debounce has not fired yet is loading, not "no results".
  if (!enabled) {
    const waiting = on && typedQ.length >= SEARCH_MIN_CHARS;
    return { q, results: [], loading: waiting, current: false, failed: false, error: null, retrying: false, retry: noop, searchNow: flush };
  }
  return searchResultsStateOf({
    q,
    typedQ,
    data: query.data,
    isPending: query.isPending,
    isPlaceholderData: query.isPlaceholderData,
    isSuccess: query.isSuccess,
    isError: query.isError,
    isFetching: query.isFetching,
    error: query.error,
    retry: () => void query.refetch(),
    searchNow: flush,
  });
}

/** The state of a search from its query's facts (pure; useSearchResults). */
export function searchResultsStateOf(f: {
  q: string;
  typedQ: string;
  data: SearchResult[] | undefined;
  isPending: boolean;
  isPlaceholderData: boolean;
  isSuccess: boolean;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  retry: () => void;
  searchNow: () => void;
}): SearchResultsState {
  return {
    q: f.q,
    results: f.data ?? [],
    loading: f.isPending || f.isPlaceholderData || f.typedQ !== f.q,
    current: f.isSuccess && !f.isPlaceholderData && f.typedQ === f.q,
    failed: f.isError,
    error: f.error,
    retrying: f.isError && f.isFetching,
    retry: f.retry,
    searchNow: f.searchNow,
  };
}

// ── The palette ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `offline` only when the browser is offline (or api() refused for it); a server error, a stall past
 * SEARCH_TIMEOUT_MS or a 429 is `error` with its `failure` kind and a Retry (staging 2026-12-03 M3: a 503 read
 * "Search needs a connection" while online).
 */
export type PaletteSearchState = "none" | "loading" | "offline" | "error" | "rows";
export type PaletteSearch = {
  state: PaletteSearchState;
  rows: PaletteRow[];
  heading: string;
  loadingLabel: string;
  /** Why the search failed while `state` is `error`. */
  failure: Exclude<FailureKind, "offline"> | null;
  /** Asks again (the error row's Retry). */
  retry: () => void;
  /** Searches the typed query now (Enter before the debounce fired). */
  searchNow: () => void;
};

/** The palette's search state from the search's own facts (pure; both palette searches use it). */
export function paletteSearchStateOf(s: {
  searching: boolean;
  online: boolean;
  /** No answer for the typed query yet (a debounce, the first fetch or a Retry in flight). */
  waiting: boolean;
  /** The failure of the typed query's last answer, or null. */
  failure: FailureKind | null;
  /** Rows for the typed query (or the previous query's, kept while the next loads). */
  hasRows: boolean;
}): PaletteSearchState {
  if (!s.searching) return "none";
  if (!s.online) return "offline";
  if (s.waiting) return s.hasRows ? "rows" : "loading";
  if (s.failure) return s.failure === "offline" ? "offline" : "error";
  return "rows";
}

/** The error row's text per failure (the offline row keeps P1's "Search needs a connection"). */
export const PALETTE_SEARCH_FAILURE_COPY: Record<Exclude<FailureKind, "offline">, string> = {
  server: "Search isn't working right now.",
  timeout: "Search is taking too long.",
  rate_limited: "Too many searches. Wait a moment, then retry.",
  other: "Search couldn't finish.",
};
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

/**
 * Server results as palette rows (pages are already the palette's own rows). Ids keep P1's `legend-<…>` form. A game
 * row's hint carries its result and day ("Game · Won · 12 Nov 2026", the server's subtitle): five "vs Engine 800 · Game"
 * rows could not be told apart (fix-r5 F11, staging 2026-12-16).
 */
export function paletteRowsOf(results: readonly SearchResult[]): PaletteRow[] {
  return results
    .filter((r) => r.type !== "page")
    .map((r) => ({
      id: `${r.type}-${r.ref}`,
      group: "legends" as const,
      title: r.title,
      hint: r.type === "game" && r.subtitle ? `${TYPE_HINT.game} · ${r.subtitle}` : TYPE_HINT[r.type],
      href: r.href,
    }));
}

type LegendResult = { query: string; attempt: number; status: "ok" | "failed"; failure: FailureKind | null; rows: PaletteRow[] };

/** A legend-search fetch's failure: the HTTP status when there is one, else the browser's connection. */
function legendFailureOf(err: unknown): FailureKind {
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  if (!online) return "offline";
  const status = err instanceof LegendSearchHttpError ? err.status : 0;
  if (status === 429) return "rate_limited";
  if (status === 0 || status >= 500) return "server";
  return "other";
}

class LegendSearchHttpError extends Error {
  constructor(readonly status: number) {
    super(`legend search ${status}`);
  }
}

/**
 * NEXT_PUBLIC_PUBLIC_V3 off: the legend search, as it was in CommandPalette.tsx. Phase 8 L7: with `learn-v3` on the
 * legends come from the catalogue (CAT-1, fetched once while the shell is mounted, filtered here) and link to
 * `/legends/<slug>`; off, P1's name search and `/legends/<cuid>`.
 */
function usePaletteLegendSearch({ open, query, online, catalogLegends = false }: PaletteSearchInput): PaletteSearch {
  const q = query.trim();
  const [legends, setLegends] = useState<LegendResult | null>(null);
  // Retry: a new attempt number re-runs the fetch for the same query.
  const [attempt, setAttempt] = useState(0);
  const catalog = useRef<Promise<CatalogLegendHit[]> | null>(null);

  useEffect(() => {
    if (!open || q.length < LEGEND_SEARCH_MIN) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        if (catalogLegends) {
          catalog.current ??= fetch(CATALOG_LEGENDS_URL).then(async (res) => {
            if (!res.ok) throw new LegendSearchHttpError(res.status);
            return parseCatalogLegends(await res.json());
          });
          const all = await catalog.current;
          if (!controller.signal.aborted) setLegends({ query: q, attempt, status: "ok", failure: null, rows: catalogLegendRows(all, q) });
          return;
        }
        const res = await fetch(legendSearchUrl(q), { signal: controller.signal });
        if (!res.ok) throw new LegendSearchHttpError(res.status);
        const hits = parseLegendSearch(await res.json());
        if (!controller.signal.aborted) setLegends({ query: q, attempt, status: "ok", failure: null, rows: legendRows(hits) });
      } catch (err) {
        catalog.current = null;
        if (!controller.signal.aborted) setLegends({ query: q, attempt, status: "failed", failure: legendFailureOf(err), rows: [] });
      }
    }, LEGEND_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, q, catalogLegends, attempt]);

  const answered = legends !== null && legends.query === q && legends.attempt === attempt;
  const state = paletteSearchStateOf({
    searching: q.length >= LEGEND_SEARCH_MIN,
    online,
    waiting: !answered,
    failure: answered ? legends.failure : null,
    hasRows: false,
  });
  const failure = state === "error" && legends?.failure && legends.failure !== "offline" ? legends.failure : null;
  return {
    state,
    rows: state === "rows" ? (legends?.rows ?? []) : [],
    heading: "Legends",
    loadingLabel: "Searching legends…",
    failure,
    retry: () => setAttempt((n) => n + 1),
    searchNow: noop,
  };
}

/** NEXT_PUBLIC_PUBLIC_V3 on: the member's search (legends, positions, openings, help answers and their own games). */
function usePaletteServerSearch({ open, query, demo, online }: PaletteSearchInput): PaletteSearch {
  const search = useSearchResults(demo ? "public" : "member", query, { enabled: open });
  const kind = search.failed ? failureKindOf(search.error, online) : null;
  // Only rows that answer the typed query are shown, so neither a click nor Enter can open the previous query's result
  // (fix-r2, staging 2026-12-04 major 3: "anderssen" + Enter opened Kasparov's page, the "kasparov" rows kept by
  // keepPreviousData while the new search loaded). The palette shows "Searching…" meanwhile.
  const current = search.current ? search.results : [];
  const state = paletteSearchStateOf({
    searching: normaliseQ(query).length >= SEARCH_MIN_CHARS,
    online,
    waiting: search.loading || search.retrying,
    failure: kind,
    hasRows: current.length > 0,
  });
  return {
    state,
    rows: state === "rows" ? paletteRowsOf(current) : [],
    heading: "Search",
    loadingLabel: "Searching…",
    failure: state === "error" && kind && kind !== "offline" ? kind : null,
    retry: search.retry,
    searchNow: search.searchNow,
  };
}

export const usePaletteSearch: (input: PaletteSearchInput) => PaletteSearch = PUBLIC_V3 ? usePaletteServerSearch : usePaletteLegendSearch;
