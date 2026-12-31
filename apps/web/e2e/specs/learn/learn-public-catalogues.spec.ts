// The public Learn catalogues (phase-08 plan §12.3 `learn-public-catalogues.spec.ts`; §1.2 step 1; §9.3; §11 "CDN
// safety" and "SEO hygiene"), signed out, with the public Learn pages on (LEARN_PUBLIC_V3=on, testServerEnv), over the
// catalogue rows the P8 pipelines wrote (seed-content, B11, B3, the openings seed, J8, J7).
//
// For the 11 public URLs (§1.2's nine, the on-demand King's Gambit page and the Italian drill page): 200; exactly one
// h1, in the served HTML as well as in the DOM; a <title> and a meta description; the robots meta of the build's rule
// (fix-r14b item 6: "index, follow" only on production, E2E_EXPECT_INDEXABLE=1; "noindex, nofollow" elsewhere, as the
// X-Robots-Tag header); the expected
// JSON-LD @types; no Set-Cookie. A second request is a cache HIT: `x-nextjs-cache: HIT` on a local production server
// (`next start`, @prod-build), `x-vercel-cache: HIT` against the dev URL (E2E_BASE_URL, @remote). Every CAT-* read the
// pages and islands use answers without Set-Cookie and without `Vary: Cookie`, with its Vercel-Cache-Tag.
import { expect, test } from "../../fixtures/telemetry";

type PageCase = { path: string; types: string[]; title: RegExp };

/** fix-r14b item 6: only a production build is indexable (lib/seo/site-metadata.ts robotsMetadata). */
const INDEXABLE = process.env.E2E_EXPECT_INDEXABLE === "1";

const PAGES: PageCase[] = [
  { path: "/legends", types: ["CollectionPage", "BreadcrumbList"], title: /Chess Legends/ },
  { path: "/legends/paul-morphy", types: ["Person", "BreadcrumbList"], title: /Paul Morphy/ },
  { path: "/legends/positions", types: ["CollectionPage", "BreadcrumbList"], title: /Legend Positions/ },
  { path: "/legends/positions/kasparov-topalov-1999", types: ["CreativeWork", "BreadcrumbList"], title: /Kasparov vs Topalov/ },
  { path: "/openings", types: ["CollectionPage", "BreadcrumbList"], title: /Chess Opening Trainer/ },
  { path: "/openings/eco/c", types: ["CollectionPage", "BreadcrumbList"], title: /ECO C/ },
  { path: "/openings/italian-game", types: ["LearningResource", "BreadcrumbList"], title: /Italian Game \(C50\)/ },
  { path: "/learn/legends", types: ["Article", "BreadcrumbList"], title: /Learn From the Games/ },
  { path: "/learn/openings", types: ["Article"], title: /Chess Openings: Learn Plans/ },
  // Rendered on demand (popularity rank > the prerendered set; §8.1 slugify turns the apostrophe into "-").
  { path: "/openings/king-s-gambit-accepted-bishop-s-gambit", types: ["LearningResource", "BreadcrumbList"], title: /King's Gambit Accepted: Bishop's Gambit/ },
  { path: "/learn/openings/drill/italian-game", types: [], title: /Drill the Italian Game/ },
];

const BASE = process.env.E2E_BASE_URL ?? "";
const REMOTE = BASE !== "" && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(BASE);

/** Every JSON-LD @type of a served document (top-level, arrays and @graph). */
function jsonLdTypes(html: string): string[] {
  const out = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      if (typeof o["@type"] === "string") out.add(o["@type"]);
      if (o["@graph"]) walk(o["@graph"]);
    }
  };
  for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) walk(JSON.parse(m[1]!));
  return [...out];
}

