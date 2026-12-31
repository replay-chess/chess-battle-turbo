import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, describe, it } from "node:test";

// entitlement.ts starts with `import "server-only"`, which only Next.js resolves. Stub it first.
const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) =>
      specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context),
  });
} else {
  nodeModule.register(
    "data:text/javascript," +
      encodeURIComponent(
        `export async function resolve(s, c, n) { return s === "server-only" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : n(s, c); }`,
      ),
  );
}

const { applyLifetimeOrder, applySubscriptionSnapshot, changesAnything, createPrismaSnapshotStore, pickSnapshotUser, CAS_ATTEMPTS, SNAPSHOT_USER_SELECT } =
  await import("./entitlement");
const { setBillingProviderForTests } = await import("./providers");
const { createMemoryProvider } = await import("./providers/memory");
const { BILLING_PROVIDER_INFO } = await import("./providers/info");
type Mod = typeof import("./entitlement");
type SnapshotStore = import("./entitlement").SnapshotStore;
type SnapshotUser = import("./entitlement").SnapshotUser;
type SnapshotWrite = import("./entitlement").SnapshotWrite;
type SnapshotKeys = import("./entitlement").SnapshotKeys;
type AppliedChange = import("./entitlement").AppliedChange;
type SubscriptionSnapshot = import("./entitlement-rules").SubscriptionSnapshot;
type OrderSnapshot = import("./providers/types").OrderSnapshot;

// The catalogue comes from the configured adapter: the in-memory one, with this file's product ids.
const restoreProvider = setBillingProviderForTests(createMemoryProvider({ products: { monthly: "pdt_m", yearly: "pdt_y", lifetime: "pdt_life" } }));
after(() => restoreProvider());

const DAY = 86_400_000;
const T0 = new Date("2026-09-01T00:00:00Z");
const T1 = new Date("2026-09-02T00:00:00Z");
const T2 = new Date("2026-09-03T00:00:00Z");
const T3 = new Date("2026-09-04T00:00:00Z");
const NOW = new Date("2026-09-10T12:00:00Z");
const PERIOD_END = new Date("2026-10-10T12:00:00Z");

function userRow(overrides: Partial<SnapshotUser> = {}): SnapshotUser {
  return {
    id: 1n,
    referenceId: "ref_1",
    billingCustomerId: "cus_1",
    billingProvider: null,
    subscriptionSourceAt: null,
    plan: null,
    planInterval: null,
    subscriptionId: null,
    subscriptionStatus: null,
    subscriptionProductId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: null,
    trialStartedAt: null,
    trialEndsAt: null,
    ...overrides,
  };
}

