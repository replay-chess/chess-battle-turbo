// The /games filter (phase-03 plan §4.9, §5.10): the URL is the state (`?q=&result=&tc=&moments=1&source=&sel=`).
//
// P4 (phase-04 plan §4.11) adds the source tab, `?source=replay|chesscom|lichess` (absent = All). It travels in the
// filter object (so the query keys, G1's query string and the URL carry it) but it is not one of the popover's
// filters: `isFiltered`, the chips, the Filter count and Clear All leave it alone.
//
// Client-safe and zod-free: the parsing (`gamesFilterOf`), the constants and the query string come from the zod-free
// contract module (@repo/contracts/http/plain), the same functions G1 and the RSC page use; this file adds the URL
// state (`sel`, the raw `moments` string) and the popover's chip and segment helpers.
import {
  GAMES_PAGE_LIMIT,
  GAMES_SEARCH_MAX,
  GAMES_SEARCH_MIN,
  GAME_RESULT_FILTERS,
  GAME_TC_FILTERS,
  gamesFilterOf,
  gamesFilterToSearch,
  type GamesFilter as BaseGamesFilter,
} from "@repo/contracts/http/plain";
import type { GameResultFilter, GameTcFilter } from "@repo/contracts/http/games";
import type { GameSourceWire } from "@repo/contracts/http/review";

/** G1's filter plus the P4 source tab and (P12) one arena's games, `?tournament=<slug>`. */
export type GamesFilter = BaseGamesFilter & { source?: GameSourceWire; tournament?: string };
export type { BaseGamesFilter, GameResultFilter, GameTcFilter, GameSourceWire };

export const RESULT_FILTERS = GAME_RESULT_FILTERS;
export const TC_FILTERS = GAME_TC_FILTERS;
export const SEARCH_MIN = GAMES_SEARCH_MIN;
export const SEARCH_MAX = GAMES_SEARCH_MAX;
/** Page size of G1. */
export const PAGE_LIMIT = GAMES_PAGE_LIMIT;

/** zod 4 `stringbool()` truthy strings (case-insensitive); everything else is "not set" for `moments`. */
const TRUTHY = new Set(["true", "1", "yes", "on", "y", "enabled"]);

export type SearchInput = URLSearchParams | Record<string, string | string[] | undefined>;

function read(sp: SearchInput, key: string): string | undefined {
  if (sp instanceof URLSearchParams) return sp.get(key) ?? undefined;
  const v = sp[key];
  return Array.isArray(v) ? v[0] : v;
}

/** The contract's GAME_SOURCES_WIRE, repeated here so this client module stays zod-free (filter.test.ts pins it). */
export const SOURCES = ["replay", "chesscom", "lichess"] as const satisfies readonly GameSourceWire[];

/** A known source tab, or undefined (an unknown value is All, as G1 would 400 it). */
export function sourceOf(raw: string | undefined | null): GameSourceWire | undefined {
  return raw && (SOURCES as readonly string[]).includes(raw) ? (raw as GameSourceWire) : undefined;
}

/** The normalised filter of raw query values: the contract's `gamesFilterOf()` after reading `moments` as G1 does. */
export function filterOf(raw: { q?: string; result?: string; tc?: string; moments?: string | boolean; source?: string; tournament?: string }): GamesFilter {
  const moments = typeof raw.moments === "boolean" ? raw.moments : TRUTHY.has((raw.moments ?? "").trim().toLowerCase());
  const base: GamesFilter = gamesFilterOf({ q: raw.q, result: raw.result, tc: raw.tc, moments });
  const source = sourceOf(raw.source);
  const tournament = tournamentOf(raw.tournament);
  return { ...base, ...(source ? { source } : {}), ...(tournament ? { tournament } : {}) };
}

/** P12: a tournament slug (kebab case, ≤ 80 chars, as lib/services/analysis/archive.ts `withTournament` reads it). */
export function tournamentOf(raw: string | undefined | null): string | undefined {
  const slug = (raw ?? "").trim().toLowerCase();
  return slug.length > 0 && slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? slug : undefined;
}

export type ArchiveUrlState = {
  filter: GamesFilter;
  /** The search box text as typed (may be 1 character, which the filter ignores). */
  text: string;
  /** `?sel=`: the selected row. */
  sel: string | null;
};

/** Parses `/games?…` (the RSC searchParams or the client's URLSearchParams). */
export function parseArchiveSearch(sp: SearchInput): ArchiveUrlState {
  const text = (read(sp, "q") ?? "").slice(0, SEARCH_MAX);
  const filter = filterOf({
    q: text,
    result: read(sp, "result"),
    tc: read(sp, "tc"),
    moments: read(sp, "moments"),
    source: read(sp, "source"),
    tournament: read(sp, "tournament"),
  });
  const sel = read(sp, "sel");
  return { filter, text, sel: sel && /^[a-z0-9]{1,64}$/i.test(sel) ? sel : null };
}

/** The query string of a filter in canonical form (no leading `?`); `source`, then `sel` last. Inverse of parseArchiveSearch. */
export function archiveSearch(filter: GamesFilter, sel?: string | null): string {
  const q = new URLSearchParams(gamesFilterToSearch(filter));
  if (filter.source) q.set("source", filter.source);
  if (filter.tournament) q.set("tournament", filter.tournament);
  if (sel) q.set("sel", sel);
  return q.toString();
}

