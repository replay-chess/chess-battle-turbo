// Settings › Account › Username (phase-10 plan §4.12, §5.2, §7.3 ME-7, §8.6, §12.5 account-username, §13 WP5 5.1):
// the availability states (taken by the rival, reserved `admin`, invalid `_x`); a race where both members claim the
// same free handle at once → exactly one wins and the other sees the `error` banner; the winner's profile URL follows
// (`/profile` → 307 `/@new`), `/@old` → 308 `/@new`; a second change inside 30 days → the cooldown date inline.
// Data: pool users leased to `p10-username` (slot 0, p10u_NN, never changed) and `p10-rival` (slot 1, p10r_NN),
// rc-p10-dev-pg. The persona resets restore both handles and clear username_history.
import { mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { publicHost } from "../../../lib/public-origin";
import { P10, freshHandle, openAccount, personaHandle, resetAccountWindows, userRow } from "./_account";

// The handle line shows the deployment's public host (fix-r22 B: NEXT_PUBLIC_SITE_URL), not a fixed production name.
const SITE_HOST = publicHost();

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

async function typeHandle(page: Page, value: string): Promise<void> {
  const input = page.getByTestId("account-username-input");
  await input.fill(value);
}

const hint = (page: Page) => page.getByTestId("account-username-hint");

test.describe("account username", { tag: [P10, "@state:V4SettingsAccount.default", "@state:V4SettingsAccount.error"] }, () => {
  test("availability, race, redirect, cooldown", async ({ page, browser, leasePersona }) => {
    test.setTimeout(300_000);
    const me = await leasePersona("p10-username", 0);
    const rival = await leasePersona("p10-rival", 1);
    const myOld = personaHandle("p10u", me.pool);
    const rivalHandle = personaHandle("p10r", rival.pool);
    await resetAccountWindows(me.email);
    await resetAccountWindows(rival.email);

    await signIn(page, me.email, "", { landing: "/home" });
    await openAccount(page);
    await expect(page.getByTestId("account-section")).toContainText(`${SITE_HOST}/@${myOld}`);

    // Availability (SYS-7, debounced 300 ms): taken by the rival, reserved, invalid (no request), available.
    await page.getByTestId("account-username-change").click();
    await typeHandle(page, rivalHandle);
    await expect(hint(page)).toHaveText(/^Taken/);
    await typeHandle(page, "admin");
    await expect(hint(page)).toHaveText("Reserved");
    const checks: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/usernames/availability") checks.push(r.url());
    });
    await typeHandle(page, "_x");
    await expect(hint(page)).toHaveText("3–20 letters, numbers or underscores");
    await page.waitForTimeout(600);
    expect(checks.filter((u) => u.includes("u=_x")), "an invalid handle never asks the server").toEqual([]);
    await expect(page.getByTestId("account-username-save")).toBeDisabled();

    // The race: both members type the same free handle, see "Available", and save at once.
    const contested = freshHandle(`p10x${me.pool}`);
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await signIn(page2, rival.email, "", { landing: "/home" });
    await openAccount(page2);
    await page2.getByTestId("account-username-change").click();
    await typeHandle(page, contested);
    await typeHandle(page2, contested);
    await expect(hint(page)).toHaveText("Available");
    await expect(hint(page2)).toHaveText("Available");
    const [r1, r2] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/username"),
      page2.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/username"),
      page.getByTestId("account-username-save").click(),
      page2.getByTestId("account-username-save").click(),
    ]);
    const statuses = [r1.status(), r2.status()].sort();
    expect(statuses, "exactly one claim wins, the other is a 409").toEqual([200, 409]);
    const [winner, loser, winnerEmail, winnerOld] = r1.status() === 200 ? [page, page2, me.email, myOld] : [page2, page, rival.email, rivalHandle];
    await expect(loser.getByTestId("account-username-race")).toHaveText("Couldn't update your username. That name was taken a moment ago.");
    await expect(loser.getByTestId("account-username-race")).toHaveAttribute("role", "alert");
    await expect(winner.getByTestId("account-username-race")).toHaveCount(0);
    await expect(winner.getByText(`Username changed to @${contested}`)).toBeVisible();
    await expect(winner.getByTestId("account-section")).toContainText(`${SITE_HOST}/@${contested}`);
    expect((await userRow(winnerEmail))!.username).toBe(contested);

    // The profile URL follows; the old handle redirects for 90 days.
    const own = await winner.request.get("/profile", { maxRedirects: 0 });
    expect(own.status()).toBe(307);
    expect(own.headers().location).toMatch(new RegExp(`/@${contested}$`, "i"));
    const old = await winner.request.get(`/@${winnerOld}`, { maxRedirects: 0 });
    expect(old.status()).toBe(308);
    expect(old.headers().location).toMatch(new RegExp(`/@${contested}$`, "i"));

    // A second change inside 30 days → the cooldown date (availability answers `cooldown` for the caller).
    await winner.getByTestId("account-username-change").click();
    await typeHandle(winner, freshHandle(`p10y${me.pool}`));
    await expect(hint(winner)).toHaveText(/^You can change it again on \d{1,2} [A-Z][a-z]{2}$/);
    await expect(winner.getByTestId("account-username-save")).toBeDisabled();
    await ctx2.close();
  });
});