/** A neutral snapshot of an active monthly subscription. No provider time: tests pass `eventTime` unless they test it. */
function snap(overrides: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot {
  return {
    subscriptionId: "sub_1",
    customerId: "cus_1",
    customerRef: "ref_1",
    customerEmail: null,
    productId: "pdt_m",
    status: "active",
    providerStatus: "active",
    currentPeriodEnd: PERIOD_END,
    currentPeriodStart: T0,
    cancelAtPeriodEnd: false,
    createdAt: T0,
    endedAt: null,
    interval: "month",
    trial: null,
    providerTime: null,
    metadata: {},
    ...overrides,
  };
}

/** A paid lifetime order. */
function order(overrides: Partial<OrderSnapshot> = {}): OrderSnapshot {
  return {
    orderId: "ord_life",
    customerId: "cus_1",
    customerRef: "ref_1",
    customerEmail: null,
    productId: "pdt_life",
    subscriptionId: null,
    kind: "purchase",
    status: "paid",
    totalCents: 20000,
    taxCents: 0,
    netCents: 20000,
    refundedCents: 0,
    refundableCents: 20000,
    currency: "usd",
    createdAt: T1,
    providerTime: T1,
    metadata: {},
    ...overrides,
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * In-memory users table with the semantics of createPrismaSnapshotStore: candidates by id OR referenceId OR
 * billingCustomerId (never email), and the compare-and-set of Prisma's updateMany
 * (`WHERE id = $1 AND "subscriptionSourceAt" IS NOT DISTINCT FROM $2`). `beforeWrite` runs between a caller's read and
 * its write, to simulate another writer winning the race.
 */
class FakeStore implements SnapshotStore {
  rows: SnapshotUser[];
  reads = 0;
  writes: Array<SnapshotWrite & { subscriptionUpdatedAt: Date }> = [];
  attemptedWrites = 0;
  beforeWrite?: (attempt: number) => void | Promise<void>;
  constructor(rows: SnapshotUser[]) {
    this.rows = rows;
  }
  get row(): SnapshotUser {
    return this.rows[0]!;
  }
  async findCandidates(keys: SnapshotKeys) {
    this.reads++;
    await tick();
    return this.rows
      .filter(
        (r) =>
          (keys.userId !== undefined && r.id === keys.userId) ||
          (!!keys.customerRef && r.referenceId === keys.customerRef) ||
          (!!keys.customerId && r.billingCustomerId === keys.customerId),
      )
      .map((r) => ({ ...r }));
  }
  async compareAndSet(id: bigint, expected: Date | null, data: SnapshotWrite & { subscriptionUpdatedAt: Date }) {
    this.attemptedWrites++;
    await this.beforeWrite?.(this.attemptedWrites);
    await tick();
    const row = this.rows.find((r) => r.id === id);
    if (!row) return 0;
    const same =
      (row.subscriptionSourceAt === null && expected === null) ||
      (row.subscriptionSourceAt !== null && expected !== null && row.subscriptionSourceAt.getTime() === expected.getTime());
    if (!same) return 0;
    Object.assign(row, data);
    this.writes.push(data);
    return 1;
  }
}

const apply = (store: FakeStore, s: SubscriptionSnapshot, opts: Partial<Parameters<Mod["applySubscriptionSnapshot"]>[1]> = {}) =>
  applySubscriptionSnapshot(s, { source: "webhook", now: NOW, ...opts }, { store, log: () => {} });

const applyOrder = (store: FakeStore, o: OrderSnapshot, opts: Partial<Parameters<Mod["applyLifetimeOrder"]>[1]> = {}, hook?: (c: AppliedChange) => void) =>
  applyLifetimeOrder(o, { source: "webhook", now: NOW, ...opts }, { store, log: () => {}, ...(hook ? { afterApplied: hook } : {}) });

describe("applySubscriptionSnapshot: compare-and-set (plan §8.11)", () => {
  it("applies a first snapshot, stamps the provider time and the write time", async () => {
    const store = new FakeStore([userRow()]);
    const out = await apply(store, snap(), { eventTime: T1 });
    assert.equal(out.status, "applied");
    assert.equal(out.changed, true);
    assert.equal(out.status === "applied" && out.userId, 1n);
    assert.equal(out.status === "applied" && out.userRef, "ref_1");
    assert.equal(out.status === "applied" && out.entitlement.entitled, true);
    assert.equal(store.row.subscriptionStatus, "active");
    assert.equal(store.row.subscriptionSourceAt?.getTime(), T1.getTime());
    assert.equal(store.row.subscriptionUpdatedAt?.getTime(), NOW.getTime());
  });

  it("without an explicit event time, the snapshot's own provider time is the ordering key", async () => {
    const store = new FakeStore([userRow()]);
    await apply(store, snap({ providerTime: T2 }));
    assert.equal(store.row.subscriptionSourceAt?.getTime(), T2.getTime());
    const older = await apply(store, snap({ status: "on_hold", providerTime: T1 }));
    assert.equal(older.status, "stale");
    assert.equal(store.row.subscriptionStatus, "active");
  });

  it("a webhook older than an applied refresh does not overwrite it", async () => {
    const store = new FakeStore([userRow()]);
    // The refresh carried a provider time (T2).
    const refresh = await apply(store, snap({ status: "active" }), { source: "api", eventTime: T2, userId: 1n });
    assert.equal(refresh.status, "applied");
    const late = await apply(store, snap({ status: "on_hold" }), { eventTime: T1 });
    assert.equal(late.status, "stale");
    assert.equal(late.changed, false);
    assert.equal(store.row.subscriptionStatus, "active");
    assert.equal(store.writes.length, 1);
  });

  it("a refresh older than an applied webhook does not overwrite it", async () => {
    const store = new FakeStore([userRow()]);
    await apply(store, snap({ status: "cancelled", cancelAtPeriodEnd: true }), { eventTime: T2 });
    const refresh = await apply(store, snap({ status: "active" }), { source: "api", eventTime: T1, userId: 1n });
    assert.equal(refresh.status, "stale");
    assert.equal(store.row.subscriptionStatus, "cancelled");
    assert.equal(store.writes.length, 1);
  });

  it("an untimed refresh that loses the race to a webhook yields instead of overwriting it", async () => {
    const store = new FakeStore([userRow({ subscriptionId: "sub_1", subscriptionStatus: "active", subscriptionSourceAt: T1 })]);
    store.beforeWrite = (n) => {
      if (n === 1) Object.assign(store.row, { subscriptionStatus: "on_hold", subscriptionSourceAt: T2 });
    };
    const refresh = await apply(store, snap({ status: "active", cancelAtPeriodEnd: true }), {
      source: "api",
      userId: 1n,
    });
    assert.equal(refresh.status, "stale");
    assert.equal(store.row.subscriptionStatus, "on_hold");
    assert.equal(store.writes.length, 0);
  });

  it("an untimed refresh never advances subscriptionSourceAt, so a later webhook still applies", async () => {
    const store = new FakeStore([userRow({ subscriptionId: "sub_1", subscriptionStatus: "active", subscriptionSourceAt: T1 })]);
    const refresh = await apply(store, snap({ cancelAtPeriodEnd: true }), { source: "api", userId: 1n });
    assert.equal(refresh.status, "applied");
    assert.equal(store.row.subscriptionSourceAt?.getTime(), T1.getTime());
    const hook = await apply(store, snap({ status: "on_hold" }), { eventTime: T2 });
    assert.equal(hook.status, "applied");
    assert.equal(store.row.subscriptionStatus, "on_hold");
  });

  for (const sequence of ["newer first", "older first"] as const) {
    it(`two concurrent webhooks end with the newer one stored (${sequence})`, async () => {
      const store = new FakeStore([userRow()]);
      const newer = snap({ status: "on_hold" });
      const older = snap({ status: "active" });
      const [a, b] =
        sequence === "newer first"
          ? await Promise.all([apply(store, newer, { eventTime: T3 }), apply(store, older, { eventTime: T2 })])
          : await Promise.all([apply(store, older, { eventTime: T2 }), apply(store, newer, { eventTime: T3 })]);
      assert.equal(store.row.subscriptionStatus, "on_hold");
      assert.equal(store.row.subscriptionSourceAt?.getTime(), T3.getTime());
      // Both read the same row before either wrote, so the second writer lost its first compare-and-set.
      assert.ok(store.reads >= 3, `the loser re-read (reads=${store.reads})`);
      const statuses = [a.status, b.status].sort();
      assert.deepEqual(statuses, sequence === "newer first" ? ["applied", "stale"] : ["applied", "applied"]);
    });
  }

  it("a no-op snapshot issues no UPDATE", async () => {
    const store = new FakeStore([userRow()]);
    await apply(store, snap(), { eventTime: T1 });
    const again = await apply(store, snap(), { eventTime: T1 });
    assert.equal(again.status, "applied");
    assert.equal(again.changed, false);
    assert.equal(store.attemptedWrites, 1);
  });

  it("an untimed no-op refresh issues no UPDATE either", async () => {
    const store = new FakeStore([userRow()]);
    await apply(store, snap(), { eventTime: T1 });
    const refresh = await apply(store, snap(), { source: "api", userId: 1n });
    assert.equal(refresh.changed, false);
    assert.equal(store.attemptedWrites, 1);
  });

  it(`three lost races → cas_exhausted (${CAS_ATTEMPTS} reads, no write)`, async () => {
    const store = new FakeStore([userRow()]);
    let bump = T0.getTime();
    store.beforeWrite = () => {
      // Another writer always lands first with an older-than-ours but different provider time.
      bump -= 1000;
      store.row.subscriptionSourceAt = new Date(bump);
    };
    const out = await apply(store, snap(), { eventTime: T3 });
    assert.equal(out.status, "error");
    assert.equal(out.status === "error" && out.error, "cas_exhausted");
    assert.equal(out.status === "error" && out.userId, 1n);
    assert.equal(store.reads, CAS_ATTEMPTS);
    assert.equal(store.writes.length, 0);
  });

  it("unmatched when no user has the id, our reference or the customer id", async () => {
    const store = new FakeStore([userRow({ referenceId: "ref_other", billingCustomerId: "cus_other" })]);
    const out = await apply(store, snap({ customerEmail: "member@example.test" }));
    assert.deepEqual(out, { status: "unmatched", changed: false });
    assert.equal(store.attemptedWrites, 0);
  });

  it("records the first trial once (from the snapshot's trial window) and backfills a missing customer link", async () => {
    const store = new FakeStore([userRow({ billingCustomerId: null })]);
    const trial = { start: T1, end: new Date(T1.getTime() + 7 * DAY) };
    await apply(store, snap({ trial, currentPeriodEnd: trial.end, createdAt: T1 }), { eventTime: T1 });
    assert.equal(store.row.billingCustomerId, "cus_1");
    assert.equal(store.row.trialStartedAt?.getTime(), T1.getTime());
    assert.equal(store.row.trialEndsAt?.getTime(), trial.end.getTime());
    const later = { start: T2, end: new Date(T2.getTime() + 7 * DAY) };
    await apply(store, snap({ trial: later, createdAt: T2 }), { eventTime: T2 });
    assert.equal(store.row.trialEndsAt?.getTime(), trial.end.getTime(), "the trial never moves");
  });

  it("a different subscription that grants access replaces an expired one", async () => {
    const store = new FakeStore([
      userRow({ subscriptionId: "sub_old", subscriptionStatus: "expired", currentPeriodEnd: T0, subscriptionSourceAt: T3 }),
    ]);
    const out = await apply(store, snap({ subscriptionId: "sub_new", createdAt: T2 }), { eventTime: T2 });
    assert.equal(out.status, "applied");
    assert.equal(store.row.subscriptionId, "sub_new");
    // The ordering key never moves backwards.
    assert.equal(store.row.subscriptionSourceAt?.getTime(), T3.getTime());
  });
});

describe("applySubscriptionSnapshot: catalogue, matching and the columns it writes", () => {
  it("a product outside the catalogue never entitles: foreign_product, nothing read or written", async () => {
    const store = new FakeStore([userRow()]);
    for (const productId of ["pdt_other", ""]) {
      const out = await apply(store, snap({ productId }), { eventTime: T1 });
      assert.deepEqual(out, { status: "foreign_product", changed: false }, productId);
    }
    assert.equal(store.reads, 0);
    assert.equal(store.attemptedWrites, 0);
    assert.equal(store.row.subscriptionStatus, null);
  });

  it("every catalogue product applies (monthly, yearly)", async () => {
    const store = new FakeStore([userRow()]);
    const out = await apply(store, snap({ productId: "pdt_y", interval: "year" }), { eventTime: T1 });
    assert.equal(out.status, "applied");
    assert.equal(out.status === "applied" && out.entitlement.planKey, "yearly");
    assert.equal(store.row.planInterval, "year");
  });

  it("matches by our reference (the customer's external id) when the row has no customer id yet", async () => {
    const store = new FakeStore([userRow({ billingCustomerId: null })]);
    const out = await apply(store, snap({ customerId: "cus_new" }), { eventTime: T1 });
    assert.equal(out.status, "applied");
    assert.equal(store.row.billingCustomerId, "cus_new");
  });

  it("matches by the stored customer id when the snapshot carries no reference", async () => {
    const store = new FakeStore([userRow()]);
    const out = await apply(store, snap({ customerRef: null }), { eventTime: T1 });
    assert.equal(out.status, "applied");
  });

  it("consistency: a snapshot whose reference differs from the row found by the known user id is unmatched", async () => {
    const store = new FakeStore([userRow({ id: 1n, referenceId: "ref_1" }), userRow({ id: 2n, referenceId: "ref_2", billingCustomerId: "cus_2" })]);
    const out = await apply(store, snap({ customerRef: "ref_2", customerId: "cus_2" }), { source: "api", userId: 1n, eventTime: T1 });
    assert.deepEqual(out, { status: "unmatched", changed: false });
    assert.equal(store.attemptedWrites, 0, "neither member's row moves");
  });

  it("consistency: a row that already holds a different customer id is unmatched (a crossed object moves nobody)", async () => {
    const store = new FakeStore([userRow({ billingCustomerId: "cus_other" })]);
    const byRef = await apply(store, snap({ customerId: "cus_1" }), { eventTime: T1 });
    assert.deepEqual(byRef, { status: "unmatched", changed: false });
    const byId = await apply(store, snap({ customerRef: null, customerId: "cus_1" }), { source: "api", userId: 1n, eventTime: T1 });
    assert.deepEqual(byId, { status: "unmatched", changed: false });
    assert.equal(store.attemptedWrites, 0);
    assert.equal(store.row.billingCustomerId, "cus_other");
  });

  it("the first customer link writes billingCustomerId and billingProvider, only while NULL", async () => {
    const fresh = new FakeStore([userRow({ billingCustomerId: null, billingProvider: null })]);
    await apply(fresh, snap(), { eventTime: T1, provider: "memory" });
    assert.deepEqual([fresh.row.billingCustomerId, fresh.row.billingProvider], ["cus_1", "memory"]);

    const defaulted = new FakeStore([userRow({ billingCustomerId: null, billingProvider: null })]);
    await apply(defaulted, snap(), { eventTime: T1 });
    assert.equal(defaulted.row.billingProvider, BILLING_PROVIDER_INFO.id, "default: the configured adapter's id");

    const linked = new FakeStore([userRow({ billingCustomerId: "cus_1", billingProvider: "earlier" })]);
    await apply(linked, snap(), { eventTime: T1, provider: "memory" });
    assert.equal(linked.writes.length, 1);
    assert.equal("billingCustomerId" in linked.writes[0]!, false);
    assert.equal("billingProvider" in linked.writes[0]!, false);
    assert.equal(linked.row.billingProvider, "earlier");
  });

  it("writes the provider's raw status to providerSubscriptionStatus (a raw-status move alone is a write)", async () => {
    const store = new FakeStore([userRow()]);
    await apply(store, snap({ providerStatus: "trialing" }), { eventTime: T1 });
    assert.equal(store.row.providerSubscriptionStatus, "trialing");
    const out = await apply(store, snap({ providerStatus: "active" }), { eventTime: T2 });
    assert.deepEqual([out.status, out.changed], ["applied", true]);
    assert.equal(store.row.providerSubscriptionStatus, "active");
    assert.equal(store.row.subscriptionStatus, "active");
  });
});

describe("applySubscriptionSnapshot: a member with lifetime access (superseded)", () => {
  const lifetimeRow = (over: Partial<SnapshotUser> = {}) =>
    userRow({
      plan: "player",
      planInterval: "lifetime",
      subscriptionId: "ord_life",
      subscriptionStatus: "active",
      subscriptionProductId: "pdt_life",
      currentPeriodEnd: null,
      subscriptionSourceAt: T1,
      ...over,
    });

  it("a subscription that still grants access is superseded (live): nothing written, the summary stays lifetime", async () => {
    const store = new FakeStore([lifetimeRow()]);
    const out = await apply(store, snap(), { eventTime: T2 });
    assert.equal(out.status, "superseded");
    assert.equal(out.status === "superseded" && out.live, true);
    assert.equal(out.status === "superseded" && out.entitlement.planKey, "lifetime");
    assert.equal(out.status === "superseded" && out.entitlement.entitled, true);
    assert.equal(store.attemptedWrites, 0);
    assert.equal(store.row.subscriptionId, "ord_life");
  });

  it("an ended subscription is superseded too, not live (nothing to cancel)", async () => {
    for (const s of [snap({ status: "expired" }), snap({ status: "cancelled", cancelAtPeriodEnd: false })]) {
      const store = new FakeStore([lifetimeRow()]);
      const out = await apply(store, s, { eventTime: T2 });
      assert.equal(out.status, "superseded", s.status);
      assert.equal(out.status === "superseded" && out.live, false, s.status);
      assert.equal(store.attemptedWrites, 0);
    }
  });

  it("a revoked (refunded) lifetime row no longer supersedes: a new subscription applies", async () => {
    const store = new FakeStore([lifetimeRow({ plan: null, subscriptionStatus: "cancelled", currentPeriodEnd: T1 })]);
    const out = await apply(store, snap({ subscriptionId: "sub_new", createdAt: T2 }), { eventTime: T2 });
    assert.equal(out.status, "applied");
    assert.equal(store.row.subscriptionId, "sub_new");
    assert.equal(store.row.planInterval, "month");
  });
});

describe("applyLifetimeOrder", () => {
  it("a paid lifetime order grants: active, no period end, planInterval lifetime, the order id held", async () => {
    const store = new FakeStore([userRow()]);
    const changes: AppliedChange[] = [];
    const out = await applyOrder(store, order(), {}, (c) => void changes.push(c));
    assert.deepEqual([out.status, out.changed], ["applied", true]);
    const r = store.row;
    assert.deepEqual(
      [r.plan, r.planInterval, r.subscriptionId, r.subscriptionStatus, r.subscriptionProductId, r.currentPeriodEnd, r.cancelAtPeriodEnd],
      ["player", "lifetime", "ord_life", "active", "pdt_life", null, false],
    );
    assert.equal(r.providerSubscriptionStatus, "order:paid");
    assert.equal(r.subscriptionSourceAt?.getTime(), T1.getTime(), "the order's provider time is the ordering key");
    assert.equal(out.status === "applied" && out.entitlement.planKey, "lifetime");
    assert.equal(out.status === "applied" && out.entitlement.interval, null);
    assert.equal(out.status === "applied" && out.entitlement.currentPeriodEnd, null);
    assert.equal(out.status === "applied" && out.entitlement.entitled, true);
    assert.equal(out.replaced, null, "an empty row replaced nothing");
    assert.equal(changes.length, 1);
    assert.deepEqual([changes[0]!.before.entitled, changes[0]!.after.entitled], [false, true]);
  });

  it("a partially refunded order still grants (access kept)", async () => {
    const store = new FakeStore([userRow()]);
    const out = await applyOrder(store, order({ status: "partially_refunded", refundedCents: 500, refundableCents: 19500 }));
    assert.equal(out.status, "applied");
    assert.equal(store.row.subscriptionStatus, "active");
    assert.equal(store.row.providerSubscriptionStatus, "order:partially_refunded");
  });

  it("a replay of the same order is idempotent: no second write, no second fan-out", async () => {
    const store = new FakeStore([userRow()]);
    const changes: AppliedChange[] = [];
    await applyOrder(store, order(), {}, (c) => void changes.push(c));
    const again = await applyOrder(store, order(), {}, (c) => void changes.push(c));
    assert.deepEqual([again.status, again.changed], ["applied", false]);
    assert.equal(store.attemptedWrites, 1);
    assert.equal(changes.length, 1);
  });

  it("an older event of the held order is stale (ordered by the order's provider time)", async () => {
    const store = new FakeStore([userRow()]);
    await applyOrder(store, order({ providerTime: T2 }));
    const late = await applyOrder(store, order({ status: "refunded", providerTime: T1 }));
    assert.equal(late.status, "stale");
    assert.equal(store.row.subscriptionStatus, "active");
    assert.equal(store.attemptedWrites, 1);
  });

  it("a full refund (or void) revokes it while the row holds that order: cancelled, access ends at the refund time", async () => {
    for (const status of ["refunded", "void"] as const) {
      const store = new FakeStore([userRow()]);
      await applyOrder(store, order({ providerTime: T1 }));
      const out = await applyOrder(store, order({ status, providerTime: T2 }));
      assert.deepEqual([out.status, out.changed], ["applied", true], status);
      const r = store.row;
      assert.deepEqual([r.plan, r.subscriptionStatus, r.currentPeriodEnd?.getTime(), r.subscriptionId], [null, "cancelled", T2.getTime(), "ord_life"], status);
      assert.equal(out.status === "applied" && out.entitlement.entitled, false, status);
      assert.equal(r.providerSubscriptionStatus, `order:${status}`);
      assert.equal(r.subscriptionSourceAt?.getTime(), T2.getTime());
    }
  });

  it("a refund of an order the row does not hold is ignored (another member's purchase, or one already replaced)", async () => {
    const store = new FakeStore([
      userRow({ subscriptionId: "sub_X", subscriptionStatus: "active", subscriptionProductId: "pdt_m", planInterval: "month", currentPeriodEnd: PERIOD_END, subscriptionSourceAt: T1 }),
    ]);
    const out = await applyOrder(store, order({ orderId: "ord_other", status: "refunded", providerTime: T2 }));
    assert.deepEqual([out.status, out.changed], ["applied", false]);
    assert.equal(store.attemptedWrites, 0);
    assert.equal(store.row.subscriptionId, "sub_X");
    assert.equal(store.row.subscriptionStatus, "active");
  });

  it("a pending order writes nothing", async () => {
    const store = new FakeStore([userRow()]);
    const out = await applyOrder(store, order({ status: "pending" }));
    assert.deepEqual([out.status, out.changed], ["applied", false]);
    assert.equal(store.attemptedWrites, 0);
  });

  it("an order of another product (a subscription's, or one we do not sell) is foreign_product and reads nothing", async () => {
    const store = new FakeStore([userRow()]);
    for (const productId of ["pdt_m", "pdt_other", null]) {
      assert.deepEqual(await applyOrder(store, order({ productId })), { status: "foreign_product", changed: false }, String(productId));
    }
    assert.equal(store.reads, 0);
  });

  it("an order whose customer maps to nobody is unmatched; a crossed reference moves nobody", async () => {
    const store = new FakeStore([userRow({ referenceId: "ref_other", billingCustomerId: "cus_other" })]);
    assert.deepEqual(await applyOrder(store, order()), { status: "unmatched", changed: false });
    const crossed = new FakeStore([userRow()]);
    assert.deepEqual(await applyOrder(crossed, order({ customerRef: "ref_2" }), { source: "api", userId: 1n }), { status: "unmatched", changed: false });
    assert.equal(crossed.attemptedWrites, 0);
  });

  it("links the customer on first sight (only while NULL)", async () => {
    const store = new FakeStore([userRow({ billingCustomerId: null })]);
    await applyOrder(store, order(), { provider: "memory" });
    assert.deepEqual([store.row.billingCustomerId, store.row.billingProvider], ["cus_1", "memory"]);
  });

  it("`replaced` names the live subscription the lifetime grant replaced (the pipeline ends it at the provider)", async () => {
    const store = new FakeStore([
      userRow({ plan: "player", subscriptionId: "sub_X", subscriptionStatus: "active", subscriptionProductId: "pdt_m", planInterval: "month", currentPeriodEnd: PERIOD_END, subscriptionSourceAt: T0 }),
    ]);
    const out = await applyOrder(store, order({ providerTime: T1 }));
    assert.equal(out.status, "applied");
    assert.deepEqual(out.replaced, { subscriptionId: "sub_X", status: "active", currentPeriodEnd: PERIOD_END });
    assert.equal(store.row.subscriptionId, "ord_life");
    assert.equal(store.row.planInterval, "lifetime");
    // The replaced subscription's own later events (its cancellation) never overwrite lifetime.
    const cancelled = await apply(store, snap({ subscriptionId: "sub_X", status: "cancelled", cancelAtPeriodEnd: false, endedAt: T2, currentPeriodEnd: T2 }), { eventTime: T2 });
    assert.equal(cancelled.status, "superseded");
    assert.equal(cancelled.status === "superseded" && cancelled.live, false);
    assert.equal(store.row.subscriptionStatus, "active");
  });

  it("L4: a paid lifetime order with a zero total grants nothing: its own outcome, an error log with ids only", async () => {
    const store = new FakeStore([userRow()]);
    const logs: { level: string; message: string; context: Record<string, string> }[] = [];
    const out = await applyLifetimeOrder(order({ totalCents: 0, netCents: 0, refundableCents: 0 }), { source: "webhook", now: NOW }, {
      store,
      log: (level, message, context) => void logs.push({ level, message, context }),
    });
    assert.deepEqual(out, { status: "zero_amount", changed: false });
    assert.equal(store.attemptedWrites, 0);
    assert.equal(store.row.planInterval, null);
    assert.deepEqual(logs.map((l) => [l.level, l.context]), [["error", { source: "webhook", order: "ord_life" }]]);
  });

  it("M3b: the lifetime grant clears a scheduled or running pause window and drops its edge jobs", async () => {
    const from = new Date(NOW.getTime() + 5 * DAY);
    const until = new Date(NOW.getTime() + 35 * DAY);
    const store = new FakeStore([
      userRow({ plan: "player", subscriptionId: "sub_X", subscriptionStatus: "active", subscriptionProductId: "pdt_m", planInterval: "month", currentPeriodEnd: from, subscriptionSourceAt: T0, pausedFrom: from, pausedUntil: until }),
    ]);
    const cleared: bigint[] = [];
    const out = await applyLifetimeOrder(order({ providerTime: T1 }), { source: "webhook", now: NOW }, { store, log: () => {}, clearPauseJobs: async (id) => void cleared.push(id) });
    assert.equal(out.status, "applied");
    assert.deepEqual([store.row.pausedFrom, store.row.pausedUntil], [null, null]);
    assert.deepEqual(cleared, [1n]);
    // Inside the window (the paid lifetime must give access now).
    const inside = new FakeStore([userRow({ pausedFrom: new Date(NOW.getTime() - DAY), pausedUntil: until, subscriptionSourceAt: T0 })]);
    const out2 = await applyLifetimeOrder(order({ providerTime: T1 }), { source: "webhook", now: NOW }, { store: inside, log: () => {}, clearPauseJobs: async () => undefined });
    assert.equal(out2.status === "applied" && out2.entitlement.entitled, true);
    // No window: no job statement.
    const plain = new FakeStore([userRow()]);
    const none: bigint[] = [];
    await applyLifetimeOrder(order(), { source: "webhook", now: NOW }, { store: plain, log: () => {}, clearPauseJobs: async (id) => void none.push(id) });
    assert.deepEqual(none, []);
  });

  it("M3a: a subscription superseded by lifetime names the lifetime order (the pipeline needs its time)", async () => {
    const store = new FakeStore([userRow()]);
    await applyOrder(store, order({ providerTime: T1 }));
    const out = await apply(store, snap({ subscriptionId: "sub_Y", status: "past_due", currentPeriodEnd: PERIOD_END }), { eventTime: T2 });
    assert.equal(out.status, "superseded");
    assert.equal(out.status === "superseded" && out.lifetimeOrderId, "ord_life");
  });

  it("`replaced` is not set when the row already held a lifetime order", async () => {
    const store = new FakeStore([
      userRow({ plan: "player", subscriptionId: "ord_A", subscriptionStatus: "active", subscriptionProductId: "pdt_life", planInterval: "lifetime", subscriptionSourceAt: T0 }),
    ]);
    const out = await applyOrder(store, order({ orderId: "ord_B", providerTime: T1 }));
    assert.equal(out.status, "applied");
    assert.equal(out.replaced, null);
  });
});

describe("ordering property: any delivery order of a subscription's life ends at its last state", () => {
  // created → active (trial) → cycled → updated (to yearly) → canceled (scheduled) → revoked, with increasing provider
  // times. Every delivery order must leave exactly what the in-order sequence leaves.
  const P = Array.from({ length: 6 }, (_, i) => new Date(T0.getTime() + i * 60_000));
  const TRIAL = { start: P[0]!, end: new Date(P[0]!.getTime() + 7 * DAY) };
  const base = snap({ trial: TRIAL, createdAt: P[0]!, currentPeriodStart: P[0]!, currentPeriodEnd: TRIAL.end, scheduledChange: null });
  const cycledEnd = new Date(TRIAL.end.getTime() + 30 * DAY);
  const yearEnd = new Date(TRIAL.end.getTime() + 365 * DAY);
  const life: SubscriptionSnapshot[] = [
    { ...base, status: "pending", providerStatus: "incomplete", providerTime: P[0]! },
    { ...base, status: "active", providerStatus: "trialing", providerTime: P[1]! },
    { ...base, status: "active", providerStatus: "active", currentPeriodStart: TRIAL.end, currentPeriodEnd: cycledEnd, providerTime: P[2]! },
    { ...base, status: "active", providerStatus: "active", productId: "pdt_y", interval: "year", currentPeriodStart: TRIAL.end, currentPeriodEnd: yearEnd, providerTime: P[3]! },
    { ...base, status: "active", providerStatus: "active", productId: "pdt_y", interval: "year", currentPeriodStart: TRIAL.end, currentPeriodEnd: yearEnd, cancelAtPeriodEnd: true, providerTime: P[4]! },
    { ...base, status: "cancelled", providerStatus: "canceled", productId: "pdt_y", interval: "year", currentPeriodStart: TRIAL.end, currentPeriodEnd: P[5]!, endedAt: P[5]!, providerTime: P[5]! },
  ];

  /** Deterministic PRNG (mulberry32) so a failure names a reproducible permutation. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function permutations(count: number): number[][] {
    const random = rng(0x5eed);
    return Array.from({ length: count }, () => {
      const p = life.map((_, i) => i);
      for (let i = p.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [p[i], p[j]] = [p[j]!, p[i]!];
      }
      return p;
    });
  }
  const freshRow = () => userRow({ billingCustomerId: null });

  async function inOrder(): Promise<SnapshotUser> {
    const store = new FakeStore([freshRow()]);
    for (const s of life) await apply(store, s);
    return store.row;
  }

  it("the in-order result is the revoked state, with the trial recorded and the customer linked", async () => {
    const r = await inOrder();
    assert.deepEqual(
      [r.subscriptionStatus, r.plan, r.subscriptionProductId, r.planInterval, r.cancelAtPeriodEnd, r.currentPeriodEnd?.getTime(), r.subscriptionSourceAt?.getTime()],
      ["cancelled", null, "pdt_y", "year", false, P[5]!.getTime(), P[5]!.getTime()],
    );
    assert.deepEqual([r.trialStartedAt?.getTime(), r.trialEndsAt?.getTime()], [TRIAL.start.getTime(), TRIAL.end.getTime()]);
    assert.deepEqual([r.billingCustomerId, r.providerSubscriptionStatus, r.scheduledPlanKey], ["cus_1", "canceled", null]);
  });

  it("200 random sequential delivery orders all end at the in-order state", async () => {
    const expected = await inOrder();
    for (const p of permutations(200)) {
      const store = new FakeStore([freshRow()]);
      for (const i of p) {
        const out = await apply(store, life[i]!);
        assert.notEqual(out.status, "error", `order ${p.join(",")}`);
      }
      assert.deepEqual(store.row, expected, `order ${p.join(",")}`);
    }
  });

  it("the same orders delivered concurrently (a retry for any compare-and-set that gave up) end there too", async () => {
    const expected = await inOrder();
    for (const p of permutations(200)) {
      const store = new FakeStore([freshRow()]);
      const results = await Promise.all(p.map((i) => apply(store, life[i]!)));
      // An apply that exhausted its attempts answers 500 and the provider redelivers it.
      for (const [k, out] of results.entries()) if (out.status === "error") await apply(store, life[p[k]!]!);
      assert.deepEqual(store.row, expected, `order ${p.join(",")}`);
    }
  });
});

describe("pickSnapshotUser: lookup order and consistency", () => {
  const known = userRow({ id: 1n, referenceId: "ref_1", billingCustomerId: null });
  const byCustomer = userRow({ id: 2n, referenceId: "ref_2", billingCustomerId: "cus_1" });

  it("prefers the known user id, then our reference, then the stored customer id", () => {
    assert.equal(pickSnapshotUser([known], { userId: 1n, customerId: "cus_9" })?.id, 1n);
    assert.equal(pickSnapshotUser([known], { customerRef: "ref_1", customerId: "cus_9" })?.id, 1n);
    assert.equal(pickSnapshotUser([byCustomer, known], { customerId: "cus_1" })?.id, 2n);
    // A crossed pair (the id or reference names member 1, the customer is already member 2's) belongs to neither.
    assert.equal(pickSnapshotUser([byCustomer, known], { userId: 1n, customerId: "cus_1" }), null);
    assert.equal(pickSnapshotUser([byCustomer, known], { customerRef: "ref_1", customerId: "cus_1" }), null);
    assert.equal(pickSnapshotUser([], { userId: 1n, customerRef: "ref_1", customerId: "cus_1" }), null);
  });

  it("a pick inconsistent with the object's reference or customer id is no pick", () => {
    assert.equal(pickSnapshotUser([known], { userId: 1n, customerRef: "ref_other" }), null);
    const linked = userRow({ id: 1n, referenceId: "ref_1", billingCustomerId: "cus_other" });
    assert.equal(pickSnapshotUser([linked], { customerRef: "ref_1", customerId: "cus_1" }), null);
    assert.equal(pickSnapshotUser([linked], { userId: 1n, customerId: "cus_1" }), null);
    // A row without a stored customer id is consistent with any customer id (the first link).
    assert.equal(pickSnapshotUser([known], { customerRef: "ref_1", customerId: "cus_new" })?.id, 1n);
  });
});

describe("createPrismaSnapshotStore", () => {
  function fakeDb() {
    const calls: { findMany: unknown[]; updateMany: unknown[] } = { findMany: [], updateMany: [] };
    const db = {
      user: {
        findMany: async (args: unknown) => (calls.findMany.push(args), []),
        updateMany: async (args: unknown) => (calls.updateMany.push(args), { count: 1 }),
      },
    };
    return { calls, store: createPrismaSnapshotStore(db as unknown as Parameters<typeof createPrismaSnapshotStore>[0]) };
  }

  it("one statement over the user id, our reference and the customer id: never the email", async () => {
    const { calls, store } = fakeDb();
    await store.findCandidates({ userId: 1n, customerRef: "ref_1", customerId: "cus_1" });
    assert.deepEqual(calls.findMany, [
      { where: { OR: [{ id: 1n }, { referenceId: "ref_1" }, { billingCustomerId: "cus_1" }] }, select: SNAPSHOT_USER_SELECT, take: 3 },
    ]);
    assert.equal(JSON.stringify(calls.findMany, (_k, v) => (typeof v === "bigint" ? String(v) : v)).includes("email"), false);
  });

  it("no key, no statement", async () => {
    const { calls, store } = fakeDb();
    assert.deepEqual(await store.findCandidates({}), []);
    assert.deepEqual(await store.findCandidates({ customerRef: "", customerId: "" }), []);
    assert.equal(calls.findMany.length, 0);
  });

  it("the compare-and-set is an updateMany on id and the expected subscriptionSourceAt", async () => {
    const { calls, store } = fakeDb();
    const data: SnapshotWrite & { subscriptionUpdatedAt: Date } = {
      plan: "player",
      planInterval: "month",
      subscriptionId: "sub_1",
      subscriptionStatus: "active",
      subscriptionProductId: "pdt_m",
      currentPeriodEnd: PERIOD_END,
      cancelAtPeriodEnd: false,
      subscriptionUpdatedAt: NOW,
    };
    assert.equal(await store.compareAndSet(1n, T1, data), 1);
    assert.equal(await store.compareAndSet(1n, null, data), 1);
    assert.deepEqual(calls.updateMany, [
      { where: { id: 1n, subscriptionSourceAt: T1 }, data },
      { where: { id: 1n, subscriptionSourceAt: null }, data },
    ]);
  });
});

describe("changesAnything", () => {
  it("compares dates by time and treats undefined as no change", () => {
    const row = { a: new Date(1000), b: null, c: "x" };
    assert.equal(changesAnything(row, { a: new Date(1000), c: "x" }), false);
    assert.equal(changesAnything(row, { a: new Date(2000) }), true);
    assert.equal(changesAnything(row, { b: undefined }), false);
    assert.equal(changesAnything(row, { b: "y" }), true);
  });
});
