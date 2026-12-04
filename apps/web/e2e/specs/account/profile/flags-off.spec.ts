// `account-v3` off (phase-10 plan §2.4, §13 WP1 acceptance "flag off → /@x 404 and the legacy profile unchanged"). Runs
// only in the `flags-off` project (its glob `**/flags-off.spec.ts`; the main projects ignore it), whose server has
// `account-v3:off` in FLAGS_OVERRIDE: no P10 profile route exists, `/profile/{ref}` is today's legacy page (no 308),
// and `/profile` (the public avatar's link) leads to it.
// Data: shared member A (read only) and a guest; Postgres rc-p10-dev-pg.
import type { Page } from "@playwright/test";
import { expect, test } from "../../../fixtures";

async function status(page: Page, path: string): Promise<number | undefined> {
  return (await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 }))?.status();
}

test.describe("account-v3 off: profiles @p10", () => {
  test("a member: /@x, /u/x, /profile/edit and the player APIs are 404; /profile/{ref} is the legacy page, /profile leads there", async ({ authedPage: page }) => {
    test.setTimeout(120_000);
    for (const path of ["/@p10a_01", "/u/p10a_01", "/profile/edit"]) expect(await status(page, path), path).toBe(404);
    for (const path of ["/api/players/p10a_01", "/api/players/p10a_01/me", "/api/me/profile", "/api/me/stats", "/api/players/search?q=p10"]) {
      expect((await page.request.get(path)).status(), path).toBe(404);
    }
    const me = await page.evaluate(async () => ((await (await fetch("/api/me")).json()) as { data?: { user?: { ref?: string } } }).data?.user?.ref ?? null);
    expect(me).toBeTruthy();
    const legacy = await page.request.get(`/profile/${me}`, { maxRedirects: 0 });
    expect(legacy.status()).toBe(200);
    expect(await status(page, `/profile/${me}`)).toBe(200);
    expect(page.url()).toMatch(new RegExp(`/profile/${me}$`));
    // regression: public-avatar-profile-link (staging pass 8-9-11 m2): the public pages' avatar links to /profile; with
    // the flag off it opens the legacy own profile (it was a 404).
    const own = await page.request.get("/profile", { maxRedirects: 0 });
    expect(own.status()).toBe(307);
    expect(new URL(own.headers().location!, "http://x").pathname).toBe(`/profile/${me}`);
  });

  // A guest meets today's rule for a page the site does not know: middleware sends it to sign-in (no P10 route class,
  // no rewrite with the flag off), exactly as before Phase 10; the API answers 404.
  test("a guest: /@x and /p/x go to sign-in as any unknown page does today; the API is 404", async ({ page }) => {
    for (const path of ["/@p10a_01", "/p/p10a_01"]) {
      const res = await page.request.get(path, { maxRedirects: 0 });
      expect([302, 307], path).toContain(res.status());
      expect(new URL(res.headers().location!, "http://x").pathname, path).toMatch(/^\/sign-in/);
    }
    expect((await page.request.get("/api/players/p10a_01")).status()).toBe(404);
  });
});
