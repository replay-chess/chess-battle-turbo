import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { allowedHost, ORG_SETTINGS, orgSettingsPatch, productBody, PRODUCTS, SANDBOX_HOST, WEBHOOK_EVENTS, writeSecretFile } from "./polar-setup";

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

describe("polar-setup --secret-out (security review L7)", () => {
  it("the secret file is mode 0600 even when it already existed with wider permissions, and holds only the one line", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "polar-setup-secret-"));
    try {
      const fresh = path.join(dir, "fresh.env");
      writeSecretFile(fresh, "whsec_canary_fresh");
      assert.equal(statSync(fresh).mode & 0o777, 0o600, "a new file");
      const existing = path.join(dir, "existing.env");
      writeFileSync(existing, "OLD=1\n", { mode: 0o644 });
      chmodSync(existing, 0o644);
      writeSecretFile(existing, "whsec_canary_existing");
      assert.equal(statSync(existing).mode & 0o777, 0o600, "an existing world-readable file is narrowed");
      assert.equal(readFileSync(existing, "utf8"), "POLAR_WEBHOOK_SECRET=whsec_canary_existing\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("polar-setup organization settings (security review L8: the values P6 checks in production)", () => {
  it("exports the expected settings and builds the PATCH from them, keeping the org's other settings", () => {
    assert.deepEqual(ORG_SETTINGS, {
      defaultTaxBehavior: "inclusive",
      subscription: { allow_multiple_subscriptions: false, prevent_trial_abuse: true, proration_behavior: "invoice", benefit_revocation_grace_period: 7 },
      portalSubscription: { update_plan: false, pause: false },
    });
    const patch = orgSettingsPatch({
      subscription_settings: { allow_multiple_subscriptions: true, allow_customer_updates: true },
      customer_portal_settings: { usage: { show: true }, subscription: { update_plan: true, update_seats: true } },
      customer_email_settings: { order_confirmation: false, subscription_cycled: true },
    });
    assert.deepEqual(patch, {
      default_tax_behavior: "inclusive",
      subscription_settings: { allow_multiple_subscriptions: false, allow_customer_updates: true, prevent_trial_abuse: true, proration_behavior: "invoice", benefit_revocation_grace_period: 7 },
      customer_portal_settings: { usage: { show: true }, subscription: { update_plan: false, update_seats: true, pause: false } },
      customer_email_settings: { order_confirmation: true, subscription_cycled: true },
    });
  });
});
