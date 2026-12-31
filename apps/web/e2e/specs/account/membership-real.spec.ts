// Settings › Membership on real rows (phase-10 plan §4.15-4.17, §5.2, §12.5 `membership-trial-days`, the action rows of
// the provider rows against the billing fake instead of the provider's sandbox — build plan §4: the fake is the only
// provider in stage A). Members are pool users leased to the p10 billing personas (written by the persona writers on
// local Postgres); the provider is the billing fake, seeded with each persona's subscription (fixtures/billing-seed.ts)
// so the routes reach it through the web's provider seam. Never a shared letter (these specs change billing state).
//   - every persona's state (`@state:` tags), from the DB only: the page load makes no provider read for the view
//     (BIL-3 spy on the mock's request log);
//   - trial days at `trialEndsAt − 1 ms` (server time through `x-rc-now`): DAY 7 OF 7; the pause flips scheduled ↔ active
//     at `pausedFrom ± 1 ms`;
//   - cancel → offer → Pause instead → paused → Cancel pause → active; cancel → reason → confirm → cancelling → Resume;
//     Manage billing opens the portal (for the viewer's own customer) in a new tab;
//   - past due → Update payment → the provider's portal (cards live there) → its back link → exactly one refresh.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, signInFresh, test as authTest } from "../../fixtures/auth";
import { seedBillingMember } from "../../fixtures/billing-seed";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { serverNowHeaders } from "../../fixtures/time";
import { upstream } from "../../mocks/upstream-client";
import { BILLING_PROVIDER_INFO } from "../../../lib/billing/providers/info";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);
test.describe.configure({ mode: "serial" });

type Row = {
  id: bigint;
  subscriptionId: string | null;
  billingCustomerId: string | null;
  subscriptionStatus: string | null;
  subscriptionProductId: string | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  pausedFrom: Date | null;
};

async function rowOf(email: string): Promise<Row> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRaw<Row[]>`SELECT id, "subscriptionId", "billingCustomerId", "subscriptionStatus", "subscriptionProductId",
      "currentPeriodEnd", "trialEndsAt", "pausedFrom" FROM users WHERE email = ${email}`;
    return rows[0]!;
  });
}

/** Whether a provider path names this member's subscription (its id as stored, plain or URL-encoded). */
async function ownSubscriptionPath(email: string): Promise<(path: string) => boolean> {
  const id = (await rowOf(email)).subscriptionId;
  return (path) => id !== null && (path.includes(id) || path.includes(encodeURIComponent(id)));
}

/** Gives the leased persona a provider customer and its subscription in the billing fake (the seam then reaches it). */
async function seedProvider(email: string, status?: "active" | "past_due"): Promise<Row> {
  const r = await rowOf(email);
  const seeded = await seedBillingMember(email, { ...(status ? { status } : {}), webhook: false });
  return { ...r, billingCustomerId: seeded.customerId, subscriptionId: seeded.subscriptionId };
}

async function openMembership(page: Page): Promise<void> {
  await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
}

