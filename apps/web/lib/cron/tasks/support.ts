/**
 * Cron tasks `support-retry` and `support-prune` (phase-11 plan §7.7, §6.3, §9.5, §11 "PII retention"; owner WP-B).
 *
 * - support-retry: contact messages whose email failed (status FAILED, attempts < 3, younger than 24 h), oldest first,
 *   at most 20 a run, inside the daily send budget (a spent budget stops the run; the rows wait for tomorrow). Each
 *   row is retried through the same `deliverSupportRequest` as the request's after(), so a retry that succeeds is
 *   SENT with its Resend id and one more attempt. Stops taking rows at the run's soft deadline.
 * - support-prune: rows older than 180 days are deleted (one DELETE on support_requests_createdAt_idx).
 * Both are idempotent: a second run the same day finds nothing new to do.
 */
import type { DeliveryDeps, SupportDb } from "@/lib/support/contact.server";
import type { CronTask } from "./index";

const defaultDb = async (): Promise<SupportDb> => {
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  return rawDb(prisma);
};

export type SupportTaskDeps = {
  db: () => Promise<SupportDb>;
  env: () => Readonly<Record<string, string | undefined>>;
  send?: DeliveryDeps["send"];
};

const DEFAULT_DEPS: SupportTaskDeps = { db: defaultDb, env: () => process.env };

export function createSupportRetry(deps: SupportTaskDeps = DEFAULT_DEPS): CronTask {
  return {
    name: "support-retry",
    async run(ctx) {
      const { retryFailedSupportRequests } = await import("@/lib/support/contact.server");
      const report = await retryFailedSupportRequests({
        db: await deps.db(),
        env: deps.env(),
        now: () => new Date(ctx.clock()),
        clock: ctx.clock,
        deadlineMs: ctx.deadlineMs,
        ...(deps.send ? { send: deps.send } : {}),
      });
      return { count: report.sent, detail: { picked: report.picked, failed: report.failed, deferred: report.deferred } };
    },
  };
}

export function createSupportPrune(deps: Pick<SupportTaskDeps, "db"> = DEFAULT_DEPS): CronTask {
  return {
    name: "support-prune",
    async run(ctx) {
      const { pruneSupportRequests } = await import("@/lib/support/contact.server");
      return { count: await pruneSupportRequests(await deps.db(), ctx.now) };
    },
  };
}

export const supportRetry = createSupportRetry();
export const supportPrune = createSupportPrune();
