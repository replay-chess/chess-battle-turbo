"use client";
// The admin list table (phase-12 plan §4.9 "AdminTable"; boards V4AdminPositions / V4AdminLegends `.tbl`): a sticky
// header, one selected row (`aria-selected`), ↑/↓ move the selection while the focus stays in the table (the page
// mirrors it to `?selected=` with replaceState), Home/End jump, Enter re-selects. `loading` shows ghost rows with
// `aria-busy`. A sentinel after the last row asks for the next page (`onEndReached`).
import { useEffect, useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type AdminColumn<T> = {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  className?: string;
  /** Header-only class (widths). */
  headClassName?: string;
  /** The column's name on a phone, where each row is a card of "label  value" lines (defaults to a string header). */
  label?: string;
};

export type AdminTableProps<T> = {
  label: string;
  columns: AdminColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  loading?: boolean;
  empty?: React.ReactNode;
  onEndReached?: () => void;
  testId?: string;
};

/** The next selection for an arrow key (clamped; none selected → the first or last row). */
export function nextKey(keys: readonly string[], current: string | null, key: "ArrowDown" | "ArrowUp" | "Home" | "End"): string | null {
  if (!keys.length) return null;
  if (key === "Home") return keys[0]!;
  if (key === "End") return keys[keys.length - 1]!;
  const i = current === null ? -1 : keys.indexOf(current);
  if (i < 0) return key === "ArrowDown" ? keys[0]! : keys[keys.length - 1]!;
  return keys[Math.max(0, Math.min(keys.length - 1, i + (key === "ArrowDown" ? 1 : -1)))]!;
}

export function AdminTable<T>({ label, columns, rows, rowKey, selectedKey, onSelect, loading, empty, onEndReached, testId }: AdminTableProps<T>) {
  const body = useRef<HTMLTableSectionElement | null>(null);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const keys = rows.map(rowKey);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !onEndReached) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onEndReached();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [onEndReached, rows.length]);

  // Keep the selected row in view (keyboard selection, `?selected=` on load).
  useEffect(() => {
    if (!selectedKey) return;
    const row = body.current?.querySelector<HTMLTableRowElement>(`tr[data-key="${CSS.escape(selectedKey)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = nextKey(keys, selectedKey, e.key);
    if (next) {
      onSelect(next);
      body.current?.querySelector<HTMLTableRowElement>(`tr[data-key="${CSS.escape(next)}"]`)?.focus();
    }
  };

  if (loading) {
    return (
      <div aria-busy="true" aria-label={label} className="flex flex-col gap-3 p-3.5" data-testid={testId ? `${testId}-loading` : undefined}>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }
  if (!rows.length && empty) return <>{empty}</>;
  return (
    <>
      {/* Phones (admin-stack, ≤ 600 px): every row is a card of "label  value" lines, so no column sits off the panel
          (plan §4.9 "Nothing is hidden"; verify-1-cycle-2 UI 7). Explicit table roles keep the semantics while the
          elements are laid out as blocks. */}
      <table role="table" aria-label={label} data-testid={testId} className="w-full border-collapse text-body admin-stack:block" onKeyDown={onKeyDown}>
        <thead role="rowgroup" className="admin-stack:sr-only">
          <tr role="row">
            {columns.map((c) => (
              <th
                key={c.key}
                role="columnheader"
                scope="col"
                className={cn(
                  "sticky top-0 z-[1] h-10 border-b border-cb-border bg-cb-surface px-2.5 text-left font-mono text-label font-medium tracking-label whitespace-nowrap text-cb-text-soft uppercase",
                  c.headClassName,
                )}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body} role="rowgroup" className="admin-stack:block">
          {rows.map((row) => {
            const k = rowKey(row);
            const selected = k === selectedKey;
            return (
              <tr
                key={k}
                role="row"
                data-key={k}
                aria-selected={selected}
                tabIndex={selected || (selectedKey === null && k === keys[0]) ? 0 : -1}
                onClick={() => onSelect(k)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(k);
                  }
                }}
                className={cn(
                  "cursor-pointer outline-offset-[-2px] hover:bg-cb-hover admin-stack:flex admin-stack:flex-col admin-stack:border-b admin-stack:border-cb-border-subtle admin-stack:py-2",
                  selected && "bg-cb-fill",
                )}
              >
                {columns.map((c) => {
                  const name = c.label ?? (typeof c.header === "string" ? c.header : undefined);
                  return (
                    <td
                      key={c.key}
                      role="cell"
                      data-label={name}
                      className={cn(
                        "h-[52px] border-b border-cb-border-subtle px-2.5 align-middle vh700:h-12",
                        c.className,
                        "admin-stack:flex admin-stack:h-auto admin-stack:min-h-9 admin-stack:max-w-none admin-stack:min-w-0 admin-stack:items-center admin-stack:gap-3 admin-stack:border-b-0 admin-stack:py-0.5 admin-stack:whitespace-normal",
                        name && "admin-stack:before:w-24 admin-stack:before:shrink-0 admin-stack:before:font-mono admin-stack:before:text-label admin-stack:before:tracking-label admin-stack:before:text-cb-text-soft admin-stack:before:uppercase admin-stack:before:content-[attr(data-label)]",
                      )}
                    >
                      {c.cell(row)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <div ref={sentinel} aria-hidden className="h-px" />
    </>
  );
}
