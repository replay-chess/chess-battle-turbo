import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CRON_TASKS, cronAuthorized, runCronTasks, type CronContext, type CronTask } from "./index";
import { BillingProviderError, type SubscriptionSnapshot } from "@/lib/billing/providers/types";
import {
  RECONCILE_BUDGET_MS,
  RECONCILE_CANDIDATES_SQL,
  RECONCILE_CONCURRENCY,
  RECONCILE_LIMIT,
  STRANDED_PURGES_SQL,
  createMembershipReconcile,
  outcomeOf,
  type ReconcileCandidate,
  type ReconcileOutcome,
  type ReconcileRead,
} from "./membership-reconcile";
import { RATE_LIMIT_SWEEP_SQL, createRateLimitSweep } from "./rate-limit-sweep";
import { WEBHOOK_RETENTION_DAYS, WEBHOOK_RETENTION_SQL, createWebhookRetention } from "./webhook-retention";

/** A fake clock: `sleep` advances time instead of waiting. */
function fakeCtx(start = Date.parse("2026-11-03T04:00:00Z"), budgetMs = 45_000) {
  let t = start;
  const afterFns: (() => unknown)[] = [];
  const sleeps: number[] = [];
  const ctx: CronContext = {
    now: new Date(start),
    clock: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    after: (fn) => afterFns.push(fn),
    deadlineMs: start + budgetMs,
  };
  return {
    ctx,
    afterFns,
    sleeps,
    advance: (ms: number) => {
      t += ms;
    },
    time: () => t,
  };
}

describe("runCronTasks", () => {
  it("task order (P1, then P2, then P3's worker backstop, then P4's stale checkouts and import prune)", () => {
    assert.deepEqual(
      CRON_TASKS.map((t) => t.name),
      [
        "rate-limit-sweep",
        "webhook-retention",
        "membership-reconcile",
        "stale-bot-games",
        "idempotency-prune",
        "worker-alive",
        "stale-checkout",
        "import-prune",
        "trial-ledger-sweep",
        "support-retry",
        "support-prune",
        "consent-prune",
        "trial-reminder-backstop",
        "tournaments-backstop",
        "store-purchases", // native store purchases (docs/runbooks/store-billing.md)
        "opsFreshness", // P13 (phase-13 plan §7.5)
      ],
    );
  });

  it("runs tasks in order and reports per-task counts", async () => {
    const { ctx, advance } = fakeCtx();
    const order: string[] = [];
    const task = (name: string, count: number, ms: number): CronTask => ({
      name,
      async run() {
        order.push(name);
        advance(ms);
        return { count };
      },
    });
    const report = await runCronTasks([task("a", 1, 5), task("b", 2, 7)], ctx, () => {});
    assert.deepEqual(order, ["a", "b"]);
    assert.deepEqual(report, {
      tasks: { a: { ok: true, ms: 5, count: 1 }, b: { ok: true, ms: 7, count: 2 } },
      durationMs: 12,
    });
  });

  // verify-1 M10 (plan §10.2 "Crons"): the P10 tasks check in on their own Sentry monitors.
  it("tasks with a monitor check in (in_progress → ok | error); the P10 tasks name theirs", async () => {
    const { ctx } = fakeCtx();
    const seen: string[] = [];
    let n = 0;
    ctx.checkIn = (monitor, status, id) => {
      seen.push(`${monitor}:${status}${id ? `:${id}` : ""}`);
      return status === "in_progress" ? `ci${++n}` : undefined;
    };
    await runCronTasks(
      [
        { name: "m-ok", monitor: "m-ok", run: async () => ({ count: 0 }) },
        { name: "plain", run: async () => ({ count: 0 }) },
        {
          name: "m-bad",
          monitor: "m-bad",
          run: async () => {
            throw new Error("x");
          },
        },
      ],
      ctx,
      () => {},
    );
    assert.deepEqual(seen, ["m-ok:in_progress", "m-ok:ok:ci1", "m-bad:in_progress", "m-bad:error:ci2"]);
    const byName = Object.fromEntries(CRON_TASKS.map((t) => [t.name, t.monitor]));
    assert.equal(byName["membership-reconcile"], "membership-reconcile");
    assert.equal(byName["trial-reminder-backstop"], "trial-reminder-backstop");
  });

  it("a failing task does not stop the next one", async () => {
    const { ctx } = fakeCtx();
    const failures: string[] = [];
    const ran: string[] = [];
    const report = await runCronTasks(
      [
        {
          name: "boom",
          async run() {
            ran.push("boom");
            throw new Error("db down");
          },
        },
        {
          name: "after-boom",
          async run() {
            ran.push("after-boom");
            return { count: 3, detail: { x: 3 } };
          },
        },
      ],
      ctx,
      (name) => {
        failures.push(name);
      },
    );
    assert.deepEqual(ran, ["boom", "after-boom"]);
    assert.deepEqual(failures, ["boom"]);
    assert.deepEqual(report.tasks.boom, { ok: false, ms: 0 });
    assert.deepEqual(report.tasks["after-boom"], { ok: true, ms: 0, count: 3, detail: { x: 3 } });
  });
});

