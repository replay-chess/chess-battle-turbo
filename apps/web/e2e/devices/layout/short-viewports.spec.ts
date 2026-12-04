// Short and odd-shaped windows the matrix's devices do not cover (staging passes 2026-12-03: bc28075a M1, m7, m8, m9,
// m12, m4; 8-9-11 M1, m14 and the unconfirmed phone draw-offer feedback). The fixtures (/dev/ui/*, no server data)
// at the sizes QA used — Chrome windows wider than tall phones (545×667, 531×682, Safari's 393×659) on the desktop
// project, real phones (390×844, 360×800) on the iPhone project — plus the tablet/laptop sizes of the other rows.
//
//   game over      the result card has room under the board (≥ 150 px or its whole height), its title is on screen
//                  without scrolling and every CTA (Rematch, Restart, the review primary, a legend's Next Position)
//                  is reachable; the board keeps its 220 px floor; the page never scrolls. Was: a 0–64 px strip.
//   review sheet   the docked sheet shows ≥ 140 px (or all of it); "More below" scrolls it. Was: an 83 px window and
//                  a label that did nothing.
//   draw offer     Accept / Decline and "… declined the draw" on screen at 531×682. Were under the control bar.
//   puzzle phone   531×682: the board takes the width (≥ 360 px), not 316 px over an empty 200 px sheet; the rating
//                  line stays on one line.
//   bank 768       "See It in Your Game" is whole and not under the list panel.
//   review 768     the player bars keep the whole rating ("1184", not "11").
//   compare 1024   the four tabs are whole inside the tab row (no hidden "Practice").
//   hub tabs       the Play hub's tab row keeps its y on all four tabs (1440×900, 1440×682, 1024×591).
//   train cards    a long handle wraps at its seams, never inside a word ("FairChess_on_YouTub / e").
//
// Each test runs on one project only (the others skip), so the PR tier runs it once.
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "./fixtures";

const DESKTOP = "desktop-1440@100";
const PHONE = "iphone@100";
type Size = { width: number; height: number; project: string };
const QA_PHONES: Size[] = [
  { width: 545, height: 667, project: DESKTOP },
  { width: 531, height: 682, project: DESKTOP },
  { width: 393, height: 659, project: DESKTOP },
  { width: 390, height: 844, project: PHONE },
  { width: 360, height: 800, project: PHONE },
];

/** Hit-testable at its centre (not covered, inside the viewport). */
function reachable(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  if (r.width === 0 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
  const hit = document.elementFromPoint(x, y);
  return !!hit && (hit === el || el.contains(hit));
}

async function open(page: Page, size: { width: number; height: number }, path: string): Promise<void> {
  await page.setViewportSize({ width: size.width, height: size.height });
  await gotoStable(page, path);
}

async function noPageScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= innerHeight + 1), "the page does not scroll").toBe(true);
}

for (const size of QA_PHONES) {
  const tag = `${size.width}×${size.height}`;
  test.describe(`short phone windows · ${tag}`, () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
    test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== size.project, `runs on ${size.project}`));

    for (const [name, path] of [
      ["bot game", "/dev/ui/game?state=over_checkmate_win&freeze=1&mode=bot"],
      ["legend practice", "/dev/ui/learn/game?state=over_resign_loss&reveal=found"],
    ] as const) {
      test(`game over · ${name}: the result card has room and every CTA is reachable`, async ({ page }) => {
        await open(page, size, path);
        const title = page.getByTestId("game-result-title").first();
        await expect(title).toBeVisible();
        expect(await title.evaluate(reachable), "the result title is on screen without scrolling").toBe(true);
        const aside = await page.locator("[data-rc-aside]").evaluate((el) => ({ h: el.clientHeight, sh: el.scrollHeight }));
        expect(aside.h, `the card's region (${aside.h} of ${aside.sh} px)`).toBeGreaterThanOrEqual(Math.min(aside.sh, 150) - 1);
        const board = (await page.locator('[data-testid="chess-board"]').first().boundingBox())!;
        expect(board.width, "board floor").toBeGreaterThanOrEqual(219.5);
        const ctas = page.locator('[data-testid="zone-result"] :is(a, button):visible');
        expect(await ctas.count(), "result CTAs").toBeGreaterThan(0);
        for (const cta of await ctas.all()) {
          await cta.scrollIntoViewIfNeeded();
          expect(await cta.evaluate(reachable), `CTA ${(await cta.textContent())?.trim()} reachable`).toBe(true);
        }
        await noPageScroll(page);
      });
    }

    test("review: the docked sheet has room and More below scrolls it", async ({ page }) => {
      await open(page, size, "/dev/ui/review?state=summary");
      const body = page.getByTestId("review-body");
      await expect(body).toBeVisible();
      const b = await body.evaluate((el) => ({ h: el.clientHeight, sh: el.scrollHeight }));
      expect(b.h, `the sheet's window (${b.h} of ${b.sh} px)`).toBeGreaterThanOrEqual(Math.min(b.sh, 140) - 1);
      const more = page.getByTestId("review-more-below");
      if (await more.isVisible()) {
        const before = await body.evaluate((el) => el.scrollTop);
        await more.click();
        await expect.poll(() => body.evaluate((el) => el.scrollTop), { message: "More below scrolls the sheet" }).toBeGreaterThan(before + 20);
      }
      await noPageScroll(page);
    });
  });
}

