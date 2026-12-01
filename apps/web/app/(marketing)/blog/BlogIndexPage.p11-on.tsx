// `/blog` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S6; board V3BlogIndex). A variant point: compiled in place of
// ./BlogIndexPage.p11-off.tsx by config/build/p11.mjs. Static (SSG, D5): the posts are the MDX files in content/blog
// (lib/blog.ts); the query is never read, so `?tag=` URLs answer this index (canonical /blog).
import { getBlogPosts, getFeaturedBlogPost } from "@/lib/blog";
import { BlogIndexView } from "./_components/v3/BlogIndexView";

interface Props {
  searchParams: Promise<{ tag?: string | string[] }>;
}

// The props are the route's (same signature as the pre-v3 page); this static page does not read them.
export async function BlogIndexPage(...args: [Props]) {
  void args;
  const [posts, featured] = await Promise.all([getBlogPosts(), getFeaturedBlogPost()]);
  return <BlogIndexView category="all" posts={posts} featured={featured} />;
}
