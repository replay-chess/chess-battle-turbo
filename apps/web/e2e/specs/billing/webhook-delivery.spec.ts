// Billing matrix · delivery faults and the activation page (DESIGN "Webhook": claim on webhook-id, compare-and-set on
// the provider object's modified_at; "Activation"). @p4 @local-only @billing
//
// The same trial purchase under each of the billing fake's delivery faults ends in the same row:
//   - duplicate: every event twice with the same webhook-id (the second is a duplicate, nothing applied twice);
//   - outOfOrder: two versions of the subscription swapped (the older one arrives last and is stale);
//   - shuffle: the whole flow in a random order;
//   - replay: an old delivery again a moment later (duplicate);
//   - wrongVersion: every delivery refused (400) — the activation still completes through its own read of the checkout.
// Plus the /checkout/activating page itself: polling while the webhooks are held, success, Continue / the countdown;
// and an abandoned checkout (tester F3, 6c9fb11e): never "Card saved", then "Checkout wasn't finished" with the way back.
import { BILLING_PRODUCTS } from "../../mocks/upstream-client";
import { DEVICES, expect, test } from "../onboarding/_lib/p04";
import { activation, billingRow, buyThroughHostedPage, expectRow, startCheckout, webhookEventStatuses } from "./_lib/billing";

test.describe.configure({ mode: "serial" });
test.use(DEVICES["desktop-1440"]);

const FLOW_LENGTH = 6;

for (const fault of ["duplicate", "outOfOrder", "shuffle", "replay"] as const) {
  test(`${fault} deliveries: the final state is the purchase's, applied once`, { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
    test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
    test.setTimeout(180_000);
    const me = await leasePersona("onboarding-plan");
    await upstream.billingFor(me.email, { webhookDelayMs: 300, ...(fault === "replay" ? { replay: 500 } : { [fault]: true }) });
    await buyThroughHostedPage(page, "monthly", "onboarding");
    await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });
    const expected = fault === "duplicate" ? FLOW_LENGTH * 2 : fault === "replay" ? FLOW_LENGTH + 1 : FLOW_LENGTH;
    await expect.poll(async () => (await upstream.billing.deliveries(me.email)).filter((d) => d.status !== null).length, { timeout: 30_000 }).toBe(expected);
    const deliveries = await upstream.billing.deliveries(me.email);
    expect(deliveries.every((d) => d.status === 200), JSON.stringify(deliveries.map((d) => [d.type, d.status]))).toBe(true);

    // The row holds the newest version of the subscription, whatever the order.
    const sub = await upstream.billing.subscriptionOf(me.email);
    const row = await expectRow(me.email, (r) => r.subscriptionSourceAt?.toISOString() === sub.modified_at, "the newest subscription version applied");
    expect(row.subscriptionStatus).toBe("active");
    expect(row.subscriptionProductId).toBe(BILLING_PRODUCTS.monthly);
    expect(row.trialEndsAt).not.toBeNull();

    // One webhook_events row per delivery id; a repeated id is never a second row.
    const ids = [...new Set(deliveries.map((d) => d.webhookId))];
    expect(ids).toHaveLength(FLOW_LENGTH);
    const events = await webhookEventStatuses(ids);
    expect(events).toHaveLength(FLOW_LENGTH);
    // Nothing failed (an older version arriving after a newer one is `stale` or a no-op `applied`, never an error).
    expect(events.map((e) => e.status), "no delivery failed").not.toContain("error");
  });
}

test("wrong webhook version: every delivery refused (400, nothing claimed); the activation completes through its own read", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 200, wrongVersion: true });
  await buyThroughHostedPage(page, "monthly", "onboarding");
  await expect.poll(async () => (await upstream.billing.deliveries(me.email)).filter((d) => d.status !== null).length, { timeout: 30_000 }).toBe(FLOW_LENGTH);
  const deliveries = await upstream.billing.deliveries(me.email);
  expect(deliveries.map((d) => d.status)).toEqual(Array(FLOW_LENGTH).fill(400));
  expect(await webhookEventStatuses(deliveries.map((d) => d.webhookId))).toEqual([]);
  await expect(activation(page)).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  await expectRow(me.email, (r) => r.subscriptionStatus === "active", "applied from the activation's read");
});

