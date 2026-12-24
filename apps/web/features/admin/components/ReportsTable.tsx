"use client";
// The reports list (phase-12 plan §4.15): an AdminTable over P5's `reports` with Reported (kind + label), Reason, Note
// (truncated), Reporter and Age. Reporter names are public display names ("Deleted player" for a removed account).
import type { ReportRow } from "@repo/contracts/http/admin";
import { AdminTable, type AdminColumn } from "./AdminTable";

export const REASON_LABEL: Record<ReportRow["reason"], string> = {
  cheating: "Cheating",
  abuse: "Abuse",
  inappropriate_name: "Inappropriate name",
  wrong_solution: "Wrong solution",
  better_move: "Better move",
  illegal_move: "Illegal move",
  text_wrong: "Text is wrong",
  other: "Other",
};

export const TARGET_LABEL: Record<ReportRow["targetType"], string> = {
  user: "Player",
  game: "Game",
  mistake: "Mistake",
  puzzle: "Puzzle",
  lesson: "Lesson",
  position: "Position",
  coach_message: "Coach message",
};

/** The share code of a reported shared position (a catalogue position is reported by its ref); null for anything else. */
export function sharedPositionCode(r: Pick<ReportRow, "targetType" | "targetRef">): string | null {
  return r.targetType === "position" && /^[0-9a-hjkmnp-tv-z]{8}$/.test(r.targetRef) ? r.targetRef : null;
}

/** Where the edit panel's Reported link goes; null when the target has no page. */
export function targetHref(r: ReportRow): string | null {
  if (r.targetType === "user" && /^c[a-z0-9]{20,31}$/.test(r.targetRef)) return `/profile/${r.targetRef}`;
  if (r.targetType === "position" && /^c[a-z0-9]{20,31}$/.test(r.targetRef)) return `/admin/positions?selected=${r.targetRef}`;
  // A shared position opens on its public page, with the note as others see it.
  const code = sharedPositionCode(r);
  if (code) return `/s/${code}`;
  // A reported game opens on the game screen (its replay once it ended; verify-1 UI finding 13).
  if (r.targetType === "game" && /^c[a-z0-9]{20,31}$/.test(r.targetRef)) return `/game/${r.targetRef}`;
  return null;
}

/** "3 min", "5 h", "2 d" since `iso` at `nowMs`. */
export function ageOf(iso: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} d`;
}

export function ReportsTable({
  rows,
  selectedRef,
  onSelect,
  loading,
  nowMs,
  empty,
  onEndReached,
}: {
  rows: readonly ReportRow[];
  selectedRef: string | null;
  onSelect: (ref: string) => void;
  loading?: boolean;
  nowMs: number;
  empty: React.ReactNode;
  onEndReached?: () => void;
}) {
  const columns: AdminColumn<ReportRow>[] = [
    {
      key: "target",
      header: "Reported",
      cell: (r) => (
        <span className="flex min-w-0 flex-col leading-[1.3]">
          <span className="truncate">{r.targetLabel}</span>
          <span className="text-ui text-cb-text-secondary">{TARGET_LABEL[r.targetType]}</span>
        </span>
      ),
    },
    { key: "reason", header: "Reason", cell: (r) => REASON_LABEL[r.reason] },
    { key: "note", header: "Note", className: "max-w-[240px]", cell: (r) => <span className="line-clamp-1 text-cb-text-secondary">{r.note ?? "—"}</span> },
    { key: "reporter", header: "Reporter", cell: (r) => <span className="truncate">{r.reporter?.username ?? r.reporter?.displayName ?? "Deleted player"}</span> },
    { key: "age", header: "Age", className: "font-mono tabular-nums text-cb-text-secondary", cell: (r) => ageOf(r.createdAt, nowMs) },
  ];
  return (
    <AdminTable
      label="Reports"
      testId="reports-table"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.ref}
      selectedKey={selectedRef}
      onSelect={onSelect}
      loading={loading}
      empty={empty}
      onEndReached={onEndReached}
    />
  );
}
