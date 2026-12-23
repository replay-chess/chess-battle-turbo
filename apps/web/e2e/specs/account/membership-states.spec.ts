// Membership states on the demo route (phase-10 plan §4.15-4.17, §12.5 `membership-states.spec.ts` @smoke): every one
// of the 13 page states, the Switch plan dialog's 9 and the Cancel dialog's 8 + paused, rendered by the real components
// over views DERIVED by `deriveMembershipView` from fixture rows at a fixed date (features/membership/fixtures.ts). The
// billing states cannot be reached on demand with real data (a provider would need days), so these carry `@demo:` tags
// with that reason (design-states.overrides.json, WPX); the real-row states run in membership-real.spec.ts.
// Screenshots of every state go to the phase's review folder (P10_REVIEW_DIR) for the design comparison.
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { BILLING_PROVIDER_INFO } from "../../../lib/billing/providers/info";
import { P10 } from "./_settings";

const REVIEW = process.env.P10_REVIEW_DIR;

/**
 * state → [plan line, pill, the action labels in order] (boards V4Membership*, §4.15 table; prices from
 * lib/billing/plans.ts: $5 a month, $50 a year, $200 once). An entitled subscriber's card also offers lifetime.
 */
const PAGE: Record<string, [string, string | RegExp, string[]]> = {
  active: ["$5 a month", "Active", ["Switch to yearly · save 17%", "Get lifetime · $200", "Manage billing", "Cancel membership"]],
  active_yearly: ["$50 a year", "Active", ["Switch to monthly", "Get lifetime · $200", "Manage billing", "Cancel membership"]],
  trial: ["Trial · 5 days left · first charge $5 on 21 Oct", "Trial", ["Switch to yearly · save 17%", "Get lifetime · $200", "Manage billing", "Cancel trial"]],
  trial_cancelled: ["Your trial ends on 21 Oct", "Trial ends 21 Oct", ["Keep my trial", "Manage billing"]],
  cancelling: ["Ends on 12 Nov 2026", "Cancels 12 Nov", ["Resume membership", "Manage billing"]],
  switching: ["$50 a year until 30 Oct 2027", "Switching", ["Keep yearly", "Get lifetime · $200", "Manage billing"]],
  past_due: ["Payment issue", "Payment issue", ["Update payment", "Get support"]],
  // DESIGN "Lifetime": no renewal, no switch, no cancel; the pill's words are the card's (not pinned here).
  lifetime: ["Paid once · yours for life", /\S/, ["Manage billing", "Billing history"]],
  expired: ["Ended on 12 Oct 2026", "Ended", ["Renew · $5 a month", "Billing history"]],
  free: ["Checkout not finished", "Inactive", ["Start 7-day free trial", "See what's included"]],
  paused: ["Paused until 14 Nov", "Paused", ["Resume now", "Manage billing"]],
};

async function shot(page: import("@playwright/test").Page, name: string, project: string): Promise<void> {
  if (!REVIEW) return;
  mkdirSync(REVIEW, { recursive: true });
  // The dialogs fade in (200 ms): capture the settled frame.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${REVIEW}/membership-${name}-${project}.png` });
}

