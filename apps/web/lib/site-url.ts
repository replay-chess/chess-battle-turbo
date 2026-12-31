// The absolute origin of the app for links people copy or unfurl (phase-09 plan §3.3, §7.9): challenge links
// (`/join/<code>`), shared positions (`/s/<code>`) and the OG image URLs on those pages: the deployment's public origin
// (lib/public-origin.ts: NEXT_PUBLIC_SITE_URL; production https://www.playchess.tech), so a link made on dev opens on dev.
// Only the origin is kept (a configured trailing slash or path never doubles a slash). Client-safe: the default
// argument is the literal `process.env.NEXT_PUBLIC_SITE_URL`, which Next inlines into client bundles.
import { publicOrigin } from "@/lib/public-origin";

export function appOrigin(siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  return publicOrigin(siteUrl);
}

/** `appOrigin()` + an app path ("/join/ABCD2345" → "https://…/join/ABCD2345"). */
export function appUrl(path: string, siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  return `${appOrigin(siteUrl)}${path.startsWith("/") ? path : `/${path}`}`;
}
