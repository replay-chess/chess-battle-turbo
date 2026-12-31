// The coach in the device × zoom suite (phase-07 plan §12.5 "Device × zoom", §4.1 one-viewport compliance; owner test
// T12; TST X9). @p7
//
// Tiered by playwright.devices.config.ts: PR = desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100;
// nightly = all 40 projects (always `next start`, never the dev URL).
//
//   demo routes  /dev/ui/coach?state=<each of the 11 states> (the real screen on the G-01 fixtures): the board and the
//                composer (the renew sheet's primary in `paywall`, the not-ready panel in `not_ready`) are inside the
//                viewport, the document never scrolls either way, and the aside or sheet does not overflow. `stress=1`
//                (three exchanges, a streaming answer, the longest names) runs on the @150 projects.
//   real route   /review/<G-01>/coach signed in as a pool user leased to `coach-member` (the persona writer's rows) on
//                desktop-1440@100/150, iphone@100/125 and ipad-portrait@100 (P1's real-route layer) and android@100
//                (nightly), with the same checks; on Chromium phones a simulated software keyboard (the visual viewport shrinks to 55 %)
//                collapses the board to a strip of 64 px or less and keeps the composer usable.
//
// Each demo test belongs to one device family and skips on the others, so its @demo tags name exactly the boards that
// ran (the P2/P3 pattern).
import type { Page, TestInfo } from "@playwright/test";
import { familyOf, type DeviceFamily } from "../game/families";
import { isChromium } from "../helpers";
import { expect, gotoStable, test } from "../layout/fixtures";
import { coachDemoTags, type CoachBoardState, type CoachDevice } from "../../fixtures/coach";

const DEMO_STATES = ["suggested", "explain", "typing", "streaming", "stopped", "error", "ratelimit", "paywall", "not_ready", "offline", "in_flight"] as const;
type DemoState = (typeof DEMO_STATES)[number];

/** The design state each demo state draws (§4.2.3 boardState()). */
const BOARD_STATE: Partial<Record<DemoState, CoachBoardState>> = {
  suggested: "suggested",
  explain: "explain",
  typing: "typing",
  streaming: "streaming",
  error: "error",
  ratelimit: "ratelimit",
  in_flight: "ratelimit",
  paywall: "paywall",
};

const FAMILY_DEVICE: Record<DeviceFamily, CoachDevice> = {
  desktop: "desktop-1440",
  iphone: "iphone",
  android: "android",
  "ipad-portrait": "ipad-portrait",
  "ipad-landscape": "ipad-landscape",
};
const FAMILIES = Object.keys(FAMILY_DEVICE) as DeviceFamily[];

/**
 * P1's real-route layer (layout/routes.real.ts) plus android@100: the simulated keyboard needs a Chromium phone (CDP and
 * a visualViewport WebKit lets a page redefine only on Chromium), and P1's layer has none.
 */
const REAL_PROJECTS = new Set(["desktop-1440@100", "desktop-1440@150", "iphone@100", "iphone@125", "ipad-portrait@100", "android@100"]);

type Geometry = {
  board: DOMRect | null;
  primary: DOMRect | null;
  panel: DOMRect | null;
  scrollH: number;
  scrollW: number;
  innerH: number;
  innerW: number;
  kbd: boolean;
};

async function geometry(page: Page, primary: string): Promise<Geometry> {
  return page.evaluate((primarySel) => {
    const rect = (sel: string) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0);
      return el ? (el.getBoundingClientRect().toJSON() as DOMRect) : null;
    };
    return {
      board: rect('[data-testid="coach-board"]'),
      primary: rect(primarySel),
      panel: rect('[data-testid="coach-panel"]'),
      scrollH: document.scrollingElement!.scrollHeight,
      scrollW: document.scrollingElement!.scrollWidth,
      innerH: innerHeight,
      innerW: innerWidth,
      kbd: document.querySelector('[data-testid="coach-root"]')?.hasAttribute("data-kbd") ?? false,
    };
  }, primary);
}

function expectInside(g: Geometry, what: string, r: DOMRect | null) {
  expect(r, `${what} is laid out`).not.toBeNull();
  expect(r!.top, `${what} top`).toBeGreaterThanOrEqual(-1);
  expect(r!.left, `${what} left`).toBeGreaterThanOrEqual(-1);
  expect(r!.bottom, `${what} bottom ≤ ${g.innerH}`).toBeLessThanOrEqual(g.innerH + 1);
  expect(r!.right, `${what} right ≤ ${g.innerW}`).toBeLessThanOrEqual(g.innerW + 1);
}

function expectOneViewport(g: Geometry, primaryName: string) {
  expectInside(g, "the board", g.board);
  expectInside(g, primaryName, g.primary);
  if (g.panel) expect(g.panel.right, "the aside / sheet does not overflow").toBeLessThanOrEqual(g.innerW + 1);
  expect(g.scrollH, "no document scroll").toBeLessThanOrEqual(g.innerH + 1);
  expect(g.scrollW, "no horizontal scroll").toBeLessThanOrEqual(g.innerW + 1);
}

