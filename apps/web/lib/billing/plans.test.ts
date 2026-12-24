import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BILLING_PLANS,
  DEFAULT_PLAN,
  LIFETIME_PRODUCT,
  PLAN_KEYS,
  PRODUCT_KEYS,
  describePlanPrice,
  formatPrice,
  isPlanKey,
  isProductKey,
  monthlyEquivalentCents,
  priceCentsOf,
  resolvePlanFromProductId,
  yearlySavings,
} from "./plans";

describe("billing catalog", () => {
  it("prices Coaching at $5 monthly, $50 yearly and $200 once for lifetime", () => {
    assert.equal(BILLING_PLANS.monthly.priceCents, 500);
    assert.equal(BILLING_PLANS.yearly.priceCents, 5000);
    assert.equal(LIFETIME_PRODUCT.priceCents, 20000);
    assert.equal(formatPrice(BILLING_PLANS.monthly.priceCents), "$5");
    assert.equal(formatPrice(BILLING_PLANS.yearly.priceCents), "$50");
    assert.equal(formatPrice(LIFETIME_PRODUCT.priceCents), "$200");
    assert.equal(formatPrice(417), "$4.17");
    assert.deepEqual(
      PRODUCT_KEYS.map((k) => priceCentsOf(k)),
      [500, 5000, 20000],
    );
  });

  it("computes yearly savings against twelve monthly payments (Save 17%)", () => {
    const savings = yearlySavings();
    assert.equal(savings.amountCents, 1000);
    assert.equal(savings.percent, 17);
    assert.equal(monthlyEquivalentCents(BILLING_PLANS.yearly), 417);
    assert.equal(monthlyEquivalentCents(BILLING_PLANS.monthly), 500);
  });

  it("recognizes plan keys (subscriptions) and product keys (everything sold) sent from the client", () => {
    assert.deepEqual([...PLAN_KEYS], ["monthly", "yearly"]);
    assert.deepEqual([...PRODUCT_KEYS], ["monthly", "yearly", "lifetime"]);
    assert.equal(isPlanKey("monthly"), true);
    assert.equal(isPlanKey("yearly"), true);
    assert.equal(isPlanKey("lifetime"), false, "lifetime is not a subscription plan (no switch, no toggle)");
    assert.equal(isPlanKey("player"), false);
    assert.equal(isPlanKey(undefined), false);
    assert.equal(isProductKey("lifetime"), true);
    assert.equal(isProductKey("monthly"), true);
    assert.equal(isProductKey("legacy"), false);
    assert.equal(isProductKey(42), false);
    assert.equal(DEFAULT_PLAN, "monthly");
  });
});

describe("resolvePlanFromProductId", () => {
  const catalog = {
    monthly: "pdt_monthly",
    yearly: "pdt_yearly",
    lifetime: "pdt_lifetime",
  };

  it("maps the monthly and yearly products", () => {
    const monthly = resolvePlanFromProductId("pdt_monthly", catalog);
    assert.deepEqual(monthly, {
      plan: "player",
      planKey: "monthly",
      interval: "month",
      priceCents: 500,
      lifetime: false,
    });
    assert.equal(describePlanPrice({ interval: monthly!.interval, priceCents: monthly!.priceCents! }), "$5/mo");
    const yearly = resolvePlanFromProductId("pdt_yearly", catalog);
    assert.equal(yearly?.planKey, "yearly");
    assert.equal(yearly?.interval, "year");
    assert.equal(yearly?.lifetime, false);
    assert.equal(describePlanPrice({ interval: yearly!.interval, priceCents: yearly!.priceCents! }), "$50/yr");
  });

  it("maps the lifetime product: no renewal interval, paid once", () => {
    const lifetime = resolvePlanFromProductId("pdt_lifetime", catalog);
    assert.deepEqual(lifetime, {
      plan: "player",
      planKey: "lifetime",
      interval: null,
      priceCents: 20000,
      lifetime: true,
    });
    assert.equal(describePlanPrice({ interval: lifetime!.interval, priceCents: lifetime!.priceCents! }), "$200 once");
  });

  it("returns null for unknown or missing products", () => {
    assert.equal(resolvePlanFromProductId("pdt_other", catalog), null);
    assert.equal(resolvePlanFromProductId(null, catalog), null);
    assert.equal(resolvePlanFromProductId(undefined, catalog), null);
    assert.equal(resolvePlanFromProductId("", catalog), null);
    assert.equal(resolvePlanFromProductId("pdt_monthly", {}), null);
    assert.equal(resolvePlanFromProductId("pdt_lifetime", { monthly: "pdt_monthly" }), null);
  });

  it("an unset catalogue entry never matches (null ids are not wildcards)", () => {
    const partial = { monthly: null, yearly: null, lifetime: null };
    assert.equal(resolvePlanFromProductId("pdt_monthly", partial), null);
  });
});
