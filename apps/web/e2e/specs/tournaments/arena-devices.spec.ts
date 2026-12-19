// The live arena's search and game states on phones and tablets, and `ending_soon` and `joining`, on real rows
// (phase-12 plan §4.4 "Layout per device", §4.5, §12.3 "Device × zoom"; verify-1 tests-quality finding 6: these states
// were proven on the /dev/ui fixtures only). Per device class, an arena of its own: ADM-8b creates it, members F and G
// join through TOU-4a (G's join on the desktop pass goes through the join card, held in `joining` by delaying its
// request, never answering for it), the admin starts it (TOU-9a), and the arena page goes idle → searching (F) →
// matched (G pairs, INT-10 creates the game) → the game → back to the arena `in_game`; then TH-1 moves the end two
// minutes out → `ending_soon`. On each state the device rules of the device suite run on the real page: the pairing
// card is drawn inside the viewport with its action ≥ 44 px, the tab bar never covers it, and the document never
// scrolls (expectOneViewport). @p12
// Data: rc-p12 `replay`; the arena, the participants and the game written by the product's routes and the socket's
// pairing during the test, removed by the janitor (TH-2).
import { mergeTests, type Page } from "@playwright/test";
import { expectOneViewport, inside } from "../../devices/layout/assertions";
import { byColor, expect, playLine, test as gameTest, type Seat } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import {
  ArenaJanitor,
  createArena,
  findMatch,
  intoGame,
  joinArena,
  liveGameRef,
  pastStudy,
  quietPlies,
  resign,
  shiftArena,
  startArena,
} from "../../fixtures/tournament-helpers";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
// One device class after the other in one worker (verify-2 tests-quality 1): every class seats the same members F and
// G, and the socket keeps one search and one game per member across arenas (D12-16), so two classes running at once
// end or refuse each other's searches. `default` (not `serial`): a failing class does not skip the next ones.
test.describe.configure({ mode: "default" });
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

type Device = { name: string; board: string; viewport: { width: number; height: number }; touch: boolean };
const DEVICES: Device[] = [
  { name: "iphone", board: "V4iPhoneTournamentLive", viewport: { width: 393, height: 852 }, touch: true },
  { name: "android", board: "V4AndroidTournamentLive", viewport: { width: 412, height: 915 }, touch: true },
  { name: "ipad-portrait", board: "V4iPadPTournamentLive", viewport: { width: 834, height: 1194 }, touch: true },
  { name: "ipad-landscape", board: "V4iPadLTournamentLive", viewport: { width: 1194, height: 834 }, touch: true },
  { name: "desktop", board: "V4TournamentLive", viewport: { width: 1440, height: 900 }, touch: false },
];

/** The pairing card's action (Find Match, Cancel, Go to Game, Return, Join). */
const PAIRING_ACTION = ["find-match", "cancel-search", "go-to-game", "return-to-game", "join-arena"].map((id) => `[data-testid="${id}"]`).join(", ");

/** The device suite's arena rules on a real page (e2e/devices/layout/tournaments.spec.ts `checkScreen`). */
async function expectArenaLayout(page: Page, what: string, opts: { action: boolean }): Promise<void> {
  await expectOneViewport(page);
  const vp = page.viewportSize()!;
  const card = page.getByTestId("pairing-card").filter({ visible: true }).first();
  await expect(card, `${what}: the pairing card is drawn`).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(inside(box, vp.width, vp.height), `${what}: the pairing card is inside the viewport (${JSON.stringify(box)})`).toBe(true);
  const tabbar = page.getByTestId("shell-tabbar").filter({ visible: true }).first();
  if ((await tabbar.count()) > 0) {
    const t = (await tabbar.boundingBox())!;
    expect(box.y + box.height, `${what}: the tab bar never covers the pairing card`).toBeLessThanOrEqual(t.y + 0.5);
  }
  const action = card.locator(PAIRING_ACTION).filter({ visible: true }).first();
  if (!opts.action) return;
  await expect(action, `${what}: the pairing card offers its action`).toBeVisible();
  const a = (await action.boundingBox())!;
  expect(inside(a, vp.width, vp.height), `${what}: the action is in view`).toBe(true);
  expect(a.height, `${what}: the action is ≥ 44 px`).toBeGreaterThanOrEqual(44 - 0.5);
}

