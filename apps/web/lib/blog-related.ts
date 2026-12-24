// Articles about a legend or a legend position (seo-r1: internal links from the Learn catalogue to the blog). Plain
// data, so the catalogue pages link to the blog without importing the MDX posts (that would pull the blog's chess
// components into those pages' bundles). blog-related.test.ts checks every entry against the published posts: the slug
// exists, is not a draft, and the title is the post's title.

export type RelatedArticle = { slug: string; title: string };

const GAME_OF_THE_CENTURY: RelatedArticle = {
  slug: "game-of-the-century-byrne-vs-fischer-1956",
  title: "The Game of the Century: Byrne vs Fischer, 1956",
};
const MORPHY_ANDERSSEN: RelatedArticle = {
  slug: "morphy-anderssen-kings-gambit-rook-invasion",
  title: "Morphy Turns Anderssen's Slow Flank Move Into a King Hunt",
};
const KASPAROV_KARPOV: RelatedArticle = {
  slug: "kasparov-karpov-valencia-2009-nf6-sacrifice",
  title: "Kasparov's Forcing Net Against Karpov",
};

/** By legend slug (`/legends/<slug>`). */
export const LEGEND_ARTICLES: Readonly<Record<string, readonly RelatedArticle[]>> = {
  "bobby-fischer": [GAME_OF_THE_CENTURY],
  "paul-morphy": [MORPHY_ANDERSSEN],
  "adolf-anderssen": [MORPHY_ANDERSSEN],
  "garry-kasparov": [KASPAROV_KARPOV],
  "anatoly-karpov": [KASPAROV_KARPOV],
};

/** By legend position slug (`/legends/positions/<slug>`): the article about that very game. */
export const POSITION_ARTICLES: Readonly<Record<string, readonly RelatedArticle[]>> = {
  "byrne-fischer-1956": [GAME_OF_THE_CENTURY],
};

export function articlesForLegend(slug: string): readonly RelatedArticle[] {
  return LEGEND_ARTICLES[slug] ?? [];
}

export function articlesForPosition(slug: string): readonly RelatedArticle[] {
  return POSITION_ARTICLES[slug] ?? [];
}
