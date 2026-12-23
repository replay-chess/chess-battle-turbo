// Billing matrix · a subscription's life after the checkout (DESIGN "Status vocabulary"; the provider's documented
// event sequences and dunning). @p10 @local-only @billing
//
// The member's subscription is put into the billing fake (fixtures/billing-seed.ts, webhooks on) and moved through its
// life by the fake's lifecycle actions (the provider's own events, in its order, signed); the row and the membership
// card follow:
//   - trial end, charge OK (`endPeriod` on a trial): active, the trial over, the period a month on;
//   - trial end, charge refused (`endPeriod {fail}`): past_due with the payment banner;
//   - renewal OK (`renew`): the period moves on, still active;
//   - renewal failed → dunning: past_due (the card's payment issue) → `recover` → active; again → `exhaustDunning` →
//     access ends (cancelled), a member page sends the lapsed member to /pricing?reason=ended;
//   - cancel at the period end (the card's own flow) → `endPeriod` → expired, the card offers Renew.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { seedBillingMember } from "../../fixtures/billing-seed";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { upstream } from "../../mocks/upstream-client";
import { DAY_MS, billingRow, expectRow } from "./_lib/billing";

const test = mergeTests(authTest, leaseTest);
test.describe.configure({ mode: "serial" });

/**
 * Seeds the trialing subscription and lets its trial end arrive: the app records a trial's dates once (trial-rules.ts
 * trialFieldsFromSnapshot), so the row's trial end is moved to the moment the fake ends it, as if the clock had run to
 * it (the persona's trial still has days left).
 */
async function trialEndsNow(email: string): Promise<void> {
  const end = new Date(Date.now() + 2_000);
  await withE2eDb((db) => db.$executeRaw`UPDATE users SET "trialEndsAt" = ${end}, "currentPeriodEnd" = ${end} WHERE email = ${email}`);
  await seedBillingMember(email, { status: "trialing", webhook: true, currentPeriodEnd: end });
  await new Promise((r) => setTimeout(r, Math.max(0, end.getTime() - Date.now()) + 500));
}

async function openMembership(page: Page): Promise<void> {
  await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
}

test.describe("billing lifecycle", { tag: ["@p10", "@local-only", "@billing"] }, () => {
  test("trial end: the first charge goes through → active, the trial over, the period a month on", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-trial");
    await trialEndsNow(me.email);
    const r = await upstream.billing.action("endPeriod", me.email, { await: true });
    expect(r.events).toEqual(["subscription.cycled", "subscription.updated", "order.created", "order.updated", "order.paid"]);
    const row = await expectRow(me.email, (x) => x.providerSubscriptionStatus === "active", "the trial converted");
    expect(row.subscriptionStatus).toBe("active");
    expect(row.currentPeriodEnd!.getTime() - Date.now()).toBeGreaterThan(27 * DAY_MS);
    expect(row.trialEndsAt!.getTime(), "the recorded trial is over").toBeLessThanOrEqual(Date.now());
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "active");
  });

  test("trial end: the first charge is refused → past_due with the payment banner", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-trial");
    await trialEndsNow(me.email);
    await upstream.billing.action("endPeriod", me.email, { fail: true, await: true });
    await expectRow(me.email, (x) => x.subscriptionStatus === "past_due", "past due after the refused first charge");
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "past_due");
    await expect(page.getByTestId("mb-pastdue")).toBeVisible();
  });

  test("renewal OK: the period moves on, still active", async ({ leasePersona }) => {
    test.setTimeout(120_000);
    const me = await leasePersona("p10-paid-monthly");
    await seedBillingMember(me.email, { status: "active", webhook: true });
    const before = await billingRow(me.email);
    await upstream.billing.action("renew", me.email, { await: true });
    const after = await expectRow(me.email, (x) => !!x.currentPeriodEnd && x.currentPeriodEnd.getTime() > Date.now() + 27 * DAY_MS && x.subscriptionSourceAt?.getTime() !== before.subscriptionSourceAt?.getTime(), "renewed");
    expect(after.subscriptionStatus).toBe("active");
    const orders = (await upstream.billing.member(me.email)).customers.flatMap((c) => c.orders);
    expect(orders.some((o) => o.billingReason === "subscription_cycle" && o.status === "paid" && o.totalCents === 500)).toBe(true);
  });

  test("renewal failed → past_due → recovered → failed again → dunning exhausted: access ends, /pricing?reason=ended", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-paid-monthly");
    await seedBillingMember(me.email, { status: "active", webhook: true });
    await upstream.billing.action("failRenewal", me.email, { await: true });
    const pastDue = await expectRow(me.email, (x) => x.subscriptionStatus === "past_due", "past due");
    // Access holds for the grace window only (never a whole free period): DESIGN "Status vocabulary".
    expect(pastDue.currentPeriodEnd!.getTime() - Date.now()).toBeLessThanOrEqual(8 * DAY_MS);
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "past_due");
    await expect(page.getByTestId("mb-pastdue")).toBeVisible();

    await upstream.billing.action("recover", me.email, { await: true });
    await expectRow(me.email, (x) => x.subscriptionStatus === "active", "recovered");
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "active");

    await upstream.billing.action("failRenewal", me.email, { await: true });
    await expectRow(me.email, (x) => x.subscriptionStatus === "past_due", "past due again");
    await upstream.billing.action("exhaustDunning", me.email, { await: true });
    const lapsed = await expectRow(me.email, (x) => x.subscriptionStatus === "cancelled", "access ends when the retries run out");
    expect(lapsed.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    await page.goto("/train");
    await expect(page).toHaveURL(/\/pricing\?reason=ended/, { timeout: 30_000 });
  });

  test("cancel at the period end (the card's flow) → the period ends → expired; the card offers Renew", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-paid-monthly");
    const seeded = await seedBillingMember(me.email, { status: "active", webhook: true });
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await page.getByTestId("mb-action-cancel").click();
    await page.getByTestId("mb-cancel-continue").click();
    await page.getByTestId("mb-reason-too_expensive").click();
    await page.getByTestId("mb-cancel-confirm").click();
    await expect(page.getByTestId("mb-cancel-done")).toBeVisible({ timeout: 30_000 });
    expect((await upstream.billing.subscription(seeded.subscriptionId)).cancel_at_period_end).toBe(true);
    await expectRow(me.email, (x) => x.cancelAtPeriodEnd === true, "the scheduled cancel reached the row");
    // Resume, then cancel again (the fake's own action), then let the period end.
    await page.getByTestId("mb-cancel-back").click();
    await page.getByTestId("mb-action-resume").click();
    await expectRow(me.email, (x) => x.cancelAtPeriodEnd === false, "resumed");
    expect((await upstream.billing.subscription(seeded.subscriptionId)).cancel_at_period_end).toBe(false);
    await upstream.billing.action("cancelAtPeriodEnd", me.email, { await: true });
    await upstream.billing.action("endPeriod", me.email, { await: true });
    await expectRow(me.email, (x) => x.subscriptionStatus === "expired", "ended naturally");
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "expired");
    await expect(page.getByTestId("mb-action-renew")).toContainText("Renew · $5 a month");
  });
});
