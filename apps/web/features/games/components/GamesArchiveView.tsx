"use client";

// My games (plan §4.9; DR/V3GamesArchive*.dc.html). The presentational screen: it owns only UI state (the filter
// draft and popover, the search box, the "refreshing" hairline delay) and renders every design state from props, so
// the real route (GamesArchiveScreen: URL + TanStack Query + socket) and the /dev/ui/games demo (fixtures) share it.
//
// States: `loading` (9 ghost rows + aside placeholder), `default`, `filters_open`, `empty` (no games at all),
// `empty` filtered ("No games match 'pawnstorm'."), `error` (Banner + Try Again).
//
// P4 slots (phase-04 plan §4.11): the source tabs under the header (`sourceTabs`, null = no row), the
// `import_running` banner across the top of the list card (`importBanner`), the per-source empty copy ("No Chess.com
// games yet. They appear here as they import.") and the empty state's "Import from Chess.com" (`importHref`).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { sourceEmptyCopy } from "@/components/accounts/copy";
import { TABBAR_MQ, TABLET_PORTRAIT_MQ } from "@/lib/layout/media-queries";
import { cn } from "@/lib/utils";
import { isSearchShortcut } from "../model/keys";
import { clearedFilters, isFiltered, type GameSourceWire, type GamesFilter } from "../model/filter";
import type { GameRowDTO } from "../model/rows";
import type { ImportBannerModel, SourceTab } from "../model/sources";
import { ArchiveHeaderFrame } from "./ArchiveHeaderFrame";
import { AsideSkeleton, GhostRows } from "./ArchiveSkeleton";
import { FilterControl } from "./FilterControl";
import { GameAside } from "./GameAside";
import { GameList, type GameListProps } from "./GameList";
import { ImportBanner } from "./ImportBanner";
import { CARD, GRID, GRID_SINGLE, PAGE } from "./layout";
import { SearchField } from "./SearchField";
import { SourceTabs } from "./SourceTabs";

/** The hairline over a list that is refetching for a new filter shows only after this delay (plan §5.10). */
export const REFRESH_HAIRLINE_DELAY_MS = 200;

export type ArchivePhase = "loading" | "ready" | "error";

export type GamesArchiveViewProps = {
  filter: GamesFilter;
  /** The search box text (may differ from filter.q while debouncing, or be 1 character). */
  searchText: string;
  onSearchText: (text: string) => void;
  onApplyFilter: (filter: GamesFilter) => void;
  phase: ArchivePhase;
  rows: GameRowDTO[];
  /** A new filter is loading while the previous rows stay (keepPreviousData). */
  refreshing: boolean;
  /** `meta.counts.all` (every finished game); null when unknown. */
  totalAll: number | null;
  hasNext: boolean;
  loadingNext: boolean;
  nextFailed: boolean;
  onLoadNext: () => void;
  onRetryNext: () => void;
  onRetry: () => void;
  /** The popover's draft and its live count (owned by the screen, which runs the count query). */
  draftCount: number | null;
  draftCounting: boolean;
  onDraftChange: (draft: GamesFilter | null) => void;
  selectedRef: string | null;
  /**
   * fix-r13 item 1: the `?sel=` game read by ref when it is not among the loaded rows (`inFilter`: the current filter
   * shows it further down; false: outside it). Null/absent: none (or not the viewer's game).
   */
  selectedExtra?: { row: GameRowDTO; inFilter: boolean } | null;
  onSelect: (ref: string) => void;
  /** Keyboard (Enter, C), double-click or a phone tap: navigate to the review or Compare. */
  onOpen: (row: GameRowDTO, target: "review" | "compare") => void;
  /** The aside's links navigate themselves; this only records the click. */
  onFollow: (row: GameRowDTO, target: "review" | "compare") => void;
  /** Row selection dwell / Open Review hover: prefetch the review route. */
  onIntent?: (row: GameRowDTO) => void;
  reviewHref: (ref: string) => string;
  compareHref: (ref: string) => string;
  /** The empty state's primary. */
  playHref: string;
  /** Demo: open the filter popover on mount (`filters_open`). */
  defaultFiltersOpen?: boolean;
  /** P4: the source tabs (null or absent: no tab row). */
  sourceTabs?: SourceTab[] | null;
  onPickSource?: (source: GameSourceWire | null) => void;
  /** P4: the `import_running` banner (null: none). */
  importBanner?: ImportBannerModel | null;
  /** P4: the empty state's "Import from Chess.com" and the provider tabs' link target (null: import is off). */
  importHref?: string | null;
  /** P4: providers the member linked (a provider tab's empty copy says "They appear here as they import"). */
  linkedProviders?: readonly ("chesscom" | "lichess")[];
  /**
   * P10 (phase-10 plan §4.1 "Games: bulk mode", WP1; `account-v3` + member): the [Select]/[Done] toggle beside the
   * filter, the "N selected" toolbar above the list (null outside bulk mode) and the list's multi-select.
   */
  bulk?: { toggle: React.ReactNode; toolbar: React.ReactNode | null; multi: GameListProps["multi"] } | null;
};

