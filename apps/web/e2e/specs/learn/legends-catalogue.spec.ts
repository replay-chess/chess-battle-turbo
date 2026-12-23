// Legends catalogue, legend detail and the legends guide (phase-08 plan S5, S6, S12; §12.3 `legends-catalogue`). @p8
//
// Signed out unless noted. Every expectation is derived from the catalogue the product's pipelines wrote to the
// database (seed-content + B11/B3/J7 on rc-p8-dev-pg), read back through CAT-1 (`GET /api/legends`), so the spec holds
// on any catalogue: counts, eras, living legends and lessons come from the rows, never from constants.
//
//   S5 default/filtered/empty  search ("morphy", an accented query), era filter, "Nimzowitsch" → the empty state with
//                              the D8-15 rule line, Clear Search; `?q=` follows with no navigation request; `/`
//                              focuses the search; a living legend's card reads "born …"; no portrait without a licence.
//   S6                         the hero, Person + BreadcrumbList JSON-LD, the CTA per visitor (living → "Play This
//                              Position"), Famous games = published lessons (or "Lessons Coming Soon"), Positions to
//                              play, a hidden legend / unknown slug → "Legend not found"; the progress island hides
//                              silently when LRN-1 fails (persona learn-fresh; its member state is WP-7's lesson spec).
//   S12                        the steps, the era names from the catalogue, the path = published lessons with a
//                              pathOrder (legend pages for non-members), Article JSON-LD.
// The page's member CTA labels are in the HTML of every variant (MemberCta keeps one box), so the member copy is
// asserted signed out through `[data-cta-label="member"]`.
import type { Page, Request } from "@playwright/test";
import { mergeTests } from "@playwright/test";
import type { LegendCard } from "@repo/contracts/http/catalog";
import { signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { expect } from "@playwright/test";
import { expectNoAxeViolations } from "../../devices/a11y";
import { SIGN_UP_PATH, SIGN_UP_PATH_RE } from "../../fixtures/p11-build";

const test = mergeTests(authTest, telemetryTest, leaseTest);
// Both learn catalogue specs lease `learn-fresh`: serial in each file (fixtures/lease.ts, users.test.ts).
test.describe.configure({ mode: "serial" });

const S5 = (s: string) => `@state:V3LegendsCatalogue.${s}`;

async function legendCards(page: Page): Promise<LegendCard[]> {
  const res = await page.request.get("/api/legends");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: LegendCard[] }).data;
}

async function open(page: Page, url: string, status = 200): Promise<void> {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 });
  expect(res?.status(), `${url} status`).toBe(status);
}

/** Waits for the S5 island to hydrate (it reads `?q=&era=` after mount). */
async function browserReady(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="legends-browser"][data-ready]')).toBeAttached({ timeout: 60_000 });
}

/** The page's JSON-LD documents (the root layout's Organization included). */
async function jsonLdDocs(page: Page): Promise<Record<string, unknown>[]> {
  const docs: Record<string, unknown>[] = [];
  for (const b of await page.locator('script[type="application/ld+json"]').allTextContents()) {
    const parsed = JSON.parse(b) as unknown;
    for (const doc of Array.isArray(parsed) ? parsed : [parsed]) docs.push(doc as Record<string, unknown>);
  }
  return docs;
}

async function jsonLdTypes(page: Page): Promise<string[]> {
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const types: string[] = [];
  for (const b of blocks) {
    const parsed = JSON.parse(b) as unknown;
    for (const doc of Array.isArray(parsed) ? parsed : [parsed]) types.push((doc as { "@type": string })["@type"]);
  }
  return types;
}

/** Document or RSC requests made while `act` runs (a `history.replaceState` URL update makes none). */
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

