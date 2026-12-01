// `/blog/category/[category]` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S6; board V3BlogIndex `default` and
// `empty_category`). A variant point: compiled in place of ./BlogCategoryPage.p11-off.tsx. Static per category
// (generateStaticParams in page.tsx: the v3 categories incl. the new `endgames`, `dynamicParams = false`).
import { notFound } from "next/navigation";
import { getBlogPosts, getFeaturedBlogPost } from "@/lib/blog";
import { v3CategoryLabel } from "@/lib/blog-types";
import { BlogIndexView } from "../../_components/v3/BlogIndexView";

interface Props {
  params: Promise<{ category: string }>;
}

export async function BlogCategoryPage({ params }: Props) {
  const { category } = await params;
  if (!v3CategoryLabel(category)) notFound();
  const [all, featured] = await Promise.all([getBlogPosts(), getFeaturedBlogPost()]);
  const posts = all.filter((p) => p.category === category);
  return <BlogIndexView category={category} posts={posts} featured={featured} />;
}
