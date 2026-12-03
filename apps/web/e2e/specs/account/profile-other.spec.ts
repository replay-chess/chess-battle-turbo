// Another player, signed in (phase-10 plan §4.2, §5.2, §12.5 profile-other, §13 WP1 1.2/1.5): presence (the rival opens
// a socket page in a second context → the online dot after the socket says so), Block → toast, the menu says Unblock,
// the rival sees the lock card with no Challenge; Unblock; Challenge → `/play?tab=friend&opponent=<rival>` shows
// "For @<rival>"; Report → 201 and a `reports` row with reportedUserId, the same report again → `duplicate: true`; the
// rival goes private → lock card and PLY-3 403; `/@doesnotexist_x` → HTTP 404 with the search and suggestions (PLY-8).
// Data: two pool users of this worker leased to `p10-profile` (slot 0) and `p10-rival` (slot 1, 6 real CC0 games against
// the slot-0 user, 2 graded by the worker), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { withE2eDb } from "../../fixtures/db";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { openProfile, P10, personaHandle, userRowByEmail } from "./_profile";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

test.describe("another player's profile", { tag: [P10, "@state:V4ProfileOther.public", "@state:V4ProfilePrivate.default", "@state:V4ProfileOther.online", "@state:V4ProfileOther.private", "@state:V4ProfileOther.not_found", "@state:V4ProfilePrivate.private"] }, () => {
  test("presence, block both ways, challenge card, report, private, not found", async ({ page, browser, leasePersona }) => {
    test.setTimeout(300_000);
    const me = await leasePersona("p10-profile", 0);
    const rival = await leasePersona("p10-rival", 1);
    const u = personaHandle("p10a", me.pool);
    const r = personaHandle("p10r", rival.pool);
    const meRow = (await userRowByEmail(me.email))!;
    const rivalRow = (await userRowByEmail(rival.email))!;
    expect(rivalRow.username).toBe(r);

    await signIn(page, me.email, "", { landing: "/home" });
    const other = await browser.newContext();
    const rp = await other.newPage();
    await signIn(rp, rival.email, "", { landing: "/home" });

    // The rival renames themselves (ME-6b purges `player:{key}`: the cached public body is this persona's row).
    const rename = await rp.request.patch("/api/me/profile", { data: { displayName: "Rival Owl" }, headers: { "content-type": "application/json" } });
    expect(rename.status()).toBe(200);

    // Public profile, signed in: Challenge, h2h, no presence yet (the rival has no socket open).
    await openProfile(page, r);
    await expect(page.getByTestId("profile-name")).toHaveText("Rival Owl");
    await expect(page.getByTestId("profile")).toHaveAttribute("data-mode", "other");
    await expect(page.getByTestId("profile")).toHaveAttribute("data-access", "full");
    await expect(page.getByTestId("profile-challenge")).toBeVisible();
    // Phones show no side column (plan §4.1 phone layout: rating, recent games; the h2h card sits in the side column).
    if ((page.viewportSize()?.width ?? 1440) <= 600) await expect(page.getByTestId("profile-h2h")).toBeHidden();
    else await expect(page.getByTestId("profile-h2h")).toBeVisible();

    // Presence: the rival opens a page that holds the user socket (the viewer's own profile) → the dot appears (D8:
    // socket presence, no polling). The socket frames of both pages are kept for the report.
    const frames: string[] = [];
    for (const [who, pg] of [["viewer", page], ["rival", rp]] as const) {
      pg.on("websocket", (ws) => {
        const keep = (p: string) => p.includes("presence") || /^43\d/.test(p);
        ws.on("framesent", (f) => void (keep(String(f.payload)) && frames.push(`${who} → ${String(f.payload).replace(/"ticket":"[^"]*"/g, '"ticket":"…"').slice(0, 300)}`)));
        ws.on("framereceived", (f) => void (keep(String(f.payload)) && frames.push(`${who} ← ${String(f.payload).slice(0, 300)}`)));
      });
    }
    await openProfile(page, r);
    await openProfile(rp, u);
    await expect(page.getByTestId("profile-online-dot"), frames.join("\n")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("profile-online-line")).toBeVisible();

    // Block → toast with Undo; the menu now says Unblock; no Challenge.
    await page.getByTestId("profile-menu").click();
    await page.getByTestId("profile-menu-block").click();
    await expect(page.getByText(/blocked/i).first()).toBeVisible();
    await expect(page.getByTestId("profile-challenge")).toBeHidden();
    await expect.poll(() => withE2eDb((db) => db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM user_blocks WHERE "blockerId" = $1::bigint AND "blockedId" = $2::bigint`, meRow.id, rivalRow.id,
    ).then((x) => x[0]!.n))).toBe(1);
    await page.getByTestId("profile-menu").click();
    await expect(page.getByTestId("profile-menu-block")).toHaveText(/Unblock/);
    await page.keyboard.press("Escape");

    // The rival's side: the blocker's profile renders the lock card, no Challenge.
    await openProfile(rp, u);
    await expect(rp.getByTestId("profile")).toHaveAttribute("data-access", "limited");
    await expect(rp.getByTestId("profile-private")).toBeVisible();
    await expect(rp.getByTestId("profile-private-challenge")).toHaveCount(0);
    await expect(rp.getByTestId("profile-challenge")).toHaveCount(0);
    const rivalViewer = await rp.request.get(`/api/players/${u}/me`);
    expect((await rivalViewer.json()).data.canChallenge).toBe(false);

    // Unblock → Challenge again (the friend tab's card is the next test: it needs P9's Play hub).
    await page.getByTestId("profile-menu").click();
    await page.getByTestId("profile-menu-block").click();
    await expect(page.getByTestId("profile-challenge")).toBeVisible();
    await expect(page.getByTestId("profile-challenge")).toHaveAttribute("href", `/play?tab=friend&opponent=${r}`);

    // Report: 201 and a reports row about the rival; again → 200 duplicate.
    for (const expectDuplicate of [false, true]) {
      await openProfile(page, r);
      await page.getByTestId("profile-menu").click();
      await page.getByTestId("profile-menu-report").click();
      await expect(page.getByTestId("report-dialog")).toBeVisible();
      await page.getByTestId("report-reasons").getByLabel(/Inappropriate name/).check();
      const [res] = await Promise.all([
        page.waitForResponse((x) => new URL(x.url()).pathname === "/api/reports" && x.request().method() === "POST"),
        page.getByTestId("report-send").click(),
      ]);
      expect(res.status()).toBe(expectDuplicate ? 200 : 201);
      expect(Boolean((await res.json()).data.duplicate)).toBe(expectDuplicate);
      await expect(page.getByTestId("report-dialog")).toBeHidden();
    }
    const reports = await withE2eDb((db) => db.$queryRawUnsafe<{ t: string; n: number }[]>(
      `SELECT "targetType"::text AS t, count(*)::int AS n FROM reports WHERE "reporterId" = $1::bigint AND "reportedUserId" = $2::bigint GROUP BY 1`,
      meRow.id, rivalRow.id,
    ));
    expect(reports).toEqual([{ t: "USER", n: 1 }]);

    // The rival goes private → lock card for the viewer, PLY-3 403 profile_private.
    const priv = await rp.request.patch("/api/me/profile", { data: { visibility: "private" }, headers: { "content-type": "application/json" } });
    expect(priv.status()).toBe(200);
    await openProfile(page, r);
    await expect(page.getByTestId("profile")).toHaveAttribute("data-access", "limited");
    await expect(page.getByTestId("profile-private")).toBeVisible();
    const games = await page.request.get(`/api/players/${r}/games`);
    expect(games.status()).toBe(403);
    expect((await games.json()).error.details?.reason ?? (await games.json()).error.reason).toBe("profile_private");

    // Back to public (later runs' cached bodies stay equal to the persona's rows).
    expect((await rp.request.patch("/api/me/profile", { data: { visibility: "public" }, headers: { "content-type": "application/json" } })).status()).toBe(200);

    // Not found: HTTP 404, the search pre-filled, suggestions from PLY-8: other players, never the viewer (verify-2 N16).
    const nf = await page.goto("/@doesnotexist_x", { waitUntil: "domcontentloaded" });
    expect(nf?.status()).toBe(404);
    await expect(page.getByTestId("profile-not-found")).toBeVisible();
    await page.getByTestId("profile-not-found-search").fill(r.slice(0, 7));
    await expect(page.getByTestId("profile-suggestion").filter({ hasText: r })).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("profile-not-found-search").fill(u.slice(0, 7));
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId("profile-suggestion").filter({ hasText: `@${u}` })).toHaveCount(0);
    await other.close();
  });

  // P9 handoff (phase-10 plan D18; P9's Play hub must be on: the `@p9` tag keeps this test to runs with play-hub-v3).
  test("Challenge → the friend tab's card names the player with avatar and rating", { tag: "@p9" }, async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile", 0);
    const rival = await leasePersona("p10-rival", 1);
    const r = personaHandle("p10r", rival.pool);
    await signIn(page, me.email, "", { landing: "/home" });
    await openProfile(page, r);
    await page.getByTestId("profile-challenge").click();
    await page.waitForURL(new RegExp(`/play\\?tab=friend&opponent=${r}`), { timeout: 60_000 });
    const card = page.getByTestId("hub-opponent-hint");
    await expect(card).toHaveAttribute("data-resolved", "true", { timeout: 30_000 });
    await expect(page.getByTestId("hub-opponent-for")).toContainText(`For @${r}`);
    await expect(card).toContainText("Send this link");
  });
});
