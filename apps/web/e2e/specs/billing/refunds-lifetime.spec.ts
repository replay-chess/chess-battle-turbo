// Billing matrix · refunds, lifetime and disputes (DESIGN "Lifetime", "Refunds and the 15-day money-back guarantee").
// @p10 @local-only @billing
//
//   - a full refund inside 15 days of the first paid charge (support, reason satisfaction_guarantee): the app ends the
//     subscription at the provider now and access ends; the one money-back per person is recorded;
//   - a partial refund outside the 15 days: audit only, access kept, the subscription keeps renewing;
//   - lifetime bought by a paying subscriber: the subscription is cancelled now at the provider and the unused days of
//     its last charge refunded pro rata (the fake receives both calls from the app and sends their events); the card
//     reads lifetime, /pricing says "You have lifetime access", and any further checkout is refused (409);
//   - a full refund of the lifetime order revokes it;
//   - a lost chargeback on a subscription order: the provider ends the subscription itself; access ends.
// The fake's `refund` / `dispute` actions stand for the support script and the provider's dispute handling.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { seedBillingMember } from "../../fixtures/billing-seed";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { BILLING_PRODUCTS, upstream } from "../../mocks/upstream-client";
import { DAY_MS, activation, billingRow, buyThroughHostedPage, expectRow, startCheckout } from "./_lib/billing";

const test = mergeTests(authTest, leaseTest);

async function clearMoneyBack(email: string): Promise<void> {
  await withE2eDb((db) => db.$executeRaw`UPDATE users SET "moneyBackRefundedAt" = NULL WHERE email = ${email}`);
}
test.describe.configure({ mode: "serial" });

async function openMembership(page: Page): Promise<void> {
  await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
}

