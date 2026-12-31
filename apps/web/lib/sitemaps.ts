import type { LegendCard } from "@repo/contracts/http/catalog";
import type { OpeningVolumeRow } from "@/lib/catalog/openings";
import type { PositionVolumeRow } from "@/lib/catalog/positions";
import { BASE_URL } from "@/lib/seo";
import { learnPublicOn } from "@/lib/seo/redirect";
import type { BlogPostSummary } from "@/lib/blog-types";

/**
 * Catalogue sitemaps are served as plain route handlers rather than through
 * Next's generateSitemaps(), which would move the core /sitemap.xml to
 * /sitemap/0.xml and break the URL already registered in Search Console.
 * Keeping one file per catalogue also gives per-catalogue indexation reports.
 *
 * Phase 8 (plan D8-5, §3.1; IC §4.1): with LEARN_PUBLIC_V3=on the legend and opening sitemaps list the canonical slug
 * URLs from the cached catalogue volumes (no Neon read on a warm cache) and a third sitemap lists the legend positions
 * (`/legends/positions/<slug>`); with the switch off the two sitemaps are exactly today's (cuid URLs, one query each)
 * and there is no positions sitemap.
 */
/** The day a post last changed (its updatedAt, else publishedAt), as the sitemap's lastmod. */
export function postModified(post: BlogPostSummary): Date {
  return new Date(`${post.updatedAt ?? post.publishedAt}T00:00:00Z`);
}

/**
 * seo-r1: a listing page changes when one of its posts does, so its lastmod is the newest of theirs (none without posts).
 * The catalogue and product pages have no recorded modification date and keep no lastmod (optional in the protocol)
 * rather than a made-up one.
 */
export function latestModified(posts: readonly BlogPostSummary[]): Date | undefined {
  let latest: Date | undefined;
  for (const post of posts) {
    const d = postModified(post);
    if (!latest || d > latest) latest = d;
  }
  return latest;
}

export const LEGENDS_SITEMAP = `${BASE_URL}/sitemap-legends.xml`;
export const OPENINGS_SITEMAP = `${BASE_URL}/sitemap-openings.xml`;
export const POSITIONS_SITEMAP = `${BASE_URL}/sitemap-positions.xml`;

/** The catalogue sitemaps robots.txt lists, for one value of the LEARN_PUBLIC_V3 switch. */
export function catalogueSitemaps(publicOn: boolean = learnPublicOn()): readonly string[] {
  return publicOn ? [LEGENDS_SITEMAP, OPENINGS_SITEMAP, POSITIONS_SITEMAP] : [LEGENDS_SITEMAP, OPENINGS_SITEMAP];
}

/** robots.txt is built once per build/start, with the switch the rewrites were built with. */
export const CATALOGUE_SITEMAPS: readonly string[] = catalogueSitemaps();

/** Slug mode: one entry per visible legend (the CAT-1 cards, D8-15), `/legends/<slug>`. */
export function legendSitemapEntries(cards: readonly Pick<LegendCard, "slug">[]): SitemapEntry[] {
  return cards.map((card) => ({
    loc: `${BASE_URL}/legends/${card.slug}`,
    changefreq: "monthly" as const,
    priority: 0.7,
  }));
}

/**
 * Slug mode: one entry per active opening, `/openings/<slug>`. Narrated openings are the richest pages (0.7, as
 * before), then the mainline of each name (0.6), then the variations (0.5). The volumes carry no `updatedAt`, so
 * slug-mode entries have no `lastmod` (optional in the protocol) rather than a read of the table per crawl.
 */
export function openingSitemapEntries(
  rows: readonly Pick<OpeningVolumeRow, "slug" | "eco" | "name" | "isMainline" | "hasExplanation">[],
): SitemapEntry[] {
  return [...rows]
    .sort((a, b) => (a.eco < b.eco ? -1 : a.eco > b.eco ? 1 : a.name.localeCompare(b.name, "en") || (a.slug < b.slug ? -1 : 1)))
    .map((row) => ({
      loc: `${BASE_URL}/openings/${row.slug}`,
      changefreq: "monthly" as const,
      priority: row.hasExplanation ? 0.7 : row.isMainline ? 0.6 : 0.5,
    }));
}

/**
 * seo-r1: the indexable opening drills, `/learn/openings/drill/<slug>`: the curated ones (an authored drill line; the
 * drill page marks every other drill `noindex`). They were in no sitemap.
 */
