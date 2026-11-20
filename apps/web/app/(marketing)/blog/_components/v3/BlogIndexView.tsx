// The v3 blog index and category pages (phase-11 plan S6; board V3BlogIndex states `default`, `loading`,
// `empty_category`). Server component, shared by `/blog`, `/blog/category/[category]` and the dev demo route.
// Flow page (the document scrolls; the shell draws the full footer). `default`: the featured post (the post marked
// `featured`, else the newest) with its article board, then the grid (3 columns, 2 at ≤ 1100 px, 1 on phones).
// A category with no post is the `empty_category` state; `loading` is the skeleton grid (dev route; see the hand-back
// for why blog/loading.tsx waits for the post-flip cleanup).
import Link from "next/link";
import { StaticBoard } from "@/components/board/StaticBoard";
import { MKT_BTN_SECONDARY, MKT_LABEL } from "@/components/marketing/styles";
import type { BlogPostSummary } from "@/lib/blog-types";
import { v3CategoryLabel } from "@/lib/blog-types";
import { getBlogAuthor } from "@/lib/blog";
import { BlogCard, PostThumb } from "./BlogCard";
import { BlogIndexTelemetry } from "./BlogTelemetry";
import { CategoryNav } from "./CategoryNav";
import { boardLabel, categoryLabel, readMinutes, shortDate, sideOf } from "./format";

export type BlogIndexState = "default" | "loading" | "empty_category";

export function BlogSkeletonGrid() {
  return (
    <div role="status" className="grid grid-cols-3 gap-6 max-[68.75rem]:grid-cols-2 max-sm:grid-cols-1" data-testid="blog-loading" aria-busy="true" aria-label="Loading posts">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="grid grid-cols-[72px_minmax(0,1fr)] gap-3.5 border-t border-cb-border py-3.5">
          <div className="size-[72px] animate-pulse bg-cb-fill motion-reduce:animate-none" />
          <div className="flex flex-col gap-2">
            <div className="h-2.5 w-2/5 animate-pulse bg-cb-fill motion-reduce:animate-none" />
            <div className="h-3.5 animate-pulse bg-cb-fill motion-reduce:animate-none" />
            <div className="h-3.5 w-[70%] animate-pulse bg-cb-fill motion-reduce:animate-none" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Featured({ post }: { post: BlogPostSummary }) {
  const author = getBlogAuthor(post.authorId);
  return (
    <Link
      href={`/blog/${post.slug}`}
      data-blog-post={post.slug}
      data-blog-pos={0}
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-10 text-cb-text no-underline hover:text-cb-text max-[56.25rem]:grid-cols-1 max-[56.25rem]:gap-5"
      data-testid="blog-featured"
    >
      <div className="w-[min(100%,calc(100dvh-380px),520px)] min-w-[240px] max-[56.25rem]:w-full max-[56.25rem]:max-w-[420px]">
        {post.fen ? (
          <StaticBoard fen={post.fen} orientation={sideOf(post.orientation)} variant="article" label={boardLabel(post)} />
        ) : (
          <PostThumb post={post} size={520} />
        )}
      </div>
      <div className="flex flex-col gap-3">
        <span className={MKT_LABEL}>
          Featured · {categoryLabel(post)} · {readMinutes(post.readTime)} read
        </span>
        <h2 className="m-0 font-serif text-[2.75rem] leading-[1.02] font-normal max-sm:text-[2rem]">{post.title}</h2>
        <p className="m-0 text-base text-cb-text-secondary">{post.description}</p>
        <span className="font-mono text-xs text-cb-text-soft">
          {author.name} · {shortDate(post.publishedAt)}
        </span>
      </div>
    </Link>
  );
}

export function BlogIndexView({
  category,
  posts,
  featured,
  state = "default",
  demo = false,
}: {
  /** "all" or a category slug. */
  category: string;
  /** The posts of the page (the category's, or all), newest first. */
  posts: readonly BlogPostSummary[];
  featured: BlogPostSummary | null;
  state?: BlogIndexState;
  demo?: boolean;
}) {
  const label = category === "all" ? null : v3CategoryLabel(category);
  const showFeatured = state === "default" && featured && (category === "all" || featured.category === category);
  const grid = posts.filter((p) => !showFeatured || p.slug !== featured!.slug);
  const empty = state === "empty_category" || (state === "default" && posts.length === 0 && category !== "all");
  return (
    <main className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col gap-7 px-8 pt-7 pb-14 max-sm:px-4" data-testid="blog-index-v3" data-category={category}>
      <BlogIndexTelemetry category={category} demo={demo} />
      <div className="flex flex-wrap items-end gap-4">
        <h1 className="m-0 flex-auto font-serif text-5xl leading-none font-normal">
          Blog{label ? <span className="sr-only"> · {label}</span> : null}
        </h1>
        <CategoryNav current={category} />
      </div>
      {state === "loading" ? <BlogSkeletonGrid /> : null}
      {empty ? (
        <div className="flex flex-col items-start gap-2.5 border-t border-cb-border py-12" data-testid="blog-empty">
          <h2 className="m-0 font-serif text-[2rem] leading-tight font-normal">No posts in {label ?? "this category"} yet.</h2>
          <p className="m-0 text-cb-text-secondary">
            The first one is in the works.
            {/* The board's endgames case (V3BlogIndex `empty_category`; FIX-1, verify-1 plan m2). */}
            {category === "endgames" ? (
              <>
                {" "}
                Meanwhile, the{" "}
                <Link href="/blog/category/famous-games-players" className="text-cb-text underline underline-offset-3" data-blog-cat="famous-games-players">
                  Legends posts
                </Link>{" "}
                cover a few famous endgames.
              </>
            ) : null}
          </p>
          <Link href="/blog" className={MKT_BTN_SECONDARY} data-blog-cat="all">
            See All Posts
          </Link>
        </div>
      ) : null}
      {state === "default" && !empty ? (
        <>
          {showFeatured ? <Featured post={featured!} /> : null}
          {grid.length ? (
            <section aria-label="Recent posts" className="grid grid-cols-3 gap-x-6 max-[68.75rem]:grid-cols-2 max-sm:grid-cols-1" data-testid="blog-grid">
              {grid.map((p, i) => (
                <BlogCard key={p.slug} post={p} position={i + 1} />
              ))}
            </section>
          ) : null}
        </>
      ) : null}
    </main>
  );
}
