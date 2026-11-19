"use client";

/**
 * OpeningsSearch (P8 plan S9, §5.3 "S9 openings catalogue", §8.9): the client island of `/openings` and
 * `/openings/eco/<letter>` — the search field, the ECO family chips, the count line and the grid of opening cards.
 *
 * - **Browse** (no query): the static page's first 48 cards arrive as `initial` (in the HTML, no request); "Load More"
 *   pages through CAT-3 with `useInfiniteQuery` on `qk.catalog.openings({family, v})`. A cursor minted for another
 *   catalogue version answers 400 `cursor_stale`: the island restarts at page 1 from the API.
 * - **Search** (≥ 2 characters, debounced 200 ms, normalised on the client so the CDN sees one URL per query): CAT-3
 *   `?q=` on `[...qk.catalog.openings({q, family, v}), "search"]`, previous results kept while the next query runs
 *   (`placeholderData`), stale requests aborted. One capped page (the best 48): "Showing the 48 best matches".
 * - States (S9): `default`, `family`, `searching`, `results`, `no_results`, `loading_more`, `more_error`,
 *   `rate_limited` (P1's RetryCountdown inline on a 429; never a toast).
 * - `?q=` lives in the URL through `history.replaceState` (no navigation request); the server never reads it.
 *
 * Board thumbnails: the catalogue draws 48+ boards, so each card's board is a few `<use>` references into one shared
 * sprite (`OpeningBoardSprite`, once per page: the 12 piece images, the two square colours and the start position):
 * the start board, its vacated squares covered, the moved pieces drawn (`boardDiff`). Measured: MiniBoardClient's
 * markup is 8.4 KB a board (403 KB for 48, over the §9.4 `/openings` HTML budget of 200 KB); a sprite board is about
 * 0.3 KB. Colours, piece images and inset are the kit's (`og/board-svg.ts`); the card has `OpeningCard`'s look
 * with shorter markup (see `CatalogueOpeningCard`).
 */
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { OpeningsData, type Letter, type OpeningCard as OpeningCardData } from "@repo/contracts/http/catalog";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { classifyQuery, normaliseQuery, SEARCH_LIMIT } from "@/lib/catalog/openings";
import { cn } from "@/lib/utils";
import { FamilyChips } from "./FamilyChips";
import { boardModel, BOARD_COLORS_CSS, pieceHref, PIECE_INSET, type PieceCode } from "./og/board-svg";
import { trackLearn } from "./openings-telemetry";
import { SearchField } from "./SearchField";

export type OpeningsPageData = { items: OpeningCardData[]; nextCursor: string | null; total: number };

export type OpeningsSearchProps = {
  /** The catalogue version the static page was built with (every JSON URL carries it). */
  v: string;
  /** `null` on `/openings` (all families), the letter on `/openings/eco/<letter>`. */
  family: Letter | null;
  /** The static page's first page (browse order, 48 cards). */
  initial: OpeningsPageData;
};

export const SEARCH_DEBOUNCE_MS = 200;
export const MIN_QUERY_CHARS = 2;
const HOUR_MS = 60 * 60_000;

/** The query as sent: normalised (§8.9) and only when it has at least 2 characters; else null (no search). */
export function searchQueryOf(raw: string): string | null {
  const q = normaliseQuery(raw).slice(0, 64);
  return q.length >= MIN_QUERY_CHARS ? q : null;
}

/** The count line of the header row. */
export function countLine(opts: { searching: boolean; results: number; total: number; pending?: boolean }): string {
  // The first search of a query has no answer yet: the browse grid stays on screen, so no count is claimed for it.
  if (opts.searching && opts.pending) return "Searching…";
  if (opts.searching) {
    if (opts.results >= SEARCH_LIMIT) return `Showing the ${SEARCH_LIMIT} best matches. Refine your search.`;
    return `${opts.results} ${opts.results === 1 ? "match" : "matches"}`;
  }
  return `${opts.total.toLocaleString("en-US")} ${opts.total === 1 ? "opening" : "openings"}`;
}

/**
 * The search's query key. Never the browse key: with no query yet, `{q: undefined}` would hash like the browse entry,
 * and `keepPreviousData` would then carry the browse pages (`{pages, pageParams}`, no `items`) into the first search,
 * which showed an empty grid and "0 matches" until the answer (FIX-2, round-2 R2-2). The `"search"` segment keeps the
 * catalogue prefix, so a purge of `["catalog", "openings"]` still reaches it.
 */
export function searchKeyOf(q: string | null, family: Letter | null, v: string) {
  return [...qk.catalog.openings({ q: q ?? undefined, family: family ?? undefined, v }), "search"] as const;
}

/** The browse grid's query key (CAT-3 pages, no query). */
export function browseKeyOf(family: Letter | null, v: string) {
  return qk.catalog.openings({ family: family ?? undefined, v });
}