test.describe("public Learn catalogues @p8 @smoke @public", () => {
  for (const p of PAGES) {
    test(`${p.path}: 200, one h1, title, description, robots, JSON-LD, no cookie`, async ({ page, request }) => {
      const res = await request.get(p.path);
      expect(res.status(), `${p.path} status`).toBe(200);
      expect(res.headers()["set-cookie"], `${p.path}: a public page sets no cookie`).toBeUndefined();
      const html = await res.text();
      expect(html.match(/<h1[\s>]/g)?.length ?? 0, `${p.path}: one h1 in the served HTML`).toBe(1);
      // fix-r14b item 6: the page meta follows the X-Robots-Tag rule (indexable only on a production build).
      expect(html, `${p.path}: robots meta`).toMatch(INDEXABLE ? /<meta name="robots" content="index, follow"/ : /<meta name="robots" content="noindex, nofollow"/);
      const types = jsonLdTypes(html);
      for (const t of p.types) expect(types, `${p.path}: JSON-LD @type ${t}`).toContain(t);
      expect(types, `${p.path}: the site's Organization`).toContain("Organization");

      await page.goto(p.path);
      await expect(page).toHaveTitle(p.title);
      await expect(page.locator("h1"), `${p.path}: one h1 in the DOM`).toHaveCount(1);
      const description = await page.locator('meta[name="description"]').getAttribute("content");
      expect((description ?? "").length, `${p.path}: a meta description`).toBeGreaterThan(40);
      // fix-r20 item 8: on a phone the position page replaces the marketing header with its own back bar (Phase 8 board
      // V3TryPosition phone: LearnBoardFrame hides the header below the tab-bar breakpoint when a page brings a phone bar).
      const phoneBar = page.getByTestId("position-phone-bar");
      if (p.path.startsWith("/legends/positions/") && (await phoneBar.isVisible())) {
        await expect(page.getByTestId("mkt-nav").first(), `${p.path}: the phone bar instead of the header`).toBeHidden();
        await expect(phoneBar.getByRole("link", { name: "Back to all positions" })).toHaveAttribute("href", "/legends/positions");
      } else {
        await expect(page.getByTestId("mkt-nav").first(), `${p.path}: the marketing header`).toBeVisible();
      }
      await expect(page.locator("[data-rc-nav]"), `${p.path}: no app navigation`).toHaveCount(0);
    });
  }

  test("a second request is a cache HIT on a production server (x-nextjs-cache) @prod-build @local-only", async ({ request }) => {
    for (const p of PAGES) {
      await request.get(p.path);
      // Self-hosted Next answers STALE on the first reads of an on-demand page an earlier process generated; then HIT.
      await expect
        .poll(async () => (await request.get(p.path)).headers()["x-nextjs-cache"], { message: `${p.path}: x-nextjs-cache`, timeout: 30_000 })
        .toBe("HIT");
    }
  });

  test("a second request is an edge HIT on the dev URL (x-vercel-cache) @remote", async ({ request }) => {
    test.skip(!REMOTE, "x-vercel-cache exists only behind Vercel's edge (E2E_BASE_URL=<dev URL>)");
    for (const p of PAGES) {
      await request.get(p.path);
      await expect.poll(async () => (await request.get(p.path)).headers()["x-vercel-cache"], { message: `${p.path}: x-vercel-cache`, timeout: 30_000 }).toBe("HIT");
    }
  });

  test("CAT-* reads: no Set-Cookie, no Vary: Cookie, a Vercel-Cache-Tag", async ({ request }) => {
    const reads = [
      "/api/legends",
      "/api/openings",
      "/api/openings?q=c50",
      "/api/openings/italian-game",
      "/api/openings/index?family=c",
      "/api/positions?collection=legend-practice",
      "/api/positions?collection=legend:paul-morphy",
      "/api/positions/kasparov-topalov-1999",
    ];
    for (const path of reads) {
      const res = await request.get(path);
      expect(res.status(), `${path} status`).toBe(200);
      const h = res.headers();
      expect(h["set-cookie"], `${path}: no Set-Cookie`).toBeUndefined();
      expect(h["vary"] ?? "", `${path}: no Vary: Cookie`).not.toMatch(/cookie/i);
      expect(h["vercel-cache-tag"] ?? "", `${path}: Vercel-Cache-Tag`).not.toBe("");
      expect(h["cache-control"] ?? "", `${path}: a public tier`).toMatch(/public|s-maxage/);
    }
  });
});
