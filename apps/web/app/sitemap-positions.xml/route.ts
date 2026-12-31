// The legend positions sitemap (phase-08 plan §3.1 sitemaps row, D8-5; IC §4.1): `/legends/positions/<slug>` for every
// public (verified) position that is already available, from the cached positions volume. It exists only while the
// public Learn pages are on (LEARN_PUBLIC_V3=on); with the switch off the positions catalogue is not served and this
// URL is a 404, as before Phase 8. Session-free (route class public_static), CDN-cached through s-maxage.
import { positionsVolume } from "@/lib/data/catalog/volumes";
import { learnPublicOn } from "@/lib/seo/redirect";
import { positionSitemapEntries, sitemapResponse } from "@/lib/sitemaps";

// Never prerender at build; Vercel's CDN caches the response via s-maxage.
export const dynamic = "force-dynamic";

export async function GET() {
  if (!learnPublicOn()) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const volume = await positionsVolume();
  return sitemapResponse(positionSitemapEntries(volume.data, new Date()));
}
