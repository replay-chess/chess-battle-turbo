// Delete account blockers (phase-10 plan §4.13 "blocked", §7.3 ME-14/ME-15, §8.12 pre-flight, §12.5
// account-delete-blockers): a live game between the member and its slot partner (`POST /api/dev/fixtures/game` with
// `live: true` leaves it IN_PROGRESS) → the modal shows "Finish or resign your game first." and Delete stays disabled
// even with the exact name typed; the server refuses the same request 409 `in_game` (the UI is not the only guard);
// Keep my account closes the modal and drops `?modal=delete-account`. Nothing is deleted.
// Data: pool users leased to `p10-profile` (slot 0, the partner) and `p10-delete` (slot 1), rc-p10-dev-pg. The live
// game would leak into the partner's next persona (p10-username keeps games): the spec ends by leasing `p10-delete`
// again, whose reset clears the member's games, the live one included.
import { mergeTests } from "@playwright/test";
import { expect, signInFresh, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, fixtureGame, openAccount, personaHandle, userRow, resetAccountWindows } from "./_account";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

test.describe("account delete blockers", { tag: [P10, "@state:V4DeleteAccount.default"] }, () => {
  test("a live game blocks the deletion in the modal and on the server", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const partner = await leasePersona("p10-profile", 0);
    const me = await leasePersona("p10-delete", 1);
    await resetAccountWindows(me.email);
    const username = personaHandle("p10d", me.pool);
    await signInFresh(page, me.email);
    await fixtureGame(page.request, personaHandle("p10a", partner.pool), { live: true });

    await openAccount(page, "?modal=delete-account");
    const dialog = page.getByTestId("delete-account-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("delete-account-blocker-in_game")).toHaveText("Finish or resign your game first.");
    await dialog.getByTestId("delete-account-input").fill(username);
    await expect(dialog.getByTestId("delete-account-hint")).toHaveText("Matches. The button is now active.");
    await expect(dialog.getByTestId("delete-account-submit"), "a blocker keeps Delete disabled").toBeDisabled();

    const res = await page.request.delete("/api/me", { data: { confirm: username } });
    expect(res.status()).toBe(409);
    const body = (await res.json()) as { error?: { details?: { reason?: string } } };
    expect(body.error?.details?.reason).toBe("in_game");
    expect(await userRow(me.email), "nothing was deleted").not.toBeNull();

    await dialog.getByTestId("delete-account-keep").click();
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/modal=delete-account/);

    // Clean up the IN_PROGRESS game through the persona writer (the reset deletes the member's games).
    await leasePersona("p10-delete", 1);
  });
});
