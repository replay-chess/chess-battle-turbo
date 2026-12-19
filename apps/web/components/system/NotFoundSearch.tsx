"use client";

// The 404 page's search (phase-11 plan §4 S16 "Search data", "Interactions", "Loading/empty/error"; boards V3Error404,
// V3iPhoneError404, V3iPadPError404): "Search ReplayChess", placeholder "Positions, legends, pages", a list of at most
// four rows (`role="list"`, labelled "Popular pages" while empty, "Search results" while typing), a polite live region
// with the count, and "Nothing matches “q”. The help center has guides for every page." when nothing matches.
//
// Rows: the static index filters instantly (lib/search/page-index.ts); the server's answers (legends, positions,
// openings, help, and the member's games in the shell) are appended when they arrive, without a spinner; a failed
// search is silent (the static rows stay). Keys: Enter opens the first row, Esc clears, `/` focuses the field (outside
// inputs), ⌘K / Ctrl+K focuses it on the static frame (in the real shell ⌘K stays the palette's). The field is
// focused on load on fine pointers only.
//
// This module has no TanStack Query: `NotFoundSearchStatic` (the static root 404) asks /api/search through
// lib/search/fetch-search.ts. The in-shell variant (TanStack, /api/me/search) is NotFoundSearchMember.tsx, on the same
// view and the same state hook.
import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  CircleHelp,
  CreditCard,
  Crown,
  House,
  Info,
  Landmark,
  LayoutGrid,
  Play,
  RefreshCw,
  Search,
  type LucideIcon,
} from "lucide-react";
import type { SearchResult, SearchType } from "@repo/contracts/http/search";
import { track } from "@/lib/analytics/track";
import { createSearchFetcher, SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS, type SearchFetcher } from "@/lib/search/fetch-search";
import { normaliseQ, popularPages, searchStaticEntries, type PageIcon, type StaticEntry } from "@/lib/search/page-index";
import { cn } from "@/lib/utils";

/** The 404 page shows at most this many rows. */
export const NOT_FOUND_ROWS = 4;
/** The room of NOT_FOUND_ROWS rows: 48 px each (`min-h-12`), the borders between them and the box's own two. */
const RESULTS_MIN_HEIGHT = `calc(${NOT_FOUND_ROWS} * 3rem + ${NOT_FOUND_ROWS + 1}px)`;

export type NotFoundRow = { key: string; type: SearchType; title: string; subtitle: string; href: string; icon: PageIcon | SearchType };

const ICONS: Record<NotFoundRow["icon"], LucideIcon> = {
  home: House,
  play: Play,
  info: Info,
  bank: Landmark,
  book: BookOpen,
  refresh: RefreshCw,
  card: CreditCard,
  help: CircleHelp,
  page: Info,
  legend: Crown,
  position: LayoutGrid,
  opening: BookOpen,
  game: RefreshCw,
};

const fromStatic = (e: StaticEntry): NotFoundRow => ({ key: e.href, type: e.type, title: e.title, subtitle: e.subtitle, href: e.href, icon: e.icon });
const fromResult = (r: SearchResult): NotFoundRow => ({ key: r.href, type: r.type, title: r.title, subtitle: r.subtitle, href: r.href, icon: r.type });

