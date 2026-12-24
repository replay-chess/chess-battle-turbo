/**
 * Cron task `membership-reconcile` (phase-01 plan §7.8, P1-18; phase-10 plan §7.7, inv-acct #40).
 *
 * Up to 50 subscribed users a day, least recently confirmed first (`users_billing_reconcile_idx` on
 * GREATEST(`subscriptionUpdatedAt`, `billingCheckedAt`)): every non-terminal row with a provider customer neither written
 * nor read from the provider in 24 h (P10), and P1's rows whose period ended more than an hour ago without a webhook
 * moving them on. Every read that answered stamps `billingCheckedAt` (one statement at the end of the run), so a row
 * whose read changed nothing goes to the back of the queue and every subscriber is reached in turn (verify-2 C3: the
 * same 50 quiet rows were re-read daily while the heal rows starved behind them). For each, through the billing
 * interface (lib/billing/providers; 8 s timeout), concurrency 5:
 *   - a subscription: `retrieveSubscription`, then the compare-and-set apply ordered by the provider object's own time
 *     (`applySubscriptionSnapshot(…, {source:"reconcile"})`: writes only when newer and materially different);
 *   - a lifetime purchase (planInterval `lifetime`, subscriptionId = its order): `retrieveOrder` + `applyLifetimeOrder`,
 *     so a refund the webhooks missed revokes it;
 * and a Clerk claims sync in `after()` when the apply wrote. Budget 20 s (or the cron deadline, whichever comes first);
 * three provider failures in a row stop the run, and so does the provider's rate limit (the rest wait for tomorrow).
 * This replaces P1's 6-hour refresh-on-read: no GET reads the provider (api-perf AP-31).
 *
 * Belt and braces (§7.7): account deletions still open after an hour with no queued or running ACCOUNT_PURGE get the job
 * again (the purge step machine is idempotent).
 */
import { BillingProviderError, type OrderSnapshot, type SubscriptionSnapshot } from "@/lib/billing/providers/types";
import type { CronContext, CronTask } from "./index";

export const RECONCILE_LIMIT = 50;
export const RECONCILE_CONCURRENCY = 5;
/** Per provider read (plan §7.7). */
export const RECONCILE_TIMEOUT_MS = 8_000;
/** The run's own budget inside the cron's maxDuration. */
export const RECONCILE_BUDGET_MS = 20_000;
/** Stop after this many provider failures in a row (an outage, a bad key). */
export const RECONCILE_MAX_CONSECUTIVE_ERRORS = 3;
/** users."planInterval" of a lifetime purchase (lib/billing/entitlement-rules.ts LIFETIME_INTERVAL). */
const LIFETIME = "lifetime";

/**
 * Served by `users_billing_reconcile_idx` (partial on the non-terminal statuses, on GREATEST(`subscriptionUpdatedAt`,
 * `billingCheckedAt`)): not confirmed for 24 h, or P1's "period ended an hour ago" heal; least recently confirmed first.
 * Memberships billed by the App Store or Google Play (lib/billing/stores/ids.ts) are not this provider's: their own task
 * is `store-purchases`.
 */
export const RECONCILE_CANDIDATES_SQL = `SELECT "id", "subscriptionId", "planInterval" FROM "users"
WHERE "subscriptionStatus" IN ('active', 'on_hold', 'past_due', 'paused', 'pending')
  AND "billingCustomerId" IS NOT NULL
  AND "subscriptionId" IS NOT NULL
  AND "subscriptionId" NOT LIKE 'app!_store:%' ESCAPE '!' AND "subscriptionId" NOT LIKE 'google!_play:%' ESCAPE '!'
  AND (GREATEST("subscriptionUpdatedAt", "billingCheckedAt") IS NULL
       OR GREATEST("subscriptionUpdatedAt", "billingCheckedAt") < (now() AT TIME ZONE 'UTC') - interval '24 hours'
       OR "currentPeriodEnd" < (now() AT TIME ZONE 'UTC') - interval '1 hour')
ORDER BY GREATEST("subscriptionUpdatedAt", "billingCheckedAt") ASC NULLS FIRST
LIMIT $1`;

