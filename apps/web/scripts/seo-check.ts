// SEO checks against a running site: `pnpm --filter web test:seo [<base-url>] [--learn-public=on|off]`.
//
// Pages that must be indexable (200, title, description, `index, follow`, one H1, a self canonical), the structured-data
// rules, the RSS feed, sitemap.xml, robots.txt and the catalogue sitemaps.
//
// Phase 8 (plan D8-5, D8-12, §3.1 seo-check row, §7.5): the redirect map and the public Learn catalogue.
// - LEARN_PUBLIC_V3=on (the new public pages): `/try`, `/try/*` → /legends/positions; `/openings?eco=C` →
//   /openings/eco/c; `/learn` → /legends; `/legends/<cuid>`, `/openings/<cuid>` → the slug URL; `/position/<slug>` →
//   /legends/positions/<slug>; `/position/<opening cuid>?type=opening` → /openings/<slug>. **307**, or **308** when the
//   site reports `env: "production"` on /api/health. The catalogue pages and the three slug sitemaps (legends, openings,
//   positions) are checked; no sitemap URL is a cuid; robots.txt disallows the member Learn pages and /legacy/.
// - switch off (today's pages): `/try` → /pricing (308, P1's permanent rule) and the cuid sitemaps, no positions sitemap.
// The mode is read from the site (`/legends/positions` answers 200 only with the switch on) unless --learn-public says.
//
// Before P8 this script still expected the removed `/try` page to be indexable and the old help FAQ wording; both
// assertions now check what the site serves (the `/try` redirect, the current FAQ question).
import assert from "node:assert/strict";
import { parseSitemapXml } from "@/lib/sitemaps";

const args = process.argv.slice(2);
const baseUrl = (args.find((argument) => argument.startsWith("http")) ?? "http://localhost:3000").replace(/\/+$/, "");
const learnArg = args.find((a) => a.startsWith("--learn-public="))?.split("=")[1];
const publishedSlugs = [
  "morphy-anderssen-kings-gambit-rook-invasion",
  "kasparov-karpov-valencia-2009-nf6-sacrifice",
  "game-of-the-century-byrne-vs-fischer-1956",
];
/** seo-r1: posts under the house byline (ReplayChess): Organization author schema, byline to /about. */
const houseSlugs = new Set(["game-of-the-century-byrne-vs-fischer-1956"]);
const draftSlugs = ["kasparov-karpov-knight-sacrifice-valencia-2009"];
const CUID = /^c[a-z0-9]{20,31}$/;

function match(html: string, expression: RegExp, message: string) {
  const result = html.match(expression)?.[1];
  assert.ok(result, message);
  return result;
}

async function fetchPage(pathname: string) {
  const response = await fetch(`${baseUrl}${pathname}`, { redirect: "manual" });
  return { response, body: await response.text() };
}

async function checkIndexablePage(pathname: string) {
  const { response, body } = await fetchPage(pathname);
  assert.equal(response.status, 200, `${pathname} must return 200`);
  assert.ok(!response.headers.get("location"), `${pathname} must not redirect`);
  assert.match(body, /<title>[^<]+<\/title>/, `${pathname} needs a title`);
  assert.match(
    body,
    /<meta name="description" content="[^"]+"\/>/,
    `${pathname} needs a description`,
  );
  assert.match(
    body,
    /<meta name="robots" content="index, follow"\/>/,
    `${pathname} must be indexable`,
  );
  // One visible H1 whose text is not empty (inline markup inside it is allowed).
  const h1s = [...body.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/g)];
  assert.equal(h1s.length, 1, `${pathname} needs exactly one H1 (found ${h1s.length})`);
  assert.ok(h1s[0]![1]!.replace(/<[^>]+>/g, "").trim(), `${pathname} needs a visible H1`);

  const canonical = match(
    body,
    /<link rel="canonical" href="([^"]+)"\/>/,
    `${pathname} needs a canonical`,
  );
  assert.equal(
    new URL(canonical).pathname.replace(/\/$/, "") || "/",
    pathname.split("?")[0]!.replace(/\/$/, "") || "/",
  );
  return body;
}

/** A redirect with the expected status whose Location's path is `to`. */
async function checkRedirect(from: string, to: string, status: number) {
  const { response } = await fetchPage(from);
  assert.equal(response.status, status, `${from} must answer ${status} (got ${response.status})`);
  const location = response.headers.get("location");
  assert.ok(location, `${from} must redirect`);
  const target = new URL(location, baseUrl);
  assert.equal(target.pathname, to, `${from} → ${to} (got ${target.pathname}${target.search})`);
}

