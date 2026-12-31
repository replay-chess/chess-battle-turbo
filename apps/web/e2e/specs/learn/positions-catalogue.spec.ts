// Legend positions catalogue and position detail (phase-08 plan S1, S2; §12.3 `positions-catalogue`). @p8
//
// Signed out, user R (signed in, never subscribed) and the leased persona learn-fresh (member). Expectations come from
// the practice set the pipelines wrote (B11 on rc-p8-dev-pg), read back through CAT-5
// (`GET /api/positions?collection=legend-practice`): order, themes and counts are the rows', never constants.
//
//   S1 default        the set in practice order, the first one selected; ↑/↓ change the board and `?p=` in place (no
//                     navigation request); Enter = the CTA, Shift+Enter = See Details; F flips the board.
//   S1 filter         theme chips, the Filter count, `filter_empty` → Clear Filters.
//   S1 visitors       the CTA label and href per visitor: out → sign-up, R → pricing (required), member → Play vs Bot.
//   S1 offline        interface-check §0.24: the warn banner and "Connect to Start a Game" (no service-worker map).
//   S2                the detail page (h1, tags, CreativeWork JSON-LD, preview bars, About This Game), the living
//                     hero's "Play This Position", no spoiler in the HTML, not found, the cuid redirect.
// `upcoming` (an item with a future `availableFrom`) needs a row the shared stack's other specs also play; it is proven
// by the unit test (positions-view.test.ts) and listed for WP-10's demo route.
import type { Page, Request } from "@playwright/test";
import { expect, mergeTests } from "@playwright/test";
import type { PositionCard } from "@repo/contracts/http/catalog";
import { signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { e2eDatabaseUrl } from "../review/_lib/review";
import { expectNoAxeViolations } from "../../devices/a11y";
import { SIGN_UP_PATH } from "../../fixtures/p11-build";

const test = mergeTests(authTest, telemetryTest, leaseTest);
// Both learn catalogue specs lease `learn-fresh`: serial in each file (fixtures/lease.ts, users.test.ts).
test.describe.configure({ mode: "serial" });

const S1 = (s: string) => `@state:V3TryCatalogue.${s}`;
const S2 = (s: string) => `@state:V3TryPosition.${s}`;

async function practiceSet(page: Page): Promise<PositionCard[]> {
  const res = await page.request.get("/api/positions?collection=legend-practice");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: PositionCard[] }).data;
}

async function open(page: Page, url: string, status = 200): Promise<void> {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 });
  expect(res?.status(), `${url} status`).toBe(status);
}

async function navigationRequests(page: Page, act: () => Promise<void>): Promise<string[]> {
  const seen: string[] = [];
  const on = (r: Request) => {
    // Next's viewport prefetch of a link's target (`next-router-prefetch: 1`) is allowed (plan §5.4); a navigation is not.
    if (r.headers()["next-router-prefetch"] === "1") return;
    if (r.resourceType() === "document" || r.url().includes("_rsc=") || r.headers()["rsc"] === "1") seen.push(r.url());
  };
  page.on("request", on);
  try {
    await act();
  } finally {
    page.off("request", on);
  }
  return seen;
}

const selected = (page: Page) => page.getByTestId("positions-browser");
const cta = (page: Page) => page.locator('[data-testid="positions-cta"]:visible, [data-testid="positions-bar-cta"]:visible').first();

/** Waits until the island has hydrated (the URL state is read after mount). */
async function hydrated(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="positions-browser"][data-ready]')).toBeAttached({ timeout: 60_000 });
}

/**
 * Waits until clerk-js (the root layout's provider, from Clerk's CDN) has finished its setup. Cutting the network
 * while that setup fetch is in flight makes Clerk itself log "TypeError: Failed to fetch" (third-party, not the page
 * under test), which the console guard rightly refuses; the offline state is about the page once it is up.
 * Since Phase 11's marketing shell, a signed-out visitor's public Learn page mounts no ClerkProvider at all (no clerk-js
 * script once hydrated): then there is no setup fetch to wait for.
 */
