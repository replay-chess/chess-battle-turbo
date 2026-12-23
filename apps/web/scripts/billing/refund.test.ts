import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { OrderSnapshot } from "../../lib/billing/providers/types";
import { guaranteeEligibility } from "./refund";

const DAY = 86_400_000;
const NOW = new Date("2026-12-23T00:00:00Z");
const order = (over: Partial<OrderSnapshot>): OrderSnapshot => ({
  orderId: "o1", customerId: "c", customerRef: "r", customerEmail: null, productId: "p", subscriptionId: "s", kind: "subscription_create",
  status: "paid", totalCents: 500, taxCents: 0, netCents: 500, refundedCents: 0, refundableCents: 500, currency: "usd",
  createdAt: new Date(NOW.getTime() - 3 * DAY), providerTime: null, metadata: {}, ...over,
});

describe("15-day guarantee eligibility", () => {
  it("refunds the first paid charge in full inside 15 days", () => {
    const d = guaranteeEligibility([order({ orderId: "trial", totalCents: 0, createdAt: new Date(NOW.getTime() - 10 * DAY) }), order({})], false, NOW);
    assert.deepEqual(d.ok && [d.order.orderId, d.amountCents], ["o1", 500]);
  });
  it("refuses outside 15 days, once used, already refunded, or without a paid charge", () => {
    assert.deepEqual(guaranteeEligibility([order({ createdAt: new Date(NOW.getTime() - 16 * DAY) })], false, NOW), { ok: false, reason: "outside_window" });
    assert.deepEqual(guaranteeEligibility([order({})], true, NOW), { ok: false, reason: "money_back_used" });
    assert.deepEqual(guaranteeEligibility([order({ status: "refunded", refundableCents: 0 })], false, NOW), { ok: false, reason: "already_refunded" });
    assert.deepEqual(guaranteeEligibility([order({ totalCents: 0 })], false, NOW), { ok: false, reason: "no_paid_charge" });
  });
  it("counts from the FIRST paid charge, not a later one", () => {
    const d = guaranteeEligibility([order({ orderId: "old", createdAt: new Date(NOW.getTime() - 40 * DAY) }), order({ orderId: "new" })], false, NOW);
    assert.deepEqual(d, { ok: false, reason: "outside_window" });
  });
});
