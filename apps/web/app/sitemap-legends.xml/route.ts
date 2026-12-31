import { legendCards, legendMinPositions } from "@/lib/catalog/legends";
import { legendsVolume } from "@/lib/data/catalog/volumes";
import { prisma } from "@/lib/prisma";
import { BASE_URL } from "@/lib/seo";
import { learnPublicOn } from "@/lib/seo/redirect";
import { legendSitemapEntries, sitemapResponse } from "@/lib/sitemaps";

// Never prerender at build (no DB there); Vercel's CDN caches the response via s-maxage.
export const dynamic = "force-dynamic";

export async function GET() {
  // Phase 8 (D8-5): with the public Learn pages on, the canonical slug URLs of the visible legends (D8-15), from the
  // cached legends volume (no query on a warm cache).
  if (learnPublicOn()) {
    const volume = await legendsVolume();
    return sitemapResponse(
      legendSitemapEntries(legendCards(volume.data, { minPositions: legendMinPositions(), mediaUrl: process.env.NEXT_PUBLIC_MEDIA_URL })),
    );
  }

  const legends = await prisma.legend.findMany({
    where: { isActive: true, isVisible: true },
    select: { referenceId: true, updatedAt: true },
    orderBy: { name: "asc" },
  });

  return sitemapResponse(
    legends.map((legend) => ({
      loc: `${BASE_URL}/legends/${legend.referenceId}`,
      lastmod: legend.updatedAt,
      changefreq: "monthly" as const,
      priority: 0.7,
    })),
  );
}
