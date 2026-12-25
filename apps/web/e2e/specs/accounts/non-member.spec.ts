// Connected accounts for a non-member (phase-04 plan §12.4 `accounts/non-member.spec.ts`; §4.10, §11.1, §11.4). @p4
//
// Persona `connected-nonmember` (onboarded, never trialled, nothing linked) links Chess.com in settings: the account
// is linked, "Importing starts when your trial begins.", no Sync now; `POST /api/accounts/chesscom/sync` → 402. The
// import run waits for membership. Project: desktop-1440. @local-only (the Chess.com account comes from the mock).
import { DEVICES, clickReady, expect, gotoOk, importRuns, noDocumentScroll, test, tid, uniqueHandle, waitHydrated } from "../onboarding/_lib/p04";

test.describe.configure({ mode: "serial" });
test.use(DEVICES["desktop-1440"]);

test(
  "a non-member links Chess.com: waiting for the trial, no Sync now, sync → 402",
  { tag: ["@p4", "@local-only"] },
  async ({ page, leasePersona, p4db, telemetry }, testInfo) => {
    test.skip(testInfo.project.name === "webkit-iphone", "desktop only");
    test.setTimeout(400_000);
    const me = await leasePersona("connected-nonmember");
    const handle = uniqueHandle("nonmem", testInfo);
    telemetry.forbid(handle);
    await gotoOk(page, "/settings/connected");
    const panel = page.locator('[data-testid="settings-connected"]:not([data-state="loading"])').first();
    await expect(panel).toHaveAttribute("data-state", "none_linked", { timeout: 60_000 });
    await waitHydrated(page, '[data-testid="account-chesscom-lookup"]');
    await tid(page, "account-chesscom-input").fill(handle);
    await clickReady(page, "account-chesscom-lookup");
    await tid(page, "account-chesscom-confirm").click(); // fix-r18 F1: the found player is linked only on this confirm
    await expect(tid(page, "account-card-chesscom")).toBeVisible({ timeout: 60_000 });
    await expect(tid(page, "account-card-chesscom")).toContainText("Importing starts when your trial begins.");
    await expect(page.locator('[data-testid="account-sync-chesscom"]:visible')).toHaveCount(0);
    await noDocumentScroll(page);

    const res = await page.request.post("/api/accounts/chesscom/sync", { data: {} });
    expect(res.status()).toBe(402);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("subscription_required");
    const runs = await importRuns(p4db, me.email);
    expect(runs.map((r) => r.status)).toEqual(["WAITING_FOR_MEMBERSHIP"]);

    // fix-r19 (dev 8d233989: React #418 on /settings/connected for non-members, 3 of 3 loads at 390 px): the page's
    // marketing Navbar read the user store, which the client rehydrates from localStorage before hydration. By now the
    // store holds this member, so these loads are the ones that mismatched; the console guard fails on any #418.
    await expect.poll(() => page.evaluate(() => (JSON.parse(window.localStorage.getItem("chess-user-store") ?? "{}") as { state?: { user?: unknown } }).state?.user != null), { timeout: 30_000 }).toBe(true);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      for (let i = 0; i < 2; i += 1) {
        await gotoOk(page, "/settings/connected");
        await expect(tid(page, "account-card-chesscom")).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId("marketing-navbar")).toBeVisible();
        await page.waitForTimeout(1_500);
      }
    }
  },
);
