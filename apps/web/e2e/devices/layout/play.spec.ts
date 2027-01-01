// Phase 9 play screens in the device × zoom suite (phase-09 plan §12.5 `e2e/devices/layout/play.spec.ts`; §4.0; TST
// X9). @p9
//
// Tiered by playwright.devices.config.ts (PR: desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100;
// nightly: all 40 on a CI-local `next start`). The plan's `ROUTES` additions live here as `PLAY_ROUTES` (the P5
// pattern: home.spec.ts and train.spec.ts keep their routes in their own file, so four phase branches never edit
// layout/routes.ts at once).
//
//   demo routes  /dev/ui/play/{hub,queue,match,challenge,accept,share} in every state (the real screens on the
//                contract fixtures, no server data): lock mode, the document never scrolls, nothing escapes the
//                viewport, the board is fully inside, square and unoccluded, the state's action (CTA or action bar)
//                is in view without scrolling, tap-target floors; on tab-bar projects the queue, match found, accept
//                and share pages show no tab bar. `stress=1` / `worst=1` (the longest names, titles and notes, 50
//                positions) run at 150 %, where the aside scrolls inside its own region and the page does not.
//   a11y         axe (WCAG 2.1 AA) in both themes on each screen's main states, plus the roles §12.5 names: the hub's
//                tablist and listbox, the strength slider's aria-valuetext, the queue's polite live status, and the
//                seconds of the queue timer and the match countdown never announced (aria-live off).
//   real routes  (E2E_P9_REAL_ROUTES=1: the devices-p9 job) signed in as member A on the real-route projects: /play, /play/online (a real search on the job's
//                socket server, left again), /join/SEEDAAA1 and /s/seedshr1 (rows written by the §6.8 dev seed through
//                the product's own code: packages/db/seed/p09-dev.ts, applied by the devices job before the run).
//
// Each demo test belongs to one device family and skips on the others, so its @demo tags name exactly the boards that
// ran (the P2/P3/P5 pattern). The device boards (V3iPhone*, V3Android*, V3iPadP*, V3iPadL*) are the desktop screens at
// another size: their states are proven with real data on desktop by the e2e specs, so docs/qa/
// design-states.overrides.json gives each a demoOnly reason.
import type { Page, TestInfo } from "@playwright/test";
import { expectNoAxeViolations } from "../a11y";
import { familyOf, type DeviceFamily } from "../game/families";
import { expectTapTargets } from "../helpers";
import { expectOneViewport, inside } from "./assertions";
import { expect, gotoStable, shellModeFor, test, waitForStable } from "./fixtures";

const STRESS_ZOOM = 1.5;
/** The real-route projects (routes.real.ts, home.spec.ts and train.spec.ts use the same five). */
const REAL_PROJECTS = new Set(["desktop-1440@100", "desktop-1440@150", "iphone@100", "iphone@125", "ipad-portrait@100"]);
/** axe runs on one desktop and one phone project (both themes); the layout checks run everywhere. */
const AXE_PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
/** The §6.8 dev seed's open challenge and live share (packages/db/seed/p09-dev.ts SEED_CHALLENGES / SEED_SHARES). */
const SEED_OPEN_CHALLENGE = "SEEDAAA1";
const SEED_LIVE_SHARE = "seedshr1";

const HUB_TABS = ["legend", "bot", "friend", "online"] as const;
const HUB_STATES = ["default", "loading", "search_empty", "creating", "error", "limit"] as const;
const QUEUE_STATES = ["initializing", "searching", "widened", "cancelling", "error", "offline", "timeout", "creating"] as const;
const MATCH_STATES = ["countdown", "ready"] as const;
const CHALLENGE_STATES = ["waiting", "copied", "joined", "expired", "cancelled", "error"] as const;
const ACCEPT_STATES = ["default", "loading", "joining", "unavailable", "already_started", "own_link", "paywalled", "logged_out"] as const;
const SHARE_STATES = ["default", "loading", "not_found", "creating", "paywalled"] as const;
const SHARE_VARIANTS = ["member", "guest", "owner", "anonymous"] as const;

type Kind = "hub" | "queue" | "match" | "challenge" | "accept" | "share";
type Route = {
  kind: Kind;
  /** The design state (the @demo tag value). */
  state: string;
  /** The hub's tab (its second enum prop). */
  tab?: (typeof HUB_TABS)[number];
  path: string;
  /** The board is part of the design on every family (the hub's preview board only beside the options). */
  board: "always" | "beside" | "none";
  /** The state's action: the first visible match must be in view without scrolling (null: a transient state). */
  action: string | null;
  /** Screens that replace the tab bar on tab-bar projects (focus screens, §4.0). */
  noTabBar: boolean;
};

