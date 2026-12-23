// Security review M4: the global provider-call budget. Every user-facing provider call spends one from a single key
// shared by all members (the Postgres limiter's `global` mode); spent → 429 `rate_limited` before the call is made.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROVIDER_CALL_BUDGET } from "@repo/contracts/http/billing";
import { ApiError } from "@/lib/api/api-error";
import { checkRateLimit, globalKey, keysFor } from "@/lib/rate-limit-db";
import { createMemoryProvider } from "./providers/memory";
import { budgetedBillingProvider, type BudgetCheck } from "./provider-budget";

describe("the global provider-call budget (M4)", () => {
  it("is one key whoever calls (members, anonymous callers)", () => {
    const keys = [
      keysFor(PROVIDER_CALL_BUDGET, { clerkUserId: "user_a", ip: "1.1.1.1" }, "pepper"),
      keysFor(PROVIDER_CALL_BUDGET, { clerkUserId: "user_b" }, "pepper"),
      keysFor(PROVIDER_CALL_BUDGET, {}, ""),
    ];
    for (const k of keys) assert.deepEqual(k, [globalKey(PROVIDER_CALL_BUDGET.bucket)]);
    assert.equal(PROVIDER_CALL_BUDGET.limit, 250);
    assert.equal(PROVIDER_CALL_BUDGET.windowSec, 60);
  });

  it("the limiter counts every member's hit against the same window", async () => {
    const rows = new Map<string, number>();
    const query = async (_sql: string, key: string) => {
      rows.set(key, (rows.get(key) ?? 0) + 1);
      return [{ count: rows.get(key)!, resetAt: new Date(Date.now() + 60_000) }];
    };
    const tight = { ...PROVIDER_CALL_BUDGET, limit: 2 };
    assert.equal((await checkRateLimit([tight], { clerkUserId: "user_a" }, { query, pepper: "" })).allowed, true);
    assert.equal((await checkRateLimit([tight], { clerkUserId: "user_b" }, { query, pepper: "" })).allowed, true);
    const third = await checkRateLimit([tight], { clerkUserId: "user_c" }, { query, pepper: "" });
    assert.equal(third.allowed, false);
    assert.equal(third.bucket, PROVIDER_CALL_BUDGET.bucket);
  });

  it("spends one per provider call, before the call; synchronous methods stay synchronous and free", async () => {
    const memory = createMemoryProvider();
    let spent = 0;
    const check: BudgetCheck = async () => (spent++, { allowed: true, retryAfterSec: 0 });
    const api = budgetedBillingProvider(memory, check);
    assert.equal(api.productKeyOf(memory.productId("monthly")!), "monthly");
    assert.equal(spent, 0);
    await api.listOrders("cus_x");
    await api.portalSession("cus_x", "https://example.test/x");
    assert.equal(spent, 2);
    assert.deepEqual(memory.state.calls.map((c) => c.method), ["listOrders", "portalSession"]);
  });

  it("spent → 429 rate_limited with Retry-After and no provider call", async () => {
    const memory = createMemoryProvider();
    const api = budgetedBillingProvider(memory, async () => ({ allowed: false, retryAfterSec: 9, bucket: PROVIDER_CALL_BUDGET.bucket }));
    await assert.rejects(api.retrieveOrder("ord_1"), (e: unknown) => {
      assert.ok(e instanceof ApiError);
      assert.equal(e.code, "rate_limited");
      assert.equal(e.retryAfterSec, 9);
      assert.deepEqual(e.details, { bucket: PROVIDER_CALL_BUDGET.bucket });
      return true;
    });
    assert.deepEqual(memory.state.calls, [], "the call was not made");
  });

  it("wrapping twice spends once", async () => {
    let spent = 0;
    const check: BudgetCheck = async () => (spent++, { allowed: true, retryAfterSec: 0 });
    const api = budgetedBillingProvider(budgetedBillingProvider(createMemoryProvider(), check), check);
    await api.listOrders("cus_x");
    assert.equal(spent, 1);
  });
});
