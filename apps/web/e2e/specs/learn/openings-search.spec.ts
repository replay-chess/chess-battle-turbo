// S9 · Openings catalogue and search (P8 plan S9, §8.9, §9.4, §12.3 `openings-search`). Signed out, on the public
// static pages served with LEARN_PUBLIC_V3=on. Data: the 3,641 openings the product's seeds load into Postgres
// (prisma/opening-seed.ts from the Lichess CC0 TSV, then WP-0's catalogue keys and J8's popularity), read through the
// cached catalogue volumes; the searches hit CAT-3 for real.
//
//   "C50" → the Italian Game first · "e4 e5 Nf3" → lines starting 1.e4 e5 2.Nf3 · no results + Clear Search · the
//   family page · Load More appends 48 unique cards · a 429 (x-rc-fault) shows the inline countdown · `/` focuses
//   the field · `?q=` without a navigation request · the Lichess CC0 attribution · the HTML budget on a build.
import type { Page } from "@playwright/test";
import { expectNoAxeViolations } from "../../devices/a11y";
import { expect, test } from "../../fixtures/telemetry";

const grid = (page: Page) => page.getByTestId("openings-grid");
const cards = (page: Page) => grid(page).getByTestId("opening-card");
const field = (page: Page) => page.getByTestId("openings-search-field").getByRole("searchbox");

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
  await expect(cards(page).first()).toBeVisible({ timeout: 60_000 });
}

