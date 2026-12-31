// The static search index (phase-11 plan §4 S16 "Search data", §8.10; boards V3Error404 / V3iPhoneError404 /
// V3iPadPError404): the site's top pages, searched in memory by the 404 page (instantly, before any request) and by
// the server's `searchCatalog` (lib/data/search.ts), which adds the help center's 31 answers (`helpEntriesFrom`).
//
// Client-safe: no zod, no server import. Titles and descriptions are the boards' copy; the price line comes from the
// billing catalogue (lib/billing/plans.ts), never a literal.
//
// Scoring (plan §8.10), shared with the server's catalogue filter: 3 = the title starts with the query, 2 = a word of
// the title starts with it, 1 = the title (or the entry's description/keywords) contains it; 0 = no match. Multi-word
// queries match as one phrase first, then every word must match somewhere (each word's best score, the lowest wins).
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";

/** The row icon of a static entry (the boards' path set: home, play, info, bank, book, refresh, card). */
export type PageIcon = "home" | "play" | "info" | "bank" | "book" | "refresh" | "card" | "help";

export type StaticEntry = {
  type: "page" | "help";
  /** A static id, unique per type ("pricing", "fair-use"). */
  id: string;
  title: string;
  subtitle: string;
  href: string;
  icon: PageIcon;
  /** Extra words that find the entry (lower case). */
  keywords?: string;
};

const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);

/** The boards' nine pages, in the boards' order. */
export const STATIC_PAGES: readonly StaticEntry[] = [
  { type: "page", id: "home", title: "Home", subtitle: "Your next review and recent games", href: "/home", icon: "home" },
  { type: "page", id: "play", title: "Play", subtitle: "Legend positions, bots, friends, online", href: "/play", icon: "play" },
  { type: "page", id: "how", title: "How coaching works", subtitle: "Analysis, patterns and puzzles", href: "/#how", icon: "info" },
  { type: "page", id: "bank", title: "Mistake Bank", subtitle: "Positions from your own games", href: "/train/bank", icon: "bank", keywords: "train puzzles" },
  { type: "page", id: "legends", title: "Legend Lessons", subtitle: "Learn from Tal, Morphy, Fischer", href: "/legends", icon: "book" },
  { type: "page", id: "games", title: "My games", subtitle: "Every game, with reviews", href: "/games", icon: "refresh", keywords: "archive review" },
  { type: "page", id: "pricing", title: "Pricing", subtitle: `One plan, ${MONTHLY} a month`, href: "/pricing", icon: "card", keywords: "price membership trial plan" },
  { type: "page", id: "help", title: "Help center", subtitle: "Guides and answers", href: "/help", icon: "info", keywords: "support faq" },
  { type: "page", id: "blog", title: "Blog", subtitle: "Articles and annotated games", href: "/blog", icon: "book", keywords: "articles" },
];

/**
 * Help-center answers as search entries (`/help#<id>` opens the answer, the help page's deep link). The server's index
 * builds them from the help center's content (content/help.ts, WP-B) in lib/data/search.ts; the 404 page's instant
 * filter stays on the nine pages, so the answers' text never ships to the browser.
 */
export function helpEntriesFrom(items: readonly { id: string; q: string; topic?: string }[]): StaticEntry[] {
  return items.map((it) => ({
    type: "help" as const,
    id: it.id,
    title: it.q.slice(0, 120),
    subtitle: (it.topic ? `Help center · ${it.topic}` : "Help center").slice(0, 160),
    href: `/help#${it.id}`,
    icon: "help" as const,
    keywords: it.id.replace(/-/g, " "),
  }));
}

/** The client's index: the nine pages (the server adds the help center's answers). */
export const STATIC_INDEX: readonly StaticEntry[] = STATIC_PAGES;

/** "Popular pages" for an empty query: members get the Mistake Bank, visitors the price (plan §4 S16). */
export function popularPages(signedIn: boolean): StaticEntry[] {
  const ids = signedIn ? ["play", "how", "bank"] : ["play", "how", "pricing"];
  return ids.map((id) => STATIC_PAGES.find((p) => p.id === id)!);
}

/** Lower case, trimmed, inner whitespace collapsed (the same form as `normaliseSearchQ` in CT http/search). */
export function normaliseQ(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ");
}

const WORD_SPLIT = /[\s\-–—/·,.:()'’]+/;

/** 3 prefix · 2 word prefix · 1 substring · 0 none, of an already normalised one-phrase query against `text`. */
export function phraseScore(qn: string, text: string): 0 | 1 | 2 | 3 {
  if (!qn) return 0;
  const t = text.toLowerCase();
  if (t.startsWith(qn)) return 3;
  if (t.split(WORD_SPLIT).some((w, i) => i > 0 && w.startsWith(qn))) return 2;
  // A word prefix spanning words ("mistake ba" in "Mistake Bank" is a prefix already; "lessons" in "Legend Lessons").
  if (t.includes(` ${qn}`)) return 2;
  return t.includes(qn) ? 1 : 0;
}

/**
 * The score of `title` (+ `extra` text that counts at most 1) for the query: the whole phrase first; for several words
 * every word must match the title or the extra text, and the weakest word decides.
 */
export function matchScore(q: string, title: string, extra = ""): number {
  const qn = normaliseQ(q);
  if (!qn) return 0;
  const whole = phraseScore(qn, title);
  if (whole) return whole;
  const extraLower = extra.toLowerCase();
  if (extraLower.includes(qn)) return 1;
  const words = qn.split(" ").filter(Boolean);
  if (words.length < 2) return 0;
  let worst = 3;
  for (const w of words) {
    const s = phraseScore(w, title) || (extraLower.includes(w) ? 1 : 0);
    if (!s) return 0;
    worst = Math.min(worst, s);
  }
  return Math.min(worst, 2);
}

export type ScoredEntry = StaticEntry & { score: number };

/** The static entries that match `q`, best first (score, then the index order). */
export function searchStaticEntries(q: string, entries: readonly StaticEntry[] = STATIC_INDEX): ScoredEntry[] {
  const scored: ScoredEntry[] = [];
  for (const e of entries) {
    const score = matchScore(q, e.title, `${e.subtitle} ${e.keywords ?? ""}`);
    if (score) scored.push({ ...e, score });
  }
  return scored.sort((a, b) => b.score - a.score);
}
