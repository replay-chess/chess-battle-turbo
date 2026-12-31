// Site-wide metadata for the v3 public site (phase-11 plan §3 row `app/layout.tsx:39-96`, pub §1.10: the coaching
// positioning). Owner WP-B. The root layout uses `SITE_METADATA` when NEXT_PUBLIC_PUBLIC_V3 is on; off, it keeps
// today's metadata inline (unchanged).
//
// The words are the boards' (V3Landing hero and footer: "Chess coaching built from your own games."); the trial length
// comes from lib/billing/trial-rules.ts. Indexing: production builds are indexable; every other build carries
// `X-Robots-Tag: noindex` (next.config.js) and a disallow-all robots.txt (app/robots.ts), so `robots` here stays the
// production value. The Open Graph image is today's /og-image.jpg until the owner supplies a v3 one.
import type { Metadata } from "next";
import { BASE_URL } from "@/lib/seo";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { PWA_V3 } from "@/lib/p11/switches";
import { PWA_HEAD_METADATA } from "@/lib/pwa/manifest";
import { noindexFor } from "@/lib/auth/route-classes/rules";

/**
 * fix-r14b item 6 (staging ba5b27d0: `<meta name="robots" content="index, follow">` on dev while the `X-Robots-Tag`
 * header and robots.txt said noindex / disallow): the meta tag follows the header's rule (lib/auth/route-classes/rules.ts
 * noindexFor): indexable only on a production build; every other build says noindex, nofollow. (On a production build
 * the non-canonical hosts and the pre-launch lane add the header, which is the stricter signal and wins.)
 */
export function robotsMetadata(env: Record<string, string | undefined> = process.env): NonNullable<Metadata["robots"]> {
  return noindexFor(env) ? { index: false, follow: false } : { index: true, follow: true };
}

/**
 * The landing page's title and description (the root default; seo-r1): the search phrase first ("AI chess coach"), the
 * brand last as on every other page, at most 60 characters; the description about 150 characters, every claim one the
 * product backs (Chess.com import, the coach, puzzles from your own mistakes, the trial).
 */
export const SITE_TITLE = "AI Chess Coach Built From Your Own Games | ReplayChess";
export const SITE_DESCRIPTION = `An AI chess coach for your Chess.com games: ReplayChess finds the mistakes you keep making, explains them and turns them into puzzles. ${TRIAL_DAYS}-day free trial.`;
const TITLE = SITE_TITLE;
const DESCRIPTION = SITE_DESCRIPTION;

export const SITE_METADATA: Metadata = {
  metadataBase: new URL(BASE_URL),
  title: { default: TITLE, template: "%s | ReplayChess" },
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: BASE_URL,
    siteName: "ReplayChess",
    images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "ReplayChess, chess coaching built from your own games" }],
    type: "website",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/og-image.jpg"] },
  alternates: { canonical: BASE_URL },
  // NEXT_PUBLIC_APP_ENV is inlined at build time, so this is the build's rule.
  robots: robotsMetadata({ NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV, VERCEL_ENV: process.env.VERCEL_ENV }),
  // NEXT_PUBLIC_PWA_V3 builds link the v3 manifest (/app.webmanifest) and the opaque 180 px touch icon (WP-H).
  manifest: PWA_HEAD_METADATA.manifest,
  appleWebApp: { capable: true, statusBarStyle: "default", title: "ReplayChess" },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icons/icon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/icons/icon-192x192.png",
    apple: PWA_V3 ? PWA_HEAD_METADATA.icons.apple : "/icons/icon-384x384.png",
  },
  other: { "directree-verify": "directree-verify=5514e531baeb842302968314b8bee9cd" },
};
