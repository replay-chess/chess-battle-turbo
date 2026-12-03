// Settings › Membership: the plan switch and the trial's cancel path on real rows (phase-10 plan §12.5
// `membership-dodo` and `membership-past-due`, owner test script §1.2 rows 10-11; §4.15-4.17, §8.3, §8.17, §10.1).
// The provider is the upstream mock (`/dodo`, build plan §4: the only provider in stage A; the `@dev-url` half against
// the provider's test mode is stage B); members are pool users leased to the p10 billing personas (local Postgres rows
// written by the persona writers), never a shared letter.
//   - trial: DAY n OF 7 → Switch to yearly (trial copy, nothing to pay now) → the provider's webhook makes the producer
//     write TRIAL_ENDING at trialEndsAt − 48 h → Cancel trial (trial offer → reason → done) → trial_cancelled →
//     Keep my trial → trial; `membership_action_clicked` for each action with the state it was clicked in;
//   - paid monthly: Switch to yearly → the provider's prorated preview (less than the yearly price) → confirm →
//     active_yearly → Switch to monthly (at the period end) → switching → Keep yearly → active_yearly;
//   - past due through the simulate hook (DEV-1) → banner → Update payment → the provider's card page → back with
//     `?payment=updated` → exactly one POST /api/billing/refresh.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { TOKEN_HEADER } from "../../fixtures/time";
import { upstream } from "../../mocks/upstream-client";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest, telemetryTest);
test.describe.configure({ mode: "serial" });

type Row = {
  id: bigint;
  dodoCustomerId: string | null;
  subscriptionProductId: string | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
};

const rowOf = (email: string) =>
  withE2eDb(async (db) =>
    (await db.$queryRaw<Row[]>`SELECT id, "dodoCustomerId", "subscriptionProductId", "currentPeriodEnd", "trialEndsAt" FROM users WHERE email = ${email}`)[0]!,
  );

/**
 * The persona's subscription in the upstream mock, as membership-real.spec.ts seeds it (the web reaches it through its
 * provider seam). A trial is billed at `trialEndsAt`; a paid member at `currentPeriodEnd`, so a switch has unused time to
 * prorate. `webhook: true` lets the mock deliver its subscription webhooks to the web (the trial reminder's producer).
 */
async function seedProvider(email: string, opts: { trialDays?: number; productId?: string } = {}): Promise<Row> {
  const r = await rowOf(email);
  if (opts.productId) await withE2eDb((db) => db.$executeRaw`UPDATE users SET "subscriptionProductId" = ${opts.productId} WHERE id = ${r.id}`);
  const customerId = r.dodoCustomerId ?? `cus_e2e_${r.id}`;
  const subscriptionId = `sub_e2e_${r.id}`;
  await withE2eDb((db) => db.$executeRaw`UPDATE users SET "dodoCustomerId" = ${customerId}, "subscriptionId" = ${subscriptionId} WHERE id = ${r.id}`);
  const next = (opts.trialDays ? r.trialEndsAt : r.currentPeriodEnd) ?? new Date(Date.now() + 20 * 86_400_000);
  await upstream.seedSubscription(
    {
      subscription_id: subscriptionId,
      product_id: opts.productId ?? r.subscriptionProductId ?? "e2e-fixture",
      status: "active",
      next_billing_date: next.toISOString(),
      cancel_at_next_billing_date: false,
      created_at: new Date(Date.now() - (opts.trialDays ? 2 : 60) * 86_400_000).toISOString(),
      payment_frequency_interval: "Month",
      trial_period_days: opts.trialDays ?? 0,
      scheduled_change: null,
      customer: { customer_id: customerId, email },
    },
    opts.trialDays ? [] : [{ total_amount: 499, created_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }],
  );
  await upstream.dodoFor(email, { webhook: true });
  return { ...r, dodoCustomerId: customerId };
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
      const r = await seedProvider(me.email, { trialDays: 7 });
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

      // The provider's webhook for the trialing subscription schedules the trial-ending email (§8.17).
      const trialEndsAt = (await rowOf(me.email)).trialEndsAt!;
      await expect
        .poll(async () => withE2eDb(async (db) => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE "userId" = ${r.id} AND kind = 'TRIAL_ENDING'`)[0]!.n), { timeout: 30_000 })
        .toBe(1);
      const ending = await withE2eDb(async (db) => (await db.$queryRaw<{ runAt: Date; emailStatus: string }[]>`SELECT "runAt", "emailStatus"::text AS "emailStatus" FROM notifications WHERE "userId" = ${r.id} AND kind = 'TRIAL_ENDING'`)[0]!);
      expect(trialEndsAt.getTime() - ending.runAt.getTime()).toBe(48 * 3_600_000);
      expect(ending.emailStatus, "planned, not sent: its runAt is two days before the trial ends").toBe("PENDING");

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
      await expect(page.locator("main")).not.toContainText(/dodo/i);
    },
  );

  test(
    "paid monthly: the prorated preview → active_yearly; regression: switch-downgrade-done-step (Switch to monthly → done → switching → Keep yearly)",
    { tag: ["@state:V4Membership.active", "@state:V4PlanSwitch.preview", "@state:V4PlanSwitch.done", "@state:V4PlanSwitch.downgrade", "@state:V4Membership.switching"] },
    async ({ page, leasePersona, telemetry }) => {
      test.setTimeout(240_000);
      const me = await leasePersona("p10-paid-monthly");
      const monthly = process.env.DODO_PRODUCT_ID_MONTHLY;
      expect(monthly, "DODO_PRODUCT_ID_MONTHLY (the catalogue's monthly product) in the e2e env").toBeTruthy();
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
      await expect(page.locator(".mb-dlg")).toHaveAttribute("data-state", "preview", { timeout: 30_000 });
      const amount = (await page.getByTestId("mb-switch-due").textContent())!.trim();
      const cents = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100);
      expect(cents, `prorated (${amount}): more than nothing, less than the full yearly price`).toBeGreaterThan(0);
      expect(cents).toBeLessThan(5000);
      await page.getByTestId("mb-switch-confirm").click();
      await expect(page.getByTestId("mb-switch-done")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("mb-switch-close").click();
      await expect(planState(page)).toHaveAttribute("data-state", "active_yearly", { timeout: 30_000 });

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
      // The provider's card page (the mock's /dodo/pay-method/<token>) redirects straight back with ?payment=updated.
      const cardPage = page.waitForRequest((r) => r.url().includes("/dodo/pay-method/"), { timeout: 30_000 });
      const [link] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === "/api/subscription/payment-method" && r.request().method() === "POST"),
        page.getByTestId("mb-action-update_payment").click(),
      ]);
      expect(link.status(), "BIL-13 answers the provider's link (the page leaves at once: no body to read)").toBe(200);
      await telemetry.expect("membership_action_clicked", { action: "update_payment", state: "past_due" }, { source: "client", count: 1 });
      await cardPage;
      await page.waitForURL(/\/settings\/membership/, { timeout: 60_000 });
      await expect(planState(page)).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => refreshes.length, { timeout: 30_000 }).toBe(1);
      await page.waitForTimeout(3_000);
      expect(refreshes, "one refresh after the provider's page, not a loop").toHaveLength(1);
    },
  );
});