test.describe("refunds, lifetime, disputes", { tag: ["@p10", "@local-only", "@billing"] }, () => {
  test("a full refund inside 15 days ends access now and records the one money-back", async ({ leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    // The persona reset does not clear the money-back markers (a previous lease of this pool user may hold one).
    await clearMoneyBack(me.email);
    const seeded = await seedBillingMember(me.email, { status: "active", webhook: true, orders: [{ totalCents: 500, createdAt: new Date(Date.now() - 3 * DAY_MS) }] });
    const r = await upstream.billing.action("refund", me.email, { outcome: "full", reason: "satisfaction_guarantee", await: true });
    expect(r.events).toEqual(["refund.created", "refund.updated", "order.refunded", "order.updated"]);
    const row = await expectRow(me.email, (x) => x.subscriptionStatus === "cancelled", "access ends with the full refund");
    expect(row.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    await expect.poll(async () => (await billingRow(me.email)).moneyBackRefundedAt !== null, { timeout: 15_000, message: "the money-back is recorded" }).toBe(true);
    // The app ended the subscription at the provider (a refund alone does not).
    await expect.poll(async () => (await upstream.billing.subscription(seeded.subscriptionId)).status, { timeout: 15_000 }).toBe("canceled");
  });

  test("a partial refund outside 15 days keeps access; the subscription keeps renewing", async ({ leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    // The persona reset does not clear the money-back markers (a previous lease of this pool user may hold one).
    await clearMoneyBack(me.email);
    const seeded = await seedBillingMember(me.email, { status: "active", webhook: true, orders: [{ totalCents: 500, createdAt: new Date(Date.now() - 20 * DAY_MS) }] });
    await upstream.billing.action("refund", me.email, { outcome: "partial", amountCents: 200, await: true });
    const order = await upstream.billing.order(seeded.orderIds[0]!);
    expect(order.status).toBe("partially_refunded");
    expect(order.refunded_amount).toBe(200);
    await upstream.billing.waitForDelivery(me.email, "order.updated");
    const row = await billingRow(me.email);
    expect(row.subscriptionStatus).toBe("active");
    expect(row.moneyBackRefundedAt).toBeNull();
    expect((await upstream.billing.subscription(seeded.subscriptionId)).status).toBe("active");
  });

  test("lifetime bought by a subscriber: subscription cancelled now, unused days refunded pro rata; lifetime card, pricing, no further checkout", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-paid-monthly");
    const seeded = await seedBillingMember(me.email, {
      status: "active",
      webhook: true,
      currentPeriodEnd: new Date(Date.now() + 20 * DAY_MS),
      orders: [{ totalCents: 500, createdAt: new Date(Date.now() - 10 * DAY_MS) }],
    });
    await upstream.billingFor(me.email, { webhookDelayMs: 300 });
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await buyThroughHostedPage(page, "lifetime");
    await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });

    const row = await expectRow(me.email, (x) => x.planInterval === "lifetime", "lifetime granted");
    expect(row.subscriptionProductId).toBe(BILLING_PRODUCTS.lifetime);
    expect(row.currentPeriodEnd).toBeNull();
    // The app's provider calls: DELETE on the subscription, then a refund of the unused part of its last charge.
    await expect.poll(async () => (await upstream.billing.subscription(seeded.subscriptionId)).status, { timeout: 30_000 }).toBe("canceled");
    await expect.poll(async () => (await upstream.billing.state()).refunds.filter((x) => x.orderId === seeded.orderIds[0]).length, { timeout: 30_000 }).toBe(1);
    const refund = (await upstream.billing.state()).refunds.find((x) => x.orderId === seeded.orderIds[0])!;
    // About 20 of 30 days unused: between half and the whole charge, rounded down to the cent, never more.
    expect(refund.amountCents).toBeGreaterThan(250);
    expect(refund.amountCents).toBeLessThan(500);
    const calls = (await upstream.billing.state()).api.filter((a) => a.customerId === seeded.customerId && ((a.method === "DELETE" && a.path.startsWith("/v1/subscriptions/")) || (a.method === "POST" && a.path === "/v1/refunds/")));
    expect(calls.filter((a) => a.method === "POST"), "exactly one pro-rata refund").toHaveLength(1);

    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "lifetime");
    await expect(page.getByTestId("mb-plan-line")).toHaveText("Paid once · yours for life");
    await expect(page.getByTestId("mb-action-cancel")).toHaveCount(0);
    await expect(page.getByTestId("mb-action-switch_plan")).toHaveCount(0);
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("pricing-lifetime-owned").filter({ visible: true }).first()).toHaveText("You have lifetime access", { timeout: 60_000 });
    for (const plan of ["monthly", "lifetime"] as const) {
      const again = await startCheckout(page.request, { plan, source: "pricing" });
      expect(again.status, plan).toBe(409);
      expect(again.code, plan).toBe("already_subscribed");
    }
  });

  test("a full refund of the lifetime order revokes it", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    // A paying subscriber (the persona's row) with the provider objects the lifetime upgrade acts on.
    await seedBillingMember(me.email, { status: "active", webhook: true });
    await upstream.billingFor(me.email, { webhookDelayMs: 300 });
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await buyThroughHostedPage(page, "lifetime");
    await expectRow(me.email, (x) => x.planInterval === "lifetime" && x.subscriptionStatus === "active", "lifetime granted");
    // The newest charged order is the lifetime purchase (the subscription's charge was refunded only in part).
    await expect.poll(async () => (await upstream.billing.state()).refunds.length > 0, { timeout: 30_000 }).toBe(true);
    await upstream.billing.action("refund", me.email, { outcome: "full", await: true });
    const row = await expectRow(me.email, (x) => x.subscriptionStatus === "cancelled", "revoked by the full refund");
    expect(row.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  test("a lost chargeback on the subscription's charge: the provider ends the subscription, access ends", async ({ leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    const seeded = await seedBillingMember(me.email, { status: "active", webhook: true });
    const r = await upstream.billing.action("dispute", me.email, { outcome: "lost", await: true });
    expect(r.events).toEqual(["dispute.created", "dispute.updated", "subscription.updated", "subscription.canceled", "subscription.revoked"]);
    await expectRow(me.email, (x) => x.subscriptionStatus === "cancelled", "access ends with the lost dispute");
    expect((await upstream.billing.subscription(seeded.subscriptionId)).status).toBe("canceled");
  });
});
