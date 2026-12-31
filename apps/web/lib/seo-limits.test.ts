// seo-r1: the title and description limits of the public pages (titles ≤ 60 characters with the " | ReplayChess"
// suffix, descriptions ≤ 160), the helpers that keep generated ones inside them, and the landing page's head.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DESCRIPTION_MAX, PAGE_TITLE_MAX, TITLE_MAX, TITLE_TEMPLATE, BASE_URL, createMetadata, fitTitle, metaDescription } from "./seo";
import { SITE_DESCRIPTION, SITE_METADATA, SITE_TITLE, robotsMetadata } from "./seo/site-metadata";

describe("title and description limits", () => {
  it("the page part of a title leaves room for the suffix", () => {
    assert.equal(TITLE_MAX, 60);
    assert.equal(PAGE_TITLE_MAX, TITLE_MAX - " | ReplayChess".length);
    assert.equal(TITLE_TEMPLATE.replace("%s", "x".repeat(PAGE_TITLE_MAX)).length, TITLE_MAX);
  });

  it("fitTitle: the first candidate that fits, else the shortest", () => {
    assert.equal(fitTitle(["Bobby Fischer (1943–2008): Famous Chess Games", "Bobby Fischer: Famous Chess Games"]), "Bobby Fischer (1943–2008): Famous Chess Games");
    assert.equal(fitTitle(["Mikhail Botvinnik (1911–1995): Famous Chess Games", "Mikhail Botvinnik: Famous Chess Games"]), "Mikhail Botvinnik: Famous Chess Games");
    assert.equal(fitTitle(["x".repeat(80), "y".repeat(60)]), "y".repeat(60));
    assert.equal(fitTitle(["abc", "a"], 2), "a");
  });

  it("metaDescription: unchanged when short; else whole sentences, else a word boundary and an ellipsis", () => {
    assert.equal(metaDescription("  A short   bio. "), "A short bio.");
    const sentences = `${"First sentence that is long enough to count as a real one, with some words. ".repeat(2)}Third sentence that pushes it over.`;
    const s = metaDescription(sentences);
    assert.ok(s.length <= DESCRIPTION_MAX && s.endsWith("."), s);
    const words = "word ".repeat(60);
    const w = metaDescription(words);
    assert.ok(w.length <= DESCRIPTION_MAX && w.endsWith("…") && !w.includes("  "), w);
    assert.ok(!/[\s,]…$/.test(metaDescription(`${"a, ".repeat(70)}`)));
  });

  it("createMetadata: a self canonical on the production origin, Open Graph and Twitter cards", () => {
    const m = createMetadata({ title: "Chess Opening Trainer", description: "d".repeat(120), path: "/openings" });
    assert.equal(m.alternates?.canonical, `${BASE_URL}/openings`);
    assert.equal((m.openGraph as { url?: string }).url, `${BASE_URL}/openings`);
    assert.equal((m.twitter as { card?: string }).card, "summary_large_image");
    assert.equal(m.robots, undefined, "indexing follows the root rule (production only)");
  });
});

describe("the landing page's head (root metadata)", () => {
  it("names the search phrase within 60 characters and describes the product within 160", () => {
    assert.ok(SITE_TITLE.length <= TITLE_MAX, SITE_TITLE);
    assert.match(SITE_TITLE, /^AI Chess Coach/);
    assert.match(SITE_TITLE, / \| ReplayChess$/);
    assert.ok(SITE_DESCRIPTION.length >= 120 && SITE_DESCRIPTION.length <= DESCRIPTION_MAX, `${SITE_DESCRIPTION.length}`);
    assert.match(SITE_DESCRIPTION, /Chess\.com/);
    assert.match(SITE_DESCRIPTION, /7-day free trial/);
    assert.deepEqual(SITE_METADATA.title, { default: SITE_TITLE, template: "%s | ReplayChess" });
    assert.equal(SITE_METADATA.alternates?.canonical, BASE_URL);
  });

  it("is indexable only on a production build; dev, preview and test builds say noindex", () => {
    assert.deepEqual(robotsMetadata({ NEXT_PUBLIC_APP_ENV: "production" }), { index: true, follow: true });
    for (const env of ["dev", "test", "preview"]) assert.deepEqual(robotsMetadata({ NEXT_PUBLIC_APP_ENV: env }), { index: false, follow: false }, env);
    // The dev Vercel project deploys with VERCEL_ENV=production: its NEXT_PUBLIC_APP_ENV=dev must still win.
    assert.deepEqual(robotsMetadata({ NEXT_PUBLIC_APP_ENV: "dev", VERCEL_ENV: "production" }), { index: false, follow: false });
  });

  it("the canonical origin is the production site (www.playchess.tech) without NEXT_PUBLIC_SITE_URL, never a dev or preview URL", () => {
    assert.equal(BASE_URL, "https://www.playchess.tech");
  });
});
