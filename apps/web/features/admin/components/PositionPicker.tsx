"use client";
// The tournament form's positions (phase-12 plan §4.14 `PositionPicker`, §5.7): a combobox searching PUBLISHED positions
// (`GET /api/admin/positions?status=published&q=`, debounced 250 ms, the stale request aborted, the previous results
// kept while the next load) above the ordered picks, "played in order, one per round", each with ↑/↓ reorder buttons
// and Remove. 1–10 positions.
//
// WAI-ARIA 1.2 combobox: the input owns the listbox (`aria-controls`, `aria-expanded`, `aria-activedescendant`); ↓/↑
// move the active option, Enter picks it, Escape closes. The listbox opens in the flow under the input (no popup to be
// clipped by the form's scroll panel). Options already picked carry `aria-selected="true"`; picking one again removes it.
// The query shares `qk.admin.list("positions", f)` and its page shape with the positions screen, so a row that screen
// patches is patched here too.
import { useEffect, useId, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import type { AdminPositionRow } from "@repo/contracts/http/admin";
import { TOURNAMENT_POSITIONS_MAX } from "@repo/contracts/http/tournaments.plain";
import { MiniBoard } from "@/components/board/MiniBoard";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/field";
import { qk } from "@/lib/api/keys";
import { cn } from "@/lib/utils";
import { adminFetch } from "../admin-api";
import { moveItem, pickLabelOf, type PickedPosition } from "./tournament-model";

export const PICKER_DEBOUNCE_MS = 250;
export const PICKER_FULL_HINT = `${TOURNAMENT_POSITIONS_MAX} positions is the most an arena can hold.`;

type Page = { items: AdminPositionRow[]; nextCursor: string | null; total?: number };

export type PositionPickerProps = {
  /** The control id (the Field label and the form's focus-first-invalid point here). */
  id: string;
  value: PickedPosition[];
  onChange: (next: PickedPosition[]) => void;
  /** Injected by the kit's Field (its hint and error ids). */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  disabled?: boolean;
};

export function PositionPicker({ id, value, onChange, "aria-describedby": describedBy, "aria-invalid": invalid, disabled }: PositionPickerProps) {
  const listId = useId();
  const [text, setText] = useState("");
  const [q, setQ] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const next = text.trim().length >= 2 ? text.trim().slice(0, 64) : undefined;
      setQ((cur) => (cur === next ? cur : next));
      setActive(0);
    }, PICKER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  const filters = { status: "published" as const, q };
  const results = useInfiniteQuery({
    queryKey: qk.admin.list("positions", filters),
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const res = await adminFetch<AdminPositionRow[]>("/api/admin/positions", { query: { ...filters, cursor: pageParam ?? undefined, limit: 50 }, signal });
      return { items: res.data, nextCursor: res.meta?.nextCursor ?? null, total: res.meta?.total };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    enabled: open,
    staleTime: 30_000,
  });
  const options = (results.data?.pages.flatMap((p) => p.items) ?? []).filter((r) => r.status === "published");
  const picked = new Set(value.flatMap((p) => (p.ref ? [p.ref] : [])));
  const full = value.length >= TOURNAMENT_POSITIONS_MAX;

  // Close on a click outside the picker. On `click`, not `pointerdown`: the listbox sits in the flow, so closing it on the
  // press moved whatever was pressed below it (the footer's Create button) before the release, and that click was lost.
  // The path is fixed at dispatch, so an option React re-rendered meanwhile still counts as inside.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrap.current && !e.composedPath().includes(wrap.current)) setOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [open]);

  const toggle = (row: AdminPositionRow) => {
    if (picked.has(row.ref)) {
      onChange(value.filter((p) => p.ref !== row.ref));
      return;
    }
    if (full) return;
    onChange([...value, { ref: row.ref, label: pickLabelOf(row), fen: row.fen }]);
  };

  const optionId = (i: number) => `${listId}-o${i}`;
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (!options.length) return;
      setActive((i) => (e.key === "ArrowDown" ? Math.min(options.length - 1, i + 1) : Math.max(0, i - 1)));
    } else if (e.key === "Enter") {
      // Enter in the search never submits the form.
      e.preventDefault();
      const row = options[active];
      if (open && row) toggle(row);
      else setOpen(true);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") {
      // Focus leaves the search, and the list closes with it.
      setOpen(false);
    }
  };

  // Keep the active option in view.
  useEffect(() => {
    if (!open) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  });

  const count = value.length;
  return (
    <div ref={wrap} className="flex min-w-0 flex-col gap-2" data-testid="position-picker">
      <Input
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && options[active] ? optionId(active) : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder="Search published positions"
        leadingIcon={<Search aria-hidden className="size-4" />}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Published positions"
        aria-multiselectable="true"
        aria-busy={results.isFetching || undefined}
        hidden={!open}
        data-testid="position-options"
        className="m-0 max-h-[232px] list-none overflow-y-auto border border-cb-border-strong bg-cb-surface p-0 vh700:max-h-[176px]"
      >
        {results.isPending ? (
          <li role="presentation" className="flex min-h-11 items-center px-3 text-ui text-cb-text-secondary">
            Loading positions…
          </li>
        ) : results.isError ? (
          <li role="presentation" className="flex min-h-11 items-center px-3 text-ui text-cb-bad">
            Positions didn&apos;t load. Type again to retry.
          </li>
        ) : options.length === 0 ? (
          <li role="presentation" className="flex min-h-11 items-center px-3 text-ui text-cb-text-secondary">
            No published position matches.
          </li>
        ) : (
          options.map((row, i) => {
            const on = picked.has(row.ref);
            const blocked = !on && full;
            return (
              <li
                key={row.ref}
                id={optionId(i)}
                role="option"
                aria-selected={on}
                aria-disabled={blocked || undefined}
                data-ref={row.ref}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  setActive(i);
                  toggle(row);
                }}
                className={cn(
                  "flex min-h-12 cursor-pointer items-center gap-2.5 border-b border-cb-border-subtle px-3 last:border-b-0",
                  i === active && "bg-cb-fill",
                  on && "font-medium",
                  blocked && "cursor-not-allowed text-cb-text-disabled",
                )}
              >
                <MiniBoard fen={row.fen} size={32} orientation={row.sideToMove} />
                <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
                  <span className="truncate">{pickLabelOf(row)}</span>
                  {row.legend ? <span className="truncate text-ui text-cb-text-secondary">{row.legend.name}</span> : null}
                </span>
                {on ? <span className="font-mono text-label tracking-label text-cb-text-soft uppercase">Picked</span> : null}
              </li>
            );
          })
        )}
      </ul>
      {full ? <p className="m-0 text-xs text-cb-text-soft">{PICKER_FULL_HINT}</p> : null}
      {count > 0 ? (
        <ol aria-label="Picked positions, in play order" className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="picked-positions">
          {value.map((p, i) => (
            <li
              key={`${p.ref ?? "gone"}-${i}`}
              data-ref={p.ref ?? undefined}
              className="flex min-h-12 items-center gap-2.5 border border-cb-border bg-cb-surface pl-2.5"
            >
              <span className="w-5 shrink-0 text-center font-mono text-ui text-cb-text-soft tabular-nums">{i + 1}</span>
              <MiniBoard fen={p.fen} size={32} />
              <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
                <span className="truncate">{p.label}</span>
                {p.ref === null ? <span className="truncate text-xs text-cb-text-soft">No longer in the library</span> : null}
              </span>
              <span className="flex shrink-0">
                <IconButton
                  variant="ghost"
                  label={`Move ${p.label} up`}
                  icon={<ArrowUp className="size-4" />}
                  disabled={disabled || i === 0}
                  onClick={() => onChange(moveItem(value, i, -1))}
                />
                <IconButton
                  variant="ghost"
                  label={`Move ${p.label} down`}
                  icon={<ArrowDown className="size-4" />}
                  disabled={disabled || i === count - 1}
                  onClick={() => onChange(moveItem(value, i, 1))}
                />
                <IconButton
                  variant="ghost"
                  label={`Remove ${p.label}`}
                  icon={<X className="size-4" />}
                  disabled={disabled}
                  onClick={() => onChange(value.filter((_, j) => j !== i))}
                />
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
