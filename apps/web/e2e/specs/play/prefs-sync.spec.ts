import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect, signIn, test } from "../../fixtures";
import { letterEmail } from "../../fixtures/users";

// Synced preferences across devices (phase-09 plan §1 owner script step 1 "Open /play on a second device as A: still
// 1600", §7.1 ME-3a/b, §13.2 WP-H acceptance): one member signed in through Clerk on two browser contexts (a laptop and
// a phone), the real ME-3 route on the server under test, the real database. A change saved on the laptop is what the
// phone reads on its next load; a revalidation with the phone's ETag is a 304 until the laptop saves again. The hub UI
// that writes these preferences (slider → store → debounced PATCH) and the same-device sibling-tab rule are WP-D's
// play-hub.spec.ts and WEB/lib/prefs/*.test.ts. Member N: no other spec writes N's play preferences.

const LETTER = "N";
const API = "/api/me/preferences";

async function device(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, letterEmail(LETTER), "");
  return { context, page };
}

async function read(page: Page, headers: Record<string, string> = {}) {
  const res = await page.request.get(API, { headers });
  return { res, body: res.status() === 200 ? ((await res.json()) as { data: { prefs: { play: Record<string, unknown> }; version: number } }).data : null };
}

test.describe("synced preferences across devices", { tag: ["@p9"] }, () => {
  test("a bot strength saved on the laptop is what the phone loads; ETag 304 until the next save", async ({ browser }) => {
    test.setTimeout(180_000);
    const laptop = await device(browser);
    const phone = await device(browser);
    try {
      const before = await read(laptop.page);
      expect(before.res.status()).toBe(200);
      expect(before.res.headers()["cache-control"]).toBe("private, no-cache");
      const v0 = before.body!.version;
      expect(before.res.headers().etag).toBe(`"${v0}"`);
      const target = before.body!.prefs.play.botStrength === 1600 ? 2000 : 1600;

      const saved = await laptop.page.request.patch(API, { data: { patch: { play: { botStrength: target, lastTab: "bot" } }, baseVersion: v0 } });
      expect(saved.status()).toBe(200);
      const after = ((await saved.json()) as { data: { prefs: { play: Record<string, unknown> }; version: number } }).data;
      expect(after.version).toBe(v0 + 1);
      expect(after.prefs.play).toMatchObject({ botStrength: target, lastTab: "bot" });

      // The phone's next load reads the laptop's change.
      const onPhone = await read(phone.page);
      expect(onPhone.body!.version).toBe(v0 + 1);
      expect(onPhone.body!.prefs.play).toMatchObject({ botStrength: target, lastTab: "bot" });
      const tag = onPhone.res.headers().etag!;
      expect(tag).toBe(`"${v0 + 1}"`);

      // Revalidation: unchanged → 304; after another save on the laptop → 200 with the new version.
      expect((await read(phone.page, { "if-none-match": tag })).res.status()).toBe(304);
      const reset = await laptop.page.request.patch(API, { data: { patch: { play: { lastTab: null } }, baseVersion: v0 + 1 } });
      expect(reset.status()).toBe(200);
      const fresh = await read(phone.page, { "if-none-match": tag });
      expect(fresh.res.status()).toBe(200);
      expect(fresh.body!.version).toBe(v0 + 2);
      expect(fresh.body!.prefs.play.lastTab).toBeUndefined();
      expect(fresh.body!.prefs.play.botStrength).toBe(target);

      // An invalid leaf is refused and changes nothing.
      const bad = await phone.page.request.patch(API, { data: { patch: { play: { botStrength: 1500 } }, baseVersion: v0 + 2 } });
      expect(bad.status()).toBe(400);
      expect((await read(laptop.page)).body!.version).toBe(v0 + 2);
    } finally {
      await laptop.context.close();
      await phone.context.close();
    }
  });
});