async function jsonData<T>(pathname: string): Promise<T> {
  const response = await fetch(`${baseUrl}${pathname}`);
  assert.equal(response.status, 200, `${pathname} must return 200`);
  return ((await response.json()) as { data: T }).data;
}

const health = await jsonData<{ env?: string }>("/api/health");
const production = health.env === "production";
const learnPublic =
  learnArg === "on" ? true : learnArg === "off" ? false : (await fetchPage("/legends/positions")).response.status === 200;
/** D8-5: 307 on dev and test, 308 only in production. */
const catalogueRedirectStatus = production ? 308 : 307;
console.log(`seo-check: ${baseUrl} (env ${health.env ?? "unknown"}, LEARN_PUBLIC_V3 ${learnPublic ? "on" : "off"})`);

await checkIndexablePage("/blog");
await checkIndexablePage("/learn/openings");
await checkIndexablePage("/learn/legends");
await checkIndexablePage("/press");
// Catalogue pages are public and indexable (the play actions behind them are
// what stays auth-gated). A regression here silently hides ~3,700 pages.
await checkIndexablePage("/openings");
await checkIndexablePage("/legends");
await checkIndexablePage("/blog/author/rohit-pandit");
await checkIndexablePage("/blog/editorial-policy");
await checkIndexablePage("/pricing");

const home = await fetchPage("/");
assert.equal(home.response.status, 200);
assert.ok(
  !home.body.includes('"@type":"AggregateRating"'),
  "Homepage must not publish unsupported aggregate ratings",
);
assert.ok(
  !home.body.includes('"@type":"FAQPage"'),
  "Homepage must not mark up a hidden FAQ",
);

const pricing = await fetchPage("/pricing");
assert.equal(pricing.response.status, 200);
assert.ok(
  !pricing.body.includes('"@type":"AggregateRating"'),
  "Pricing must not publish unsupported aggregate ratings",
);
assert.match(pricing.body, /"@type":"FAQPage"/);

const help = await fetchPage("/help");
assert.equal(help.response.status, 200);
assert.match(help.body, /"@type":"FAQPage"/);
// The trial question: the pre-v3 help page's wording, or the v3 FAQ's (content/help.ts; seo-r1: the old wording alone
// failed every NEXT_PUBLIC_PUBLIC_V3 build).
assert.match(help.body, /Can I try ReplayChess before paying\?|Is there a free trial\?/);

// The free guest demo (/try) is gone: its old links redirect (P1: → /pricing, permanent; P8 with the public Learn
// pages: → the legend positions, 307/308 by environment).
if (learnPublic) {
  await checkRedirect("/try", "/legends/positions", catalogueRedirectStatus);
  await checkRedirect("/try/kasparov", "/legends/positions", catalogueRedirectStatus);
} else {
  await checkRedirect("/try", "/pricing", 308);
  await checkRedirect("/try/kasparov", "/pricing", 308);
}

for (const pathname of ["/community", "/docs/api", "/careers"]) {
  const page = await fetchPage(pathname);
  // The v3 site (NEXT_PUBLIC_PUBLIC_V3) sends /docs/api to /help (307, 308 in production; seo-r1: this script still
  // expected the pre-v3 page).
  if (pathname === "/docs/api" && [307, 308].includes(page.response.status)) {
    assert.match(page.response.headers.get("location") ?? "", /\/help$/, "/docs/api redirects to /help");
    continue;
  }
  assert.equal(page.response.status, 200);
  assert.match(
    page.body,
    /<meta name="robots" content="noindex, follow"\/>/,
    `${pathname} must remain out of the index until it has a live product`,
  );
}

