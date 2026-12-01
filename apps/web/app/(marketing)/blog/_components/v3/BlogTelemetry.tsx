"use client";

// The v3 blog's telemetry island (phase-11 plan §10.1 S6, S7). Renders nothing. Consent-gated through track().
// - Index: `blog_index_viewed { category }` on mount; delegated clicks on `[data-blog-cat]` (blog_category_clicked) and
//   `[data-blog-post]` (blog_post_card_clicked { slug, position }).
// - Post: `blog_post_viewed { slug, category }` on mount; `blog_read_depth { slug, pct }` at 25/50/75/100 % of the
//   article, for 25 % of readers (sampled once per page view); delegated clicks on `[data-blog-related]`
//   (blog_related_clicked { from, to }).
import { useEffect } from "react";
import { track } from "@/lib/analytics/track";

export const READ_DEPTH_SAMPLE = 0.25;
/** The registry's BLOG_READ_DEPTHS (@repo/analytics events/marketing: zod, so not imported into the browser). */
const BLOG_READ_DEPTHS = [25, 50, 75, 100] as const;

export function BlogIndexTelemetry({ category, demo = false }: { category: string; demo?: boolean }) {
  useEffect(() => {
    track("blog_index_viewed", { category }, { demo });
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.("[data-blog-cat],[data-blog-post]");
      if (!el) return;
      const cat = el.getAttribute("data-blog-cat");
      if (cat) {
        track("blog_category_clicked", { category: cat }, { demo });
        return;
      }
      const slug = el.getAttribute("data-blog-post");
      const position = Number(el.getAttribute("data-blog-pos") ?? 0);
      if (slug) track("blog_post_card_clicked", { slug, position: Number.isFinite(position) ? position : 0 }, { demo });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [category, demo]);
  return null;
}

export function BlogPostTelemetry({ slug, category, articleId }: { slug: string; category: string; articleId: string }) {
  useEffect(() => {
    track("blog_post_viewed", { slug, category });
    const onClick = (e: MouseEvent) => {
      const to = (e.target as Element | null)?.closest?.("[data-blog-related]")?.getAttribute("data-blog-related");
      if (to) track("blog_related_clicked", { from: slug, to });
    };
    document.addEventListener("click", onClick, true);

    const sampled = Math.random() < READ_DEPTH_SAMPLE;
    const article = document.getElementById(articleId);
    const seen = new Set<number>();
    let raf = 0;
    const measure = () => {
      raf = 0;
      if (!article) return;
      const r = article.getBoundingClientRect();
      const read = Math.min(1, Math.max(0, (window.innerHeight - r.top) / Math.max(1, r.height)));
      for (const pct of BLOG_READ_DEPTHS) {
        if (read * 100 >= pct && !seen.has(pct)) {
          seen.add(pct);
          track("blog_read_depth", { slug, pct });
        }
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    if (sampled && article) {
      window.addEventListener("scroll", onScroll, { passive: true });
      measure();
    }
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [slug, category, articleId]);
  return null;
}