/** True for CAT-3's 400 `validation_failed {fields.cursor: "cursor_stale"}`. */
export function isStaleCursor(err: unknown): boolean {
  return isApiError(err) && err.code === "validation_failed" && err.fields?.cursor === "cursor_stale";
}

async function fetchPage(opts: { q?: string; family: Letter | null; v: string; cursor?: string | null; signal?: AbortSignal }): Promise<OpeningsPageData> {
  const { data, meta } = await api(endpoints.openings, {
    query: { q: opts.q, family: opts.family ?? undefined, cursor: opts.cursor ?? undefined, v: opts.v },
    schema: process.env.NODE_ENV === "production" ? undefined : OpeningsData,
    signal: opts.signal,
  });
  const total = typeof meta?.total === "number" ? meta.total : 0;
  const nextCursor = typeof meta?.nextCursor === "string" ? meta.nextCursor : null;
  return { items: data as OpeningCardData[], nextCursor, total };
}

function readUrlQuery(): string {
  try {
    return new URLSearchParams(window.location.search).get("q") ?? "";
  } catch {
    return "";
  }
}

function writeUrlQuery(q: string): void {
  try {
    const url = new URL(window.location.href);
    if (q) url.searchParams.set("q", q);
    else url.searchParams.delete("q");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  } catch {
    // The URL is a convenience; the search works without it.
  }
}

