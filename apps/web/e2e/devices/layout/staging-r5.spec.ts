// Layout findings of the 2026-12-16 staging passes (build 25cc9be2), fix round 5, on the demo routes:
//   queue     every queue state's PRIMARY ACTIONS (all of them: No Opponent Found's Play Against Bot, Try Again and Back
//             to Play) wholly on screen without scrolling, with the state's heading (QA 592 × 723 and 768 × 723: Try
//             Again and Back to Play below a 119–127 px scroller) (F3)
//   boards    one stage sizing rule: the bot game, queue, puzzle, Mistake Bank card, lesson and legend practice boards
//             are the same size at 1024 × 600, 1024 × 723, 1024 × 768, 1280 × 720 and 1440 × 800 (QA 1024 × 723: the
//             puzzle and bank boards 550 px, the bot and queue boards 583) (F4)
//   phone     a draw offer's Accept / Decline ≥ 44 px tall at 390; the legend game's top bar title fits the 44 px bar
//             at 360 in two single lines; a player bar keeps at least 8 characters of the name; the consent bar's
//             Preferences has a ≥ 44 × 44 px hit area on a touch screen (F12, F15)
// Each test runs on one project (the others skip).
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "./fixtures";

const DESKTOP = "desktop-1440@100";
const PHONE = "iphone@100";
const TABLET = "ipad-portrait@100";

type Size = { width: number; height: number };
const sz = (s: Size) => `${s.width}×${s.height}`;

/** Why the element is not wholly on screen as it is (viewport, every clipping ancestor, a tap at its centre), or null. */
async function notShown(page: Page, selector: string, nth = 0): Promise<string | null> {
  const el = page.locator(selector).filter({ visible: true }).nth(nth);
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

async function boardWidth(page: Page): Promise<number> {
  const board = page.locator("[data-rc-board-slot]").filter({ visible: true }).first();
  await expect(board).toBeVisible();
  return Math.round((await board.boundingBox())!.width);
}

// ── F3. Queue: every state's primary actions on screen ──────────────────────────────────────────────────────────
const QUEUE_SIZES: { project: string; size: Size }[] = [
  { project: DESKTOP, size: { width: 592, height: 723 } },
  { project: DESKTOP, size: { width: 768, height: 723 } },
  { project: DESKTOP, size: { width: 500, height: 723 } },
  { project: DESKTOP, size: { width: 1024, height: 768 } },
  { project: DESKTOP, size: { width: 1440, height: 738 } },
  { project: PHONE, size: { width: 360, height: 800 } },
  { project: TABLET, size: { width: 768, height: 1024 } },
];
/** The 8 queue states (queue-machine QUEUE_STATES; error with its variants, matched is the match-found screen). */
const QUEUE_STATES: { name: string; path: string; actions: string[] }[] = [
  // QA's case first: No Opponent Found's three actions
  { name: "timeout", path: "/dev/ui/play/queue?state=timeout", actions: ['[data-testid="queue-play-bot"]', '[data-testid="queue-retry"]', '[data-testid="queue-back"]'] },
  { name: "initializing", path: "/dev/ui/play/queue?state=initializing", actions: ['[data-testid="queue-cancel"]'] },
  { name: "searching", path: "/dev/ui/play/queue?state=searching", actions: ['[data-testid="queue-cancel"]'] },
  { name: "widened", path: "/dev/ui/play/queue?state=widened", actions: ['[data-testid="queue-cancel"]'] },
  { name: "cancelling", path: "/dev/ui/play/queue?state=cancelling", actions: ['[data-testid="queue-back"]'] },
  { name: "error", path: "/dev/ui/play/queue?state=error", actions: ['[data-testid="queue-retry"]'] },
  { name: "error in_game", path: "/dev/ui/play/queue?state=error&variant=in_game", actions: ['[data-testid="queue-back"]'] },
  { name: "error rate_limited", path: "/dev/ui/play/queue?state=error&variant=rate_limited", actions: ['[data-testid="queue-retry"]'] },
  { name: "offline", path: "/dev/ui/play/queue?state=offline&offline_action=1", actions: ['[data-testid="queue-offline-action"]', '[data-testid="queue-back"]'] },
];

for (const { project, size } of QUEUE_SIZES) {
  test(`queue at ${sz(size)}: every state's primary actions fully in view, with its heading`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    for (const st of QUEUE_STATES) {
      const what = `${sz(size)} ${st.name}`;
      await gotoStable(page, st.path);
      expect(await notShown(page, '[data-testid="queue-card"] h1'), `${what}: the heading is whole on screen`).toBeNull();
      for (const a of st.actions) expect(await notShown(page, a), `${what}: ${a} is whole on screen`).toBeNull();
    }
  });
}

// ── F4. One board size on every board screen ────────────────────────────────────────────────────────────────────
const BOARD_SIZES: Size[] = [
  { width: 1024, height: 600 },
  { width: 1024, height: 723 },
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1440, height: 800 },
];
const BOARD_SCREENS = [
  ["bot game", "/dev/ui/game?state=your_move&mode=bot"],
  ["queue", "/dev/ui/play/queue?state=searching"],
  ["puzzle", "/dev/ui/train/puzzles?state=solve"],
  ["bank card", "/dev/ui/train/runner?state=solve"],
  ["lesson", "/dev/ui/learn/lesson?state=guess"],
  ["legend practice", "/dev/ui/learn/game?state=your_move"],
] as const;

