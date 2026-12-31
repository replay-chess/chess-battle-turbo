export const BLOG_CATEGORIES = {
  "strategy-improvement": {
    label: "Strategy & Improvement",
    description:
      "Practical chess strategy and improvement lessons that turn calculation, pawn structures, planning, and sound principles into better decisions over the board.",
  },
  openings: {
    label: "Openings",
    description:
      "Learn chess openings through development, move orders, pawn structures, tactical warnings, model games, and the middlegame plans that follow them.",
  },
  "famous-games-players": {
    label: "Famous Games & Players",
    description:
      "Study landmark chess games and famous players through practical explanations of their attacks, endgames, strategic habits, and critical decisions.",
  },
  "replaychess-news": {
    label: "ReplayChess News",
    description:
      "Read verified ReplayChess product releases, publishing notes, and important platform updates directly from the team building the application.",
  },
} as const;

export type BlogCategory = keyof typeof BLOG_CATEGORIES;

/**
 * The v3 blog's category navigation (phase-11 plan S6, pub Q14; NEXT_PUBLIC_PUBLIC_V3 builds): the URL slugs stay,
 * the labels are the board's (V3BlogIndex: All, Legends, Openings, Training, Endgames, Product). `endgames` is new and
 * has no post yet (its page is the board's `empty_category` state, `noindex`); a post can use it once it is added to
 * BLOG_CATEGORIES above (the pre-v3 pages list every key there, so it waits for the post-flip cleanup).
 */
export const V3_BLOG_CATEGORIES = [
  { slug: "famous-games-players", label: "Legends" },
  { slug: "openings", label: "Openings" },
  { slug: "strategy-improvement", label: "Training" },
  { slug: "endgames", label: "Endgames" },
  { slug: "replaychess-news", label: "Product" },
] as const;

export type V3BlogCategory = (typeof V3_BLOG_CATEGORIES)[number]["slug"];

export function v3CategoryLabel(slug: string): string | null {
  return V3_BLOG_CATEGORIES.find((c) => c.slug === slug)?.label ?? null;
}

export interface BlogImage {
  src: string;
  alt: string;
  width: number;
  height: number;
}

export interface BlogPostMetadata {
  title: string;
  /** seo-r1: a shorter <title> when `title` (the h1) would push the page title past 60 characters with the suffix. */
  seoTitle?: string;
  description: string;
  publishedAt: string;
  updatedAt?: string;
  category: BlogCategory;
  authorId: string;
  heroImage: BlogImage;
  tags: string[];
  featured?: boolean;
  draft?: boolean;
  /** Phase 11 (S6/S7): the post's key position, drawn by the v3 card and featured board (else `heroImage`). */
  fen?: string;
  /** Which side is at the bottom of that board (default: the side to move). */
  orientation?: "white" | "black";
  /** A catalogue position the post is about: signed-in readers get "Play This Position" (S7 rail). */
  positionSlug?: string;
}

export interface BlogTagSummary {
  value: string;
  label: string;
  count: number;
}

export interface BlogPostSummary extends BlogPostMetadata {
  slug: string;
  readTime: string;
}

export interface BlogAuthor {
  id: string;
  name: string;
  bio: string;
  /** A person's /blog/author/<id> page; the organisation byline links to /about (it has no author page). */
  profilePath: string;
  socialUrl: string;
  image: BlogImage;
  /** seo-r1: "organization" for the house byline (ReplayChess): JSON-LD names the site's Organization, not a Person. */
  kind?: "person" | "organization";
}
