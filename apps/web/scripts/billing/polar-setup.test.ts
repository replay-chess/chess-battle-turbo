import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allowedHost, productBody, PRODUCTS, SANDBOX_HOST, WEBHOOK_EVENTS } from "./polar-setup";

describe("polar-setup safety and catalogue", () => {
  it("allows only the sandbox API host and refuses production", () => {
    assert.equal(allowedHost(undefined), SANDBOX_HOST);
    assert.equal(allowedHost("https://sandbox-api.polar.sh/"), SANDBOX_HOST);
    assert.throws(() => allowedHost("https://api.polar.sh"), /production/);
    assert.throws(() => allowedHost("https://api.polar.sh/v1"), /production/);
    assert.throws(() => allowedHost("https://evil.example"), /only/);
  });

  it("builds the three products at $5/month, $50/year (7-day trials) and $200 one-time, tax-inclusive USD", () => {
    assert.deepEqual([PRODUCTS.monthly.cents, PRODUCTS.yearly.cents, PRODUCTS.lifetime.cents], [500, 5000, 20000]);
    const m = productBody("monthly");
    assert.equal(m.recurring_interval, "month");
    assert.equal(m.trial_interval_count, 7);
    assert.deepEqual(m.prices, [{ amount_type: "fixed", price_amount: 500, price_currency: "usd", tax_behavior: "inclusive" }]);
    const l = productBody("lifetime");
    assert.equal(l.recurring_interval, null);
    assert.equal("trial_interval" in l, false);
    assert.deepEqual(l.metadata, { replaychess_product: "lifetime" });
  });

  it("subscribes the endpoint to every event the pipeline maps", () => {
    for (const e of ["subscription.past_due", "order.paid", "order.refunded", "refund.updated", "dispute.updated", "checkout.updated"]) assert.ok((WEBHOOK_EVENTS as readonly string[]).includes(e), e);
  });
});
