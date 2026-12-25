// The app's public origin, in one place (fix-r22 B; production moved to https://shatranj.tech on 2026-12-25).
//
// `NEXT_PUBLIC_SITE_URL` is the deployment's own URL (production https://shatranj.tech, dev the replay-chess-dev
// .vercel.app URL, local and test runs http://localhost:<port>); only its origin is kept, as written (no `www.` is added
// or assumed). Every canonical link, og:url / og:image, sitemap, robots.txt, structured data, share link and billing
// return default reads it through `publicOrigin()` (lib/seo.ts BASE_URL, lib/site-url.ts appOrigin). Without the variable
// (unit tests, a local build that did not set it) the production origin is used.
//
// `PRODUCTION_ORIGIN` is the production site itself, a constant on purpose: the Polar guard must recognise it whatever
// the deployment's own URL is (a sandbox server must never take payments there). The old site, playchess.tech, is not
// this app and is never its canonical.
// Pure and client-safe: the default argument is the literal `process.env.NEXT_PUBLIC_SITE_URL`, which Next inlines.

export const PRODUCTION_ORIGIN = "https://shatranj.tech";

/** The origin of `siteUrl` when it is an http(s) URL, else the production origin. */
export function publicOrigin(siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  const configured = siteUrl?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      // Not a URL: the production origin.
    }
  }
  return PRODUCTION_ORIGIN;
}

/** The public host ("shatranj.tech"), lower case, without a port. */
export function publicHost(siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  return new URL(publicOrigin(siteUrl)).hostname.toLowerCase();
}
