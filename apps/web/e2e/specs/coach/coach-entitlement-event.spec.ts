// The entitlement event reaches an open coach (phase-07 plan §12.5 `coach-entitlement-event.spec.ts`, §7.9). @p7
//
// `coach-lapsing` has the coach open with its realtime socket connected; scripts/dev/set-membership.ts flips the
// membership to expired and emits `entitlement:changed {entitled: false}` to the user room (signed POST /internal/emit,
// as the billing webhook does). The renew sheet appears in place with no coach request and no redirect (the screen does
// not refresh the route: INTEGRATE-FULL §3.3).
import { coachDevice, coachStateTags, expect, flipMembership, openCoach, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach entitlement event on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "entitlement:changed {entitled:false} → the renew sheet with no coach request @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "paywall") },
    async ({ page, coach }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-lapsing");
      // The socket.io connect ack ("40…") proves the user room is joined before the event goes out.
      const frames: string[] = [];
      page.on("websocket", (ws) => ws.on("framereceived", (f) => typeof f.payload === "string" && frames.push(f.payload)));
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await expect.poll(() => frames.some((f) => f.startsWith("40")), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(500);

      const coachCalls: string[] = [];
      page.on("request", (r) => {
        if (new URL(r.url()).pathname.startsWith("/api/coach/") && r.method() === "POST") coachCalls.push(r.url());
      });
      const { emitted } = await flipMembership(user.pool, "expired");
      expect(emitted, "the event went to the user room").toBe(true);
      await expect.poll(() => frames.some((f) => f.includes("entitlement:changed")), { timeout: 15_000 }).toBe(true);
      const sheet = page.getByTestId("renew-sheet");
      await expect(sheet).toBeVisible({ timeout: 15_000 });
      await expect(sheet).toContainText("Your membership has ended");
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "paywall");
      expect(coachCalls, "no coach request").toEqual([]);
      expect(new URL(page.url()).pathname, "no redirect").toBe(`/review/${user.ref}/coach`);
    },
  );
});