/** The archive's listbox id (its options are `${GAMES_LIST_ID}-<ref>`, GameRow gameOptionId). */
export const GAMES_LIST_ID = "games-list";

export function GamesArchiveView(props: GamesArchiveViewProps) {
  const { filter, phase, rows, refreshing, selectedRef, onSelect, onOpen } = props;
  // One archive per page, so a fixed id: the listbox's id, its options' ids and aria-activedescendant must agree between
  // the server's HTML and every client render. With React's useId they did not always (REGRESSION-6, games-archive.spec
  // in the full run, also on the Phase 5 tip: the listbox kept the server's `games-_R_2nq…` while the client wrote
  // `aria-activedescendant="games-_R_lu…-<ref>"`, an id no option had; regression: games-list-stable-ids).
  const listId = GAMES_LIST_ID;
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Filter popover + draft. The draft starts as the applied filter each time the popover opens.
  const [filtersOpen, setFiltersOpen] = useState(Boolean(props.defaultFiltersOpen));
  const [draft, setDraft] = useState<GamesFilter>(filter);
  const openFilters = (open: boolean) => {
    setFiltersOpen(open);
    if (open) setDraft(filter);
    props.onDraftChange(open ? filter : null);
  };
  const editDraft = (next: GamesFilter) => {
    setDraft(next);
    props.onDraftChange(next);
  };
  // The demo opens the popover on mount: tell the screen the draft once.
  const announcedDraft = useRef(false);
  useEffect(() => {
    if (announcedDraft.current || !props.defaultFiltersOpen) return;
    announcedDraft.current = true;
    props.onDraftChange(filter);
  }, [props, filter]);

  // The "refreshing" hairline appears only when the refetch takes longer than 200 ms.
  const [hairline, setHairline] = useState(false);
  useEffect(() => {
    if (!refreshing) {
      setHairline(false);
      return;
    }
    const t = setTimeout(() => setHairline(true), REFRESH_HAIRLINE_DELAY_MS);
    return () => clearTimeout(t);
  }, [refreshing]);

  // F focuses the search from anywhere on the page (not inside fields, dialogs or the listbox, which maps it itself).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSearchShortcut(e)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selectedIndex = selectedRef ? rows.findIndex((r) => r.ref === selectedRef) : -1;
  const extra = selectedIndex < 0 && selectedRef && props.selectedExtra?.row.ref === selectedRef ? props.selectedExtra : null;
  const selectedRow = selectedIndex >= 0 ? rows[selectedIndex]! : extra ? extra.row : (rows[0] ?? null);
  // The linked game further down (or outside the filter): no list row is marked as the previewed one.
  const listIndex = selectedIndex >= 0 ? selectedIndex : extra ? -1 : rows.length ? 0 : -1;
  const asideNote = extra ? (extra.inFilter ? "Further down your list." : "Not in the current filter.") : null;

  const filtered = isFiltered(filter);
  const noGamesAtAll = phase === "ready" && rows.length === 0 && !filtered && (props.totalAll ?? 0) === 0;
  // A source tab with no games (and no other filter) has its own copy, not "No games match".
  const emptySource = phase === "ready" && rows.length === 0 && !filtered && !noGamesAtAll && Boolean(filter.source);
  const noMatches = phase === "ready" && rows.length === 0 && !noGamesAtAll && !emptySource;
  const state =
    phase === "loading"
      ? "loading"
      : phase === "error"
        ? "error"
        : noGamesAtAll
          ? "empty"
          : emptySource
            ? "empty_source"
            : noMatches
              ? "empty_filtered"
              : filtersOpen
                ? "filters_open"
                : props.importBanner
                  ? "import_running"
                  : "default";
  const panelId = `${listId}-panel`;
  const tabs =
    props.sourceTabs && props.sourceTabs.length ? (
      <SourceTabs tabs={props.sourceTabs} current={filter.source} panelId={panelId} onPick={(s) => props.onPickSource?.(s)} />
    ) : null;
  const panelProps = tabs
    ? { id: panelId, role: "tabpanel" as const, "aria-labelledby": `${panelId}-tab-${filter.source ?? "all"}` }
    : {};
  const banner = props.importBanner ? <ImportBanner model={props.importBanner} /> : null;

  const header = (
    <ArchiveHeaderFrame
      search={<SearchField value={props.searchText} onChange={props.onSearchText} inputRef={searchRef} />}
      filter={
        <FilterControl
          applied={filter}
          open={filtersOpen}
          onOpenChange={openFilters}
          draft={draft}
          onDraftChange={editDraft}
          onApply={(next) => {
            setFiltersOpen(false);
            props.onDraftChange(null);
            props.onApplyFilter(next);
          }}
          draftCount={props.draftCount}
          draftCounting={props.draftCounting}
        />
      }
    />
  );
  const bulkToggle = props.bulk?.toggle ?? null;

  if (noGamesAtAll) {
    return (
      <div data-rc-lock="" className={PAGE} data-testid="games-archive" data-state={state}>
        {header}
        {tabs}
        <div className={GRID_SINGLE} {...panelProps}>
          <section aria-label="Games" className={cn(CARD, "flex flex-col")}>
            {banner}
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center" data-testid="games-empty">
              <h2 className="font-serif text-[2rem]/[1.1] font-normal tracking-[-0.01em] text-cb-text">No games yet</h2>
              <p className="m-0 max-w-[380px] text-body text-cb-text-soft">
                {props.importHref
                  ? "Play or import games. Every game you finish gets a coach review here."
                  : "Play a game and the coach reviews it here."}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link href={props.playHref} className={buttonVariants({ variant: "primary" })} data-testid="games-empty-play">
                  Play a Game
                </Link>
                {props.importHref ? (
                  <Link href={props.importHref} className={buttonVariants({ variant: "secondary" })} data-testid="games-empty-import">
                    Import from Chess.com
                  </Link>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div data-rc-lock="" className={PAGE} data-testid="games-archive" data-state={state}>
      {header}
      {/* Bulk mode is desktop and iPad only (phase-10 plan §4.1): phones keep the tap-to-review list. */}
      {bulkToggle ? <div className="flex justify-end px-1 pb-2 [@media(max-width:600px)]:hidden">{bulkToggle}</div> : null}
      {tabs}
      <div className={GRID} {...panelProps}>
        <section aria-label="Games" className={cn(CARD, "relative flex flex-col")} aria-busy={phase === "loading" || undefined}>
          {banner}
          {props.bulk?.toolbar ?? null}
          {hairline ? (
            <span
              aria-hidden="true"
              data-testid="games-refreshing"
              className="absolute top-0 left-0 z-10 h-0.5 animate-rc-hair bg-cb-accent motion-reduce:w-[70%] motion-reduce:animate-none"
            />
          ) : null}
          {phase === "error" ? (
            <Banner
              tone="bad"
              live="assertive"
              className="m-3"
              data-testid="games-error"
              action={
                <Button variant="secondary" size="sm" onClick={props.onRetry}>
                  Try Again
                </Button>
              }
            >
              Couldn’t load your games.
            </Banner>
          ) : null}
          {phase === "loading" ? (
            <>
              <span className="sr-only" role="status">
                Loading your games…
              </span>
              <GhostRows />
            </>
          ) : null}
          {emptySource && filter.source ? (
            <SourceEmpty
              source={filter.source}
              linked={filter.source !== "replay" && (props.linkedProviders ?? []).includes(filter.source)}
              playHref={props.playHref}
              importHref={props.importHref ?? null}
            />
          ) : null}
          {phase === "ready" && noMatches ? (
            <NoMatches
              filter={filter}
              onClearSearch={() => {
                props.onSearchText("");
              }}
              onClearFilters={() => props.onApplyFilter(clearedFilters(filter))}
            />
          ) : null}
          {phase === "ready" && rows.length > 0 ? (
            <GameList
              listId={listId}
              listRef={listRef}
              rows={rows}
              multi={props.bulk?.multi ?? null}
              selectedIndex={listIndex}
              onSelect={(i, via) => {
                const row = rows[i];
                if (!row) return;
                // Phones have no aside: a tap opens the review (iPad portrait keeps select + the strip).
                if (via === "pointer" && isPhoneViewport()) onOpen(row, "review");
                else onSelect(row.ref);
              }}
              onOpen={(i, target) => {
                const row = rows[i];
                if (!row || (target === "compare" && !row.hasComparison)) return;
                onOpen(row, target);
              }}
              onSearchKey={() => searchRef.current?.focus()}
              busy={refreshing}
              hasNext={props.hasNext}
              loadingNext={props.loadingNext}
              nextFailed={props.nextFailed}
              onLoadNext={props.onLoadNext}
              onRetryNext={props.onRetryNext}
            />
          ) : null}
        </section>
        {phase === "loading" ? (
          <AsideSkeleton />
        ) : (
          <GameAside
            row={phase === "ready" ? selectedRow : null}
            where={asideNote}
            reviewHref={props.reviewHref}
            compareHref={props.compareHref}
            onFollow={props.onFollow}
            onIntent={props.onIntent}
          />
        )}
      </div>
    </div>
  );
}

/** A phone-sized viewport (tab-bar mode, not iPad portrait). Read at event time only, never for the first render. */
function isPhoneViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(TABBAR_MQ).matches && !window.matchMedia(TABLET_PORTRAIT_MQ).matches;
}

/** A source tab with no games (phase-04 plan §4.11). */
function SourceEmpty({
  source,
  linked,
  playHref,
  importHref,
}: {
  source: GameSourceWire;
  linked: boolean;
  playHref: string;
  importHref: string | null;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center" data-testid="games-source-empty">
      <p className="m-0 max-w-[380px] text-body text-cb-text-soft">
        {source === "replay" ? "No Replay Chess games yet. Play a game and the coach reviews it here." : sourceEmptyCopy(source, linked)}
      </p>
      {source === "replay" ? (
        <Link href={playHref} className={buttonVariants({ variant: "secondary" })}>
          Play a Game
        </Link>
      ) : !linked && importHref ? (
        <Link href={importHref} className={buttonVariants({ variant: "secondary" })} data-testid="games-source-empty-link">
          Connected Accounts
        </Link>
      ) : null}
    </div>
  );
}

function NoMatches({
  filter,
  onClearSearch,
  onClearFilters,
}: {
  filter: GamesFilter;
  onClearSearch: () => void;
  onClearFilters: () => void;
}) {
  const hasOtherFilters = Boolean(filter.result?.length || filter.tc?.length || filter.moments);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center" data-testid="games-no-match">
      <h2 className="font-serif text-[1.75rem]/[1.1] font-normal tracking-[-0.01em] text-cb-text">
        {filter.q ? `No games match ‘${filter.q}’.` : "No games match these filters."}
      </h2>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {filter.q ? (
          <Button variant="secondary" onClick={onClearSearch} data-testid="games-clear-search">
            Clear Search
          </Button>
        ) : null}
        {hasOtherFilters ? (
          <Button variant="secondary" onClick={onClearFilters} data-testid="games-clear-filters">
            Clear Filters
          </Button>
        ) : null}
      </div>
    </div>
  );
}
