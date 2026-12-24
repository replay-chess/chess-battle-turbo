// The v3 marketing pages (phase-11 plan §12.3 `marketing.spec.ts`; S5-S8, S10, D24; boards V3About, V3BlogIndex,
// V3BlogPost, V3Help, V3Legal). Runs on an on-build (NEXT_PUBLIC_PUBLIC_V3=on, the Playwright config's default); the
// switch-off pages are flags-off.spec.ts's. Data: the static pages, the real MDX posts in content/blog, content/help.ts,
// content/legal/*, and member A's real Clerk session on rc-p11 for the signed-in rail (no write). @p11 @public
import AxeBuilder from "@axe-core/playwright";
import { type Page } from "@playwright/test";
import { COACH_LIMITS } from "../../../lib/billing/coach-limits";
import { BILLING_PROVIDER_INFO } from "../../../lib/billing/providers/info";
import { AI_PROVIDER } from "../../../lib/coach/ai-provider";
import { signIn } from "../../fixtures/auth";
import { expect, test } from "../../fixtures/telemetry";

// Served by a shared `next dev` while other packages build: triple the per-test budget, never the assertions'.
test.beforeEach(() => test.slow());

const POST = "/blog/kasparov-karpov-valencia-2009-nf6-sacrifice";
const PROCESSORS = ["Vercel", "Neon", "Oracle Cloud", "Cloudflare", "Clerk", "PostHog", "Sentry", "Resend", "Google"];

async function oneViewport(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({ sh: document.scrollingElement!.scrollHeight, ih: innerHeight, sw: document.scrollingElement!.scrollWidth, iw: innerWidth }));
  expect(m.sh, "the page itself never scrolls (lock)").toBeLessThanOrEqual(m.ih);
  expect(m.sw, "no horizontal scroll").toBeLessThanOrEqual(m.iw);
}

