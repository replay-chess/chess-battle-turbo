// Layout findings of the 2026-12-15 staging passes (build 5b40efe0), fix round 4, on the demo routes:
//   home        /home between 600 and 1023 px wide and 600–1100 px tall (QA 768 × 723: "CONTINUE · TODAY" over the
//               greeting, the Continue text in a 116 px column, "Review 7 · About 5 min" and "Quick Match · 5+3" out of
//               their buttons, tile labels overlapping): no text over other text, no text outside its button or card,
//               the document never scrolls, and the two-column layout never cuts its content (one column scrolls in
//               the page's own region)
//   queue       one board through every queue state (QA: 499 → 367 at 768 × 723 and 471 → 331 at 500 × 723 on "No
//               Opponent Found"), the state's heading and primary action on screen inside the card (QA: "Finding an
//               Opponent" cut at 500 × 723), the card inside its own area, no page scroll
//   panels      the stage's aside in stack mode: the study card's I'm Ready on screen without scrolling (QA 500 × 723:
//               117 px down a 64 px panel), a draw offer's Accept / Decline, the promotion picker and the resign
//               sheet reachable, the board unchanged by the study; a window under 500 px tall opens the result in its
//               sheet and covers no button (QA 500 × 463: "More below" under the player chip)
//   touch       every interactive element of the visited touch screens has a ≥ 44 × 44 px hit area (QA m6)
//   truncation  Back keeps its label ("M…" for My Games), the lesson keeps "· Challenge 1/3", the coach's labels are
//               whole at 360 and 1024, the sidebar name has its whole text as a tooltip (QA m7)
//   boards      the puzzle and Mistake Bank boards are the bot and lesson boards' size at 1024 × 768 and 1280 × 720 (m8)
// Each test runs on one project (the others skip).
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "./fixtures";
import { expectTextFits } from "./text-fit";
import { expectTouchTargets } from "./touch-targets";

const DESKTOP = "desktop-1440@100"; // a desktop browser window, as QA's: fine pointer, any size
const PHONE = "iphone@100";
const SAFARI = "iphone-safari@100";
const ANDROID = "android@100";
const TABLET = "ipad-portrait@100";
const IPAD_L = "ipad-landscape@100";

type Size = { width: number; height: number };
type Box = { x: number; y: number; width: number; height: number };

const sz = (s: Size) => `${s.width}×${s.height}`;

async function boardBox(page: Page): Promise<Box> {
  const board = page.locator("[data-rc-board-slot]").filter({ visible: true }).first();
  await expect(board).toBeVisible();
  return (await board.boundingBox())!;
}

async function pageScrolls(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const se = document.scrollingElement!;
    const main = document.querySelector("[data-rc-main]");
    if (se.scrollHeight > innerHeight + 1) return `document ${se.scrollHeight} > ${innerHeight}`;
    if (se.scrollWidth > innerWidth + 1) return `document ${se.scrollWidth} wide > ${innerWidth}`;
    if (main && main.scrollHeight > main.clientHeight + 1) return `main ${main.scrollHeight} > ${main.clientHeight}`;
    return null;
  });
}

/**
 * The element is wholly on screen as it is now (no scrolling): inside the viewport and inside every clipping ancestor,
 * and a tap at its centre lands on it. Returns why not, or null.
 */
async function notShown(page: Page, selector: string): Promise<string | null> {
  const el = page.locator(selector).filter({ visible: true }).first();
  if ((await el.count()) === 0) return `${selector}: not rendered`;
  return el.evaluate((n) => {
    const r = n.getBoundingClientRect();
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return `outside the viewport (${Math.round(r.top)}–${Math.round(r.bottom)} of ${innerHeight})`;
    for (let a = n.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const c = a.getBoundingClientRect();
      if (r.left < c.left - 0.5 || r.top < c.top - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5)
        return `cut by ${a.getAttribute("data-testid") ?? a.className} (${Math.round(r.top)}–${Math.round(r.bottom)} in ${Math.round(c.top)}–${Math.round(c.bottom)})`;
    }
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(hit === n || n.contains(hit))) return `covered by ${hit ? hit.getAttribute("data-testid") ?? hit.className : "nothing"}`;
    return null;
  });
}

