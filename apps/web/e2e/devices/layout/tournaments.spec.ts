// Phase 12 tournament screens in the device × zoom suite (phase-12 plan §12.3 "Device × zoom", §4.0 one-viewport rules,
// §4.1-4.5, §4.8; WP-E acceptance). @p12
//
// Tiered by playwright.devices.config.ts (PR: desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100;
// nightly: all 40). Run locally by the devices-p12 job (build/phase12 `DEVICES_ONLY=p12 regress.sh devices`), whose
// server runs with `tournaments-v3:on` and the test hooks.
//
//   real routes   rows written by the P12 dev seed through the product's own code (packages/db/seed/p12-dev.ts: the
//                 live arena, the lobby, the finished arena's frozen results and the public join page in its
//                 `signed_out` / `default`, `closed`, `not_found` and `starting_soon` states). Each page's screen root
//                 must carry the `data-state` its @state tag claims. Signed out on
//                 every project (the marketing header above a lock-mode stage: D12-9 makes the pages public), and signed
//                 in as member A on the real-route projects (the app shell: sidebar, rail or tab bar). Each page: the
//                 document never scrolls and nothing escapes the viewport (expectOneViewport), the board is inside the
//                 viewport, the pairing card (arena) and the page's primary action are in view and ≥ 44 px, tap-target
//                 floors. Phones also switch the arena's Standings | Top Board control and re-check the board. At 150 %
//                 zoom on a laptop (`max-height ≤ 620px`) the secondary lines (`.tn-short-hide`) are hidden.
//                 Before the run the seed's times are moved relative to now through TH-1 (`test-tournament-time`), so the
//                 arena is live with late entry open and the lobby is open, whenever the seed was written.
//   demo routes   /dev/ui/tournaments in every state of the five screens (the real screens on the typed fixtures; states
//                 real data cannot reach on demand: searching, matched, in_game, ending_soon, maintenance, offline,
//                 loading, error, full, closed, …), on every family, plus the 230-player `stress` arena at 150 %.
//   a11y          axe (WCAG 2.1 AA) in both themes on the real routes, on desktop-1440@100 and iphone@100.
//
// Each test belongs to one device family and skips on the others, so its @state / @demo tags name exactly the boards
// that ran (the P2/P3/P5/P9 pattern).
import type { Page, TestInfo } from "@playwright/test";
import { expectNoAxeViolations } from "../a11y";
import { familyOf, type DeviceFamily } from "../game/families";
import { expectTapTargets } from "../helpers";
import { expectOneViewport, inside } from "./assertions";
import { expect, gotoStable, shellModeFor, test, waitForStable } from "./fixtures";

const STRESS_ZOOM = 1.5;
/** The real-route projects (routes.real.ts, home.spec.ts, play.spec.ts use the same five). */
const REAL_PROJECTS = new Set(["desktop-1440@100", "desktop-1440@150", "iphone@100", "iphone@125", "ipad-portrait@100"]);
const AXE_PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
const FAMILIES: DeviceFamily[] = ["desktop", "ipad-landscape", "ipad-portrait", "iphone", "android"];

/** packages/db/seed/p12-dev.ts slugs (signatures §12.6). */
export const SEED = {
  live: "friday-opera-arena-txc",
  lobby: "sunday-fischer-cup-4yp",
  finished: "october-kasparov-open-6tt",
  /** ACTIVE with late entry over (its join card is `closed` whatever the viewer). */
  closed: "late-entry-closed-xrp",
  /** LOBBY, moved to start in 5 minutes before each run (`starting_soon` for a member who has not joined). */
  soon: "endgame-evening-bh3-240",
} as const;
/** A well-formed invite code no tournament holds (INVITE_CODE_RE): the join page's designed `not_found` state. */
const UNKNOWN_CODE = "ZZZZZZZZ";

