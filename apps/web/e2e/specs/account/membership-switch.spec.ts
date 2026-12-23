// Settings › Membership: the plan switch and the trial's cancel path on real rows (phase-10 plan §12.5
// `membership-provider` and `membership-past-due`, owner test script §1.2 rows 10-11; §4.15-4.17, §8.3, §8.17, §10.1).
// The provider is the billing fake (build plan §4: the only provider in stage A; the provider-hosted half against the
// provider's sandbox is stage B); members are pool users leased to the p10 billing personas (local Postgres rows
// written by the persona writers), never a shared letter.
//   - trial: the provider's trialing webhook makes the producer write TRIAL_ENDING at trialEndsAt − 48 h → DAY n OF 7 →
//     Switch to yearly (trial copy, nothing to pay now; its webhook is answered) → Cancel trial (trial offer → reason → done) → trial_cancelled →
//     Keep my trial → trial; `membership_action_clicked` for each action with the state it was clicked in;
//   - paid monthly: Switch to yearly → the prorated estimate (less than the yearly price; the provider has no exact
//     preview, DESIGN "Plan switch") → confirm (charged now: invoice proration) →
//     active_yearly → Switch to monthly (at the period end) → switching → Keep yearly → active_yearly;
//   - past due through the simulate hook (DEV-1) → banner → Update payment → the provider's portal (cards live there)
//     → its back link → exactly one POST /api/billing/refresh.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { seedBillingMember } from "../../fixtures/billing-seed";
import { sendBillingWebhook } from "../../fixtures/billing-webhook";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { TOKEN_HEADER } from "../../fixtures/time";
import { BILLING_PRODUCTS, upstream } from "../../mocks/upstream-client";
import { BILLING_PROVIDER_INFO } from "../../../lib/billing/providers/info";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest, telemetryTest);
test.describe.configure({ mode: "serial" });

type Row = {
  id: bigint;
  billingCustomerId: string | null;
  subscriptionProductId: string | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
};

const rowOf = (email: string) =>
  withE2eDb(async (db) =>
    (await db.$queryRaw<Row[]>`SELECT id, "billingCustomerId", "subscriptionProductId", "currentPeriodEnd", "trialEndsAt" FROM users WHERE email = ${email}`)[0]!,
  );

/**
 * The persona's subscription in the billing fake (fixtures/billing-seed.ts; the web reaches it through its provider
 * seam). A trial is billed at `trialEndsAt`; a paid member at `currentPeriodEnd`, so a switch has unused time to
 * prorate. The fake delivers its webhooks for this member (the trial reminder's producer reads them).
 */
async function seedProvider(email: string, opts: { trial?: boolean; productId?: string } = {}): Promise<Row> {
  const r = await rowOf(email);
  if (opts.productId) await withE2eDb((db) => db.$executeRaw`UPDATE users SET "subscriptionProductId" = ${opts.productId} WHERE id = ${r.id}`);
  const seeded = await seedBillingMember(email, { status: opts.trial ? "trialing" : "active", webhook: true });
  return { ...r, billingCustomerId: seeded.customerId };
}

/**
 * Empties the member's `billing-action` window (10 a minute per user): the tests of this file lease the same pool user
 * one after the other within the minute, as _account.ts resetAccountWindows does for `account-danger`.
 */
async function resetBillingWindow(email: string): Promise<void> {
  await withE2eDb(async (db) => {
    const rows = await db.$queryRaw<{ clerk: string | null }[]>`SELECT "googleId" AS clerk FROM users WHERE lower(email) = lower(${email})`;
    const clerk = rows[0]?.clerk;
    if (!clerk) return;
    const keys = [`rl:billing-action:c:${clerk}`];
    await db.$executeRaw`DELETE FROM rate_limit_windows WHERE key = ANY(${keys})`;
    await db.$executeRaw`DELETE FROM rate_limit_buckets WHERE key = ANY(${keys})`;
  });
}

async function openMembership(page: Page): Promise<void> {
  await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
  // Hydrated (PrefsRoot marks it): an action clicked before that would be a click on server HTML.
  await expect(page.locator("html")).toHaveAttribute("data-prefs-ready", "", { timeout: 30_000 });
}

const planState = (page: Page) => page.getByTestId("mb-plan");

