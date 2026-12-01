"use client";
// The Legend tab (phase-09 plan §4.1; board V3PlayHub `tL`): "Legendary Positions" with the search field and a
// listbox of practice positions (40 px board, "Kasparov vs Topalov", "Wijk aan Zee 1999 · White to move", the theme
// tag). ↑/↓/Home/End move the selection and the preview follows; Esc in the search clears it; `/` focuses it (page
// key). The search filters the shipped list in memory (accent- and case-insensitive, `filterPositions`); a query of 2+
// characters with no hits is the `search_empty` state. No positions at all → the empty state with Browse Legends.
import Link from "next/link";
import { useRef } from "react";
import { Search } from "lucide-react";
import { StaticBoard } from "@/components/board/StaticBoard";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/field";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { CLEAR_SEARCH, LEGEND_LABEL, NO_POSITIONS_BODY, NO_POSITIONS_TITLE, SEARCH_EMPTY_HINT, SEARCH_PLACEHOLDER, searchEmptyTitle } from "./hub-copy";
import type { HubPositionCard } from "./hub-data";

export const LEGEND_SEARCH_ID = "hub-legend-search";

export function LegendPicker({
  all,
  shown,
  selected,
  query,
  onQuery,
  onSelect,
  disabled,
}: {
  all: readonly HubPositionCard[];
  /** `all` filtered by the query. */
  shown: readonly HubPositionCard[];
  selected: string | null;
  query: string;
  onQuery: (q: string) => void;
  onSelect: (slug: string) => void;
  disabled?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);

  if (all.length === 0) {
    return (
      <EmptyState
        size="card"
        title={NO_POSITIONS_TITLE}
        body={NO_POSITIONS_BODY}
        headingLevel={2}
        primary={
          <Button asChild variant="secondary">
            <Link href="/legends">Browse Legends</Link>
          </Button>
        }
        data-testid="hub-legend-none"
      />
    );
  }

  const empty = query.trim().length >= 2 && shown.length === 0;
  const tabStop = shown.some((p) => p.slug === selected) ? selected : (shown[0]?.slug ?? null);

  const move = (key: string) => {
    if (shown.length === 0) return false;
    const at = Math.max(0, shown.findIndex((p) => p.slug === selected));
    const next = key === "ArrowDown" ? Math.min(shown.length - 1, at + 1) : key === "ArrowUp" ? Math.max(0, at - 1) : key === "Home" ? 0 : key === "End" ? shown.length - 1 : -1;
    if (next < 0) return false;
    const slug = shown[next]!.slug;
    onSelect(slug);
    list.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(slug)}"]`)?.focus();
    return true;
  };

  return (
    <div className="hub-col" data-testid="hub-legend">
      <label className="hub-lbl" htmlFor={LEGEND_SEARCH_ID}>
        {LEGEND_LABEL}
      </label>
      <Input
        id={LEGEND_SEARCH_ID}
        type="search"
        size="md"
        autoComplete="off"
        spellCheck={false}
        placeholder={SEARCH_PLACEHOLDER}
        leadingIcon={<Search aria-hidden="true" />}
        value={query}
        disabled={disabled}
        onChange={(e) => onQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            onQuery("");
          } else if (e.key === "ArrowDown" && shown.length > 0) {
            e.preventDefault();
            move(selected && shown.some((p) => p.slug === selected) ? "ArrowDown" : "Home");
          }
        }}
        data-testid="hub-legend-search"
      />
      <div className="hub-list">
        {shown.length > 0 ? (
          <div
            ref={list}
            role="listbox"
            aria-label="Positions"
            aria-disabled={disabled || undefined}
            data-testid="hub-legend-list"
            onKeyDown={(e) => {
              if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
              if (move(e.key)) e.preventDefault();
            }}
          >
            {shown.map((p) => {
              const on = p.slug === selected;
              return (
                <button
                  key={p.slug}
                  type="button"
                  role="option"
                  aria-selected={on}
                  tabIndex={p.slug === tabStop ? 0 : -1}
                  disabled={disabled}
                  data-slug={p.slug}
                  data-testid="hub-legend-option"
                  className={cn("hub-opt", on && "hub-opt--on")}
                  onClick={() => onSelect(p.slug)}
                >
                  <span className="hub-opt__b" aria-hidden="true">
                    <StaticBoard fen={p.fen} label={p.label} orientation={p.heroSide} data-testid="hub-legend-thumb" />
                  </span>
                  <span className="hub-opt__t">
                    <span className="hub-opt__name">{p.name}</span>
                    <span className="hub-soft hub-opt__sub">{p.sub}</span>
                  </span>
                  {p.theme ? <Tag className="hub-opt__tag">{p.theme}</Tag> : <span />}
                </button>
              );
            })}
          </div>
        ) : null}
        {empty ? (
          <div className="hub-empty" role="status" data-testid="hub-legend-empty">
            <span className="hub-strong">{searchEmptyTitle(query)}</span>
            <span className="hub-soft hub-small">{SEARCH_EMPTY_HINT}</span>
            <Button variant="text" size="md" className="hub-clear" onClick={() => onQuery("")} data-testid="hub-legend-clear">
              {CLEAR_SEARCH}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
