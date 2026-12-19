// The recurring slices, in the order HOUSEKEEPING runs them (phase-03 plan §7.7). DAILY_PLAN (../daily-plan.ts) runs
// last and asks every slice with a `plan()` for its timed rows. Later phases add one file and one line here.
import { coachHousekeeping } from "./coach-housekeeping";
import { challengesSlice } from "./challenges";
import { evalcacheTrim } from "./evalcache-trim";
import { housekeepingPlan } from "./housekeeping-plan";
import { importBackstop } from "./import-backstop";
import { pruneJobs } from "./prune-jobs";
import { pruneRateLimits } from "./prune-rate-limits";
import { pruneShares } from "./prune-shares";
import { regradeSweep } from "./regrade-sweep";
import { trainingHygiene } from "./training-hygiene";
import { weaknessSlice } from "./weakness";
// P10 (phase-10 plan §7.8): DST before reminders (the reminder minutes it plans must already be shifted).
import { p10Dst } from "./p10-dst";
import { p10Housekeeping } from "./p10-housekeeping";
import { p10Milestones } from "./p10-milestones";
import { p10Reminders } from "./p10-reminders";
import { p10Weekly } from "./p10-weekly";
// P13 (phase-13 plan §7.6): the nightly BACKUP rows (only with BACKUP_ENABLED).
import { backupSlice } from "./backup";
import type { RecurringSlice } from "./types";

export const RECURRING_SLICES: readonly RecurringSlice[] = [
  pruneJobs,
  pruneShares,
  pruneRateLimits,
  evalcacheTrim,
  regradeSweep(),
  importBackstop,
  trainingHygiene,
  weaknessSlice,
  coachHousekeeping(),
  challengesSlice,
  p10Housekeeping,
  p10Dst,
  p10Reminders,
  p10Weekly,
  p10Milestones,
  backupSlice(),
  housekeepingPlan,
];

export type { HousekeepingCtx, JobRowInput, PlanWindow, RecurringSlice } from "./types";