test.describe("Openings catalogue @p8 @public", () => {
  test("default: the 48 most popular mainlines, the family chips and the CC0 attribution @state:V3OpeningsCatalogue.default", async ({ page }) => {
    await open(page, "/openings");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveText("Openings, by family");
    await expect(cards(page)).toHaveCount(48);
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "default");
    await expect(page.getByTestId("family-chip-all")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("openings-count")).toHaveText(/^\d{1,3}(,\d{3})* openings$/);
    await expect(page.getByTestId("lichess-attribution")).toContainText("Opening popularity from the Lichess open database (CC0)");
    // Every card links to its slug page and shows a drawn board.
    const first = cards(page).first();
    await expect(first).toHaveAttribute("href", /^\/openings\/[a-z0-9-]+$/);
    await expect(first.locator("svg use").first()).toBeAttached();
    // The JSON-LD lists the same cards.
    const ld = await pageLd(page);
    const types = (ld["@graph"] as { "@type": string }[]).map((n) => n["@type"]);
    expect(types).toEqual(["CollectionPage", "BreadcrumbList"]);
  });

  test("an ECO code ranks first, `?q=` is written without a navigation, the field is focused by `/` @state:V3OpeningsCatalogue.default", async ({
    page,
    telemetry,
  }) => {
    await open(page, "/openings");
    const documents: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "document") documents.push(r.url());
    });
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("/");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("C50");
    telemetry.forbid("C50");
    await expect(cards(page).first()).toHaveAttribute("data-slug", "italian-game", { timeout: 30_000 });
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "results");
    for (const eco of await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-eco")))) expect(eco).toBe("C50");
    await expect(page).toHaveURL(/[?&]q=C50(&|$)/);
    expect(documents, "the query lives in the URL without a navigation request").toEqual([]);
    await telemetry.expect("openings_searched", { q_len: 3, kind: "eco", family: null });
  });

  test("a move sequence matches the start of the line", async ({ page, telemetry }) => {
    await open(page, "/openings");
    await field(page).fill("e4 e5 Nf3");
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "results", { timeout: 30_000 });
    await expect(cards(page).first()).toBeVisible();
    const lines = await cards(page).getByTestId("opening-line").allTextContents();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.startsWith("1.e4 e5 2.Nf3"), line).toBe(true);
    await telemetry.expect("openings_searched", { kind: "moves" });
  });

  test("no match: the empty state, then Clear Search restores the catalogue @state:V3OpeningsCatalogue.default", async ({ page }) => {
    await open(page, "/openings");
    await field(page).fill("zzqx");
    await expect(page.getByTestId("openings-empty")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("openings-empty")).toContainText("No opening matches “zzqx”");
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "no_results");
    await page.getByTestId("openings-clear").click();
    await expect(cards(page)).toHaveCount(48);
    await expect(field(page)).toHaveValue("");
    await expect(page).not.toHaveURL(/[?&]q=/);
  });

  test("the family page: C · Open, its mainlines only, and a search inside the family @state:V3OpeningsCatalogue.family", async ({ page, telemetry }) => {
    await open(page, "/openings");
    await page.getByTestId("family-chip-c").click();
    await expect(page).toHaveURL(/\/openings\/eco\/c$/);
    await telemetry.expect("openings_family_selected", { family: "c" });
    await expect(cards(page)).toHaveCount(48);
    await expect(page.getByTestId("family-chip-c")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "family");
    await expect(page.locator("h1")).toContainText("Open Games");
    for (const eco of await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-eco") ?? ""))) expect(eco.startsWith("C"), eco).toBe(true);
    // The Najdorf is a Sicilian (B90–B99): not in family C.
    await field(page).fill("Najdorf");
    await expect(page.getByTestId("openings-empty")).toBeVisible({ timeout: 30_000 });
  });

  test("Load More appends 48 unique cards (CAT-3 cursor) @state:V3OpeningsCatalogue.default", async ({ page }) => {
    await open(page, "/openings");
    const more = page.getByTestId("openings-load-more");
    await expect(more).toBeVisible();
    const pageTwo = page.waitForResponse((r) => r.url().includes("/api/openings?") && r.url().includes("cursor="));
    await more.click();
    let res = await pageTwo;
    if (res.status() === 400) {
      // The catalogue changed after the static page was built (e.g. P12's admin specs edit positions on the shared
      // database): its cursor names the old catalogue version, CAT-3 answers `cursor_stale` and the island restarts at
      // page 1 from the API, by design (OpeningsSearch.tsx). The next Load More then pages normally.
      expect(JSON.stringify(await res.json())).toContain("cursor_stale");
      await expect(cards(page)).toHaveCount(48);
      const again = page.waitForResponse((r) => r.url().includes("/api/openings?") && r.url().includes("cursor="));
      await expect(more).toBeVisible();
      await more.click();
      res = await again;
    }
    expect(res.status()).toBe(200);
    expect(res.headers()["set-cookie"], "a public catalogue read never sets a cookie").toBeUndefined();
    await expect(cards(page)).toHaveCount(96);
    const slugs = await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-slug")));
    expect(new Set(slugs).size).toBe(96);
  });

  test("the first search keeps the browse grid and reads \"Searching…\" until its answer @state:V3OpeningsCatalogue.default", async ({ page }) => {
    // FIX-2 (round-2 R2-2): the first search used to show an empty grid and "0 matches" while CAT-3 answered. The answer
    // is held here until the in-between state has been checked (the real CAT-3 answer, delayed).
    await open(page, "/openings");
    const browsed = await cards(page).count();
    expect(browsed).toBeGreaterThan(0);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let seen = 0;
    await page.route(/\/api\/openings\?.*q=/, async (route) => {
      seen += 1;
      await held;
      await route.continue();
    });
    await field(page).fill("Sicilian");
    await expect.poll(() => seen, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(page.getByTestId("openings-count")).toHaveText("Searching…");
    await expect(cards(page)).toHaveCount(browsed);
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId("openings-count")).toHaveText("Searching…");
    release();
    await expect(page.getByTestId("openings-search")).toHaveAttribute("data-state", "results", { timeout: 30_000 });
    await expect(page.getByTestId("openings-count")).toHaveText(/^\d+ match(es)?$|^Showing the \d+ best matches/);
    await expect(cards(page).first()).toContainText(/Sicilian/i);
  });

  test("a 429 shows the inline countdown, never a toast @state:V3OpeningsCatalogue.default", async ({ page }) => {
    await open(page, "/openings");
    await page.route(/\/api\/openings\?.*q=/, (route) => route.continue({ headers: { ...route.request().headers(), "x-rc-fault": "429" } }));
    await field(page).fill("Ruy Lopez");
    const countdown = page.getByTestId("openings-rate-limited");
    await expect(countdown).toBeVisible({ timeout: 30_000 });
    await expect(countdown).toContainText(/Try again in \d+:\d{2}/);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe-clean and 44 px targets (${theme})`, async ({ page }) => {
      await open(page, "/openings");
      await expectNoAxeViolations(page, { theme });
      for (const chip of await page.getByTestId("family-chips").getByRole("link").all()) {
        const box = (await chip.boundingBox())!;
        expect(box.height, "chip hit area (40 px chip + tap-target)").toBeGreaterThanOrEqual(40);
      }
      expect((await page.getByTestId("openings-load-more").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await field(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    });
  }

  test("the /openings HTML stays within the §9.4 budget (200 KB) on a production build @build", async ({ request }) => {
    test.skip(process.env.E2E_WEB_BUILD !== "1", "a `next dev` page carries dev-only payloads; measured on `next start` of a build");
    const res = await request.get("/openings");
    expect(res.status()).toBe(200);
    const bytes = (await res.body()).byteLength;
    expect(bytes, `${bytes} bytes`).toBeLessThanOrEqual(200_000);
  });
});
