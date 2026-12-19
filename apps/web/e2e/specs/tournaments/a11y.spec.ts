// Accessibility (phase-12 plan §12.3 "Accessibility (axe)"): `@axe-core/playwright` in light and dark on the list, a
// live arena, a lobby, a join page, results and every `/admin/*` page (the tournament edit page and the positions and
// legends editors with a row selected included): zero serious or critical violations. The spec makes its own arenas
// (plan §12 "Users"; verify-1 tests-quality finding 9: depending on the seed's live arena went red once the seed was
// older than its arena): ADM-8b creates a live one (members K and L join, the admin starts it, then ends it for the
// results page) and a lobby one; the janitor removes both. The admin console runs as the leased p12-admin. The
// VoiceOver smoke stays manual (§12.7).
// Data: rc-p12 `replay`; the arenas written by the product's routes during the test.
import AxeBuilder from "@axe-core/playwright";
import { mergeTests, type Page } from "@playwright/test";
import { withE2eDb } from "../../fixtures/db";
import { expect, test as gameTest } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import { ArenaJanitor, createArena, joinArena, startArena, tournamentRow } from "../../fixtures/tournament-helpers";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

async function expectAxeClean(page: Page, path: string, ready: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId(ready)).toBeVisible({ timeout: 60_000 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.waitForTimeout(150);
    const axe = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
    const serious = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious.map((v) => `${v.id} (${v.impact}): ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `${path} (${colorScheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

test.describe("tournaments and admin accessibility (axe, light and dark)", { tag: ["@p12"] }, () => {
  test("list, live arena, lobby, join, results", async ({ page, leasePersona, seat }) => {
    test.setTimeout(420_000);
    await signInAdmin(page, leasePersona, "/admin");
    const stamp = Date.now().toString(36);
    const live = await createArena(page, { name: `E2E Axe Live ${stamp}`, startsInMin: 20 });
    janitor.add(live.slug);
    const lobby = await createArena(page, { name: `E2E Axe Lobby ${stamp}`, startsInMin: 30 });
    janitor.add(lobby.slug);
    const k = await seat("K");
    const l = await seat("L");
    expect(await joinArena(k.page, live.slug)).toBe(201);
    expect(await joinArena(l.page, live.slug)).toBe(201);
    await startArena(page, live.slug);
    expect((await tournamentRow(live.slug))!.status).toBe("ACTIVE");

    await expectAxeClean(k.page, "/tournaments?tab=live", "tournaments-screen");
    await expectAxeClean(k.page, "/tournaments?tab=upcoming", "tournaments-screen");
    await expectAxeClean(k.page, `/t/${live.slug}`, "arena-screen");
    await expectAxeClean(k.page, `/t/${lobby.slug}`, "lobby-screen");
    await expectAxeClean(k.page, `/t/${lobby.slug}/join`, "join-card");

    // The admin ends the live arena; once finalized its results page (K played no game: `no_games`).
    const ended = await page.request.post(`/api/tournaments/${live.slug}/end`, { data: {} });
    expect(ended.status(), await ended.text()).toBe(200);
    await expect.poll(async () => (await tournamentRow(live.slug))?.finalizedAt ?? null, { timeout: 60_000 }).not.toBeNull();
    await expectAxeClean(k.page, `/t/${live.slug}/results`, "results-screen");
  });

  test("every admin page", async ({ page, leasePersona }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAdmin(page, leasePersona, "/admin");
    // An arena of its own for the edit page, and one row of each editor selected (the editor panel is in the page).
    const arena = await createArena(page, { name: `E2E Axe Edit ${Date.now().toString(36)}`, startsInMin: 90 });
    janitor.add(arena.slug);
    const picked = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ position: string | null; legend: string | null }[]>(
        `SELECT (SELECT "referenceId" FROM chess_positions WHERE status <> 'ARCHIVED' ORDER BY id LIMIT 1) AS position,
                (SELECT "referenceId" FROM legends WHERE "isActive" ORDER BY id LIMIT 1) AS legend`,
      ),
    );
    const { position, legend } = picked[0]!;
    expect(position && legend, "a position and a legend to select").toBeTruthy();
    for (const path of [
      "/admin",
      "/admin/positions",
      `/admin/positions?selected=${position}`,
      "/admin/legends",
      `/admin/legends?selected=${legend}`,
      "/admin/tournaments",
      "/admin/tournaments/new",
      `/admin/tournaments/${arena.slug}/edit`,
      "/admin/reports?status=open",
    ]) {
      await expectAxeClean(page, path, "admin-shell");
    }
  });
});