/** The rows whose provider read answered this run (any outcome but an error): back of the queue. */
export const RECONCILE_MARK_CHECKED_SQL = `UPDATE users SET "billingCheckedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ANY($1::bigint[])`;

/** Open deletions older than an hour without a live purge job (`account_deletions_open_idx`). */
export const STRANDED_PURGES_SQL = `SELECT d.id FROM account_deletions d
WHERE d."completedAt" IS NULL AND d."requestedAt" < (now() AT TIME ZONE 'UTC') - interval '1 hour'
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j."dedupeKey" = 'purge:' || d.id AND j.status IN ('QUEUED', 'RUNNING'))
ORDER BY d."requestedAt" LIMIT 50`;

export type ReconcileCandidate = { id: bigint; subscriptionId: string; planInterval?: string | null };

/** What one provider read found: the row's subscription, or a lifetime row's order. */
export type ReconcileRead = { kind: "subscription"; snapshot: SubscriptionSnapshot } | { kind: "order"; order: OrderSnapshot };

/** `changed` = the apply wrote the row (claims need a sync). */
export type ReconcileOutcome = "changed" | "unchanged" | "stale" | "unmatched" | "error";

export type ReconcileDeps = {
  /** False skips the task (no billing provider configured in this environment). */
  enabled: () => Promise<boolean> | boolean;
  listCandidates: (limit: number) => Promise<ReconcileCandidate[]>;
  retrieve: (candidate: ReconcileCandidate) => Promise<ReconcileRead>;
  apply: (read: ReconcileRead, userId: bigint) => Promise<ReconcileOutcome>;
  /** True for the provider's rate-limit answer: the run stops taking users (default: BillingProviderError `rate_limited`). */
  isRateLimited?: (err: unknown) => boolean;
  /** Clerk claims sync for a user whose row changed; runs in `after()`. */
  syncClaims?: (userId: bigint) => Promise<void>;
  /** Re-enqueues stranded ACCOUNT_PURGE jobs; returns how many. */
  reenqueuePurges?: () => Promise<number>;
  /** Stamps `billingCheckedAt` on the rows whose read answered (one statement per run). */
  markChecked?: (userIds: bigint[]) => Promise<void>;
  /** Logs a per-user failure (never the payload). */
  onError: (userId: bigint, err: unknown) => void;
};

/** Maps what `applySubscriptionSnapshot` returns (`{ status, changed? }`) to an outcome. */
export function outcomeOf(result: unknown): ReconcileOutcome {
  if (result === null || result === undefined) return "unmatched";
  if (typeof result === "object" && "status" in result) {
    const { status, changed } = result as { status: unknown; changed?: unknown };
    if (status === "applied") return changed === false ? "unchanged" : "changed";
    if (status === "stale" || status === "duplicate" || status === "superseded") return "stale";
    if (status === "foreign_product") return "unmatched";
    if (status === "unmatched") return "unmatched";
    if (status === "error") return "error";
  }
  return "changed";
}

/** The provider (timed, `billing.provider.latency_ms`), or null when billing is not configured here. */
async function provider() {
  const { meteredBillingProvider } = await import("@/lib/billing/membership-actions.server");
  return meteredBillingProvider();
}