// ── Boards per family (docs/qa/design-states.json, phase 12) ─────────────────────────────────────────────────────────
const LIST_BOARD: Record<DeviceFamily, string[]> = {
  desktop: ["V4Tournaments", "V4TournamentsEmpty"],
  iphone: ["V4iPhoneTournaments"],
  android: ["V4AndroidTournaments"],
  "ipad-portrait": ["V4iPadPTournaments"],
  "ipad-landscape": ["V4iPadLTournaments"],
};
const LIVE_BOARD: Record<DeviceFamily, string> = {
  desktop: "V4TournamentLive",
  iphone: "V4iPhoneTournamentLive",
  android: "V4AndroidTournamentLive",
  "ipad-portrait": "V4iPadPTournamentLive",
  "ipad-landscape": "V4iPadLTournamentLive",
};
/** The boards' own enums (the demo route has a few more variants, e.g. `trial`, `signed_out`, `stress`: untagged). */
const ENUM = {
  list: ["default", "loading", "empty", "error", "free"],
  join: ["default", "starting_soon", "joining", "joined", "closed", "full", "paywalled", "not_found", "error", "loading"],
  lobby: ["joined", "not_joined", "host", "started"],
  live: ["idle", "searching", "matched", "in_game", "ending_soon", "not_participant"],
  results: ["default", "no_games"],
} as const;

type Screen = keyof typeof ENUM;

function boardsOf(family: DeviceFamily, screen: Screen): string[] {
  if (screen === "list") return LIST_BOARD[family];
  if (screen === "live") return [LIVE_BOARD[family]];
  // Join, lobby and results have desktop boards only; the other families render the same screen stacked.
  if (family !== "desktop") return [];
  return [screen === "join" ? "V4TournamentJoin" : screen === "lobby" ? "V4TournamentLobby" : "V4TournamentResults"];
}

function tags(kind: "state" | "demo", family: DeviceFamily, screen: Screen, state: string): string[] {
  if (!(ENUM[screen] as readonly string[]).includes(state)) return [];
  return boardsOf(family, screen).map((b) => `@${kind}:${b}.${state}`);
}

// ── Demo routes (every screen state) ────────────────────────────────────────────────────────────────────────────────
const DEMO_STATES: Record<Screen, readonly string[]> = {
  list: ["default", "loading", "empty", "error", "free", "trial", "signed_out"],
  join: ["default", "starting_soon", "joining", "joined", "late_entry", "closed", "full", "paywalled", "trial", "signed_out", "not_found", "error", "paused", "loading"],
  lobby: ["joined", "not_joined", "host", "started", "upcoming", "delayed"],
  live: ["idle", "searching", "matched", "in_game", "ending_soon", "not_participant", "maintenance", "offline", "closed", "banner_moved"],
  results: ["default", "no_games", "watcher", "pending"],
};

type Route = { screen: Screen; state: string; path: string; view?: "board" };

const DEMO_ROUTES: Route[] = (Object.keys(DEMO_STATES) as Screen[]).flatMap((screen) =>
  DEMO_STATES[screen].flatMap((state): Route[] => {
    const path = `/dev/ui/tournaments?screen=${screen}&state=${state}`;
    // The phones' Top Board segment of each arena state (the board lives there on tab-bar layouts).
    return screen === "live" ? [{ screen, state, path }, { screen, state, path: `${path}&view=board`, view: "board" }] : [{ screen, state, path }];
  }),
);

// ── Checks ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const SCREEN_ROOT = '[data-testid="tournaments-screen"], [data-testid="join-screen"], [data-testid="lobby-screen"], [data-testid="arena-screen"], [data-testid="results-screen"]';
/** The board a screen draws: the arena's top board, else the position / list / join board (a static SVG). */
const BOARD = '[data-testid="top-board-svg"], [data-testid="position-board"]';

async function visibleBoxOf(page: Page, selector: string) {
  const el = page.locator(selector).filter({ visible: true }).first();
  if ((await el.count()) === 0) return null;
  return el.boundingBox();
}

async function expectBoardInside(page: Page, what: string, opts: { required: boolean; floor?: number }) {
  const b = await visibleBoxOf(page, BOARD);
  if (!b) {
    expect(opts.required, `${what}: a board is drawn`).toBe(false);
    return;
  }
  const vp = page.viewportSize()!;
  expect(inside(b, vp.width, vp.height), `${what}: board fully inside the viewport (${JSON.stringify(b)} in ${vp.width}×${vp.height})`).toBe(true);
  expect(Math.abs(b.width - b.height), `${what}: board is square`).toBeLessThan(1.5);
  if (opts.floor) expect(b.width, `${what}: board ≥ ${opts.floor} px`).toBeGreaterThanOrEqual(opts.floor - 0.5);
}

