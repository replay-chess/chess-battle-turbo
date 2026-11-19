// The absolute origin of the app for links people copy or unfurl (phase-09 plan §3.3, §7.9): challenge links
// (`/join/<code>`), shared positions (`/s/<code>`) and the OG image URLs on those pages. `NEXT_PUBLIC_SITE_URL` is the
// deployment's own URL (dev: the replay-chess-dev .vercel.app URL; production: https://playchess.tech), so a link made
// on dev opens on dev; without it, the canonical `BASE_URL` of lib/seo.ts. Only the origin is kept (a configured
// trailing slash or path never doubles a slash). Client-safe: the default argument is the literal
// `process.env.NEXT_PUBLIC_SITE_URL`, which Next inlines into client bundles.
import { BASE_URL } from "@/lib/seo";

export function appOrigin(siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  const configured = siteUrl?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      // Not a URL: the canonical origin below.
    }
  }
  return new URL(BASE_URL).origin;
}

/** `appOrigin()` + an app path ("/join/ABCD2345" → "https://…/join/ABCD2345"). */
export function appUrl(path: string, siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  return `${appOrigin(siteUrl)}${path.startsWith("/") ? path : `/${path}`}`;
}
