// Small pure helpers of the v3 blog (phase-11 plan S6, S7): dates as the boards print them ("Oct 24"), the thumbnail's
// label, the reading time without "read", the rail CTA's target.
import type { BlogPostSummary } from "@/lib/blog-types";
import { v3CategoryLabel } from "@/lib/blog-types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2026-07-15" → "Jul 15" (UTC, so the static page and the browser agree). */
export function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "8 min read" → "8 min". */
export function readMinutes(readTime: string): string {
  return readTime.replace(/\s*read$/, "");
}

export function categoryLabel(post: Pick<BlogPostSummary, "category">): string {
  return v3CategoryLabel(post.category) ?? post.category;
}

/** The side to move from a FEN ("w" | "b"), white when unreadable. */
export function sideToMoveOf(fen: string): "white" | "black" {
  return fen.split(" ")[1] === "b" ? "black" : "white";
}

/** The frontmatter orientation as StaticBoard's side ("w" | "b"); undefined → the side to move. */
export function sideOf(orientation: "white" | "black" | undefined): "w" | "b" | undefined {
  return orientation === "black" ? "b" : orientation === "white" ? "w" : undefined;
}

/** The accessible name of a post's board. */
export function boardLabel(post: Pick<BlogPostSummary, "title" | "fen">): string {
  const side = post.fen ? sideToMoveOf(post.fen) : "white";
  return `${post.title}: the key position. ${side === "white" ? "White" : "Black"} to move.`;
}

export type RailTarget = { kind: "trial" | "play"; href: string; label: string };

/**
 * The rail CTA (plan S7): signed out → "Start 7-day free trial" → /pricing?source=blog:<slug>; signed in and the post
 * names a catalogue position → "Play This Position" → /play/legend/<positionSlug> (middleware gates non-members);
 * otherwise the trial CTA.
 */
export function railTarget(input: { slug: string; positionSlug?: string; signedIn: boolean; trialDays: number }): RailTarget {
  if (input.signedIn && input.positionSlug) {
    return { kind: "play", href: `/play/legend/${input.positionSlug}`, label: "Play This Position" };
  }
  return { kind: "trial", href: `/pricing?source=${encodeURIComponent(`blog:${input.slug}`)}`, label: `Start ${input.trialDays}-day free trial` };
}
