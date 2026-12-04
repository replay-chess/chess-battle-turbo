// Layout findings of the 2026-12-04 staging passes (build 6f3c1edb) that are not result cards (result-cards.spec.ts):
//   toolbar      1440×683: with Assists on, the legend game's row keeps "Restart" whole (was "Restar")
//   compare      1024×591: every action under the comparison is whole and inside the panel ("Another Position" was cut)
//   toast        the "Back in …" grade toast covers no control of the trainer (Hint on a 545×683 phone window, the
//                Mistake Bank button at 1440)
//   touch        phones: "I'm Ready" is 44 px tall; the top bar's avatar answers taps over a 44 × 44 px area
//   top bar      phones: "OPERA GAME · CHALLENGE 1/3" (390) is whole (the game's "VS ENGINE 400 · UNRATED" at 360 is
//                checked on a real bot game in result-cards.spec.ts: the demo game has no time control to show)
//   puzzle       phones: "Keep going: White to move" is whole and the rating · streak stays on one line
//   pricing      1440: a footer with Cookie settings; the "What's included" head cell is not a block of blank space
// Each test runs on one project (the others skip).
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "./fixtures";

const DESKTOP = "desktop-1440@100";
const PHONE = "iphone@100";
const only = (project: string) =>
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== project, `runs on ${project}`));

async function open(page: Page, size: { width: number; height: number }, path: string): Promise<void> {
  await page.setViewportSize(size);
  await gotoStable(page, path);
}

/** The element's text is cut (ellipsis or clipped). */
const cut = (el: Element) => el.scrollWidth > el.clientWidth + 1;

test.describe("desktop windows", () => {
  only(DESKTOP);

  test("legend game toolbar at 1440×683: Restart stays whole with Assists on", async ({ page }) => {
    await open(page, { width: 1440, height: 683 }, "/dev/ui/learn/game?state=your_move");
    await page.getByTestId("legend-assists").click();
    await expect(page.getByTestId("hint-button")).toBeVisible();
    const restart = page.getByTestId("legend-restart");
    await expect(restart).toContainText("Restart");
    expect(await restart.evaluate(cut), "Restart is whole").toBe(false);
    const row = await page.getByTestId("game-actions").evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll("button")].map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.getAttribute("aria-label") ?? b.textContent ?? "", inside: r.left >= box.left - 1 && r.right <= box.right + 1, w: r.width };
      });
    });
    for (const b of row) {
      expect(b.inside, `${b.label} inside the row`).toBe(true);
      expect(b.w, `${b.label} at least 44 px wide`).toBeGreaterThanOrEqual(43.5);
    }
  });

  test("legend compare at 1024×591: every action is whole and inside the panel", async ({ page }) => {
    await open(page, { width: 1024, height: 591 }, "/dev/ui/compare?state=default");
    const foot = page.locator(".lc-foot").first();
    await expect(foot).toBeVisible();
    const r = await foot.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.children].map((c) => {
        const b = c.getBoundingClientRect();
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { label: c.textContent ?? "", inside: b.left >= box.left - 1 && b.right <= box.right + 1, cut: c.scrollWidth > c.clientWidth + 1, hit: !!hit && c.contains(hit) };
      });
    });
    expect(r.length).toBeGreaterThan(1);
    for (const a of r) expect(a.inside && !a.cut && a.hit, `"${a.label}" whole, inside the panel and on screen`).toBe(true);
  });

  test("pricing at 1440×900: a footer with Cookie settings; the head cell holds its column's text", async ({ page }) => {
    await open(page, { width: 1440, height: 900 }, "/pricing");
    const footer = page.getByTestId("mkt-footer-compact");
    await expect(footer).toBeVisible();
    await expect(footer.getByRole("link", { name: "Terms" })).toBeVisible();
    await expect(footer.getByRole("button", { name: /cookie settings/i })).toBeVisible();
    const head = page.getByTestId("pricing-included-head");
    const blank = await head.evaluate((el) => {
      const cs = getComputedStyle(el);
      const inner = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const used = [...el.children].reduce((s, c) => s + c.getBoundingClientRect().height + parseFloat(getComputedStyle(c).marginTop), 0);
      return Math.round(inner - used);
    });
    expect(blank, "blank space in the What's included head cell").toBeLessThanOrEqual(64);
  });
});

for (const [project, size] of [
  [DESKTOP, { width: 545, height: 683 }],
  [DESKTOP, { width: 1440, height: 683 }],
  [PHONE, { width: 390, height: 844 }],
] as const) {
  test(`trainer at ${size.width}×${size.height}: the grade toast covers no control`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    await open(page, size, "/dev/ui/train/puzzles?state=correct");
    const grades = page.getByTestId("trainer-grades");
    await expect(grades).toBeVisible();
    await grades.getByRole("button").first().click();
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: /^Back in/ }).first();
    await expect(toast).toBeVisible();
    // the next item is up; the toast must not sit on any of its controls
    await page.waitForTimeout(600);
    const hits = await toast.evaluate((t) => {
      const tr = t.getBoundingClientRect();
      const overlap = (r: DOMRect) => r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top;
      return [...document.querySelectorAll("[data-rc-trainer] :is(button, a), [data-rc-tabbar] :is(button, a), [data-rc-controls] :is(button, a)")]
        .filter((el) => (el as HTMLElement).offsetParent !== null && !t.contains(el))
        .filter((el) => overlap(el.getBoundingClientRect()))
        .map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30));
    });
    expect(hits, "controls under the toast").toEqual([]);
  });
}

test.describe("phones", () => {
  only(PHONE);

  test("390×844: I'm Ready is 44 px tall; the avatar answers over 44 × 44 px", async ({ page }) => {
    await open(page, { width: 390, height: 844 }, "/dev/ui/learn/game?state=study");
    const ready = (await page.getByTestId("study-ready").boundingBox())!;
    expect(ready.height, "I'm Ready").toBeGreaterThanOrEqual(43.5);
    const avatar = page.getByTestId("shell-account-avatar");
    const hitArea = await avatar.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return [
        [-21, -21],
        [21, -21],
        [-21, 21],
        [21, 21],
      ].every(([dx, dy]) => {
        const hit = document.elementFromPoint(cx + dx!, cy + dy!);
        return !!hit && (hit === el || el.contains(hit));
      });
    });
    expect(hitArea, "the avatar's 44 × 44 tap area").toBe(true);
  });

  test("390×844: the lesson's top-bar title is whole", async ({ page }) => {
    await open(page, { width: 390, height: 844 }, "/dev/ui/learn/lesson?state=guess");
    const title = page.getByTestId("lesson-topbar-title");
    await expect(title).toContainText("Challenge", { ignoreCase: true });
    expect(await title.evaluate(cut), `"${await title.textContent()}" whole`).toBe(false);
  });

  for (const size of [
    { width: 390, height: 844 },
    { width: 360, height: 800 },
  ]) {
    test(`puzzle at ${size.width}×${size.height}: "Keep going: White to move" is whole; rating · streak on one line`, async ({ page }) => {
      await open(page, size, "/dev/ui/train/puzzles?state=solve");
      const status = page.locator(".tr-lbar__phone .tr-lbar__status").first();
      await expect(status).toBeVisible();
      // the status after the first correct move of a longer line (the demo cannot hold that state)
      await status.evaluate((el) => {
        el.textContent = "Keep going: White to move";
      });
      expect(await status.evaluate(cut), "the status is whole").toBe(false);
      const lines = await page.locator(".tr-lbar__phone .tr-lbar__rating").first().evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
      });
      expect(lines, "the rating · streak line").toBe(1);
    });
  }
});
