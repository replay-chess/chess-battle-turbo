import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Navbar } from "@/app/components/Navbar";
import { Footer } from "@/app/components/Footer";
import { AuthorCard } from "@/app/(marketing)/blog/_components/AuthorCard";
import { BlogCard, formatBlogDate } from "@/app/(marketing)/blog/_components/BlogCard";
import { ArticleStockfishProvider } from "@/app/(marketing)/blog/_components/ArticleStockfishProvider";
import { BLOG_CATEGORIES } from "@/lib/blog-types";
import {
  authorJsonLd,
  getBlogAuthor,
  hasAuthorPage,
  getBlogPostBySlug,
  getRelatedPosts,
} from "@/lib/blog";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { getBlogTagHref, normalizeBlogTag } from "@/lib/blog-tags";
import { LegacyPublicPage } from "@/components/marketing/LegacyPublicPage";
import { withChessNotation } from "@/components/mdx/heading-notation";

interface Props {
  params: Promise<{ slug: string }>;
}

const previewDrafts =
  process.env.NODE_ENV === "development" &&
  process.env.BLOG_PREVIEW_DRAFTS === "true";

async function LegacyBlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await getBlogPostBySlug(slug, previewDrafts);
  if (!post) notFound();

  const author = getBlogAuthor(post.authorId);
  const relatedPosts = await getRelatedPosts(post);
  const canonical = `${BASE_URL}/blog/${post.slug}`;
  const published = `${post.publishedAt}T00:00:00+00:00`;
  const modified = `${post.updatedAt ?? post.publishedAt}T00:00:00+00:00`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
    datePublished: published,
    dateModified: modified,
    image: {
      "@type": "ImageObject",
      url: `${BASE_URL}${post.heroImage.src}`,
      width: post.heroImage.width,
      height: post.heroImage.height,
    },
    author: { ...authorJsonLd(author), ...(hasAuthorPage(author) ? { image: `${BASE_URL}${author.image.src}` } : {}) },
    publisher: {
      "@type": "Organization",
      name: "ReplayChess",
      url: BASE_URL,
      logo: { "@type": "ImageObject", url: `${BASE_URL}/chess-logo-bnw.png` },
    },
    articleSection: BLOG_CATEGORIES[post.category].label,
    keywords: post.tags.join(", "),
  };

  return (
    <div className="min-h-screen bg-cb-bg text-cb-text">
      <Navbar breadcrumbLabel={post.title} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <main>
        <article>
          <header className="mx-auto max-w-4xl px-4 pb-10 pt-32 sm:px-6 sm:pt-40">
            <Link
              href="/blog"
              className="font-sans text-xs uppercase tracking-[0.16em] text-cb-text-muted transition-colors hover:text-cb-text"
            >
              ← All articles
            </Link>
            <div className="mt-9 flex flex-wrap items-center gap-3 font-sans text-[10px] uppercase tracking-[0.14em] text-cb-text-muted">
              <Link
                href={`/blog/category/${post.category}`}
                className="border border-cb-border px-2 py-1 text-cb-text-secondary hover:border-cb-border-strong"
              >
                {BLOG_CATEGORIES[post.category].label}
              </Link>
              <span>{post.readTime}</span>
            </div>
            <h1 className="mt-5 font-serif text-4xl leading-[1.08] text-cb-text sm:text-5xl md:text-6xl">
              {withChessNotation(post.title)}
            </h1>
            <p className="mt-5 max-w-3xl font-sans text-lg leading-8 text-cb-text-muted">
              {post.description}
            </p>
            <div className="mt-7 flex items-center gap-3">
              <Image
                src={author.image.src}
                alt={author.image.alt}
                width={40}
                height={40}
                className="h-10 w-10 rounded-full object-cover"
              />
              <div className="font-sans text-xs leading-5 text-cb-text-muted">
                <Link
                  href={author.profilePath}
                  className="text-cb-text-secondary underline decoration-cb-border-strong underline-offset-4"
                >
                  {author.name}
                </Link>
                <p>
                  <time dateTime={published}>
                    {formatBlogDate(post.publishedAt)}
                  </time>
                  {post.updatedAt && (
                    <>
                      {" "}
                      · Updated{" "}
                      <time dateTime={modified}>
                        {formatBlogDate(post.updatedAt)}
                      </time>
                    </>
                  )}
                </p>
              </div>
            </div>
            <nav
              aria-label="Article tags"
              className="mt-6 flex flex-wrap gap-2"
            >
              {post.tags.map((tag) => (
                <Link
                  key={normalizeBlogTag(tag)}
                  href={getBlogTagHref(tag)}
                  className="border border-cb-border px-2.5 py-1 font-sans text-[11px] text-cb-text-muted transition-colors hover:border-cb-border-strong hover:text-cb-text"
                >
                  {tag}
                </Link>
              ))}
            </nav>
          </header>

          <div className="relative mx-auto aspect-[16/9] max-w-6xl overflow-hidden border-y border-cb-border sm:border">
            <Image
              src={post.heroImage.src}
              alt={post.heroImage.alt}
              fill
              priority
              sizes="(max-width: 1152px) 100vw, 1152px"
              className="object-cover"
            />
          </div>

          <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
            <div className="blog-prose">
              <ArticleStockfishProvider>
                <post.Content />
              </ArticleStockfishProvider>
            </div>
            <AuthorCard author={author} />
          </div>
        </article>

        {relatedPosts.length > 0 && (
          <section
            className="border-t border-cb-border px-6 py-16"
            aria-labelledby="related-articles"
          >
            <div className="mx-auto max-w-7xl">
              <h2
                id="related-articles"
                className="mb-7 font-serif text-3xl text-cb-text"
              >
                Continue learning
              </h2>
              <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
                {relatedPosts.map((related) => (
                  <BlogCard key={related.slug} post={related} />
                ))}
              </div>
            </div>
          </section>
        )}
      </main>
      <Footer />
    </div>
  );
}

// Phase 11 (WP0-SHELL; interface check R0.1, R0.2): with NEXT_PUBLIC_PUBLIC_V3 on, this pre-v3 page gets Clerk and
// TanStack Query from LegacyPublicPage and hides the v3 marketing chrome (it draws its own) until its v3 variant
// replaces it; off, it renders exactly as before.
export function BlogPostPage(props: Props) {
  return <LegacyPublicPage><LegacyBlogPostPage {...props} /></LegacyPublicPage>;
}
