// S10 · Opening detail, the stepper (P8 plan S10, §9.5, §12.3 `opening-stepper`). Data: the seeded catalogue in
// Postgres — the Italian Game row with WP-0's drill line and move notes (J8 enrich, `content/openings/notes/
// italian-game.json`), the Philidor Defense (C41, the Opera Game's opening, so "Legends who played it" lists Morphy's
// verified practice position), read through the cached volumes.
//
//   Next / Previous / Home / End / Space / F; the idea text and `aria-current` follow the step; the transport and
//   Play the Line (auto-step 900 ms, Pause); no chess.js chunk is loaded; member vs non-member CTAs; the legends
//   section shown or hidden; the JSON-LD; a cuid URL redirects (307 off production, on a build).
import { mergeTests, type Page } from "@playwright/test";
import { expectNoAxeViolations } from "../../devices/a11y";
import { test as authTest } from "../../fixtures/auth";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";

const test = mergeTests(telemetryTest, authTest);

/** A string only chess.js's bundle contains (its FEN validator), so a chunk that carries chess.js is recognisable. */
const CHESS_JS_MARKER = "must contain six space-delimited fields";

const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
const step = (page: Page) => page.getByTestId("stepper-step");
const idea = (page: Page) => page.getByTestId("stepper-idea");

/** The page's own JSON-LD (the one with an `@graph`; the root layout adds the organisation's). */
async function pageLd(page: Page): Promise<{ "@graph": { "@type": string }[] }> {
  const all = await page.locator('script[type="application/ld+json"]').allTextContents();
  const mine = all.find((t) => t.includes('"@graph"'));
  expect(mine, "the page's JSON-LD").toBeTruthy();
  return JSON.parse(mine!) as { "@graph": { "@type": string }[] };
}

async function open(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  await expect(page.getByTestId("stepper-board")).toBeVisible({ timeout: 60_000 });
}