/** The pairing card's state action (a banner's Dismiss is not it): Find Match, Cancel, Go to Game, Return, Join. */
const PAIRING_ACTION = ["find-match", "cancel-search", "go-to-game", "return-to-game", "join-arena"].map((id) => `[data-testid="${id}"]`).join(", ");

/** The arena's pairing card is never in a scrolled region (§4.4): visible, inside, its action ≥ 44 px when it has one. */
async function expectPairingCard(page: Page, what: string, opts: { actionRequired: boolean }) {
  const card = page.getByTestId("pairing-card").filter({ visible: true }).first();
  await expect(card, `${what}: the pairing card is drawn`).toBeVisible();
  const vp = page.viewportSize()!;
  expect(inside((await card.boundingBox())!, vp.width, vp.height), `${what}: the pairing card is inside the viewport`).toBe(true);
  const action = card.locator(PAIRING_ACTION).filter({ visible: true }).first();
  if ((await action.count()) === 0) {
    expect(opts.actionRequired, `${what}: the pairing card offers its action`).toBe(false);
    return;
  }
  const b = (await action.boundingBox())!;
  expect(inside(b, vp.width, vp.height), `${what}: the pairing action is in view without scrolling`).toBe(true);
  expect(b.height, `${what}: the pairing action is ≥ 44 px`).toBeGreaterThanOrEqual(44 - 0.5);
}

/** At 150 % on a laptop (the stage ≤ 620 px high) the description lines, rules and eyebrows are hidden (§4.0). */
async function expectShortHides(page: Page, what: string) {
  const short = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".tn-page");
    return el ? el.getBoundingClientRect().height <= 620 : false;
  });
  if (!short) return;
  const shown = await page.locator(".tn-short-hide").filter({ visible: true }).count();
  expect(shown, `${what}: secondary lines hidden at max-height 620px`).toBe(0);
}

async function checkScreen(page: Page, path: string, what: string, opts: { arena?: boolean; arenaActionRequired?: boolean; boardRequired?: boolean; boardFloor?: number }) {
  await expect(page.locator(SCREEN_ROOT).first(), `${what}: the screen rendered`).toBeVisible();
  await waitForStable(page);
  await expectOneViewport(page);
  const mode = await shellModeFor(page);
  const stacked = mode === "tabbar";
  if (opts.arena) await expectPairingCard(page, what, { actionRequired: opts.arenaActionRequired ?? false });
  // On phones the arena's board is behind the Top Board segment (checked separately); elsewhere it is on screen.
  if (!(opts.arena && stacked && !path.includes("view=board"))) {
    await expectBoardInside(page, what, { required: opts.boardRequired ?? false, floor: opts.boardFloor });
  }
  await expectShortHides(page, what);
  await expectTapTargets(page, { root: "[data-rc-main]" });
}

/** Phones: Standings | Top Board (`radiogroup`); the board must fit with the pairing card pinned below it. */
async function checkPhoneTopBoard(page: Page, what: string) {
  if ((await shellModeFor(page)) !== "tabbar") return;
  const seg = page.getByTestId("arena-segments").filter({ visible: true });
  if ((await seg.count()) === 0) return;
  await seg.getByRole("radio", { name: "Top Board" }).click();
  await waitForStable(page);
  await expectOneViewport(page);
  const board = page.locator('[data-testid="top-board-svg"], [data-testid="top-board-empty"]').filter({ visible: true }).first();
  await expect(board, `${what}: the top board (or its empty state) shows after Top Board`).toBeVisible();
  const vp = page.viewportSize()!;
  expect(inside((await board.boundingBox())!, vp.width, vp.height), `${what}: the top board is inside the viewport`).toBe(true);
  await expectPairingCard(page, `${what} (Top Board)`, { actionRequired: false });
}

const isLive = (r: Route) => r.screen === "live";

