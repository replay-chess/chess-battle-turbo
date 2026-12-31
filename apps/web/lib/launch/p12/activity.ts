/**
 * Adapter AD-1 (phase-13 plan §4 S4; interface check §3): the admin activity feed's text for the `audit_logs` rows
 * Phase 13 writes (category SYSTEM). Swapped at the Phase 13 merge onto dev: Phase 12's row builder
 * (`lib/admin/activity-format.ts` `line()`, ADM-2 `GET /api/admin/activity`) uses `launchActivityBody(row)` for
 * `category = SYSTEM` before its own free-form text; P12's feed draws the time and kind columns itself, so it takes the
 * body, not `launchActivityText` (which keeps the "HH:MM · System · …" one-line form for plain-text reports).
 * `opsFreshness` reads the same rows.
 *
 *   launch.data_migrated   "Production data migrated · 104 users · 378 games · 3,641 openings"   (verify-counts.ts)
 *   launch.opened          "New app opened to everyone"                                           (open.ts)
 *   backup.completed       "Nightly backup OK · 18.2 MB · 41 s"   (jobs/backup.ts meta plainBytes, durationMs;
 *                          "Manual backup OK …" for a manual run, "… · smaller than the last" when suspectShrink)
 *   backup.failed          "Nightly backup failed · retry 2 of 3" (meta attempt, retriesLeft); the last attempt:
 *                          "Nightly backup failed · no retries left"
 *   backup.restore_drill   "Restore drill passed · 52 tables match" (meta ok, tables; audit-note.ts from
 *                          scripts/ops/restore-drill.sh); a failed drill: "Restore drill failed · 3 tables differ"
 *   launch.window_started / launch.window_aborted / launch.rollback / launch.rehearsal (the other actions P13-D2's
 *                          audit-note.ts accepts): "Launch window started", "Launch window aborted", "Launch rolled
 *                          back", "Launch rehearsal recorded"
 *
 * The line is "HH:MM · System · <text>" in the viewer's time zone (P12's feed format). Any other action, or a category
 * other than SYSTEM, returns null so the caller keeps its own text. Pure and zod-free (safe in any bundle); meta values
 * that are missing or not numbers simply drop their part of the line.
 */

/** The P13 actions this adapter renders. */
export const LAUNCH_ACTIVITY_ACTIONS = [
  "launch.data_migrated",
  "launch.opened",
  "backup.completed",
  "backup.failed",
  "backup.restore_drill",
  "launch.window_started",
  "launch.window_aborted",
  "launch.rollback",
  "launch.rehearsal",
] as const;
export type LaunchActivityAction = (typeof LAUNCH_ACTIVITY_ACTIONS)[number];

/** The fields of an `audit_logs` row the feed has (P12's ActivityRow carries at least these). */
export interface LaunchActivityRow {
  category: string;
  action: string;
  at: Date | string;
  meta?: Record<string, unknown> | null;
}

const count = new Intl.NumberFormat("en-US");

function numberOf(meta: Record<string, unknown>, key: string): number | null {
  const v = meta[key];
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 18_200_000 → "18.2 MB" (decimal megabytes, as R2 and Neon report sizes). */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

/** 41_200 → "41 s"; 125_000 → "2 min 5 s". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
}

/** The row's text without the time ("Nightly backup OK · 18.2 MB · 41 s"), or null for a row this adapter does not own. */
export function launchActivityBody(row: LaunchActivityRow): string | null {
  if (row.category !== "SYSTEM") return null;
  const meta = row.meta ?? {};
  const parts = (head: string, ...rest: (string | null)[]) => [head, ...rest.filter((p): p is string => p !== null)].join(" · ");
  switch (row.action as LaunchActivityAction) {
    case "launch.data_migrated": {
      const n = (key: string, noun: string) => {
        const v = numberOf(meta, key);
        return v === null ? null : `${count.format(v)} ${noun}`;
      };
      return parts("Production data migrated", n("users", "users"), n("games", "games"), n("openings", "openings"));
    }
    case "launch.opened":
      return "New app opened to everyone";
    case "backup.completed": {
      const bytes = numberOf(meta, "plainBytes");
      const ms = numberOf(meta, "durationMs");
      return parts(
        meta.manual === true ? "Manual backup OK" : "Nightly backup OK",
        bytes === null ? null : formatMegabytes(bytes),
        ms === null ? null : formatDuration(ms),
        meta.suspectShrink === true ? "smaller than the last" : null,
      );
    }
    case "backup.failed": {
      const attempt = numberOf(meta, "attempt");
      const left = numberOf(meta, "retriesLeft");
      const head = meta.manual === true ? "Manual backup failed" : "Nightly backup failed";
      if (left === 0 || meta.terminal === true) return parts(head, "no retries left");
      if (attempt === null || left === null) return head;
      return parts(head, `retry ${attempt} of ${attempt + left - 1}`);
    }
    case "backup.restore_drill": {
      const tables = numberOf(meta, "tables");
      const passed = meta.ok !== false;
      if (passed) return parts("Restore drill passed", tables === null ? null : `${count.format(tables)} tables match`);
      const differ = numberOf(meta, "tablesDiffer");
      return parts("Restore drill failed", differ === null ? null : `${count.format(differ)} tables differ`);
    }
    case "launch.window_started":
      return "Launch window started";
    case "launch.window_aborted":
      return "Launch window aborted";
    case "launch.rollback":
      return "Launch rolled back";
    case "launch.rehearsal":
      return "Launch rehearsal recorded";
    default:
      return null;
  }
}

/** "HH:MM" of `at` in `timeZone` (24-hour). */
export function activityTime(at: Date | string, timeZone = "UTC"): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(at));
}

/** The feed line "HH:MM · System · <text>" for a P13 row, or null (the caller keeps its own text). */
export function launchActivityText(row: LaunchActivityRow, opts: { timeZone?: string } = {}): string | null {
  const body = launchActivityBody(row);
  return body === null ? null : `${activityTime(row.at, opts.timeZone)} · System · ${body}`;
}
