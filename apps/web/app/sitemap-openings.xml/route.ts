import { openingRows } from "@/lib/data/catalog/volumes";
import { prisma } from "@/lib/prisma";
import { BASE_URL } from "@/lib/seo";
import { learnPublicOn } from "@/lib/seo/redirect";
import { drillSitemapEntries, openingSitemapEntries, sitemapResponse } from "@/lib/sitemaps";

// Never prerender at build (no DB there); Vercel's CDN caches the response via s-maxage.
export const dynamic = "force-dynamic";

export async function GET() {
  // Phase 8 (D8-5): with the public Learn pages on, the slug URL of every active opening from the five cached opening
  // volumes (no query on a warm cache, and no `explanation` JSON read: `hasExplanation` is a column).
  // seo-r1: followed by the curated (indexable) drill pages.
  if (learnPublicOn()) {
    const rows = await openingRows();
    return sitemapResponse([...openingSitemapEntries(rows), ...drillSitemapEntries(rows)]);
  }

  const openings = await prisma.opening.findMany({
    where: { isActive: true },
    select: { referenceId: true, updatedAt: true, explanation: true },
    orderBy: [{ eco: "asc" }, { name: "asc" }],
  });

  return sitemapResponse(
    openings.map((opening) => ({
      loc: `${BASE_URL}/openings/${opening.referenceId}`,
      lastmod: opening.updatedAt,
      changefreq: "monthly" as const,
      // Openings with narrated explanations are the richest pages; crawl them first.
      priority: opening.explanation ? 0.7 : 0.5,
    })),
  );
}