for (const family of FAMILIES) {
  test.describe(`tournament demo screens · ${family} @p12`, () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
    test.beforeEach(({}, testInfo) => {
      test.skip(familyOf(testInfo) !== family, `${family} test`);
    });
    for (const r of DEMO_ROUTES) {
      // The board-view variant belongs to the phones; the tags go on the default view only.
      test(r.path, { tag: r.view ? [] : tags("demo", family, r.screen, r.state) }, async ({ page }, testInfo) => {
        test.skip(!!r.view && family !== "iphone" && family !== "android", "the Top Board segment is a phone layout");
        await gotoStable(page, r.path);
        const what = `${r.path} (${testInfo.project.name})`;
        const transient = r.state === "loading";
        await checkScreen(page, r.path, what, {
          arena: isLive(r),
          // Every arena state but `closed` and `in_game` / `matched` (their own links) offers a pairing action.
          arenaActionRequired: isLive(r) && r.state !== "closed",
          boardRequired: !transient && (r.screen === "join" ? !["not_found", "loading"].includes(r.state) : r.screen === "lobby"),
        });
      });
    }
    test("stress: 230 standings rows, 20-character names, at 150 %", async ({ page }, testInfo) => {
      test.skip(Number(testInfo.project.metadata?.zoom ?? 1) !== STRESS_ZOOM, "the stress arena runs at 150 %");
      const path = "/dev/ui/tournaments?screen=live&state=stress";
      await gotoStable(page, path);
      await checkScreen(page, path, `${path} (${testInfo.project.name})`, { arena: true, arenaActionRequired: true });
      // Above 200 rows the standings virtualise (next/dynamic); the list scrolls inside itself, the page never does.
      if ((await shellModeFor(page)) !== "tabbar") await expect(page.locator("[data-virtual]").first()).toBeAttached();
    });
  });
}

// ── Real routes (rows written by the P12 dev seed) ──────────────────────────────────────────────────────────────────
/** TH-1: put the seeded live arena 40 min from its end (late entry open) and the lobby 30 min before its start. */
async function moveSeedTimes(page: Page): Promise<void> {
  const token = process.env.E2E_TEST_TOKEN;
  if (!token) return;
  const post = async (slug: string, body: Record<string, number>) => {
    const res = await page.request.post(`/api/test/tournaments/${slug}/time`, { data: body, headers: { "x-e2e-token": token } });
    // 404 = no test hooks on this server (nightly against a deployment): the seed's own times stand.
    expect([200, 404], `TH-1 ${slug}: ${res.status()}`).toContain(res.status());
  };
  await post(SEED.live, { endsInSec: 40 * 60 });
  await post(SEED.lobby, { startsInSec: 30 * 60 });
  await post(SEED.soon, { startsInSec: 5 * 60 });
}

type RealRoute = { screen: Screen; path: string; state: string; arena?: boolean; board?: boolean };

/** The signed-out (or member A) view of each seeded row: the states their tags claim. */
function realRoutes(signedIn: boolean): RealRoute[] {
  return [
    { screen: "list", path: `/tournaments?tab=live&t=${SEED.live}`, state: "default", board: true },
    { screen: "list", path: "/tournaments?tab=finished", state: "default" },
    { screen: "live", path: `/t/${SEED.live}`, state: "not_participant", arena: true },
    { screen: "lobby", path: `/t/${SEED.lobby}`, state: "not_joined", board: true },
    { screen: "results", path: `/t/${SEED.finished}/results`, state: "watcher" },
    // Signed out the join card offers [Sign In to Join]; member A gets [Join Tournament] (`default`).
    { screen: "join", path: `/t/${SEED.lobby}/join`, state: signedIn ? "default" : "signed_out", board: true },
    // Late entry over: `closed` for everyone (it outranks the sign-in prompt). A code no tournament holds: `not_found`.
    { screen: "join", path: `/t/${SEED.closed}/join`, state: "closed", board: true },
    { screen: "join", path: `/t/${SEED.lobby}/join?c=${UNKNOWN_CODE}`, state: "not_found" },
    // Starts in 5 minutes: member A (not joined) gets the `starting_soon` card; signed out it is the sign-in prompt.
    ...(signedIn ? [{ screen: "join" as const, path: `/t/${SEED.soon}/join`, state: "starting_soon", board: true }] : []),
  ];
}

async function checkReal(page: Page, r: RealRoute, testInfo: TestInfo, who: string) {
  await gotoStable(page, r.path);
  const what = `${r.path} ${who} (${testInfo.project.name})`;
  // The tag claims this state: the screen must render it from the rows (each screen root carries `data-state`).
  await expect(page.locator(SCREEN_ROOT).first(), `${what}: state`).toHaveAttribute("data-state", r.state);
  await checkScreen(page, r.path, what, { arena: r.arena, arenaActionRequired: false, boardRequired: r.board ?? false });
  if (r.arena) await checkPhoneTopBoard(page, what);
}

