// The coach at the window sizes of the staging pass (staging M5; phase-07 plan §4.1 one-viewport rules 1–3). @p7
//
// On a 768 × 591 window the header read "1200 · BlackAfter 11…Kg8 · White…" (the opponent's name squeezed to nothing),
// the thread had a ~160 px slot with ~100 px of nothing above and below, and "New answer" covered the reply. At each
// staging size (1440 × 739, 1024 × 591, 768 × 591, 545 × 563) on /dev/ui/coach with three exchanges:
//   - side mode: the top bar shows the opponent's name in full with its rating and colour, the position label after a
//     visible gap (its text nodes are spaced, so read as text the words never run together); the aside fills the stage's
//     height and the thread's viewport is at least 240 px tall;
//   - every size: the board and the composer are inside the viewport and the document does not scroll;
//   - 768 × 591: scrolled up while an answer streams, "New answer" shows in its own row under the thread, never over
//     the reply, and it is the element under its own centre.
// Round 7 D6 (staging run 5 at 768 × 639: "Engine 8… ≈800 · Black After 21…", "TestPool24 E… 2711? · White Play…"):
// at 768 × 639 too, with the stress fixtures (a 96-character opponent, "After 118…Bg3 · White to move"), the rating and
// colour and the position label / what-if hint are never cut (a bar too narrow for one line puts the label on a second
// line under the name), and only a long name ends in an ellipsis.
// Runs once, on desktop-1440@100 (the sizes are set here; the device × zoom matrix is coach-layout.spec.ts).
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "../layout/fixtures";

const SIZES = [
  { width: 1440, height: 739, side: true },
  { width: 1024, height: 591, side: true },
  { width: 768, height: 591, side: true },
  { width: 768, height: 639, side: true },
  { width: 545, height: 563, side: false },
] as const;

/** The smallest thread viewport a side-mode coach may leave (one exchange and a half of the board's type). */
const MIN_LOG_PX = 240;

type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };

async function rects(page: Page) {
  return page.evaluate(() => {
    const visible = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.getClientRects().length > 0) ?? null;
    const box = (el: Element | null) => (el ? (el.getBoundingClientRect().toJSON() as Box) : null);
    const bar = visible('[data-testid="coach-bar-top"]');
    const name = bar?.querySelector<HTMLElement>(".co-pbar__name") ?? null;
    const meta = bar?.querySelector<HTMLElement>(".co-pbar__meta") ?? null;
    const label = bar?.querySelector<HTMLElement>('[data-testid="coach-position-label"]') ?? null;
    const cut = (el: HTMLElement | null) => (el ? el.scrollWidth > el.clientWidth + 1 : null);
    const bottom = visible('[data-testid="coach-bar-bottom"]');
    const bName = bottom?.querySelector<HTMLElement>(".co-pbar__name") ?? null;
    const bMeta = bottom?.querySelector<HTMLElement>(".co-pbar__meta") ?? null;
    const bHint = bottom?.querySelector<HTMLElement>(":scope > .co-pbar__hint") ?? null;
    const log = visible('[data-testid="coach-log"]');
    return {
      barText: bar?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      name: box(name),
      nameText: name?.textContent ?? null,
      nameTruncated: name ? name.scrollWidth > name.clientWidth + 1 : null,
      metaText: meta?.textContent ?? null,
      metaCut: cut(meta),
      labelText: label?.textContent ?? null,
      labelCut: cut(label),
      bottomNameCut: cut(bName),
      bottomMetaCut: cut(bMeta),
      bottomHint: bHint ? { text: bHint.textContent, cut: cut(bHint) } : null,
      bottomNameBox: box(bName),
      bottomMetaBox: box(bMeta),
      meta: box(meta),
      label: box(label),
      log: box(log),
      logClient: log ? { clientHeight: log.clientHeight, scrollHeight: log.scrollHeight } : null,
      panel: box(visible('[data-testid="coach-panel"]')),
      stage: box(document.querySelector(".rc-stage")),
      board: box(visible('[data-testid="coach-board"]')),
      composer: box(visible('[data-testid="coach-composer"]')),
      innerW: innerWidth,
      innerH: innerHeight,
      scrollH: document.scrollingElement!.scrollHeight,
      scrollW: document.scrollingElement!.scrollWidth,
    };
  });
}