test.describe("membership on real rows", { tag: [P10] }, () => {
  const STATES = [
    ["p10-paid-monthly", "active", "@state:V4Membership.active"],
    ["p10-trial", "trial", "@state:V4MembershipTrial.trial"],
    ["p10-pastdue", "past_due", "@state:V4MembershipPastDue.past_due"],
    // `paused` is P10's own state (not in the board's enum): tagged with the phase only.
    ["p10-paused", "paused", P10],
    ["p10-switching", "switching", "@state:V4Membership.switching"],
  ] as const;
  for (const [persona, state, tag] of STATES) {
    test(`${persona} → ${state}`, { tag: [tag] }, async ({ page, leasePersona }) => {
      test.setTimeout(180_000);
      const me = await leasePersona(persona);
      await signIn(page, me.email, "", { landing: "/settings/membership" });
      const before = (await upstream.state()).requests.length;
      await openMembership(page);
      await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", state);
      // The view itself is DB only: BIL-3 (the client's revalidation) never reaches the provider.
      const view = await page.request.get("/api/billing/membership");
      expect(view.status()).toBe(200);
      expect(((await view.json()) as { data: { state: string } }).data.state).toBe(state);
      // This member's subscription only: the billing fake is shared by the run, and another worker's membership spec
      // reads or changes its own subscription meanwhile (CI run 53001453692: a PATCH of another subscription counted here).
      const mine = await ownSubscriptionPath(me.email);
      const reqs = (await upstream.state()).requests.slice(before).filter((q) => q.provider === "billing" && /\/subscriptions/.test(q.path) && mine(q.path));
      expect(reqs, "no subscription read for the view").toEqual([]);
      if (state === "past_due") await expect(page.getByTestId("mb-pastdue")).toBeVisible();
      if (state === "trial") await expect(page.getByRole("progressbar")).toBeVisible();
      await expect(page.locator("main, body").first()).not.toContainText(new RegExp(BILLING_PROVIDER_INFO.displayName, "i"));
    });
  }

  test("trial days at trialEndsAt − 1 ms; a pause flips scheduled ↔ active at pausedFrom ± 1 ms (server time)", { tag: ["@state:V4MembershipTrial.trial"] }, async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const trial = await leasePersona("p10-trial");
    await signIn(page, trial.email, "", { landing: "/settings/membership" });
    const t = await rowOf(trial.email);
    await page.setExtraHTTPHeaders(serverNowHeaders(t.trialEndsAt!.getTime() - 1));
    await openMembership(page);
    await expect(page.getByTestId("mb-trial-strip")).toHaveAttribute("aria-valuenow", "7");
    await expect(page.getByText(/^DAY 7 OF 7 · FIRST CHARGE/)).toBeVisible();
    await page.setExtraHTTPHeaders({});

    const paused = await leasePersona("p10-paused", 1);
    await signInFresh(page, paused.email);
    const p = await rowOf(paused.email);
    await page.setExtraHTTPHeaders(serverNowHeaders(p.pausedFrom!.getTime() - 1));
    await openMembership(page);
    await expect(page.getByTestId("mb-action-cancel_pause")).toBeVisible();
    await page.setExtraHTTPHeaders(serverNowHeaders(p.pausedFrom!.getTime() + 1));
    await openMembership(page);
    await expect(page.getByTestId("mb-action-resume_now")).toBeVisible();
    await page.setExtraHTTPHeaders({});
  });

  test("cancel → Pause instead → Cancel pause; cancel → reason → confirm → Resume; Manage billing opens the portal", { tag: ["@state:V4CancelSub.offer", "@state:V4CancelSub.paused", "@state:V4CancelSub.reason", "@state:V4CancelSub.done", "@state:V4Membership.cancelling", "@state:V4MembershipCancelling.cancelling"] }, async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-paid-monthly");
    const r = await seedProvider(me.email);
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", /active|legacy/);

    // Cancel → the offer step → Pause instead.
    await page.getByTestId("mb-action-cancel").click();
    await expect(page.getByTestId("mb-cancel-dialog")).toBeVisible();
    await expect(page).toHaveURL(/modal=cancel&step=offer/);
    await expect(page.getByTestId("mb-cancel-step")).toBeFocused();
    const pause = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/subscription/pause");
    await page.getByTestId("mb-pause").click();
    expect((await pause).status()).toBe(200);
    await expect(page.getByTestId("mb-cancel-paused")).toBeVisible();
    const sub = await upstream.billing.subscription(r.subscriptionId!);
    const moved = Date.parse(String(sub.current_period_end)) - r.currentPeriodEnd!.getTime();
    expect(moved, "the provider's next charge moved about a month").toBeGreaterThan(27 * 86_400_000);
    await page.getByTestId("mb-cancel-back").click();
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "paused");

    // Cancel the pause before it starts.
    await page.getByTestId("mb-action-cancel_pause").click();
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", /active|legacy/, { timeout: 30_000 });

    // Cancel for real: Continue → a reason → Confirm → cancelling → Resume.
    await page.getByTestId("mb-action-cancel").click();
    await page.getByTestId("mb-cancel-continue").click();
    await expect(page).toHaveURL(/step=reason/);
    await expect(page.getByTestId("mb-cancel-confirm")).toBeDisabled();
    await page.getByTestId("mb-reason-too_expensive").click();
    await page.getByTestId("mb-cancel-confirm").click();
    await expect(page.getByTestId("mb-cancel-done")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("mb-cancel-back").click();
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "cancelling");
    const cancelled = await upstream.billing.subscription(r.subscriptionId!);
    expect(cancelled.cancel_at_period_end).toBe(true);
    expect(cancelled.customer_cancellation_reason).toBe("too_expensive");
    await page.getByTestId("mb-action-resume").click();
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", /active|legacy/, { timeout: 30_000 });

    // Manage billing: a new tab on the portal (opened inside the click, then pointed at the session URL).
    const [portal] = await Promise.all([page.context().waitForEvent("page"), page.getByTestId("mb-action-manage").click()]);
    await expect(portal).toHaveURL(/\/portal\//, { timeout: 30_000 });
    // The session is the viewer's own customer's (never another member's).
    await expect(portal.getByTestId("fake-portal-customer")).toHaveAttribute("data-customer", r.billingCustomerId!);
    await portal.close();
  });

  test("past due → Update payment → the provider's card page → back with ?payment=updated → one refresh", { tag: ["@state:V4MembershipPastDue.past_due"] }, async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-pastdue");
    await seedProvider(me.email, "past_due");
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "past_due");
    const refreshes: string[] = [];
    page.on("request", (q) => {
      if (new URL(q.url()).pathname === "/api/billing/refresh" && q.method() === "POST") refreshes.push(q.url());
    });
    // Cards are managed in the provider's portal (capabilities.paymentMethodUpdate "portal"): it opens in this tab or a
    // new one; its back link is the session's return URL on our side.
    const popup = page.context().waitForEvent("page", { timeout: 15_000 }).catch(() => null);
    await page.getByTestId("mb-action-update_payment").click();
    const portal = (await Promise.race([popup, page.waitForURL(/\/portal\//, { timeout: 15_000 }).then(() => page).catch(() => null)])) ?? page;
    await expect(portal).toHaveURL(/\/portal\//, { timeout: 30_000 });
    await portal.getByTestId("fake-portal-back").click();
    if (portal !== page) {
      await portal.close();
      await page.reload();
    }
    await page.waitForURL(/\/settings\/membership/, { timeout: 60_000 });
    await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => refreshes.length, { timeout: 30_000 }).toBe(1);
    await expect(page).not.toHaveURL(/payment=updated/);
    await page.waitForTimeout(3_000);
    expect(refreshes.length, "exactly one refresh after the return").toBe(1);
  });
});