test.describe("membership: switch, trial cancel, past due", { tag: [P10, "@local-only"] }, () => {
  test(
    "trial: Switch to yearly (nothing to pay) → TRIAL_ENDING at trialEndsAt − 48 h → Cancel trial → trial_cancelled → Keep my trial",
    { tag: ["@state:V4MembershipTrial.trial", "@state:V4PlanSwitch.trial", "@state:V4CancelSub.trial_offer", "@state:V4CancelSub.trial_done", "@state:V4Membership.trial_cancelled"] },
    async ({ page, leasePersona, telemetry }) => {
      test.setTimeout(240_000);
      const me = await leasePersona("p10-trial");
      await resetBillingWindow(me.email);
      const r = await seedProvider(me.email, { trial: true });
      // The provider's webhook for the trialing subscription schedules the trial-ending email (§8.17). A real member
      // gets it from the checkout's subscription.created; the persona row never had one, so the provider's own trialing
      // object is delivered once here (signed, newer than the persona's row).
      const delivered = await sendBillingWebhook(page.request, "subscription.updated", await upstream.billing.subscriptionOf(me.email));
      expect(delivered.status, delivered.body).toBe(200);
      const trialEndsAt = (await rowOf(me.email)).trialEndsAt!;
      await expect
        .poll(async () => withE2eDb(async (db) => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE "userId" = ${r.id} AND kind = 'TRIAL_ENDING'`)[0]!.n), { timeout: 30_000 })
        .toBe(1);
      const ending = await withE2eDb(async (db) => (await db.$queryRaw<{ runAt: Date; emailStatus: string }[]>`SELECT "runAt", "emailStatus"::text AS "emailStatus" FROM notifications WHERE "userId" = ${r.id} AND kind = 'TRIAL_ENDING'`)[0]!);
      expect(trialEndsAt.getTime() - ending.runAt.getTime()).toBe(48 * 3_600_000);
      expect(ending.emailStatus, "planned, not sent: its runAt is two days before the trial ends").toBe("PENDING");
      await signIn(page, me.email, "", { landing: "/settings/membership" });
      await openMembership(page);
      await expect(planState(page)).toHaveAttribute("data-state", "trial");
      await expect(page.getByText(/^DAY [1-7] OF 7/)).toBeVisible();

      await page.getByTestId("mb-action-switch_plan").click();
      await telemetry.expect("membership_action_clicked", { action: "switch_plan", state: "trial" }, { source: "client", count: 1 });
      await expect(page.getByTestId("mb-switch-dialog")).toBeVisible();
      await expect(page.locator(".mb-dlg")).toHaveAttribute("data-state", "trial", { timeout: 30_000 });
      const [changed] = await Promise.all([
        page.waitForResponse((res) => new URL(res.url()).pathname === "/api/subscription/change-plan" && res.request().method() === "POST"),
        page.getByTestId("mb-switch-confirm").click(),
      ]);
      expect(changed.status(), await changed.text()).toBeLessThan(300);
      await expect(page.getByTestId("mb-switch-done")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("mb-switch-close").click();

      // The switch's own webhook arrives and is answered (the action already applied the provider's fresh state, so it
      // changes nothing: lib/billing/membership-actions.server.ts refreshAfterWrite).
      const [updated] = await upstream.billing.waitForDelivery(me.email, "subscription.updated", { ok: false });
      expect(updated!.status, "the app took the subscription.updated").toBe(200);

      await openMembership(page);
      await page.getByTestId("mb-action-cancel").click();
      await telemetry.expect("membership_action_clicked", { action: "cancel", state: "trial" }, { source: "client", count: 1 });
      await expect(page.getByTestId("mb-cancel-dialog")).toBeVisible();
      await page.getByTestId("mb-cancel-continue").click();
      await expect(page).toHaveURL(/step=reason/);
      await page.getByTestId("mb-reason-too_expensive").click();
      await page.getByTestId("mb-cancel-confirm").click();
      await expect(page.getByTestId("mb-cancel-done")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("mb-cancel-back").click();
      await expect(planState(page)).toHaveAttribute("data-state", "trial_cancelled", { timeout: 30_000 });
      await page.getByTestId("mb-action-resume").click();
      await telemetry.expect("membership_action_clicked", { action: "resume", state: "trial_cancelled" }, { source: "client", count: 1 });
      await expect(planState(page)).toHaveAttribute("data-state", "trial", { timeout: 30_000 });
      await expect(page.locator("main")).not.toContainText(new RegExp(BILLING_PROVIDER_INFO.displayName, "i"));
    },
  );

  test(
    "paid monthly: the prorated preview → active_yearly; regression: switch-downgrade-done-step (Switch to monthly → done → switching → Keep yearly)",
    { tag: ["@state:V4Membership.active", "@state:V4PlanSwitch.preview_unavailable", "@state:V4PlanSwitch.done", "@state:V4PlanSwitch.downgrade", "@state:V4Membership.switching"] },
    async ({ page, leasePersona, telemetry }) => {
      test.setTimeout(240_000);
      const me = await leasePersona("p10-paid-monthly");
      const monthly = BILLING_PRODUCTS.monthly;
      await resetBillingWindow(me.email);
      await seedProvider(me.email, { productId: monthly });
      await signIn(page, me.email, "", { landing: "/settings/membership" });
      await openMembership(page);
      await expect(planState(page)).toHaveAttribute("data-state", "active");

      const [preview] = await Promise.all([
        page.waitForResponse((res) => new URL(res.url()).pathname === "/api/subscription/change-plan/preview" && res.request().method() === "POST"),
        page.getByTestId("mb-action-switch_plan").click(),
      ]);
      expect(preview.status(), await preview.text()).toBe(200);
      await telemetry.expect("membership_action_clicked", { action: "switch_plan", state: "active" }, { source: "client", count: 1 });
      // The provider has no exact proration preview: the dialog shows the local estimate (DESIGN "Plan switch").
      await expect(page.locator(".mb-dlg")).toHaveAttribute("data-state", "preview_unavailable", { timeout: 30_000 });
      const amount = (await page.getByTestId("mb-switch-estimate").textContent())!.trim();
      expect(amount).toMatch(/^About \$/);
      const cents = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100);
      expect(cents, `prorated (${amount}): more than nothing, less than the full yearly price`).toBeGreaterThan(0);
      expect(cents).toBeLessThan(5000);
      await page.getByTestId("mb-switch-confirm").click();
      await expect(page.getByTestId("mb-switch-done")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("mb-switch-close").click();
      await expect(planState(page)).toHaveAttribute("data-state", "active_yearly", { timeout: 30_000 });
      // The provider charged the prorated difference now (an order with billing reason subscription_update).
      const charged = (await upstream.billing.member(me.email)).customers.flatMap((c) => c.orders).find((o) => o.billingReason === "subscription_update");
      expect(charged?.totalCents ?? 0, "a prorated upgrade charge").toBeGreaterThan(0);
      expect(charged!.totalCents).toBeLessThan(5000);

      // Down to monthly: scheduled for the period end (nothing charged now), then kept yearly.
      await page.getByTestId("mb-action-switch_plan").click();
      await telemetry.expect("membership_action_clicked", { action: "switch_plan", state: "active_yearly" }, { source: "client", count: 1 });
      await expect(page.getByTestId("mb-switch-dialog")).toBeVisible();
      await expect(page.locator(".mb-dlg")).toHaveAttribute("data-state", "downgrade", { timeout: 30_000 });
      await expect(page.getByTestId("mb-switch-confirm")).toBeEnabled();
      await page.getByTestId("mb-switch-confirm").click();
      await expect(page.getByTestId("mb-switch-done")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("mb-switch-close").click();
      await expect(planState(page)).toHaveAttribute("data-state", "switching", { timeout: 30_000 });
      await page.getByTestId("mb-action-keep_yearly").click();
      await telemetry.expect("membership_action_clicked", { action: "keep_yearly", state: "switching" }, { source: "client", count: 1 });
      await expect(planState(page)).toHaveAttribute("data-state", "active_yearly", { timeout: 30_000 });
    },
  );

  test(
    "past due through the simulate hook → banner → Update payment → back → exactly one refresh",
    { tag: ["@state:V4MembershipPastDue.past_due"] },
    async ({ page, leasePersona, telemetry }) => {
      test.setTimeout(180_000);
      const me = await leasePersona("p10-paid-monthly");
      await resetBillingWindow(me.email);
      await seedProvider(me.email);
      await signIn(page, me.email, "", { landing: "/settings/membership" });
      const sim = await page.request.post("/api/dev/billing/simulate?state=past_due", { headers: { [TOKEN_HEADER]: process.env.E2E_TEST_TOKEN! } });
      expect(sim.status(), await sim.text()).toBe(200);
      expect(((await sim.json()) as { data: { membership: { state: string } } }).data.membership.state).toBe("past_due");
      await openMembership(page);
      await expect(planState(page)).toHaveAttribute("data-state", "past_due");
      await expect(page.getByTestId("mb-pastdue")).toBeVisible();
      const refreshes: string[] = [];
      page.on("request", (q) => {
        if (new URL(q.url()).pathname === "/api/billing/refresh" && q.method() === "POST") refreshes.push(q.url());
      });
      // Cards live in the provider's portal (capabilities.paymentMethodUpdate "portal"): it opens here or in a new tab, and
      // its back link (the session's return URL) brings the member back.
      const popup = page.context().waitForEvent("page", { timeout: 15_000 }).catch(() => null);
      await page.getByTestId("mb-action-update_payment").click();
      await telemetry.expect("membership_action_clicked", { action: "update_payment", state: "past_due" }, { source: "client", count: 1 });
      const portal = (await Promise.race([popup, page.waitForURL(/\/portal\//, { timeout: 15_000 }).then(() => page).catch(() => null)])) ?? page;
      await expect(portal).toHaveURL(/\/portal\//, { timeout: 30_000 });
      await portal.getByTestId("fake-portal-back").click();
      if (portal !== page) {
        await portal.close();
        await page.reload();
      }
      await page.waitForURL(/\/settings\/membership/, { timeout: 60_000 });
      await expect(planState(page)).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => refreshes.length, { timeout: 30_000 }).toBe(1);
      await page.waitForTimeout(3_000);
      expect(refreshes, "one refresh after the provider's page, not a loop").toHaveLength(1);
    },
  );
});
