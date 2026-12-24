"use client";
// `/admin/positions` (phase-12 plan §4.11, §5.7; board V4AdminPositions). Lock mode: the grid
// `minmax(0,1fr) minmax(320px,380px)` with the table panel scrolling on the left and the edit panel on the right.
//
// The list is `qk.admin.list("positions", filters)` (infinite; page 1 server-rendered with `meta.total`), search
// debounced 250 ms with the stale request aborted and the previous rows kept while it loads. The selection lives in
// `?selected=<ref>` (replaceState). Keys: ↑/↓ in the table, `/` focuses search, `N` creates a draft (toast "New draft
// position created"), ⌘/Ctrl+S saves, ⌘/Ctrl+Backspace archives after "Archive this position? …" and Clerk's
// reverification. A dirty form asks "Discard your changes?" before another row is selected. Mutation answers patch the
// row into every cached page; the dashboard tiles go stale. Nothing is optimistic.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type {
  AdminPositionRow,
  AdminPositionStatus,
} from "@repo/contracts/http/admin";
import { MiniBoard } from "@/components/board/MiniBoard";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/empty-state";
import { Tag } from "@/components/ui/tag";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import {
  isReverificationRequired,
  REVERIFICATION_HINT,
} from "@/features/account/model";
import { useStepUp } from "@/components/auth/StepUp";
import { stepUpOutcomeCopy } from "@/components/auth/step-up-flow";
import { ApiError, adminFetch } from "./admin-api";
import { AdminPageHeader } from "./components/AdminNav";
import { AdminTable, type AdminColumn } from "./components/AdminTable";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { useLeaveGuard } from "./useLeaveGuard";
import { formatCount } from "./components/MetricTile";
import {
  PositionEditor,
  SAVED_TOAST,
  type LegendOption,
} from "./components/PositionEditor";

export const SEARCH_DEBOUNCE_MS = 250;
export const NEW_DRAFT_TOAST = "New draft position created";
export const ARCHIVE_TITLE = "Archive this position?";
export const ARCHIVE_BODY =
  "It disappears from the public library. Games that used it keep it.";

export type PositionFilters = {
  q?: string;
  status?: AdminPositionStatus;
  legend?: string;
};
type Page = {
  items: AdminPositionRow[];
  nextCursor: string | null;
  total?: number;
};

const STATUS_PILL: Record<
  AdminPositionStatus,
  { label: string; tone: "good" | "warn" | "neutral" }
> = {
  published: { label: "Published", tone: "good" },
  draft: { label: "Draft", tone: "warn" },
  archived: { label: "Archived", tone: "neutral" },
};

/** Patches one row into every cached page of every positions list (§5.7), or prepends a created one. */
export function patchPages(
  data: InfiniteData<Page> | undefined,
  row: AdminPositionRow,
  prepend = false,
): InfiniteData<Page> | undefined {
  if (!data) return data;
  const has = data.pages.some((p) => p.items.some((r) => r.ref === row.ref));
  if (!has && prepend && data.pages[0]) {
    const [first, ...rest] = data.pages;
    return {
      ...data,
      pages: [
        {
          ...first,
          items: [row, ...first.items],
          total: first.total === undefined ? undefined : first.total + 1,
        },
        ...rest,
      ],
    };
  }
  return {
    ...data,
    pages: data.pages.map((p) => ({
      ...p,
      items: p.items.map((r) => (r.ref === row.ref ? row : r)),
    })),
  };
}

function writeSelected(ref: string | null) {
  try {
    const url = new URL(window.location.href);
    if (ref) url.searchParams.set("selected", ref);
    else url.searchParams.delete("selected");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // replaceState can throw in a sandboxed frame; the selection still works in memory.
  }
}

