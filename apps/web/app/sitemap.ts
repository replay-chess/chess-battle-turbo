import { MetadataRoute } from "next";
import { BLOG_CATEGORIES } from "@/lib/blog-types";
import { BLOG_AUTHORS, getBlogPosts, hasAuthorPage } from "@/lib/blog";
import { ECO_LETTERS } from "@/lib/catalog/eco";
import { BASE_URL } from "@/lib/seo";
import { latestModified, postModified } from "@/lib/sitemaps";
import { learnPublicOn } from "@/lib/seo/redirect";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const blogPosts = await getBlogPosts();
  const blogModified = latestModified(blogPosts);

  // Static pages
  const staticPages: MetadataRoute.Sitemap = [
    { url: BASE_URL, changeFrequency: "weekly", priority: 1.0 },
    {
      url: `${BASE_URL}/learn/openings`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${BASE_URL}/learn/legends`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    { url: `${BASE_URL}/pricing`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${BASE_URL}/blog`, ...(blogModified ? { lastModified: blogModified } : {}), changeFrequency: "weekly", priority: 0.8 },
    // Catalogue index pages. The individual legend/opening URLs live in
    // /sitemap-legends.xml and /sitemap-openings.xml (see lib/sitemaps.ts).
    { url: `${BASE_URL}/legends`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${BASE_URL}/openings`, changeFrequency: "weekly", priority: 0.8 },
    // Phase 8: the legend positions catalogue, served while the public Learn pages are on (LEARN_PUBLIC_V3=on).
    // FIX-3: and the five ECO family pages (`/openings/eco/<letter>`, lower case only: the route's params, the family
    // chips, the `?eco=` redirects and the pages' canonical URLs all use it; an upper-case letter is not a route).
    ...(learnPublicOn()
      ? [
          { url: `${BASE_URL}/legends/positions`, changeFrequency: "weekly" as const, priority: 0.8 },
          ...ECO_LETTERS.map((l) => ({ url: `${BASE_URL}/openings/eco/${l.toLowerCase()}`, changeFrequency: "weekly" as const, priority: 0.6 })),
        ]
      : []),
    { url: `${BASE_URL}/about`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE_URL}/press`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${BASE_URL}/help`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE_URL}/contact`, changeFrequency: "monthly", priority: 0.5 },
    {
      url: `${BASE_URL}/blog/editorial-policy`,
      changeFrequency: "yearly",
      priority: 0.4,
    },
    { url: `${BASE_URL}/terms`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${BASE_URL}/privacy`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${BASE_URL}/cookies`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${BASE_URL}/delete-account`, changeFrequency: "yearly", priority: 0.2 },
    // Phase 11 (WP-B; NEXT_PUBLIC_PUBLIC_V3 builds only, so the switch-off sitemap is today's): the licences page
    // (D24) and How we grade (P3's indexable page, linked from the v3 footer).
    ...(PUBLIC_V3
      ? ([
          { url: `${BASE_URL}/how-we-grade`, changeFrequency: "monthly", priority: 0.6 },
          { url: `${BASE_URL}/licenses`, changeFrequency: "yearly", priority: 0.2 },
        ] satisfies MetadataRoute.Sitemap)
      : []),
  ];

  // Blog post pages
  const blogPages: MetadataRoute.Sitemap = blogPosts.map((post) => ({
    url: `${BASE_URL}/blog/${post.slug}`,
    lastModified: postModified(post),
    changeFrequency: "monthly" as const,
    priority: 0.6,
  }));

  const categoryPages: MetadataRoute.Sitemap = Object.keys(BLOG_CATEGORIES)
    .filter(
      (category) =>
        blogPosts.filter((post) => post.category === category).length >= 2,
    )
    .map((category) => ({
      url: `${BASE_URL}/blog/category/${category}`,
      lastModified: latestModified(blogPosts.filter((post) => post.category === category)),
      changeFrequency: "weekly" as const,
      priority: 0.5,
    }));

  // seo-r1: people only (the house byline has no author page; its profilePath is /about, already listed).
  const authorPages: MetadataRoute.Sitemap = Object.values(BLOG_AUTHORS)
    .filter((author) => hasAuthorPage(author) && blogPosts.some((post) => post.authorId === author.id))
    .map((author) => ({
      url: `${BASE_URL}${author.profilePath}`,
      lastModified: latestModified(blogPosts.filter((post) => post.authorId === author.id)),
      changeFrequency: "monthly" as const,
      priority: 0.5,
    }));

  // NOTE: Profile pages are excluded — thin content that wastes crawl budget.

  return [...staticPages, ...categoryPages, ...authorPages, ...blogPages];
}
