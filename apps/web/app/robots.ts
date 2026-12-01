import { MetadataRoute } from "next";
import { noindexFor } from "@/lib/auth/route-classes/rules";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { BASE_URL } from "@/lib/seo";
import { ROBOTS_DISALLOW } from "@/lib/seo/robots-rules";
import { CATALOGUE_SITEMAPS } from "@/lib/sitemaps";

// The Disallow list lives in lib/seo/robots-rules/ (one file per phase).
// Phase 11 (plan §3 `app/robots.ts` row; WP-B): on a NEXT_PUBLIC_PUBLIC_V3 build that is not production (dev,
// previews, local and CI builds) the whole site is disallowed, matching the `X-Robots-Tag: noindex` every response of
// such a build already carries. With the switch off the file is exactly today's.
export default function robots(): MetadataRoute.Robots {
  if (PUBLIC_V3 && noindexFor(process.env)) {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [...ROBOTS_DISALLOW],
    },
    sitemap: [`${BASE_URL}/sitemap.xml`, ...CATALOGUE_SITEMAPS],
  };
}
