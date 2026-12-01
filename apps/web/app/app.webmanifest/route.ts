// /app.webmanifest: the v3 web app manifest (phase-11 plan §4 S22, §13.2 WP-H; owner WP-H). Static (built once, served
// from the CDN; outside the middleware matcher like every `.webmanifest`). Builds with NEXT_PUBLIC_PWA_V3 off answer 404
// and keep today's public/manifest.json (lib/pwa/manifest.ts explains the choice).
import { PWA_V3 } from "@/lib/p11/switches";
import { MANIFEST_CONTENT_TYPE, MANIFEST_V3 } from "@/lib/pwa/manifest";

export const dynamic = "force-static";

export function GET(): Response {
  if (!PWA_V3) return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(JSON.stringify(MANIFEST_V3), {
    headers: {
      "content-type": MANIFEST_CONTENT_TYPE,
      // Revalidated on every launch check, so a new build's manifest reaches installed apps.
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}