// ── 1. Home between 600 and 1023 px wide ──────────────────────────────────────────────────────────────────────────
const HOME_SIZES: Size[] = [
  { width: 600, height: 800 },
  { width: 700, height: 900 },
  { width: 768, height: 723 },
  { width: 768, height: 1024 },
  { width: 820, height: 1180 },
  { width: 900, height: 700 },
  { width: 1000, height: 700 },
  { width: 1023, height: 600 },
  { width: 960, height: 1100 },
];
const HOME_PRIMARY: Record<string, string> = {
  "state=populated": '[data-testid="home-start-review"]',
  "state=nothing_due": '[data-testid="home-start-review"]',
  "state=new_user": '[data-testid="home-start-legend"]',
  "stress=1": '[data-testid="home-start-review"]',
};

for (const project of [DESKTOP, TABLET]) {
  test(`home at 600–1023 px wide: no text over text or out of its box, no page scroll, nothing cut (${project})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    test.setTimeout(240_000);
    for (const size of HOME_SIZES) {
      await page.setViewportSize(size);
      for (const [q, primary] of Object.entries(HOME_PRIMARY)) {
        const what = `${sz(size)} ${q}`;
        await gotoStable(page, `/dev/ui/home?${q}`);
        await expect(page.getByTestId("home")).toBeVisible();
        await expectTextFits(page, what, '[data-testid="home"]');
        expect(await pageScrolls(page), `${what}: the page does not scroll`).toBeNull();
        const m = await page.evaluate(() => {
          const grid = document.querySelector(".hm-grid")!;
          const hm = document.querySelector(".hm-root > .hm")!;
          // a grid resolves its tracks to px ("656px 300px"); the phone layout is a flex column
          const gs = getComputedStyle(grid);
          return { cols: gs.display === "grid" ? gs.gridTemplateColumns.trim().split(/\s+/).length : 1, sh: hm.scrollHeight, ch: hm.clientHeight, oy: getComputedStyle(hm).overflowY };
        });
        // two columns: lock mode, nothing hidden under the fold; one column: the page's own region scrolls instead
        // nothing cut: the page's region holds its content or scrolls (one column always may; two columns only under the
        // longest copy or on a window under 700 px tall)
        expect(m.sh <= m.ch + 1 || m.oy === "auto", `${what}: ${m.cols} column(s), nothing cut (${m.sh} in ${m.ch}, ${m.oy})`).toBe(true);
        // (a touch device's larger targets need more than 600 px for the new member's Start-here card: its region scrolls)
        if (m.cols === 2 && !q.startsWith("stress") && size.height >= 700) expect(m.sh, `${what}: two columns fit the page`).toBeLessThanOrEqual(m.ch + 1);
        const p = page.locator(primary).filter({ visible: true }).first();
        await p.scrollIntoViewIfNeeded();
        expect(await notShown(page, primary), `${what}: the primary is reachable`).toBeNull();
      }
    }
  });
}

// ── 2. The queue: one board through every state ──────────────────────────────────────────────────────────────────
const QUEUE_SIZES: { project: string; size: Size }[] = [
  { project: DESKTOP, size: { width: 500, height: 723 } },
  { project: DESKTOP, size: { width: 768, height: 723 } },
  { project: DESKTOP, size: { width: 1024, height: 768 } },
  { project: DESKTOP, size: { width: 1440, height: 738 } },
  { project: PHONE, size: { width: 360, height: 800 } },
  // iPhone Safari with its toolbar: no safe-area insets in that viewport (the iphone project's 59/34 px are the
  // full-screen ones)
  { project: SAFARI, size: { width: 393, height: 659 } },
  { project: PHONE, size: { width: 430, height: 932 } },
  { project: PHONE, size: { width: 844, height: 390 } },
  { project: TABLET, size: { width: 768, height: 1024 } },
  { project: TABLET, size: { width: 820, height: 1180 } },
  { project: TABLET, size: { width: 1180, height: 820 } },
];
const QUEUE_STATES: { name: string; path: string; heading: string; action: string }[] = [
  { name: "searching", path: "/dev/ui/play/queue?state=searching", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-cancel"]' },
  { name: "widened", path: "/dev/ui/play/queue?state=widened", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-cancel"]' },
  { name: "timeout", path: "/dev/ui/play/queue?state=timeout", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-play-bot"]' },
  { name: "error", path: "/dev/ui/play/queue?state=error", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-retry"]' },
  { name: "error in_game", path: "/dev/ui/play/queue?state=error&variant=in_game", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-actions"] :is(a, button)' },
  { name: "error rate_limited", path: "/dev/ui/play/queue?state=error&variant=rate_limited", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-retry"]' },
  { name: "offline", path: "/dev/ui/play/queue?state=offline&offline_action=1", heading: '[data-testid="queue-card"] h1', action: '[data-testid="queue-offline-action"]' },
  { name: "match found", path: "/dev/ui/play/match?state=countdown", heading: '[data-testid="match-opponent"]', action: '[data-testid="match-go"]' },
];

for (const { project, size } of QUEUE_SIZES) {
  test(`queue at ${sz(size)}: one board through every state, heading and action on screen inside the card`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    await gotoStable(page, "/dev/ui/game?state=your_move");
    const game = await boardBox(page);
    for (const st of QUEUE_STATES) {
      const what = `${sz(size)} ${st.name}`;
      await gotoStable(page, st.path);
      const b = await boardBox(page);
      expect(Math.abs(b.width - game.width), `${what}: board ${b.width} vs the game's ${game.width}`).toBeLessThanOrEqual(4);
      expect(Math.abs(b.y - game.y), `${what}: board top ${b.y} vs the game's ${game.y}`).toBeLessThanOrEqual(4);
      expect(await pageScrolls(page), `${what}: the page does not scroll`).toBeNull();
      expect(await notShown(page, st.heading), `${what}: the heading is whole on screen`).toBeNull();
      expect(await notShown(page, st.action), `${what}: the primary action is whole on screen`).toBeNull();
      const inside = await page.evaluate(() => {
        const side = document.querySelector(".qu-side")?.getBoundingClientRect();
        const aside = document.querySelector("[data-rc-aside]")?.getBoundingClientRect();
        return !!side && !!aside && side.top >= aside.top - 1 && side.bottom <= aside.bottom + 1;
      });
      expect(inside, `${what}: the card stays inside its own area`).toBe(true);
    }
  });
}