for (const slug of publishedSlugs) {
  const pathname = `/blog/${slug}`;
  await checkIndexablePage(pathname);
  const { body } = await fetchPage(pathname);
  assert.match(
    body,
    /"@type":"BlogPosting"/,
    `${pathname} needs BlogPosting JSON-LD`,
  );
  if (houseSlugs.has(slug)) {
    assert.match(body, /"author":\{"@type":"Organization","@id":"[^"]+\/#organization","name":"ReplayChess"/, `${pathname} needs the Organization author`);
    assert.ok(!body.includes('"author":{"@type":"Person"'), `${pathname} must not name a person as author`);
    continue;
  }
  assert.match(
    body,
    /"@type":"Person","name":"Rohit Pandit"/,
    `${pathname} needs named author schema`,
  );
  // The pre-v3 article shows the author's photo; the v3 article (data-testid="blog-post-v3") draws initials.
  if (!body.includes('data-testid="blog-post-v3"')) {
    assert.match(
      body,
      /\/images\/authors\/rohit-pandit\.webp/,
      `${pathname} needs the optimized author image`,
    );
  }
  assert.match(
    body,
    /\/blog\/author\/rohit-pandit/,
    `${pathname} must link its byline to the internal author profile`,
  );
}

for (const slug of draftSlugs) {
  const { response } = await fetchPage(`/blog/${slug}`);
  assert.equal(response.status, 404, `Draft ${slug} must return 404`);
}

for (const category of [
  "strategy-improvement",
  "openings",
  "replaychess-news",
]) {
  const thinCategory = await fetchPage(`/blog/category/${category}`);
  assert.equal(thinCategory.response.status, 200);
  assert.match(
    thinCategory.body,
    /<meta name="robots" content="noindex, follow"\/>/,
  );
}

const populatedCategory = await fetchPage(
  "/blog/category/famous-games-players",
);
assert.equal(populatedCategory.response.status, 200);
assert.match(
  populatedCategory.body,
  /<meta name="robots" content="index, follow"\/>/,
);

const rss = await fetchPage("/blog/rss.xml");
assert.equal(rss.response.status, 200);
assert.match(
  rss.response.headers.get("content-type") ?? "",
  /application\/rss\+xml/,
);
assert.equal((rss.body.match(/<item>/g) ?? []).length, publishedSlugs.length);
for (const slug of draftSlugs)
  assert.ok(!rss.body.includes(slug), `RSS must exclude draft ${slug}`);

const sitemap = await fetchPage("/sitemap.xml");
assert.equal(sitemap.response.status, 200);
assert.ok(
  !sitemap.body.includes("/status"),
  "Sitemap must exclude the missing status page",
);
assert.ok(
  !sitemap.body.includes("/play</loc>"),
  "Sitemap must exclude auth-redirected /play",
);
assert.ok(!sitemap.body.includes("/try</loc>"), "Sitemap must exclude the /try redirect");
for (const pathname of [
  "/learn/openings",
  "/learn/legends",
  "/openings",
  "/legends",
  ...(learnPublic ? ["/legends/positions", ...["a", "b", "c", "d", "e"].map((l) => `/openings/eco/${l}`)] : []),
  "/press",
  "/blog/author/rohit-pandit",
  "/blog/editorial-policy",
]) {
  assert.ok(
    sitemap.body.includes(`${pathname}</loc>`),
    `Sitemap must include ${pathname}`,
  );
}
for (const pathname of ["/community", "/docs/api", "/careers"]) {
  assert.ok(
    !sitemap.body.includes(`${pathname}</loc>`),
    `Sitemap must exclude ${pathname}`,
  );
}
for (const slug of publishedSlugs)
  assert.ok(sitemap.body.includes(`/blog/${slug}</loc>`));
for (const slug of draftSlugs)
  assert.ok(!sitemap.body.includes(slug), `Sitemap must exclude draft ${slug}`);

// robots.txt: the member Learn pages and the legacy copies are disallowed (P8); the catalogue stays crawlable.
const robotsTxt = await fetchPage("/robots.txt");
assert.equal(robotsTxt.response.status, 200);
const disallowed = [...robotsTxt.body.matchAll(/^Disallow: (.+)$/gm)].map((m) => m[1]!.trim());
for (const path of ["/learn/lessons", "/play/legend", "/legacy/"]) {
  assert.ok(disallowed.includes(path), `robots.txt must disallow ${path}`);
}
for (const path of ["/legends", "/legends/positions", "/openings", "/learn/legends", "/learn/openings"]) {
  assert.ok(!disallowed.some((rule) => path.startsWith(rule)), `robots.txt must not block ${path}`);
}
// seo-r1 (v3 site: P11's /sign-in rule is there): the signed-in app pages are disallowed, the public ones are not.
if (disallowed.includes("/sign-in")) {
  for (const path of ["/home", "/coach", "/membership", "/profile$", "/settings", "/train", "/challenge", "/onboarding", "/checkout", "/u/", "/email/"]) {
    assert.ok(disallowed.includes(path), `robots.txt must disallow ${path}`);
  }
  for (const path of ["/blog/", "/pricing", "/tournaments", "/t/x", "/s/x", "/p/x", "/profile/x", "/how-we-grade"]) {
    assert.ok(!disallowed.some((rule) => !rule.endsWith("$") && path.startsWith(rule)), `robots.txt must not block ${path}`);
  }
}
// seo-r1: the blog index's lastmod is its newest post's date.
assert.match(sitemap.body, /<loc>[^<]+\/blog<\/loc>\s*<lastmod>\d{4}-\d{2}-\d{2}/, "the /blog sitemap entry has a lastmod");

// Catalogue sitemaps: one per catalogue so Search Console reports them
// separately. Each must be well-formed and its first URL must be a real,
// indexable, self-canonical page.
const catalogueSitemaps: (readonly [string, string])[] = [
  ["/sitemap-legends.xml", "/legends/"],
  ["/sitemap-openings.xml", "/openings/"],
  ...(learnPublic ? [["/sitemap-positions.xml", "/legends/positions/"] as const] : []),
];
const firstOf: Record<string, string> = {};
for (const [file, prefix] of catalogueSitemaps) {
  assert.ok(
    robotsTxt.body.includes(`Sitemap: ${new URL(file, "https://www.playchess.tech").href}`),
    `robots.txt must list ${file}`,
  );
  const catalogue = await fetchPage(file);
  assert.equal(catalogue.response.status, 200, `${file} must return 200`);
  assert.match(
    catalogue.response.headers.get("content-type") ?? "",
    /application\/xml/,
    `${file} must be served as XML`,
  );
  const locs = parseSitemapXml(catalogue.body).map((u) => new URL(u.loc).pathname);
  assert.ok(locs.length > 0, `${file} must contain at least one URL`);
  // seo-r1: the openings sitemap also lists the curated (indexable) drill pages of those openings.
  const prefixes = file === "/sitemap-openings.xml" && learnPublic ? [prefix, "/learn/openings/drill/"] : [prefix];
  assert.ok(
    locs.every((pathname) => prefixes.some((p) => pathname.startsWith(p))),
    `${file} must only contain ${prefixes.join(" or ")} URLs`,
  );
  if (learnPublic) {
    const cuids = locs.filter((pathname) => CUID.test(pathname.split("/").pop()!));
    assert.deepEqual(cuids, [], `${file} must list slug URLs only`);
  }
  firstOf[file] = locs[0]!;
  await checkIndexablePage(locs[0]!);
}

if (learnPublic) {
  // The public Learn pages not covered above (S1 and a family page).
  await checkIndexablePage("/legends/positions");
  await checkIndexablePage("/openings/eco/c");
  // The family pages exist in lower case only (FIX-3, P8-FX-14): the sitemap never lists an upper-case one.
  assert.ok(!/\/openings\/eco\/[A-E]<\/loc>/.test(sitemap.body), "Sitemap must list the ECO family pages in lower case only");

  // The redirect map (D8-5, D8-12, §7.5).
  await checkRedirect("/openings?eco=C", "/openings/eco/c", catalogueRedirectStatus);
  await checkRedirect("/openings?eco=e", "/openings/eco/e", catalogueRedirectStatus);
  await checkRedirect("/learn", "/legends", catalogueRedirectStatus);
  const positionSlug = firstOf["/sitemap-positions.xml"]!.split("/").pop()!;
  await checkRedirect(`/position/${positionSlug}`, `/legends/positions/${positionSlug}`, catalogueRedirectStatus);
  // cuid URLs (the public catalogue APIs carry the refs): the legend and opening pages redirect to their slugs.
  const legends = await jsonData<{ slug: string; ref: string }[]>("/api/legends");
  assert.ok(legends.length > 0, "CAT-1 lists the visible legends");
  await checkRedirect(`/legends/${legends[0]!.ref}`, `/legends/${legends[0]!.slug}`, catalogueRedirectStatus);
  const index = await jsonData<{ rows: [string, string, string, string][] }>("/api/openings/index?family=c");
  const italian = index.rows.find((r) => r[0] === "italian-game") ?? index.rows[0]!;
  await checkRedirect(`/openings/${italian[3]}`, `/openings/${italian[0]}`, catalogueRedirectStatus);
  await checkRedirect(`/position/${italian[3]}?type=opening`, `/openings/${italian[0]}`, catalogueRedirectStatus);
  const unknown = await fetchPage("/position/czzzzzzzzzzzzzzzzzzzzzzzzz");
  assert.equal(unknown.response.status, 404, "an unknown /position ref is a 404");
} else {
  const positions = await fetchPage("/sitemap-positions.xml");
  assert.equal(positions.response.status, 404, "no positions sitemap while the public Learn pages are off");
}

console.log(`SEO checks passed against ${baseUrl}`);
