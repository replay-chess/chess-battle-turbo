// Design states that the other P10 specs reached only on the demo route, now from rows in Postgres (phase-10 plan §12.11
// "State coverage", owner rule "every user-visible state reached from rows"; signatures §16.5):
//   - V4Profile.new_user: own profile of `p10-newcomer` (no game, no linked account): the ghost chart, the empty
//     recent-games card, the overview's `new_user` state;
//   - V4Profile.not_linked: own profile of `p10-unlinked` (the 2 legend practice games, no linked account): the
//     "link your accounts" card, the overview's `not_linked` state;
//   - V4Membership.free: R (the non-member who never had a trial) on Settings › Membership: the free plan card with
//     the trial action, no billing card read from the provider;
//   - V4Membership.expired: a paid persona whose subscription the simulate hook (DEV-1) ends: the expired plan card.
// Members are pool users leased to P10 personas (written by the persona writers); R is read only.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { TOKEN_HEADER } from "../../fixtures/time";
import { upstream } from "../../mocks/upstream-client";
import { openProfile, userRowByEmail } from "./_profile";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);

async function openMembership(page: Page): Promise<void> {
  await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 60_000 });
}

test.describe("P10 states on real rows", { tag: [P10] }, () => {
  // Leased personas are shared with the other account specs: one writer at a time (CT X4, e2e/fixtures/lease.ts).
  test.describe.configure({ mode: "serial" });
  test("own profile with no game yet → new_user", { tag: ["@state:V4Profile.new_user"] }, async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-newcomer");
    const row = await userRowByEmail(me.email);
    expect(row?.username).toMatch(/^p10w_/);
    await signIn(page, me.email, "", { landing: "/settings" });
    await openProfile(page, row!.username!);
    await expect(page.getByTestId("profile-overview")).toHaveAttribute("data-state", "new_user");
    await expect(page.getByTestId("profile-chart-ghost")).toBeVisible();
    await expect(page.getByTestId("profile-recent-empty")).toBeVisible();
    await expect(page.getByTestId("profile-chart")).toHaveCount(0);
  });

  test("own profile with games and no linked account → not_linked", { tag: ["@state:V4Profile.not_linked"] }, async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-unlinked");
    const row = await userRowByEmail(me.email);
    expect(row?.username).toMatch(/^p10l_/);
    await signIn(page, me.email, "", { landing: "/settings" });
    await openProfile(page, row!.username!);
    await expect(page.getByTestId("profile-overview")).toHaveAttribute("data-state", "not_linked");
    await expect(page.getByTestId("profile-not-linked")).toBeVisible();
    await expect(page.getByTestId("profile-recent")).toBeVisible();
    await expect(page.getByTestId("profile-game-row")).toHaveCount(2);
    // The header's linked row holds no provider chip, only the own page's "link an account" chip.
    await expect(page.getByTestId("profile-link-chip")).toBeVisible();
    await expect(page.getByTestId("profile-linked").getByText(/Chess\.com ·|Lichess ·/)).toHaveCount(0);
  });

  test("a non-member who never had a trial → free", { tag: ["@state:V4Membership.free"] }, async ({ nonMemberPage: page }) => {
    test.setTimeout(120_000);
    const before = (await upstream.state()).requests.length;
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "free");
    await expect(page.getByTestId("mb-action-start_trial").or(page.getByTestId("mb-action-see_included")).first()).toBeVisible();
    const provider = (await upstream.state()).requests.slice(before).filter((q) => q.provider === "billing");
    expect(provider, "a member with no customer never reaches the provider").toEqual([]);
  });

  test("a subscription that ended → expired", { tag: ["@state:V4Membership.expired"] }, async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    const sim = await page.request.post("/api/dev/billing/simulate?state=expired", { headers: { [TOKEN_HEADER]: process.env.E2E_TEST_TOKEN! } });
    expect(sim.status(), await sim.text()).toBe(200);
    expect(((await sim.json()) as { data: { membership: { state: string } } }).data.membership.state).toBe("expired");
    await openMembership(page);
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "expired");
    await expect(page.getByTestId("mb-action-renew")).toBeVisible();
  });

  test("regression: profile-edit-country-hydration — /profile/edit hydrates with the server's country names", async ({ page, leasePersona }) => {
    test.setTimeout(120_000);
    const me = await leasePersona("p10-profile");
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page, me.email, "", { landing: "/settings" });
    await page.goto("/profile/edit", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("profile-edit")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("html")).toHaveAttribute("data-prefs-ready", "", { timeout: 30_000 });
    // Node's ICU names FK "Falkland Islands", Chromium's "Falkland Islands (Islas Malvinas)": the list is the server's.
    const fk = (await page.locator('[data-testid="profile-edit-country"] option[value="FK"]').textContent())?.trim();
    expect(fk).toBe(new Intl.DisplayNames(["en"], { type: "region" }).of("FK"));
    await page.waitForTimeout(1_000);
    expect(errors, "no hydration error (React #418)").toEqual([]);
  });
});
