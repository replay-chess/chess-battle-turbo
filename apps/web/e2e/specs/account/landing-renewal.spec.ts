// fix-r15 item 2 (staging 179a75a8: members whose plan reads "Active, renewal being confirmed" landed on the marketing
// page at `/`, and /admin → `/` stayed there). The state itself: an active plan whose period end has passed (the
// renewal event not in yet). The database rule keeps access (isEntitled: status active), the claims computed from the
// same row say entitled, so the landing rule sends the member to /home from `/` and from /admin (admin-v3 off). On
// staging the cause was claims written from another database (the shared Clerk development instance) and never
// re-synced; a signed-in request now heals claims that understate the row (lib/auth/viewer.ts, unit-tested).
import { dbFixtureUnavailable, periodEndOf, setPeriodEnd } from "../../fixtures/db";
import { letterEmail } from "../../fixtures/users";
import { expect, pageFetch, test } from "../play/_lib/challenge";

test.describe("member landing in the renewal-being-confirmed state @p9 @p11", () => {
  test("an active plan past its period end lands on /home from / and from /admin", async ({ playerK }) => {
    test.skip(Boolean(dbFixtureUnavailable()), "sets the member's period end in the local database");
    test.setTimeout(120_000);
    const page = playerK.page;
    const email = letterEmail("K");
    const before = await periodEndOf(email);
    try {
      await setPeriodEnd(email, new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
      const me = await pageFetch<{ data?: { entitlement?: { member?: boolean }; flags?: Record<string, boolean> } }>(page, "/api/me");
      const data = (me.body as { data?: { entitlement?: { member?: boolean }; flags?: Record<string, boolean> } } | null)?.data;
      expect(data?.entitlement?.member, "the database still grants the plan").toBe(true);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/home$/, { timeout: 60_000 });
      if (data?.flags?.["admin-v3"] !== true) {
        await page.goto("/admin", { waitUntil: "domcontentloaded" });
        await expect(page).toHaveURL(/\/home$/, { timeout: 60_000 });
      }
    } finally {
      if (before) await setPeriodEnd(email, before);
    }
  });
});
