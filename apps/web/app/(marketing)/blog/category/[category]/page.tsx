// `/blog/category/[category]` (phase-11 plan S6). A Phase 11 variant point: NEXT_PUBLIC_PUBLIC_V3 off renders today's
// category page (BlogCategoryPage.p11-off.tsx); on, the v3 index filtered to the category (BlogCategoryPage.p11-on.tsx),
// including the board's `empty_category` state for a category with no post yet (noindex). The params, the static
// params and the metadata are the route's and live here (server-only code, no client import cost either way).
import type { Metadata } from "next";
import { BLOG_CATEGORIES, V3_BLOG_CATEGORIES, v3CategoryLabel } from "@/lib/blog-types";
import { getBlogPosts, getPostsByCategory, isBlogCategory } from "@/lib/blog";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { BlogCategoryPage } from "./BlogCategoryPage.p11-off";

interface Props {
  params: Promise<{ category: string }>;
}

export const dynamicParams = false;

/** seo-r1: the <title> of each v3 category page (the page's h1 keeps the board's label). */
const V3_CATEGORY_TITLES: Readonly<Record<string, string>> = {
  "famous-games-players": "Famous Chess Games Explained",
  openings: "Chess Opening Articles",
  "strategy-improvement": "Chess Training and Improvement",
  endgames: "Chess Endgame Articles",
  "replaychess-news": "ReplayChess Product News",
};

export function generateStaticParams() {
  const slugs = PUBLIC_V3 ? V3_BLOG_CATEGORIES.map((c) => c.slug) : Object.keys(BLOG_CATEGORIES);
  return slugs.map((category) => ({ category }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category } = await params;
  if (PUBLIC_V3) {
    const label = v3CategoryLabel(category);
    if (!label) return { title: "Category Not Found", robots: { index: false, follow: false } };
    const count = (await getBlogPosts()).filter((p) => p.category === category).length;
    return createMetadata({
      // seo-r1: the search phrase of each category (≤ 60 characters with the suffix); unknown slugs keep the label.
      title: V3_CATEGORY_TITLES[category] ?? `${label} · Blog`,
      description: isBlogCategory(category) ? BLOG_CATEGORIES[category].description : `ReplayChess posts about ${label.toLowerCase()}.`,
      path: `/blog/category/${category}`,
      // The sitemap lists categories with 2+ posts (app/sitemap.ts); an empty or thin one is not indexed.
      noIndex: count < 2,
      noFollow: false,
    });
  }
  if (!isBlogCategory(category))
    return {
      title: "Category Not Found",
      robots: { index: false, follow: false },
    };
  const posts = await getPostsByCategory(category);
  const definition = BLOG_CATEGORIES[category];
  return createMetadata({
    title: `${definition.label} Articles`,
    description: definition.description,
    path: `/blog/category/${category}`,
    noIndex: posts.length < 2,
    noFollow: false,
  });
}

export default function BlogCategoryRoute(props: Props) {
  return <BlogCategoryPage {...props} />;
}