// ── 3. The stage's aside in stack mode ──────────────────────────────────────────────────────────────────────────
const PANEL_SIZES: { project: string; size: Size }[] = [
  { project: DESKTOP, size: { width: 500, height: 723 } },
  { project: DESKTOP, size: { width: 500, height: 600 } },
  { project: DESKTOP, size: { width: 768, height: 723 } },
  { project: SAFARI, size: { width: 393, height: 659 } },
  { project: PHONE, size: { width: 390, height: 844 } },
  { project: PHONE, size: { width: 360, height: 800 } },
  { project: TABLET, size: { width: 768, height: 1024 } },
];

for (const { project, size } of PANEL_SIZES) {
  test(`stack panels at ${sz(size)}: I'm Ready, offers and resign reachable; the study keeps the board`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    for (const [play, study] of [
      ["/dev/ui/learn/game?state=your_move", "/dev/ui/learn/game?state=study"],
      ["/dev/ui/game?state=your_move", "/dev/ui/game?state=study"],
    ] as const) {
      await gotoStable(page, play);
      const inPlay = await boardBox(page);
      await gotoStable(page, study);
      const what = `${sz(size)} ${study}`;
      expect(await notShown(page, '[data-testid="study-ready"]'), `${what}: I'm Ready on screen without scrolling`).toBeNull();
      expect(await notShown(page, '[data-testid="study-countdown"]'), `${what}: the countdown on screen`).toBeNull();
      const b = await boardBox(page);
      // The study keeps the board where the stage leaves its 64 px strip (> 620 px tall); a shorter stage folds the
      // strip to 0 in play, and the study row takes those 64 px from the board (the result card's rule: the panel
      // that asks for an answer gets its room), never under the 220 px floor.
      const stageH = await page.locator(".rc-stage").first().evaluate((el) => el.getBoundingClientRect().height);
      if (stageH > 620) expect(Math.abs(b.width - inPlay.width), `${what}: board ${b.width} = in play ${inPlay.width}`).toBeLessThanOrEqual(4);
      else expect(b.width, `${what}: board ${b.width} ≥ in play ${inPlay.width} − 64, ≥ 220`).toBeGreaterThanOrEqual(Math.max(inPlay.width - 64 - 1, 219));
      expect(await pageScrolls(page), `${what}: no page scroll`).toBeNull();
    }
    await gotoStable(page, "/dev/ui/game?state=draw_received");
    for (const id of ["accept-draw", "decline-draw"]) expect(await notShown(page, `[data-testid="${id}"]`), `${sz(size)} draw offer: ${id}`).toBeNull();
    // (The promotion picker opens over the board, not in the aside: game/tap-to-move.spec.ts measures it.)
    await gotoStable(page, "/dev/ui/game?state=resign_confirm");
    for (const id of ["keep-playing-button", "confirm-resign-button"]) expect(await notShown(page, `[data-testid="${id}"]`), `${sz(size)} resign: ${id}`).toBeNull();
  });
}