for (const size of BOARD_SIZES) {
  test(`${sz(size)}: the bot, queue, puzzle, Mistake Bank, lesson and legend boards are one size`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`);
    await page.setViewportSize(size);
    const widths: Record<string, number> = {};
    for (const [name, path] of BOARD_SCREENS) {
      await gotoStable(page, path);
      widths[name] = await boardWidth(page);
    }
    const all = Object.values(widths);
    expect(Math.max(...all) - Math.min(...all), `${sz(size)}: ${JSON.stringify(widths)}`).toBeLessThanOrEqual(1);
  });
}

// ── F12. Phone details ───────────────────────────────────────────────────────────────────────────────────────────
test("390: a draw offer's Accept and Decline are at least 44 px tall", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== PHONE, `runs on ${PHONE}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, "/dev/ui/game?state=draw_received");
  for (const id of ["accept-draw", "decline-draw"]) {
    const b = await page.locator(`[data-testid="${id}"]`).filter({ visible: true }).first().boundingBox();
    expect(b, id).not.toBeNull();
    expect(b!.height, `${id} height`).toBeGreaterThanOrEqual(44);
  }
});

for (const width of [360, 390]) {
  test(`${width}: the legend game's top bar title fits the bar in two single lines; names keep 8 characters`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== PHONE, `runs on ${PHONE}`);
    await page.setViewportSize({ width, height: 800 });
    await gotoStable(page, "/dev/ui/learn/game?state=your_move&slug=opera-game");
    const t = page.getByTestId("legend-topbar-title");
    await expect(t).toBeVisible();
    const m = await t.evaluate((el) => {
      const bar = el.closest("header, [data-rc-topbar], .rc-vs__top") ?? el.parentElement!;
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const lines = [...el.children].map((c) => {
        const cr = c.getBoundingClientRect();
        return { h: Math.round(cr.height), lh: parseFloat(getComputedStyle(c).lineHeight) || 16, text: c.textContent };
      });
      return { top: r.top, bottom: r.bottom, barTop: b.top, barBottom: b.bottom, lines, title: el.getAttribute("title") };
    });
    expect(m.top, `${width}: the title starts inside the bar`).toBeGreaterThanOrEqual(m.barTop - 0.5);
    expect(m.bottom, `${width}: the title ends inside the bar`).toBeLessThanOrEqual(m.barBottom + 0.5);
    for (const l of m.lines) expect(l.h, `${width}: "${l.text}" is one line`).toBeLessThanOrEqual(Math.ceil(l.lh) + 1);
    expect(m.title, `${width}: the whole text is the title`).toBeTruthy();
    // Player bars: the name never under 8 characters (the "as …" part gives way first).
    const names = await page.locator(".g-nm__name").filter({ visible: true }).evaluateAll((els) =>
      els.map((e) => {
        const full = e.textContent ?? "";
        const shown = e.scrollWidth <= e.clientWidth + 1 ? full.length : Math.floor((full.length * e.clientWidth) / Math.max(1, e.scrollWidth));
        return { full, shown };
      }),
    );
    for (const n of names) expect(n.shown, `${width}: "${n.full}" keeps ${Math.min(8, n.full.length)} characters`).toBeGreaterThanOrEqual(Math.min(8, n.full.length) - 1);
    // fix-r6 (staging 6065f6db A12: "· as Morphy" cut to "as Mor…" at 360): the "as …" part is whole or not shown.
    const asParts = await page.locator(".g-nm__as").filter({ visible: true }).evaluateAll((els) =>
      els.map((e) => {
        const box = e.getBoundingClientRect();
        const t = e.querySelector(".g-nm__as-t")!.getBoundingClientRect();
        const shown = t.top < box.bottom - 1 && t.left < box.right - 1;
        return { text: e.textContent, shown, whole: t.right <= box.right + 0.5 && t.bottom <= box.bottom + 0.5 };
      }),
    );
    for (const a of asParts) if (a.shown) expect(a.whole, `${width}: "${a.text}" is whole when shown`).toBe(true);
  });
}

// ── F15. The consent bar's Preferences on a touch screen (confirmed, not changed) ────────────────────────────────
test("touch: the consent bar's Preferences has a ≥ 44 × 44 px hit area", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== PHONE, `runs on ${PHONE}`);
  await page.context().clearCookies({ name: "rc_consent" });
  await gotoStable(page, "/");
  const pref = page.locator('[data-testid="consent-bar"] button').filter({ hasText: /preferences/i }).first();
  await expect(pref).toBeVisible({ timeout: 15_000 });
  const hit = await pref.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const after = getComputedStyle(el, "::after");
    let w = r.width;
    let h = r.height;
    if (after.content !== "none" && after.position === "absolute") {
      w = Math.max(w, r.width - (parseFloat(after.left) || 0) - (parseFloat(after.right) || 0));
      h = Math.max(h, r.height - (parseFloat(after.top) || 0) - (parseFloat(after.bottom) || 0));
    }
    return { w: Math.round(w), h: Math.round(h), coarse: matchMedia("(pointer: coarse)").matches };
  });
  expect(hit.coarse, "a touch project").toBe(true);
  expect(hit.w, JSON.stringify(hit)).toBeGreaterThanOrEqual(44);
  expect(hit.h, JSON.stringify(hit)).toBeGreaterThanOrEqual(44);
});
