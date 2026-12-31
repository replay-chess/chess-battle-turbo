// fix-r22 B, fix-r32: a production deployment with NEXT_PUBLIC_SITE_URL=https://www.playchess.tech says that origin everywhere the
// public origin reaches (canonical, og:url and og:image base, sitemaps, robots, JSON-LD, share and profile links, the
// billing return default, the noindex rule) and never shatranj.tech, which only redirects to it. node:test runs each file in its own
// process, so the env below is in place before any module reads it.
process.env.NEXT_PUBLIC_SITE_URL = "https://www.playchess.tech";
process.env.NEXT_PUBLIC_APP_ENV = "production";

import assert from "node:assert/strict";
import { test } from "node:test";

test("every public-origin consumer emits https://www.playchess.tech and nothing names shatranj.tech", async () => {
  const { BASE_URL, createMetadata } = await import("./seo");
  const { SITE_METADATA } = await import("./seo/site-metadata");
  const { CATALOGUE_SITEMAPS, legendSitemapEntries } = await import("./sitemaps");
  const { appUrl } = await import("./site-url");
  const { profileLink } = await import("../features/profile/model");
  const { PROFILE_HOST } = await import("../features/account/copy");
  const { OG_DOMAIN } = await import("./og/theme");
  const { resolveAppOrigin } = await import("./billing/return-url");
  const { nonCanonicalNoindex } = await import("./launch/canonical-host");

  assert.equal(BASE_URL, "https://www.playchess.tech");
  const page = createMetadata({ title: "Pricing", description: "x".repeat(60), path: "/pricing" });
  const seen = JSON.stringify({
    page,
    site: { ...SITE_METADATA, metadataBase: String(SITE_METADATA.metadataBase) },
    CATALOGUE_SITEMAPS,
    legends: legendSitemapEntries([{ slug: "paul-morphy" }]),
    share: appUrl("/join/ABCD2345"),
    profile: profileLink("martin_k"),
    PROFILE_HOST,
    OG_DOMAIN,
    billing: resolveAppOrigin({}, BASE_URL),
  });
  assert.doesNotMatch(seen, /shatranj/);
  assert.equal(page.alternates?.canonical, "https://www.playchess.tech/pricing");
  assert.equal(String(SITE_METADATA.metadataBase), "https://www.playchess.tech/");
  for (const s of CATALOGUE_SITEMAPS) assert.match(s, /^https:\/\/www\.playchess\.tech\/sitemap-/);
  assert.equal(legendSitemapEntries([{ slug: "paul-morphy" }])[0]!.loc, "https://www.playchess.tech/legends/paul-morphy");
  assert.equal(profileLink("martin_k"), "https://www.playchess.tech/@martin_k");
  assert.equal(PROFILE_HOST, "www.playchess.tech");
  assert.equal(OG_DOMAIN, "www.playchess.tech");
  // fix-r22 A: production is indexable on its own host, and only there.
  assert.equal(nonCanonicalNoindex("www.playchess.tech", process.env), false);
  assert.equal(nonCanonicalNoindex("shatranj.tech", process.env), true);
});
