// /dev/ui/p11/blog-index (phase-11 plan S6; allocation §1.1.4): the v3 blog index in every V3BlogIndex state, on the
// page's own view and the real MDX posts (no network). Fails closed outside dev/test (app/dev/layout.tsx;
// prod-guard.spec.ts proves the 404).
//   state=default|loading|empty_category   category=<slug> (default "all"; empty_category uses "endgames")
// The real pages reach `default` (/blog, /blog/category/famous-games-players) and `empty_category`
// (/blog/category/endgames, no post yet); `loading` is seen only on a slow client navigation.
import type { Metadata } from "next";
import { BlogIndexView, type BlogIndexState } from "@/app/(marketing)/blog/_components/v3/BlogIndexView";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { getBlogPosts, getFeaturedBlogPost } from "@/lib/blog";
import { v3CategoryLabel } from "@/lib/blog-types";

export const metadata: Metadata = { title: "Blog Index Demo", robots: { index: false, follow: false } };

const STATES: readonly BlogIndexState[] = ["default", "loading", "empty_category"];
type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function BlogIndexDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const s = first(sp.state);
  const state: BlogIndexState = (STATES as readonly string[]).includes(s ?? "") ? (s as BlogIndexState) : "default";
  const c = first(sp.category);
  const category = state === "empty_category" ? (c && v3CategoryLabel(c) ? c : "endgames") : c && v3CategoryLabel(c) ? c : "all";
  const [all, featured] = await Promise.all([getBlogPosts(), getFeaturedBlogPost()]);
  const posts = category === "all" ? all : all.filter((p) => p.category === category);
  return (
    <div className="flex min-h-dvh flex-col bg-cb-bg font-sans text-cb-text" data-testid="blog-index-demo" data-demo={`V3BlogIndex.${state}`}>
      <MarketingTopNav />
      <BlogIndexView category={category} posts={state === "empty_category" ? [] : posts} featured={featured} state={state} demo />
      <MarketingFooter variant="full" />
    </div>
  );
}
