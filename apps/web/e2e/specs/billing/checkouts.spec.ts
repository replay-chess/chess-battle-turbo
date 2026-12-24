// Billing matrix · new purchases (DESIGN "Catalogue", "Activation", "Lifetime"). @p4 @local-only @billing
//
// Each row buys through the billing fake's hosted page (it pays at once and 303s to our activation page with only its
// `checkout_id`), then the fake's signed webhooks arrive in the provider's documented order; the activation reaches
// `success` and the member's row holds the product:
//   - new monthly with the 7-day trial: subscription trialing → row active, trial ends in 7 days, a $0 first order;
//   - new yearly with the trial: the yearly product, interval year;
//   - trial already used: no trial on the session (`allow_trial: false`), the first order is $5 now;
//   - lifetime: a one-time $200 order (purchase, pending → paid) → row lifetime (no period end), no trial, no renewal;
//   - from /pricing while onboarding is not finished (tester 6c9fb11e F1/F2): the plan chosen there opens the plan step on
//     that plan (Yearly), and Lifetime reaches its own checkout through the plan step (the step's third option, shown
//     only when arrived with `plan=lifetime`) and returns through /onboarding/activating.
// Personas: `onboarding-plan` (trial available) and `onboarding-trial-used`. Projects: desktop-1440 (and webkit-iphone
// for the monthly row, where the billing specs run).
import { BILLING_PRODUCTS } from "../../mocks/upstream-client";
import { DEVICES, clickReady, expect, expectStep, gotoOk, gotoStep, stage, test, tid, waitHydrated } from "../onboarding/_lib/p04";
import { DAY_MS, activation, billingRow, buyThroughHostedPage, expectRow } from "./_lib/billing";

test.describe.configure({ mode: "serial" });
test.use(DEVICES["desktop-1440"]);

const TRIAL_FLOW = ["customer.created", "order.created", "order.paid", "subscription.active", "checkout.updated", "subscription.created"];

test("new monthly with the 7-day trial: hosted page → activating → success; the documented events, all applied", { tag: ["@p4", "@local-only", "@billing", "@smoke"] }, async ({ page, leasePersona, upstream }) => {
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 500 });
  await gotoStep(page, "plan");
  await expectStep(page, "plan");
  await clickReady(page, "onb-start-checkout");
  await expect(page).toHaveURL(/\/onboarding\/activating\?/, { timeout: 60_000 });
  expect(new URL(page.url()).searchParams.get("checkout_id")).toMatch(/^[0-9a-f-]{36}$/);
  await expect(stage(page, "activating")).toHaveAttribute("data-state", "success", { timeout: 60_000 });

  const row = await expectRow(me.email, (r) => r.subscriptionStatus === "active" && !!r.trialEndsAt, "the trial is on the row");
  expect(row.subscriptionProductId).toBe(BILLING_PRODUCTS.monthly);
  expect(row.planInterval).toBe("month");
  expect(row.providerSubscriptionStatus).toBe("trialing");
  const trialDays = (row.trialEndsAt!.getTime() - Date.now()) / DAY_MS;
  expect(trialDays).toBeGreaterThan(6.9);
  expect(trialDays).toBeLessThanOrEqual(7.01);
  expect(row.billingCustomerId, "the provider customer is linked by our reference").toBeTruthy();

  const sent = await upstream.billing.waitForDelivery(me.email, "order.paid");
  expect(sent).toHaveLength(1);
  const all = await upstream.billing.deliveries(me.email);
  expect(all.map((d) => d.type)).toEqual(TRIAL_FLOW);
  expect(all.every((d) => d.status === 200), JSON.stringify(all.map((d) => [d.type, d.status]))).toBe(true);
  const member = await upstream.billing.member(me.email);
  expect(member.customers[0]!.externalId).toBe(me.ref);
  expect(member.customers[0]!.orders.map((o) => [o.billingReason, o.totalCents])).toEqual([["subscription_create", 0]]);
});

test("new yearly with the trial: the yearly product, interval year", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 500 });
  await buyThroughHostedPage(page, "yearly", "onboarding");
  await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  const row = await expectRow(me.email, (r) => r.subscriptionProductId === BILLING_PRODUCTS.yearly, "the yearly product on the row");
  expect(row.planInterval).toBe("year");
  expect(row.subscriptionStatus).toBe("active");
  expect(row.trialEndsAt).not.toBeNull();
});

