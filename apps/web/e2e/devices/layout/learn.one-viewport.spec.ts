// The P8 board screens in the device × zoom suite (phase-08 plan §12.3 "Device × zoom suite" `one-viewport.spec.ts`;
// §4 "One-viewport rule"; TST X9). @p8
//
// Tiered by playwright.devices.config.ts: PR = desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100;
// nightly = all 40 projects. The server is a build with the public Learn pages on (LEARN_PUBLIC_V3=on, the config's
// webServer env) and `learn-v3` on (FLAGS_OVERRIDE, ci.yml devices-p8), over a database the P8 catalogue pipelines
// filled (seed-content, B11, B3, the openings seed + J8, J7's published Opera lesson).
//
//   public pages  S1 /legends/positions, S2 /legends/positions/<slug> (and an unknown slug: 404, dimmed board), S10
//                 /openings/italian-game, S11 the line drill page: real rows, signed out, on every project. The board
//                 is square, ≥ 220 px, unoccluded and inside the viewport with its bars and controls; the document
//                 never scrolls; nothing escapes the viewport.
//   demo routes   /dev/ui/learn/catalogue (S1 loading, error, empty, upcoming, stress=1), /dev/ui/learn/game (S3 in
//                 check, promotion, a rejected move, the engine failing, another tab, over; stress=1 at 150 %: 120
//                 plies, 20-character names, the longest header) and /dev/ui/learn/lesson (S7 narrating, guess,
//                 resume), drawn by the real parts over real catalogue rows (the routes' headers say what is forced).
//   real routes   on REAL_PROJECTS, a pool user leased to `learn-fresh`: S3 the four practice games (study), S4
//                 Morphy's three games (desktop), S7 the Opera lesson (narrating → guess → Story), S8 its complete
//                 page after a finished run. Every write goes through the product (PLAY-1, LRN-2).
import type { Page, TestInfo } from "@playwright/test";
import { familyOf, type DeviceFamily } from "../game/families";
import { expectOneViewport, inside } from "./assertions";
import { expect, gotoStable, test, waitForStable } from "./fixtures";
import { LEARN_FAMILIES, MORPHY_GAMES, PRACTICE_GAMES, desktopTags, lessonTags, positionTags, tryGameTags } from "./learn-boards";

const STRESS_ZOOM = 1.5;
/** The real-route layer of this file (routes.real.ts's projects, plus one Android and one iPad landscape project). */
const REAL_PROJECTS = new Set(["desktop-1440@100", "desktop-1440@150", "iphone@100", "iphone@125", "ipad-portrait@100", "android@100", "ipad-landscape@100"]);
/** The longest opening name in the catalogue (plan §12.3 stress data): a real row of the openings seed. */
const LONGEST_OPENING = "Sicilian Defense: Najdorf Variation, English Attack";

const onFamily = (testInfo: TestInfo, family: DeviceFamily) => {
  const f = familyOf(testInfo);
  test.skip(f !== family, `${family} test (this project is ${f})`);
};
const zoomOf = (testInfo: TestInfo) => Number(testInfo.project.metadata?.zoom ?? 1);

/**
 * The one-viewport rule with the page's board: P1's expectOneViewport (lock mode, no document or main scroll, nothing
 * escaping the viewport) and the board checks it makes for `chess-board`, applied to the board region every P8 board
 * page draws through BoardStage (`[data-rc-board-slot]`: the game's board, the static boards of S1, S2, S10 and S11,
 * the lesson board): square, ≥ 220 px, inside the viewport, its corners and centre not covered by anything else; the
 * player bars and controls on screen.
 */
