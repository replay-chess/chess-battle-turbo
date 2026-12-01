// The catalogue ref resolver at `/position/<ref>` (phase-08 plan D8-12, D8-5, §7.5; IC §4.1). P1's member page at this
// URL showed a legend position (or, with `?type=opening`, an opening) by its cuid; Phase 8's public pages replace it:
//
//   /position/<position ref or slug>              → /legends/positions/<slug>   (a public, i.e. verified, position)
//   /position/<opening ref or slug>?type=opening  → /openings/<slug>            (an active opening)
//   /position/<legend ref>                        → /legends/<slug>             (a listed legend, D8-15)
//   anything else                                 → 404
//
// A cuid names one row in one table, so a ref resolves whatever its table; `?type=opening` only makes an opening slug
// win over a position slug of the same spelling. The legend case serves the cuid URLs of the legacy catalogue
// (`/legends/<cuid>`, `/openings/<cuid>`): the static `[slug]` pages cannot answer them with a real 307/308 (Next
// streams a redirect thrown during an on-demand ISR render as 200 + a meta refresh), so a `beforeFiles` rewrite sends
// those URLs here (config/rewrites/p08.mjs, WP-2; requested in handbacks/WP-5-request-cuid-rewrites.patch).
//
// 307, or 308 in a production build (lib/seo/redirect.ts). Reached only while LEARN_PUBLIC_V3=on: with the switch off,
// next.config.js rewrites `/position/:path+` to the legacy page under /legacy/position (config/rewrites/p08.mjs).
// Reads the cached catalogue volumes (no query on a warm cache), never the session (route class public_static).
import { NextResponse, type NextRequest } from "next/server";
import { isVisibleLegend, legendMinPositions } from "@/lib/catalog/legends";
import { isPublicPosition } from "@/lib/catalog/positions";
import { LETTERS, legendsVolume, memoByVersion, openingsVolume, positionsVolume } from "@/lib/data/catalog/volumes";
import { catalogRedirect } from "@/lib/seo/redirect";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

/** A cuid (`Ref`) or a slug; anything else cannot name a catalogue row. */
const PARAM = /^[a-z0-9][a-z0-9-]{0,79}$/;
const CUID = /^c[a-z0-9]{20,31}$/;

function notFound(): Response {
  return new NextResponse("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex", "Cache-Control": "public, max-age=0, s-maxage=600" },
  });
}

/** Position ref or slug → its detail URL (public positions only). */
async function positionTarget(param: string): Promise<string | null> {
  const entry = await positionsVolume();
  const index = memoByVersion("refResolver:positions", entry.v, () => {
    const map = new Map<string, string>();
    for (const row of entry.data) {
      if (!isPublicPosition(row)) continue;
      map.set(row.ref, row.slug);
      map.set(row.slug, row.slug);
    }
    return map;
  });
  const slug = index.get(param);
  return slug ? `/legends/positions/${slug}` : null;
}

/** Opening ref or slug → its detail URL (active openings). */
async function openingTarget(param: string): Promise<string | null> {
  for (const letter of LETTERS) {
    const entry = await openingsVolume(letter);
    const index = memoByVersion(`refResolver:openings:${letter}`, entry.v, () => {
      const map = new Map<string, string>();
      for (const row of entry.data) {
        map.set(row.ref, row.slug);
        map.set(row.slug, row.slug);
      }
      return map;
    });
    const slug = index.get(param);
    if (slug) return `/openings/${slug}`;
  }
  return null;
}

/** Legend ref → its detail URL (listed legends only, D8-15). Refs only: a bare legend slug is not a position URL. */
async function legendTarget(param: string): Promise<string | null> {
  if (!CUID.test(param)) return null;
  const entry = await legendsVolume();
  const row = entry.data.find((r) => r.ref === param);
  return row && isVisibleLegend(row, legendMinPositions()) ? `/legends/${row.slug}` : null;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ referenceId: string }> }) {
  const { referenceId } = await params;
  if (!PARAM.test(referenceId)) return notFound();
  const order =
    request.nextUrl.searchParams.get("type") === "opening"
      ? [openingTarget, positionTarget, legendTarget]
      : [positionTarget, legendTarget, openingTarget];
  for (const resolve of order) {
    const target = await resolve(referenceId);
    if (target) catalogRedirect(target);
  }
  return notFound();
}
