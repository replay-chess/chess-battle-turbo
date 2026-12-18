// A paid member whose period end has passed while the provider still says `active` (fix-r8 A8; staging 59201199:
// "Renewal due Nov 22, 2026 · Active" and "Access continues until Nov 22, 2026" read on 17 Dec 2026): the renewal has
// not been confirmed yet (a webhook still to come, a charge being retried). Access continues (isEntitled: `active`),
// and no page may present that past date as a renewal or an access end still to come.
//   - account-v3 on: /settings/membership's plan card;
//   - account-v3 off (P12_FLAGS=off): the legacy profile's membership section (date label, cancel tile).
// Data: the leased `p10-paid-monthly` persona (written by the P10 persona writer); only its period end is moved into the
// past on the local database (the state a late renewal webhook leaves), and the lease's next writer resets it.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);
test.describe.configure({ mode: "serial" });

const accountV3Off = /(?:^|,)\s*account-v3:off\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_ACCOUNT_V3 === "off";
/** "Nov 22, 2026" / "22 Nov 2026": the past period end as either surface formats it. */
const PAST = /Nov(ember)? 22,? 2026|22 Nov(ember)? 2026/;

// @p10 where account-v3 is on (the v3 page); with it off the legacy profile case runs (the @p10 grep would drop it).
test("a past period end on an active plan is never shown as a renewal to come", { tag: accountV3Off ? ["@local-only"] : [P10, "@local-only"] }, async ({ page, leasePersona }) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(180_000);
  const me = await leasePersona("p10-paid-monthly");
  await withE2eDb((db) =>
    db.$executeRaw`UPDATE users SET "subscriptionStatus" = 'active', "cancelAtPeriodEnd" = false, "currentPeriodEnd" = TIMESTAMP '2026-11-22 00:00:00'
                    WHERE email = ${me.email}`,
  );
  if (!accountV3Off) {
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
    const sub = page.getByTestId("mb-plan-sub");
    await expect(sub).toBeVisible({ timeout: 60_000 });
    // fix-r9 item 5: one plain line, no stale date presented as a field.
    await expect(sub).toHaveText("We haven't been able to confirm your renewal yet. Your access continues.");
    await expect(sub).not.toContainText(PAST);
    // fix-r10 item 3: no plan switch while the renewal is unconfirmed.
    await expect(page.getByTestId("mb-plan").getByRole("button", { name: /switch to/i })).toHaveCount(0);
    return;
  }
  await signIn(page, me.email, "", { landing: "/home" });
  const ref = (await withE2eDb((db) => db.$queryRaw<{ ref: string }[]>`SELECT "referenceId" AS ref FROM users WHERE email = ${me.email}`))[0]!.ref;
  await page.goto(`/profile/${ref}`, { waitUntil: "domcontentloaded" });
  const end = page.getByTestId("membership-period-end");
  await expect(end).toBeVisible({ timeout: 60_000 });
  // fix-r9 item 5: the field says the renewal is being confirmed (never a stale date), and one plain line explains.
  const label = end.locator("xpath=preceding-sibling::p[1]");
  await expect(label).toHaveText(/^renewal$/i);
  await expect(end).toHaveText("Being confirmed");
  await expect(page.getByTestId("membership-renewal-note")).toHaveText("We haven't been able to confirm your renewal yet. Your access continues.");
  // The cancel tile never promises access until a date already gone.
  const cancel = page.getByTestId("cancel-subscription");
  await expect(cancel).toBeVisible();
  await expect(cancel).not.toContainText(PAST);
  await expect(cancel).not.toContainText(/period/i);
  await expect(cancel).toContainText("Cancel membership");
  // fix-r10 item 3 (staging e3085453: "Switch to yearly … Prorated today" was offered here): no plan switch until the
  // renewal is confirmed.
  await expect(page.locator('[data-testid^="switch-to-"]')).toHaveCount(0);
  await expect(page.getByText(/Prorated today/)).toHaveCount(0);
});