async function expectBoardViewport(page: Page, region = "[data-rc-board-slot]"): Promise<void> {
  const s = await expectOneViewport(page);
  const slot = page.locator(region).filter({ visible: true }).first();
  await expect(slot, "the page's board region").toBeVisible();
  // The board is the slot's largest square child (the slot itself may be wider than the board it centres).
  const b = await slot.evaluate((el) => {
    const cands = [el, ...el.querySelectorAll("*")].map((c) => c.getBoundingClientRect()).filter((r) => r.width >= 100 && Math.abs(r.width - r.height) < 1.5);
    const r = cands.sort((a, c) => c.width - a.width)[0] ?? el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  expect(inside(b, s.vw, s.vh), `board fully inside the viewport ${JSON.stringify(b)}`).toBe(true);
  expect(Math.abs(b.width - b.height), "board is square").toBeLessThan(1.5);
  expect(b.width, "README floor: board >= 220px").toBeGreaterThanOrEqual(220 - 0.5);
  for (const bar of s.bars) expect(inside(bar, s.vw, s.vh), "player bars and controls on screen").toBe(true);
  const hits = await slot.evaluate((el, { x, y, width, height }) => {
    const points = [
      [x + 2, y + 2],
      [x + width - 2, y + 2],
      [x + 2, y + height - 2],
      [x + width - 2, y + height - 2],
      [x + width / 2, y + height / 2],
    ] as const;
    return points.map(([px, py]) => {
      const top = document.elementsFromPoint(px, py).find((t) => !t.closest("[data-nextjs-toast], [data-rc-allow-overflow], nextjs-portal"));
      return !!top && el.contains(top);
    });
  }, b);
  expect(hits, "board corners and centre not occluded").toEqual([true, true, true, true, true]);
}

/**
 * The lesson's controls for the phase are on screen: the side panel's primary CTA and guess actions on desktop, the
 * footer transport (which replaces the tab bar) on phones and iPad portrait; every visible one inside the viewport.
 */
async function lessonControlsInView(page: Page): Promise<void> {
  const controls = page.locator('[data-testid="lesson-primary"], [data-testid="lesson-guess-actions"], [data-testid="lesson-transport"], [data-testid="lesson-transport-phone"], [data-testid="lesson-guess-cta"]').filter({ visible: true });
  await expect(controls.first(), "a lesson control is visible").toBeVisible();
  const vp = page.viewportSize()!;
  for (const b of await controls.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect))) {
    expect(b.x >= -1 && b.y >= -1 && b.x + b.width <= vp.width + 1 && b.y + b.height <= vp.height + 1, `a lesson control inside the viewport ${JSON.stringify(b)}`).toBe(true);
  }
}

/** No vertical or horizontal document scroll (pages whose board is a card or a skeleton). */
async function noDocumentScroll(page: Page, what: string): Promise<void> {
  const m = await page.evaluate(() => ({ sh: document.scrollingElement!.scrollHeight, ih: window.innerHeight, sw: document.scrollingElement!.scrollWidth, iw: document.documentElement.clientWidth }));
  expect(m.sh, `${what}: the document does not scroll vertically`).toBeLessThanOrEqual(m.ih + 1);
  expect(m.sw, `${what}: no horizontal page scroll`).toBeLessThanOrEqual(m.iw + 1);
}

