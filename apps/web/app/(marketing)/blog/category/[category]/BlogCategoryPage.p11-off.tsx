import { notFound } from "next/navigation";
import { Navbar } from "@/app/components/Navbar";
import { Footer } from "@/app/components/Footer";
import { BlogCard } from "@/app/(marketing)/blog/_components/BlogCard";
import { CategoryNav } from "@/app/(marketing)/blog/_components/CategoryNav";
import { BLOG_CATEGORIES } from "@/lib/blog-types";
import { getPostsByCategory, isBlogCategory } from "@/lib/blog";
import { LegacyPublicPage } from "@/components/marketing/LegacyPublicPage";

interface Props {
  params: Promise<{ category: string }>;
}

async function LegacyBlogCategoryPage({ params }: Props) {
  const { category } = await params;
  if (!isBlogCategory(category)) notFound();
  const posts = await getPostsByCategory(category);
  const definition = BLOG_CATEGORIES[category];

  return (
    <div className="min-h-screen bg-cb-bg text-cb-text">
      <Navbar breadcrumbLabel={definition.label} />
      <main className="px-6 pb-24 pt-32 sm:pt-40">
        <header className="mx-auto max-w-3xl text-center">
          <p className="font-sans text-[10px] uppercase tracking-[0.3em] text-cb-text-muted">
            Journal category
          </p>
          <h1 className="mt-4 font-serif text-5xl text-cb-text sm:text-6xl">
            {definition.label}
          </h1>
          <p className="mx-auto mt-5 max-w-2xl font-sans text-base leading-7 text-cb-text-muted">
            {definition.description}
          </p>
        </header>
        <div className="mx-auto mt-10 max-w-7xl">
          <CategoryNav active={category} />
          <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {posts.map((post) => (
              <BlogCard key={post.slug} post={post} />
            ))}
          </div>
          {posts.length === 0 && (
            <p className="mt-12 border border-cb-border p-8 text-center font-sans text-sm text-cb-text-muted">
              The first article in this category is being prepared.
            </p>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}

// Phase 11 (WP0-SHELL; interface check R0.1, R0.2): with NEXT_PUBLIC_PUBLIC_V3 on, this pre-v3 page gets Clerk and
// TanStack Query from LegacyPublicPage and hides the v3 marketing chrome (it draws its own) until its v3 variant
// replaces it; off, it renders exactly as before.
export function BlogCategoryPage(props: Props) {
  return <LegacyPublicPage><LegacyBlogCategoryPage {...props} /></LegacyPublicPage>;
}