async function axeClean(page: Page, selector = "main"): Promise<void> {
  const r = await new AxeBuilder({ page }).include(selector).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test.describe("about @p11 @public @smoke", () => {
  test("the four principles, the CTAs, one viewport on desktop, axe @state:V3About.default", async ({ page, isMobile }) => {
    await page.goto("/about", { waitUntil: "load" });
    await expect(page.getByTestId("about-v3")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Your own games are the best teacher\.\s*We help you learn from them\./);
    for (const p of ["The board is sacred", "One decision per screen", "Explain, don't flatter", "Verified, then spoken"]) {
      await expect(page.getByRole("heading", { level: 3, name: p })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: /How Coaching Works/ })).toHaveAttribute("href", "/#how");
    await expect(page.getByRole("link", { name: "Contact Us" })).toHaveAttribute("href", "/contact");
    await expect(page.getByTestId("marketing-navbar")).toHaveCount(0);
    // fix-r3 (staging 2026-12-04 item 11): without the owner's team line, Press & partnerships is a plain line, not a
    // framed card holding one link.
    const press = page.getByTestId("about-press");
    await expect(press.getByRole("link", { name: "Press & partnerships" })).toBeVisible();
    expect(await press.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
    if (!isMobile) await oneViewport(page);
    await axeClean(page);
  });
});

test.describe("blog @p11 @public", () => {
  test("index: featured post with its board, the grid, category links change the URL @state:V3BlogIndex.default", async ({ page }) => {
    await page.goto("/blog", { waitUntil: "load" });
    await expect(page.getByTestId("blog-index-v3")).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Category" });
    await expect(nav.getByRole("link", { name: "All" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("blog-featured")).toBeVisible();
    // The featured post is the newest one (seo-r1: the Game of the Century, Black to move in its key position).
    await expect(page.getByTestId("blog-featured").getByRole("img")).toHaveAttribute("aria-label", /the key position\. (White|Black) to move\./);
    await expect(page.getByTestId("blog-card").first()).toBeVisible();
    await nav.getByRole("link", { name: "Legends" }).click();
    await expect(page).toHaveURL(/\/blog\/category\/famous-games-players$/);
    await expect(page.getByRole("navigation", { name: "Category" }).getByRole("link", { name: "Legends" })).toHaveAttribute("aria-current", "page");
    await axeClean(page);
  });

  test("a category with no post: the empty state and noindex @state:V3BlogIndex.empty_category", async ({ page }) => {
    await page.goto("/blog/category/endgames", { waitUntil: "load" });
    await expect(page.getByRole("heading", { name: "No posts in Endgames yet." })).toBeVisible();
    await expect(page.getByRole("link", { name: "See All Posts" })).toHaveAttribute("href", "/blog");
    await expect(page.getByTestId("blog-empty")).toContainText("The first one is in the works. Meanwhile, the Legends posts cover a few famous endgames.");
    await expect(page.getByTestId("blog-empty").getByRole("link", { name: "Legends posts" })).toHaveAttribute("href", "/blog/category/famous-games-players");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });

  test("a tag filter of the index is noindex, follow (S6, FIX-1)", async ({ request }) => {
    const res = await request.get("/blog?tag=openings");
    expect(res.status()).toBe(200);
    expect(res.headers()["x-robots-tag"]).toContain("noindex");
  });

  test("the author and editorial-policy pages are in the v3 shell: no legacy Navbar, no Clerk (FIX-1, plan M4)", async ({ page }) => {
    for (const path of ["/blog/author/rohit-pandit", "/blog/editorial-policy"]) {
      const scripts: string[] = [];
      page.on("request", (r) => {
        if (r.resourceType() === "script" && /clerk/i.test(r.url())) scripts.push(r.url());
      });
      await page.goto(path, { waitUntil: "load" });
      await expect(page.getByTestId("mkt-topnav"), path).toBeVisible();
      await expect(page.getByTestId("marketing-navbar"), path).toHaveCount(0);
      await expect(page.locator("[data-rc-legacy-page]"), path).toHaveCount(0);
      await expect(page.locator('a[href="/docs/api"]'), path).toHaveCount(0);
      expect(scripts, `${path}: no clerk-js`).toEqual([]);
      page.removeAllListeners("request");
    }
  });

  test("a post: breadcrumb, contents with a scrollspy, rail CTA for a visitor, JSON-LD @state:V3BlogPost.default", async ({ page, isMobile }) => {
    await page.goto(POST, { waitUntil: "load" });
    await expect(page.getByTestId("blog-post-v3")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Blog / Legends");
    const cta = page.getByTestId("blog-rail-cta");
    await expect(cta).toHaveText(/Start 7-day free trial/);
    await expect(cta).toHaveAttribute("href", `/pricing?source=${encodeURIComponent(`blog:${POST.slice(6)}`)}`);
    const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).join("\n");
    expect(ld).toContain('"BlogPosting"');
    expect(ld).toContain('"BreadcrumbList"');
    if (!isMobile) {
      const toc = page.getByRole("navigation", { name: "On this page" });
      const links = toc.getByRole("link");
      await expect(links.first()).toHaveAttribute("aria-current", "true");
      const last = links.last();
      const id = (await last.getAttribute("href"))!.slice(1);
      // The post's interactive boards load lazily and grow the page while it scrolls: scroll until the heading stays.
      await expect(async () => {
        await page.evaluate((h) => document.getElementById(h)!.scrollIntoView({ block: "start" }), id);
        await expect(last).toHaveAttribute("aria-current", "true", { timeout: 1_000 });
      }).toPass({ timeout: 30_000 });
      await expect(links.first()).not.toHaveAttribute("aria-current", "true");
    }
  });

  test("a post for a signed-in member without a catalogue position keeps the trial target (no positionSlug)", async ({ page }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_A_PASSWORD!);
    await page.goto(POST, { waitUntil: "load" });
    await expect(page.getByTestId("blog-rail-cta")).toHaveAttribute("data-target", "trial");
  });
});

test.describe("help @p11 @public @smoke", () => {
  test("`/` focuses the search; a query with no answer shows Contact Support; Esc clears @state:V3Help.default @state:V3Help.no_results", async ({ page, isMobile }) => {
    test.skip(isMobile, "the `/` shortcut is for a fine pointer");
    await page.goto("/help", { waitUntil: "load" });
    await expect(page.getByTestId("help-v3")).toBeVisible();
    await oneViewport(page);
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search help" });
    await expect(search).toBeFocused();
    await search.fill("refund to paypal");
    await expect(page.getByRole("heading", { name: "No answers for “refund to paypal”." })).toBeVisible();
    await expect(page.getByTestId("help-no-results").getByRole("link", { name: "Contact Support" })).toHaveAttribute("href", "/contact?topic=other");
    await expect(page.getByTestId("help-live")).toHaveText("No answers");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(page.getByTestId("help-answer-list")).toBeVisible();
    await search.fill("import games");
    await expect(page.getByTestId("help-live")).toHaveText(/^\d+ answers?$/);
    // The kit's clear button (FIX-1, UI m10): empties the search and keeps focus in it.
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(page.getByRole("button", { name: "Clear search" })).toHaveCount(0);
  });

  test("Skip to Content is the first Tab stop of the marketing and auth shells (FIX-1, UI m9)", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard");
    for (const [path, target] of [["/about", "mkt-content"], ["/terms", "mkt-content"], ["/sign-in", "auth-main"]] as const) {
      await page.goto(path, { waitUntil: "load" });
      await page.keyboard.press("Tab");
      const skip = page.getByRole("link", { name: "Skip to Content" });
      await expect(skip, path).toBeFocused();
      await expect(skip, path).toBeInViewport();
      await page.keyboard.press("Enter");
      await expect(page.locator(`#${target}`), path).toBeFocused();
    }
  });

  test("topics: five, Getting started first; a topic shows its answers", async ({ page }) => {
    await page.goto("/help", { waitUntil: "load" });
    const topics = page.getByRole("group", { name: "Topics" }).getByRole("button");
    await expect(topics).toHaveCount(5);
    await expect(topics.first()).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("group", { name: "Topics" }).getByRole("button", { name: /Billing/ }).click();
    await expect(page.locator("details[data-answer]")).toHaveCount(6);
    await expect(page.locator('details[data-answer="how-do-i-cancel"] summary')).toHaveText("How do I cancel?");
  });

  test("deep links: #a-how-do-i-cancel and #fair-use open their answers; fair use prints COACH_LIMITS", async ({ page }) => {
    await page.goto("/help#a-how-do-i-cancel", { waitUntil: "load" });
    await expect(page.locator('details[data-answer="how-do-i-cancel"]')).toHaveAttribute("open", "");
    await expect(page.locator('details[data-answer="how-do-i-cancel"]')).toContainText("15-day money-back guarantee");
    await page.goto("/help#fair-use", { waitUntil: "load" });
    const fair = page.locator('details[data-answer="fair-use"]');
    await expect(fair).toHaveAttribute("open", "");
    for (const n of [COACH_LIMITS.member.perDay, COACH_LIMITS.member.perMonth, COACH_LIMITS.trial.perDay, COACH_LIMITS.trial.perTrial]) {
      await expect(fair).toContainText(String(n));
    }
    const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).join("\n");
    expect(ld).toContain('"FAQPage"');
    await axeClean(page);
  });
});