export function OpeningsSearch({ v, family, initial }: OpeningsSearchProps) {
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  const [restarted, setRestarted] = useState(false);
  const lastTracked = useRef<string | null>(null);

  // Restore `?q=` once after hydration (the static HTML is always the browse state).
  useEffect(() => {
    const fromUrl = readUrlQuery();
    if (fromUrl) {
      setText(fromUrl);
      setDebounced(fromUrl);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(text), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [text]);

  const q = searchQueryOf(debounced);
  useEffect(() => writeUrlQuery(debounced.trim()), [debounced]);

  const search = useQuery({
    queryKey: searchKeyOf(q, family, v),
    queryFn: ({ signal }) => fetchPage({ q: q ?? undefined, family, v, signal }),
    enabled: q !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    retry: false,
    meta: { object: "openings" },
  });

  const browseKey = browseKeyOf(family, v);
  const browse = useInfiniteQuery({
    queryKey: restarted ? [...browseKey, "restart"] : browseKey,
    queryFn: ({ pageParam, signal }) => fetchPage({ family, v, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: OpeningsPageData) => last.nextCursor,
    initialData: restarted ? undefined : { pages: [initial], pageParams: [null] },
    staleTime: Infinity,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    retry: false,
    meta: { object: "openings" },
  });

  // A cursor from another catalogue version: start again at page 1 from the API (once).
  const staleMore = browse.isFetchNextPageError && isStaleCursor(browse.error);
  useEffect(() => {
    if (staleMore && !restarted) setRestarted(true);
  }, [staleMore, restarted]);

  const searching = q !== null;
  const results = search.data?.items ?? [];
  const pages = browse.data?.pages ?? [initial];
  const browseItems = dedupe(pages.flatMap((p) => p.items));
  const total = pages[0]?.total ?? initial.total;

  // openings_searched: once per settled query (the debounce already happened), the query's length only.
  useEffect(() => {
    if (!q || !search.isSuccess || search.isPlaceholderData) return;
    const key = `${family ?? ""}|${q}`;
    if (lastTracked.current === key) return;
    lastTracked.current = key;
    trackLearn("openings_searched", {
      q_len: Math.min(64, q.length),
      kind: classifyQuery(q).kind,
      family: family,
      results: Math.min(SEARCH_LIMIT, search.data.items.length),
    });
  }, [q, family, search.isSuccess, search.isPlaceholderData, search.data]);

  const clear = () => {
    setText("");
    setDebounced("");
  };

  const busy = searching && search.isFetching;
  // Plan S9 `searching`: the previous results stay until the answer lands. Before the first search answers, the
  // previous results are the browse grid (keepPreviousData only keeps an earlier search's answer).
  const pending = searching && search.data === undefined && !search.isError;
  const shown = searching && !pending ? results : browseItems;
  const noResults = searching && search.isSuccess && !search.isPlaceholderData && results.length === 0;
  const searchLimited = searching && search.isError && isApiError(search.error) && search.error.code === "rate_limited";
  const moreLimited = browse.isFetchNextPageError && isApiError(browse.error) && browse.error.code === "rate_limited";
  const moreFailed = browse.isFetchNextPageError && !moreLimited && !staleMore;
  const searchFailed = searching && search.isError && !searchLimited;

  return (
    <div className="flex flex-col gap-5" data-testid="openings-search" data-state={stateOf({ searching, busy, noResults, family })}>
      <OpeningBoardSprite />
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          label="Search openings"
          placeholder="Search openings"
          value={text}
          onChange={setText}
          onClear={clear}
          busy={busy}
          className="max-w-[320px]"
          data-testid="openings-search-field"
        />
        <div
          className="contents"
          onClickCapture={(e) => {
            const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-testid^='family-chip-']");
            const letter = chip?.dataset.testid?.slice("family-chip-".length);
            if (letter && letter !== "all" && /^[a-e]$/.test(letter)) trackLearn("openings_family_selected", { family: letter as Letter });
          }}
        >
          <FamilyChips current={family} />
        </div>
        <span className="ml-auto font-mono text-ui text-cb-text-soft tabbar:ml-0 tabbar:w-full" role="status" data-testid="openings-count">
          {countLine({ searching, pending, results: results.length, total })}
        </span>
      </div>

      {searchLimited ? <RetryCountdown error={search.error} onReady={() => search.refetch()} routeId="catalog.openings.list" data-testid="openings-rate-limited" /> : null}
      {searchFailed ? (
        <p className="m-0 text-ui text-cb-bad" role="alert" data-testid="openings-search-error">
          Couldn&apos;t search the openings.{" "}
          <Button variant="text" size="sm" onClick={() => search.refetch()}>
            Try Again
          </Button>
        </p>
      ) : null}

      {noResults ? (
        <EmptyState
          size="card"
          title={`No opening matches “${debounced.trim()}”`}
          body="Try an ECO code like C50, a few moves like e4 e5 Nf3, or part of a name."
          primary={
            <Button variant="secondary" onClick={clear} data-testid="openings-clear">
              Clear Search
            </Button>
          }
          data-testid="openings-empty"
        />
      ) : (
        <ul
          className={cn(
            "m-0 grid list-none grid-cols-5 gap-3 p-0 narrow:grid-cols-3 tabbar:grid-cols-1 tabbar:gap-2 tablet-portrait:grid-cols-2 tablet-portrait:gap-3",
            busy && "opacity-70 transition-opacity",
          )}
          aria-label={searching ? "Search results" : "Openings"}
          aria-busy={busy || undefined}
          data-testid="openings-grid"
        >
          {shown.map((o) => (
            <li key={o.slug} className="min-w-0">
              <CatalogueOpeningCard opening={o} />
            </li>
          ))}
        </ul>
      )}

      {!searching && browse.hasNextPage ? (
        <div className="flex flex-col items-center gap-2 pb-2">
          <Button
            variant="secondary"
            size="lg"
            loading={browse.isFetchingNextPage}
            loadingLabel="Loading"
            onClick={() => void browse.fetchNextPage()}
            data-testid="openings-load-more"
          >
            Load More
          </Button>
          {moreFailed ? (
            <p className="m-0 text-ui text-cb-bad" role="alert" data-testid="openings-more-error">
              Couldn&apos;t load more.{" "}
              <Button variant="text" size="sm" onClick={() => void browse.fetchNextPage()}>
                Try Again
              </Button>
            </p>
          ) : null}
          {moreLimited ? <RetryCountdown error={browse.error} onReady={() => void browse.fetchNextPage()} routeId="catalog.openings.list" data-testid="openings-more-rate-limited" /> : null}
        </div>
      ) : null}
    </div>
  );
}

function stateOf(s: { searching: boolean; busy: boolean; noResults: boolean; family: Letter | null }): string {
  if (s.noResults) return "no_results";
  if (s.searching) return s.busy ? "searching" : "results";
  return s.family ? "family" : "default";
}

function dedupe(items: OpeningCardData[]): OpeningCardData[] {
  const seen = new Set<string>();
  return items.filter((o) => (seen.has(o.slug) ? false : (seen.add(o.slug), true)));
}

// ── the card and its sprite board ───────────────────────────────────────────────────────────────────────────────

const PIECES: readonly PieceCode[] = ["wk", "wq", "wr", "wb", "wn", "wp", "bk", "bq", "br", "bb", "bn", "bp"];
/** Sprite ids (short on purpose: they repeat in every card). */
const ID = { board: "ob", light: "obl", dark: "obd", piece: (p: PieceCode) => `o${p}` } as const;
const START_PLACEMENT = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

type Placed = { col: number; row: number; piece: PieceCode };

/** The pieces of a placement by `col,row` (White at the bottom). */
function placedOf(placement: string): Map<string, Placed> {
  const map = new Map<string, Placed>();
  for (const p of boardModel(placement, { orientation: "w" }).pieces) map.set(`${p.col},${p.row}`, { col: p.col, row: p.row, piece: p.piece });
  return map;
}

const START = placedOf(START_PLACEMENT);

/**
 * A position as a difference from the start position, which the sprite draws once: every start square whose piece
 * has gone (or changed) is covered with its own square colour, then every piece not in its start place is drawn. An
 * opening a few moves deep is ~10 references instead of 64 squares and ~30 images.
 */
export function boardDiff(placement: string): { covers: { col: number; row: number; dark: boolean }[]; pieces: Placed[] } {
  const now = placedOf(placement);
  const covers: { col: number; row: number; dark: boolean }[] = [];
  const pieces: Placed[] = [];
  for (const [key, was] of START) {
    if (now.get(key)?.piece !== was.piece) covers.push({ col: was.col, row: was.row, dark: (was.col + was.row) % 2 === 1 });
  }
  for (const [key, p] of now) if (START.get(key)?.piece !== p.piece) pieces.push(p);
  return { covers, pieces };
}

/** The 32 dark squares as one path (White at the bottom: a1, the bottom-left square, is dark). */
export function darkSquaresPath(): string {
  let d = "";
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) if ((row + col) % 2 === 1) d += `M${col} ${row}h1v1h-1z`;
  return d;
}

/**
 * The shared definitions, once per page (an invisible 0×0 SVG): the 12 piece images, the two square colours and the
 * start position. Each card board references them with `<use>`; the colours are the kit's CSS variables, so both
 * themes work.
 */
export function OpeningBoardSprite() {
  const size = 1 - 2 * PIECE_INSET;
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" className="pointer-events-none absolute size-0 overflow-hidden" data-testid="opening-board-sprite">
      <defs>
        {PIECES.map((p) => (
          <image key={p} id={ID.piece(p)} href={pieceHref(p)} x={PIECE_INSET} y={PIECE_INSET} width={size} height={size} />
        ))}
        <rect id={ID.light} width="1" height="1" style={{ fill: BOARD_COLORS_CSS.light }} />
        <rect id={ID.dark} width="1" height="1" style={{ fill: BOARD_COLORS_CSS.dark }} />
        <g id={ID.board}>
          <rect width="8" height="8" style={{ fill: BOARD_COLORS_CSS.light }} />
          <path d={darkSquaresPath()} style={{ fill: BOARD_COLORS_CSS.dark }} />
          {[...START.values()].map((p) => (
            <use key={`${p.col},${p.row}`} href={`#${ID.piece(p.piece)}`} x={p.col} y={p.row} />
          ))}
        </g>
      </defs>
    </svg>
  );
}

