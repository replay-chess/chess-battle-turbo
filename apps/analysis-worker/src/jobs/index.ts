// The job kinds this worker runs, one handler each (phase-03 plan §7.7). The scheduler claims only these kinds, so a
// kind without a handler simply waits in the queue for the build that has one.
import type { MistakesAddedCoalescer } from "../extract/coalesce";
import { analyzeGameHandler, type AnalyzeDeps } from "../pipeline/analyze-game";
import { extractMistakesHandler } from "./extract-mistakes";
import type { LegendCompareStore } from "../pipeline/store";
import { housekeepingHandler } from "./housekeeping";
import { importPurgeHandler } from "./import-purge";
import { importSyncHandler, type ImportDeps } from "./import-sync";
import { legendCompareHandler } from "./legend-compare";
import { weaknessRecomputeHandler } from "./weakness-recompute";
import { defaultImportSettings } from "../import/settings";
import { reviewTextHandler, type ReviewTextDeps } from "./review-text";
import type { HandlerMap } from "./runner";
// P10 (phase-10 plan §7.8): the account and notification kinds, all on the I/O lane (account/deps.ts holds their boot deps).
import { accountPurgeHandler } from "./account/account-purge";
import { accountSyncHandler } from "./account/billing-customer-sync";
import { exportBuildHandler } from "./account/export-build";
import { milestonesEvaluateHandler } from "./account/milestones-evaluate";
import type { AccountDeps } from "./account/deps";
import { pauseEdgeHandler } from "./account/pause-edge";
import { r2SweepHandler } from "./account/r2-sweep";
import { notifyDispatchHandler } from "./notify/dispatch";
import { notifyRemindersHandler } from "./notify/reminders";
import { notifyWeeklyHandler } from "./notify/weekly";
// P13 (phase-13 plan §7.6): the nightly BACKUP (I/O lane), registered when its settings are complete.
import { backupHandler, type BackupDeps } from "./backup";
import { backupConfigured } from "../config/env";

export interface HandlerDeps extends AnalyzeDeps {
  store: AnalyzeDeps["store"] & LegendCompareStore;
  /** P4: the provider clients and import settings; without them the worker runs no import kind. */
  imports?: ImportDeps;
  /**
   * P5: the `mistakes:added` coalescer. With `bank.enabled` (BANK_EXTRACT_ENABLED) and a coalescer the worker runs
   * EXTRACT_MISTAKES; with the switch off J1 is skipped and the backfill rows wait in the queue.
   */
  mistakesAdded?: MistakesAddedCoalescer;
  /** P7: REVIEW_TEXT (I/O lane, jobs/review-text.ts); without it the worker runs no REVIEW_TEXT and the rows wait. */
  reviewText?: ReviewTextDeps;
  /**
   * P10: the account and notification kinds (I/O lane). Producers write these rows only for members with `account-v3`
   * on, so with the flag off there is nothing of these kinds to claim; without the deps the rows wait.
   */
  account?: AccountDeps;
  /** P13: BACKUP's settings (config/env.ts parseBackupSettings); without a complete set the rows wait. */
  backup?: BackupDeps;
}

export function defaultHandlers(deps: HandlerDeps): HandlerMap {
  return {
    ANALYZE_GAME: analyzeGameHandler(deps),
    LEGEND_COMPARE: legendCompareHandler({ store: deps.store }),
    HOUSEKEEPING: housekeepingHandler(undefined, undefined, deps.weakness ? { weakness: deps.weakness.settings } : {}),
    ...(deps.bank?.enabled && deps.mistakesAdded
      ? {
          EXTRACT_MISTAKES: extractMistakesHandler({
            settings: deps.bank,
            events: deps.events,
            coalescer: deps.mistakesAdded,
          }),
        }
      : {}),
    ...(deps.imports
      ? {
          IMPORT_SYNC: importSyncHandler({ ...deps.imports, events: deps.imports.events ?? deps.events }),
          IMPORT_PURGE: importPurgeHandler({
            events: deps.imports.events ?? deps.events,
            ...(deps.weakness ? { weakness: deps.weakness.settings } : {}),
          }),
        }
      : {}),
    // P6 (phase-06 plan §7.4.2): RECOMPUTE_WEAKNESS on the I/O lane. Registered whenever the weakness deps exist; with
    // WEAKNESS_JOBS_ENABLED off the handler ends each row DONE `skipped: "disabled"` (the kill switch).
    ...(deps.weakness
      ? {
          RECOMPUTE_WEAKNESS: weaknessRecomputeHandler({
            settings: deps.weakness.settings,
            paywall: (deps.imports?.settings ?? defaultImportSettings()).paywall,
            eager: {
              cap: (deps.imports?.settings ?? defaultImportSettings()).cap,
              eagerTrial: (deps.imports?.settings ?? defaultImportSettings()).eagerTrial,
            },
            events: deps.events,
            progress: deps.weakness.progress,
            ...(deps.weakness.baselineId ? { baselineId: deps.weakness.baselineId } : {}),
          }),
        }
      : {}),
    ...(deps.reviewText ? { REVIEW_TEXT: reviewTextHandler({ ...deps.reviewText, events: deps.reviewText.events ?? deps.events, book: deps.reviewText.book ?? deps.book }) } : {}),
    ...(deps.account
      ? {
          MILESTONES_EVALUATE: milestonesEvaluateHandler(deps.account),
          NOTIFY_DISPATCH: notifyDispatchHandler(deps.account),
          NOTIFY_REMINDERS: notifyRemindersHandler(deps.account),
          NOTIFY_WEEKLY: notifyWeeklyHandler(deps.account),
          MEMBERSHIP_PAUSE_EDGE: pauseEdgeHandler(deps.account),
          R2_SWEEP: r2SweepHandler(deps.account),
          EXPORT_BUILD: exportBuildHandler(deps.account),
          ACCOUNT_PURGE: accountPurgeHandler(deps.account),
          BILLING_CUSTOMER_SYNC: accountSyncHandler(deps.account),
          // A row of the retired provider-specific sync left queued by an older build runs the same handler.
          RETIRED_CUSTOMER_SYNC: accountSyncHandler(deps.account, "RETIRED_CUSTOMER_SYNC"),
        }
      : {}),
    ...(deps.backup && backupConfigured(deps.backup.settings) ? { BACKUP: backupHandler(deps.backup) } : {}),
  };
}

export type { HandlerMap } from "./runner";
export { JobAborted, JobError, throwIfAborted } from "./types";
export type { FailureHookInput, JobContext, JobHandler, JobOutcome } from "./types";
