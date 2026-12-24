// Shared positions end to end (phase-09 plan §1.3 step 9, §4.7, §4.8, §12.4 `shared-position.spec.ts`).
//
// 1. Member A (the P3 review seed's owner) opens a reviewed archive game, ⋯ → Share Position, writes a note and creates
//    the link (SP-1 from the viewer's own finished game at the board's ply). N (a member) opens it → Play vs Bot → a
//    bot game; back on the link → Challenge a Friend → the creator's share page. R (never subscribed) → `paywalled`
//    with the trial copy and no play buttons. A signed-out visitor → the public preview with the marketing header and
//    the trial CTA. A opens the link → owner variant → Stop Sharing → `not_found` at once; N reloads → HTTP 404 and the
//    not-found copy; the old OG image URL answers the generic card.
// 2. M shares a practice position through the API (a `seed:content` legend position, via the Phase 8 seam): the title
//    names the game, and a member's Play vs Bot starts a game from that position.
// Telemetry never carries the note or the FEN. Data: the run's database (the P3 review seed of A, the content seed's
// legend positions, rows written by the real routes; the bot game by the real POST /api/games).
import type { Page } from "@playwright/test";
import { recordClientTelemetry } from "../../fixtures/games";
import { clickUntil, expect, openReview, test } from "../review/_lib/review";

type SharePublic = { code: string; fen: string; title: string | null; note: string | null; positionSlug: string | null };

const NOTE = "Find what I missed";

async function api<T>(page: Page, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const origin = process.env.E2E_BASE_URL?.replace(/\/$/, "") || new URL(page.url()).origin;
  const res = await page.request.fetch(path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", origin, "sec-fetch-site": "same-origin", ...(init.headers ?? {}) },
    data: init.body === undefined ? undefined : JSON.stringify(init.body),
    failOnStatusCode: false,
  });
  const text = await res.text();
  return { status: res.status(), headers: res.headers(), body: (text ? JSON.parse(text) : null) as T };
}

async function png(page: Page, path: string): Promise<Buffer> {
  const res = await page.request.get(path);
  expect(res.status(), path).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/png");
  return res.body();
}

