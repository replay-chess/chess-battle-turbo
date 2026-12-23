// A failed card (phase-04 plan §12.4 `onboarding/checkout-failed.spec.ts`; §4.6, §7.5.3, §8.5; DESIGN "Activation"). @p4
// @local-only
//
// 1. The card is declined on the provider's hosted page (the billing fake declines this member): the buyer stays on that
//    page (no return to the app), the session fails a moment later (`checkout.updated`, failed: the app records the
//    failure), and the page's back link returns to Plan with nothing charged.
// 2. Pay went through to the return (the checkout reads `confirmed`, nothing visible yet), then the payment failed
//    (`failCheckout`: `checkout.updated` failed) while Activating polls → failed → Plan with the bad banner; the user
//    row records the failure.
// Project: desktop-1440.
import { DEVICES, clickReady, expect, expectStep, gotoStep, stage, test, tid } from "./_lib/p04";

test.describe.configure({ mode: "serial" });
test.use(DEVICES["desktop-1440"]);

test("a declined card stays on the provider page; the back link returns to Plan, nothing charged", { tag: ["@p4", "@local-only"] }, async ({ page, leasePersona, upstream, p4db }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { decline: true, webhookDelayMs: 500 });
  await gotoStep(page, "plan");
  await clickReady(page, "onb-start-checkout");
  await expect(page.getByTestId("fake-checkout-declined")).toBeVisible({ timeout: 60_000 });
  expect(new URL(page.url()).pathname, "still on the provider's page").toMatch(/\/checkout\//);
  // The failed session reaches the app (checkout.updated, status failed) and is recorded on the member's row.
  const [failed] = await upstream.billing.waitForDelivery(me.email, "checkout.updated");
  expect(failed!.status).toBe(200);
  await expect
    .poll(async () => (await p4db.$queryRaw<{ reason: string | null }[]>`SELECT "lastPaymentFailureReason" AS reason FROM users WHERE email = ${me.email}`)[0]?.reason, { timeout: 15_000 })
    .toBe("checkout_failed");
  const member = await upstream.billing.member(me.email);
  expect(member.customers.flatMap((c) => c.orders), "nothing charged").toEqual([]);
  await page.getByTestId("fake-checkout-back").click();
  await expect(page).toHaveURL(/\/onboarding\/plan(\?|$)/, { timeout: 60_000 });
  await expectStep(page, "plan");
  await expect(stage(page, "plan")).toHaveAttribute("data-state", "default");
});

test("the payment fails after the return while Activating polls → failed → Plan", { tag: ["@p4", "@local-only"] }, async ({ page, leasePersona, upstream, p4db, telemetry }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  // The paid flow's webhooks are held a minute (and the REST reads say `confirmed`): the failure comes first.
  await upstream.billingFor(me.email, { pendingUntilWebhook: true, webhookDelayMs: 60_000 });
  await gotoStep(page, "plan");
  await expectStep(page, "plan");
  await clickReady(page, "onb-start-checkout");
  await expect(page).toHaveURL(/\/onboarding\/activating\?/, { timeout: 60_000 });
  await expect(stage(page, "activating")).toHaveAttribute("data-state", "polling");
  const checkoutId = new URL(page.url()).searchParams.get("checkout_id");
  expect(checkoutId, "the return carries the provider's checkout id").toBeTruthy();
  expect((await upstream.billing.checkout(checkoutId!)).status).toBe("confirmed");
  await upstream.billing.action("failCheckout", me.email, { checkoutId: checkoutId!, await: true });
  await expect(page).toHaveURL(/\/onboarding\/plan\?(.*&)?status=failed/, { timeout: 30_000 });
  await expect(tid(page, "onb-plan-failed")).toBeVisible();
  await expect(tid(page, "onb-plan-failed")).toContainText("Nothing was charged");
  const [row] = await p4db.$queryRaw<{ reason: string | null }[]>`SELECT "lastPaymentFailureReason" AS reason FROM users WHERE email = ${me.email}`;
  expect(row?.reason).toBe("checkout_failed");
  await telemetry.expect("checkout_activation_failed", { source: "onboarding" }, { source: "client" });
});
