"use client";

// The Games tab (phase-10 plan §4.1 states, §5.2 "Games filters" / "Bulk review" / "Export PGN"; DR/V4ProfileGames).
// Loaded with next/dynamic on first activation. The URL is the state (`result`, `src`, `legend`, `q`); an infinite query
// (30 a page, ≤ 10 pages) over G1 (own, all sources) or PLY-3 (others, Replay games); search debounced 250 ms and
// sent from 2 characters; previous rows stay dimmed while a new filter loads. The list is virtualised
// (@tanstack/react-virtual) inside the panel's scroll region.
//
// Bulk (own page only): [Select] (aria-pressed) ↔ [Done]; rows become checkboxes; the toolbar "N selected"
// [Send to coach review] [Export PGN] [Clear]. Review: optimistic "Queued", rollback on error, a fresh Idempotency-Key
// per click; Export: a plain download of `export.pgn?refs=…`. Keyboard: `/` focuses search; in bulk mode Space toggles
// the focused row and ⌘/Ctrl+A selects every visible row.
import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient, keepPreviousData, type InfiniteData } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { GameRowDTO } from "@repo/contracts/http/games";
import { Button } from "@/components/ui/button";
import { Checkbox, CheckboxRow } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterPopover } from "@/components/ui/filter-popover";
import { Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { notify } from "@/components/ui/toast";
import { Chip, RemovableChip } from "@/components/ui/chip";
import type { PlayerGamesFilter } from "@/lib/api/keys/account";
import { cn } from "@/lib/utils";
import { COPY } from "./copy";
import { countGames, exportPgnHref, gamesQuery, newIdempotencyKey, reviewBatchRequest, type GamesPage } from "./data";
import { activeFilters, GAME_SOURCES, PROVIDER_LABEL, type GameSource, type ProfileMode } from "./model";
import { CompactRow } from "./OverviewPanel";
import { trackProfile } from "./telemetry";

const ROW_PX = 64;
const SEARCH_DEBOUNCE_MS = 250;
/** §10.1 `profile_games_searched` is debounced 2 s and carries the query's length only. */
const SEARCH_EVENT_DEBOUNCE_MS = 2_000;

export type GamesPanelProps = {
  username: string;
  mode: ProfileMode;
  /** Own page: the viewer may read G1 (member, or lapsed with LAPSED_READ). */
  ownArchive: boolean;
  /** Own page and a member: bulk review and export are available. */
  bulk: boolean;
  filter: PlayerGamesFilter;
  onFilter: (next: PlayerGamesFilter) => void;
  /** Demo routes: fixed rows, no requests. */
  demoRows?: GameRowDTO[];
};

function useDebounced<T>(value: T, ms: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

// The product name is one word (verify-1 UI 18).
const SOURCE_LABEL: Record<GameSource, string> = { replay: "ReplayChess", chesscom: PROVIDER_LABEL.chesscom, lichess: PROVIDER_LABEL.lichess };

export default function GamesPanel({ username, mode, ownArchive, bulk, filter, onFilter, demoRows }: GamesPanelProps) {
  "use no memo";
  const own = mode === "own";
  const qc = useQueryClient();
  const options = gamesQuery(username, filter, own, ownArchive);
  const list = useInfiniteQuery({ ...options, enabled: !demoRows, placeholderData: keepPreviousData });
  const rows: GameRowDTO[] = demoRows ?? list.data?.pages.flatMap((p) => p.rows) ?? [];
  const total = demoRows ? demoRows.length : (list.data?.pages[0]?.total ?? null);

  // Search: local text → the URL after 250 ms (immediate on clear); 1 character never filters.
  const [text, setText] = useState(filter.q ?? "");
  const debounced = useDebounced(text, SEARCH_DEBOUNCE_MS);
  useEffect(() => {
    const q = debounced.trim();
    const next = q.length >= 2 ? q : undefined;
    if (next !== filter.q) onFilter({ ...filter, q: next });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps -- only the debounced text drives this write
  const settledText = useDebounced(text, SEARCH_EVENT_DEBOUNCE_MS);
  useEffect(() => {
    const len = settledText.trim().length;
    if (len >= 2 && !demoRows) trackProfile("profile_games_searched", { len: Math.min(len, 40) });
  }, [settledText]); // eslint-disable-line react-hooks/exhaustive-deps -- one event per settled query
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Bulk selection: a Set of refs kept across filter changes.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (ref: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });

  // Filter popover draft + live count (limit=0).
  const [draft, setDraft] = useState<PlayerGamesFilter>(filter);
  const [draftCount, setDraftCount] = useState<number | null>(null);
  const counted = useDebounced(draft, 150);
  useEffect(() => {
    if (demoRows) return;
    const ctl = new AbortController();
    countGames(username, counted, own, ownArchive, ctl.signal).then(setDraftCount, () => setDraftCount(null));
    return () => ctl.abort();
  }, [counted, username, own, ownArchive, demoRows]);

  // Keyboard: `/` focuses search; ⌘/Ctrl+A in bulk mode selects every visible row.
  const visibleRefs = rows.map((r) => r.ref).join(",");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (selecting && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !typing) {
        e.preventDefault();
        setSelected(new Set(visibleRefs ? visibleRefs.split(",") : []));
      }
    };
    // On `document`, before the shell's window listener (useShellKeys), which ignores a handled key: `/` here focuses
    // this tab's search instead of opening the global palette (regression: games-tab-slash-search; as P9's hub keys).
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting, visibleRefs]);

  // Review: optimistic "Queued" in every cached page of this tab; rollback on error.
  const [sending, setSending] = useState(false);
  const sendReview = async () => {
    const refs = [...selected].slice(0, 50);
    if (refs.length === 0) return;
    const key = options.queryKey;
    const before = qc.getQueryData<InfiniteData<GamesPage>>(key);
    const mark = (status: GameRowDTO["analysisStatus"], only?: Set<string>) =>
      qc.setQueryData<InfiniteData<GamesPage>>(key, (prev) =>
        prev
          ? {
              ...prev,
              pages: prev.pages.map((p) => ({
                ...p,
                rows: p.rows.map((r) => (refs.includes(r.ref) && (!only || only.has(r.ref)) && r.analysisStatus !== "done" ? { ...r, analysisStatus: status } : r)),
              })),
            }
          : prev,
      );
    mark("queued");
    setSending(true);
    try {
      const out = await reviewBatchRequest(refs, newIdempotencyKey());
      trackProfile("games_bulk_review_requested", { n: refs.length, queued: out.queued, alreadyDone: out.alreadyDone, from: "profile" });
      if (out.skipped.length) {
        const skipped = new Set(out.skipped.map((s) => s.ref));
        qc.setQueryData<InfiniteData<GamesPage>>(key, (prev) =>
          prev && before
            ? {
                ...prev,
                pages: prev.pages.map((p) => ({
                  ...p,
                  rows: p.rows.map((r) => (skipped.has(r.ref) ? (before.pages.flatMap((bp) => bp.rows).find((b) => b.ref === r.ref) ?? r) : r)),
                })),
              }
            : prev,
        );
      }
      notify.success(out.queued > 0 ? COPY.reviewSent(out.queued) : COPY.reviewNothing);
      setSelected(new Set());
      setSelecting(false);
    } catch {
      if (before) qc.setQueryData(key, before);
      notify.error(COPY.reviewFailed);
    } finally {
      setSending(false);
    }
  };

  const exportRef = useRef<HTMLAnchorElement | null>(null);
  const exportHref = selected.size > 0 ? exportPgnHref([...selected].slice(0, 500)) : exportPgnHref("all");

  // Virtualised list inside the panel's own scroller.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_PX, overscan: 8 });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items[items.length - 1]?.index ?? -1;
  useEffect(() => {
    if (demoRows || !list.hasNextPage || list.isFetchingNextPage || list.isFetchNextPageError) return;
    if (lastIndex >= rows.length - 5) void list.fetchNextPage();
  }, [lastIndex, rows.length, list, demoRows]);

  const filtered = activeFilters(filter) > 0 || Boolean(filter.q);
  const chips = (
    <>
      {draft.result ? (
        <RemovableChip onRemove={() => setDraft({ ...draft, result: undefined })} removeLabel={`Remove ${draft.result}`}>
          {draft.result}
        </RemovableChip>
      ) : null}
      {draft.legend ? (
        <RemovableChip onRemove={() => setDraft({ ...draft, legend: undefined })} removeLabel={`Remove ${COPY.legendOnly}`}>
          {COPY.legendOnly}
        </RemovableChip>
      ) : null}
    </>
  );
  const srcOn = (s: GameSource) => !draft.src || draft.src.split(",").includes(s);
  const flipSrc = (s: GameSource) => {
    const now = new Set(draft.src ? draft.src.split(",") : GAME_SOURCES);
    if (now.has(s)) now.delete(s);
    else now.add(s);
    const list2 = GAME_SOURCES.filter((x) => now.has(x));
    setDraft({ ...draft, src: list2.length === 0 || list2.length === GAME_SOURCES.length ? undefined : list2.join(",") });
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="profile-games">
      <div className="pf-games-toolbar flex flex-wrap items-center gap-2 pb-3" role="toolbar" aria-label="Games">
        <div className="pf-desktop-only min-w-48 flex-1">
          <Input
            ref={searchRef}
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={COPY.gamesSearch}
            aria-label={COPY.gamesSearch}
            data-testid="profile-games-search"
          />
        </div>
        <span className="text-ui text-cb-text-soft" data-testid="profile-games-count" aria-live="polite">
          {COPY.shownOf(rows.length, total)}
        </span>
        <div className="pf-phone-only">
          <Segmented
            aria-label={COPY.result}
            value={filter.result ?? "all"}
            onValueChange={(v) => onFilter({ ...filter, result: v === "all" ? undefined : (v as PlayerGamesFilter["result"]) })}
            items={[
              { value: "all", label: "All" },
              { value: "win", label: "Wins" },
              { value: "loss", label: "Losses" },
              { value: "draw", label: "Draws" },
            ]}
          />
        </div>
        {bulk ? (
          <Button
            variant="secondary"
            pressed={selecting}
            className="pf-desktop-only"
            onClick={() => {
              trackProfile("profile_games_bulk_mode_toggled", { on: !selecting });
              setSelecting((v) => !v);
              if (selecting) setSelected(new Set());
            }}
            data-testid="profile-games-select"
          >
            {selecting ? COPY.done : COPY.select}
          </Button>
        ) : null}
        <div className="pf-desktop-only">
          <FilterPopover
            count={activeFilters(filter)}
            chips={chips}
            onClearAll={() => setDraft({ q: filter.q })}
            showLabel={COPY.showGames(draftCount)}
            onShow={() => {
              const sources = (draft.src ?? "").split(",").filter((x): x is GameSource => (GAME_SOURCES as readonly string[]).includes(x));
              trackProfile("profile_games_filtered", { result: draft.result ?? "all", sources, legendOnly: Boolean(draft.legend) });
              onFilter({ ...draft, q: filter.q });
            }}
            data-testid="profile-games-filter"
            // As tall as the Search field and Select beside it (verify-1 UI 20).
            className="min-h-11"
            contentTestId="profile-games-filter-popover"
          >
            <div className="flex flex-col gap-4">
              <div>
                <p className="mb-2 text-label text-cb-text-soft uppercase">{COPY.result}</p>
                <Segmented
                  aria-label={COPY.result}
                  value={draft.result ?? "all"}
                  onValueChange={(v) => setDraft({ ...draft, result: v === "all" ? undefined : (v as PlayerGamesFilter["result"]) })}
                  items={[
                    { value: "all", label: "All" },
                    { value: "win", label: "Wins" },
                    { value: "loss", label: "Losses" },
                    { value: "draw", label: "Draws" },
                  ]}
                  data-testid="profile-filter-result"
                />
              </div>
              {own ? (
                <div>
                  <p className="mb-2 text-label text-cb-text-soft uppercase">{COPY.source}</p>
                  <div className="flex flex-wrap gap-2" data-testid="profile-filter-source">
                    {GAME_SOURCES.map((s) => (
                      <Chip key={s} pressed={srcOn(s)} onPressedChange={() => flipSrc(s)} data-testid={`profile-filter-src-${s}`}>
                        {SOURCE_LABEL[s]}
                      </Chip>
                    ))}
                  </div>
                </div>
              ) : null}
              <CheckboxRow
                label={COPY.legendOnly}
                checked={Boolean(draft.legend)}
                onCheckedChange={(v) => setDraft({ ...draft, legend: v || undefined })}
                data-testid="profile-filter-legend"
              />
            </div>
          </FilterPopover>
        </div>
      </div>

      {selecting ? (
        <div className="pf-bulk mb-3 flex flex-wrap items-center gap-2 border border-cb-border bg-cb-surface p-2" role="toolbar" aria-label={COPY.selected(selected.size)} data-testid="profile-bulk">
          <span className="text-ui text-cb-text" data-testid="profile-bulk-count">
            {COPY.selected(selected.size)}
          </span>
          <Button size="sm" disabled={selected.size === 0} loading={sending} onClick={() => void sendReview()} data-testid="profile-bulk-review">
            {COPY.sendReview}
          </Button>
          <Button size="sm" variant="secondary" disabled={selected.size === 0} onClick={() => {
              trackProfile("games_exported", { n: Math.min(selected.size, 500), all: false, from: "profile" });
              exportRef.current?.click();
            }} data-testid="profile-bulk-export">
            {COPY.exportPgn}
          </Button>
          <Button size="sm" variant="text" onClick={() => setSelected(new Set())}>
            {COPY.clear}
          </Button>
          <a ref={exportRef} href={exportHref} download className="hidden" aria-hidden tabIndex={-1}>
            {COPY.exportPgn}
          </a>
        </div>
      ) : null}

      <div ref={scrollRef} className="rc-scroll min-h-0 flex-1 overflow-auto" data-rc-scroll="" tabIndex={0} role="region" aria-label="Game list">
        {rows.length === 0 && !list.isFetching ? (
          filtered ? (
            <EmptyState
              size="card"
              title={COPY.filteredEmptyTitle}
              body={COPY.filteredEmptyBody}
              primary={
                <Button variant="secondary" onClick={() => onFilter({})}>
                  {COPY.clearFilters}
                </Button>
              }
              data-testid="profile-games-filtered-empty"
            />
          ) : (
            <EmptyState size="card" title={COPY.noGamesTitle} body={COPY.noGamesBody} data-testid="profile-games-empty" />
          )
        ) : (
          <div role="list" aria-busy={list.isPlaceholderData} className={cn("relative w-full", list.isPlaceholderData && "opacity-60")} style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const row = rows[item.index]!;
              const checked = selected.has(row.ref);
              return (
                <div
                  key={row.ref}
                  role="listitem"
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className="absolute top-0 left-0 w-full"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {selecting ? (
                    <div
                      role="checkbox"
                      aria-checked={checked}
                      tabIndex={0}
                      onClick={() => toggle(row.ref)}
                      onKeyDown={(e) => {
                        if (e.key === " " || e.key === "Enter") {
                          e.preventDefault();
                          toggle(row.ref);
                        }
                      }}
                      className="grid min-h-11 cursor-pointer grid-cols-[2rem_minmax(0,1fr)] items-center gap-2 border-b border-cb-border pl-2 hover:bg-cb-fill"
                      data-testid="profile-bulk-row"
                      data-ref={row.ref}
                    >
                      <Checkbox checked={checked} tabIndex={-1} aria-hidden />
                      <span className="pointer-events-none">
                        <CompactRowStatic row={row} />
                      </span>
                    </div>
                  ) : (
                    <CompactRow row={row} mode={mode} />
                  )}
                </div>
              );
            })}
          </div>
        )}
        {list.isFetchNextPageError ? (
          <p className="p-3 text-ui text-cb-bad" role="alert">
            {COPY.loadMoreFailed}{" "}
            <button type="button" className="underline" onClick={() => void list.fetchNextPage()}>
              {COPY.retry}
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** A row's text without the link (bulk mode). */
function CompactRowStatic({ row }: { row: GameRowDTO }) {
  return (
    <span className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 py-2 text-body text-cb-text">
      <span className="text-label font-medium">{row.result.toUpperCase()}</span>
      <span className="min-w-0 truncate">
        {row.opponent.name}
        <span className="ml-2 text-ui text-cb-text-soft">{row.analysisStatus === "queued" ? COPY.queued : (row.headline ?? row.tc.label)}</span>
      </span>
      <span className="text-ui text-cb-text-soft" data-testid="profile-bulk-row-status">
        {row.analysisStatus === "queued" || row.analysisStatus === "running" ? COPY.queued : row.playedAtLabel}
      </span>
    </span>
  );
}
