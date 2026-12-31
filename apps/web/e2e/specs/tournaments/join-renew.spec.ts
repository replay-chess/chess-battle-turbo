// Join from invite as a lapsed member (phase-12 plan §4.2 `paywalled`, §5.3; owner test step 10):
//   - the leased `p12-admin` creates an invite-only arena through ADM-8b and copies its invite link from the lobby;
//   - the leased `p12-lapsed` (P1's `lapsed` billing) opens the link: the card is `paywalled`, [Renew and Join · $n a
//     Month] points at /pricing with a redirect back to this invite carrying `autojoin=1`;
//   - clicking it lands on /pricing with the plan's checkout CTA resolved, never stuck on its skeleton. /pricing lives in
//     the marketing layout, whose ClerkProvider does not report `isLoaded` after a client-side move from the app
//     layout, so the card's link is a document navigation (regression: renew-pricing-skeleton);
//   - the provider's test checkout (the upstream mock) returns to /checkout/activating with the invite as its
//     destination ("Taking you back to Tournament", regression: renew-invite-return), the 3 s countdown runs although
//     the card moved focus to its heading (regression: activation-countdown-paused-by-heading-focus), and the invite
//     page joins on its own (`autojoin=1`): the persona is a participant.
// Data: rc-p12 `replay` (a P8 PUBLISHED position), the leased personas. The arena is removed by TH-2 afterwards.
import { randomUUID } from "node:crypto";
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { signInAdmin, withE2eDb } from "../admin/_admin";

const test = mergeTests(authTest, leaseTest);
const TOKEN = () => process.env.E2E_TEST_TOKEN ?? "";
const made: string[] = [];

test.afterEach(async ({ request }) => {
  while (made.length) {
    const slug = made.pop()!;
    const res = await request.delete(`/api/test/tournaments/${encodeURIComponent(slug)}`, { headers: { "x-e2e-token": TOKEN() } });
    expect(res.status(), `TH-2 removes ${slug}`).toBeLessThan(300);
  }
});

test.describe("join from invite: lapsed member", { tag: ["@p12"] }, () => {
  test("Renew and Join → pricing → test checkout → back on the invite, joined (regression: renew-pricing-skeleton)", async ({ browser, page, leasePersona }) => {
    test.setTimeout(240_000);
    const [pos] = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ ref: string }[]>(`SELECT "referenceId" AS ref FROM chess_positions WHERE status = 'PUBLISHED' AND title IS NOT NULL ORDER BY id LIMIT 1`),
    );
    expect(pos, "a PUBLISHED position (P8 catalogue)").toBeTruthy();
    await signInAdmin(page, leasePersona, "/admin");
    const created = await page.request.post("/api/admin/tournaments", {
      data: {
        name: `Renew Spec ${Date.now().toString(36)}`,
        description: "",
        clock: "5+3",
        durationMinutes: 30,
        startsAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        maxParticipants: 8,
        positionRefs: [pos!.ref],
        visibility: "invite",
      },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(created.status(), await created.text()).toBe(201);
    const slug = ((await created.json()) as { data: { slug: string } }).data.slug;
    made.push(slug);
    const code = (
      await withE2eDb((db) => db.$queryRawUnsafe<{ code: string }[]>(`SELECT "inviteCode" AS code FROM tournaments WHERE slug = $1`, slug))
    )[0]!.code;

    const lapsed = await leasePersona("p12-lapsed");
    // The lapsed member pays at this run's fake provider, which starts empty: a customer id kept on the pool user's
    // row by an earlier run or step (the persona reset leaves `billingCustomerId` as it was) belongs to a provider
    // instance that is gone, so the new customer never matched it, the paid subscription was refused as
    // `billing.unmatched_paid_object` and the page stayed on "Still activating" (CI run 53001453692). The e2e database only.
    await withE2eDb((db) => db.$executeRawUnsafe(`UPDATE users SET "billingCustomerId" = NULL WHERE lower(email) = lower($1)`, lapsed.email));
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const lp = await context.newPage();
      await signIn(lp, lapsed.email, "", { onboarding: "as-is", landing: "/tournaments" });
      await lp.goto(`/join-tournament/${code}`, { waitUntil: "domcontentloaded" });
      const card = lp.getByTestId("join-card");
      await expect(card).toHaveAttribute("data-state", "paywalled", { timeout: 60_000 });
      const renew = lp.getByTestId("join-renew");
      await expect(renew).toHaveText(/^Renew and Join · \$\d+(\.\d{2})? a Month$/);
      const back = new URL((await renew.getAttribute("href"))!, "http://x").searchParams.get("redirect_url")!;
      expect(back).toMatch(new RegExp(`^/t/${slug}/join\\?.*autojoin=1`));
      await renew.click();
      await expect(lp).toHaveURL(/\/pricing\?/, { timeout: 60_000 });
      await expect(lp.locator('[data-testid="pricing-cta"]:visible').first(), "the CTA resolves").toBeVisible({ timeout: 20_000 });
      await expect(lp.locator('[data-testid="pricing-cta-skeleton"]:visible')).toHaveCount(0);
      await lp.locator('[data-testid="pricing-cta"]:visible').first().click();
      await expect(lp).toHaveURL(/\/checkout\/activating\?/, { timeout: 60_000 });
      await lp.mouse.move(2, 2); // the card pauses its countdown under the pointer (by design)
      await expect(lp.getByText(/Taking you back to\s*Tournament in \d+ seconds?\./)).toBeVisible({ timeout: 60_000 });
      await expect(lp).toHaveURL(new RegExp(`/t/${slug}(/join)?(\\?|$)`), { timeout: 30_000 });
      await expect
        .poll(
          async () =>
            (
              await withE2eDb((db) =>
                db.$queryRawUnsafe<{ n: number }[]>(
                  `SELECT count(*)::int AS n FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId" JOIN users u ON u.id = p."userId" WHERE t.slug = $1 AND lower(u.email) = lower($2)`,
                  slug,
                  lapsed.email,
                ),
              )
            )[0]!.n,
          { timeout: 60_000, message: "autojoin made the renewed member a participant" },
        )
        .toBe(1);
    } finally {
      await context.close();
    }
  });
});
