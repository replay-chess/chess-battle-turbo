// BIL-4's pure half (phase-10 plan §4.15 "Billing card", §7.3): the card (the most recently used), the invoice rows
// from the provider's orders (descriptions from the product, else the amount; statuses; unfinished orders hidden;
// ≤ 12), the trial's $0 order (or its synthetic row), and the degraded answer on a provider timeout (never cached).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TRIAL_ROW_ID, assembleBillingDetails, cachedOrderOf, fetchBillingDetails, invoiceDescription, type CachedOrder, type DetailsDeps } from "./billing-details";
import type { OrderSnapshot } from "./providers/types";

const order = (over: Partial<CachedOrder>): CachedOrder => ({
  orderId: "ord_1",
  createdAt: "2026-10-12T09:00:00Z",
  status: "paid",
  kind: "subscription_cycle",
  totalCents: 500,
  currency: "USD",
  productId: "pdt_m",
  ...over,
});
const KEYS: Record<string, "monthly" | "yearly" | "lifetime"> = { pdt_m: "monthly", pdt_y: "yearly", pdt_l: "lifetime" };
const keyOf = (id: string | null) => (id ? (KEYS[id] ?? null) : null);

describe("assembleBillingDetails", () => {
  it("the latest-used card; invoices newest first with plan descriptions; pending orders hidden", () => {
    const d = assembleBillingDetails(
      {
        methods: [
          { id: "pm_a", network: "mastercard", last4: "1111", expMonth: "1", expYear: "2027", lastUsedAt: "2026-01-01T00:00:00Z" },
          { id: "pm_b", network: "visa", last4: "4242", expMonth: "08", expYear: "2028", lastUsedAt: "2026-10-12T09:00:00Z" },
        ],
        orders: [
          order({ orderId: "ord_old", createdAt: "2026-09-12T09:00:00Z" }),
          order({ orderId: "ord_new", totalCents: 5000, productId: "pdt_y", kind: "subscription_update" }),
          order({ orderId: "ord_pending", status: "pending", createdAt: "2026-10-13T09:00:00Z" }),
          order({ orderId: "ord_void", status: "void", createdAt: "2026-08-12T09:00:00Z" }),
          order({ orderId: "ord_ref", status: "refunded", createdAt: "2026-07-12T09:00:00Z", totalCents: 20000, productId: "pdt_l", kind: "purchase" }),
          order({ orderId: "ord_part", status: "partially_refunded", createdAt: "2026-07-01T09:00:00Z" }),
          order({ orderId: "ord_trial", totalCents: 0, kind: "subscription_create", createdAt: "2026-06-01T09:00:00Z" }),
        ],
      },
      { pastDue: false, trialStartedAt: null, trialActive: false },
      keyOf,
    );
    assert.deepEqual(d.card, { network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: false });
    assert.deepEqual(
      d.invoices.map((i) => [i.paymentId, i.description, i.status, i.amountCents]),
      [
        ["ord_new", "Coaching · yearly", "paid", 5000],
        ["ord_old", "Coaching · monthly", "paid", 500],
        ["ord_void", "Coaching · monthly", "failed", 500],
        ["ord_ref", "Coaching · lifetime", "refunded", 20000],
        ["ord_part", "Coaching · monthly", "refunded", 500],
        ["ord_trial", "Trial started · card saved", "no_charge", 0],
      ],
    );
    assert.equal(d.degraded, false);
  });

  it("without a catalogue match the amount names the plan", () => {
    assert.equal(invoiceDescription(5000), "Coaching · yearly");
    assert.equal(invoiceDescription(500), "Coaching · monthly");
    assert.equal(invoiceDescription(20000), "Coaching · lifetime");
    assert.equal(invoiceDescription(123), "Coaching");
    assert.equal(invoiceDescription(0), "Trial started · card saved");
  });

  it("a trial with no order yet shows the synthetic 'Trial started · card saved' row; past due marks the card declined", () => {
    const d = assembleBillingDetails({ methods: [], orders: [] }, { pastDue: false, trialStartedAt: new Date("2026-10-14T08:00:00Z"), trialActive: true });
    assert.deepEqual(d.invoices, [
      { paymentId: TRIAL_ROW_ID, date: "2026-10-14T08:00:00.000Z", description: "Trial started · card saved", amountCents: 0, currency: "USD", status: "no_charge", invoiceUrl: null },
    ]);
    const due = assembleBillingDetails(
      { methods: [{ id: "pm", network: "visa", last4: "4242", expMonth: "08", expYear: "2028", lastUsedAt: null }], orders: [] },
      { pastDue: true, trialStartedAt: null, trialActive: false },
    );
    assert.equal(due.card?.declined, true);
  });

  it("the cached order is plain JSON (the data cache serialises it)", () => {
    const snap: OrderSnapshot = {
      orderId: "ord_9",
      customerId: "cus_1",
      customerRef: "ref",
      customerEmail: null,
      productId: "pdt_m",
      subscriptionId: "sub_1",
      kind: "subscription_cycle",
      status: "paid",
      totalCents: 500,
      taxCents: 0,
      netCents: 500,
      refundedCents: 0,
      refundableCents: 500,
      currency: "usd",
      createdAt: new Date("2026-10-12T09:00:00Z"),
      providerTime: null,
      metadata: {},
    };
    const cached = cachedOrderOf(snap);
    assert.deepEqual(JSON.parse(JSON.stringify(cached)), cached);
    assert.equal(cached.createdAt, "2026-10-12T09:00:00.000Z");
  });

  it("a provider failure answers degraded (and reports it); a success goes through the data cache under billing:{customer}", async () => {
    const cached: { key: string[]; tags: string[] }[] = [];
    const degraded: number[] = [];
    const deps = (api: Partial<DetailsDeps["api"]>): DetailsDeps => ({
      api: api as DetailsDeps["api"],
      cache: (fn, keyParts, options) => {
        cached.push({ key: keyParts, tags: options.tags });
        return fn;
      },
      now: () => 1_000,
      onDegraded: (ms) => void degraded.push(ms),
    });
    const snap = { ...cachedOrderOf({ orderId: "ord_1", createdAt: new Date("2026-10-12T09:00:00Z"), status: "paid", kind: "subscription_cycle", totalCents: 500, currency: "USD", productId: null } as OrderSnapshot) };
    const ok = await fetchBillingDetails(
      "cus_1",
      { pastDue: false, trialStartedAt: null, trialActive: false },
      deps({ listPaymentMethods: async () => [], listOrders: async () => [{ ...snap, createdAt: new Date(snap.createdAt) } as unknown as OrderSnapshot] }),
    );
    assert.equal(ok.invoices.length, 1);
    assert.deepEqual(cached[0], { key: ["billing-details", "cus_1"], tags: ["billing:cus_1"] });
    const bad = await fetchBillingDetails(
      "cus_2",
      { pastDue: false, trialStartedAt: null, trialActive: false },
      deps({
        listPaymentMethods: async () => {
          throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
        },
        listOrders: async () => [],
      }),
    );
    assert.deepEqual(bad, { card: null, invoices: [], degraded: true });
    assert.equal(degraded.length, 1);
    const none = await fetchBillingDetails(null, { pastDue: false, trialStartedAt: null, trialActive: false }, deps({}));
    assert.deepEqual(none, { card: null, invoices: [], degraded: false });
  });
});