/** Instant static matches first, then the server's rows, without duplicates (by link), at most `limit`. */
export function mergeRows(q: string, server: readonly SearchResult[], limit = NOT_FOUND_ROWS): NotFoundRow[] {
  const out: NotFoundRow[] = [];
  const seen = new Set<string>();
  for (const row of [...searchStaticEntries(q).map(fromStatic), ...server.map(fromResult)]) {
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

export type NotFoundSearchState = {
  q: string;
  setQ: (q: string) => void;
  rows: NotFoundRow[];
  /** Typing (≥ 1 character): "Search results"; else "Popular pages". */
  searching: boolean;
  /**
   * fix-r13 item 5 (errors.spec:36, red for three rounds): Enter or a click on a result while the query's server search
   * had not settled yet (the static rows answer at once; the server search waits 150 ms + the request) left the page
   * before `error_404_search` was sent. Opening a result now reports its query first (once per query, as before).
   */
  reportSearch?: () => void;
};

/**
 * The shared state: the typed query, the rows to show and the `error_404_search` event (once per settled query with
 * its result count; never the query itself, only its length).
 */
export function useNotFoundSearchState({ signedIn, server, settled, demo }: { signedIn: boolean; server: { q: string; results: SearchResult[] }; settled: boolean; demo: boolean }, q: string): Omit<NotFoundSearchState, "setQ"> {
  const qn = normaliseQ(q);
  const searching = qn.length > 0;
  const results = server.q === qn ? server.results : [];
  const rows = searching ? mergeRows(qn, results) : popularPages(signedIn).map(fromStatic);

  const reported = useRef<string | null>(null);
  const report = () => {
    if (qn.length < SEARCH_MIN_CHARS || reported.current === qn) return;
    reported.current = qn;
    track("error_404_search", { q_len: Math.min(qn.length, 64), results: Math.min(rows.length, 30) }, { demo });
  };
  useEffect(() => {
    if (settled) report();
  });

  return { q, rows, searching, reportSearch: report };
}

function visible(el: HTMLElement | null): el is HTMLElement {
  return Boolean(el && el.getClientRects().length > 0);
}

/** The field and the list (presentational; the dev route renders it with fixed rows). */
export function NotFoundSearchView({
  state,
  hotkeys = "page",
  autoFocus = true,
  demo = false,
  className,
}: {
  state: NotFoundSearchState;
  /** "page": `/` and ⌘K focus the field (the static frame); "slash": only `/` (the real shell keeps ⌘K). */
  hotkeys?: "page" | "slash";
  autoFocus?: boolean;
  demo?: boolean;
  className?: string;
}) {
  const id = useId();
  const inputId = `nf-q-${id}`;
  const input = useRef<HTMLInputElement>(null);
  const { q, setQ, rows, searching } = state;

  useEffect(() => {
    if (!autoFocus || !window.matchMedia("(pointer: fine)").matches) return;
    if (visible(input.current)) input.current.focus({ preventScroll: true });
  }, [autoFocus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = input.current;
      if (!visible(el) || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      const cmdK = hotkeys === "page" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      if (cmdK || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        el.focus();
        el.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkeys]);

  const open = (row: NotFoundRow, rank: number) => {
    state.reportSearch?.();
    track("error_404_result_clicked", { type: row.type, rank }, { demo });
  };

  const empty = searching && rows.length === 0;
  return (
    <div className={cn("flex w-[440px] max-w-full flex-col gap-2 text-left max-sm:w-full", className)}>
      <label htmlFor={inputId} className="text-overline">
        Search ReplayChess
      </label>
      <span className="relative block">
        <Search aria-hidden="true" size={16} className="pointer-events-none absolute top-3.5 left-3 text-cb-text-soft" />
        <input
          ref={input}
          id={inputId}
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="Positions, legends, pages"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setQ("");
            } else if (e.key === "Enter" && rows[0]) {
              e.preventDefault();
              open(rows[0], 0);
              window.location.assign(rows[0].href);
            }
          }}
          data-testid="not-found-search"
          className="h-11 w-full min-w-0 rounded-none border border-cb-border-input bg-cb-surface pr-3 pl-9 text-[0.9375rem] text-cb-text placeholder:text-cb-text-soft focus:outline-2 focus:-outline-offset-1 focus:outline-cb-text pointer-coarse:text-base"
        />
      </span>
      {/* The list's box keeps the room of NOT_FOUND_ROWS rows (48 px each + borders): the page centres its column,
          so a list that shrank as the visitor typed moved the heading and the field (staging pass 8-9-11 m4). */}
      <div style={{ minHeight: RESULTS_MIN_HEIGHT }} data-testid="not-found-results-box">
        <div
          role="list"
          aria-label={searching ? "Search results" : "Popular pages"}
          data-testid="not-found-results"
          className="flex flex-col border border-cb-border bg-cb-surface"
        >
          {rows.map((row, rank) => {
            const Icon = ICONS[row.icon];
            return (
              <div key={row.key} role="listitem" className="border-b border-cb-border last:border-b-0">
              <a
                href={row.href}
                onClick={() => open(row, rank)}
                data-testid="not-found-row"
                data-type={row.type}
                className="flex min-h-12 items-center gap-3 px-3.5 py-1.5 text-[0.9375rem] text-cb-text no-underline hover:bg-cb-fill focus-visible:-outline-offset-2"
              >
                <span aria-hidden="true" className="inline-flex size-8 flex-none items-center justify-center rounded-full bg-cb-fill text-cb-text">
                  <Icon size={16} strokeWidth={2} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
                  <span className="truncate">{row.title}</span>
                  <span className="truncate text-[0.8125rem] text-cb-text-soft">{row.subtitle}</span>
                </span>
                <ArrowRight aria-hidden="true" size={16} className="flex-none" />
              </a>
              </div>
            );
          })}
          {empty ? (
            <div role="listitem" className="flex min-h-12 items-center px-3.5 py-1.5 text-[0.9375rem] text-cb-text-soft">
              Nothing matches “{q.trim()}”. The help center has guides for every page.
            </div>
          ) : null}
        </div>
      </div>
      <p aria-live="polite" className="sr-only" data-testid="not-found-live">
        {searching ? `${rows.length} ${rows.length === 1 ? "result" : "results"}` : ""}
      </p>
    </div>
  );
}

/** The static root 404's search: no QueryProvider, so GET /api/search through the plain fetcher (abort + memo). */
export function NotFoundSearchStatic({ signedIn, demo = false, initialQ = "" }: { signedIn: boolean; demo?: boolean; /** The dev demo's typed query. */ initialQ?: string }) {
  const [q, setQ] = useState(initialQ);
  const [fetcher] = useState<SearchFetcher>(() => createSearchFetcher("public"));
  const [server, setServer] = useState<{ q: string; results: SearchResult[] }>({ q: "", results: [] });
  const [settledQ, setSettledQ] = useState("");
  const qn = normaliseQ(q);

  useEffect(() => {
    if (qn.length < SEARCH_MIN_CHARS) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetcher
        .search(qn, { signal: controller.signal, limit: NOT_FOUND_ROWS })
        .then((results) => setServer({ q: qn, results }))
        .catch(() => {
          // A failed search is silent: the static rows stay.
        })
        .finally(() => {
          if (!controller.signal.aborted) setSettledQ(qn);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [qn, fetcher]);

  const s = useNotFoundSearchState({ signedIn, server, settled: settledQ === qn, demo }, q);
  return <NotFoundSearchView state={{ ...s, setQ }} hotkeys="page" demo={demo} autoFocus={!demo} />;
}
