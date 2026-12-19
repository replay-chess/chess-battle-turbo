"use client";

// /games, wired (plan §5.10): the URL is the state, TanStack Query holds the pages, the socket patches rows.
//
// - Filters/search: `?q=&result=&tc=&moments=1&sel=` through history.replaceState (Next keeps useSearchParams in
//   sync). The search box is local text, debounced 250 ms into the URL; a 1-character search does not filter.
// - A new filter keeps the previous rows (dimmed, aria-busy, a hairline after 200 ms), never a skeleton.
// - The popover's "Show N Games" counts the draft with G1 limit=0, debounced 150 ms (no request while the draft
//   equals the applied filter: page 1 already carries its filteredTotal).
// - Selecting a row writes `?sel=` and, after an 80 ms dwell on a fine pointer, prefetches its review route.
// - P4 (phase-04 plan §4.11), while `import-v3` is on: the source tabs (`?source=`, counts from page 1's
//   `meta.counts`, providers from `qk.me().accounts`) and the `import_running` banner (`qk.imports()`, kept live by the
//   `import:*` events; the list itself follows `games:changed`).
import { isApiError, reactToApiError } from "@/lib/api/errors";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/toast";
import { exportPgnHref, newIdempotencyKey, reviewBatchRequest } from "@/features/profile/data";
import { useImportStatus } from "@/lib/api/queries/imports";
import { useMe } from "@/lib/api/queries/me";
import { useFlag } from "@/lib/flags/client";
import { useImportEvents } from "@/lib/realtime/handlers/import";
import { COARSE_POINTER_MQ } from "@/lib/layout/media-queries";
import { GamesArchiveView, type ArchivePhase } from "./components/GamesArchiveView";
import { archiveCountsQuery, archiveListQuery, archiveSelectedQuery, rowsOf, sourceCountsOf, totalsOf } from "./data/archive";
import { useArchiveLive } from "./data/useArchiveLive";
import { archiveSearch, parseArchiveSearch, sameFilter, withSearch, withSource, withoutSource, type GamesFilter } from "./model/filter";
import { compareHrefOf, PLAY_HREF, reviewHrefOf } from "./model/hrefs";
import { isAnalysed, type GameRowDTO } from "./model/rows";
import { importBannerOf, sourceTabs } from "./model/sources";
import { filteredProps, trackArchive, viewedProps } from "./model/telemetry";

/** Where the empty state's "Import from Chess.com" and an unlinked provider tab send the member. */
export const CONNECTED_HREF = "/settings/connected";

export const SEARCH_DEBOUNCE_MS = 250;
export const COUNT_DEBOUNCE_MS = 150;
export const PREFETCH_DWELL_MS = 80;