async function clerkLoaded(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true ||
      (!(window as unknown as { Clerk?: unknown }).Clerk && !document.querySelector('script[src*="clerk"]')),
    null,
    { timeout: 60_000 },
  );
}

test.describe("positions catalogue (S1) @p8", () => {
  test(`default: the practice set, keyboard selection, URL in place ${S1("default")}`, async ({ page, telemetry }) => {
    const set = await practiceSet(page);
    expect(set.length, "B11 wrote a practice set").toBeGreaterThan(1);
    await open(page, "/legends/positions");
    await hydrated(page);
    await expect(page.locator("h1")).toHaveText("Legend Positions");
    await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", process.env.E2E_EXPECT_INDEXABLE === "1" ? /^index, follow/ : /^noindex, nofollow/); // fix-r14b item 6
    const rows = page.locator('[data-testid="position-row"]:not([hidden])');
    await expect(rows).toHaveCount(set.length);
    expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-slug")))).toEqual(set.map((p) => p.slug));
    await expect(page.getByTestId("positions-count")).toHaveText(`${set.length} positions`);
    await expect(selected(page)).toHaveAttribute("data-selected", set[0]!.slug);
    await expect(page.getByTestId("positions-board")).toHaveAttribute("aria-label", set[0]!.label);
    await telemetry.expect("legend_catalogue_viewed", { count: set.length, visitor: "out" }, { source: "client" });

    const list = page.getByTestId("positions-list");
    const nav = await navigationRequests(page, async () => {
      await list.focus();
      await page.keyboard.press("ArrowDown");
      await expect(selected(page)).toHaveAttribute("data-selected", set[1]!.slug);
      await expect(page).toHaveURL(new RegExp(`\\?p=${set[1]!.slug}$`));
    });
    expect(nav, "selection never navigates").toEqual([]);
    await expect(page.getByTestId("positions-board")).toHaveAttribute("aria-label", set[1]!.label);
    await expect(list).toHaveAttribute("aria-activedescendant", `pos-opt-${set[1]!.slug}`);
    await telemetry.expect("legend_position_selected", { slug: set[1]!.slug, source: "catalogue" }, { source: "client" });
    await page.keyboard.press("End");
    await expect(selected(page)).toHaveAttribute("data-selected", set[set.length - 1]!.slug);
    await page.keyboard.press("Home");
    await expect(selected(page)).toHaveAttribute("data-selected", set[0]!.slug);

    // F flips the board (the same position, the other orientation).
    const before = await page.getByTestId("positions-board").innerHTML();
    await page.keyboard.press("f");
    await expect.poll(() => page.getByTestId("positions-board").innerHTML()).not.toBe(before);

    // A click selects; a reload restores ?p=. (Reload once Clerk has loaded: leaving the page mid-load aborts its
    // setup fetch, which clerk-js logs as "Failed to fetch".)
    await rows.nth(2).click();
    await expect(selected(page)).toHaveAttribute("data-selected", set[2]!.slug);
    await page.waitForLoadState("networkidle");
    await open(page, `/legends/positions?p=${set[2]!.slug}`);
    await hydrated(page);
    await expect(selected(page)).toHaveAttribute("data-selected", set[2]!.slug);

    // Shift+Enter = See Details (S2). Let Clerk finish loading first: leaving mid-load aborts its fetch, which
    // clerk-js logs as an error.
    await page.waitForLoadState("networkidle");
    await page.getByTestId("positions-list").focus();
    await page.keyboard.press("Shift+Enter");
    await expect(page).toHaveURL(new RegExp(`/legends/positions/${set[2]!.slug}$`));
  });

  test(`filter: theme chips, the count, filter_empty ${S1("default")}`, async ({ page, telemetry }) => {
    const set = await practiceSet(page);
    const themes = [...new Set(set.flatMap((p) => p.themes))];
    expect(themes.length, "B11 wrote themed positions").toBeGreaterThan(0);
    await open(page, "/legends/positions");
    await hydrated(page);
    await page.getByTestId("positions-filter").click();
    const pop = page.getByTestId("positions-filter-popover");
    for (const t of themes) await expect(pop.getByTestId(`positions-theme-${t}`)).toBeVisible();
    const theme = themes[0]!;
    const matching = set.filter((p) => p.themes.includes(theme));
    await pop.getByTestId(`positions-theme-${theme}`).click();
    await expect(page.locator('[data-testid="position-row"]:not([hidden])')).toHaveCount(matching.length);
    await expect(page.getByTestId("positions-count")).toHaveText(`${matching.length} ${matching.length === 1 ? "position" : "positions"}`);
    await expect(page.getByTestId("positions-filter")).toContainText("1");
    await expect(page).toHaveURL(new RegExp(`t=${theme}`));
    await telemetry.expect("legend_catalogue_filtered", { themes_count: 1, results: matching.length }, { source: "client", timeout: 10_000 });
    await page.keyboard.press("Escape");
    await expect(pop).toBeHidden();
    // filter_empty: a theme no item carries (only reachable through the URL; the chips list the set's themes).
    await open(page, "/legends/positions?t=zugzwangQuiet");
    await hydrated(page);
    await expect(page.getByTestId("positions-filter-empty")).toContainText("No positions match these themes");
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await expect(page.locator('[data-testid="position-row"]:not([hidden])')).toHaveCount(set.length);
  });

  test(`visitors: signed out → sign-up ${S1("default")}`, async ({ page }) => {
    const set = await practiceSet(page);
    await open(page, "/legends/positions");
    await hydrated(page);
    await expect(cta(page)).toHaveAttribute("data-visitor", "out");
    await expect(cta(page)).toContainText("Start 7-day Free Trial");
    await expect(cta(page)).toHaveAttribute("href", `${SIGN_UP_PATH}?redirect_url=${encodeURIComponent(`/play/legend/${set[0]!.slug}?entry=catalogue`)}`);
    // No "Included" tag (OD-9) and no legend move anywhere in the HTML (§11).
    await expect(page.locator("body")).not.toContainText("Included");
  });

  test(`visitors: R (never subscribed) → pricing, required ${S1("default")}`, async ({ nonMemberPage: page }) => {
    const set = await practiceSet(page);
    await open(page, "/legends/positions");
    await hydrated(page);
    await expect(cta(page)).toHaveAttribute("data-visitor", "none");
    await expect(cta(page)).toHaveAttribute("href", `/pricing?reason=required&redirect_url=${encodeURIComponent(`/play/legend/${set[0]!.slug}?entry=catalogue`)}`);
  });

  test(`visitors: member (learn-fresh) → Play vs Bot ${S1("default")}`, async ({ page, leasePersona, telemetry }) => {
    const set = await practiceSet(page);
    const me = await leasePersona("learn-fresh");
    await signIn(page, me.email, "", { landing: "/legends/positions" });
    await open(page, "/legends/positions");
    await hydrated(page);
    await expect(cta(page)).toHaveAttribute("data-visitor", "member");
    await expect(cta(page).locator('[data-cta-label="member"]')).toHaveText("Play vs Bot");
    await expect(cta(page)).toHaveAttribute("href", `/play/legend/${set[0]!.slug}?entry=catalogue`);
    // Members prefetch the engine on CTA intent (never executed).
    await cta(page).hover();
    await expect(page.locator('link[rel="prefetch"]')).not.toHaveCount(0);
    await telemetry.expect("legend_catalogue_viewed", { visitor: "member" }, { source: "client" });
  });

  test(`offline: the banner and a disabled Play, back online restores it ${S1("offline")}`, async ({ page, context }) => {
    await open(page, "/legends/positions");
    await hydrated(page);
    await clerkLoaded(page);
    await context.setOffline(true);
    await expect(page.getByTestId("positions-offline")).toBeVisible();
    await expect(page.locator('[data-testid="positions-cta-offline"]:visible, [data-testid="positions-bar-cta-offline"]:visible').first()).toBeDisabled();
    await expect(page.locator('[data-testid="positions-cta-offline"]:visible, [data-testid="positions-bar-cta-offline"]:visible').first()).toHaveText(
      "Connect to Start a Game",
    );
    // Selection still works offline (the set is in the page).
    await page.getByTestId("positions-list").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("positions-offline")).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId("positions-offline")).toBeHidden();
    await expect(cta(page)).toBeVisible();
  });
});

