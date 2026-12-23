import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApplyOptions, ApplyOutcome } from "./entitlement";
import type { EntitlementSummary, SubscriptionSnapshot } from "./entitlement-rules";
import type { BillingStatus, OrderSnapshot } from "./providers/types";
import { refreshMembership, type RefreshDeps, type RefreshInput, type RefreshProvider } from "./refresh";

const NOW = new Date("2026-11-05T12:00:00.000Z");

const stored: EntitlementSummary = {
  entitled: false,
  plan: null,
  planKey: null,
  interval: null,
  priceCents: null,
  status: null,
  subscriptionId: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  trial: { active: false, used: false, endsAt: null, daysLeft: 0 },
};
const fresh: EntitlementSummary = { ...stored, entitled: true, plan: "player", planKey: "monthly", status: "active", subscriptionId: "sub_new" };

const snap = (id: string, status: BillingStatus, created: string, over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  subscriptionId: id,
  customerId: "cus_1",
  customerRef: "ref_5",
  customerEmail: null,
  productId: `pdt_${id}`,
  status,
  providerStatus: status,
  currentPeriodEnd: new Date("2026-12-05T00:00:00Z"),
  currentPeriodStart: null,
  cancelAtPeriodEnd: false,
  createdAt: new Date(created),
  endedAt: null,
  interval: "month",
  trial: null,
  providerTime: new Date(created),
  metadata: {},
  ...over,
});

const order = (status: OrderSnapshot["status"]): OrderSnapshot => ({
  orderId: "ord_life",
  customerId: "cus_1",
  customerRef: "ref_5",
  customerEmail: null,
  productId: "pdt_life",
  subscriptionId: null,
  kind: "purchase",
  status,
  totalCents: 20000,
  taxCents: 0,
  netCents: 20000,
  refundedCents: status === "refunded" ? 20000 : 0,
  refundableCents: status === "refunded" ? 0 : 20000,
  currency: "usd",
  createdAt: new Date("2026-10-01T00:00:00Z"),
  providerTime: new Date("2026-11-01T00:00:00Z"),
  metadata: {},
});

const input = (overrides: Partial<RefreshInput> = {}): RefreshInput => ({
  userId: 5n,
  userRef: "ref_5",
  billingCustomerId: "cus_1",
  subscriptionId: "sub_old",
  subscriptionProductId: "pdt_old",
  planInterval: "month",
  stored,
  ...overrides,
});

function harness(provider: Partial<RefreshProvider>, outcome: ApplyOutcome | (() => ApplyOutcome) = { status: "applied", changed: true, userId: 5n, userRef: "r", entitlement: fresh }) {
  const log = {
    links: [] as string[],
    applied: [] as { snapshot: SubscriptionSnapshot; options: ApplyOptions }[],
    lifetime: [] as { order: OrderSnapshot; options: ApplyOptions }[],
    refs: [] as string[],
    warnings: [] as string[],
    linkResult: true,
  };
  const deps: RefreshDeps = {
    provider: {
      findCustomerByRef:
        provider.findCustomerByRef ??
        (async (ref) => {
          log.refs.push(ref);
          return null;
        }),
      listSubscriptions: provider.listSubscriptions ?? (async () => []),
      retrieveOrder:
        provider.retrieveOrder ??
        (async () => {
          throw new Error("no order");
        }),
    },
    now: NOW,
    async linkCustomer(_id, customerId) {
      log.links.push(customerId);
      return log.linkResult;
    },
    async apply(snapshot, options) {
      log.applied.push({ snapshot, options });
      return typeof outcome === "function" ? outcome() : outcome;
    },
    async applyLifetime(o, options) {
      log.lifetime.push({ order: o, options });
      return typeof outcome === "function" ? outcome() : outcome;
    },
    warn: (message) => {
      log.warnings.push(message);
    },
  };
  return { deps, log };
}

