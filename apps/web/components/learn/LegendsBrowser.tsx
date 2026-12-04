"use client";

/**
 * LegendsBrowser (phase-08 plan S5, `V3LegendsCatalogue` / `V3LegendsEmpty`): the legends catalogue's island over the
 * ≤ 60 visible legend cards in the static HTML. No request after paint:
 *
 * - search: accent-insensitive token-prefix match (`searchLegends`, §8.2: "capa" → Capablanca, "polgar" → Polgár),
 *   instant (no spinner); `/` focuses the field, Esc clears it (SearchField), then closes the popover;
 * - the era filter (`FilterPopover`, era chips with at least one legend, single choice) with its count;
 * - the URL carries `?q=&era=` through `history.replaceState` (no RSC request); the result count is announced in an
 *   `aria-live` region; arrow keys move across the grid (roving tabindex, the grid's real column count);
 * - `empty`: "No legend matches “…”" + the D8-15 rule + Clear Search; telemetry `legends_searched` (800 ms debounce,
 *   the query length only) and `legends_filtered`.
 */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { EraKey, LegendCard as LegendCardData } from "@repo/contracts/http/catalog";
import { Button } from "@/components/ui/button";
import { eraChips, searchLegends } from "@/lib/catalog/legends";
import { ERA_LABEL } from "./legend-format";
import { trackLearn } from "./learn-telemetry";
import { LegendCard } from "./LegendCard";
import { SearchField } from "./SearchField";

// The filter popover (Radix Popover + Toggle) loads in its own chunk: it is SSR'd as usual, but stays out of the
// page's first-load JS (§9.5 public-page budget, ≤ 40 kB page-specific).
const FilterPopover = dynamic(() => import("@/components/ui/filter-popover").then((m) => m.FilterPopover));
const Chip = dynamic(() => import("@/components/ui/chip").then((m) => m.Chip));

// ── pure parts (LegendsBrowser.test.ts) ──────────────────────────────────────────────────────────────────────────

export type LegendsFilter = { q: string; era: EraKey | null };

/** The cards matching the search and the era, in catalogue order. */
export function filterLegends<T extends Pick<LegendCardData, "name" | "eraKey">>(cards: readonly T[], f: LegendsFilter): T[] {
  return searchLegends(cards, f.q).filter((c) => !f.era || c.eraKey === f.era);
}

// The era keys from the kit's label table (a type-only contracts import: no zod in the public chunk, §9.5).
const isEra = (s: string | null): s is EraKey => !!s && Object.hasOwn(ERA_LABEL, s);

/** `?q=&era=` → filter (q trimmed to 64 characters; an unknown era is dropped). */
export function parseLegendsParams(search: string): LegendsFilter {
  const params = new URLSearchParams(search);
  const era = params.get("era");
  return { q: (params.get("q") ?? "").slice(0, 64), era: isEra(era) ? era : null };
}

