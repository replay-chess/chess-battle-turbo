// One search at a time (phase-12 plan §12.3 `exclusivity.spec.ts`, D12-16, §8.13; boards V3Queue `error` (moved),
// V4TournamentLive `idle` with the moved banner): member J is in a live arena the leased p12-admin made and started;
//   - a quick-match search in tab 1 (P9's queue, 15+10 from the start so no other spec's search can pair it), then Find
//     Match in tab 2 → tab 1 shows "Searching in Another Tab" (`queue:moved`); the arena searches;
//   - the reverse: the arena searches in tab 2, a quick-match search starts in tab 1 → tab 2's arena stops with "You
//     started a quick-match search, so this search stopped." (`tournament:search_ended { reason: "moved" }`) and
//     `arena_search_ended { reason: "moved" }` is sent.
// Both tabs use the app's socket (the main e2e socket with TOURNAMENT_ENGINE=on): the rule lives in one process. The
// quick-match screen is P9's, so the spec also carries `@p9`: it runs where play-hub-v3 is on (ci.yml's P12 step sets
// the P9 flags; playwright.config.ts leaves `@p9` out while play-hub-v3 is off).
// Data: rc-p12 `replay`, the leased p12-admin, members J and N (N is the arena's second player so it can start).
import { mergeTests } from "@playwright/test";
import { expect, test as gameTest } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import { poolSlot } from "../../fixtures/users";
import { ArenaJanitor, createArena, joinArena, startArena } from "../../fixtures/tournament-helpers";
import { signInAdmin } from "../admin/_admin";
import { clearLiveGames, queueUrl } from "../play/_lib/queue";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

test.describe("arena and quick-match exclude each other", { tag: ["@p12", "@p9"] }, () => {
  test("quick match then Find Match moves the queue search; Find Match then quick match moves the arena search", { tag: ["@state:V3Queue.error"] }, async ({ page, leasePersona, seat, telemetry }, testInfo) => {
    // The leased p12-admin is written to pool users 01-04 only (packages/db/seed/p12-persona-states.ts P12_ADMIN_POOL),
    // that is, Playwright workers 0 and 1. The P12 step runs with --workers=2, so the test always runs there; the P9
    // step selects it too (its @p9 tag) with 4 workers, where a third or fourth worker used to fail it with
    // "SeedGuardError: p12-admin runs on pool users 1-4 only (got 5)" (CI run 53001453692).
    test.skip(poolSlot(testInfo.parallelIndex) > 4, "p12-admin needs pool users 01-04 (workers 0-1); the P12 step runs this with --workers=2");
    test.setTimeout(360_000);
    await clearLiveGames(["J"]);
    await signInAdmin(page, leasePersona, "/admin");
    const arena = await createArena(page, { name: `E2E Exclusive ${Date.now().toString(36)}` });
    janitor.add(arena.slug);
    const j = await seat("J");
    const n = await seat("N");
    for (const s of [j, n]) expect(await joinArena(s.page, arena.slug)).toBe(201);
    await startArena(page, arena.slug);

    const tab1 = j.page;
    const tab2 = await j.context.newPage();
    const url = queueUrl("15+10", "start");

    // 1. Quick match in tab 1, then Find Match in tab 2 → tab 1 is moved.
    await tab1.goto(url, { timeout: 180_000 });
    const queue = tab1.getByTestId("queue-screen");
    await expect(queue).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
    await tab2.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
    const arenaScreen = tab2.getByTestId("arena-screen");
    await expect(arenaScreen).toBeVisible({ timeout: 60_000 });
    await tab2.getByTestId("find-match").click();
    await expect(arenaScreen).toHaveAttribute("data-state", "searching", { timeout: 30_000 });
    await expect(queue).toHaveAttribute("data-state", "error", { timeout: 30_000 });
    await expect(tab1.getByTestId("queue-card")).toHaveAttribute("data-variant", "moved");

    // 2. The arena is searching in tab 2; a quick-match search in tab 1 ends it.
    await tab1.goto(url, { timeout: 180_000 });
    await expect(queue).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
    await expect(arenaScreen).not.toHaveAttribute("data-state", "searching", { timeout: 30_000 });
    await expect(tab2.getByText("You started a quick-match search, so this search stopped.")).toBeVisible({ timeout: 30_000 });
    await telemetry.expect("arena_search_ended", { reason: "moved" }, { source: "client", timeout: 30_000 });
    // Leave the queue clean.
    await tab1.getByTestId("queue-cancel").click();
    await expect(queue).not.toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 30_000 }).catch(() => undefined);
    await tab2.close();
  });
});
