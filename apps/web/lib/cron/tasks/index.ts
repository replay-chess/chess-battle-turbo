/**
 * The daily cron's ordered task list (Phase 1 plan §7.8), run by `GET /api/cron/daily`.
 *
 * One file per task (`lib/cron/tasks/<name>.ts`), each `{ name, run(ctx) → { count } }`.
 * Tasks run one after another in the order below; a task that throws is logged and
 * reported as `ok: false`, and the next task still runs. Later phases append tasks
 * here (this directory is add-only for other phases, see OWNERS.yml).
 *
 * Nothing here touches the database at import time, so the runner and the task
 * logic are unit-tested with fakes (`tasks.test.ts`).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { idempotencyPrune } from "./idempotency-prune";
import { importPrune } from "./import-prune";
import { membershipReconcile } from "./membership-reconcile";
import { rateLimitSweep } from "./rate-limit-sweep";
import { staleBotGames } from "./stale-bot-games";
import { staleCheckout } from "./stale-checkout";
import { storePurchases } from "./store-purchases";
import { trialLedgerSweep } from "./trial-ledger-sweep";
import { consentPrune } from "./consent";
import { supportPrune, supportRetry } from "./support";
import { webhookRetention } from "./webhook-retention";
import { workerAlive } from "./worker-alive";
import { trialReminderBackstop } from "./trial-reminder-backstop";
import { tournamentsBackstop } from "./tournaments";
import { opsFreshness } from "./ops-freshness";
import { importSentry } from "@/lib/sentry/import";

export type CronContext = {
  /** Start time of the run. */
  now: Date;
  /** Current epoch ms (injected so tests can use a fake clock). */
  clock: () => number;
  /** Waits `ms` (injected so tests can use a fake clock). */
  sleep: (ms: number) => Promise<void>;
  /** Runs work after the response (Next `after()`); tests collect the callbacks. */
  after: (fn: () => unknown) => void;
  /** Epoch ms after which long tasks stop picking up new work. */
  deadlineMs: number;
  /**
   * P10 (plan §10.2 "Crons"; FIX-1): a Sentry cron check-in for tasks that name a `monitor` (the route passes
   * Sentry's captureCheckIn; absent: no check-ins). Returns the check-in id of an `in_progress`.
   */
  checkIn?: (monitor: string, status: "in_progress" | "ok" | "error", checkInId?: string) => string | undefined;
};

export type CronTaskResult = {
  count: number;
  /** Optional per-task breakdown, e.g. `{ buckets: 3, windows: 1 }`. */
  detail?: Record<string, number>;
  /** P13 (interface check N6): a task's structured answer (opsFreshness: the `OpsFreshness` object). */
  data?: Record<string, unknown>;
};

export type CronTask = {
  name: string;
  /** P10: the Sentry cron monitor slug this task checks in on (FIX-1). */
  monitor?: string;
  run(ctx: CronContext): Promise<CronTaskResult>;
};

export type CronTaskReport = {
  ok: boolean;
  ms: number;
  count?: number;
  detail?: Record<string, number>;
  /** P13: the task's structured answer, when it has one (CronTaskResult.data). */
  data?: Record<string, unknown>;
};

export type CronRunReport = {
  tasks: Record<string, CronTaskReport>;
  durationMs: number;
};

/** The tasks, in run order (P1, then P2's stale bot-game sweep and idempotency-key prune, then P3's worker backstop). */
export const CRON_TASKS: readonly CronTask[] = [
  rateLimitSweep,
  webhookRetention,
  membershipReconcile,
  staleBotGames,
  idempotencyPrune,
  workerAlive,
  staleCheckout,
  importPrune, // P4 (phase-04 §7.11): P23 waiting runs, P22 old runs
  trialLedgerSweep, // P4 FIX-2: the backstop of the fan-out's trial-ledger write (§8.4.4)
  supportRetry, // P11 (phase-11 §7.7): contact emails that failed, inside the daily send budget
  supportPrune, // P11: contact messages older than 180 days
  consentPrune, // P11 (WP-G): consent proof rows older than 24 months
  trialReminderBackstop, // P10 (phase-10 §7.7, §8.17): missing TRIAL_ENDING rows for trials ending in 24–72 h
  tournamentsBackstop, // P12 (phase-12 §7.8): finalize overdue arenas, cancel stale lobbies (engine tournaments only)
  storePurchases, // Native apps: App Store and Google Play purchases (BILLING_STORE_PURCHASES=on only)
  opsFreshness, // P13 (phase-13 §7.5): backup freshness, DB size, queue age, scheduler rows (OPS_FRESHNESS=on only)
];

/** Route budget: `maxDuration = 60`; long tasks stop taking new work after this many ms. */
export const CRON_SOFT_BUDGET_MS = 45_000;

async function logTaskError(name: string, err: unknown): Promise<void> {
  try {
    const { logger } = await import("@/lib/logger");
    logger.error(`[cron] task ${name} failed`, err, { task: name });
    const Sentry = await importSentry();
    Sentry.captureException(err, { tags: { cron_task: name } });
  } catch {
    // logging must never stop the run
  }
}

/** Runs the tasks in order. A failing task is reported and logged; the next one still runs. */
export async function runCronTasks(
  tasks: readonly CronTask[],
  ctx: CronContext,
  onError: (name: string, err: unknown) => void | Promise<void> = logTaskError,
): Promise<CronRunReport> {
  const started = ctx.clock();
  const report: Record<string, CronTaskReport> = {};
  for (const task of tasks) {
    const t0 = ctx.clock();
    const checkInId = task.monitor ? ctx.checkIn?.(task.monitor, "in_progress") : undefined;
    try {
      const result = await task.run(ctx);
      if (task.monitor) ctx.checkIn?.(task.monitor, "ok", checkInId);
      report[task.name] = {
        ok: true,
        ms: ctx.clock() - t0,
        count: result.count,
        ...(result.detail ? { detail: result.detail } : {}),
        ...(result.data ? { data: result.data } : {}),
      };
    } catch (err) {
      if (task.monitor) ctx.checkIn?.(task.monitor, "error", checkInId);
      report[task.name] = { ok: false, ms: ctx.clock() - t0 };
      await onError(task.name, err);
    }
  }
  return { tasks: report, durationMs: ctx.clock() - started };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * `Authorization: Bearer ${CRON_SECRET}`, compared in constant time. A missing or
 * empty secret denies everything (fail closed).
 */
export function cronAuthorized(authorization: string | null | undefined, secret: string | null | undefined): boolean {
  if (!secret) return false;
  if (!authorization) return false;
  const match = /^Bearer (.+)$/.exec(authorization);
  if (!match) return false;
  return timingSafeEqual(digest(match[1]!), digest(secret));
}
