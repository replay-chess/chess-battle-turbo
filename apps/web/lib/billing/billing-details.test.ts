// BIL-4's pure half (phase-10 plan §4.15 "Billing card", §7.3): the card (the most recently used), the invoice rows
// (descriptions from the amount, statuses, unfinished charges hidden, ≤ 12), the trial's synthetic row, and the
// degraded answer on a provider timeout (never cached).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TRIAL_ROW_ID, assembleBillingDetails, fetchBillingDetails, invoiceDescription, type DetailsDeps } from "./billing-details";
import type { BillingProviderApi, ProviderPayment } from "./dodo-api";

const pay = (over: Partial<ProviderPayment>): ProviderPayment => ({
  paymentId: "pay_1",
  createdAt: "2026-10-12T09:00:00Z",
  status: "succeeded",
  totalAmount: 499,
  currency: "USD",
  subscriptionId: "sub_1",
  productId: null,
  refunded: false,
  paymentMethodId: null,
  ...over,
});

describe("assembleBillingDetails", () => {
  it("the latest-used card; invoices newest first with plan descriptions; unfinished charges hidden", () => {
    const d = assembleBillingDetails(
      {
        methods: [
          { id: "pm_a", network: "mastercard", last4: "1111", expMonth: "1", expYear: "2027", lastUsedAt: "2026-01-01T00:00:00Z" },
          { id: "pm_b", network: "visa", last4: "4242", expMonth: "08", expYear: "2028", lastUsedAt: "2026-10-12T09:00:00Z" },
        ],
        payments: [
          pay({ paymentId: "pay_old", createdAt: "2026-09-12T09:00:00Z" }),
          pay({ paymentId: "pay_new", totalAmount: 5000 }),
          pay({ paymentId: "pay_proc", status: "processing", createdAt: "2026-10-13T09:00:00Z" }),
          pay({ paymentId: "pay_fail", status: "failed", createdAt: "2026-08-12T09:00:00Z" }),
          pay({ paymentId: "pay_ref", refunded: true, createdAt: "2026-07-12T09:00:00Z", totalAmount: 800 }),
        ],
      },
      { pastDue: false, trialStartedAt: null, trialActive: false },
    );
    assert.deepEqual(d.card, { network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: false });
    assert.deepEqual(
      d.invoices.map((i) => [i.paymentId, i.description, i.status]),
      [
        ["pay_new", "Coaching · yearly", "paid"],
        ["pay_old", "Coaching · monthly", "paid"],
        ["pay_fail", "Coaching · monthly", "failed"],
        ["pay_ref", "Original plan", "refunded"],
      ],
    );
    assert.equal(d.degraded, false);
  });

  it("a trial with no payment yet shows the synthetic 'Trial started · card saved' row; past due marks the card declined", () => {
    const d = assembleBillingDetails({ methods: [], payments: [] }, { pastDue: false, trialStartedAt: new Date("2026-10-14T08:00:00Z"), trialActive: true });
    assert.deepEqual(d.invoices, [
      { paymentId: TRIAL_ROW_ID, date: "2026-10-14T08:00:00.000Z", description: "Trial started · card saved", amountCents: 0, currency: "USD", status: "no_charge", invoiceUrl: null },
    ]);
    const due = assembleBillingDetails(
      { methods: [{ id: "pm", network: "visa", last4: "4242", expMonth: "08", expYear: "2028", lastUsedAt: null }], payments: [] },
      { pastDue: true, trialStartedAt: null, trialActive: false },
    );
    assert.equal(due.card?.declined, true);
    assert.equal(invoiceDescription(0), "Trial started · card saved");
  });

  it("a provider failure answers degraded (and reports it); a success goes through the data cache under billing:{customer}", async () => {
    const cached: { key: string[]; tags: string[] }[] = [];
    const degraded: number[] = [];
    const deps = (api: Partial<BillingProviderApi>): DetailsDeps => ({
      api: api as BillingProviderApi,
      cache: (fn, keyParts, options) => {
        cached.push({ key: keyParts, tags: options.tags });
        return fn;
      },
      now: () => 1_000,
      onDegraded: (ms) => void degraded.push(ms),
    });
    const ok = await fetchBillingDetails("cus_1", { pastDue: false, trialStartedAt: null, trialActive: false }, deps({ listPaymentMethods: async () => [], listPayments: async () => [pay({})] }));
    assert.equal(ok.invoices.length, 1);
    assert.deepEqual(cached[0], { key: ["billing-details", "cus_1"], tags: ["billing:cus_1"] });
    const bad = await fetchBillingDetails(
      "cus_2",
      { pastDue: false, trialStartedAt: null, trialActive: false },
      deps({
        listPaymentMethods: async () => {
          throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
        },
        listPayments: async () => [],
      }),
    );
    assert.deepEqual(bad, { card: null, invoices: [], degraded: true });
    assert.equal(degraded.length, 1);
    const none = await fetchBillingDetails(null, { pastDue: false, trialStartedAt: null, trialActive: false }, deps({}));
    assert.deepEqual(none, { card: null, invoices: [], degraded: false });
  });
});