/** G1's query string for a filter, cursor and limit (the same keys as the page URL). */
export function g1Search(filter: GamesFilter, cursor: string | null, limit: number = PAGE_LIMIT): string {
  const q = new URLSearchParams(archiveSearch(filter));
  if (cursor) q.set("cursor", cursor);
  q.set("limit", String(limit));
  return q.toString();
}

/**
 * The query-key form of a filter for `qk.games.list(…)` / counts: scalar values only (the key factory's `norm()`
 * takes a flat record), lists as canonical csv. Two equal filters always give equal keys.
 */
export function keyFilter(filter: GamesFilter): { q?: string; result?: string; tc?: string; moments?: boolean; source?: string; tournament?: string } {
  return {
    ...(filter.tournament ? { tournament: filter.tournament } : {}),
    q: filter.q,
    result: filter.result?.length ? filter.result.join(",") : undefined,
    tc: filter.tc?.length ? filter.tc.join(",") : undefined,
    moments: filter.moments ? true : undefined,
    source: filter.source,
  };
}

export function sameFilter(a: GamesFilter, b: GamesFilter): boolean {
  return archiveSearch(a) === archiveSearch(b);
}

/** Search or a popover filter is set (the source tab is not a filter: a tab with no games has its own empty copy). */
export function isFiltered(filter: GamesFilter): boolean {
  return gamesFilterToSearch(filter) !== "";
}

/** The filter on another source tab (null = All); every other filter is kept. */
export function withSource(filter: GamesFilter, source: GameSourceWire | null): GamesFilter {
  const next: GamesFilter = { ...filter };
  if (source) next.source = source;
  else delete next.source;
  return next;
}

/** The filter without its source tab: what the archive telemetry reports (the tab is not a filter dimension). */
export function withoutSource(filter: GamesFilter): GamesFilter {
  return withSource(filter, null);
}

/** Filter dimensions in use (search, result, time control, moments): `filters_active` of the archive events. */
export function activeDimensions(filter: GamesFilter): number {
  return (filter.q ? 1 : 0) + (filter.result?.length ? 1 : 0) + (filter.tc?.length ? 1 : 0) + (filter.moments ? 1 : 0);
}

const RESULT_LABEL: Record<GameResultFilter, string> = { win: "Wins", loss: "Losses", draw: "Draws" };
const TC_LABEL: Record<GameTcFilter, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid", classical: "Classical" };

export function resultFilterLabel(r: GameResultFilter): string {
  return RESULT_LABEL[r];
}
export function tcFilterLabel(tc: GameTcFilter): string {
  return TC_LABEL[tc];
}

export type FilterChip = { id: string; label: string; without: GamesFilter };

/** The removable chips of the popover (search is not a chip: it has its own field). */
export function filterChips(filter: GamesFilter): FilterChip[] {
  const chips: FilterChip[] = [];
  for (const r of filter.result ?? []) {
    const rest = (filter.result ?? []).filter((x) => x !== r);
    chips.push({ id: `result:${r}`, label: RESULT_LABEL[r], without: withList(filter, "result", rest) });
  }
  for (const tc of filter.tc ?? []) {
    const rest = (filter.tc ?? []).filter((x) => x !== tc);
    chips.push({ id: `tc:${tc}`, label: TC_LABEL[tc], without: withList(filter, "tc", rest) });
  }
  if (filter.moments) {
    const { moments: _drop, ...rest } = filter;
    void _drop;
    chips.push({ id: "moments", label: "With Moments", without: rest });
  }
  if (filter.tournament) {
    const { tournament: _t, ...rest } = filter;
    void _t;
    chips.push({ id: "tournament", label: "This Tournament", without: rest });
  }
  return chips;
}

/** The count on the Filter button: one per chip. */
export function activeFilterCount(filter: GamesFilter): number {
  return filterChips(filter).length;
}

function withList<K extends "result" | "tc">(filter: GamesFilter, key: K, list: NonNullable<GamesFilter[K]>): GamesFilter {
  const next: GamesFilter = { ...filter };
  if (list.length) (next[key] as GamesFilter[K]) = list;
  else delete next[key];
  return next;
}

/** The Result segment: "all" or one result (the Segmented control picks one; a URL may carry several). */
export type ResultSegment = "all" | GameResultFilter;

export function resultSegmentOf(filter: GamesFilter): ResultSegment {
  return filter.result?.length === 1 ? filter.result[0]! : "all";
}

export function withResultSegment(filter: GamesFilter, seg: ResultSegment): GamesFilter {
  return withList(filter, "result", seg === "all" ? [] : [seg]);
}

export function withTc(filter: GamesFilter, tc: readonly GameTcFilter[]): GamesFilter {
  return withList(filter, "tc", TC_FILTERS.filter((t) => tc.includes(t)));
}

export function withMoments(filter: GamesFilter, on: boolean): GamesFilter {
  const next: GamesFilter = { ...filter };
  if (on) next.moments = true;
  else delete next.moments;
  return next;
}

/** Search text → filter (1 character is ignored, as the server does). */
export function withSearch(filter: GamesFilter, text: string): GamesFilter {
  const next: GamesFilter = { ...filter };
  const q = text.trim();
  if (q.length >= SEARCH_MIN) next.q = q.slice(0, SEARCH_MAX);
  else delete next.q;
  return next;
}

/** Clear All in the popover keeps the search (it has its own Clear) and the source tab. */
export function clearedFilters(filter: GamesFilter): GamesFilter {
  const next: GamesFilter = {};
  if (filter.q) next.q = filter.q;
  if (filter.source) next.source = filter.source;
  return next;
}
