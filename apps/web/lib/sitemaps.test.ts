// Catalogue sitemaps (phase-08 plan D8-5, §3.1 sitemaps rows, §12 "the sitemaps validate and list slugs only"): the
// slug-mode entry builders, the robots.txt list per switch value, and `parseSitemapXml`, the strict structural check of
// the XML against the sitemap protocol (urlset > url > loc, optional lastmod/changefreq/priority, in that order, escaped).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogueSitemaps,
  drillSitemapEntries,
  latestModified,
  postModified,
  legendSitemapEntries,
  openingSitemapEntries,
  parseSitemapXml,
  positionSitemapEntries,
  renderSitemap,
  sitemapResponse,
  type SitemapEntry,
} from "./sitemaps";

const NOW = new Date("2026-11-18T10:00:00Z");
describe("catalogueSitemaps (robots.txt)", () => {
  it("off: today's two sitemaps; on: plus the positions sitemap", () => {
    assert.deepEqual(catalogueSitemaps(false), [
      "https://www.playchess.tech/sitemap-legends.xml",
      "https://www.playchess.tech/sitemap-openings.xml",
    ]);
    assert.deepEqual(catalogueSitemaps(true), [
      "https://www.playchess.tech/sitemap-legends.xml",
      "https://www.playchess.tech/sitemap-openings.xml",
      "https://www.playchess.tech/sitemap-positions.xml",
    ]);
  });
});

describe("slug-mode entries", () => {
  it("legends: one /legends/<slug> per visible card", () => {
    assert.deepEqual(legendSitemapEntries([{ slug: "paul-morphy" }, { slug: "garry-kasparov" }]), [
      { loc: "https://www.playchess.tech/legends/paul-morphy", changefreq: "monthly", priority: 0.7 },
      { loc: "https://www.playchess.tech/legends/garry-kasparov", changefreq: "monthly", priority: 0.7 },
    ]);
  });

  it("openings: ECO then name order; narrated 0.7, mainline 0.6, variation 0.5", () => {
    const rows = [
      { slug: "sicilian-defense", eco: "B20", name: "Sicilian Defense", isMainline: true, hasExplanation: false },
      { slug: "italian-game", eco: "C50", name: "Italian Game", isMainline: true, hasExplanation: true },
      { slug: "italian-game-c51", eco: "C51", name: "Italian Game", isMainline: false, hasExplanation: false },
      { slug: "amar-opening", eco: "A00", name: "Amar Opening", isMainline: true, hasExplanation: false },
    ];
    assert.deepEqual(
      openingSitemapEntries(rows).map((e) => [e.loc.replace("https://www.playchess.tech", ""), e.priority]),
      [
        ["/openings/amar-opening", 0.6],
        ["/openings/sicilian-defense", 0.6],
        ["/openings/italian-game", 0.7],
        ["/openings/italian-game-c51", 0.5],
      ],
    );
    assert.equal(openingSitemapEntries(rows).every((e) => e.lastmod === undefined), true);
  });

  it("positions: verified only, available only, practice set first in priority", () => {
    const rows = [
      { slug: "kasparov-topalov-1999", verified: true, availableFrom: null, practiceOrder: 1 },
      { slug: "opera-game", verified: true, availableFrom: "2026-11-18T09:59:59Z", practiceOrder: 5 },
      { slug: "upcoming-position", verified: true, availableFrom: "2026-11-18T10:00:01Z", practiceOrder: 6 },
      { slug: "unverified-legacy-row", verified: false, availableFrom: null, practiceOrder: null },
      { slug: "featured-position", verified: true, availableFrom: null, practiceOrder: null },
    ];
    assert.deepEqual(
      positionSitemapEntries(rows, NOW).map((e) => [e.loc.replace("https://www.playchess.tech", ""), e.priority]),
      [
        ["/legends/positions/kasparov-topalov-1999", 0.8],
        ["/legends/positions/opera-game", 0.8],
        ["/legends/positions/featured-position", 0.6],
      ],
    );
  });
});

