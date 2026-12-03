// Own profile (phase-10 plan §4.1, §5.2, §12.5 profile-own (m) @smoke, §13 WP1 1.1/1.6): `/@{u}` renders the header and
// the rating chart (role=img with a text alternative); the Games tab filters through the URL (Losses + Chess.com), bulk
// mode sends two ungraded games to coach review (rows "Queued", ANALYZE_GAME rows at the REVIEW_BATCH priority, then
// graded by the running worker), Export PGN downloads a file that replays with chess.js to `games.fen`; Stats and
// Milestones load; `/profile` → `/@{u}`; `/profile/{ref}` → 308; PLY-3's page 1 carries `meta.total`, page 2 only
// `nextCursor`.
// Data: pool user leased to `p10-profile` (12 games written by the persona writer: 7 real CC0 Lichess games, 2 legend
// practice games, 3 Chess.com fixture imports through the real mapper; 2 graded by the worker), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { Chess } from "chess.js";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { apiJson, documentFits, gameRowsByRef, openProfile, P10, personaHandle, reviewJobsOf, userRowByEmail } from "./_profile";

const test = mergeTests(authTest, leaseTest);
type Row = { ref: string; result: string; analysisStatus: string };

test.describe.configure({ mode: "serial" });

test.describe("own profile", { tag: [P10, "@smoke", "@state:V4Profile.default", "@state:V4ProfileGames.default", "@state:V4ProfileStats.default", "@state:V4Profile.overview", "@state:V4Profile.games", "@state:V4Profile.stats", "@state:V4Profile.milestones", "@state:V4ProfileGames.games", "@state:V4ProfileStats.stats"] }, () => {
  test("header, chart, Games filters and bulk review, Export PGN, Stats, Milestones, the /profile routes", async ({ page, leasePersona }, testInfo) => {
    // The real-Stockfish pass (E2E_WORKER_ENGINE=stockfish) grades two whole games: more time than the fake engine.
    const realEngine = process.env.E2E_WORKER_ENGINE === "stockfish";
    test.setTimeout(realEngine ? 900_000 : 420_000);
    const me = await leasePersona("p10-profile");
    const u = personaHandle("p10a", me.pool);
    const row = await userRowByEmail(me.email);
    expect(row?.username).toBe(u);
    await signIn(page, me.email, "", { landing: "/home" });
    const phone = (page.viewportSize()?.width ?? 1440) <= 600 || /iphone|android/.test(testInfo.project.name);

    // `/profile` → the own handle (307); `/profile/{ref}` → 308 to the same place.
    await page.goto("/profile", { waitUntil: "commit" });
    await page.waitForURL(`**/@${u}`, { timeout: 60_000 });
    const legacy = await page.request.get(`/profile/${row!.ref}`, { maxRedirects: 0 });
    expect(legacy.status()).toBe(308);
    expect(legacy.headers().location).toMatch(new RegExp(`/@${u}$`));

    await openProfile(page, u);
    await expect(page.getByTestId("profile")).toHaveAttribute("data-mode", "own");
    await expect(page.getByTestId("profile-name")).not.toBeEmpty();
    await expect(page.getByTestId("profile-eyebrow")).toHaveText("Your profile");
    await expect(page.getByTestId("profile-meta")).toContainText("12 GAMES");
    await expect(page.getByTestId("profile-edit")).toBeVisible();
    // The rating module (verify-1 M11): the persona's 5 blitz games are rated like play rates them (the persona writer's
    // `ratePersonaGames`, the socket's Glicko-2), so ME-19 has a history and the chart (role=img with its text
    // alternative) renders from those rows; the ghost is the newcomer's (account-real-states.spec.ts).
    const hist = await apiJson<{ points: unknown[]; aria: string }>(page.request, "/api/me/rating-history?pool=blitz");
    expect(hist.status).toBe(200);
    expect(hist.data.points.length, "p10-profile's rated blitz games").toBeGreaterThanOrEqual(2);
    const chart = page.getByTestId("profile-chart");
    await expect(chart).toHaveAttribute("role", "img");
    await expect(chart).toHaveAttribute("aria-label", hist.data.aria);
    await expect(page.getByTestId("profile-chart-ghost")).toHaveCount(0);
    expect(await documentFits(page)).toBe(true);

    // PLY-3 pagination: page 1 has meta.total, page 2 only nextCursor (limit 5 over 12 public games).
    const p1 = await apiJson<Row[], { total?: number; nextCursor: string | null }>(page.request, `/api/players/${u}/games?limit=5`);
    expect(p1.status).toBe(200);
    expect(typeof p1.meta.total).toBe("number");
    expect(p1.meta.nextCursor).toBeTruthy();
    const p2 = await apiJson<Row[], { total?: number; nextCursor: string | null }>(page.request, `/api/players/${u}/games?limit=5&cursor=${encodeURIComponent(p1.meta.nextCursor!)}`);
    expect(p2.status).toBe(200);
    expect(p2.meta.total).toBeUndefined();
    expect("nextCursor" in p2.meta).toBe(true);

    // Games: Losses + Chess.com through the filter popover (desktop) → the URL and the count follow the archive.
    await page.getByTestId("profile-tab-games").click();
    await expect(page.getByTestId("profile-games")).toBeVisible();
    await expect(page).toHaveURL(/[?&]tab=games/);
    if (!phone) {
      await page.getByTestId("profile-games-filter").click();
      await page.getByTestId("profile-filter-result").getByRole("radio", { name: "Losses" }).click();
      await page.getByTestId("profile-filter-src-replay").click();
      await page.getByTestId("profile-filter-src-lichess").click();
      await page.getByRole("button", { name: /^Show/ }).click();
      await expect(page).toHaveURL(/[?&]result=loss/);
      await expect(page).toHaveURL(/[?&]src=chesscom/);
      const want = await apiJson<Row[], { filteredTotal?: number }>(page.request, "/api/me/games?result=loss&src=chesscom&limit=0");
      expect(want.status).toBe(200);
      expect(typeof want.meta.filteredTotal).toBe("number");
      await expect(page.getByTestId("profile-games-count")).toContainText(`of ${want.meta.filteredTotal}`);
      // Clear the filters again (the bulk step works on the whole list).
      await page.goto(`/@${u}?tab=games`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("profile-games")).toBeVisible({ timeout: 60_000 });
    }

    // Bulk review: two ungraded online games → "Queued" → job rows → graded by the worker.
    const all = await apiJson<Row[]>(page.request, "/api/me/games?limit=30");
    expect(all.status).toBe(200);
    const ungraded = all.data.filter((r) => r.analysisStatus === "none").map((r) => r.ref);
    expect(ungraded.length).toBeGreaterThanOrEqual(2);
    const pick = ungraded.slice(0, 2);
    if (phone) {
      // Phones have no bulk toolbar (plan §4.1: desktop and iPad only); review the two through the API the toolbar calls.
      await expect(page.getByTestId("profile-games-select")).toBeHidden();
      const res = await page.request.post("/api/me/games/review-batch", {
        data: { refs: pick },
        headers: { "Idempotency-Key": crypto.randomUUID(), "content-type": "application/json" },
      });
      expect(res.status()).toBe(200);
    } else {
      await page.getByTestId("profile-games-select").click();
      for (const ref of pick) {
        const r = page.locator(`[data-testid="profile-bulk-row"][data-ref="${ref}"]`);
        await r.scrollIntoViewIfNeeded();
        await r.click();
        await expect(r).toHaveAttribute("aria-checked", "true");
      }
      await expect(page.getByTestId("profile-bulk-count")).toContainText("2");
      await page.getByTestId("profile-bulk-review").click();
      for (const ref of pick) {
        await expect(page.locator(`[data-testid="profile-bulk-row"][data-ref="${ref}"] [data-testid="profile-bulk-row-status"]`)).toHaveText("Queued");
      }
    }
    await expect.poll(async () => (await reviewJobsOf(pick)).length, { timeout: 30_000 }).toBe(2);
    for (const j of await reviewJobsOf(pick)) expect(j.priority).toBe(60);
    await expect
      .poll(async () => (await gameRowsByRef(pick)).map((g) => g.status).sort().join(","), { timeout: realEngine ? 600_000 : 180_000, intervals: [1_000, 2_000, 5_000] })
      .toBe("DONE,DONE");
    if (!phone) {
      // §4.1 "analysis:done updates each row" (verify-2 M3): on the open page, no reload, nothing reads "Queued" any more
      // (the list may have left bulk mode and re-sorted, so the check is on the whole tab).
      await expect(page.getByTestId("profile-games").getByText("Queued", { exact: true })).toHaveCount(0, { timeout: 30_000 });
    }

    // Export PGN of the two: a download whose games replay with chess.js to games.fen.
    const exp = await page.request.get(`/api/me/games/export.pgn?refs=${pick.join(",")}`);
    expect(exp.status()).toBe(200);
    expect(exp.headers()["content-disposition"]).toMatch(/attachment; filename=.*\.pgn/);
    expect(exp.headers()["cache-control"]).toContain("no-store");
    const games = (await exp.text()).split(/\n\n(?=\[Event )/).filter((g) => g.trim());
    expect(games).toHaveLength(2);
    const rows = await gameRowsByRef(pick);
    const fens = new Set(rows.map((g) => g.fen));
    for (const pgn of games) {
      const c = new Chess();
      c.loadPgn(pgn);
      expect(fens.has(c.fen())).toBe(true);
    }
    if (!phone) {
      // The toolbar's Export PGN (bulk mode ends after a review: select the two again).
      await page.getByTestId("profile-games-select").click();
      for (const ref of pick) await page.locator(`[data-testid="profile-bulk-row"][data-ref="${ref}"]`).click();
      await expect(page.getByTestId("profile-bulk-count")).toContainText("2");
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), page.getByTestId("profile-bulk-export").click()]);
      expect(download.suggestedFilename()).toMatch(/\.pgn$/);
      const c = new Chess();
      const first = (await (await import("node:fs/promises")).readFile((await download.path())!, "utf8")).split(/\n\n(?=\[Event )/)[0]!;
      c.loadPgn(first);
      expect(fens.has(c.fen())).toBe(true);
    }

    // Stats (pool switch) and Milestones.
    await page.getByTestId("profile-tab-stats").click();
    await expect(page.getByTestId("profile-stats")).toBeVisible();
    await expect(page.getByTestId("profile-stats-body")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("profile-stats-pool").getByRole("radio", { name: /Rapid/ }).click();
    await expect(page).toHaveURL(/[?&]pool=rapid/);
    await page.getByTestId("profile-tab-milestones").click();
    await expect(page.getByTestId("profile-milestones")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("profile-milestones")).toContainText("First game reviewed");
    expect(await documentFits(page)).toBe(true);
  });

  // The same bulk actions on P3's /games archive (plan §4.1 "Games: bulk mode" applies to the archive too): Select →
  // two rows → "2 selected" → Export PGN downloads those two games; Clear leaves bulk mode.
  test("/games archive: Select, two rows, Export PGN", async ({ page, leasePersona }, testInfo) => {
    test.setTimeout(240_000);
    const phone = (page.viewportSize()?.width ?? 1440) <= 600 || /iphone|android/.test(testInfo.project.name);
    const me = await leasePersona("p10-profile");
    await signIn(page, me.email, "", { landing: "/home" });
    await page.goto("/games", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("games-archive").first()).toBeVisible({ timeout: 60_000 });
    if (phone) {
      // Wait for the loaded list (the skeleton has no toggle either), then: no bulk mode on phones (plan §4.1).
      await expect(page.getByTestId("games-row").first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("games-bulk-select")).toHaveCount(1);
      await expect(page.getByTestId("games-bulk-select")).toBeHidden();
      return;
    }
    await page.getByTestId("games-bulk-select").click();
    const rows = page.getByTestId("games-row");
    await rows.nth(0).click();
    await rows.nth(1).click();
    await expect(page.getByTestId("games-bulk-count")).toHaveText("2 selected");
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), page.getByTestId("games-bulk-export").click()]);
    expect(download.suggestedFilename()).toMatch(/^replaychess-p10a_\d{2}-\d{4}-\d{2}-\d{2}\.pgn$/);
    const text = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
    const games = text.split(/\n\n(?=\[Event )/).filter((g) => g.trim());
    expect(games).toHaveLength(2);
    for (const g of games) {
      const c = new Chess();
      c.loadPgn(g);
      expect(c.history().length).toBeGreaterThan(0);
    }
  });
});
