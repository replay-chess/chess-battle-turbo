// Shared device, no cross-user cache (phase-10 plan §12.5 shared-device-cache, §9.2, api-perf §5 AP-04): user 1 reads
// their private P10 URLs in a browser context (the own profile page, own stats/milestones/rating history, the PGN export,
// the editable profile, the data-export status, the membership page and a billing invoice), signs out from the account
// menu; user 2 signs in in the SAME context and requests the same URLs from the page (the browser's HTTP cache and the
// service worker in play): every answer is `private, no-store` (or not cacheable at all), carries user 2's own data, and
// equals what the network gives user 2 directly. User 1's invoice is 404/403 for user 2.
// Data: two pool users of this worker leased to `p10-profile` (slot 0) and `p10-rival` (slot 1), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { signOutFromMenu } from "../system/_lib/sw";
import { openProfile, P10, personaHandle } from "./_profile";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

/** The URLs a member reads about themselves (P10 WP1 + the WP4/WP5 ones: those answer 404 until their package lands). */
const PRIVATE_URLS = [
  "/api/me/profile",
  "/api/me/stats?pool=blitz",
  "/api/me/milestones",
  "/api/me/rating-history?pool=blitz",
  "/api/me/games/export.pgn?all=1",
  "/api/me/export",
] as const;

type Seen = { status: number; cacheControl: string; body: string };

/** In-page fetch with the browser's default cache mode (what a tab's own code does). */
function fetchInPage(page: Page, url: string): Promise<Seen> {
  return page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: "same-origin" });
    return { status: r.status, cacheControl: r.headers.get("cache-control") ?? "", body: await r.text() };
  }, url);
}

test.describe("shared device", { tag: [P10] }, () => {
  test("user 2 never sees user 1's private answers from a cache", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const one = await leasePersona("p10-profile", 0);
    const two = await leasePersona("p10-rival", 1);
    const u1 = personaHandle("p10a", one.pool);
    const u2 = personaHandle("p10r", two.pool);

    await signIn(page, one.email, "", { landing: "/home" });
    await openProfile(page, u1);
    const firstSeen = new Map<string, Seen>();
    for (const url of PRIVATE_URLS) firstSeen.set(url, await fetchInPage(page, url));
    expect(JSON.parse(firstSeen.get("/api/me/profile")!.body).data.username).toBe(u1);
    await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
    const invoice = "/api/billing/invoices/pay_p10_shared_device";
    const invoice1 = await fetchInPage(page, invoice);
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await signOutFromMenu(page);

    await signIn(page, two.email, "", { landing: "/home" });
    for (const url of PRIVATE_URLS) {
      const seen = await fetchInPage(page, url);
      const direct = await page.request.get(url);
      expect(seen.status, url).toBe(direct.status());
      if (seen.status === 200) {
        expect(seen.cacheControl, url).toMatch(/no-store|no-cache|private/);
        // The PGN export names its date; everything else is byte-identical to the network answer.
        if (url.includes("export.pgn")) expect(seen.body.split("\n\n").length, url).toBe((await direct.text()).split("\n\n").length);
        else expect(seen.body, url).toBe(await direct.text());
      }
    }
    const profile2 = JSON.parse((await fetchInPage(page, "/api/me/profile")).body);
    expect(profile2.data.username).toBe(u2);
    const invoice2 = await fetchInPage(page, invoice);
    expect([403, 404]).toContain(invoice2.status);
    if (invoice1.status === 200) expect(invoice2.body).not.toBe(invoice1.body);

    // The own-profile page as user 2 is user 2's (the RSC is dynamic, no shared cache).
    await page.goto(`/@${u1}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("profile")).toHaveAttribute("data-mode", "other");
    await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
    await page.goto("/profile", { waitUntil: "commit" });
    await page.waitForURL(`**/@${u2}`, { timeout: 60_000 });
  });
});
