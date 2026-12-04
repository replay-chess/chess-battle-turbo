// Fair use (phase-07 plan §12.5 `coach-fairuse.spec.ts`, §8.9, D25 f; owner test T8). @p7
//
// `coach-capped` (today at the member's daily cap in Asia/Kolkata, the rows written by the persona writer from
// COACH_LIMITS): the fair-use note on load (CO-1's quota), the footer "FAIR-USE PAUSE · RESETS 00:00 · IN …", Send
// disabled, and "About fair use" → /help#fair-use, where `#fair-use` exists (the D25 f handoff). `coach-month-capped`
// (the local month at its cap) → the month copy with the reset date. A question sent anyway is refused by CO-3 with 429
// `fair_use_limit` and not counted.
import { coachDevice, coachStateTags, expect, openCoach, questionsUsed, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "iphone"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach fair use on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `coach-capped → today's note, paused footer, Send disabled, About fair use → /help#fair-use (${device}) @p7`,
      { tag: coachStateTags(device, "ratelimit") },
      async ({ page, coach, reviewDb }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-capped");
        const q0 = await questionsUsed(reviewDb, user.uid);
        await openCoach(page, `/review/${user.ref}/coach`);
        const note = visibleTestId(page, "coach-limit-note");
        await expect(note).toContainText("You’ve reached today’s fair-use limit for coach questions. It resets at midnight in your time zone.", { timeout: 30_000 });
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "ratelimit");
        await expect(visibleTestId(page, "coach-footer")).toContainText(/FAIR-USE PAUSE · RESETS 00:00 · IN \d+H \d+M/);
        await expect(visibleTestId(page, "coach-send")).toBeDisabled();
        // The disabled box says why, and nothing beside the pause label crowds it (no "Included in your membership").
        await expect(visibleTestId(page, "coach-input")).toHaveAttribute("placeholder", "Paused for fair use");
        await expect(visibleTestId(page, "coach-footer")).not.toContainText(/Included in your/i);
        // WCAG 2.2 target size: the "About fair use" link is at least 24 px tall (verify-1 UI 15).
        const linkBox = await visibleTestId(page, "coach-fair-use-link").boundingBox();
        expect(linkBox?.height ?? 0).toBeGreaterThanOrEqual(24);

        // CO-3 refuses a question sent anyway (the page cannot send one: the API is the guard).
        const res = await page.request.post("/api/coach/messages", {
          data: { clientId: crypto.randomUUID(), scope: "game", gameRef: user.ref, ply: 36, kind: "typed", question: "Is my king safe?" },
        });
        expect(res.status()).toBe(429);
        const body = (await res.json()) as { error: { code: string; details?: { scope?: string; resetsAt?: string } } };
        expect(body.error.code).toBe("fair_use_limit");
        expect(body.error.details?.scope).toBe("day");
        // The day cap resets at the member's next local midnight (within the next 24 h).
        const resetsAt = new Date(body.error.details?.resetsAt ?? "invalid");
        expect(resetsAt.getTime()).toBeGreaterThan(Date.now());
        expect(resetsAt.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000 + 60_000);
        const [row] = await reviewDb.$queryRaw<{ tz: string | null }[]>`SELECT "timeZone" AS tz FROM users WHERE id = ${user.uid}`;
        const local = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: row?.tz || "UTC" }).format(resetsAt);
        expect(local, "midnight in the member's zone").toBe("00:00");
        expect(await questionsUsed(reviewDb, user.uid)).toBe(q0);

        const link = visibleTestId(page, "coach-fair-use-link");
        await expect(link).toHaveAttribute("href", "/help#fair-use");
        await link.click();
        await page.waitForURL(/\/help#fair-use$/, { timeout: 60_000 });
        // Phase 11's Help Center: the answer's element id is `fair-use`, so the fragment matches it, and the deep link
        // opens it (HelpSearch; staging m5: it was `a-fair-use`, which `#fair-use` did not match).
        const answer = page.locator("#fair-use");
        await expect(answer).toBeVisible({ timeout: 30_000 });
        await expect(answer).toHaveAttribute("open", "");
      },
    );

    test(
      `coach-month-capped → this month's note with the reset date (${device}) @p7`,
      { tag: coachStateTags(device, "ratelimit") },
      async ({ page, coach }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-month-capped");
        await openCoach(page, `/review/${user.ref}/coach`);
        await expect(visibleTestId(page, "coach-limit-note")).toContainText(
          /You’ve reached this month’s fair-use limit for coach questions\. It resets on \d{1,2} [A-Z][a-z]{2}\./,
          { timeout: 30_000 },
        );
        await expect(visibleTestId(page, "coach-footer")).toContainText(/FAIR-USE PAUSE/);
        await expect(visibleTestId(page, "coach-send")).toBeDisabled();
      },
    );
  });
}