const sel = (...ids: string[]) => ids.map((id) => `[data-testid="${id}"]`).join(", ");
const HUB_ACTION = sel("hub-cta", "hub-retry", "hub-limit");
const QUEUE_ACTION = sel("queue-cancel", "queue-play-bot", "queue-retry", "queue-search-here", "queue-back", "queue-return-game");
/** The challenge pages' actions: the aside's footer, or the links of a state's notice (unavailable, started, own link). */
const CHALLENGE_NOTICE_ACTIONS = "[data-rc-challenge] .ch-foot :is(a[href], button), [data-rc-challenge] :is([role='alert'], [data-testid='challenge-own']) :is(a[href], button)";
const CHALLENGE_ACTION = `${sel("challenge-copy", "challenge-new", "challenge-go", "challenge-watch", "challenge-cancel")}, ${CHALLENGE_NOTICE_ACTIONS}`;
const ACCEPT_ACTION = `${sel("challenge-accept", "challenge-signin", "challenge-trial", "challenge-watch", "challenge-in-game", "renew-primary")}, ${CHALLENGE_NOTICE_ACTIONS}`;
/** The shared position's actions: the aside foot beside the board, the bottom bar on stacked layouts (phones, iPad P). */
const SHARE_ACTION = sel("share-actions", "share-bar", "share-browse", "share-paywall", "share-marketing");

const ROUTES: Route[] = [
  ...HUB_TABS.flatMap((tab) =>
    HUB_STATES.map((state) => ({
      kind: "hub" as const,
      state,
      tab,
      path: `/dev/ui/play/hub?tab=${tab}&state=${state}`,
      // The preview board (and the skeleton's) only beside the options; tab-bar layouts show the summary card.
      board: "beside" as const,
      action: state === "loading" ? null : HUB_ACTION,
      noTabBar: false,
    })),
  ),
  // `creating` (the bot game is being made after No Opponent) is a spinner with no action by design (§4.2).
  ...QUEUE_STATES.map((state) => ({ kind: "queue" as const, state, path: `/dev/ui/play/queue?state=${state}`, board: "always" as const, action: state === "creating" ? null : QUEUE_ACTION, noTabBar: true })),
  { kind: "queue", state: "widened", path: "/dev/ui/play/queue?state=widened&merged=1", board: "always", action: QUEUE_ACTION, noTabBar: true },
  ...MATCH_STATES.map((state) => ({ kind: "match" as const, state, path: `/dev/ui/play/match?state=${state}`, board: "always" as const, action: sel("match-go"), noTabBar: true })),
  { kind: "match", state: "countdown", path: "/dev/ui/play/match?state=countdown&merged=1", board: "always", action: sel("match-go"), noTabBar: true },
  ...CHALLENGE_STATES.map((state) => ({ kind: "challenge" as const, state, path: `/dev/ui/play/challenge?state=${state}`, board: "always" as const, action: CHALLENGE_ACTION, noTabBar: false })),
  { kind: "challenge", state: "waiting", path: "/dev/ui/play/challenge?state=waiting&to=martin_k", board: "always", action: CHALLENGE_ACTION, noTabBar: false },
  ...(["0", "1"] as const).flatMap((guest) =>
    ACCEPT_STATES.map((state) => ({
      kind: "accept" as const,
      state,
      path: `/dev/ui/play/accept?state=${state}&guest=${guest}`,
      // The route skeleton draws a placeholder board (SkeletonBoard), not a position.
      board: state === "loading" ? ("none" as const) : ("always" as const),
      action: state === "loading" ? null : ACCEPT_ACTION,
      noTabBar: true,
    })),
  ),
  ...SHARE_VARIANTS.flatMap((variant) =>
    SHARE_STATES.map((state) => ({
      kind: "share" as const,
      state,
      path: `/dev/ui/play/share?state=${state}&variant=${variant}`,
      board: state === "not_found" || state === "loading" ? ("none" as const) : ("always" as const),
      action: state === "loading" ? null : SHARE_ACTION,
      noTabBar: true,
    })),
  ),
];

/** The stress variant of a route (the longest copy), run at 150 %. */
function stressPath(r: Route): string | null {
  if (r.kind === "hub") return r.state === "default" ? `${r.path}&stress=1` : null;
  if (r.kind === "accept" || r.kind === "share" || r.kind === "challenge" || r.kind === "queue" || r.kind === "match") {
    return r.path.includes("merged=1") || r.path.includes("to=") ? null : `${r.path}&worst=1`;
  }
  return null;
}