/** A value that follows `value` after `ms` of quiet. */
function useDebounced<T>(value: T, ms: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

export function GamesArchiveScreen() {
  const router = useRouter();
  const pathname = usePathname() ?? "/games";
  const params = useSearchParams();
  const url = parseArchiveSearch(new URLSearchParams(params?.toString() ?? ""));
  const filter = url.filter;

  const writeUrl = (next: GamesFilter, sel: string | null) => {
    const qs = archiveSearch(next, sel);
    // `null`, never history.state: Next's patched replaceState treats a state that already carries its own markers
    // as an internal call and would not update useSearchParams (the filter and selection would stay stale).
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
  };

  // Search box: local text that follows the URL when the URL changes from outside (back/forward, Clear Search).
  const [text, setText] = useState(url.text);
  const [urlText, setUrlText] = useState(url.text);
  if (url.text !== urlText) {
    setUrlText(url.text);
    // Our own debounced write stores the trimmed text: keep what is being typed (a trailing space) in that case.
    if (url.text !== text.trim()) setText(url.text);
  }
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
  }, []);
  const search = (t: string) => {
    setText(t);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    // Clearing is immediate (Clear Search, the field's ✕); typing waits for the debounce. The filter it edits is
    // read from the URL when the timer fires, so a filter applied in between is kept.
    const apply = () => {
      const current = parseArchiveSearch(new URLSearchParams(window.location.search));
      const next = withSearch(current.filter, t);
      if (!sameFilter(next, current.filter)) writeUrl(next, t === "" ? current.sel : null);
    };
    if (t === "") apply();
    else searchTimer.current = setTimeout(apply, SEARCH_DEBOUNCE_MS);
  };

  const list = useInfiniteQuery(archiveListQuery(filter));
  const rows = rowsOf(list.data);
  // fix-r13 item 1: a `?sel=` game that is not among the loaded rows is read by ref for the preview.
  const selMissing = Boolean(url.sel) && Boolean(list.data) && !rows.some((r) => r.ref === url.sel);
  const selected = useQuery(archiveSelectedQuery(filter, url.sel ?? "", selMissing));
  const totals = totalsOf(list.data);
  const phase: ArchivePhase = list.data ? "ready" : list.isError ? "error" : "loading";
  const refreshing = list.isPlaceholderData;

  // The popover's draft and its live count.
  const [draft, setDraft] = useState<GamesFilter | null>(null);
  const countedDraft = useDebounced(draft, COUNT_DEBOUNCE_MS);
  const draftIsApplied = draft != null && sameFilter(draft, filter) && !refreshing;
  const counts = useQuery({
    ...archiveCountsQuery(countedDraft ?? {}),
    enabled: countedDraft != null && !(sameFilter(countedDraft, filter) && totals.filtered != null),
  });
  const draftCount = draft == null ? null : draftIsApplied ? totals.filtered : (counts.data ?? null);

  useArchiveLive();

  // P10 (phase-10 plan §4.1 "Games: bulk mode", §5.2 "Bulk review" / "Export PGN"; WP1): with `account-v3` on, a member
  // gets [Select] → "N selected" [Send to coach review] [Export PGN] [Clear]. The selection is a Set of refs kept
  // across filter changes; a review sends a fresh Idempotency-Key and the list refetches (rows show Queued, then the
  // socket moves them to done); the export is a plain download of `export.pgn?refs=…`.
  const accountV3 = useFlag("account-v3");
  const member = useMe((m) => m.entitlement.member).data === true;
  const bulkOn = accountV3 && member;
  const qc = useQueryClient();
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sendingReview, setSendingReview] = useState(false);
  const exportLink = useRef<HTMLAnchorElement | null>(null);
  const togglePick = (ref: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  const sendReview = async () => {
    const refs = [...picked].slice(0, 50);
    if (!refs.length) return;
    setSendingReview(true);
    try {
      const out = await reviewBatchRequest(refs, newIdempotencyKey());
      notify.success(out.queued > 0 ? `${out.queued} ${out.queued === 1 ? "game" : "games"} sent for review` : "Those games are already reviewed.");
      setPicked(new Set());
      setSelecting(false);
      void qc.invalidateQueries({ queryKey: archiveListQuery(filter).queryKey });
    } catch (err) {
      // fix-r13 item 5: a lapsed member (reading /games with review-lapsed-read) got "Try again." for a 402 that no
      // retry can fix: a membership refusal takes the standard route (the paywall, or the payment update) instead.
      if (isApiError(err) && (err.code === "subscription_required" || err.code === "payment_update_required")) {
        reactToApiError(err, { kind: "mutation", meta: { object: "the review", errorUi: "inline" } });
        return;
      }
      notify.error("Couldn't send the games for review. Try again.");
    } finally {
      setSendingReview(false);
    }
  };
  const bulk = bulkOn
    ? {
        toggle: (
          <Button
            variant="secondary"
            size="sm"
            pressed={selecting}
            onClick={() => {
              if (selecting) setPicked(new Set());
              setSelecting(!selecting);
            }}
            data-testid="games-bulk-select"
          >
            {selecting ? "Done" : "Select"}
          </Button>
        ),
        toolbar: selecting ? (
          <div role="toolbar" aria-label={`${picked.size} selected`} className="flex flex-wrap items-center gap-2 border-b border-cb-border p-2" data-testid="games-bulk">
            <span className="text-ui text-cb-text" data-testid="games-bulk-count">{`${picked.size} selected`}</span>
            <Button size="sm" disabled={picked.size === 0} loading={sendingReview} onClick={() => void sendReview()} data-testid="games-bulk-review">
              Send to coach review
            </Button>
            <Button size="sm" variant="secondary" disabled={picked.size === 0} onClick={() => exportLink.current?.click()} data-testid="games-bulk-export">
              Export PGN
            </Button>
            <Button size="sm" variant="text" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
            <a ref={exportLink} href={exportPgnHref([...picked].slice(0, 500))} download className="hidden" aria-hidden tabIndex={-1}>
              Export PGN
            </a>
          </div>
        ) : null,
        multi: selecting
          ? { selected: picked, onToggle: togglePick, onSelectAll: () => setPicked(new Set(rows.map((r) => r.ref))) }
          : null,
      }
    : null;

  // P4 slots: source tabs and the import banner (only while `import-v3` is on).
  const importOn = useFlag("import-v3");
  const linked = useMe((m) => (m.accounts ?? []).map((a) => a.provider)).data ?? [];
  const imports = useImportStatus({ enabled: importOn });
  useImportEvents({ enabled: importOn });
  const tabs = sourceTabs({ enabled: importOn, all: totals.all, counts: sourceCountsOf(list.data), linked, current: filter.source });
  const importBanner = importOn ? importBannerOf(imports.data) : null;

  // Telemetry: the first ready view, then each settled filter change (never the search text itself).
  const viewed = useRef(false);
  const lastTracked = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== "ready" || refreshing) return;
    // The source tab is not a filter dimension: switching tabs is not a `games_archive_filtered`.
    const key = archiveSearch(withoutSource(filter));
    if (!viewed.current) {
      viewed.current = true;
      lastTracked.current = key;
      trackArchive("games_archive_viewed", viewedProps(filter, totals.filtered ?? rows.length));
      return;
    }
    if (lastTracked.current === key) return;
    lastTracked.current = key;
    trackArchive("games_archive_filtered", filteredProps(filter, totals.filtered ?? rows.length));
  }, [phase, refreshing, filter, totals.filtered, rows.length]);

  // Review prefetch after a short dwell on the selected row (fine pointers only; touch selects by tapping).
  const dwell = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (dwell.current) clearTimeout(dwell.current);
  }, []);
  const intent = (row: GameRowDTO) => {
    if (dwell.current) clearTimeout(dwell.current);
    if (typeof window.matchMedia === "function" && window.matchMedia(COARSE_POINTER_MQ).matches) return;
    dwell.current = setTimeout(() => router.prefetch(reviewHrefOf(row.ref)), PREFETCH_DWELL_MS);
  };

  const follow = (row: GameRowDTO, target: "review" | "compare") =>
    trackArchive("games_archive_game_opened", { analysed: isAnalysed(row), target });

  return (
    <GamesArchiveView
      filter={filter}
      searchText={text}
      onSearchText={search}
      onApplyFilter={(next) => writeUrl(next, null)}
      phase={phase}
      rows={rows}
      refreshing={refreshing}
      totalAll={totals.all}
      hasNext={Boolean(list.hasNextPage)}
      loadingNext={list.isFetchingNextPage}
      nextFailed={list.isFetchNextPageError}
      onLoadNext={() => void list.fetchNextPage()}
      onRetryNext={() => void list.fetchNextPage()}
      onRetry={() => void list.refetch()}
      draftCount={draftCount}
      draftCounting={draft != null && !draftIsApplied && (counts.isFetching || countedDraft !== draft)}
      onDraftChange={setDraft}
      selectedRef={url.sel}
      selectedExtra={selMissing ? (selected.data ?? null) : null}
      onSelect={(ref) => {
        writeUrl(filter, ref);
        const row = rows.find((r) => r.ref === ref);
        if (row) intent(row);
      }}
      onOpen={(row, target) => {
        follow(row, target);
        router.push(target === "compare" ? compareHrefOf(row.ref) : reviewHrefOf(row.ref));
      }}
      onFollow={follow}
      onIntent={intent}
      reviewHref={reviewHrefOf}
      compareHref={compareHrefOf}
      playHref={PLAY_HREF}
      sourceTabs={tabs}
      onPickSource={(source) => writeUrl(withSource(filter, source), null)}
      importBanner={importBanner}
      importHref={importOn ? CONNECTED_HREF : null}
      linkedProviders={linked}
      bulk={bulk}
    />
  );
}