test.describe("531×682 phone window", () => {
  const size = { width: 531, height: 682 };
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`));

  test("draw offer: Accept and Decline on screen; the declined toast on screen", async ({ page }) => {
    await open(page, size, "/dev/ui/game?state=draw_received&freeze=1");
    for (const label of ["Accept", "Decline"]) {
      const btn = page.locator(".g-ibar").getByRole("button", { name: label });
      expect(await btn.evaluate(reachable), `${label} on screen without scrolling`).toBe(true);
    }
    await open(page, size, "/dev/ui/game?state=draw_declined&freeze=1");
    const toast = page.getByTestId("game-toast");
    await expect(toast).toContainText("declined the draw");
    expect(await toast.evaluate(reachable), "the declined toast on screen").toBe(true);
  });

  test("puzzle: the board takes the width and the rating line stays on one line", async ({ page }) => {
    await open(page, size, "/dev/ui/train/puzzles?state=solve");
    const board = (await page.locator('[data-testid="chess-board"]').first().boundingBox())!;
    expect(board.width, "the puzzle board").toBeGreaterThanOrEqual(360);
    const rating = page.locator(".tr-lbar__phone .tr-lbar__rating").first();
    const lines = await rating.evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
    });
    expect(lines, "the rating · streak line").toBe(1);
    await noPageScroll(page);
  });
});

test.describe("tablet and laptop windows", () => {
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`));

  test("Mistake Bank at 768×682: See It in Your Game is whole and not under the list", async ({ page }) => {
    await open(page, { width: 768, height: 682 }, "/dev/ui/train/bank?state=default");
    const see = page.getByTestId("bank-see-in-game");
    const ok = await see.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const right = document.elementFromPoint(r.right - 4, r.y + r.height / 2);
      return { clipped: el.scrollWidth > el.clientWidth + 1, rightEdge: !!right && el.contains(right) };
    });
    expect(ok.clipped, "the label is whole").toBe(false);
    expect(ok.rightEdge, "the button's right edge is not covered by the list").toBe(true);
    const list = (await page.getByTestId("bank-list").boundingBox())!;
    const box = (await see.boundingBox())!;
    expect(box.x + box.width, "the button ends before the list panel").toBeLessThanOrEqual(list.x + 1);
  });

  test("review at 768×682: the player bars keep the whole rating", async ({ page }) => {
    await open(page, { width: 768, height: 682 }, "/dev/ui/review?state=summary");
    const metas = await page.locator(".rv-pbar__meta:visible").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        const box = el.closest(".rv-pbar__who")!.getBoundingClientRect();
        return { text: el.textContent ?? "", cut: el.scrollWidth > el.clientWidth + 1 || r.right > box.right + 1 || r.width < 1 };
      }),
    );
    expect(metas.length, "both bars").toBeGreaterThan(0);
    for (const m of metas) expect(m.cut, `rating "${m.text}" is whole`).toBe(false);
  });

  test("legend compare at 1024×591: the four tabs are whole inside the tab row", async ({ page }) => {
    await open(page, { width: 1024, height: 591 }, "/dev/ui/compare?state=default");
    const row = page.getByRole("tablist", { name: "Compare views" });
    const r = await row.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        overflow: el.scrollWidth > el.clientWidth + 1,
        tabs: [...el.querySelectorAll('[role="tab"]')].map((t) => {
          const b = t.getBoundingClientRect();
          return { label: t.textContent ?? "", inside: b.left >= box.left - 1 && b.right <= box.right + 1, cut: t.scrollWidth > t.clientWidth + 1 };
        }),
      };
    });
    expect(r.overflow, "the tab row does not overflow").toBe(false);
    expect(r.tabs).toHaveLength(4);
    for (const t of r.tabs) expect(t.inside && !t.cut, `tab "${t.label}" whole and in the row`).toBe(true);
  });

  for (const size of [
    { width: 1440, height: 900 },
    { width: 1440, height: 682 },
    { width: 1024, height: 591 },
  ]) {
    test(`Play hub at ${size.width}×${size.height}: the tab row keeps its y on every tab`, async ({ page }) => {
      await open(page, size, "/dev/ui/play/hub");
      const ys: number[] = [];
      for (const t of ["legend", "bot", "friend", "online"]) {
        await page.getByTestId(`hub-tab-${t}`).click();
        await expect(page.locator(`[data-testid="play-hub"][data-tab="${t}"]`)).toHaveCount(1);
        ys.push(Math.round((await page.getByRole("tablist").first().boundingBox())!.y));
      }
      expect(new Set(ys).size, `tab row y per tab: ${ys.join(", ")}`).toBe(1);
    });
  }

  test("Train hub due cards: a long handle wraps at its seams, never inside a word", async ({ page }) => {
    await open(page, { width: 1280, height: 720 }, "/dev/ui/train/hub?stress=1");
    const opp = page.getByTestId("train-due-thumb-opponent").first();
    await expect(opp).toBeVisible();
    const split = await opp.evaluate((el) => {
      const out: string[] = [];
      for (const n of el.childNodes) {
        if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
        const r = document.createRange();
        r.selectNodeContents(n);
        const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
        if (tops.size > 1) out.push(n.textContent);
      }
      return out;
    });
    expect(split, "no part of the handle is broken across lines").toEqual([]);
  });
});