// ── Tags ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Device boards per family (docs/qa/design-states.json, P9): the hub, the queue and match found have device boards. */
const PREFIX: Record<Exclude<DeviceFamily, "desktop">, string> = {
  iphone: "V3iPhone",
  android: "V3Android",
  "ipad-portrait": "V3iPadP",
  "ipad-landscape": "V3iPadL",
};

function tagsFor(family: DeviceFamily, r: Route): string[] {
  const guest = r.path.includes("guest=1") || r.path.includes("variant=guest");
  if (family !== "desktop") {
    const p = PREFIX[family];
    if (r.kind === "hub") return [`@demo:${p}PlayHub.${r.state}`, `@demo:${p}PlayHub.${r.tab}`];
    if (r.kind === "queue") return [`@demo:${p}Queue.${r.state}`];
    if (r.kind === "match") return [`@demo:${p}MatchFound.${r.state}`];
    return [];
  }
  switch (r.kind) {
    case "hub":
      return [`@demo:V3PlayHub.${r.state}`, `@demo:V3PlayHub.${r.tab}`];
    case "queue":
      return r.state === "timeout" ? ["@demo:V3Queue.timeout", "@demo:V3NoOpponent.timeout"] : [`@demo:V3Queue.${r.state}`];
    case "match":
      return [`@demo:V3MatchFound.${r.state}`];
    case "challenge":
      return CHALLENGE_STATES.includes(r.state as never) && r.state !== "joined" ? [`@demo:V3ChallengeShare.${r.state}`] : [];
    case "accept":
      return [guest ? `@demo:V3ChallengeAcceptGuest.${r.state}` : `@demo:V3ChallengeAccept.${r.state}`];
    case "share":
      return [`@demo:V3PositionShare.${r.state}`];
  }
}

// ── Checks ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The board of the page: the game board or a static board (`data-fen`), whichever is drawn. */
const BOARD = '[data-testid="chess-board"], [data-fen]';

async function expectBoard(page: Page, what: string): Promise<void> {
  const board = page.locator(BOARD).filter({ visible: true }).first();
  await expect(board, `${what}: a board is drawn`).toBeVisible();
  const b = (await board.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(inside(b, vp.width, vp.height), `${what}: board fully inside the viewport (${JSON.stringify(b)})`).toBe(true);
  expect(Math.abs(b.width - b.height), `${what}: board is square`).toBeLessThan(1.5);
  expect(b.width, `${what}: README floor, board ≥ 200 px`).toBeGreaterThanOrEqual(200 - 0.5);
  // assertions.ts boardHits() looks for the game board only; these screens draw a static board (data-fen).
  const hits = await board.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const points = [
      [r.x + 2, r.y + 2],
      [r.right - 2, r.y + 2],
      [r.x + 2, r.bottom - 2],
      [r.right - 2, r.bottom - 2],
      [r.x + r.width / 2, r.y + r.height / 2],
    ] as const;
    return points.map(([px, py]) => {
      const top = document.elementsFromPoint(px, py).find((n) => !n.closest("[data-nextjs-toast], [data-rc-allow-overflow], nextjs-portal"));
      return !!top && (el.contains(top) || top.contains(el));
    });
  });
  expect(hits, `${what}: board corners and centre not occluded`).toEqual([true, true, true, true, true]);
}

