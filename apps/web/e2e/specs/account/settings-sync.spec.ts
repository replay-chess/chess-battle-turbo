// Preference sync end to end (phase-10 plan §5.3, §12.5 settings-sync @smoke, §13 WP2.3, D5): context 1 sets the
// board to Walnut → its <html data-board-theme> changes in the same frame; a second tab of the same browser follows
// within 500 ms with 0 requests to /api/me/preferences (BroadcastChannel + the version skip); a second context (another
// device) follows within 3 s through `prefs:updated` on the user room; offline → "Saved on this device · Couldn't
// sync" after the retries, online → "SAVED · SYNCED"; a reload shows Walnut from the first frame (no flash: the
// pre-paint bootstrap), checked at the first animation frame that has page content and kept as a screenshot.
// Data: pool user leased to `p10-profile`; the PATCHes go through ME-3b into user_settings.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { recordSocketEvents } from "../review/_lib/socket-frames";
import { P10, htmlAttr, openSettings, recordPrefsRequests } from "./_settings";

const test = mergeTests(authTest, leaseTest);

// Leases a persona other spec files lease too (fixtures/users.test.ts: serial mode in all of them).
test.describe.configure({ mode: "serial" });

test.describe("settings sync", { tag: [P10, "@smoke", "@state:V4SettingsBoard.default"] }, () => {
  test("same frame, sibling tab with 0 requests, other device ≤ 3 s, offline pill, no flash on reload", async ({ page, browser, leasePersona }, testInfo) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-profile");
    await signIn(page, me.email, "", { landing: "/settings/board" });
    await openSettings(page, "/settings/board");

    // Another device: a second browser context, signed in as the same member, on a page with a socket (Settings).
    const other = await browser.newContext();
    const phone = await other.newPage();
    await signIn(phone, me.email, "", { landing: "/settings/appearance" });
    const phoneEvents = recordSocketEvents(phone);
    await openSettings(phone, "/settings/appearance");
    // `session:hello` follows the join of the member's room. A change made before it reaches no one on this device, and
    // the 3 s below are for the frame, not for the connection (CI run 53052466359 changed the board too early).
    await expect.poll(() => phoneEvents.some((e) => e.event === "session:hello"), { message: "the phone's socket is connected", timeout: 60_000 }).toBe(true);

    // A sibling tab of the first browser.
    const sibling = await page.context().newPage();
    await openSettings(sibling, "/settings/pieces");
    const siblingRequests = recordPrefsRequests(sibling);

    await page.getByTestId("board-theme-walnut").click();
    expect(await htmlAttr(page, "data-board-theme")).toBe("walnut");
    await expect.poll(() => htmlAttr(sibling, "data-board-theme"), { timeout: 500 }).toBe("walnut");
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 10_000 });
    await expect.poll(() => htmlAttr(phone, "data-board-theme"), { timeout: 3_000 }).toBe("walnut");
    await sibling.waitForTimeout(1_000);
    expect(siblingRequests, "the sibling tab makes no request").toEqual([]);

    // Offline: the change stays local; after the retries (1 s, 3 s, 9 s) the pill says it could not sync.
    await page.context().setOffline(true);
    await page.getByTestId("board-theme-sage").click();
    expect(await htmlAttr(page, "data-board-theme")).toBe("sage");
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "failed", { timeout: 25_000 });
    await expect(page.getByTestId("settings-save-pill")).toContainText("SAVED ON THIS DEVICE");
    await page.context().setOffline(false);
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
    await expect.poll(() => htmlAttr(phone, "data-board-theme"), { timeout: 3_000 }).toBe("sage");

    // Reload: the first frame already carries the stored theme (the inline bootstrap ran before paint).
    // A frame may come before the HTML does (an empty document, nothing to flash): the first one with body content counts.
    await page.addInitScript(() => {
      const sample = () => {
        if (!document.body?.firstElementChild) return void requestAnimationFrame(sample);
        (window as unknown as { __firstFrame: unknown }).__firstFrame = {
          theme: document.documentElement.getAttribute("data-board-theme"),
          dark: document.documentElement.classList.contains("dark"),
        };
      };
      requestAnimationFrame(sample);
    });
    await page.reload({ waitUntil: "commit" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __firstFrame?: { theme: string } }).__firstFrame?.theme ?? null)).toBe("sage");
    await page.screenshot({ path: testInfo.outputPath("first-frame-after-reload.png") });
    await expect(page.getByTestId("settings-preview-caption-board")).toHaveText("PREVIEW · SAGE · COORDINATES INSIDE", { timeout: 30_000 });
    await other.close();
  });
});