const defaultDeps: ReconcileDeps = {
  async enabled() {
    try {
      return (await provider()) !== null;
    } catch {
      // An unsafe billing configuration (BillingConfigError): nothing is read until it is fixed.
      return false;
    }
  },
  async listCandidates(limit) {
    const { prisma } = await import("@/lib/prisma");
    return prisma.$queryRawUnsafe<ReconcileCandidate[]>(RECONCILE_CANDIDATES_SQL, limit);
  },
  async markChecked(userIds) {
    const { prisma } = await import("@/lib/prisma");
    await prisma.$executeRawUnsafe(RECONCILE_MARK_CHECKED_SQL, userIds.map(String));
  },
  async retrieve(candidate) {
    const api = await provider();
    if (!api) throw new Error("billing_not_configured");
    const options = { timeoutMs: RECONCILE_TIMEOUT_MS };
    return candidate.planInterval === LIFETIME
      ? { kind: "order", order: await api.retrieveOrder(candidate.subscriptionId, options) }
      : { kind: "subscription", snapshot: await api.retrieveSubscription(candidate.subscriptionId, options) };
  },
  async apply(read, userId) {
    const { applyLifetimeOrder, applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
    // The event time defaults to the provider object's own modification time (the compare-and-set key).
    const result: unknown =
      read.kind === "order"
        ? await applyLifetimeOrder(read.order, { source: "reconcile", userId })
        : await applySubscriptionSnapshot(read.snapshot, { source: "reconcile", userId });
    return outcomeOf(result);
  },
  isRateLimited: (err) => err instanceof BillingProviderError && err.kind === "rate_limited",
  onError(userId, err) {
    void import("@/lib/logger")
      .then(({ logger }) => logger.warn(`[cron] membership-reconcile: user ${userId} failed: ${err instanceof Error ? err.name : "unknown"}`))
      .catch(() => {});
  },
  // 1B·F4b: Clerk claims after a changed row (runs in ctx.after()).
  async syncClaims(userId) {
    const { syncClerkClaims } = await import("@/lib/auth/claims");
    await syncClerkClaims(userId);
  },
  async reenqueuePurges() {
    const [{ prisma }, { accountPurgeJobSql, kickAt }] = await Promise.all([import("@/lib/prisma"), import("@/lib/notify/jobs.server")]);
    const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(STRANDED_PURGES_SQL);
    const now = new Date();
    for (const row of rows) await prisma.$executeRaw(accountPurgeJobSql(row.id, now));
    if (rows.length > 0) await kickAt(now, "purge");
    return rows.length;
  },
};

export function createMembershipReconcile(overrides: Partial<ReconcileDeps> = {}): CronTask {
  const deps: ReconcileDeps = { ...defaultDeps, ...overrides };
  return {
    name: "membership-reconcile",
    monitor: "membership-reconcile",
    async run(ctx: CronContext) {
      let purges = 0;
      if (deps.reenqueuePurges) {
        try {
          purges = await deps.reenqueuePurges();
        } catch (err) {
          deps.onError(0n, err);
        }
      }
      if (!(await deps.enabled())) return { count: 0, detail: { disabled: 1, purges } };

      const candidates = (await deps.listCandidates(RECONCILE_LIMIT)).slice(0, RECONCILE_LIMIT);
      const tally = { checked: 0, changed: 0, unchanged: 0, stale: 0, unmatched: 0, failed: 0, skipped: 0, purges };
      const deadline = Math.min(ctx.deadlineMs, ctx.clock() + RECONCILE_BUDGET_MS);
      let consecutiveErrors = 0;
      let rateLimited = false;
      let next = 0;
      const answered: bigint[] = [];

      const worker = async (): Promise<void> => {
        while (next < candidates.length) {
          if (ctx.clock() >= deadline || consecutiveErrors >= RECONCILE_MAX_CONSECUTIVE_ERRORS || rateLimited) return;
          const candidate = candidates[next++]!;
          tally.checked++;
          let outcome: ReconcileOutcome;
          try {
            outcome = await deps.apply(await deps.retrieve(candidate), candidate.id);
          } catch (err) {
            deps.onError(candidate.id, err);
            // The provider's rate limit: stop the run (every further read would be refused too).
            if (deps.isRateLimited?.(err)) rateLimited = true;
            outcome = "error";
          }
          consecutiveErrors = outcome === "error" ? consecutiveErrors + 1 : 0;
          if (outcome === "error") tally.failed++;
          else {
            tally[outcome]++;
            answered.push(candidate.id);
          }
          const sync = deps.syncClaims;
          if (outcome === "changed" && sync) {
            const userId = candidate.id;
            ctx.after(() => sync(userId));
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(RECONCILE_CONCURRENCY, candidates.length) }, () => worker()));
      tally.skipped = candidates.length - tally.checked;
      if (answered.length && deps.markChecked) {
        try {
          await deps.markChecked(answered);
        } catch (err) {
          deps.onError(0n, err);
        }
      }
      const detail: Record<string, number> = rateLimited ? { ...tally, rateLimited: 1 } : tally;
      return { count: tally.checked, detail };
    },
  };
}

export const membershipReconcile = createMembershipReconcile();