function inside(r: Box | null, innerW: number, innerH: number, what: string) {
  expect(r, `${what} is laid out`).not.toBeNull();
  expect(r!.top, `${what} top`).toBeGreaterThanOrEqual(-1);
  expect(r!.left, `${what} left`).toBeGreaterThanOrEqual(-1);
  expect(r!.bottom, `${what} bottom`).toBeLessThanOrEqual(innerH + 1);
  expect(r!.right, `${what} right`).toBeLessThanOrEqual(innerW + 1);
}

const overlaps = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

for (const size of SIZES) {
  test(`coach at ${size.width}×${size.height}: header, thread height, one viewport @p7`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1440@100", "sizes are set by the spec; one project");
    await page.setViewportSize({ width: size.width, height: size.height });
    await gotoStable(page, "/dev/ui/coach?state=suggested&history=3");
    await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested", { timeout: 30_000 });
    const g = await rects(page);

    inside(g.board, g.innerW, g.innerH, "the board");
    inside(g.composer, g.innerW, g.innerH, "the composer");
    expect(g.scrollH, "no document scroll").toBeLessThanOrEqual(g.innerH + 1);
    expect(g.scrollW, "no horizontal scroll").toBeLessThanOrEqual(g.innerW + 1);
    if (!size.side) return;

    // The header: the opponent in full, then rating · colour, then the position label after a visible gap.
    expect(g.nameText).toBe("tal_fan_77");
    expect(g.nameTruncated, "the opponent's name is not cut").toBe(false);
    expect(g.name!.width, "the name has room").toBeGreaterThan(20);
    expect(g.barText).toMatch(/^TF ?tal_fan_77 (\d+ · )?(White|Black) After /);
    expect(g.barText).not.toMatch(/(White|Black)After/);
    // On one line after a visible gap, or (a narrow bar) on its own line under the name.
    if (g.label!.top < g.name!.bottom - 1) expect(g.label!.left - g.meta!.right, "a gap between the colour and the position label").toBeGreaterThanOrEqual(8);
    expect(g.metaCut, "rating · colour never cut").toBe(false);
    expect(g.labelCut, `the position label is not cut (${g.labelText})`).toBe(false);
    expect(g.bottomNameCut, "your name is not cut").toBe(false);
    expect(g.bottomMetaCut, "your rating · colour never cut").toBe(false);
    if (g.bottomHint) expect(g.bottomHint.cut, `the what-if hint is not cut (${g.bottomHint.text})`).toBe(false);

    // The thread: the aside fills the stage's height; its viewport is not a slot.
    expect(g.logClient!.clientHeight, `thread viewport ≥ ${MIN_LOG_PX} px`).toBeGreaterThanOrEqual(MIN_LOG_PX);
    expect(g.panel!.height, "the aside takes the stage's height").toBeGreaterThanOrEqual(g.stage!.height - 2 * 16 - 2);
  });
}

// Round 8 (run 6 at 390 × 737: board 239 px, thread 238 px): in stack mode on a phone the board gives the thread room.
test("coach at 390×737 (phone, stack mode): the thread is taller than the board @p7", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440@100", "sizes are set by the spec; one project");
  await page.setViewportSize({ width: 390, height: 737 });
  await gotoStable(page, "/dev/ui/coach?state=suggested&history=3");
  await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested", { timeout: 30_000 });
  const g = await rects(page);
  inside(g.board, g.innerW, g.innerH, "the board");
  inside(g.composer, g.innerW, g.innerH, "the composer");
  expect(g.board!.height, "the phone board shrinks (30svh − 24 px)").toBeLessThanOrEqual(210);
  expect(g.logClient!.clientHeight, `thread viewport ${g.logClient!.clientHeight} px > board ${Math.round(g.board!.height)} px`).toBeGreaterThan(g.board!.height + 40);
  expect(g.scrollH, "no document scroll").toBeLessThanOrEqual(g.innerH + 1);
});

