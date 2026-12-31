// CAT-1 `GET /api/legends[?v=]` (phase-08 plan §7.2): the visible legends (D8-15) as slim cards, from the cached
// legends volume (0 statements when it is warm). Public, Clerk-free, never reads the session: `public-immutable` when
// `v` is the current catalogue version, else `public-static` (CDN 1 h + swr 1 day, tag `legends`). It replaced the
// pre-route() legacy read (17 columns, hidden legends unless filtered); the admin pages read ADM-6 instead.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { legendCards, legendMinPositions } from "@/lib/catalog/legends";
import { getCatalogVersion, legendsVolume } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.legends, async (ctx) => {
  const [volume, version] = await Promise.all([legendsVolume(), getCatalogVersion()]);
  ctx.cacheVersion(version);
  return legendCards(volume.data, { minPositions: legendMinPositions(), mediaUrl: process.env.NEXT_PUBLIC_MEDIA_URL });
});
