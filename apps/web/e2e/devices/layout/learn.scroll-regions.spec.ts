// The P8 scroll pages in the device × zoom suite (phase-08 plan §12.3 "Device × zoom suite" `scroll-regions.spec.ts`;
// §4 "Shell modes"; `LearnScrollFrame` and `OpeningsCatalogue`). @p8
//
// S5 /legends, S6 /legends/paul-morphy, S9 /openings, S12 /learn/legends and the openings guide /learn/openings, signed
// out, over the real catalogue (the legends, positions and openings volumes built from Postgres):
//   desktop and iPad landscape (sidebar/rail-width viewports, no tab bar): the document never scrolls; the page's one
//     `ScrollRegion` ([data-rc-scroll]) is the scroller, and it does scroll when its content is taller than it;
//   phones and iPad portrait (tab-bar mode): the page itself may scroll (marketing pages, design system), never
//     sideways, and nothing is wider than the viewport.
// On every project the marketing header and the Learn sub-nav are on screen at the top, and there is exactly one h1.
import type { Page } from "@playwright/test";
import { familyOf } from "../game/families";
import { expect, gotoStable, shellModeFor, test } from "./fixtures";
import { LEARN_FAMILIES, desktopTags } from "./learn-boards";

const PAGES = [
  { path: "/legends", ready: "legends-grid", tags: ["V3LegendsCatalogue.default"] },
  { path: "/legends/paul-morphy", ready: "legend-positions", tags: ["V3LegendDetail.default"] },
  { path: "/openings", ready: "openings-page", tags: ["V3OpeningsCatalogue.default"] },
  { path: "/learn/legends", ready: "guide-steps", tags: ["V3LearnLegends.default"] },
  { path: "/learn/openings", ready: "openings-guide", tags: ["V3LearnOpenings.default"] },
] as const;

type Scroll = { docH: number; vh: number; docW: number; vw: number; regions: { sh: number; ch: number; sw: number; cw: number; moved: boolean }[] };

async function measure(page: Page): Promise<Scroll> {
  return page.evaluate(async () => {
    const se = document.scrollingElement!;
    const regions = [...document.querySelectorAll<HTMLElement>("[data-rc-scroll]")].filter((r) => r.getBoundingClientRect().height > 0);
    const out: Scroll["regions"] = [];
    for (const r of regions) {
      const before = r.scrollTop;
      r.scrollTop = before + 200;
      await new Promise<void>((res) => requestAnimationFrame(() => res()));
      out.push({ sh: r.scrollHeight, ch: r.clientHeight, sw: r.scrollWidth, cw: r.clientWidth, moved: r.scrollTop !== before });
      r.scrollTop = before;
    }
    return { docH: se.scrollHeight, vh: innerHeight, docW: se.scrollWidth, vw: document.documentElement.clientWidth, regions: out };
  });
}

for (const family of LEARN_FAMILIES) {
  test.describe(`learn scroll pages · ${family} @p8`, () => {
    for (const p of PAGES) {
      const tags = desktopTags(family, "state", ...p.tags).join(" ");
      test(`${p.path} ${tags}`.trim(), async ({ page }, testInfo) => {
        test.skip(familyOf(testInfo) !== family, `${family} test`);
        await gotoStable(page, p.path);
        await expect(page.getByTestId(p.ready).first()).toBeVisible();
        await expect(page.locator("h1"), "one h1").toHaveCount(1);
        const nav = page.locator('[data-testid="mkt-nav"]').first();
        await expect(nav, "the marketing header").toBeVisible();
        const navBox = (await nav.boundingBox())!;
        expect(navBox.y, "the header sits at the top").toBeLessThanOrEqual(80);
        await expect(page.getByTestId("learn-subnav").first(), "the Learn sub-nav").toBeVisible();
        await expect(page.locator("[data-rc-nav]"), "no app navigation on a public page").toHaveCount(0);

        const mode = await shellModeFor(page);
        const m = await measure(page);
        expect(m.docW, `no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
        for (const r of m.regions) expect(r.sw, "no sideways scroll inside the region").toBeLessThanOrEqual(r.cw + 1);
        if (mode === "tabbar") {
          testInfo.annotations.push({ type: "measured", description: `${p.path}: tab-bar mode, document ${m.docH}/${m.vh}` });
          return;
        }
        expect(m.docH, `${p.path} (${mode}): the document does not scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vh + 1);
        expect(m.regions.length, `${p.path}: one scroll region`).toBeGreaterThanOrEqual(1);
        const tall = m.regions.filter((r) => r.sh > r.ch + 1);
        for (const r of tall) expect(r.moved, `${p.path}: the region scrolls ${JSON.stringify(r)}`).toBe(true);
        testInfo.annotations.push({ type: "measured", description: `${p.path}: ${mode}, ${tall.length} scrolling region(s)` });
      });
    }
  });
}
