// Guest profile (phase-10 plan §4.3, §5.2 "Guest profile", §12.5 profile-guest, D1): `/@{u}` signed out is the ISR page
// `/p/{u}` in the marketing chrome, `noindex`, Open Graph title and image; the Games tab loads the public games (PLY-3,
// no cookie); a private profile renders the lock card whose trial CTA carries `redirect_url=/@{u}`; an unknown handle is
// HTTP 404. The CDN check (`x-vercel-cache: HIT|STALE`) is the `@dev-url` half and needs the deployed site.
// Data: pool user leased to `p10-profile` (public, 12 games written by the persona writer; it renames itself and turns
// private, then public again, through ME-6b), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { publicOrigin } from "../../../lib/public-origin";
import { P10, personaHandle } from "./_profile";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

test.describe("guest profile", { tag: [P10, "@state:V4ProfileOtherGuest.default", "@state:V4ProfileOtherGuest.public", "@state:V4ProfileOtherGuest.private"] }, () => {
  test("marketing chrome, noindex, OG, public games, private lock card, 404", async ({ browser, page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-profile");
    const u = personaHandle("p10a", me.pool);

    // The member renames themselves (ME-6b): the write purges `player:{key}`, so the ISR page and the data cache hold
    // this persona's current row (a persona reset writes Postgres directly and purges nothing).
    await signIn(page, me.email, "", { landing: "/home" });
    const rename = await page.request.patch("/api/me/profile", { data: { displayName: "Guest View Owl" }, headers: { "content-type": "application/json" } });
    expect(rename.status()).toBe(200);

    const guestCtx = await browser.newContext();
    const guest = await guestCtx.newPage();
    const res = await guest.goto(`/@${u}`, { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    expect(guest.url()).toMatch(new RegExp(`/@${u}$`));
    await expect(guest.locator("[data-rc-mkt]")).toBeVisible();
    await expect(guest.getByTestId("profile")).toHaveAttribute("data-mode", "guest");
    await expect(guest.getByTestId("profile-name")).toHaveText("Guest View Owl");
    await expect(guest.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(guest.locator('meta[property="og:title"]')).toHaveAttribute("content", new RegExp(`@${u}`));
    await expect(guest.locator('meta[property="og:image"]').first()).toHaveAttribute("content", /opengraph-image/);
    await expect(guest.locator('link[rel="canonical"]')).toHaveAttribute("href", `${publicOrigin()}/@${u}`);
    const og = await guest.request.get(new URL((await guest.locator('meta[property="og:image"]').first().getAttribute("content"))!).pathname);
    expect(og.status()).toBe(200);
    expect(og.headers()["content-type"]).toContain("image/png");

    // Games: the public list (no session cookie on the request).
    const [gamesRes] = await Promise.all([
      guest.waitForResponse((x) => new URL(x.url()).pathname === `/api/players/${u}/games`),
      guest.getByTestId("profile-tab-games").click(),
    ]);
    expect(gamesRes.status()).toBe(200);
    expect(gamesRes.request().headers().cookie ?? "").not.toMatch(/__session/);
    await expect(guest.getByTestId("profile-game-row").first()).toBeVisible({ timeout: 30_000 });

    // The member turns private (ME-6b) → the guest page renders the lock card; the trial CTA keeps the way back.
    const patch = await page.request.patch("/api/me/profile", { data: { visibility: "private" }, headers: { "content-type": "application/json" } });
    expect(patch.status()).toBe(200);
    await expect
      .poll(async () => {
        await guest.goto(`/@${u}`, { waitUntil: "domcontentloaded" });
        return guest.getByTestId("profile").getAttribute("data-access");
      }, { timeout: 90_000, intervals: [1_000, 5_000, 10_000] })
      .toBe("limited");
    await expect(guest.getByTestId("profile-private")).toBeVisible();
    await expect(guest.getByTestId("profile-guest-trial")).toHaveAttribute("href", new RegExp(`redirect_url=${encodeURIComponent(`/@${u}`)}`));
    await expect(guest.getByTestId("profile-tab-games")).toHaveCount(0);

    // Unknown handle: 404 with the public search.
    const nf = await guest.goto("/@doesnotexist_x", { waitUntil: "domcontentloaded" });
    expect(nf?.status()).toBe(404);
    await expect(guest.getByTestId("profile-not-found")).toBeVisible();
    // Back to public (the purge keeps later runs' cached bodies equal to the persona's rows).
    expect((await page.request.patch("/api/me/profile", { data: { visibility: "public" }, headers: { "content-type": "application/json" } })).status()).toBe(200);
    await guestCtx.close();
  });
});