test.describe("shared position @smoke @p9", () => {
  // Under `next dev` (the phase's shared stack) a route compiles on its first request, which can outlast the app's
  // 15 s client timeout on a loaded machine; one cheap request per route the flows use compiles them first. Against a
  // production build these are a few fast 4xx/404 answers.
  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000);
    const warm: [string, string][] = [
      ["GET", "/s/zzzzzzzz"],
      ["GET", "/api/shared-positions/zzzzzzzz"],
      ["POST", "/api/shared-positions"],
      ["POST", "/api/games"],
      ["POST", "/api/challenges"],
      ["GET", "/play/friend/ZZZZZZZZ"],
      ["GET", "/og/position/zzzzzzzz?v=1"],
    ];
    for (const [method, path] of warm) await request.fetch(path, { method, failOnStatusCode: false, timeout: 240_000, maxRedirects: 0 });
  });

  test(
    "review moment → Share Position → member plays it, R is paywalled, a guest previews it, the owner stops sharing → 404",
    {
      tag: [
        "@state:V3PositionShare.default",
        "@state:V3PositionShare.creating",
        "@state:V3PositionShare.paywalled",
        "@state:V3PositionShare.not_found",
      ],
    },
    async ({ browser, page, member, userPage, seeded, telemetry, _telemetryRecorder }, testInfo) => {
      testInfo.setTimeout(300_000);
      await member("A");
      const ref = seeded.archive(9);
      await openReview(page, ref);
      await expect(page.getByTestId("review-screen")).toHaveAttribute("data-status", "done", { timeout: 90_000 });
      // The menu opens once the screen has hydrated (P3's clickUntil: a click before hydration is lost).
      // Desktop: the header's `review-menu`; phones (webkit-iphone): the footer bar's `review-menu-bar` (ReviewFooter).
      const menu = page.locator('[data-testid="review-menu"], [data-testid="review-menu-bar"]').filter({ visible: true }).first();
      await clickUntil(menu, () =>
        expect(page.getByTestId("menu-share-position")).toBeVisible({ timeout: 2_000 }),
      );
      await page.getByTestId("menu-share-position").click();
      const dialog = page.getByTestId("share-position-dialog");
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId("share-dialog-title")).toHaveText("From your game");
      await page.getByTestId("share-dialog-note").fill(NOTE);
      telemetry.forbid(NOTE);
      await page.getByTestId("share-dialog-create").click();
      const linkField = page.getByTestId("share-dialog-link");
      await expect(linkField).toHaveValue(/\/s\/[0-9a-hjkmnp-tv-z]{8}$/, { timeout: 30_000 });
      const code = (await linkField.inputValue()).split("/s/")[1]!;
      await telemetry.expect("shared_position_created", { from: "review", has_note: true }, { source: "client" });
      // Keyboard and screen-reader users keep their place: focus on Copy Link, and Esc hands it back to the ⋯ button that
      // opened the menu (verify-2 UI #7).
      await expect(page.getByTestId("share-dialog-copy")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(menu).toBeFocused();

      const pub = await api<{ data: SharePublic }>(page, `/api/shared-positions/${code}`);
      expect(pub.status).toBe(200);
      expect(pub.headers["set-cookie"]).toBeUndefined();
      expect(pub.body.data.note).toBe(NOTE);
      expect(JSON.stringify(pub.body.data)).not.toContain(ref);
      const fen = pub.body.data.fen;
      telemetry.forbid(fen);
      const imageBefore = await png(page, `/og/position/${code}?v=1`);

      // N, a member: the default state → Play vs Bot → a bot game from the shared position.
      const n = await userPage("N");
      await recordClientTelemetry(n.context(), [_telemetryRecorder.client]);
      const opened = await n.goto(`/s/${code}`);
      expect(opened?.status()).toBe(200);
      expect(opened?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      const screen = n.getByTestId("shared-position");
      await expect(screen).toHaveAttribute("data-state", "default");
      await expect(n.getByTestId("share-title")).toHaveText(/^From .+'s game$/);
      await expect(n.getByTestId("share-note")).toHaveText(`“${NOTE}”`);
      await expect(n.getByTestId("share-board")).toHaveAttribute("data-fen", fen);
      // N reports the note (docs/native/BACKEND-COMPLIANCE.md C14): the dialog closes with thanks, one row is stored.
      await clickUntil(n.getByTestId("share-report"), () => expect(n.getByTestId("share-report-dialog")).toBeVisible({ timeout: 5_000 }));
      const reported = n.waitForResponse((res) => new URL(res.url()).pathname === "/api/reports" && res.request().method() === "POST");
      await n.getByTestId("share-report-send").click();
      expect((await reported).status()).toBe(201);
      await expect(n.getByTestId("share-report-dialog")).toBeHidden();
      await n.getByTestId("share-play-bot").click();
      await n.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
      await telemetry.expect("shared_position_play", { mode: "bot" }, { source: "client", count: 1 });
      const gameRef = new URL(n.url()).pathname.split("/").pop()!;
      const game = await api<{ data: { snapshot: { fen?: string; startFen?: string; mode?: string } } }>(n, `/api/games/${gameRef}`);
      expect(game.status).toBe(200);
      expect(JSON.stringify(game.body)).toContain(fen.split(" ").slice(0, 2).join(" "));

      // Back on the link: Challenge a Friend → the creator's share page of a new challenge from this position.
      await n.goto(`/s/${code}`);
      await n.getByTestId("share-challenge").click();
      await n.waitForURL(/\/play\/friend\/[0-9A-Z]{8}$/, { timeout: 60_000 });
      await telemetry.expect("shared_position_play", { mode: "friend" }, { source: "client", count: 1 });
      const challengeCode = new URL(n.url()).pathname.split("/").pop()!;
      const challenge = await api<{ data: { startFrom: string; status: string } }>(n, `/api/challenges/${challengeCode}`);
      expect(challenge.body.data.startFrom).toBe("shared");
      expect(challenge.body.data.status).toBe("open");
      await api(n, `/api/challenges/${challengeCode}`, { method: "DELETE" });

      // R, never subscribed: paywalled with the trial copy, no play buttons.
      const r = await userPage("R");
      await r.goto(`/s/${code}`);
      await expect(r.getByTestId("shared-position")).toHaveAttribute("data-state", "paywalled");
      await expect(r.getByTestId("share-paywall")).toContainText("Start your 7-day free trial to play this position.");
      await expect(r.getByTestId("renew-primary").filter({ visible: true })).toHaveText("Start Free Trial");
      await expect(r.getByTestId("share-play-bot")).toHaveCount(0);
      await expect(r.getByTestId("share-challenge")).toHaveCount(0);

      // A signed-out visitor: the public preview with the marketing header and the trial CTA.
      const guestContext = await browser.newContext();
      try {
        const g = await guestContext.newPage();
        const res = await g.goto(`/s/${code}`);
        expect(res?.status()).toBe(200);
        await expect(g.getByTestId("marketing-header")).toBeVisible();
        await expect(g.getByTestId("shared-position")).toHaveAttribute("data-variant", "guest");
        await expect(g.getByTestId("share-start-trial")).toHaveAttribute("href", `/pricing?reason=required&redirect_url=%2Fs%2F${code}`);
        await expect(g.getByTestId("share-sign-in")).toHaveAttribute("href", `/sign-in?redirect_url=%2Fs%2F${code}`);
        await expect(g.getByTestId("share-play-bot")).toHaveCount(0);
        await expect(g.getByTestId("share-report"), "signed out: a mail with the link").toHaveAttribute("href", new RegExp(`^mailto:hello@playchess\\.tech\\?subject=.+${code}`));
        await expect(g.locator('meta[property="og:image"]')).toHaveAttribute("content", new RegExp(`/og/position/${code}\\?v=1$`));
      } finally {
        await guestContext.close();
      }

      // A, the owner: Stop Sharing → not_found at once, with the toast.
      await page.goto(`/s/${code}`);
      await expect(page.getByTestId("share-eyebrow")).toHaveText("Shared by you");
      await expect(page.getByTestId("share-report")).toHaveCount(0);
      // Side mode: the footer's `share-stop`; stack mode (phones): the card's `share-stop-stack` (ShareOwnerRow).
      await page.locator('[data-testid="share-stop"], [data-testid="share-stop-stack"]').filter({ visible: true }).first().click();
      await expect(page.getByTestId("shared-position")).toHaveAttribute("data-state", "not_found");
      await expect(page.getByText("Link stopped working.")).toBeVisible();
      await telemetry.expect("shared_position_revoked", {}, { source: "client" });

      // N reloads: HTTP 404 and the not-found copy (the start position, dimmed; never the shared FEN or the note); the
      // old image URL is the generic card now.
      const gone = await n.goto(`/s/${code}`);
      expect(gone?.status()).toBe(404);
      await expect(n.getByRole("heading", { level: 1 })).toHaveText("This Position Isn't Available");
      await expect(n.getByTestId("share-browse")).toBeVisible();
      await expect(n.getByTestId("share-board")).not.toHaveAttribute("data-fen", fen);
      expect(await n.content()).not.toContain(NOTE);
      const sp2 = await api<{ error: { code: string; details?: { reason?: string } } }>(n, `/api/shared-positions/${code}`);
      expect(sp2.status).toBe(410);
      expect(sp2.body.error.details?.reason).toBe("revoked");
      const generic = await png(n, "/og/position/zzzzzzzz?v=1");
      const after = await png(n, `/og/position/${code}?v=1`);
      expect(after.equals(generic), "the revoked image is the generic card").toBe(true);
      expect(after.equals(imageBefore)).toBe(false);

      // The recorder watches the test's own page (A); N's and R's contexts are separate browsers.
      await telemetry.expect("shared_position_viewed", { signed_in: true, member: true, is_owner: true, state: "owner" }, { source: "client" });
    },
  );

  test("a practice position shared through the API: its title, and a member's Play vs Bot starts from it", async ({ page, member, userPage, reviewDb }) => {
    test.setTimeout(180_000);
    const [position] = await reviewDb.$queryRaw<{ slug: string; fen: string }[]>`
      SELECT cp."referenceId" AS slug, cp.fen FROM chess_positions cp
       WHERE cp."isActive" AND (cp."whitePlayerId" IS NOT NULL OR cp."blackPlayerId" IS NOT NULL)
       ORDER BY cp."createdAt" LIMIT 1`;
    expect(position, "seed:content legend positions are loaded").toBeTruthy();
    await member("M");
    const created = await api<{ data: { code: string; url: string } }>(page, "/api/shared-positions", {
      method: "POST",
      body: { positionSlug: position!.slug },
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const code = created.body.data.code;
    const pub = await api<{ data: SharePublic }>(page, `/api/shared-positions/${code}`);
    expect(pub.body.data.positionSlug).toBe(position!.slug);
    expect(pub.body.data.title).toMatch(/^\S+ vs \S+(, \d{4})?$/);

    const o = await userPage("O");
    await o.goto(`/s/${code}`);
    await expect(o.getByTestId("share-title")).toHaveText(pub.body.data.title!);
    await expect(o.getByTestId("share-tags")).toContainText(/to move/i);
    const answer = o.waitForResponse((r) => r.url().endsWith("/api/games") && r.request().method() === "POST", { timeout: 60_000 });
    await o.getByTestId("share-play-bot").click();
    const res = await answer;
    expect(res.status(), `${await res.text()} ${res.request().postData()}`).toBe(201);
    await o.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
    const gameRef = new URL(o.url()).pathname.split("/").pop()!;
    const [row] = await reviewDb.$queryRaw<{ startingFen: string; slug: string | null }[]>`
      SELECT g."startingFen", cp."referenceId" AS slug FROM games g LEFT JOIN chess_positions cp ON cp.id = g."chessPositionId"
       WHERE g."referenceId" = ${gameRef}`;
    expect(row?.slug).toBe(position!.slug);
    expect(row?.startingFen.split(" ").slice(0, 4).join(" ")).toBe(position!.fen.split(" ").slice(0, 4).join(" "));
    await api(page, `/api/shared-positions/${code}`, { method: "DELETE" });
  });
});