/** The search string for a filter, keeping every other parameter of `current` (`?` + params, or ""). */
export function legendsSearch(current: string, f: LegendsFilter): string {
  const params = new URLSearchParams(current);
  if (f.q.trim()) params.set("q", f.q);
  else params.delete("q");
  if (f.era) params.set("era", f.era);
  else params.delete("era");
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** "6 legends" / "1 legend". */
export function legendCountLabel(n: number): string {
  return `${n} ${n === 1 ? "legend" : "legends"}`;
}

/** The empty state's rule line (D8-15), with the threshold the page was built with. */
export function emptyRuleLine(minPositions: number): string {
  const what = minPositions === 1 ? "annotated position" : "annotated positions";
  return `We add legends with at least ${minPositions} ${what}. Try another name or clear the filter.`;
}

/** Roving tabindex: the card index after an arrow/Home/End key in a grid of `columns`, or null for other keys. */
export function gridMove(index: number, key: string, columns: number, total: number): number | null {
  if (total === 0) return null;
  const cols = Math.max(1, columns);
  const next =
    key === "ArrowRight" ? index + 1
    : key === "ArrowLeft" ? index - 1
    : key === "ArrowDown" ? index + cols
    : key === "ArrowUp" ? index - cols
    : key === "Home" ? 0
    : key === "End" ? total - 1
    : null;
  if (next === null) return null;
  return Math.min(total - 1, Math.max(0, next));
}

// ── the island ───────────────────────────────────────────────────────────────────────────────────────────────────

export type LegendsBrowserProps = {
  cards: LegendCardData[];
  /** D8-15's `LEGEND_MIN_POSITIONS` (the empty-state copy). */
  minPositions: number;
};

export function LegendsBrowser({ cards, minPositions }: LegendsBrowserProps) {
  const [q, setQ] = useState("");
  const [era, setEra] = useState<EraKey | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const urlReady = useRef(false);
  // The page centres its content while it fits (LearnScrollFrame), so a shorter result list moved the heading and the
  // search field down under the pointer as the visitor typed (staging pass 8-9-11 m4). The results area keeps the
  // height of the full, unfiltered list as its minimum, so filtering never changes the page's height.
  const [resultsFloor, setResultsFloor] = useState<number | null>(null);
  const unfiltered = q.trim() === "" && era === null;

  const list = filterLegends(cards, { q, era });
  const chips = eraChips(cards);

  useEffect(() => {
    const f = parseLegendsParams(window.location.search);
    setQ(f.q);
    setEra(f.era);
    urlReady.current = true;
    setReady(true);
  }, []);

  useEffect(() => {
    if (!urlReady.current) return;
    const search = legendsSearch(window.location.search, { q, era });
    if (search !== window.location.search) window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  }, [q, era]);

  // `legends_searched`, debounced 800 ms: the query length and the result count, never the text.
  const qLen = q.trim().length;
  const results = list.length;
  useEffect(() => {
    if (!urlReady.current || qLen === 0) return;
    const t = window.setTimeout(() => trackLearn("legends_searched", { q_len: Math.min(64, qLen), results: Math.min(60, results) }), 800);
    return () => window.clearTimeout(t);
  }, [qLen, results]);

  useEffect(() => {
    const el = resultsRef.current;
    if (!el || !unfiltered) return;
    const read = () => setResultsFloor(el.getBoundingClientRect().height);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [unfiltered]);

  const pickEra = (key: EraKey) => {
    const next = era === key ? null : key;
    setEra(next);
    setFocusIndex(0);
    trackLearn("legends_filtered", { era: next ?? "all" });
  };

  const clear = () => {
    setQ("");
    setEra(null);
    setFocusIndex(0);
  };

  const onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const grid = gridRef.current;
    if (!grid) return;
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
    const next = gridMove(Math.min(focusIndex, list.length - 1), e.key, columns, list.length);
    if (next === null) return;
    e.preventDefault();
    setFocusIndex(next);
    grid.querySelectorAll<HTMLElement>("[data-testid='legend-card']")[next]?.focus();
  };

  return (
    <div className="flex flex-col gap-5" data-testid="legends-browser" data-ready={ready || undefined}>
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          label="Search legends"
          value={q}
          onChange={(v) => {
            setQ(v);
            setFocusIndex(0);
          }}
          onClear={() => setQ("")}
          className="tabbar:min-w-0 tabbar:flex-1"
          data-testid="legends-search"
        />
        <FilterPopover
          count={era ? 1 : 0}
          title="Filter legends"
          width={320}
          showLabel={`Show ${legendCountLabel(list.length)}`}
          onClearAll={() => setEra(null)}
          className="min-h-11"
          data-testid="legends-filter"
          contentTestId="legends-filter-popover"
        >
          <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Era</span>
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <Chip key={c.key} pressed={era === c.key} onPressedChange={() => pickEra(c.key)} data-testid={`legends-era-${c.key}`}>
                {ERA_LABEL[c.key]}
              </Chip>
            ))}
          </div>
        </FilterPopover>
        <span className="font-mono text-ui text-cb-text-soft" aria-live="polite" data-testid="legends-count">
          {legendCountLabel(list.length)}
        </span>
      </div>

      <div ref={resultsRef} style={!unfiltered && resultsFloor ? { minHeight: resultsFloor } : undefined} data-testid="legends-results">
        {list.length > 0 ? (
          <div
            ref={gridRef}
            className="grid grid-cols-4 gap-3 max-[1240px]:grid-cols-3 tablet-portrait:grid-cols-2 tabbar:grid-cols-1 tabbar:gap-2"
            onKeyDown={onGridKey}
            data-testid="legends-grid"
          >
            {list.map((card, i) => (
              <LegendCard key={card.slug} legend={card} tabIndex={i === Math.min(focusIndex, list.length - 1) ? 0 : -1} onFocus={() => setFocusIndex(i)} />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2.5 border border-cb-border bg-cb-surface p-8 tabbar:p-5" data-testid="legends-empty">
            <h2 className="m-0 font-serif text-[1.625rem]/[1.15] font-normal">
              {q.trim() ? <>No legend matches “{q.trim()}”</> : "No legend in this era yet"}
            </h2>
            <p className="m-0 text-cb-text-soft">{emptyRuleLine(minPositions)}</p>
            <Button variant="secondary" onClick={clear} data-testid="legends-clear">
              Clear Search
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