test.describe("membership states (demo route)", { tag: [P10, "@smoke", "@demo:V4Membership.active", "@demo:V4MembershipTrial.trial", "@demo:V4MembershipCancelling.cancelling", "@demo:V4MembershipPastDue.past_due", "@demo:V4MembershipFree.free"] }, () => {
  for (const [state, [line, pill, actions]] of Object.entries(PAGE)) {
    test(`page: ${state}`, async ({ page }, testInfo) => {
      await page.goto(`/dev/ui/account/membership?state=${state}`, { waitUntil: "domcontentloaded" });
      const plan = page.getByTestId("mb-plan");
      await expect(plan).toBeVisible({ timeout: 60_000 });
      await expect(plan).toHaveAttribute("data-state", state);
      await expect(page.getByTestId("mb-plan-line")).toHaveText(line);
      await expect(page.getByTestId("mb-pill")).toHaveText(pill);
      await expect(plan.locator(".mb-actions > *")).toHaveText(actions);
      if (state === "trial") await expect(page.getByRole("progressbar", { name: "Day 3 of 7" })).toBeVisible();
      if (state === "past_due") await expect(page.getByTestId("mb-pastdue")).toContainText("Your card was declined on 12 Oct.");
      if (state === "free") await expect(page.getByTestId("mb-billing")).toHaveCount(0);
      else await expect(page.getByTestId("mb-card-line")).toContainText("Visa ending 4242");
      // Provider-neutral copy (build plan A7): the card is "with our payment provider".
      await expect(page.getByTestId("account-demo")).not.toContainText(new RegExp(BILLING_PROVIDER_INFO.displayName, "i"));
      await shot(page, state, testInfo.project.name);
    });
  }

  test("page: loading and error (client states), a scheduled pause, the billing card's degraded state", async ({ page }, testInfo) => {
    await page.goto("/dev/ui/account/membership?state=loading", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mb-loading")).toBeVisible({ timeout: 60_000 });
    await shot(page, "loading", testInfo.project.name);
    await page.goto("/dev/ui/account/membership?state=error", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mb-error")).toContainText("Couldn't load your membership. Request failed. Your plan is not affected.");
    await expect(page.getByTestId("mb-error").getByRole("button", { name: "Try again" })).toBeVisible();
    await shot(page, "error", testInfo.project.name);
    await page.goto("/dev/ui/account/membership?state=paused&phase=scheduled", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mb-plan-line")).toHaveText("Pause starts 12 Nov · resumes 12 Dec");
    await expect(page.getByTestId("mb-action-cancel_pause")).toBeVisible();
    await shot(page, "paused-scheduled", testInfo.project.name);
    await page.goto("/dev/ui/account/membership?state=active&details=degraded", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mb-billing-degraded")).toContainText("Billing details are taking a while.");
  });
});

/** V4PlanSwitch: state → a text the dialog shows. */
const SWITCH: Record<string, string> = {
  loading_preview: "Working out what you would pay today…",
  preview: "Due today",
  trial: "Your trial continues. On 21 Oct you pay $50 for the year instead of $5 a month.",
  downgrade: "You stay on yearly until 30 Oct 2027, then pay $5 a month.",
  // The provider has no exact preview: the local estimate is the normal answer (DESIGN "Plan switch").
  preview_unavailable: "About $45.65",
  same_plan: "That is your current plan. Pick the other one to see the difference.",
  confirming: "Due today",
  error: "The switch didn't go through. You are still on monthly and nothing was charged.",
  done: "You are on yearly now.",
};

test.describe("switch plan dialog (demo route)", { tag: [P10, "@demo:V4PlanSwitch.preview", "@demo:V4PlanSwitch.preview_unavailable"] }, () => {
  for (const [state, text] of Object.entries(SWITCH)) {
    test(`switch: ${state}`, async ({ page }, testInfo) => {
      await page.goto(`/dev/ui/account/plan-switch?state=${state}`, { waitUntil: "domcontentloaded" });
      const dialog = page.getByTestId("mb-switch-dialog");
      await expect(dialog).toBeVisible({ timeout: 60_000 });
      await expect(dialog).toContainText(text);
      if (state === "preview") {
        // $50 for the year minus the unused part of the $5 month (the demo clock, features/membership/fixtures.ts).
        await expect(page.getByTestId("mb-switch-due")).toHaveText("$45.65");
        await expect(page.getByTestId("mb-switch-confirm")).toHaveText("Confirm and pay $45.65");
        await expect(page.getByTestId("mb-switch-amount")).toHaveAttribute("aria-live", "polite");
      }
      if (state === "same_plan" || state === "loading_preview") await expect(page.getByTestId("mb-switch-confirm")).toBeDisabled();
      if (state === "downgrade") await expect(page.getByTestId("mb-switch-confirm")).toHaveText("Switch at renewal");
      await shot(page, `switch-${state}`, testInfo.project.name);
    });
  }
});

/** V4CancelSub: state → a text the dialog shows. */
const CANCEL: Record<string, string> = {
  offer: "If you cancel, your membership stays until 12 Nov.",
  trial_offer: "This is your one free trial, so you can't start another.",
  reason: "What is the main reason?",
  submitting: "What is the main reason?",
  error: "Request failed. You are still a member and nothing changed.",
  done: "Your membership ends on 12 Nov 2026.",
  trial_done: "Your one free trial is used; you can start a paid membership any time.",
  paused: "Paused until 12 Dec.",
};

test.describe("cancel dialog (demo route)", { tag: [P10, "@demo:V4CancelSub.offer", "@demo:V4CancelSub.error"] }, () => {
  for (const [state, text] of Object.entries(CANCEL)) {
    test(`cancel: ${state}`, async ({ page }, testInfo) => {
      await page.goto(`/dev/ui/account/cancel?state=${state}`, { waitUntil: "domcontentloaded" });
      const dialog = page.getByTestId("mb-cancel-dialog");
      await expect(dialog).toBeVisible({ timeout: 60_000 });
      await expect(dialog).toContainText(text);
      if (state === "offer") {
        await expect(page.getByTestId("mb-offer-pause")).toContainText("No charge in November. Everything resumes on 12 Dec.");
        await expect(page.getByTestId("mb-offer-yearly")).toContainText("Yearly at $4.17 a month");
        await expect(page.getByTestId("mb-cancel-step")).toHaveText("Step 1 of 2");
      }
      if (state === "reason") {
        await expect(page.getByRole("radio")).toHaveCount(8);
        await expect(page.getByTestId("mb-cancel-confirm")).toBeDisabled();
        await expect(page.getByTestId("mb-keep-note")).toContainText("You keep your membership until 12 Nov 2026.");
      }
      await shot(page, `cancel-${state}`, testInfo.project.name);
    });
  }
});