describe("cronAuthorized", () => {
  const SECRET = "s3cr3t-value-of-32-bytes-or-more";
  it("accepts only the exact bearer", () => {
    assert.equal(cronAuthorized(`Bearer ${SECRET}`, SECRET), true);
    assert.equal(cronAuthorized(`Bearer ${SECRET}x`, SECRET), false);
    assert.equal(cronAuthorized(`bearer ${SECRET}`, SECRET), false);
    assert.equal(cronAuthorized(SECRET, SECRET), false);
    assert.equal(cronAuthorized("Bearer short", SECRET), false);
    assert.equal(cronAuthorized(null, SECRET), false);
  });
  it("fails closed without a secret", () => {
    assert.equal(cronAuthorized("Bearer ", ""), false);
    assert.equal(cronAuthorized("Bearer undefined", undefined), false);
    assert.equal(cronAuthorized("Bearer x", null), false);
  });
});

describe("sweeps", () => {
  it("rate-limit-sweep deletes expired rows from both stores", async () => {
    const seen: string[] = [];
    const task = createRateLimitSweep(async (sql) => {
      seen.push(sql);
      return sql.includes("rate_limit_buckets") ? 4 : 2;
    });
    const { ctx } = fakeCtx();
    assert.deepEqual(await task.run(ctx), { count: 6, detail: { buckets: 4, windows: 2 } });
    assert.deepEqual(seen, [RATE_LIMIT_SWEEP_SQL.buckets, RATE_LIMIT_SWEEP_SQL.windows]);
    for (const sql of seen) {
      assert.match(sql, /"resetAt" < \(now\(\) AT TIME ZONE 'UTC'\) - interval '1 hour'/);
    }
  });

  it("webhook-retention keeps billing rows (any adapter id, effect claims) 180 days and Clerk 30 days", async () => {
    let seen = "";
    const task = createWebhookRetention(async (sql) => {
      seen = sql;
      return 9;
    });
    const { ctx } = fakeCtx();
    assert.deepEqual(await task.run(ctx), { count: 9 });
    assert.equal(seen, WEBHOOK_RETENTION_SQL);
    assert.deepEqual(WEBHOOK_RETENTION_DAYS, { billing: 180, clerk: 30 });
    // Every provider other than clerk (whatever the adapter's id, and the `effect` claims) is a billing row.
    assert.match(seen, /"provider" <> 'clerk' AND "receivedAt" < \(now\(\) AT TIME ZONE 'UTC'\) - interval '180 days'/);
    assert.match(seen, /"provider" = 'clerk' AND "receivedAt" < \(now\(\) AT TIME ZONE 'UTC'\) - interval '30 days'/);
    // No adapter is named: a new provider needs no change here.
    assert.equal(seen.match(/'[a-z]+'/g)?.filter((v) => v !== "'clerk'" && v !== "'UTC'").length, 0);
  });
});

