// `/blog/[slug]` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S7; board V3BlogPost). A variant point: compiled in place
// of ./BlogPostPage.p11-off.tsx by config/build/p11.mjs. Static (SSG from the MDX posts). Flow page; the shell draws
// the full footer.
//
// Three columns at desktop width: "On this page" (scrollspy, Toc island) | the article (breadcrumb "Blog / Legends",
// h1, byline, the MDX body; boards inside the post are the post's own components, the interactive analysis board
// loads lazily) | the rail ("Train this idea" + RailCta, Related). At ≤ 1100 px: one column, max 760 px, no contents.
// JSON-LD: BlogPosting (today's) + BreadcrumbList. An unknown slug is notFound() (the signed-out 404).
import Link from "next/link";
import { notFound } from "next/navigation";
import { withChessNotation } from "@/components/mdx/heading-notation";
import { LazyArticleStockfishProvider } from "@/components/mdx/lazy-chess";
import { MKT_LABEL } from "@/components/marketing/styles";
import { authorJsonLd, getBlogAuthor, getBlogPostBySlug, getBlogPostHeadings, getRelatedPosts } from "@/lib/blog";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { cn } from "@/lib/utils";
import { BlogPostTelemetry } from "../_components/v3/BlogTelemetry";
import { categoryLabel, readMinutes, shortDate } from "../_components/v3/format";
import { RailCta } from "../_components/v3/RailCta";
import { Related } from "../_components/v3/Related";
import { Toc } from "../_components/v3/Toc";

interface Props {
  params: Promise<{ slug: string }>;
}

const previewDrafts = process.env.NODE_ENV === "development" && process.env.BLOG_PREVIEW_DRAFTS === "true";

/**
 * The board's prose (V3BlogPost `.prose`): 1.0625rem / 1.75 paragraphs, serif 2rem h2, over the MDX components. The
 * interactive analysis board breaks out of the column on the pre-v3 page; here it stays inside the article (the rail is
 * sticky beside it).
 */
const PROSE =
  "[&_[data-rc-analysis-board]]:left-0 [&_[data-rc-analysis-board]]:w-full [&_[data-rc-analysis-board]]:translate-x-0 [&>p]:mb-[18px] [&>p]:text-[1.0625rem] [&>p]:leading-[1.75] [&>p]:text-cb-text-secondary [&>h2]:mt-9 [&>h2]:mb-3.5 [&>h2]:scroll-mt-[5.5rem] [&>h2]:font-serif [&>h2]:text-[2rem] [&>h2]:leading-[1.1] [&>h2]:font-normal [&>h3]:scroll-mt-[5.5rem]";

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await getBlogPostBySlug(slug, previewDrafts);
  if (!post) notFound();
  const [author, related, headings] = await Promise.all([
    Promise.resolve(getBlogAuthor(post.authorId)),
    getRelatedPosts(post),
    getBlogPostHeadings(post.slug),
  ]);
  const canonical = `${BASE_URL}/blog/${post.slug}`;
  const label = categoryLabel(post);
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: post.title,
      description: post.description,
      mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
      datePublished: `${post.publishedAt}T00:00:00+00:00`,
      dateModified: `${post.updatedAt ?? post.publishedAt}T00:00:00+00:00`,
      image: { "@type": "ImageObject", url: `${BASE_URL}${post.heroImage.src}`, width: post.heroImage.width, height: post.heroImage.height },
      author: authorJsonLd(author),
      publisher: { "@id": `${BASE_URL}/#organization` },
      articleSection: label,
      keywords: post.tags.join(", "),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Blog", item: `${BASE_URL}/blog` },
        { "@type": "ListItem", position: 2, name: label, item: `${BASE_URL}/blog/category/${post.category}` },
        { "@type": "ListItem", position: 3, name: post.title, item: canonical },
      ],
    },
  ];

  return (
    <main
      className="mx-auto grid w-full max-w-[1280px] grid-cols-[168px_minmax(0,680px)_minmax(240px,1fr)] gap-10 px-8 pt-8 pb-16 max-[68.75rem]:max-w-[760px] max-[68.75rem]:grid-cols-[minmax(0,1fr)] max-sm:px-4"
      data-testid="blog-post-v3"
    >
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <BlogPostTelemetry slug={post.slug} category={post.category} articleId="blog-article" />
      <Toc slug={post.slug} headings={headings} />
      <article id="blog-article" className="min-w-0">
        <nav aria-label="Breadcrumb" className="mb-4">
          <Link href="/blog" className={cn(MKT_LABEL, "tap-target no-underline hover:text-cb-text")}>
            Blog
          </Link>
          <span className={MKT_LABEL}> / </span>
          <Link href={`/blog/category/${post.category}`} className={cn(MKT_LABEL, "tap-target no-underline hover:text-cb-text")}>
            {label}
          </Link>
        </nav>
        <h1 className="m-0 mb-3.5 font-serif text-[clamp(2.5rem,calc(2.4vw+2vh),3.75rem)] leading-none font-normal tracking-[-0.02em] max-sm:text-[2.25rem]">
          {withChessNotation(post.title)}
        </h1>
        <div className="mb-7 flex items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-flex size-8 flex-none items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill font-mono text-label text-cb-text-soft"
          >
            {initialsOf(author.name)}
          </span>
          <span className="text-ui">
            <Link href={author.profilePath} className="tap-target text-cb-text underline decoration-current/25 underline-offset-3">
              {author.name}
            </Link>{" "}
            <span className="text-cb-text-soft">
              · {shortDate(post.publishedAt)} · {readMinutes(post.readTime)} read
            </span>
          </span>
        </div>
        <div className={PROSE} data-testid="blog-prose">
          <LazyArticleStockfishProvider>
            <post.Content />
          </LazyArticleStockfishProvider>
        </div>
      </article>
      <aside className="sticky top-[5.5rem] flex flex-col gap-3.5 self-start max-[68.75rem]:static [@media(max-height:640px)]:top-[4.5rem]" aria-label="Train this idea">
        <div className="flex flex-col gap-2.5 border border-cb-border bg-cb-surface p-[18px]">
          <span className={MKT_LABEL}>Train this idea</span>
          <p className="m-0">
            {post.positionSlug
              ? "Members play this position against the engine, then the coach compares their moves with the legend's."
              : "ReplayChess analyses your Chess.com games, finds the mistakes you keep making and turns them into puzzles you practise until they stick."}
          </p>
          <RailCta slug={post.slug} positionSlug={post.positionSlug} trialDays={TRIAL_DAYS} />
        </div>
        <Related posts={related} />
      </aside>
    </main>
  );
}