test("trial already used: no trial on the session; the first order charges $5 now", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-trial-used");
  await upstream.billingFor(me.email, { webhookDelayMs: 500 });
  const started = await buyThroughHostedPage(page, "monthly", "onboarding");
  expect(started.trial).toBe(false);
  expect(started.priceCents).toBe(500);
  await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  const checkout = (await upstream.billing.state()).checkouts.find((c) => c.id === started.sessionId)!;
  expect(checkout.allowTrial).toBe(false);
  await upstream.billing.waitForDelivery(me.email, "order.paid");
  const orders = (await upstream.billing.member(me.email)).customers.flatMap((c) => c.orders);
  expect(orders.map((o) => [o.billingReason, o.totalCents, o.status])).toEqual([["subscription_create", 500, "paid"]]);
  const row = await expectRow(me.email, (r) => r.subscriptionStatus === "active", "active without a trial");
  expect(row.providerSubscriptionStatus).toBe("active");
});

test("lifetime: a one-time $200 order → the row is lifetime (no period end, no renewal)", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 500 });
  const started = await buyThroughHostedPage(page, "lifetime");
  expect(started.trial).toBe(false);
  expect(started.interval).toBeNull();
  expect(started.priceCents).toBe(20000);
  await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  const sent = await upstream.billing.waitForDelivery(me.email, "order.paid");
  expect(sent).toHaveLength(1);
  expect((await upstream.billing.deliveries(me.email)).map((d) => d.type)).toEqual(["customer.created", "order.created", "order.updated", "order.paid", "checkout.updated"]);
  const row = await expectRow(me.email, (r) => r.planInterval === "lifetime", "lifetime on the row");
  expect(row.subscriptionStatus).toBe("active");
  expect(row.currentPeriodEnd).toBeNull();
  expect(row.cancelAtPeriodEnd).toBe(false);
  expect(row.subscriptionProductId).toBe(BILLING_PRODUCTS.lifetime);
  const member = await upstream.billing.member(me.email);
  expect(member.customers[0]!.subscriptions, "a one-time purchase creates no subscription").toEqual([]);
  // Nothing renews and nothing more can be bought.
  expect((await billingRow(me.email)).trialEndsAt).toBeNull();
});

test("regression: 6c9fb11e F1 (pricing-plan-dropped): Yearly chosen on /pricing is preselected on the plan step", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(120_000);
  await leasePersona("onboarding-plan");
  await gotoOk(page, "/pricing");
  await waitHydrated(page, '[data-testid="plan-toggle"] [role="radio"]');
  await tid(page, "plan-toggle").getByRole("radio", { name: /Yearly/ }).click();
  await expect(tid(page, "pricing-cta")).toHaveAttribute("href", "/onboarding?plan=yearly");
  await clickReady(page, "pricing-cta");
  await expectStep(page, "plan");
  expect(new URL(page.url()).searchParams.get("plan")).toBe("yearly");
  await expect(tid(page, "onb-plan-period").getByRole("radio", { checked: true })).toContainText(/year/i);
  await expect(tid(page, "onb-plan-price")).toContainText("$50");
  // The step does not advertise Lifetime unless it was chosen on /pricing.
  await expect(tid(page, "onb-plan-period").getByRole("radio")).toHaveCount(2);
});

test("regression: 6c9fb11e F2 (lifetime-unreachable): Lifetime from /pricing reaches the lifetime checkout and returns through onboarding", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 500 });
  await gotoOk(page, "/pricing");
  await expect(tid(page, "pricing-lifetime-cta")).toHaveAttribute("href", "/onboarding?plan=lifetime", { timeout: 60_000 });
  await clickReady(page, "pricing-lifetime-cta");
  await expectStep(page, "plan");
  expect(new URL(page.url()).searchParams.get("plan")).toBe("lifetime");
  await expect(tid(page, "onb-plan-period").getByRole("radio", { checked: true })).toHaveText("Lifetime");
  await expect(stage(page, "plan").getByRole("heading", { level: 1 })).toHaveText("Get lifetime access.");
  await expect(tid(page, "onb-plan-price")).toContainText("$200");
  await expect(tid(page, "trial-terms-line")).toHaveText("Billed $200 once today. No renewals.");
  await expect(tid(page, "onb-start-checkout")).toContainText("Get lifetime · $200");
  await clickReady(page, "onb-start-checkout");
  await expect(page).toHaveURL(/\/onboarding\/activating\?/, { timeout: 60_000 });
  const back = new URL(page.url());
  expect(back.searchParams.get("plan")).toBe("lifetime");
  expect(back.searchParams.get("checkout_id")).toMatch(/^[0-9a-f-]{36}$/);
  await expect(stage(page, "activating")).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  const row = await expectRow(me.email, (r) => r.planInterval === "lifetime", "lifetime on the row");
  expect(row.subscriptionProductId).toBe(BILLING_PRODUCTS.lifetime);
  expect(row.trialEndsAt, "lifetime never has a trial").toBeNull();
  const member = await upstream.billing.member(me.email);
  expect(member.customers[0]!.orders.map((o) => [o.billingReason, o.totalCents])).toEqual([["purchase", 20000]]);
});