export function PositionsScreen({
  initialPage,
  initialFilters,
  initialSelected,
  legends,
}: {
  initialPage: Page;
  initialFilters: PositionFilters;
  initialSelected: AdminPositionRow | null;
  legends: LegendOption[];
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const [search, setSearch] = useState(initialFilters.q ?? "");
  const [filters, setFilters] = useState<PositionFilters>(initialFilters);
  const [selectedRef, setSelectedRef] = useState<string | null>(
    initialSelected?.ref ?? initialPage.items[0]?.ref ?? null,
  );
  const [extra, setExtra] = useState<AdminPositionRow | null>(initialSelected);
  const [dirty, setDirty] = useState(false);
  const [pendingRef, setPendingRef] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Debounced search (≥ 2 characters, the API's minimum).
  useEffect(() => {
    const t = setTimeout(() => {
      const q = search.trim().length >= 2 ? search.trim() : undefined;
      setFilters((f) => (f.q === q ? f : { ...f, q }));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [search]);

  const isInitial =
    filters.q === initialFilters.q &&
    filters.status === initialFilters.status &&
    filters.legend === initialFilters.legend;
  const list = useInfiniteQuery({
    queryKey: qk.admin.list("positions", filters),
    queryFn: async ({ pageParam, signal }): Promise<Page> => {
      const res = await adminFetch<AdminPositionRow[]>("/api/admin/positions", {
        query: { ...filters, cursor: pageParam ?? undefined, limit: 50 },
        signal,
      });
      return {
        items: res.data,
        nextCursor: res.meta?.nextCursor ?? null,
        total: res.meta?.total,
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    initialData: isInitial
      ? { pages: [initialPage], pageParams: [null] }
      : undefined,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total;
  const selected =
    rows.find((r) => r.ref === selectedRef) ??
    (extra && extra.ref === selectedRef ? extra : null);

  const select = (ref: string) => {
    if (ref === selectedRef) return;
    if (dirty) {
      setPendingRef(ref);
      return;
    }
    setSelectedRef(ref);
    writeSelected(ref);
  };

  const applyRow = (row: AdminPositionRow, prepend = false) => {
    qc.setQueriesData<InfiniteData<Page>>(
      { queryKey: ["admin", "positions"] },
      (data) => patchPages(data, row, prepend),
    );
    if (extra?.ref === row.ref || prepend) setExtra(row);
    void qc.invalidateQueries({ queryKey: qk.admin.metrics() });
  };

  const createDraft = async () => {
    if (creating) return;
    if (dirty) {
      notify.info("Save or discard your changes first.");
      return;
    }
    setCreating(true);
    try {
      const res = await adminFetch<AdminPositionRow>("/api/admin/positions", {
        method: "POST",
        body: {},
      });
      applyRow(res.data, true);
      setSelectedRef(res.data.ref);
      writeSelected(res.data.ref);
      notify.success(NEW_DRAFT_TOAST);
    } catch (err) {
      notify.error(
        err instanceof ApiError && err.code === "conflict"
          ? err.message
          : "Failed to create the draft position. Try again.",
      );
    } finally {
      setCreating(false);
    }
  };

  // fix-r17 F1: our "confirm it's you" dialog (rendered below), not Clerk's modal.
  const [archive, stepUpDialog] = useStepUp(
    async (ref: string) => {
      try {
        return await adminFetch<undefined>(
          `/api/admin/positions/${encodeURIComponent(ref)}`,
          { method: "DELETE" },
        );
      } catch (err) {
        if (isReverificationRequired(err)) return REVERIFICATION_HINT;
        throw err;
      }
    },
    { action: "archive this position" },
  );

  const confirmArchive = async () => {
    if (!selected) return;
    setArchiveError(null);
    try {
      await archive(selected.ref);
      applyRow({ ...selected, status: "archived", version: Date.now() });
      void qc.invalidateQueries({ queryKey: ["admin", "positions"] });
      notify.success("Position archived");
    } catch (err) {
      setArchiveError(
        stepUpOutcomeCopy(err) ?? "Failed to archive the position. Try again.",
      );
      throw err;
    }
  };

  // `/` focuses search, `N` creates a draft (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing =
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        void createDraft();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A dirty form also guards a reload, a tab close and an in-app link (verify-1 UI finding 3).
  const leaveGuard = useLeaveGuard(
    dirty,
    "Your edits to this position have not been saved.",
  );

  const columns: AdminColumn<AdminPositionRow>[] = [
    {
      key: "board",
      header: <span className="sr-only">Board</span>,
      headClassName: "w-14",
      cell: (r) => <MiniBoard fen={r.fen} size={40} />,
    },
    {
      key: "game",
      header: "Game",
      // The flexible column: it takes the width the others leave and truncates inside it, so long titles never push
      // the table wider than its panel (an auto-layout table sizes a nowrap cell to its full text otherwise).
      className: "w-full max-w-0",
      cell: (r) => (
        <span className="flex min-w-0 flex-col leading-[1.3]">
          <span className="truncate">{r.title ?? "Untitled position"}</span>
          {r.event ? (
            <span className="truncate text-ui text-cb-text-secondary">
              {r.event}
            </span>
          ) : null}
          {/* Under 1100 px the legend joins this cell instead of its own column (verify-2 UI finding 7). */}
          <span className="hidden truncate text-ui text-cb-text-secondary narrow:block">
            {r.legend?.name ?? "No legend"}
          </span>
        </span>
      ),
    },
    // Under 1100 px (125-150 % zoom, iPad) the legend and the year give way so the table fits its panel without a
    // sideways scroll and Status stays in view (verify-1 UI finding 12, verify-2 UI finding 7).
    {
      key: "legend",
      header: "Legend",
      headClassName: "narrow:hidden",
      className: "narrow:hidden",
      cell: (r) => <span className="truncate">{r.legend?.name ?? "—"}</span>,
    },
    {
      key: "year",
      header: "Year",
      headClassName: "narrow:hidden",
      className: "font-mono tabular-nums narrow:hidden",
      cell: (r) => r.year ?? "—",
    },
    {
      key: "status",
      header: "Status",
      cell: (r) => (
        <Tag tone={STATUS_PILL[r.status].tone} size="md">
          {STATUS_PILL[r.status].label}
        </Tag>
      ),
    },
  ];

  return (
    <>
      <AdminPageHeader title="Chess positions" />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(320px,380px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_300px] admin-stack:grid-cols-1 admin-stack:grid-rows-none">
        <section
          aria-label="Positions"
          className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border border-cb-border bg-cb-surface"
        >
          <div className="flex flex-wrap items-center gap-2.5 border-b border-cb-border px-3.5 py-3">
            <Input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                total === undefined
                  ? "Search positions"
                  : `Search ${formatCount(total)} positions`
              }
              aria-label="Search positions"
              className="max-w-[300px]"
            />
            <Select
              aria-label="Status"
              value={filters.status ?? ""}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  status: (e.target.value || undefined) as
                    | AdminPositionStatus
                    | undefined,
                }))
              }
              className="w-auto"
            >
              <option value="">All statuses</option>
              <option value="published">Published</option>
              <option value="draft">Drafts</option>
              <option value="archived">Archived</option>
            </Select>
            <span
              className="font-mono text-ui text-cb-text-secondary"
              data-testid="positions-shown"
            >
              {rows.length} shown
            </span>
            <span className="flex-1" />
            <Button
              onClick={() => void createDraft()}
              loading={creating}
              loadingLabel="Creating…"
              iconStart={<Plus aria-hidden className="size-4" />}
            >
              New Position
            </Button>
          </div>
          <div className="min-h-0 overflow-y-auto">
            <AdminTable
              label="Positions"
              testId="positions-table"
              columns={columns}
              rows={rows}
              rowKey={(r) => r.ref}
              selectedKey={selectedRef}
              onSelect={select}
              loading={list.isPending}
              onEndReached={
                list.hasNextPage && !list.isFetchingNextPage
                  ? () => void list.fetchNextPage()
                  : undefined
              }
              empty={
                <EmptyState
                  size="card"
                  title="No positions match"
                  body="Try another search, or create a new position."
                />
              }
            />
          </div>
        </section>
        {selected ? (
          <PositionEditor
            key={`${selected.ref}:${selected.version}`}
            row={selected}
            legends={legends}
            onSaved={(row) => {
              applyRow(row);
              notify.success(SAVED_TOAST);
            }}
            onSelectRef={(ref) => {
              setDirty(false);
              setSelectedRef(ref);
              writeSelected(ref);
              if (!rows.some((r) => r.ref === ref))
                router.replace(
                  `/admin/positions?selected=${encodeURIComponent(ref)}`,
                );
            }}
            onReload={() => {
              void qc.invalidateQueries({ queryKey: ["admin", "positions"] });
              router.refresh();
            }}
            onArchive={() => {
              setArchiveError(null);
              setArchiveOpen(true);
            }}
            onDirtyChange={setDirty}
          />
        ) : (
          <section
            aria-label="Edit position"
            className="flex items-center justify-center border border-cb-border bg-cb-surface p-6 text-cb-text-secondary"
          >
            Select a position to edit it.
          </section>
        )}
      </div>
      {stepUpDialog}
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={ARCHIVE_TITLE}
        description={ARCHIVE_BODY}
        confirmLabel="Archive"
        busyLabel="Archiving…"
        onConfirm={confirmArchive}
        error={archiveError}
      />
      <ConfirmDialog
        open={pendingRef !== null}
        onOpenChange={(open) => (open ? undefined : setPendingRef(null))}
        title="Discard your changes?"
        description="Your edits to this position have not been saved."
        confirmLabel="Discard"
        onConfirm={async () => {
          const next = pendingRef;
          setDirty(false);
          setPendingRef(null);
          if (next) {
            setSelectedRef(next);
            writeSelected(next);
          }
        }}
      />
      {leaveGuard}
    </>
  );
}