// A window under 500 px tall: the result opens in its sheet, and no button on screen is under something else.
for (const { project, size } of [
  { project: DESKTOP, size: { width: 500, height: 463 } },
  { project: DESKTOP, size: { width: 700, height: 440 } },
]) {
  test(`result at ${sz(size)}: the sheet opens by itself and covers no button`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    for (const path of ["/dev/ui/learn/game?state=over_resign_loss", "/dev/ui/game?state=over_checkmate_win&mode=bot", "/dev/ui/game?state=over_resign_loss"]) {
      await gotoStable(page, path);
      const sheet = page.locator('[data-testid="zone-result-sheet"]');
      const what = `${sz(size)} ${path}`;
      const folded = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="result-sheet-button"]');
        return !!b && getComputedStyle(b).display !== "none";
      });
      if (folded) await expect(sheet, `${what}: the Result sheet is open`).toBeVisible();
      const covered = await page.evaluate(() => {
        const modal = document.querySelector('[role="dialog"]');
        const scope = modal ?? document.body;
        const out: string[] = [];
        for (const el of scope.querySelectorAll<HTMLElement>("button, a[href]")) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || el.closest("[inert], [aria-hidden='true']")) continue;
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
          // only buttons that are drawn here (a clipped one is not on screen to be covered)
          let clipped = false;
          for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
            const s = getComputedStyle(a);
            if (s.overflowX === "visible" && s.overflowY === "visible") continue;
            const c = a.getBoundingClientRect();
            if (cx < c.left || cx > c.right || cy < c.top || cy > c.bottom) clipped = true;
          }
          if (clipped || getComputedStyle(el).visibility === "hidden") continue;
          const hit = document.elementFromPoint(cx, cy);
          if (!hit || !(hit === el || el.contains(hit))) out.push(`${el.getAttribute("data-testid") ?? el.textContent?.trim().slice(0, 24)} under ${hit?.getAttribute("data-testid") ?? hit?.className}`);
        }
        return out;
      });
      expect(covered, `${what}: buttons under something else`).toEqual([]);
    }
  });
}

// ── 10. Touch targets on the touch layouts ─────────────────────────────────────────────────────────────────────
const TOUCH_ROUTES: { path: string; projects: string[]; consent?: boolean }[] = [
  { path: "/dev/ui/home?state=populated", projects: [PHONE, ANDROID] },
  { path: "/dev/ui/play/hub?tab=friend&state=default", projects: [PHONE, ANDROID] },
  { path: "/dev/ui/game?state=your_move", projects: [PHONE, ANDROID] },
  { path: "/dev/ui/learn/game?state=your_move", projects: [PHONE, ANDROID, IPAD_L] },
  { path: "/legends/paul-morphy", projects: [PHONE, ANDROID] },
  { path: "/openings/italian-game", projects: [PHONE, ANDROID] },
  { path: "/learn/openings/drill/italian-game", projects: [PHONE, ANDROID] },
  { path: "/blog/morphy-anderssen-kings-gambit-rook-invasion", projects: [PHONE, ANDROID] },
  { path: "/p11-unknown-page-r4", projects: [PHONE, ANDROID, TABLET] },
  { path: "/", projects: [PHONE, ANDROID], consent: false },
];
for (const consent of [true, false]) {
  test.describe(`touch targets${consent ? "" : " with the consent bar"}`, () => {
    test.use({ deviceConsent: consent });
    for (const r of TOUCH_ROUTES.filter((x) => (x.consent ?? true) === consent)) {
      test(`${r.path}: every hit area ≥ 44 × 44 px`, async ({ page }, testInfo) => {
        test.skip(!r.projects.includes(testInfo.project.name), `runs on ${r.projects.join(", ")}`);
        const res = await page.goto(r.path);
        expect([200, 404], `${r.path} status`).toContain(res?.status());
        await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        if (!consent) await expect(page.getByRole("button", { name: /preferences/i }).first()).toBeVisible();
        await expectTouchTargets(page, `${testInfo.project.name} ${r.path}`);
      });
    }
  });
}