test.describe("position detail (S2) @p8", () => {
  test(`default: the detail page from the row ${S2("default")}`, async ({ page, telemetry }) => {
    const set = await practiceSet(page);
    const kt = set.find((p) => p.slug === "kasparov-topalov-1999") ?? set[0]!;
    await open(page, `/legends/positions/${kt.slug}`);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.getByTestId("position-tags")).toContainText(`${kt.sideToMove === "w" ? "White" : "Black"} to move`);
    await expect(page.getByTestId("position-tags")).toContainText("vs engine");
    await expect(page.getByTestId("position-board")).toHaveAttribute("aria-label", kt.label);
    await expect(page.getByTestId("preview-bar-engine")).toContainText("Engine");
    await expect(page.getByTestId("preview-bar-you")).toContainText(kt.heroSide === "w" ? "White" : "Black");
    const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).join("\n");
    expect(ld).toContain('"@type":"CreativeWork"');
    expect(ld).toContain('"@type":"BreadcrumbList"');
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /\/og\?type=position&fen=/);
    await telemetry.expect("legend_position_selected", { slug: kt.slug, source: "detail" }, { source: "client" });
    // About This Game → the hero legend's page.
    await page.getByTestId("position-about").click();
    await expect(page).toHaveURL(/\/legends\/[a-z0-9-]+$/);
  });

  test(`variants: living hero → Play This Position; a dead hero → Play vs Bot ${S2("default")}`, async ({ page }) => {
    const set = await practiceSet(page);
    for (const p of set) {
      await open(page, `/legends/positions/${p.slug}`);
      // The next page.goto would cut clerk-js's setup fetch mid-flight (a third-party console error): let it finish.
      await clerkLoaded(page);
      const ctaEl = page.locator('[data-testid="position-cta"]:visible, [data-testid="position-bar-cta"]:visible').first();
      const member = await ctaEl.locator('[data-cta-label="member"]').textContent();
      expect(["Play This Position", "Play vs Bot"]).toContain(member);
      // The hero side's legend decides (D8-18): read it from the legend page the About link opens.
      const about = page.getByTestId("position-about");
      if ((await about.count()) === 0) {
        expect(member).toBe("Play vs Bot");
        continue;
      }
      const legendSlug = (await about.getAttribute("href"))!.split("/").pop()!;
      const legends = ((await (await page.request.get("/api/legends")).json()) as { data: { slug: string; living: boolean }[] }).data;
      const hero = legends.find((l) => l.slug === legendSlug);
      expect(member).toBe(hero?.living ? "Play This Position" : "Play vs Bot");
    }
  });

  test("no spoiler: the legend's move is not in the page", async ({ page }) => {
    await open(page, "/legends/positions/kasparov-topalov-1999");
    const html = await page.content();
    for (const s of ["Rxd4", "d1d4", "legendMove"]) expect(html, s).not.toContain(s);
  });

  test(`not_found: an unknown slug ${S2("not_found")}`, async ({ page }) => {
    await page.goto("/legends/positions/no-such-position-here", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("position-not-found")).toContainText("Position not found");
    await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
    await page.getByRole("link", { name: "Back to Positions" }).click();
    await expect(page).toHaveURL(/\/legends\/positions$/);
  });

  test("a position's cuid URL redirects to its slug (D8-5: 307 off production)", async ({ page }) => {
    // The referenceId is not in any public DTO (slugs are canonical): read it from the row, read-only.
    const { PrismaClient } = await import("@repo/db");
    const db = new PrismaClient({ datasourceUrl: e2eDatabaseUrl() });
    try {
      const row = await db.chessPosition.findFirst({ where: { slug: "kasparov-topalov-1999", isActive: true }, select: { referenceId: true } });
      expect(row, "B11 wrote the KT position").not.toBeNull();
      const r = await page.request.get(`/legends/positions/${row!.referenceId}`, { maxRedirects: 0 });
      expect(r.status()).toBe(307);
      expect(r.headers()["location"]).toMatch(/\/legends\/positions\/kasparov-topalov-1999$/);
    } finally {
      await db.$disconnect();
    }
  });
});