/** The visible arena screen in `state` (while the route streams, React can hold a hidden copy beside the skeleton). */
async function arenaState(seat: Seat, state: RegExp | string, timeout = 30_000): Promise<void> {
  const screen = seat.page.getByTestId("arena-screen").filter({ visible: true });
  await expect(screen).toHaveAttribute("data-state", state, { timeout });
}

for (const d of DEVICES) {
  const states = ["idle", "searching", "matched", "in_game", "ending_soon"].map((s) => `@state:${d.board}.${s}`);
  const tags = d.name === "desktop" ? [...states, "@state:V4TournamentJoin.joining"] : states;
  test.describe(`arena states on real rows · ${d.name}`, { tag: ["@p12"] }, () => {
    test(`idle → searching → matched → in_game → ending_soon (${d.name})`, { tag: tags }, async ({ page, leasePersona, seat }) => {
      test.setTimeout(600_000);
      await signInAdmin(page, leasePersona, "/admin");
      const arena = await createArena(page, { name: `E2E Devices ${d.name} ${Date.now().toString(36)}`, startsInMin: 20 });
      janitor.add(arena.slug);
      const contextOptions = { hasTouch: d.touch, isMobile: d.touch && d.viewport.width < 900 };
      const f = await seat("F", { viewport: d.viewport, contextOptions });
      const g = await seat("G", { viewport: d.viewport, contextOptions });
      expect(await joinArena(f.page, arena.slug)).toBe(201);
      if (d.name === "desktop") {
        // `joining` on the real join card: G's request is held for 2 s on its way out (it still reaches the server).
        await g.page.route(`**/api/tournaments/${arena.slug}/participants`, async (route) => {
          if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 2_000));
          await route.continue();
        });
        await g.page.goto(`/t/${arena.slug}/join`, { waitUntil: "domcontentloaded" });
        const card = g.page.getByTestId("join-card");
        await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
        await expect(g.page.getByTestId("join-button")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
        await g.page.getByTestId("join-button").click();
        await expect(card).toHaveAttribute("data-state", "joining");
        await expect(card).toHaveAttribute("data-state", "joined", { timeout: 30_000 });
        await g.page.unroute(`**/api/tournaments/${arena.slug}/participants`);
      } else {
        expect(await joinArena(g.page, arena.slug)).toBe(201);
      }
      await startArena(page, arena.slug);

      // idle (both on the arena page)
      for (const s of [f, g]) {
        await s.page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
        await arenaState(s, "idle", 60_000);
      }
      await expectArenaLayout(f.page, `${d.name} idle`, { action: true });

      // searching (F)
      await findMatch(f, arena.slug, { navigate: false });
      await arenaState(f, "searching");
      await expectArenaLayout(f.page, `${d.name} searching`, { action: true });

      // matched (G's search pairs them; the card shows the colour and the study countdown before the game opens)
      await findMatch(g, arena.slug, { navigate: false });
      // `matched` lasts the study countdown (5 s) before the page moves to the game.
      await arenaState(f, "matched", 15_000);
      await expectArenaLayout(f.page, `${d.name} matched`, { action: false });
      const ref = await liveGameRef(arena.slug);
      await intoGame([f, g], ref);
      await pastStudy(f, g);
      // Both first moves, so the game runs (an unplayed game aborts after its first-move window).
      await playLine(await byColor(f, g), await quietPlies(ref, 2));

      // in_game: back on the arena page while the game runs
      await f.page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await arenaState(f, "in_game", 60_000);
      await expectArenaLayout(f.page, `${d.name} in_game`, { action: true });

      // The game ends (G resigns); ending_soon after TH-1 moves the end two minutes out.
      await resign(g);
      await g.waitPhase(/^over_/, 60_000);
      await shiftArena(page.request, arena.slug, { endsInSec: 110 });
      await f.page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await arenaState(f, "ending_soon", 60_000);
      await expectArenaLayout(f.page, `${d.name} ending_soon`, { action: true });
    });
  });
}