for (const family of FAMILIES) {
  test.describe(`tournament real routes · ${family} @p12`, () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
    test.beforeEach(({}, testInfo) => {
      test.skip(familyOf(testInfo) !== family, `${family} test`);
    });

    for (const r of realRoutes(false)) {
      test(`signed out ${r.path}`, { tag: tags("state", family, r.screen, r.state) }, async ({ page }, testInfo) => {
        await moveSeedTimes(page);
        await checkReal(page, r, testInfo, "signed out");
        // D12-9: public pages in the marketing chrome (no app shell for a visitor).
        await expect(page.getByTestId("tournament-marketing").first(), "signed out: the marketing frame").toBeAttached();
      });
    }

    test(
      "member A: the list, the live arena, the lobby, the results and the join page in the app shell",
      { tag: realRoutes(true).flatMap((r) => tags("state", family, r.screen, r.state)) },
      async ({ page }, testInfo) => {
        test.skip(!REAL_PROJECTS.has(testInfo.project.name), `signed-in real routes run on ${[...REAL_PROJECTS].join(", ")}`);
        const email = process.env.E2E_USER_A_EMAIL;
        test.skip(!email, "E2E_USER_A_EMAIL is not set (.env.test)");
        test.setTimeout(300_000);
        const { clerkSetup } = await import("@clerk/testing/playwright");
        await clerkSetup();
        const { signIn } = await import("../../fixtures/auth");
        await signIn(page, email!, process.env.E2E_USER_A_PASSWORD ?? "");
        await moveSeedTimes(page);
        for (const r of realRoutes(true)) {
          await checkReal(page, r, testInfo, "member A");
          await expect(page.getByTestId("tournament-marketing"), `${r.path}: a member gets the app shell`).toHaveCount(0);
        }
      },
    );

    // The non-member list (`free`) on real rows (verify-2 tests-quality 7): E2E user Q, whose trial is used (the same
    // persona list.spec.ts signs in for the desktop board's `free`), on the seeded list: the gated aside offers Renew,
    // with the device rules (a member without membership gets the public frame, as signed out). Q is only read here.
    test("non-member Q: the list's free view", { tag: tags("state", family, "list", "free") }, async ({ page }, testInfo) => {
      test.skip(!REAL_PROJECTS.has(testInfo.project.name), `signed-in real routes run on ${[...REAL_PROJECTS].join(", ")}`);
      const { letterEmail } = await import("../../fixtures/users");
      test.setTimeout(240_000);
      const { clerkSetup } = await import("@clerk/testing/playwright");
      await clerkSetup();
      const { signIn } = await import("../../fixtures/auth");
      await signIn(page, letterEmail("Q"), "", { onboarding: "as-is", landing: "/tournaments" });
      await moveSeedTimes(page);
      const path = `/tournaments?tab=live&t=${SEED.live}`;
      await gotoStable(page, path);
      const what = `${path} non-member Q (${testInfo.project.name})`;
      await expect(page.getByTestId("tournaments-screen"), `${what}: the list`).toHaveAttribute("data-state", "default");
      const gate = page.getByTestId("tournament-aside").filter({ visible: true }).getByTestId("aside-gate");
      await expect(gate, `${what}: the gated aside`).toBeVisible({ timeout: 30_000 });
      await expect(gate.getByTestId("aside-cta"), `${what}: Renew`).toHaveText(/renew/i);
      await checkScreen(page, path, what, { boardRequired: false });
    });
  });
}

// ── Accessibility (both themes, real routes) ────────────────────────────────────────────────────────────────────────
test.describe("tournament screens axe @p12", () => {
  for (const r of realRoutes(false)) {
    for (const theme of ["light", "dark"] as const) {
      test(`axe ${theme} ${r.path}`, async ({ page }, testInfo) => {
        test.skip(!AXE_PROJECTS.has(testInfo.project.name), `axe runs on ${[...AXE_PROJECTS].join(", ")}`);
        await moveSeedTimes(page);
        await gotoStable(page, r.path);
        await expect(page.locator(SCREEN_ROOT).first()).toBeVisible();
        await expectNoAxeViolations(page, { theme });
      });
    }
  }
});
