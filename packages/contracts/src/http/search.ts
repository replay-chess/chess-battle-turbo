// Search (phase-11 plan §7.1 A1 / A1m, §7.2, §8.10; D16). Two paths share one query and one response:
//   GET /api/search      `search.public` · public, cookie-free, CDN-cached 300 s; filters P8's cached catalogue loaders
//                        in memory plus the static page and help index. `game` is refused (400): a public, cached
//                        answer can never describe a member's own games.
//   GET /api/me/search   `search.me` · user, no-store; adds the member's own games (`game`).
// Result titles are display text; the analytics events carry only `q_len` and counts, never the query.
import { z } from "zod";

/** The result types, in the ranking's tie order (plan §8.10: page, legend, position, opening, help, game). */
export const SEARCH_TYPES = ["page", "help", "legend", "position", "opening", "game"] as const;
export const SearchType = z.enum(SEARCH_TYPES);
export type SearchType = z.infer<typeof SearchType>;

/** Shortest and longest query (after trimming). */
export const SEARCH_Q_MIN = 2;
export const SEARCH_Q_MAX = 64;
/** Default result count (the 404 page) and the palette's maximum. */
export const SEARCH_LIMIT_DEFAULT = 4;
export const SEARCH_LIMIT_MAX = 10;
export const SEARCH_RESULTS_MAX = 30;

/** Trims, lower-cases and collapses whitespace: the form the ranking and the cache keys use. */
export function normaliseSearchQ(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

const searchQueryShape = {
  q: z.string().trim().min(SEARCH_Q_MIN).max(SEARCH_Q_MAX).transform(normaliseSearchQ),
  /** csv of SearchType; absent = every type the path allows. */
  types: z
    .string()
    .max(80)
    .optional()
    .transform((s) => (s ? s.split(",").map((t) => t.trim()) : undefined))
    .pipe(z.array(SearchType).min(1).max(SEARCH_TYPES.length).optional()),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT_MAX).default(SEARCH_LIMIT_DEFAULT),
};

/** GET /api/me/search query. */
export const SearchQuery = z.object(searchQueryShape);
export type SearchQuery = z.infer<typeof SearchQuery>;

/** GET /api/search query: the same, but `types=game` is a 400 (only a member's own path searches games). */
export const PublicSearchQuery = z.object(searchQueryShape).refine((v) => !v.types?.includes("game"), {
  message: "game results need a signed-in member (use /api/me/search)",
  path: ["types"],
});
export type PublicSearchQuery = z.infer<typeof PublicSearchQuery>;

export const SearchResult = z.object({
  type: SearchType,
  /** A slug, a ref or a static id; never a database id. */
  ref: z.string().min(1).max(80),
  title: z.string().max(120),
  subtitle: z.string().max(160),
  href: z.string().startsWith("/").max(200),
  /** Catalogue positions and openings only (the thumbnail board). */
  fen: z.string().max(100).optional(),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchResponse = z.object({ results: z.array(SearchResult).max(SEARCH_RESULTS_MAX) });
export type SearchResponse = z.infer<typeof SearchResponse>;