test("/checkout/activating: polling while the webhooks are held, success, then Continue to the destination", { tag: ["@p4", "@local-only", "@billing", "@state:V3CheckoutActivating.polling", "@state:V3CheckoutActivating.success"] }, async ({ page, leasePersona, upstream, telemetry }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, { webhookDelayMs: 4_000, pendingUntilWebhook: true });
  await buyThroughHostedPage(page, "monthly", "pricing");
  await expect(page).toHaveURL(/\/checkout\/activating\?/);
  const card = page.getByTestId("activation-card");
  await expect(card).toHaveAttribute("data-state", "polling");
  await expect(card).toHaveAttribute("data-state", "success", { timeout: 60_000 });
  const cont = page.getByTestId("activation-continue").filter({ visible: true }).first();
  const destination = (await cont.getAttribute("href"))!;
  expect(destination, "a member not yet onboarded continues to onboarding").toMatch(/^\/onboarding/);
  // The countdown runs out on its own (no focus inside the card).
  await expect(page).toHaveURL((url) => url.pathname.startsWith("/onboarding"), { timeout: 30_000 });
  await telemetry.expect("checkout_activation_succeeded", { source: "pricing" }, { source: "client", count: 1 });
});

test("tester F3 (6c9fb11e): an abandoned checkout never reads 'Card saved'; it reads 'Checkout wasn't finished' with the way back", { tag: ["@p4", "@local-only", "@billing"] }, async ({ page, leasePersona, upstream }, testInfo) => {
  test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
  test.setTimeout(180_000);
  const me = await leasePersona("onboarding-plan");
  await upstream.billingFor(me.email, {});
  // Account D: a yearly trial checkout opened and left at the card form (the provider's checkout stays `open`).
  const started = await startCheckout(page.request, { plan: "yearly", source: "pricing" });
  expect(started.status, started.code ?? "").toBe(200);
  const { sessionId, checkoutUrl } = started.data!;
  const CARD_CLAIM = /card saved|card was saved|nothing is charged today|confirming/i;

  await page.goto(`/checkout/activating?checkout_id=${sessionId}&source=pricing`, { waitUntil: "domcontentloaded" });
  const card = page.getByTestId("activation-card");
  // The first paint (nothing asked of the provider yet) claims no card.
  await expect(card).toHaveAttribute("data-state", /^(polling|unpaid)$/);
  await expect(card).not.toContainText(CARD_CLAIM);
  // Once the provider is asked (> 6 s after the checkout started): open → "Checkout wasn't finished".
  await expect(card).toHaveAttribute("data-state", "unpaid", { timeout: 30_000 });
  await expect(card).toContainText("Checkout wasn't finished.");
  await expect(card).toContainText("Nothing was charged.");
  await expect(card).not.toContainText(CARD_CLAIM);
  await expect(card.getByTestId("activation-resume")).toHaveAttribute("href", checkoutUrl);
  await expect(card.getByTestId("activation-see-plans")).toHaveAttribute("href", "/pricing");
  await expect(page.getByTestId("plan-summary-aside")).toContainText("Selected plan");
  await expect(page.getByTestId("plan-summary-aside")).not.toContainText(/your trial/i);

  // The onboarding return (the provider's own success URL shape), and no checkout_id at all (the row's pending one).
  for (const path of [`/onboarding/activating?checkout=success&plan=yearly&checkout_id=${sessionId}`, "/onboarding/activating?checkout=success&plan=yearly"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const stage = page.getByTestId("onb-activating");
    await expect(stage, path).not.toContainText(CARD_CLAIM);
    await expect(stage, path).toHaveAttribute("data-state", "unpaid", { timeout: 30_000 });
    await expect(stage, path).toContainText("Checkout wasn't finished.");
    await expect(page.getByTestId("onb-activating-resume"), path).toHaveAttribute("href", checkoutUrl);
    await expect(page.getByTestId("onb-activating-see-plans"), path).toHaveAttribute("href", "/onboarding/plan?plan=yearly");
  }
  expect((await billingRow(me.email)).subscriptionStatus, "nothing was activated").not.toBe("active");
});
