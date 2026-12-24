"use client";
// `/admin/legends` (phase-12 plan §4.12, §5.7; board V4AdminLegends). The whole legend set (≤ 100 rows) arrives with the
// page and is filtered on the client (no search requests); columns Legend (avatar), Era, Style, Positions; the edit panel
// on the right. [New Legend] opens the editor in create mode. The selection lives in `?selected=` (replaceState); a
// dirty form asks "Discard your changes?" first. A saved row replaces the one in the list; the dashboard tiles go stale.
// There is no Delete (legend removal stays a database task).
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { AdminLegendRow } from "@repo/contracts/http/admin";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/field";
import { qk } from "@/lib/api/keys";
import { AdminPageHeader } from "./components/AdminNav";
import { AdminTable, type AdminColumn } from "./components/AdminTable";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { useLeaveGuard } from "./useLeaveGuard";
import { LegendEditor } from "./components/LegendEditor";

/** Case- and accent-insensitive name/era/style match. */
export function filterLegends(rows: readonly AdminLegendRow[], query: string): AdminLegendRow[] {
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const q = fold(query.trim());
  if (!q) return [...rows];
  return rows.filter((r) => fold(`${r.name} ${r.era} ${r.style ?? ""}`).includes(q));
}

function writeSelected(ref: string | null) {
  try {
    const url = new URL(window.location.href);
    if (ref) url.searchParams.set("selected", ref);
    else url.searchParams.delete("selected");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // The selection still works in memory.
  }
}

const NEW = "__new__";

export function LegendsScreen({
  legends,
  initialSelected,
  initialQuery,
  uploadsAvailable = true,
}: {
  legends: AdminLegendRow[];
  initialSelected: string | null;
  initialQuery: string;
  /** fix-r16 item 4: false when this deployment has no portrait storage (ADM-9 would answer 503 `not_configured`). */
  uploadsAvailable?: boolean;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const [rows, setRows] = useState<AdminLegendRow[]>(legends);
  const [query, setQuery] = useState(initialQuery);
  const [selected, setSelected] = useState<string | null>(initialSelected ?? legends[0]?.ref ?? null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  // A dirty form guards a reload, a tab close and an in-app link, as a row switch (verify-1 UI finding 3).
  const leaveGuard = useLeaveGuard(dirty, "Your edits to this legend have not been saved.");

  const shown = filterLegends(rows, query);
  const row = selected === NEW ? null : (rows.find((r) => r.ref === selected) ?? null);

  const choose = (ref: string) => {
    if (ref === selected) return;
    if (dirty) return setPending(ref);
    setSelected(ref);
    writeSelected(ref === NEW ? null : ref);
  };

  const columns: AdminColumn<AdminLegendRow>[] = [
    { key: "avatar", header: <span className="sr-only">Portrait</span>, headClassName: "w-12", cell: (r) => <Avatar name={r.name} src={r.profilePhotoUrl} size={36} /> },
    { key: "name", header: "Legend", cell: (r) => <span className="truncate">{r.name}</span> },
    { key: "era", header: "Era", className: "font-mono text-ui text-cb-text-secondary", cell: (r) => r.era },
    { key: "style", header: "Style", className: "text-cb-text-secondary", cell: (r) => <span className="line-clamp-1">{r.style ?? "—"}</span> },
    { key: "positions", header: "Positions", headClassName: "text-right", className: "text-right font-mono tabular-nums", cell: (r) => r.positions },
  ];

  return (
    <>
      <AdminPageHeader title="Legends" />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(320px,380px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_300px] admin-stack:grid-cols-1 admin-stack:grid-rows-none">
        <section aria-label="Legends" className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border border-cb-border bg-cb-surface">
          <div className="flex items-center gap-2.5 border-b border-cb-border px-3.5 py-3">
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${rows.length} legends`}
              aria-label="Search legends"
              className="max-w-[300px]"
            />
            <span className="flex-1" />
            <Button onClick={() => choose(NEW)} iconStart={<Plus aria-hidden className="size-4" />}>
              New Legend
            </Button>
          </div>
          <div className="min-h-0 overflow-y-auto">
            <AdminTable
              label="Legends"
              testId="legends-table"
              columns={columns}
              rows={shown}
              rowKey={(r) => r.ref}
              selectedKey={selected === NEW ? null : selected}
              onSelect={choose}
              empty={<EmptyState size="card" title="No legends match" body="Try another name, era or style." />}
            />
          </div>
        </section>
        {selected === NEW || row ? (
          <LegendEditor
            key={row ? `${row.ref}:${row.version}` : NEW}
            row={row}
            uploadsAvailable={uploadsAvailable}
            onSaved={(saved, created) => {
              setRows((rs) => (created ? [...rs, saved].sort((a, b) => a.name.localeCompare(b.name)) : rs.map((r) => (r.ref === saved.ref ? saved : r))));
              setDirty(false);
              setSelected(saved.ref);
              writeSelected(saved.ref);
              void qc.invalidateQueries({ queryKey: qk.admin.metrics() });
            }}
            onReload={() => router.refresh()}
            onDirtyChange={setDirty}
          />
        ) : (
          <section aria-label="Edit legend" className="flex items-center justify-center border border-cb-border bg-cb-surface p-6 text-cb-text-secondary">
            Select a legend to edit it.
          </section>
        )}
      </div>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
        title="Discard your changes?"
        description="Your edits to this legend have not been saved."
        confirmLabel="Discard"
        onConfirm={async () => {
          const next = pending;
          setDirty(false);
          setPending(null);
          if (next) {
            setSelected(next);
            writeSelected(next === NEW ? null : next);
          }
        }}
      />
      {leaveGuard}
    </>
  );
}
