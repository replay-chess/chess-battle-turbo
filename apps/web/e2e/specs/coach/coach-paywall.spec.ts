// Membership ends mid-session (phase-07 plan §12.5 `coach-paywall.spec.ts`, §4.6 RenewSheet, §11.5; owner test T9).
// @p7 @smoke
//
// `coach-lapsing` (a trialist one day in) opens the coach; scripts/dev/set-membership.ts flips the membership to
// expired WITHOUT the socket event, so the next question is the only signal: CO-3 answers 402 `subscription_required`
// (reason `trial_used`: a trialist's trial has ended) and the renew sheet replaces the composer IN PLACE (no redirect):
// "Your membership has ended", "Your free trial has been used.",
// "Renew membership · $4.99 / month". "Show the engine’s best line" adds the stored engine line as a message with no
// network request and keeps the sheet. "Not now" closes the sheet (`coach_paywall_dismissed`); the input stays
// disabled and the footer says MEMBERSHIP ENDED. The question is not stored as answered and nothing is counted.
import { ask, coachDevice, coachStateTags, expect, flipMembership, openCoach, questionsUsed, tag, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "iphone", "ipad-portrait"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach paywall on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `expired mid-session → 402 → renew sheet in place → engine line with no request → Not now (${device}) @p7 @smoke @local-only`,
      { tag: coachStateTags(device, "paywall", "suggested") },
      async ({ page, coach, reviewDb, telemetry }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-lapsing");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested");
        const q0 = await questionsUsed(reviewDb, user.uid);
        const { emitted } = await flipMembership(user.pool, "expired", { emit: false });
        expect(emitted, "no socket event: the 402 is the signal").toBe(false);

        const statuses: number[] = [];
        page.on("response", (r) => {
          if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/coach/messages") statuses.push(r.status());
        });
        await ask(page, `Why did my attack fail? ${tag()}`, telemetry);
        const sheet = page.getByTestId("renew-sheet");
        await expect(sheet).toBeVisible({ timeout: 30_000 });
        expect(statuses).toContain(402);
        await expect(sheet).toHaveAttribute("data-reason", "trial_used");
        await expect(sheet).toContainText("Your membership has ended");
        await expect(sheet).toContainText("Your free trial has been used.");
        await expect(page.getByTestId("renew-primary")).toContainText(/Renew membership · \$4\.99 \/ month/);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "paywall");
        expect(new URL(page.url()).pathname, "no redirect").toBe(`/review/${user.ref}/coach`);
        await telemetry.expect("coach_paywall_shown", { reason: "trial_used" }, { source: "client" });

        // "Show the engine’s best line": the stored line, no network request.
        let requests = 0;
        page.on("request", (r) => {
          if (new URL(r.url()).pathname.startsWith("/api/")) requests++;
        });
        await page.getByTestId("renew-engine-line").click();
        await expect(page.getByTestId("coach-engine-line").last()).toContainText(/Engine line: /, { timeout: 10_000 });
        expect(requests, "Show the engine’s best line sends no request").toBe(0);
        // The sheet stays (only "Not now" closes it), so Renew is still one tap away.
        await expect(sheet).toBeVisible();
        await expect(page.getByTestId("renew-primary")).toBeVisible();

        // Not now: the sheet closes; the input stays disabled; MEMBERSHIP ENDED.
        const accent = await page.getByTestId("renew-primary").evaluate((el) => getComputedStyle(el).backgroundColor);
        await page.getByTestId("renew-not-now").click();
        await expect(sheet).toBeHidden({ timeout: 10_000 });
        await telemetry.expect("coach_paywall_dismissed", { reason: "trial_used" }, { source: "client" });
        await expect(visibleTestId(page, "coach-footer")).toContainText("MEMBERSHIP ENDED");
        await expect(visibleTestId(page, "coach-input")).toBeDisabled();
        // A disabled Send does not wear the accent of an enabled one (verify-2 UI-4).
        const send = visibleTestId(page, "coach-send");
        await expect(send).toBeDisabled();
        expect(await send.evaluate((el) => getComputedStyle(el).backgroundColor), "disabled Send is not the solid accent").not.toBe(accent);
        // Focus lands on the footer's Renew (not <body>), which brings the sheet back (verify-2 UI-6, UI-7).
        const renewAgain = visibleTestId(page, "coach-renew-again");
        await expect(renewAgain).toBeFocused();
        await renewAgain.click();
        await expect(sheet).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId("renew-primary")).toBeVisible();
        expect(await questionsUsed(reviewDb, user.uid), "nothing counted").toBe(q0);
      },
    );
  });
}
