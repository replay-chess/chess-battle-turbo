"use client";
// The list + editor demo states of `/dev/ui/admin` (phase-12 plan §4.16): the real AdminTable, PositionEditor,
// LegendEditor and ReportsTable over fixtures, with every request off (`demoState`, no-op callbacks).
import { useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { AdminPageHeader } from "./components/AdminNav";
import { AdminTable } from "./components/AdminTable";
import { LegendEditor } from "./components/LegendEditor";
import { PositionEditor } from "./components/PositionEditor";
import { ReportsTable } from "./components/ReportsTable";
import { DEMO_BROKEN_FEN, DEMO_LEGENDS, DEMO_POSITIONS, DEMO_REPORTS } from "./fixtures";

const GRID =
  "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(320px,380px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_300px] admin-stack:grid-cols-1 admin-stack:grid-rows-none";
const PANEL = "min-h-0 overflow-y-auto border border-cb-border bg-cb-surface";
const noop = () => undefined;

export function AdminDemoLists({ screen, state }: { screen: "positions" | "legends" | "reports"; state: string }) {
  const [selected, setSelected] = useState<string | null>(screen === "legends" ? DEMO_LEGENDS[1]!.ref : screen === "reports" ? DEMO_REPORTS[0]!.ref : DEMO_POSITIONS[0]!.ref);
  if (screen === "positions") {
    const base = DEMO_POSITIONS.find((p) => p.ref === selected) ?? DEMO_POSITIONS[0]!;
    const row = state === "fen_invalid" ? { ...base, fen: DEMO_BROKEN_FEN } : base;
    return (
      <>
        <AdminPageHeader title="Chess positions" />
        <div className={GRID}>
          <section aria-label="Positions" className={PANEL}>
            <AdminTable
              label="Positions"
              columns={[
                { key: "game", header: "Game", cell: (r) => r.title },
                { key: "legend", header: "Legend", cell: (r) => r.legend?.name ?? "—" },
                { key: "year", header: "Year", className: "font-mono", cell: (r) => r.year },
                { key: "status", header: "Status", cell: (r) => (r.status === "published" ? "Published" : "Draft") },
              ]}
              rows={DEMO_POSITIONS}
              rowKey={(r) => r.ref}
              selectedKey={selected}
              onSelect={setSelected}
              loading={state === "loading"}
            />
          </section>
          <PositionEditor
            key={`${row.ref}:${state}`}
            row={row}
            legends={DEMO_LEGENDS.map((l) => ({ ref: l.ref, name: l.name }))}
            onSaved={noop}
            onSelectRef={noop}
            onReload={noop}
            onArchive={noop}
            onDirtyChange={noop}
            demoState={state === "saving" ? "saving" : state === "error" ? "error" : undefined}
          />
        </div>
      </>
    );
  }
  if (screen === "legends") {
    const row = DEMO_LEGENDS.find((l) => l.ref === selected) ?? DEMO_LEGENDS[0]!;
    return (
      <>
        <AdminPageHeader title="Legends" />
        <div className={GRID}>
          <section aria-label="Legends" className={PANEL}>
            <AdminTable
              label="Legends"
              columns={[
                { key: "name", header: "Legend", cell: (r) => r.name },
                { key: "era", header: "Era", cell: (r) => r.era },
                { key: "style", header: "Style", cell: (r) => r.style },
                { key: "positions", header: "Positions", className: "text-right font-mono", cell: (r) => r.positions },
              ]}
              rows={DEMO_LEGENDS}
              rowKey={(r) => r.ref}
              selectedKey={selected}
              onSelect={setSelected}
              loading={state === "loading"}
            />
          </section>
          <LegendEditor
            key={`${row.ref}:${state}`}
            row={row}
            onSaved={noop}
            onReload={noop}
            onDirtyChange={noop}
            demoState={state === "saving" ? "saving" : state === "error" ? "error" : undefined}
          />
        </div>
      </>
    );
  }
  const rows = state === "empty" ? [] : DEMO_REPORTS;
  return (
    <>
      <AdminPageHeader title="Reports" />
      <div className={GRID}>
        <section aria-label="Reports" className={PANEL}>
          <ReportsTable
            rows={rows}
            selectedRef={selected}
            onSelect={setSelected}
            nowMs={Date.parse("2026-11-02T12:00:00.000Z")}
            empty={<EmptyState size="card" title="No open reports" body="Reports from players appear here." />}
          />
        </section>
        <section aria-label="Report" className={`${PANEL} p-[18px]`}>
          <p className="m-0 text-cb-text-secondary">{rows.find((r) => r.ref === selected)?.note ?? "Select a report to see it."}</p>
        </section>
      </div>
    </>
  );
}