export function drillSitemapEntries(rows: readonly Pick<OpeningVolumeRow, "slug" | "drillLine">[]): SitemapEntry[] {
  return rows
    .filter((row) => row.drillLine !== null)
    .map((row) => ({ loc: `${BASE_URL}/learn/openings/drill/${row.slug}`, changefreq: "monthly" as const, priority: 0.6 }))
    .sort((a, b) => (a.loc < b.loc ? -1 : 1));
}

/**
 * One entry per public legend position (verified, the CAT-4 rule), `/legends/positions/<slug>`, practice set first
 * (0.8), then the others (0.6). A position whose `availableFrom` is still ahead of `now` is left out until it opens
 * (the catalogue keeps it hidden until then, D8-17); the sitemap's CDN copy lives an hour.
 */
export function positionSitemapEntries(
  rows: readonly Pick<PositionVolumeRow, "slug" | "verified" | "availableFrom" | "practiceOrder">[],
  now: Date,
): SitemapEntry[] {
  return rows
    .filter((row) => row.verified && (!row.availableFrom || Date.parse(row.availableFrom) <= now.getTime()))
    .map((row) => ({
      loc: `${BASE_URL}/legends/positions/${row.slug}`,
      changefreq: "monthly" as const,
      priority: row.practiceOrder !== null ? 0.8 : 0.6,
    }));
}

export interface SitemapEntry {
  loc: string;
  lastmod?: Date;
  changefreq?: "daily" | "weekly" | "monthly" | "yearly";
  priority?: number;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderSitemap(entries: SitemapEntry[]): string {
  const body = entries
    .map((entry) => {
      const parts = [`<loc>${escapeXml(entry.loc)}</loc>`];
      if (entry.lastmod) parts.push(`<lastmod>${entry.lastmod.toISOString()}</lastmod>`);
      if (entry.changefreq) parts.push(`<changefreq>${entry.changefreq}</changefreq>`);
      if (entry.priority !== undefined) parts.push(`<priority>${entry.priority}</priority>`);
      return `<url>${parts.join("")}</url>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`;
}

export function sitemapResponse(entries: SitemapEntry[]): Response {
  return new Response(renderSitemap(entries), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}

const SITEMAP_HEAD = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
const SITEMAP_URL =
  /<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?(?:<changefreq>(always|hourly|daily|weekly|monthly|yearly|never)<\/changefreq>)?(?:<priority>(0(?:\.\d+)?|1(?:\.0+)?)<\/priority>)?<\/url>/g;

export interface ParsedSitemapUrl {
  loc: string;
  lastmod?: string;
  priority?: number;
}

/**
 * Strict structural check of a catalogue sitemap against the sitemap protocol (0.9), as `renderSitemap` writes it:
 * the declaration, one `urlset` in the protocol namespace, then only `url` elements whose `loc` is escaped and whose
 * optional `lastmod`, `changefreq`, `priority` are valid and in that order; at most 50,000 URLs. Throws with the
 * offset of the first unexpected markup. Used by the unit and integration tests and by scripts/seo-check.ts.
 */
export function parseSitemapXml(xml: string): ParsedSitemapUrl[] {
  if (!xml.startsWith(SITEMAP_HEAD)) throw new Error("sitemap: missing XML declaration or urlset");
  if (!xml.endsWith("</urlset>")) throw new Error("sitemap: urlset is not closed");
  const body = xml.slice(SITEMAP_HEAD.length, -"</urlset>".length);
  const out: ParsedSitemapUrl[] = [];
  let consumed = 0;
  for (const m of body.matchAll(SITEMAP_URL)) {
    if (m.index !== consumed) throw new Error(`sitemap: unexpected markup at ${consumed}: ${body.slice(consumed, consumed + 80)}`);
    consumed += m[0].length;
    const loc = m[1]!;
    if (/[<>"]|&(?!amp;|lt;|gt;|quot;)/.test(loc)) throw new Error(`sitemap: unescaped loc ${loc}`);
    if (m[2] && Number.isNaN(Date.parse(m[2]))) throw new Error(`sitemap: bad lastmod ${m[2]}`);
    out.push({ loc: loc.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"), lastmod: m[2], priority: m[4] ? Number(m[4]) : undefined });
  }
  if (consumed !== body.length) throw new Error(`sitemap: unexpected markup at ${consumed}: ${body.slice(consumed, consumed + 80)}`);
  if (out.length > 50_000) throw new Error("sitemap: more than 50,000 URLs");
  return out;
}