// ── 11. Truncation and board sizes ──────────────────────────────────────────────────────────────────────────────
for (const width of [360, 390]) {
  test(`${width} px: Back keeps its label; the lesson keeps "· Challenge n/3"; the coach's labels are whole`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== PHONE, `runs on ${PHONE}`);
    await page.setViewportSize({ width, height: 800 });
    for (const path of ["/dev/ui/review?state=summary", "/dev/ui/learn/lesson?state=guess", "/dev/ui/learn/game?state=your_move"]) {
      await gotoStable(page, path);
      const label = page.getByTestId("shell-back").locator("span").last();
      const cut = await label.evaluate((el) => ({ text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth }));
      expect(cut.sw, `${width} ${path}: Back "${cut.text}" whole (${cut.sw} in ${cut.cw})`).toBeLessThanOrEqual(cut.cw + 1);
    }
    await gotoStable(page, "/dev/ui/learn/lesson?state=guess");
    const t = await page.getByTestId("lesson-topbar-title").evaluate((el) => {
      const ch = el.querySelector(".ls-topbar__ch")!;
      const name = el.querySelector(".ls-topbar__name")!;
      return { ch: ch.scrollWidth <= ch.clientWidth + 1, name: name.clientWidth, nameFull: name.scrollWidth };
    });
    expect(t.ch, `${width}: "· Challenge n/3" whole`).toBe(true);
    expect(t.name, `${width}: the lesson's name keeps room (${t.name} of ${t.nameFull} px)`).toBeGreaterThanOrEqual(Math.min(t.nameFull, 60) - 1);
    await gotoStable(page, "/dev/ui/coach?state=suggested");
    const labels = await page.locator("[data-rc-coach] .co-labels > span").evaluateAll((els) =>
      els.filter((e) => e.getClientRects().length > 0).map((e) => ({ text: e.textContent, cut: e.scrollWidth > e.clientWidth + 1 })),
    );
    expect(labels.filter((l) => l.cut), `${width}: coach labels cut`).toEqual([]);
  });
}

test("1024 × 768: the coach's labels are whole; the sidebar name carries its whole text at 1440", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`);
  await page.setViewportSize({ width: 1024, height: 768 });
  await gotoStable(page, "/dev/ui/coach?state=suggested");
  const labels = await page.locator("[data-rc-coach] .co-labels > span").evaluateAll((els) =>
    els.filter((e) => e.getClientRects().length > 0).map((e) => ({ text: e.textContent, cut: e.scrollWidth > e.clientWidth + 1 })),
  );
  expect(labels.filter((l) => l.cut), "1024: coach labels cut").toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoStable(page, "/dev/ui/shell?user=member");
  const name = page.getByTestId("shell-me-name");
  await expect(name).toHaveAttribute("title", ((await name.textContent()) ?? "").trim());
});

for (const size of [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
]) {
  test(`${sz(size)}: the puzzle and Mistake Bank boards are the bot and lesson boards' size`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`);
    await page.setViewportSize(size);
    const widths: Record<string, number> = {};
    for (const [name, path] of [
      ["bot", "/dev/ui/game?state=your_move&mode=bot"],
      ["lesson", "/dev/ui/learn/lesson?state=guess"],
      ["puzzle", "/dev/ui/train/puzzles?state=solve"],
      ["bank card", "/dev/ui/train/runner?state=solve"],
    ] as const) {
      await gotoStable(page, path);
      widths[name] = Math.round((await boardBox(page)).width);
    }
    // the lesson has the trainer's label bars; the bot game's player bars are 12 px taller, which only shows where the
    // height (not the width) sets the board (1280 × 720)
    for (const name of ["puzzle", "bank card"]) {
      expect(Math.abs(widths[name]! - widths.lesson!), `${sz(size)} ${name} vs lesson (${JSON.stringify(widths)})`).toBeLessThanOrEqual(4);
      expect(Math.abs(widths[name]! - widths.bot!), `${sz(size)} ${name} vs bot (${JSON.stringify(widths)})`).toBeLessThanOrEqual(12);
    }
  });
}
