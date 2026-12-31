// "Related" in the article rail (phase-11 plan S7; board V3BlogPost aside): up to three posts from getRelatedPosts()
// (same category first, then shared tags). Server component; clicks are recorded through `data-blog-related`.
import Link from "next/link";
import { MKT_LABEL } from "@/components/marketing/styles";
import type { BlogPostSummary } from "@/lib/blog-types";

export function Related({ posts }: { posts: readonly BlogPostSummary[] }) {
  if (!posts.length) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="blog-related">
      <span className={MKT_LABEL}>Related</span>
      {posts.map((p) => (
        <Link
          key={p.slug}
          href={`/blog/${p.slug}`}
          data-blog-related={p.slug}
          className="inline-flex min-h-11 items-center text-sm text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current"
        >
          {p.title}
        </Link>
      ))}
    </div>
  );
}