/** A visible element is wholly inside the viewport. */
async function inViewport(page: Page, selector: string, what: string): Promise<void> {
  const el = page.locator(selector).filter({ visible: true }).first();
  await expect(el, `${what} visible`).toBeVisible();
  const b = (await el.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(b.x >= -1 && b.y >= -1 && b.x + b.width <= vp.width + 1 && b.y + b.height <= vp.height + 1, `${what} inside the viewport ${JSON.stringify(b)}`).toBe(true);
}

/**
 * The element is on screen and not covered or clipped: the points at its top edge, centre and bottom edge hit the
 * element itself (a pinned bar over it, or a scroll region cutting it off, makes a point hit something else; FIX-2: a
 * label half under the button bar passed a centre-only probe).
 */
async function uncovered(page: Page, selector: string, what: string): Promise<void> {
  await inViewport(page, selector, what);
  const hit = await page.locator(selector).filter({ visible: true }).first().evaluate((el) => {
    const b = el.getBoundingClientRect();
    const x = b.left + Math.min(b.width / 2, 12);
    for (const y of [b.top + 1, b.top + b.height / 2, b.bottom - 1]) {
      const at = document.elementFromPoint(x, y);
      if (!at || !(at === el || el.contains(at))) {
        return `${at?.tagName ?? "nothing"}.${at?.getAttribute("data-testid") ?? at?.className ?? ""} at y=${Math.round(y)} of ${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}×${Math.round(b.height)}`;
      }
    }
    return "";
  });
  expect(hit, `${what} is not covered or clipped`).toBe("");
}

/** The Najdorf English Attack's catalogue slug (the openings index, CAT-3 search). */
async function longestOpeningSlug(page: Page): Promise<string> {
  // CAT-3 matches a name by substring (phase-08 §8.9), so the query is a contiguous part of the name.
  const res = await page.request.get(`/api/openings?q=${encodeURIComponent("Najdorf Variation, English Attack")}`);
  expect(res.status(), "CAT-3 search").toBe(200);
  const body = (await res.json()) as { data: { slug: string; name: string }[] };
  const hit = body.data.find((o) => o.name === LONGEST_OPENING);
  expect(hit, `"${LONGEST_OPENING}" in the openings catalogue`).toBeTruthy();
  return hit!.slug;
}

for (const family of LEARN_FAMILIES) {
  test.describe(`learn board pages one viewport · ${family} @p8`, () => {
    // ── public pages (real rows, signed out) ──
    test(`S1 legend positions ${[...desktopTags(family, "state", "V3TryCatalogue.default")].join(" ")}`.trim(), async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      await gotoStable(page, "/legends/positions");
      await expect(page.getByTestId("positions-list")).toBeVisible();
      await expectBoardViewport(page);
      await inViewport(page, '[data-testid="positions-cta"], [data-testid="positions-bar-cta"]', "the Play CTA");
      // Plan S1 P/A: on a phone at least three list rows are fully visible above the pinned CTA bar (with a viewport of
      // at least 800 px CSS height; a shorter Safari viewport keeps the 200 px board floor and shows fewer).
      const vp = page.viewportSize()!;
      if (vp.width < 600 && vp.height >= 800) {
        const rows = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="positions-cta-bar"]')!.getBoundingClientRect();
          const scroller = document.querySelector('[data-testid="positions-list"]')!.closest(".rc-scroll")!;
          const outer = scroller.parentElement!.closest(".rc-scroll") ?? scroller;
          const box = outer.getBoundingClientRect();
          const bottom = Math.min(bar.top, box.bottom);
          return [...document.querySelectorAll('[data-testid="positions-list"] [role="option"]:not([hidden])')].filter((r) => {
            const b = r.getBoundingClientRect();
            return b.top >= box.top - 0.5 && b.bottom <= bottom + 0.5;
          }).length;
        });
        expect(rows, "three list rows above the CTA bar").toBeGreaterThanOrEqual(3);
      }
      // Plan S1: on a desktop at 150 % (a 960×600 viewport, side mode) the aside narrows to 300 px.
      if (vp.width >= 900 && vp.height <= 620) {
        const aside = await page.evaluate(() => document.querySelector('[data-testid="positions-browser"] .rc-stage__aside')?.getBoundingClientRect().width ?? 0);
        expect(aside, "the aside at 150 %").toBeLessThanOrEqual(301);
      }
      // FIX-2 (round-2 R2-1): in that narrow aside the list stays usable on short desktops (960×600, and 853×533 for
      // 1280×800 at 150 %): its region holds at least two full rows, and a keyboard step leaves the new option fully
      // inside the region.
      if (vp.width >= 800 && vp.height <= 620) {
        const region = () =>
          page.evaluate(() => {
            const list = document.querySelector('[data-testid="positions-list"]')!;
            const box = list.closest(".rc-scroll")!.getBoundingClientRect();
            const sel = list.querySelector('[role="option"][aria-selected="true"]')?.getBoundingClientRect();
            const rows = [...list.querySelectorAll('[role="option"]:not([hidden])')].map((r) => r.getBoundingClientRect().height);
            return { top: box.top, bottom: box.bottom, row: Math.max(...rows), sel: sel ? { top: sel.top, bottom: sel.bottom } : null };
          });
        const r0 = await region();
        expect(r0.bottom - r0.top, `the list region holds two rows ${JSON.stringify(r0)}`).toBeGreaterThanOrEqual(2 * r0.row - 1);
        await page.getByTestId("positions-list").focus();
        for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
        await expect
          .poll(async () => {
            const r = await region();
            return r.sel !== null && r.sel.top >= r.top - 1.5 && r.sel.bottom <= r.bottom + 1.5 ? "inside" : JSON.stringify(r);
          }, { timeout: 5_000 })
          .toBe("inside");
      }
    });

    test(`S2 position detail ${positionTags(family, "state", "default").join(" ")}`.trim(), async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      // KT (White to move, the hero living) and BF (Black to move: the board flipped).
      for (const slug of ["kasparov-topalov-1999", "byrne-fischer-1956"]) {
        await test.step(slug, async () => {
          await gotoStable(page, `/legends/positions/${slug}`);
          await expect(page.getByTestId("position-title")).toBeVisible();
          await expectBoardViewport(page);
          await inViewport(page, '[data-testid="position-cta"], [data-testid="position-cta-bar"]', "the Play CTA");
        });
      }
    });

    test(`S2 unknown slug ${positionTags(family, "state", "not_found").join(" ")}`.trim(), async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      const res = await page.goto("/legends/positions/no-such-position-1999");
      expect(res?.status(), "an unknown slug answers 404").toBe(404);
      await waitForStable(page);
      await noDocumentScroll(page, "not_found");
    });

    test(`S10 opening stepper ${desktopTags(family, "state", "V3OpeningDetail.default").join(" ")}`.trim(), async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      await gotoStable(page, "/openings/italian-game");
      await expect(page.getByTestId("opening-title")).toBeVisible();
      await expectBoardViewport(page);
      await inViewport(page, '[data-testid="stepper-next"]', "Next");
      // Plan S10 P/A: the move strip is readable under the board on every device (it was half under the CTA row).
      // (The strip itself: it scrolls its current move into view, so its first move may sit off its left edge.)
      await uncovered(page, '[data-testid="stepper-moves"]', "the move strip");
    });

    test("S11 line drill page", async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      await gotoStable(page, "/learn/openings/drill/italian-game");
      await expect(page.getByTestId("drill-panel").filter({ visible: true }).first()).toBeVisible();
      await expectBoardViewport(page);
      // Plan S11 P/A: the progress sits under the board, above the bottom bar (it was below the fold on phones).
      await uncovered(page, '[data-testid="drill-progress-label"]', "the drill progress");
    });

    test("stress: the longest opening name on its stepper and its drill at 150 %", async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      test.skip(zoomOf(testInfo) !== STRESS_ZOOM, "stress data runs at 150 %");
      const slug = await longestOpeningSlug(page);
      await gotoStable(page, `/openings/${slug}`);
      await expect(page.getByTestId("opening-title")).toContainText("Najdorf");
      await expectBoardViewport(page);
      const res = await page.goto(`/learn/openings/drill/${slug}`);
      // A non-curated line is still drillable when it has ≥ 4 plies; otherwise the page is 404 by design (§S11).
      if (res?.status() === 200) {
        await waitForStable(page);
        await expectBoardViewport(page);
      } else {
        expect(res?.status()).toBe(404);
      }
    });

    // ── demo routes (states a real visit cannot hold on demand) ──
    for (const state of ["loading", "error", "empty", "upcoming"] as const) {
      const tags = state === "loading" || state === "error" ? desktopTags(family, "demo", `V3TryCatalogue.${state}`) : [];
      test(`demo S1 ${state} ${tags.join(" ")}`.trim(), async ({ page }, testInfo) => {
        onFamily(testInfo, family);
        await gotoStable(page, `/dev/ui/learn/catalogue?state=${state}`);
        if (state === "loading") {
          await expect(page.getByTestId("positions-loading-board")).toBeVisible();
          await noDocumentScroll(page, state);
        } else if (state === "error") {
          await inViewport(page, '[data-testid="positions-error-retry"]', "Try Again");
          await noDocumentScroll(page, state);
        } else if (state === "empty") {
          await expect(page.getByTestId("positions-empty")).toBeVisible();
          await noDocumentScroll(page, state);
        } else {
          await expect(page.getByTestId("positions-list")).toBeVisible();
          await expectBoardViewport(page);
        }
      });
    }

    test("demo S1 stress=1 at 150 %", async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      test.skip(zoomOf(testInfo) !== STRESS_ZOOM, "stress data runs at 150 %");
      await gotoStable(page, "/dev/ui/learn/catalogue?state=default&stress=1");
      await expect(page.getByTestId("positions-list")).toBeVisible();
      await expectBoardViewport(page);
    });

    for (const state of ["study", "check", "promotion", "rejected", "engine_failed", "other_tab", "over_checkmate_win"] as const) {
      const tags = state === "check" || state === "promotion" ? tryGameTags(family, "demo", state) : [];
      test(`demo S3 ${state} ${tags.join(" ")}`.trim(), async ({ page }, testInfo) => {
        onFamily(testInfo, family);
        await gotoStable(page, `/dev/ui/learn/game?state=${state}`);
        await expect(page.getByTestId("learn-demo")).toHaveAttribute("data-demo-slug", "kasparov-topalov-1999");
        await expect(page.getByTestId("legend-game-header").or(page.getByTestId("legend-topbar-title")).first()).toBeAttached();
        await expectBoardViewport(page);
      });
    }

    test("demo S3 stress=1 at 150 %", async ({ page }, testInfo) => {
      onFamily(testInfo, family);
      test.skip(zoomOf(testInfo) !== STRESS_ZOOM, "stress data runs at 150 %");
      await gotoStable(page, "/dev/ui/learn/game?state=your_move&stress=1");
      await expectBoardViewport(page);
    });

    for (const state of ["narrating", "guess", "resume"] as const) {
      const tags = state === "resume" ? [] : lessonTags(family, "demo", state);
      test(`demo S7 ${state} ${tags.join(" ")}`.trim(), async ({ page }, testInfo) => {
        onFamily(testInfo, family);
        await gotoStable(page, `/dev/ui/learn/lesson?state=${state}`);
        await expect(page.getByTestId("lesson-player")).toHaveAttribute("data-phase", state === "guess" ? "guess" : /watch|playing|guess/);
        await expectBoardViewport(page);
        await lessonControlsInView(page);
      });
    }

    // ── real routes (a leased member) ──
    const realTags = [
      ...PRACTICE_GAMES.flatMap((g) => tryGameTags(family, "state", "study", g.key)),
      ...(family === "desktop" ? MORPHY_GAMES.map((g) => `@state:${g.board}.default`) : []),
      ...lessonTags(family, "state", "narrating"),
      ...lessonTags(family, "state", "guess"),
      ...desktopTags(family, "state", "V3LessonComplete.default"),
    ];
    // The leased persona is shared with the functional learn specs (CT X4, fixtures/lease.ts): the leasing test runs in
    // its own serial describe, as every file that leases `learn-fresh` does.
    test.describe("real routes (leased persona)", () => {
      test.describe.configure({ mode: "serial" });
      test(`real routes as learn-fresh: S3, S4, S7, S8 ${[...new Set(realTags)].join(" ")}`, async ({ page }, testInfo) => {
        onFamily(testInfo, family);
        test.skip(!REAL_PROJECTS.has(testInfo.project.name), `real routes run on ${[...REAL_PROJECTS].join(", ")}`);
        test.setTimeout(420_000);
        const { clerkSetup } = await import("@clerk/testing/playwright");
        await clerkSetup();
        const { refreshSessionClaims, signIn } = await import("../../fixtures/auth");
        const { leasePersona } = await import("../../fixtures/lease");
        const { poolEmail, poolSlot } = await import("../../fixtures/users");
        await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
        await leasePersona("learn-fresh", testInfo);
        await refreshSessionClaims(page);

        const games = [...PRACTICE_GAMES.map((g) => ({ slug: g.slug, entry: "catalogue" })), ...(family === "desktop" ? MORPHY_GAMES.map((g) => ({ slug: g.slug, entry: "legend" })) : [])];
        for (const g of games) {
          await test.step(`S3/S4 ${g.slug}`, async () => {
            await page.goto(`/play/legend/${g.slug}?entry=${g.entry}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
            await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000 });
            await expect(page.getByTestId("legend-study-card").filter({ visible: true }).first(), `${g.slug}: the study card`).toBeVisible({ timeout: 60_000 });
            await waitForStable(page);
            await expectBoardViewport(page);
            await inViewport(page, '[data-testid="study-ready"]', `${g.slug}: I'm Ready`);
          });
        }

        await test.step("S7 narrating → guess → Story", async () => {
          await page.goto("/learn/lessons/morphy-opera-game?from=legend", { waitUntil: "domcontentloaded", timeout: 90_000 });
          const player = page.getByTestId("lesson-player");
          await expect(player).toBeVisible({ timeout: 60_000 });
          await waitForStable(page);
          await expectBoardViewport(page);
          await lessonControlsInView(page);
          // Next (→) never skips a guess (TRN machine): it stops at the first checkpoint.
          for (let i = 0; i < 12 && (await player.getAttribute("data-phase")) !== "guess"; i++) await page.keyboard.press("ArrowRight");
          await expect(player).toHaveAttribute("data-phase", "guess");
          await waitForStable(page);
          await expectBoardViewport(page);
          await lessonControlsInView(page);
          const story = page.locator('[data-testid="lesson-story-icon"]:visible, [data-testid="lesson-story-toggle"]:visible').first();
          await story.click();
          await expect(page.locator('[data-testid="lesson-story-sheet"]:visible, [data-testid="lesson-story"]:visible').first()).toBeVisible();
          await noDocumentScroll(page, "story open");
          await page.keyboard.press("Escape");
        });

        await test.step("S8 lesson complete", async () => {
          // Finish the run through LRN-2 (the player's own endpoint; a run of the board's design: 2 stars) and open S8.
          const runId = crypto.randomUUID();
          const run = (version: number) => [
            { type: "start", seq: 1, resume: false, contentVersion: version },
            { type: "checkpoint", seq: 2, ply: 25, result: "first_try" },
            { type: "checkpoint", seq: 3, ply: 31, result: "hint" },
            { type: "checkpoint", seq: 4, ply: 33, result: "first_try" },
            { type: "complete", seq: 5, hints: 1, shown: 0, firstTry: 2, durationMs: 95_000 },
          ];
          await refreshSessionClaims(page);
          const url = "/api/learn/lessons/morphy-opera-game/progress";
          let res = await page.request.post(url, { data: { runId, events: run(1) } });
          if (res.status() === 409) {
            // The lesson's current content version, from the server's own content_version_mismatch answer.
            const v = ((await res.json()) as { error: { details?: { contentVersion?: number } } }).error.details?.contentVersion;
            expect(v, "409 carries the current contentVersion").toBeTruthy();
            res = await page.request.post(url, { data: { runId, events: run(v!) } });
          }
          expect(res.status(), `LRN-2 ${await res.text()}`).toBe(200);
          await gotoStable(page, `/learn/lessons/morphy-opera-game/complete?run=${runId}&from=legend`);
          await expect(page.getByTestId("lesson-complete")).toBeVisible();
          await expectBoardViewport(page, '[data-testid="lesson-complete-board"]');
          await inViewport(page, '[data-testid="lesson-complete-replay"], [data-testid="lesson-complete-next"]', "the complete page's actions");
        });
      });
    });
  });
}
