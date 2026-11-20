// Unknown URLs (WP-D request, INTEGRATE-3; phase-11 plan §1 owner test step 4, §12.3 errors.spec "/nope signed out"):
// config/build/known-pages.mjs lists every page and route of app/, p11Webpack defines it as process.env.P11_KNOWN_PAGES
// in PUBLIC_V3 server/edge builds, and the classifier then classes a path that is neither listed nor served as
// `public_static` (middleware lets it through without Clerk; Next answers the static root 404). Real pages keep their
// class, so the fail-closed default still holds for every page the app has.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR, KNOWN_PAGES_ENV, knownPagePatterns, knownPagesJson, patternOfSegments } from "../../../config/build/known-pages.mjs";
import { compilePattern, createClassifier, knownPagesFrom, matcherFor, type RouteClassSet } from "./index";
import * as p01 from "./p01";
import * as p03 from "./p03";
import * as p05 from "./p05";
import * as p11 from "./p11";

const PHASES: readonly RouteClassSet[] = [p01, p03, p05, p11];
const patterns: string[] = knownPagePatterns(APP_DIR);
const withKnown = createClassifier(PHASES, knownPagesFrom(knownPagesJson(APP_DIR)));
const today = createClassifier(PHASES);

/** A concrete URL for an app/ route file ("[x]" → "x1", "[...x]" / "[[...x]]" → "a/b"), or null when it serves none. */
function sampleUrl(rel: string): string | null {
  const m = /^(.*?)\/?(page|route)\.(tsx?|jsx?|mdx?)$/.exec(rel);
  if (!m) return null;
  const segs: string[] = [];
  for (const s of m[1]!.split("/")) {
    if (!s || /^\(.*\)$/.test(s)) continue;
    if (s.startsWith("_") || s.startsWith("@") || s.startsWith("(.")) return null;
    if (s.startsWith("[[...") || s.startsWith("[...")) segs.push("a", "b");
    else if (s.startsWith("[")) segs.push(`${s.slice(1, -1)}1`);
    else segs.push(s);
  }
  return `/${segs.join("/")}`;
}

function routeFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...routeFiles(path.join(dir, e.name), r));
    else if (/^(page|route)\.(tsx?|jsx?|mdx?)$/.test(e.name)) out.push(r);
  }
  return out;
}

describe("known pages (config/build/known-pages.mjs)", () => {
  it("names the DefinePlugin key the classifier reads", () => {
    assert.equal(KNOWN_PAGES_ENV, "P11_KNOWN_PAGES");
  });

  it("every pattern compiles with the classifier's syntax", () => {
    assert.ok(patterns.length > 100, `only ${patterns.length} patterns`);
    for (const p of patterns) assert.doesNotThrow(() => compilePattern(p), p);
  });

  it("segment rules: groups dropped, private/slot/intercepting skipped, first dynamic segment ends the pattern", () => {
    assert.equal(patternOfSegments([]), "/");
    assert.equal(patternOfSegments(["(marketing)", "about"]), "/about");
    assert.equal(patternOfSegments(["(app)", "game", "[ref]"]), "/game/(.*)");
    assert.equal(patternOfSegments(["a", "[id]", "b"]), "/a/(.*)");
    assert.equal(patternOfSegments(["(auth)", "sign-in", "[[...rest]]"]), "/sign-in(.*)");
    assert.equal(patternOfSegments(["blog", "[...slug]"]), "/blog/(.*)");
    assert.equal(patternOfSegments(["[[...all]]"]), "/(.*)");
    assert.equal(patternOfSegments(["[id]"]), "/(.*)");
    assert.equal(patternOfSegments(["_p11", "x"]), null);
    assert.equal(patternOfSegments(["@modal", "x"]), null);
    assert.equal(patternOfSegments(["(.)photo", "x"]), null);
    assert.equal(patternOfSegments([], "sitemap.xml"), "/sitemap.xml");
  });

  it("every page and route file of app/ is known (a real page never falls to the unknown class)", () => {
    const known = matcherFor(patterns);
    const files = routeFiles(APP_DIR);
    assert.ok(files.length > 200, `only ${files.length} route files`);
    for (const f of files) {
      const url = sampleUrl(f);
      if (url) assert.ok(known(url), `${f} → ${url} is not in the known list`);
    }
  });

  it("metadata routes are known", () => {
    const known = matcherFor(patterns);
    assert.ok(known("/sitemap.xml"));
    assert.ok(known("/robots.txt"));
  });
});

describe("knownPagesFrom()", () => {
  it("is null for a missing, malformed or empty value (today's classifier)", () => {
    assert.equal(knownPagesFrom(undefined), null);
    assert.equal(knownPagesFrom(""), null);
    assert.equal(knownPagesFrom("not json"), null);
    assert.equal(knownPagesFrom("[]"), null);
    assert.equal(knownPagesFrom('["/a", 3]'), null);
    assert.equal(knownPagesFrom('{"a":1}'), null);
  });

  it("matches like matcherFor()", () => {
    const m = knownPagesFrom('["/a", "/b(.*)"]');
    assert.ok(m);
    assert.equal(m("/a"), true);
    assert.equal(m("/a/"), true);
    assert.equal(m("/b/c"), true);
    assert.equal(m("/c"), false);
  });
});

describe("classifier with the known pages (PUBLIC_V3 server/edge builds)", () => {
  const unknown = [
    "/nope",
    "/asdf/qwerty",
    "/abouts",
    "/helpdesk",
    "/Play",
    // BotID's proxy paths (withBotId rewrites, PUBLIC_V3 builds): no session needed, never a sign-in redirect.
    "/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/a-4-a/c.js",
    "/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/x",
  ];
  for (const p of unknown) {
    it(`${p}: signed_in today, public_static with the list`, () => {
      assert.equal(today(p), "signed_in");
      assert.equal(withKnown(p), "public_static");
    });
  }

  const real = [
    "/home",
    "/play",
    "/train",
    "/train/bank",
    "/games",
    "/game/abc123",
    "/review/abc123",
    "/settings/connected",
    "/onboarding/goals",
    "/checkout/activating",
    "/admin",
    "/dev/throw/app",
    "/queue",
    "/",
    "/pricing",
    "/sign-in",
    "/sign-in/factor-one",
    "/about",
    "/blog/x/y",
    "/r/8kq2xh4m",
    "/legends/kasparov",
    "/api/me",
    "/api/nope",
    "/wp-login.php",
  ];
  for (const p of real) {
    it(`${p} keeps its class (${today(p)})`, () => assert.equal(withKnown(p), today(p)));
  }

  it("a real but unlisted page stays signed_in (fail closed)", () => {
    const cls = createClassifier(PHASES, knownPagesFrom(JSON.stringify(["/secret-page"])));
    assert.equal(cls("/secret-page"), "signed_in");
    assert.equal(cls("/secret-page-2"), "public_static");
  });
});