describe("renderSitemap + parseSitemapXml", () => {
  it("is well-formed sitemap XML and escapes", () => {
    const entries: SitemapEntry[] = [
      { loc: "https://www.playchess.tech/legends/paul-morphy", changefreq: "monthly", priority: 0.7 },
      { loc: "https://www.playchess.tech/openings/x?a=1&b=<2>", lastmod: new Date("2026-01-02T03:04:05Z"), priority: 0.5 },
    ];
    assert.deepEqual(parseSitemapXml(renderSitemap(entries)), [
      { loc: "https://www.playchess.tech/legends/paul-morphy", priority: 0.7, lastmod: undefined },
      { loc: "https://www.playchess.tech/openings/x?a=1&b=<2>", priority: 0.5, lastmod: "2026-01-02T03:04:05.000Z" },
    ]);
    assert.deepEqual(parseSitemapXml(renderSitemap([])), []);
  });

  it("rejects anything that is not the protocol's structure", () => {
    const ok = renderSitemap([{ loc: "https://www.playchess.tech/legends/paul-morphy", priority: 0.7 }]);
    for (const bad of [
      ok.replace('<?xml version="1.0" encoding="UTF-8"?>', ""),
      ok.replace("</urlset>", ""),
      ok.replace("<url>", "<url><foo/>"),
      ok.replace("<priority>0.7</priority>", "<priority>1.5</priority>"),
      ok.replace("<loc>https://www.playchess.tech/legends/paul-morphy</loc>", "<loc>https://x/a&b</loc>"),
      ok.replace("</url>", "</url><url><loc>x</loc><priority>0.5</priority><changefreq>monthly</changefreq></url>"),
      ok.replace("sitemaps.org/schemas/sitemap/0.9", "example.com/other"),
    ]) {
      assert.throws(() => parseSitemapXml(bad), /sitemap:/, bad);
    }
  });

  it("the response is XML, CDN-cached for an hour", () => {
    const res = sitemapResponse([]);
    assert.match(res.headers.get("content-type") ?? "", /^application\/xml/);
    assert.match(res.headers.get("cache-control") ?? "", /s-maxage=3600/);
  });
});

// seo-r1: the curated drills join the openings sitemap; blog listing pages carry their newest post's date.
describe("drillSitemapEntries (seo-r1)", () => {
  it("lists the openings with an authored drill line, by URL, and no other", () => {
    const rows = [
      { slug: "ruy-lopez", drillLine: "e4 e5 Nf3 Nc6 Bb5" },
      { slug: "amar-opening", drillLine: null },
      { slug: "italian-game", drillLine: "e4 e5 Nf3 Nc6 Bc4" },
    ];
    assert.deepEqual(
      drillSitemapEntries(rows).map((e) => [e.loc, e.priority, e.lastmod]),
      [
        ["https://www.playchess.tech/learn/openings/drill/italian-game", 0.6, undefined],
        ["https://www.playchess.tech/learn/openings/drill/ruy-lopez", 0.6, undefined],
      ],
    );
    assert.deepEqual(parseSitemapXml(renderSitemap(drillSitemapEntries(rows))).length, 2);
  });
});

describe("latestModified / postModified (seo-r1)", () => {
  const post = (publishedAt: string, updatedAt?: string) => ({ publishedAt, updatedAt }) as Parameters<typeof postModified>[0];
  it("a post's date is its update, else its publication; a list's is the newest; none without posts", () => {
    assert.equal(postModified(post("2026-07-14")).toISOString(), "2026-07-14T00:00:00.000Z");
    assert.equal(postModified(post("2026-07-14", "2026-08-01")).toISOString(), "2026-08-01T00:00:00.000Z");
    assert.equal(latestModified([post("2026-07-14"), post("2026-12-24"), post("2026-08-01", "2026-09-01")])?.toISOString(), "2026-12-24T00:00:00.000Z");
    assert.equal(latestModified([]), undefined);
  });
});