describe("membership-reconcile (P10 §7.7)", () => {
  const subscription = (id: string): SubscriptionSnapshot => ({
    subscriptionId: id,
    customerId: "cus_1",
    customerRef: "ref_1",
    customerEmail: null,
    productId: "pdt_m",
    status: "active",
    providerStatus: "active",
    currentPeriodEnd: new Date("2026-12-03T00:00:00Z"),
    currentPeriodStart: new Date("2026-11-03T00:00:00Z"),
    cancelAtPeriodEnd: false,
    createdAt: new Date("2026-10-03T00:00:00Z"),
    endedAt: null,
    interval: "month",
    trial: null,
    providerTime: new Date("2026-11-02T10:00:00Z"),
    metadata: {},
  });
  const snapshot = (c: ReconcileCandidate): ReconcileRead => ({ kind: "subscription", snapshot: subscription(c.subscriptionId) });
  const candidates = (n: number): ReconcileCandidate[] =>
    Array.from({ length: n }, (_, i) => ({ id: BigInt(i + 1), subscriptionId: `sub_${i + 1}` }));
  const marked: bigint[][] = [];
  const quiet = { reenqueuePurges: async () => 0, onError: () => {}, markChecked: async (ids: bigint[]) => void marked.push([...ids]) };

  it("candidates: non-terminal rows stale for 24 h (or P1's period ended an hour ago), oldest refresh first, limited", () => {
    assert.match(RECONCILE_CANDIDATES_SQL, /"subscriptionStatus" IN \('active', 'on_hold', 'past_due', 'paused', 'pending'\)/);
    assert.match(RECONCILE_CANDIDATES_SQL, /GREATEST\("subscriptionUpdatedAt", "billingCheckedAt"\) < \(now\(\) AT TIME ZONE 'UTC'\) - interval '24 hours'/);
    assert.match(RECONCILE_CANDIDATES_SQL, /"currentPeriodEnd" < \(now\(\) AT TIME ZONE 'UTC'\) - interval '1 hour'/);
    assert.match(RECONCILE_CANDIDATES_SQL, /"billingCustomerId" IS NOT NULL/);
    assert.match(RECONCILE_CANDIDATES_SQL, /ORDER BY GREATEST\("subscriptionUpdatedAt", "billingCheckedAt"\) ASC NULLS FIRST\s+LIMIT \$1$/);
    assert.match(STRANDED_PURGES_SQL, /"completedAt" IS NULL AND d\."requestedAt" < .* - interval '1 hour'/);
    assert.match(STRANDED_PURGES_SQL, /j\."dedupeKey" = 'purge:' \|\| d\.id AND j\.status IN \('QUEUED', 'RUNNING'\)/);
  });

  it("checks at most 50 rows with at most 5 provider reads in flight", async () => {
    const f = fakeCtx();
    let askedLimit = 0;
    let open = 0;
    let peak = 0;
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async (limit) => {
        askedLimit = limit;
        return candidates(80); // a misbehaving source returning too many rows
      },
      retrieve: async (c) => {
        open++;
        peak = Math.max(peak, open);
        await new Promise((r) => setTimeout(r, 1));
        open--;
        return snapshot(c);
      },
      apply: async () => "unchanged",
    });
    const result = await task.run(f.ctx);
    assert.equal(askedLimit, RECONCILE_LIMIT);
    assert.equal(result.count, 50);
    assert.equal(peak, RECONCILE_CONCURRENCY);
  });

  it("tallies {checked, changed, failed, …} and syncs claims in after() only for rows that changed", async () => {
    const f = fakeCtx();
    const outcomes: ReconcileOutcome[] = ["changed", "unchanged", "stale", "unmatched", "changed"];
    const synced: bigint[] = [];
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async () => candidates(5),
      retrieve: async (c) => snapshot(c),
      apply: async (_s, userId) => outcomes[Number(userId) - 1]!,
      syncClaims: async (userId) => {
        synced.push(userId);
      },
    });
    const result = await task.run(f.ctx);
    assert.deepEqual(result.detail, { checked: 5, changed: 2, unchanged: 1, stale: 1, unmatched: 1, failed: 0, skipped: 0, purges: 0 });
    assert.deepEqual(synced, [], "claims sync waits for after()");
    for (const fn of f.afterFns) await fn();
    assert.deepEqual([...synced].sort(), [1n, 5n]);
    // Every answered read (any outcome but an error) goes to the back of the queue, in one statement.
    assert.deepEqual(marked.at(-1)?.sort(), [1n, 2n, 3n, 4n, 5n]);
  });

  it("a provider failure is counted and the next user still runs; 3 in a row stop the task", async () => {
    const f = fakeCtx();
    const errors: bigint[] = [];
    // An outage after the second read: every later read fails, so the streak stops the run long before row 30.
    const task = createMembershipReconcile({
      ...quiet,
      onError: (userId) => errors.push(userId),
      enabled: () => true,
      listCandidates: async () => candidates(30),
      retrieve: async (c) => {
        await new Promise((r) => setTimeout(r, 1));
        if (c.subscriptionId !== "sub_2") throw new Error("provider 503");
        return snapshot(c);
      },
      apply: async () => "changed",
    });
    const result = await task.run(f.ctx);
    const detail = result.detail as Record<string, number>;
    assert.ok(detail.failed! >= 3, "the failures are counted");
    assert.equal(errors.length, detail.failed);
    assert.ok(detail.skipped! >= 1, "the streak stopped the run before the end");
    assert.equal(detail.changed, 1);
  });

  it("stops taking new users at the 20 s budget or the cron deadline", async () => {
    const f = fakeCtx(Date.parse("2026-11-03T04:00:00Z"), 60_000);
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async () => candidates(50),
      retrieve: async (c) => {
        f.advance(1_000); // every read takes 1 s
        return snapshot(c);
      },
      apply: async () => "unchanged",
    });
    const result = await task.run(f.ctx);
    const detail = result.detail as Record<string, number>;
    assert.ok(detail.checked! <= Math.ceil(RECONCILE_BUDGET_MS / 1_000) + RECONCILE_CONCURRENCY, `checked ${detail.checked}`);
    assert.equal(detail.checked! + detail.skipped!, 50);
  });

  it("applies with the provider object's own time (the compare-and-set event time) and the reconcile source", async () => {
    const f = fakeCtx();
    const seen: string[] = [];
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async () => candidates(1),
      retrieve: async (c) => snapshot(c),
      apply: async (read) => {
        seen.push(read.kind === "subscription" ? String(read.snapshot.providerTime?.toISOString()) : "order");
        return "unchanged";
      },
    });
    await task.run(f.ctx);
    assert.deepEqual(seen, ["2026-11-02T10:00:00.000Z"]);
  });

  it("a lifetime row is reconciled through its order (a missed refund revokes it)", async () => {
    const f = fakeCtx();
    const reads: string[] = [];
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async () => [
        { id: 1n, subscriptionId: "ord_1", planInterval: "lifetime" },
        { id: 2n, subscriptionId: "sub_2", planInterval: "month" },
      ],
      retrieve: async (c) => {
        reads.push(`${c.planInterval}:${c.subscriptionId}`);
        return c.planInterval === "lifetime"
          ? ({ kind: "order", order: { orderId: c.subscriptionId, status: "refunded" } } as unknown as ReconcileRead)
          : snapshot(c);
      },
      apply: async (read) => (read.kind === "order" && read.order.status === "refunded" ? "changed" : "unchanged"),
    });
    const result = await task.run(f.ctx);
    assert.deepEqual(reads.sort(), ["lifetime:ord_1", "month:sub_2"]);
    assert.equal((result.detail as Record<string, number>).changed, 1);
    assert.match(RECONCILE_CANDIDATES_SQL, /"planInterval"/);
  });

  it("the provider's rate limit stops the run (no further reads)", async () => {
    const f = fakeCtx();
    let reads = 0;
    const task = createMembershipReconcile({
      ...quiet,
      enabled: () => true,
      listCandidates: async () => candidates(30),
      retrieve: async (c) => {
        reads++;
        await new Promise((r) => setTimeout(r, 1));
        if (c.subscriptionId === "sub_1") throw new BillingProviderError("provider rate limit", "rate_limited", 429);
        return snapshot(c);
      },
      apply: async () => "unchanged",
    });
    const result = await task.run(f.ctx);
    const detail = result.detail as Record<string, number>;
    assert.equal(detail.rateLimited, 1);
    assert.ok(reads < 30, `stopped early (${reads} reads)`);
    assert.ok(detail.skipped! > 0);
  });

  it("re-enqueues stranded purges even when billing is not configured", async () => {
    const f = fakeCtx();
    let listed = false;
    const task = createMembershipReconcile({
      enabled: () => false,
      reenqueuePurges: async () => 2,
      onError: () => {},
      listCandidates: async () => {
        listed = true;
        return [];
      },
    });
    assert.deepEqual(await task.run(f.ctx), { count: 0, detail: { disabled: 1, purges: 2 } });
    assert.equal(listed, false);
  });

  it("outcomeOf understands the compare-and-set return shapes", () => {
    assert.equal(outcomeOf(null), "unmatched");
    assert.equal(outcomeOf({ status: "applied", changed: true, userId: 1n }), "changed");
    assert.equal(outcomeOf({ status: "applied", changed: false, userId: 1n }), "unchanged");
    assert.equal(outcomeOf({ status: "stale", userId: 1n }), "stale");
    assert.equal(outcomeOf({ status: "duplicate", userId: 1n }), "stale");
    assert.equal(outcomeOf({ status: "superseded", userId: 1n }), "stale");
    assert.equal(outcomeOf({ status: "foreign_product" }), "unmatched");
    assert.equal(outcomeOf({ status: "unmatched" }), "unmatched");
    assert.equal(outcomeOf({ status: "error", error: "cas_exhausted" }), "error");
  });
});