test.describe("legal @p11 @public", () => {
  test("four documents with aria-current, contents anchors, one viewport on desktop @state:V3Legal.default", async ({ page, isMobile }) => {
    for (const [path, label, title] of [
      ["/terms", "Terms", "Terms of Service"],
      ["/privacy", "Privacy", "Privacy Policy"],
      ["/cookies", "Cookies", "Cookie Policy"],
      ["/licenses", "Licences", "Third-Party Licences"],
    ] as const) {
      await page.goto(path, { waitUntil: "load" });
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      const sw = page.getByRole("navigation", { name: "Legal documents" });
      await expect(sw.getByRole("link")).toHaveCount(4);
      await expect(sw.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
      if (!isMobile) {
        await oneViewport(page);
        const first = page.getByTestId("legal-toc").getByRole("link").first();
        const id = (await first.getAttribute("href"))!.slice(1);
        await expect(page.locator(`h2[id="${id}"]`)).toBeAttached();
      }
    }
    await axeClean(page);
  });

  test("privacy lists every processor of architecture §3.3.1: the payment provider by its legal name, the AI provider by name", async ({ page }) => {
    await page.goto("/privacy", { waitUntil: "load" });
    const table = page.getByRole("region", { name: "Processors" });
    for (const p of PROCESSORS) await expect(table.getByRole("cell", { name: p, exact: true })).toBeVisible();
    // The merchant of record is named (it sells to the member and appears on receipts), from the adapter's provider info.
    await expect(table.getByRole("cell", { name: BILLING_PROVIDER_INFO.legalName, exact: true })).toBeVisible();
    await expect(table.getByRole("cell", { name: AI_PROVIDER.name, exact: true })).toBeVisible();
    const text = await page.getByTestId("legal-article").innerText();
    expect(text).not.toMatch(/anthropic|openai|claude|gpt/i);
    // The payment provider's name comes only from lib/billing/providers/info.ts (BILLING_PROVIDER_INFO), never typed here.
  });

  test("/licenses: Stockfish with its source tag and the written offer; the engine files are served", async ({ page, request }) => {
    await page.goto("/licenses", { waitUntil: "load" });
    const article = page.getByTestId("legal-article");
    await expect(article).toContainText("Stockfish 18");
    await expect(article).toContainText("GPL-3.0");
    await expect(article.getByRole("link", { name: "https://github.com/nmrugg/stockfish.js/tree/v18.0.5" })).toHaveAttribute("href", "https://github.com/nmrugg/stockfish.js/tree/v18.0.5");
    await expect(article).toContainText("Written offer");
    for (const name of ["COPYING", "SOURCE.txt"]) {
      const href = await article.getByRole("link", { name, exact: true }).getAttribute("href");
      expect((await request.get(href!)).status()).toBe(200);
    }
  });
});

test.describe("redirects and robots on a dev build @p11 @public", () => {
  test("/docs/api → 307 /help (308 only in production)", async ({ request }) => {
    const res = await request.get("/docs/api", { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toMatch(/\/help$/);
  });

  test("robots.txt disallows everything and every response says noindex", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    const text = await robots.text();
    expect(text).toMatch(/User-Agent: \*\s*\nDisallow: \/\s*$/im);
    expect(text).not.toMatch(/Allow: \//);
    for (const p of ["/about", "/help", "/licenses"]) {
      expect((await request.get(p)).headers()["x-robots-tag"], p).toMatch(/noindex/);
    }
  });
});

// Telemetry (phase-11 plan §10.1, X6): the marketing pages' client events reach the sink with their closed property
// sets (the fixture's consent cookie allows analytics; the registry and PII audit run after every test).
test.describe("marketing telemetry @p11 @public", () => {
  test("about: about_viewed once, about_cta_clicked with the link's id", async ({ page, telemetry }) => {
    await page.goto("/about", { waitUntil: "load" });
    await telemetry.expect("about_viewed", {}, { source: "client", count: 1 });
    await page.getByRole("link", { name: "Contact Us" }).click();
    await telemetry.expect("about_cta_clicked", { cta: "contact" }, { source: "client", count: 1 });
    await expect(page).toHaveURL(/\/contact$/);
    await telemetry.expect("contact_viewed", { topic_param: "none" }, { source: "client", count: 1 });
  });

  test("blog: index and category, card, post, contents, read depth, related and the rail CTA", async ({ page, telemetry, isMobile }) => {
    // Read depth is sampled for 25 % of readers (READ_DEPTH_SAMPLE): this reader is in the sample.
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.goto("/blog", { waitUntil: "load" });
    await telemetry.expect("blog_index_viewed", { category: "all" }, { source: "client", count: 1 });
    await page.getByRole("navigation", { name: "Category" }).getByRole("link", { name: "Legends" }).click();
    await telemetry.expect("blog_category_clicked", { category: "famous-games-players" }, { source: "client", count: 1 });
    await expect(page).toHaveURL(/\/blog\/category\/famous-games-players$/);
    const card = page.locator("[data-blog-post]").filter({ visible: true }).first();
    const slug = (await card.getAttribute("data-blog-post"))!;
    await card.click();
    await telemetry.expect("blog_post_card_clicked", { slug }, { source: "client", count: 1 });
    await expect(page).toHaveURL(new RegExp(`/blog/${slug}$`));
    await telemetry.expect("blog_post_viewed", { slug, category: "famous-games-players" }, { source: "client", count: 1 });

    if (!isMobile) {
      const toc = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
      const headingId = (await toc.nth(1).getAttribute("href"))!.slice(1);
      await toc.nth(1).click();
      await telemetry.expect("blog_toc_clicked", { slug, heading_id: headingId }, { source: "client", count: 1 });
    }
    // Scroll to the end (the interactive boards grow the page while it loads): every depth once.
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await telemetry.expect("blog_read_depth", { slug, pct: 100 }, { source: "client", count: 1, timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    for (const pct of [25, 50, 75]) await telemetry.expect("blog_read_depth", { slug, pct }, { source: "client", count: 1 });

    const related = page.locator("[data-blog-related]").first();
    const to = (await related.getAttribute("data-blog-related"))!;
    await related.click();
    await telemetry.expect("blog_related_clicked", { from: slug, to }, { source: "client", count: 1 });
    await expect(page).toHaveURL(new RegExp(`/blog/${to}$`));
    await page.getByTestId("blog-rail-cta").click();
    await telemetry.expect("blog_rail_cta_clicked", { slug: to, signed_in: false, target: "trial" }, { source: "client", count: 1 });
  });

  test("help: viewed, searched, no results, a topic, an answer, Contact Support", async ({ page, telemetry }) => {
    await page.goto("/help", { waitUntil: "load" });
    await telemetry.expect("help_viewed", {}, { source: "client", count: 1 });
    await page.getByRole("group", { name: "Topics" }).getByRole("button", { name: /Billing/ }).click();
    await telemetry.expect("help_topic_selected", { topic: "billing" }, { source: "client", count: 1 });
    await page.locator('details[data-answer="how-do-i-cancel"] summary').click();
    await telemetry.expect("help_answer_opened", { answer_id: "how-do-i-cancel" }, { source: "client", count: 1 });
    const search = page.getByRole("searchbox", { name: "Search help" });
    await search.fill("refund to paypal");
    await expect(page.getByTestId("help-no-results")).toBeVisible();
    // The typed text never leaves the page: only its length and the result count.
    telemetry.forbid("paypal");
    await telemetry.expect("help_searched", { q_len: 16, results: 0 }, { source: "client" });
    await telemetry.expect("help_no_results", { q_len: 16 }, { source: "client" });
    await page.getByTestId("help-no-results").getByRole("link", { name: "Contact Support" }).click();
    await telemetry.expect("help_contact_clicked", { from: "no_results" }, { source: "client", count: 1 });
    await expect(page).toHaveURL(/\/contact\?topic=other$/);
    await telemetry.expect("contact_viewed", { topic_param: "other" }, { source: "client", count: 1 });
  });
});

// regression: phone-header-no-menu (staging pass 8-9-11 m10): signed out on a phone, the header had the logo and Sign
// In only, so Learn, Blog and Pricing were reachable from the footer alone. The menu button opens the four sections.
test.describe("phone header menu @p11 @public", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const path of ["/", "/about"]) {
    test(`${path}: Menu opens Coaching, Learn, Blog, Pricing; Escape closes it; a link navigates`, async ({ page }) => {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const button = page.getByTestId("mkt-phone-menu").filter({ visible: true });
      await expect(button).toHaveAttribute("aria-expanded", "false");
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height), "a 44 px target").toBeGreaterThanOrEqual(44);
      await button.click();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      const list = page.getByTestId("mkt-phone-menu-list").filter({ visible: true });
      await expect(list.getByRole("link")).toHaveText(["Coaching", "Learn", "Blog", "Pricing"]);
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(button).toBeFocused();
      await button.click();
      await page.getByTestId("mkt-phone-menu-list").filter({ visible: true }).getByRole("link", { name: "Pricing" }).click();
      await page.waitForURL(/\/pricing$/);
      const sw = await page.evaluate(() => document.scrollingElement!.scrollWidth - innerWidth);
      expect(sw, "no horizontal scroll").toBeLessThanOrEqual(0);
    });
  }
});

// regression: about-no-footer-short-laptop (staging pass 8-9-11 m11): at 1440×682 the compact footer (and its Cookie
// settings) was dropped from 700 px of height down, leaving /about with no way back to the cookie choice.
test.describe("compact footer on a short laptop @p11 @public", () => {
  test.use({ viewport: { width: 1440, height: 682 } });
  test("/about keeps the footer with Cookie settings, legal line without a placeholder, and does not scroll", async ({ page }) => {
    await page.goto("/about", { waitUntil: "domcontentloaded" });
    const footer = page.getByTestId("mkt-footer-compact");
    await expect(footer).toBeVisible();
    await expect(footer.getByRole("button", { name: "Cookie settings" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Legal entity name");
    await oneViewport(page);
  });
});