describe("refreshMembership (plan A19)", () => {
  it("applies the primary subscription (active first) with source api and the viewer's id", async () => {
    const { deps, log } = harness({
      listSubscriptions: async () => [snap("old", "expired", "2026-01-01T00:00:00Z"), snap("new", "active", "2026-10-01T00:00:00Z")],
    });
    const result = await refreshMembership(input(), deps);
    assert.equal(log.applied.length, 1);
    assert.equal(log.applied[0]!.snapshot.subscriptionId, "new");
    assert.deepEqual(log.applied[0]!.options, { source: "api", userId: 5n, now: NOW });
    assert.deepEqual(result, { summary: fresh, customerId: "cus_1", productId: "pdt_new", refreshed: true, changed: true, scheduledChange: null });
  });

  it("links the customer whose external id is the member's reference when the row has none (never by email)", async () => {
    const asked: string[] = [];
    const { deps, log } = harness({
      findCustomerByRef: async (ref) => {
        asked.push(ref);
        return ref === "ref_5" ? "cus_found" : null;
      },
      listSubscriptions: async (id) => (id === "cus_found" ? [snap("s", "active", "2026-10-01T00:00:00Z", { customerId: "cus_found" })] : []),
    });
    const result = await refreshMembership(input({ billingCustomerId: null }), deps);
    assert.deepEqual(asked, ["ref_5"]);
    assert.deepEqual(log.links, ["cus_found"]);
    assert.equal(result.customerId, "cus_found");
    assert.equal(result.refreshed, true);
  });

  it("no provider customer → the stored state, refreshed (the provider answered)", async () => {
    const { deps, log } = harness({});
    const result = await refreshMembership(input({ billingCustomerId: null }), deps);
    assert.deepEqual(result, { summary: stored, customerId: null, productId: "pdt_old", refreshed: true, changed: false });
    assert.deepEqual(log.refs, ["ref_5"]);
    assert.equal(log.applied.length, 0);
  });

  it("a customer id held by another row is not linked; stored state", async () => {
    const { deps, log } = harness({ findCustomerByRef: async () => "cus_taken" });
    log.linkResult = false;
    const result = await refreshMembership(input({ billingCustomerId: null }), deps);
    assert.equal(result.customerId, null);
    assert.equal(result.summary, stored);
    assert.equal(log.warnings.length, 1);
  });

  it("provider unreachable → the stored state with refreshed: false", async () => {
    const { deps } = harness({
      listSubscriptions: async () => {
        throw new Error("timeout");
      },
    });
    const result = await refreshMembership(input(), deps);
    assert.deepEqual(result, { summary: stored, customerId: "cus_1", productId: "pdt_old", refreshed: false, changed: false });
  });

  it("a stale snapshot (a newer webhook won) returns the stored row's state and product", async () => {
    const { deps } = harness({ listSubscriptions: async () => [snap("s", "active", "2026-10-01T00:00:00Z")] }, {
      status: "stale",
      changed: false,
      userId: 5n,
      userRef: "r",
      entitlement: fresh,
    });
    const result = await refreshMembership(input(), deps);
    assert.equal(result.summary, fresh);
    assert.equal(result.productId, "pdt_old");
    assert.equal(result.refreshed, true);
    assert.equal(result.changed, false);
  });

  it("cas_exhausted → the stored state with refreshed: false", async () => {
    const { deps } = harness({ listSubscriptions: async () => [snap("s", "active", "2026-10-01T00:00:00Z")] }, {
      status: "error",
      changed: false,
      userId: 5n,
      userRef: "r",
      error: "cas_exhausted",
    });
    const result = await refreshMembership(input(), deps);
    assert.equal(result.summary, stored);
    assert.equal(result.refreshed, false);
  });

  it("a lifetime row reads its order (a refund the webhooks missed revokes it) and never lists subscriptions", async () => {
    let listed = false;
    const { deps, log } = harness({
      retrieveOrder: async (id) => ({ ...order("refunded"), orderId: id }),
      listSubscriptions: async () => {
        listed = true;
        return [];
      },
    });
    const result = await refreshMembership(input({ planInterval: "lifetime", subscriptionId: "ord_life", subscriptionProductId: "pdt_life" }), deps);
    assert.equal(listed, false);
    assert.equal(log.lifetime.length, 1);
    assert.equal(log.lifetime[0]!.order.status, "refunded");
    assert.deepEqual(log.lifetime[0]!.options, { source: "api", userId: 5n, now: NOW });
    assert.equal(result.refreshed, true);
    assert.equal(result.changed, true);
  });
});

describe("refreshMembership: scheduled plan change (P1-18, replaces GET change-plan)", () => {
  it("carries the primary subscription's scheduled change; null when there is none", async () => {
    const withChange = snap("a", "active", "2026-01-01T00:00:00Z", { scheduledChange: { productId: "pdt_monthly", effectiveAt: new Date("2027-01-01T00:00:00Z") } });
    const { deps } = harness({ listSubscriptions: async () => [withChange] });
    const r = await refreshMembership(input(), deps);
    assert.deepEqual(r.scheduledChange, { productId: "pdt_monthly", effectiveAt: "2027-01-01T00:00:00.000Z" });
    const none = harness({ listSubscriptions: async () => [snap("a", "active", "2026-01-01T00:00:00Z")] });
    assert.equal((await refreshMembership(input(), none.deps)).scheduledChange, null);
    const empty = harness({ listSubscriptions: async () => [] });
    assert.equal((await refreshMembership(input(), empty.deps)).scheduledChange, null);
  });
  it("unknown (undefined) when the provider was not read", async () => {
    const { deps } = harness({
      listSubscriptions: async () => {
        throw new Error("down");
      },
    });
    assert.equal((await refreshMembership(input(), deps)).scheduledChange, undefined);
  });
});
