// The search fetcher without TanStack Query (phase-11 plan §5.1 "Plain fetch helpers", §5.2 S16): the static root 404
// has no QueryProvider (D2), so it asks GET /api/search through this tiny client: an AbortController per query, an
// in-memory map of the last 20 answers, no zod (the response is checked by shape). The member pages use
// lib/api/queries/search.ts instead (qk.search, TanStack).
import type { SearchResult, SearchType } from "@repo/contracts/http/search";

/** The two search paths (registry `search.public` / `search.me`; fetch-search.test.ts compares them). */
export const SEARCH_PATHS = { public: "/api/search", member: "/api/me/search" } as const;
export type SearchScope = keyof typeof SEARCH_PATHS;

export const SEARCH_MEMO_MAX = 20;
/** The shortest query sent to the server (CT `SEARCH_Q_MIN`). */
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 150;

const TYPES: ReadonlySet<string> = new Set<SearchType>(["page", "help", "legend", "position", "opening", "game"]);

export function searchUrl(scope: SearchScope, q: string, opts: { limit?: number; types?: readonly SearchType[] } = {}): string {
  const params = new URLSearchParams({ q });
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.types?.length) params.set("types", opts.types.join(","));
  return `${SEARCH_PATHS[scope]}?${params.toString()}`;
}

/** `{ data: { results } }` → the rows that have the contract's shape; anything else → []. */
export function parseSearchResults(json: unknown): SearchResult[] {
  const results = (json as { data?: { results?: unknown } } | null)?.data?.results;
  if (!Array.isArray(results)) return [];
  return results.filter(
    (r): r is SearchResult =>
      Boolean(r) &&
      typeof r === "object" &&
      TYPES.has((r as SearchResult).type) &&
      typeof (r as SearchResult).ref === "string" &&
      typeof (r as SearchResult).title === "string" &&
      typeof (r as SearchResult).subtitle === "string" &&
      typeof (r as SearchResult).href === "string" &&
      (r as SearchResult).href.startsWith("/"),
  );
}

export type SearchFetcher = {
  /** Resolves with the results, or rejects (an AbortError when aborted, an Error on a failed answer). */
  search(q: string, opts?: { signal?: AbortSignal; limit?: number; types?: readonly SearchType[] }): Promise<SearchResult[]>;
  /** The memoised answer, if any (instant re-display while typing back). */
  cached(q: string, opts?: { limit?: number; types?: readonly SearchType[] }): SearchResult[] | undefined;
};

/** One fetcher per page: `scope` picks the path; the memo keeps the newest 20 answers. */
export function createSearchFetcher(scope: SearchScope, fetchImpl: typeof fetch = (...a) => fetch(...a)): SearchFetcher {
  const memo = new Map<string, SearchResult[]>();
  const keyOf = (q: string, opts: { limit?: number; types?: readonly SearchType[] } = {}) => searchUrl(scope, q.trim().toLowerCase().replace(/\s+/g, " "), opts);
  return {
    cached: (q, opts) => memo.get(keyOf(q, opts)),
    async search(q, opts = {}) {
      const key = keyOf(q, opts);
      const hit = memo.get(key);
      if (hit) {
        memo.delete(key);
        memo.set(key, hit);
        return hit;
      }
      const res = await fetchImpl(key, { signal: opts.signal, headers: { Accept: "application/json" }, credentials: scope === "public" ? "omit" : "same-origin" });
      if (!res.ok) throw new Error(`search ${res.status}`);
      const results = parseSearchResults(await res.json());
      memo.set(key, results);
      while (memo.size > SEARCH_MEMO_MAX) memo.delete(memo.keys().next().value!);
      return results;
    },
  };
}