/**
 * A catalogue thumbnail from the sprite (White at the bottom, the opening's final position). Decorative: the card's
 * link text names the opening, so the board is `aria-hidden` (and its markup stays minimal: it repeats 48+ times).
 */
export function SpriteBoard({ placement }: { placement: string }) {
  const { covers, pieces } = boardDiff(placement);
  return (
    <svg viewBox="0 0 8 8" aria-hidden="true" shapeRendering="crispEdges" className="block aspect-square w-full">
      <use href={`#${ID.board}`} />
      {covers.map((c) => (
        <use key={`c${c.col}${c.row}`} href={`#${c.dark ? ID.dark : ID.light}`} x={c.col} y={c.row} />
      ))}
      {pieces.map((p) => (
        <use key={`p${p.col}${p.row}`} href={`#${ID.piece(p.piece)}`} x={p.col} y={p.row} />
      ))}
    </svg>
  );
}

/**
 * `OpeningCard`'s look (components/learn/OpeningCard.tsx) with the sprite board and the shortest markup that keeps it:
 * the ECO code is a plain span styled as the kit's `Tag` (the Tag component's class list is ~280 bytes, ×48), and the
 * code also rides on the link as `data-eco`.
 */
export function CatalogueOpeningCard({ opening: o }: { opening: OpeningCardData }) {
  return (
    <Link
      href={`/openings/${o.slug}`}
      className="flex flex-col gap-2 border border-cb-border bg-cb-surface p-3 text-cb-text no-underline hover:bg-cb-fill tabbar:flex-row tabbar:items-center tabbar:gap-3"
      data-testid="opening-card"
      data-slug={o.slug}
      data-eco={o.eco}
    >
      <span className="w-[min(100%,22vh)] tabbar:w-14 tabbar:shrink-0">
        <SpriteBoard placement={o.placement} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-start justify-between gap-1.5">
          <span className="text-body font-medium">{o.name}</span>
          <span className={ECO_TAG}>{o.eco}</span>
        </span>
        <span className="truncate font-mono text-xs text-cb-text-soft" data-testid="opening-line">
          {o.line}
        </span>
      </span>
    </Link>
  );
}

/** The kit `Tag`'s neutral outline look (components/ui/tag.tsx), as one short class list. */
const ECO_TAG = "shrink-0 border border-cb-border-strong px-1.5 py-0.5 font-mono text-2xs font-medium tracking-label text-cb-text-soft uppercase";