test.describe("Opening stepper @p8 @public", () => {
  // Fix round 4 (2026-12-15 staging): the caps eyebrow upper-cased the line's SAN ("2.NF3"); the moves keep their case.
  test("the ECO line keeps the SAN's case inside the caps eyebrow", async ({ page }) => {
    await open(page, "/openings/italian-game");
    const line = visible(page, "opening-eco-line").first();
    const shown = await line.evaluate((el) => (el as HTMLElement).innerText);
    expect(shown, "the eyebrow itself is in caps").toMatch(/^C50 · /);
    expect(shown).toContain("2.Nf3");
    expect(shown).not.toMatch(/NF3|BC4|NC6/);
  });

  test("steps the Italian Game with buttons and keys; the idea and aria-current follow @state:V3OpeningDetail.start", async ({ page, telemetry }) => {
    const scripts: Promise<string>[] = [];
    page.on("response", (r) => {
      if (r.request().resourceType() === "script" && r.ok()) scripts.push(r.text().catch(() => ""));
    });
    await open(page, "/openings/italian-game");
    await expect(page.locator("h1")).toHaveText("Italian Game");
    await expect(step(page)).toHaveText("Move 0 of 10");
    await expect(idea(page)).toContainText("Open Games & French Defense");
    await telemetry.expect("opening_viewed", { slug: "italian-game", has_notes: true, visitor: "out" });

    await visible(page, "stepper-next").click();
    await expect(step(page)).toHaveText("Move 1 of 10");
    await expect(idea(page)).toHaveText("1.e4 takes the centre and opens lines for the queen and bishop.");
    const moves = page.getByTestId("stepper-move");
    await expect(moves.nth(0)).toHaveAttribute("aria-current", "true");
    await telemetry.expect("opening_line_played", { slug: "italian-game", mode: "step" }, { count: 1 });

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(step(page)).toHaveText("Move 3 of 10");
    await expect(moves.nth(2)).toHaveAttribute("aria-current", "true");
    await expect(idea(page)).toHaveText("2.Nf3 develops with tempo: it attacks e5.");

    await visible(page, "stepper-prev").click();
    await expect(step(page)).toHaveText("Move 2 of 10");

    await page.keyboard.press("End");
    await expect(step(page)).toHaveText("Move 10 of 10");
    await expect(idea(page)).toHaveText("5…exd4 takes. Now 6.cxd4 gives White a big centre.");
    await expect(visible(page, "stepper-next")).toBeDisabled();

    await page.keyboard.press("Home");
    await expect(step(page)).toHaveText("Move 0 of 10");
    await expect(visible(page, "stepper-first")).toBeDisabled();

    // A move button jumps there.
    await moves.nth(4).click();
    await expect(step(page)).toHaveText("Move 5 of 10");
    await expect(idea(page)).toHaveText("3.Bc4 is the Italian: the bishop eyes f7.");

    // F flips the board: the bars swap.
    await page.locator("h1").click();
    await page.keyboard.press("f");
    await expect(page.getByTestId("stepper-board")).toHaveAttribute("aria-label", /after 3\.Bc4/);
    await expect(page.locator("[data-rc-bar=top]")).toContainText("White");

    await telemetry.expect("opening_line_played", undefined, { count: 1 });
    // No chess.js anywhere on this page (§9.5): every script it loaded is free of chess.js's code.
    await page.waitForLoadState("networkidle");
    const bodies = await Promise.all(scripts);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.filter((b) => b.includes(CHESS_JS_MARKER)).length, "scripts carrying chess.js").toBe(0);
  });

  test("Play the Line auto-steps every 900 ms and pauses @state:V3OpeningDetail.playing", async ({ page, telemetry }) => {
    await open(page, "/openings/italian-game");
    await page.locator("h1").click();
    await page.keyboard.press(" ");
    await expect(visible(page, "stepper-play")).toHaveText("Pause");
    await expect(visible(page, "stepper-play")).toHaveAttribute("aria-pressed", "true");
    await expect(step(page)).toHaveText("Move 2 of 10", { timeout: 5_000 });
    await visible(page, "stepper-play").click();
    await expect(visible(page, "stepper-play")).toHaveText("Play the Line");
    const paused = await step(page).textContent();
    await page.waitForTimeout(1_500);
    await expect(step(page)).toHaveText(paused!);
    await telemetry.expect("opening_line_played", { mode: "auto" }, { count: 1 });
  });

  test("a non-member sees Drill the Line only; no legends section without legend games @state:V3OpeningDetail.end", async ({ page }) => {
    await open(page, "/openings/italian-game");
    await expect(page.getByTestId("stepper-drill")).toHaveAttribute("href", "/learn/openings/drill/italian-game");
    await expect(page.getByTestId("stepper-play-opening")).toHaveCount(0);
    await expect(page.getByTestId("stepper-legends")).toHaveCount(0);
    const ld = await pageLd(page);
    expect((ld["@graph"] as { "@type": string }[]).map((n) => n["@type"])).toEqual(["LearningResource", "BreadcrumbList"]);
  });

  test("Legends who played it: the Philidor Defense links to Morphy (the Opera Game, C41)", async ({ page }) => {
    await open(page, "/openings/philidor-defense");
    const section = page.getByTestId("stepper-legends");
    await expect(section).toBeVisible();
    await expect(section.getByRole("link").first()).toHaveAttribute("href", "/legends/paul-morphy");
  });

  test("a member sees Play This Opening (the game picker from this opening)", async ({ authedPage: page }) => {
    await open(page, "/openings/italian-game");
    const play = page.getByTestId("stepper-play-opening");
    await expect(play).toBeVisible({ timeout: 30_000 });
    await expect(play).toHaveAttribute("href", /^\/play\?opening=c[a-z0-9]{20,31}$/);
    await expect(page.getByTestId("stepper-drill")).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe-clean, one viewport, 44 px controls (${theme})`, async ({ page }) => {
      await open(page, "/openings/italian-game");
      await visible(page, "stepper-next").click();
      await expectNoAxeViolations(page, { theme });
      const fits = await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight);
      expect(fits, "the page itself never scrolls").toBe(true);
      for (const id of ["stepper-first", "stepper-prev", "stepper-next", "stepper-last", "stepper-play", "stepper-drill"]) {
        expect((await visible(page, id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
      }
      // WCAG 2.5.8: the breadcrumb link is a standalone target (not inline text), so at least 24 px tall.
      const crumb = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Openings" });
      if (await crumb.isVisible()) expect((await crumb.boundingBox())!.height, "breadcrumb Openings").toBeGreaterThanOrEqual(24);
    });
  }

  test("an unknown opening is a 404 page with one h1", async ({ page }) => {
    const res = await page.goto("/openings/no-such-opening-xyz");
    expect(res?.status()).toBe(404);
    await expect(page.getByTestId("opening-not-found")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("We Couldn’t Find That Opening");
  });
});
