/**
 * Cron task `store-purchases` (docs/runbooks/store-billing.md): the backstop of the App Store and Google Play
 * notifications (lib/billing/stores/reconcile.server.ts). Does nothing while BILLING_STORE_PURCHASES is off. The web
 * provider's own rows are `membership-reconcile`'s, which leaves store rows alone.
 */
import { storeBillingProblems, storePurchasesOn } from "@/lib/billing/stores/config";
import type { CronContext, CronTask, CronTaskResult } from "./index";

/** The run's own budget inside the cron's maxDuration. */
export const STORE_BUDGET_MS = 15_000;

export const storePurchases: CronTask = {
  name: "store-purchases",
  async run(ctx: CronContext): Promise<CronTaskResult> {
    if (!storePurchasesOn()) return { count: 0, detail: { disabled: 1 } };
    const [{ reconcileStores }, { syncClerkClaims }] = await Promise.all([import("@/lib/billing/stores/reconcile.server"), import("@/lib/auth/claims")]);
    const tally = await reconcileStores({
      env: process.env,
      now: ctx.now,
      clock: ctx.clock,
      deadlineMs: Math.min(ctx.deadlineMs, ctx.clock() + STORE_BUDGET_MS),
      after: ctx.after,
      syncClaims: syncClerkClaims,
    });
    // A half-set configuration answers 503 to the apps and to the stores: say so once a day, by name, never a value.
    const problems = storeBillingProblems();
    if (problems.length > 0) (await import("@/lib/logger")).logger.warn("[billing] store purchases are on but not fully configured", { problems: problems.join("; ") });
    return { count: tally.checked, detail: { ...tally, problems: problems.length } };
  },
};