test.describe("legends catalogue (S5) @p8", () => {
  test(`default: every visible legend, in era order, with the counts of the rows ${S5("default")}`, async ({ page }) => {
    const cards = await legendCards(page);
    expect(cards.length, "the seeded catalogue has visible legends").toBeGreaterThan(0);
    await open(page, "/legends");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveText("Play through the games that shaped chess");
    await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", process.env.E2E_EXPECT_INDEXABLE === "1" ? /^index, follow/ : /^noindex, nofollow/); // fix-r14b item 6
    expect(await jsonLdTypes(page)).toEqual(expect.arrayContaining(["CollectionPage", "BreadcrumbList"]));
    await expect(page.getByTestId("legend-card")).toHaveCount(cards.length);
    await expect(page.getByTestId("legends-count")).toHaveText(`${cards.length} ${cards.length === 1 ? "legend" : "legends"}`);
    expect(await page.getByTestId("legend-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-slug")))).toEqual(cards.map((c) => c.slug));
    // D8-18: no licensed portrait in the catalogue yet → initials only; living legends read "born …".
    await expect(page.getByTestId("legend-portrait")).toHaveCount(cards.filter((c) => c.portrait).length);
    for (const living of cards.filter((c) => c.living)) {
      await expect(page.locator(`[data-testid="legend-card"][data-slug="${living.slug}"]`)).toContainText(living.years);
      expect(living.years).toMatch(/^born \d{4}$/);
    }
    await expect(page.getByTestId("learn-subnav-legends")).toHaveAttribute("aria-current", "page");
  });

  test(`search: token prefixes, accent-insensitive, URL without navigation, "/" focuses ${S5("default")}`, async ({ page, telemetry }) => {
    const cards = await legendCards(page);
    expect(cards.some((c) => c.slug === "paul-morphy"), "the seeded catalogue lists Paul Morphy").toBe(true);
    await open(page, "/legends");
    await browserReady(page);
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search legends" });
    await expect(search).toBeFocused();
    const nav = await navigationRequests(page, async () => {
      await search.fill("morphy");
      await expect(page.getByTestId("legend-card")).toHaveCount(1);
      await expect(page).toHaveURL(/\?q=morphy$/);
    });
    expect(nav, "the URL follows through replaceState").toEqual([]);
    await expect(page.getByTestId("legend-card")).toHaveAttribute("data-slug", "paul-morphy");
    await expect(page.getByTestId("legends-count")).toHaveText("1 legend");
    // Accent-insensitive on both sides (§8.2): "mórphy" still finds Morphy.
    await search.fill("mórphy");
    await expect(page.getByTestId("legend-card")).toHaveCount(1);
    await telemetry.expect("legends_searched", { q_len: 6, results: 1 }, { source: "client" });
    telemetry.forbid("mórphy");
    // Esc clears the search.
    await search.press("Escape");
    await expect(page.getByTestId("legend-card")).toHaveCount(cards.length);
    // A reload restores ?q=. (Once Clerk has loaded: leaving mid-load aborts its fetch, which it logs.)
    await page.waitForLoadState("networkidle");
    await open(page, "/legends?q=morphy");
    await browserReady(page);
    await expect(page.getByTestId("legend-card")).toHaveCount(1);
    await expect(search).toHaveValue("morphy");
  });

  test(`filtered: an era chip filters, the Filter button counts it ${S5("filtered")}`, async ({ page, telemetry }) => {
    const cards = await legendCards(page);
    const romantic = cards.filter((c) => c.eraKey === "romantic");
    expect(romantic.length, "B3 wrote era keys").toBeGreaterThan(0);
    await open(page, "/legends");
    await browserReady(page);
    await page.getByTestId("legends-filter").click();
    const popover = page.getByTestId("legends-filter-popover");
    await expect(popover).toBeVisible();
    // An era with no legend has no chip (§8.2).
    for (const era of ["romantic", "classical", "soviet", "modern"] as const) {
      await expect(popover.getByTestId(`legends-era-${era}`)).toHaveCount(cards.some((c) => c.eraKey === era) ? 1 : 0);
    }
    await popover.getByTestId("legends-era-romantic").click();
    await expect(page.getByTestId("legend-card")).toHaveCount(romantic.length);
    await expect(page.getByTestId("legends-filter")).toContainText("1");
    await expect(page).toHaveURL(/era=romantic/);
    await telemetry.expect("legends_filtered", { era: "romantic" }, { source: "client" });
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    expect(await page.getByTestId("legend-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-slug")))).toEqual(romantic.map((c) => c.slug));
  });

  test(`empty: "Nimzowitsch" → the D8-15 rule line and Clear Search ${S5("empty")} @state:V3LegendsEmpty.empty`, async ({ page }) => {
    const cards = await legendCards(page);
    await open(page, "/legends?q=Nimzowitsch");
    await browserReady(page);
    const empty = page.getByTestId("legends-empty");
    await expect(empty).toBeVisible();
    await expect(empty.locator("h2")).toHaveText("No legend matches “Nimzowitsch”");
    await expect(empty).toContainText(/We add legends with at least \d+ annotated positions?\. Try another name or clear the filter\./);
    await expect(page.getByTestId("legends-count")).toHaveText("0 legends");
    await page.getByTestId("legends-clear").click();
    await expect(page.getByTestId("legend-card")).toHaveCount(cards.length);
    await expect(page).toHaveURL(/\/legends$/);
    // regression: legends-search-layout-shift (staging pass 8-9-11 m4): typing never moves the heading, the field or
    // Filter (the centred column used to re-centre as the list shrank).
    const at = async () => Promise.all(["legends-search", "legends-filter"].map(async (id) => Math.round((await page.getByTestId(id).boundingBox())!.y)));
    const before = await at();
    const heading = Math.round((await page.locator("h1").first().boundingBox())!.y);
    for (const q of ["m", "mor", "zzz"]) {
      await page.getByTestId("legends-search").locator("input").fill(q);
      await expect(page).toHaveURL(new RegExp(`q=${q}`));
      expect(await at(), q).toEqual(before);
      expect(Math.round((await page.locator("h1").first().boundingBox())!.y), q).toBe(heading);
    }
  });

  test("keyboard: arrows move across the grid (roving tabindex)", async ({ page }) => {
    const cards = await legendCards(page);
    expect(cards.length).toBeGreaterThan(1);
    await open(page, "/legends");
    await browserReady(page);
    await expect(page.locator('[data-testid="legend-card"][tabindex="0"]')).toHaveCount(1);
    await page.getByTestId("legend-card").first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("legend-card").nth(1)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.getByTestId("legend-card").first()).toBeFocused();
  });
});