function primaryOf(state: DemoState): { sel: string; name: string } {
  if (state === "paywall") return { sel: '[data-testid="renew-primary"]', name: "renew-primary" };
  if (state === "not_ready") return { sel: '[data-testid="coach-not-ready"]', name: "coach-not-ready" };
  return { sel: '[data-testid="coach-composer"]', name: "coach-composer" };
}

/** The software keyboard: the visual viewport shrinks to 55 % of the layout height (Playwright has no OSK). */
async function openKeyboard(page: Page) {
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    const h = Math.round(document.documentElement.clientHeight * 0.55);
    Object.defineProperty(vv, "height", { configurable: true, get: () => h });
    vv.dispatchEvent(new Event("resize"));
  });
}

/** States the demo plays out in time (a scripted stream, two 409s then the answer): read while they last. */
const TRANSIENT: ReadonlySet<DemoState> = new Set(["streaming", "in_flight"]);

async function readyDemo(page: Page, path: string, state?: DemoState) {
  if (state && TRANSIENT.has(state)) {
    // The script starts on load and ends within seconds: no network-idle wait, the state is read as it happens.
    const res = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(res?.status(), `${path} status`).toBe(200);
    await page.evaluate(() => document.fonts.ready);
  } else {
    await gotoStable(page, path);
  }
  await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 30_000 });
}

for (const family of FAMILIES) {
  for (const state of DEMO_STATES) {
    const board = BOARD_STATE[state];
    test(`coach ${family} ${state} @p7`, { tag: board ? coachDemoTags(FAMILY_DEVICE[family], board) : [] }, async ({ page }, testInfo: TestInfo) => {
      test.skip(familyOf(testInfo) !== family, `${family} only`);
      await readyDemo(page, `/dev/ui/coach?state=${state}`, state);
      if (board) await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", board, { timeout: TRANSIENT.has(state) ? 5_000 : 10_000 });
      const p = primaryOf(state);
      expectOneViewport(await geometry(page, p.sel), p.name);
    });
  }

  test(`coach ${family} stress=1 at 150 % @p7`, async ({ page }, testInfo: TestInfo) => {
    test.skip(familyOf(testInfo) !== family, `${family} only`);
    test.skip(!testInfo.project.name.endsWith("@150"), "stress runs on the @150 projects");
    await readyDemo(page, "/dev/ui/coach?state=streaming&stress=1&history=3");
    expectOneViewport(await geometry(page, '[data-testid="coach-composer"]'), "coach-composer");
  });
}

test("coach real route /review/<G-01>/coach as coach-member @p7", async ({ page }, testInfo) => {
  test.skip(!REAL_PROJECTS.has(testInfo.project.name), "P1's real-route layer");
  test.setTimeout(180_000);
  const { clerkSetup } = await import("@clerk/testing/playwright");
  await clerkSetup();
  const { signIn } = await import("../../fixtures/auth");
  const { leasePersona } = await import("../../fixtures/lease");
  const { poolEmail, poolSlot } = await import("../../fixtures/users");
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("coach-member", testInfo);
  const { PrismaClient } = await import("@repo/db");
  const { e2eDatabaseUrl } = await import("../../specs/review/_lib/review");
  const db = new PrismaClient({ datasourceUrl: e2eDatabaseUrl() });
  let ref: string;
  try {
    const rows = await db.$queryRaw<{ ref: string }[]>`
      SELECT g."referenceId" AS ref FROM games g JOIN users u ON u.id IN (g."creatorId", g."opponentId")
      WHERE u.email = ${poolEmail(poolSlot(testInfo.parallelIndex, 0))} ORDER BY g."createdAt" ASC LIMIT 1`;
    ref = rows[0]!.ref;
  } finally {
    await db.$disconnect();
  }
  await gotoStable(page, `/review/${ref}/coach?ply=36`);
  await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested", { timeout: 30_000 });
  expectOneViewport(await geometry(page, '[data-testid="coach-composer"]'), "coach-composer");

  const phone = familyOf(testInfo) === "iphone" || familyOf(testInfo) === "android";
  if (phone && isChromium(testInfo)) {
    const input = page.getByTestId("coach-input").filter({ visible: true }).first();
    if (!(await input.isVisible().catch(() => false))) await page.getByTestId("coach-sheet-toggle").click();
    await page.getByTestId("coach-input").filter({ visible: true }).first().focus();
    await openKeyboard(page);
    await expect.poll(async () => (await geometry(page, '[data-testid="coach-composer"]')).kbd, { timeout: 5_000 }).toBe(true);
    await page.waitForTimeout(400);
    const g = await geometry(page, '[data-testid="coach-input"]');
    expect(g.board?.height ?? 0, "the keyboard collapses the board to a strip").toBeLessThanOrEqual(64);
    // The composer keeps its place at the bottom of the layout viewport and stays usable; on a phone the browser pans
    // the visual viewport to the focused box (a real keyboard; this simulation only shrinks visualViewport.height).
    expectInside(g, "the composer", g.primary);
    const box = page.getByTestId("coach-input").filter({ visible: true }).first();
    await expect(box).toBeFocused();
    await box.fill("Is my king safe?");
    await expect(box).toHaveValue("Is my king safe?");
  }
});
