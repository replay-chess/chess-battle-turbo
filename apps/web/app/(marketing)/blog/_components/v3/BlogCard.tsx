// A post in the v3 blog grid (phase-11 plan S6; board V3BlogIndex `.post`): a 72 px article board (the post's `fen`,
// else its hero image), "Legends · 8 min read", the title, the date. Server component; clicks are recorded by the
// index's telemetry island through `data-blog-post` / `data-blog-pos`.
import Image from "next/image";
import Link from "next/link";
import { StaticBoard } from "@/components/board/StaticBoard";
import { MKT_LABEL } from "@/components/marketing/styles";
import type { BlogPostSummary } from "@/lib/blog-types";
import { cn } from "@/lib/utils";
import { boardLabel, categoryLabel, readMinutes, shortDate, sideOf } from "./format";

export function PostThumb({ post, size = 72 }: { post: BlogPostSummary; size?: number }) {
  if (post.fen) {
    return (
      <span className="block" style={{ width: size }}>
        <StaticBoard fen={post.fen} orientation={sideOf(post.orientation)} variant="thumb" label={boardLabel(post)} />
      </span>
    );
  }
  return (
    <Image
      src={post.heroImage.src}
      alt=""
      width={size}
      height={size}
      sizes={`${size}px`}
      className="aspect-square object-cover"
      style={{ width: size, height: size }}
    />
  );
}

export function BlogCard({ post, position }: { post: BlogPostSummary; position: number }) {
  return (
    <Link
      href={`/blog/${post.slug}`}
      data-blog-post={post.slug}
      data-blog-pos={position}
      className="group grid grid-cols-[72px_minmax(0,1fr)] gap-3.5 border-t border-cb-border py-3.5 text-cb-text no-underline hover:text-cb-text"
      data-testid="blog-card"
    >
      <PostThumb post={post} />
      <span className="flex flex-col gap-1">
        <span className={MKT_LABEL}>
          {categoryLabel(post)} · {readMinutes(post.readTime)} read
        </span>
        <h3 className={cn("m-0 text-base leading-[1.3] font-medium group-hover:underline group-hover:underline-offset-3")}>{post.title}</h3>
        <span className="font-mono text-xs text-cb-text-soft">{shortDate(post.publishedAt)}</span>
      </span>
    </Link>
  );
}
