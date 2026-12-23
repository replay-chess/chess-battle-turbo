// The `backup` slice (phase-13 plan §7.4, §7.6, D9): DAILY_PLAN's BACKUP rows. With BACKUP_ENABLED on (the production
// worker only) it plans every 21:00 UTC of the 26-h window as `backup:<day>` (schedule.ts); off (dev, local, CI) it
// plans nothing, so no backup runs unless someone asks for one (seed-recurring.ts --backup-now). No run(), no
// statements(): the slice adds no round trip to HOUSEKEEPING's batch, only its plan rows.
import { backupEnabled } from "../../config/env";
import { backupRow, backupTimes } from "../../backup/schedule";
import type { RecurringSlice } from "./types";

let fromEnv: boolean | null = null;
/** BACKUP_ENABLED of this process (parsed once; boot already refused a bad backup env). */
function envEnabled(): boolean {
  fromEnv ??= backupEnabled(process.env);
  return fromEnv;
}

/** The slice; `enabled` overrides the env (tests). */
export function backupSlice(enabled: () => boolean = envEnabled): RecurringSlice {
  return {
    id: "backup",
    plan: (window) => (enabled() ? backupTimes(window).map(backupRow) : []),
  };
}