async function expectActionInView(page: Page, selector: string, what: string): Promise<void> {
  const el = page.locator(selector).filter({ visible: true }).first();
  await expect(el, `${what}: the state's action is drawn`).toBeVisible();
  const b = (await el.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(b.x >= -1 && b.x + b.width <= vp.width + 1 && b.y >= -1 && b.y + b.height <= vp.height + 1, `${what}: the action is in view without scrolling (${JSON.stringify(b)} in ${vp.width}×${vp.height})`).toBe(true);
}

/** At 150 % the aside's region scrolls when its content is taller; the page itself never does (expectOneViewport). */
async function asideScrollsInside(page: Page, what: string): Promise<void> {
  const clipped = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("[data-rc-main] *")) {
      const cs = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 2 && cs.overflowY === "hidden" && el.clientHeight > 80 && el.querySelector("button, a[href], p")) {
        out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 2).join(".")} ${el.scrollHeight}>${el.clientHeight}`);
      }
    }
    return out;
  });
  expect(clipped, `${what}: content taller than its region must scroll there, not be clipped`).toEqual([]);
}

async function checkRoute(page: Page, r: Route, path: string): Promise<void> {
  await gotoStable(page, path);
  const mode = await shellModeFor(page);
  const what = `${path} (${mode})`;
  await expect(page.locator("[data-rc-hub], [data-rc-challenge], [data-testid='queue-screen'], [data-testid='match-found'], [data-testid='shared-position'], [data-testid='share-not-found']").first(), `${what}: the screen rendered`).toBeVisible();
  await waitForStable(page);
  await expectOneViewport(page);
  const showsBoard = r.board === "always" || (r.board === "beside" && mode !== "tabbar");
  if (showsBoard) await expectBoard(page, what);
  if (r.action) await expectActionInView(page, r.action, what);
  if (mode === "tabbar" && r.noTabBar) {
    await expect(page.locator("[data-rc-tabbar]").filter({ visible: true }), `${what}: no tab bar on a focus screen`).toHaveCount(0);
  }
  await expectTapTargets(page, { root: "[data-rc-main]" });
}

const FAMILIES: DeviceFamily[] = ["desktop", "ipad-landscape", "ipad-portrait", "iphone", "android"];

for (const family of FAMILIES) {
  test.describe(`play screens one viewport · ${family} @p9`, () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
    test.beforeEach(({}, testInfo) => {
      test.skip(familyOf(testInfo) !== family, `${family} test`);
    });
    for (const r of ROUTES) {
      test(r.path, { tag: tagsFor(family, r) }, async ({ page }) => {
        await checkRoute(page, r, r.path);
      });
      const stress = stressPath(r);
      if (stress) {
        test(stress, async ({ page }, testInfo: TestInfo) => {
          test.skip(Number(testInfo.project.metadata?.zoom ?? 1) !== STRESS_ZOOM, "the longest copy runs at 150 %");
          await checkRoute(page, r, stress);
          await asideScrollsInside(page, stress);
        });
      }
    }
  });
}

// ── Accessibility (both themes) ───────────────────────────────────────────────────────────────────────────────────
const AXE_ROUTES = [
  ...HUB_TABS.map((tab) => `/dev/ui/play/hub?tab=${tab}&state=default`),
  "/dev/ui/play/hub?tab=legend&state=search_empty",
  "/dev/ui/play/queue?state=searching",
  "/dev/ui/play/queue?state=timeout",
  "/dev/ui/play/match?state=countdown",
  "/dev/ui/play/challenge?state=waiting",
  "/dev/ui/play/accept?state=default&guest=0",
  "/dev/ui/play/accept?state=logged_out&guest=1",
  "/dev/ui/play/share?state=default&variant=member",
  "/dev/ui/play/share?state=default&variant=guest",
];

test.describe("play screens axe @p9", () => {
  for (const path of AXE_ROUTES) {
    for (const theme of ["light", "dark"] as const) {
      test(`axe ${theme} ${path}`, async ({ page }, testInfo) => {
        test.skip(!AXE_PROJECTS.has(testInfo.project.name), `axe runs on ${[...AXE_PROJECTS].join(", ")}`);
        await gotoStable(page, path);
        await expectNoAxeViolations(page, { theme });
      });
    }
  }

  test("roles: the hub's tablist, the legend listbox and the strength slider's value text", async ({ page }, testInfo) => {
    test.skip(!AXE_PROJECTS.has(testInfo.project.name), `runs on ${[...AXE_PROJECTS].join(", ")}`);
    await gotoStable(page, "/dev/ui/play/hub?tab=legend&state=default");
    await expect(page.getByRole("tablist").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByRole("tab", { name: /Legend/ }).filter({ visible: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("listbox").filter({ visible: true }).first()).toBeVisible();
    expect(await page.getByRole("option").filter({ visible: true }).count()).toBeGreaterThan(0);
    await gotoStable(page, "/dev/ui/play/hub?tab=bot&state=default");
    const slider = page.getByRole("slider").filter({ visible: true }).first();
    await expect(slider).toHaveAttribute("aria-valuetext", /^\d{3,4}, .+/);
  });

  test("the queue announces its status politely and never its seconds; the countdown is not announced each second", async ({ page }, testInfo) => {
    test.skip(!AXE_PROJECTS.has(testInfo.project.name), `runs on ${[...AXE_PROJECTS].join(", ")}`);
    await gotoStable(page, "/dev/ui/play/queue?state=searching");
    const status = page.getByTestId("queue-status");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expect(status).not.toHaveText(/\d+:\d{2}/);
    await expect(page.getByTestId("queue-elapsed")).toHaveAttribute("aria-live", "off");
    await gotoStable(page, "/dev/ui/play/match?state=countdown");
    const timers = page.getByRole("timer");
    for (const t of await timers.all()) await expect(t).toHaveAttribute("aria-live", "off");
  });
});

// ── Real routes (member A, rows written by the product) ────────────────────────────────────────────────────────────
test.describe("play real routes @p9", () => {
  async function signInA(page: Page): Promise<void> {
    const { clerkSetup } = await import("@clerk/testing/playwright");
    await clerkSetup();
    const { signIn } = await import("../../fixtures/auth");
    const email = process.env.E2E_USER_A_EMAIL;
    test.skip(!email, "E2E_USER_A_EMAIL is not set (.env.test)");
    await signIn(page, email!, process.env.E2E_USER_A_PASSWORD ?? "");
  }

  async function open(page: Page, path: string, ready: string): Promise<void> {
    const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
    expect(res?.status(), `${path} status`).toBe(200);
    await expect(page.locator(ready).first(), `${path}: ready`).toBeVisible({ timeout: 60_000 });
    await waitForStable(page);
  }

  test(
    "the hub, a real search, a seeded challenge and a seeded share fit one viewport",
    { tag: ["@state:V3PlayHub.default", "@state:V3PlayHub.online", "@state:V3iPhonePlayHub.default", "@state:V3iPhonePlayHub.online", "@state:V3iPadPPlayHub.default", "@state:V3iPadPPlayHub.online"] },
    async ({ page }, testInfo) => {
      test.skip(!REAL_PROJECTS.has(testInfo.project.name), `real routes run on ${[...REAL_PROJECTS].join(", ")}`);
      // The data and servers of the devices-p9 job (ci.yml; locally build/phase9/bin/devices.sh p9): the §6.8 dev seed,
      // member A entitled, the socket on NEXT_PUBLIC_WEBSOCKET_URL and play-hub-v3 on. Other device runs (nightly
      // devices-full) have none of them and run the demo routes only.
      test.skip(process.env.E2E_P9_REAL_ROUTES !== "1", "E2E_P9_REAL_ROUTES=1 only (the devices-p9 job's seed, socket and flags)");
      test.setTimeout(300_000);
      await signInA(page);

      // /play: the hub on the member's own data (ratings, preferences, the legend list from the database).
      await open(page, "/play?tab=online", '[data-testid="play-hub"][data-ready]');
      const mode = await shellModeFor(page);
      await expectOneViewport(page);
      if (mode !== "tabbar") await expectBoard(page, "/play");
      await expectActionInView(page, HUB_ACTION, "/play");
      await expectTapTargets(page, { root: "[data-rc-main]" });

      // /play/online: a real search on the job's socket server (A alone in a Blitz bucket), then Cancel leaves it.
      await open(page, "/play/online?tc=5%2B3&pos=start", '[data-testid="queue-screen"]');
      await expect(page.getByTestId("queue-screen")).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 60_000 });
      await expectOneViewport(page);
      await expectBoard(page, "/play/online");
      await expectActionInView(page, sel("queue-cancel"), "/play/online");
      if (mode === "tabbar") await expect(page.locator("[data-rc-tabbar]").filter({ visible: true })).toHaveCount(0);
      await page.getByTestId("queue-cancel").click();
      // Cancel goes to /play?tab=online&tc=…&pos=… (queue-machine.ts hubHref). Leave only once the hub is hydrated. (CI run
      // 53052466359, WebKit: the next page.goto was replaced by a reload of this URL. The app reloaded itself when the
      // navigation cut a chunk of Clerk's UI; lib/pwa/chunk-retry.ts isOwnChunkLoadError.)
      await page.waitForURL(/\/play\?.*tab=online/, { timeout: 30_000 });
      await expect(page.locator('[data-testid="play-hub"][data-ready]')).toBeVisible({ timeout: 30_000 });

      // /join/<code>: the dev seed's open challenge, created by a seed persona; A is a member → `default`.
      await open(page, `/join/${SEED_OPEN_CHALLENGE}`, "[data-rc-challenge]");
      await expect(page.locator("[data-rc-challenge]")).toHaveAttribute("data-state", "default");
      await expectOneViewport(page);
      await expectBoard(page, "/join");
      await expectActionInView(page, sel("challenge-accept"), "/join");

      // /s/<code>: the dev seed's live share, a member's view.
      await open(page, `/s/${SEED_LIVE_SHARE}`, '[data-testid="shared-position"]');
      await expectOneViewport(page);
      await expectBoard(page, "/s");
      await expectActionInView(page, SHARE_ACTION, "/s");
      await expectTapTargets(page, { root: "[data-rc-main]" });
    },
  );
});