test.describe("positions pages: axe and the one-viewport rule @p8", () => {
  const SIZES = [
    { name: "desktop", width: 1440, height: 900 },
    { name: "iPad landscape", width: 1194, height: 834 },
    { name: "iPad portrait", width: 834, height: 1194 },
    { name: "iPhone", width: 393, height: 852 },
    { name: "Android", width: 412, height: 915 },
    { name: "150 % zoom", width: 960, height: 600 },
  ];
  for (const url of ["/legends/positions", "/legends/positions/kasparov-topalov-1999"]) {
    test(`${url}: axe clean (light, dark); the board and the CTA in view, no document scroll at every size`, async ({ page }) => {
      await open(page, url);
      if (url === "/legends/positions") await hydrated(page);
      await expectNoAxeViolations(page, { theme: "light" });
      await expectNoAxeViolations(page, { theme: "dark" });
      for (const size of SIZES) {
        await page.setViewportSize({ width: size.width, height: size.height });
        const board = page.locator('[data-testid="positions-board"], [data-testid="position-board"]').first();
        const box = await board.boundingBox();
        expect(box, `${size.name}: the board is laid out`).not.toBeNull();
        expect(box!.y + box!.height, `${size.name}: the board fits`).toBeLessThanOrEqual(size.height + 1);
        expect(Math.min(box!.width, box!.height), `${size.name}: board ≥ 220 px`).toBeGreaterThanOrEqual(220);
        const ctaBox = await page
          .locator('[data-testid="positions-cta"]:visible, [data-testid="positions-bar-cta"]:visible, [data-testid="position-cta"]:visible, [data-testid="position-bar-cta"]:visible')
          .first()
          .boundingBox();
        expect(ctaBox && ctaBox.y + ctaBox.height <= size.height + 1, `${size.name}: the CTA is in view`).toBe(true);
        expect(ctaBox!.height, `${size.name}: CTA ≥ 44 px`).toBeGreaterThanOrEqual(44);
        const m = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth }));
        expect(m.sh, `${size.name}: no vertical document scroll`).toBeLessThanOrEqual(m.ih + 1);
        expect(m.sw, `${size.name}: no horizontal document scroll`).toBeLessThanOrEqual(m.iw + 1);
      }
    });
  }
});


// regression: position-blurb-short-screen (staging pass 8-9-11 m6): under 700 px of height the description was hidden
// (`vh700:hidden`) while the panel held about 200 px of empty space. It is clamped instead, and the panel still fits.
test.describe("S2 on short screens", () => {
  for (const viewport of [
    { width: 1440, height: 682 },
    { width: 1024, height: 591 },
  ]) {
    test(`${viewport.width}×${viewport.height}: the description shows, the panel does not overflow`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/legends/positions/kasparov-topalov-1999", { waitUntil: "domcontentloaded" });
      const blurb = page.getByTestId("position-blurb");
      await expect(blurb).toBeVisible();
      expect((await blurb.boundingBox())!.height).toBeGreaterThan(20);
      await expect(blurb).toContainText("You play");
      const panel = page.getByRole("region", { name: "About this position" });
      const fits = await panel.evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
      expect(fits, "the panel holds its content without scrolling").toBe(true);
    });
  }
});