test.describe("legend detail (S6) @p8", () => {
  test("a legend's page from its rows: hero, JSON-LD, CTA copy, famous games, positions to play", async ({ page }) => {
    const cards = await legendCards(page);
    const morphy = cards.find((c) => c.slug === "paul-morphy");
    expect(morphy, "the seeded catalogue lists Paul Morphy").toBeDefined();
    await open(page, "/legends/paul-morphy");
    await expect(page.locator("h1")).toHaveText("Paul Morphy");
    expect(await jsonLdTypes(page)).toEqual(expect.arrayContaining(["Person", "BreadcrumbList"]));
    const person = (await jsonLdDocs(page)).find((d) => d["@type"] === "Person" && d.name === "Paul Morphy");
    expect(person?.sameAs).toEqual(["https://en.wikipedia.org/wiki/Paul_Morphy"]);
    await expect(page.getByTestId("legend-breadcrumb")).toContainText("Legends / Paul Morphy");
    await expect(page.getByTestId("legend-initials")).toBeVisible();
    await expect(page.getByTestId("legend-portrait")).toHaveCount(morphy!.portrait ? 1 : 0);
    // The play CTA: signed-out copy in view, the member copy in the same box (D8-18: Morphy is not living).
    const play = page.getByTestId("legend-play");
    if (morphy!.playSlug) {
      await expect(play).toHaveAttribute("data-visitor", "out");
      await expect(play.locator('[data-cta-label="out"]')).toHaveText("Start Your 7-day Free Trial to Play");
      await expect(play.locator('[data-cta-label="member"]')).toHaveText("Play as Morphy");
      await expect(play).toHaveAttribute("href", `${SIGN_UP_PATH}?redirect_url=${encodeURIComponent(`/play/legend/${morphy!.playSlug}?entry=legend`)}`);
      await expect(page.getByTestId("position-row").first()).toHaveAttribute("data-slug", morphy!.playSlug);
      await expect(page.getByTestId("legend-positions")).toContainText(/move \d+/);
    } else {
      await expect(play).toHaveCount(0);
    }
    if (morphy!.lessonsCount > 0) {
      await expect(page.getByTestId("famous-game-card")).toHaveCount(morphy!.lessonsCount);
      await expect(page.getByTestId("famous-game-card").first()).toHaveAttribute("href", new RegExp(`^${SIGN_UP_PATH_RE}\\?redirect_url=%2Flearn%2Flessons%2F`));
      // Signed out: the island has no pill and links to sign-up with the lesson as redirect_url.
      const island = page.getByTestId("lesson-progress-island");
      await expect(island).toHaveAttribute("data-state", "hidden");
      await expect(island).toHaveText("Lessons with Morphy");
    } else {
      await expect(page.getByTestId("legend-lessons-soon")).toContainText("Lessons Coming Soon");
      await expect(page.getByTestId("lesson-progress-island")).toHaveCount(0);
    }
  });

  test("D8-18: every living legend's CTA reads Play This Position, never Play as …", async ({ page }) => {
    const living = (await legendCards(page)).filter((c) => c.living);
    // The seed's living legends: Kasparov and Shirov are the hero of a practice position; Topalov is the opponent in
    // both of his, so his page has no play CTA (S6 "no playable positions") and must not say "Play as" either.
    expect(living.map((l) => l.slug)).toEqual(expect.arrayContaining(["garry-kasparov", "alexei-shirov", "veselin-topalov"]));
    for (const l of living) {
      await open(page, `/legends/${l.slug}`);
      if (l.playSlug) await expect(page.getByTestId("legend-play").locator('[data-cta-label="member"]')).toHaveText("Play This Position");
      else await expect(page.getByTestId("legend-play")).toHaveCount(0);
      expect(await page.content()).not.toMatch(/Play as /);
      // regression: legend-count-vs-listed (staging pass 8-9-11 m5): the count says what the page lists ("2 positions"
      // with none listed on Topalov's page).
      const listed = await page.getByTestId("legend-positions").getByTestId("position-row").count();
      if (listed === 0) await expect(page.getByTestId("legend-positions-count")).toHaveCount(0);
      else await expect(page.getByTestId("legend-positions-count")).toHaveText(new RegExp(`^${listed} positions?$`, "i"));
      expect(l.positionsCount, `${l.slug}: the card's count`).toBe(listed);
    }
  });

  test("an unknown or hidden legend renders the not-found page", async ({ page }) => {
    await page.goto("/legends/no-such-legend-here", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("legend-not-found")).toBeVisible();
    await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
  });

  test("a legend's cuid URL redirects to its slug (D8-5: 307 off production)", async ({ page }) => {
    const card = (await legendCards(page))[0]!;
    const res = await page.request.get(`/legends/${card.ref}`, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toMatch(new RegExp(`/legends/${card.slug}$`));
  });
});

test.describe("legend detail (S6) member island @p8", () => {
  test("member: the progress island hides silently when LRN-1 fails (no toast, no redirect)", async ({ page, leasePersona }) => {
    const cards = await legendCards(page);
    const withLesson = cards.find((c) => c.lessonsCount > 0);
    expect(withLesson, "a published lesson (J7's Opera lesson, published on rc-p8-dev-pg by WP-7)").toBeDefined();
    const me = await leasePersona("learn-fresh");
    await signIn(page, me.email, "", { landing: "/legends" });
    let calls = 0;
    // A real 500 from the route wrapper (test builds honour `x-rc-fault`; the console guard knows injected faults).
    await page.route("**/api/learn/progress**", async (route) => {
      calls++;
      await route.continue({ headers: { ...route.request().headers(), "x-rc-fault": "500" } });
    });
    await open(page, `/legends/${withLesson!.slug}`);
    // The hint says member (no request), so the island asks LRN-1 once the session is fresh …
    await expect(page.locator('[data-testid="legend-play"], [data-testid="lesson-progress-island"]').first()).toBeAttached();
    await expect(page.getByTestId("legend-play")).toHaveAttribute("data-visitor", "member", { timeout: 30_000 });
    await expect.poll(() => calls, { message: "the member island asked LRN-1", timeout: 30_000 }).toBeGreaterThan(0);
    // … and on the failure hides its pill silently: no toast, no redirect, the button still opens the first lesson.
    const island = page.getByTestId("lesson-progress-island");
    await expect(island).toHaveAttribute("data-state", "hidden");
    await expect(island).toHaveText(/^Lessons with \S+$/);
    await expect(island).toHaveAttribute("href", /^\/learn\/lessons\/[a-z0-9-]+\?from=legend$/);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/legends/${withLesson!.slug}$`));
  });
});

test.describe("legends guide (S12) @p8", () => {
  test("steps, eras from the catalogue, the path from published lessons", async ({ page, telemetry }) => {
    const cards = await legendCards(page);
    await open(page, "/learn/legends");
    await expect(page.locator("h1")).toHaveText("How to learn from the games that shaped chess");
    expect(await jsonLdTypes(page)).toEqual(expect.arrayContaining(["Article", "BreadcrumbList"]));
    await expect(page.getByTestId("guide-steps").locator("li")).toHaveCount(3);
    const romantic = cards.filter((c) => c.eraKey === "romantic").map((c) => c.name.split(" ").pop());
    if (romantic.length) await expect(page.locator('[data-era="romantic"] [data-testid="guide-era-names"]')).toHaveText(romantic.join(", "));
    await telemetry.expect("guide_viewed", { guide: "legends" }, { source: "client" });
    const published = cards.reduce((n, c) => n + c.lessonsCount, 0);
    if (published === 0) {
      await expect(page.getByTestId("guide-path-card")).toContainText("Lessons are on their way");
      await expect(page.getByTestId("guide-start")).toHaveCount(0);
    } else {
      const rows = page.getByTestId("guide-path-row");
      expect(await rows.count()).toBeGreaterThan(0);
      expect(await rows.count()).toBeLessThanOrEqual(Math.min(5, published));
      // Non-members open the legend's page; the start CTA sends them to sign-up with the lesson as redirect_url.
      await expect(rows.first()).toHaveAttribute("href", /^\/legends\/[a-z0-9-]+$/);
      await expect(page.getByTestId("guide-start")).toHaveAttribute("href", new RegExp(`^${SIGN_UP_PATH_RE}\\?redirect_url=%2Flearn%2Flessons%2F[a-z0-9-]+%3Ffrom%3Dguide$`));
    }
  });
});

test.describe("legend pages: axe, one viewport, touch targets @p8", () => {
  for (const url of ["/legends", "/legends/paul-morphy", "/learn/legends", "/legends?q=Nimzowitsch"]) {
    test(`${url}: axe clean (light and dark); desktop never scrolls the document; targets ≥ 44 px`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, url);
      if (url.startsWith("/legends?") || url === "/legends") await browserReady(page);
      await expectNoAxeViolations(page, { theme: "light" });
      await expectNoAxeViolations(page, { theme: "dark" });
      const m = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth }));
      expect(m.sh, "the document does not scroll on desktop (the region below the sub-nav does)").toBeLessThanOrEqual(m.ih + 1);
      expect(m.sw, "no sideways scroll").toBeLessThanOrEqual(m.iw + 1);
      const small = await page
        // The page's own controls and the sub-nav (the marketing header's auth buttons are WP-2's kit, tested there).
        .locator("main a:visible, main button:visible")
        .evaluateAll((els) =>
          els
            .map((e) => ({ t: (e.textContent ?? "").trim().slice(0, 30) || e.getAttribute("aria-label") || e.tagName, h: e.getBoundingClientRect().height }))
            .filter((x) => x.h > 0 && x.h < 44),
        );
      // Breadcrumb text links are inline text (WCAG 2.5.8 inline exception); everything else is ≥ 44 px.
      expect(small.filter((x) => x.t !== "Legends")).toEqual([]);
    });
  }
});