test("coach at 768×591: New answer shows under the thread, never over the reply @p7", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440@100", "sizes are set by the spec; one project");
  await page.setViewportSize({ width: 768, height: 591 });
  await gotoStable(page, "/dev/ui/coach?state=suggested&history=3");
  await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested", { timeout: 30_000 });
  const log = page.getByTestId("coach-log").filter({ visible: true }).first();
  expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight), "three exchanges overflow the thread").toBeGreaterThan(48);

  // Ask, then scroll away while the answer streams (the demo: 700 ms thinking, then a sentence every 650 ms).
  await page.locator('[data-testid^="coach-chip-"][data-key="plan"]:visible').first().click();
  await log.evaluate((el) => el.scrollTo({ top: 0 }));
  const pill = page.getByTestId("coach-new-answer").filter({ visible: true }).first();
  await expect(pill).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("coach-bubble").last()).toHaveAttribute("data-status", "complete", { timeout: 15_000 });

  const g = await page.evaluate(() => {
    const box = (el: Element | null) => (el ? (el.getBoundingClientRect().toJSON() as Box) : null);
    const pillEl = [...document.querySelectorAll('[data-testid="coach-new-answer"]')].find((e) => e.getClientRects().length > 0)!;
    const logEl = [...document.querySelectorAll('[data-testid="coach-log"]')].find((e) => e.getClientRects().length > 0)!;
    const answers = [...logEl.querySelectorAll('[data-testid="coach-bubble"] [data-testid="coach-answer"]')];
    const p = pillEl.getBoundingClientRect();
    const hit = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2);
    return { pill: box(pillEl)!, log: box(logEl)!, answers: answers.map((a) => box(a)!), onTop: !!hit && (hit === pillEl || pillEl.contains(hit)) };
  });
  expect(g.pill.top, "the pill's row is under the thread").toBeGreaterThanOrEqual(g.log.bottom - 1);
  expect(g.onTop, "the pill is the element under its own centre").toBe(true);
  // No reply's visible text (the part inside the thread's viewport) is under the pill.
  for (const a of g.answers) {
    const visible: Box = { ...a, top: Math.max(a.top, g.log.top), bottom: Math.min(a.bottom, g.log.bottom) };
    if (visible.bottom <= visible.top) continue;
    expect(overlaps(visible, g.pill), "the pill does not cover a reply").toBe(false);
  }

  // The pill scrolls to the newest answer and goes.
  await pill.click();
  await expect(page.getByTestId("coach-new-answer")).toHaveCount(0);
  await expect(page.getByTestId("coach-bubble").last()).toBeInViewport();
});

test("coach at 768×639 with a 96-character opponent: only the name ends in an ellipsis @p7", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440@100", "sizes are set by the spec; one project");
  await page.setViewportSize({ width: 768, height: 639 });
  await gotoStable(page, "/dev/ui/coach?state=suggested&history=3&stress=1");
  await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested", { timeout: 30_000 });
  const g = await rects(page);
  inside(g.board, g.innerW, g.innerH, "the board");
  expect(g.nameTruncated, "the 96-character name ends in an ellipsis").toBe(true);
  expect(g.name!.width, "the name still has room").toBeGreaterThan(60);
  expect(g.metaText).toMatch(/^\d+ · (White|Black)$/);
  expect(g.metaCut, "rating · colour never cut").toBe(false);
  expect(g.labelText).toBe("After 118…Bg3 · White to move");
  expect(g.labelCut, "the position label is not cut").toBe(false);
  expect(g.meta!.right, "rating · colour inside the bar").toBeLessThanOrEqual(g.board!.right + 1);
  expect(g.scrollW, "no horizontal scroll").toBeLessThanOrEqual(g.innerW + 1);
});
