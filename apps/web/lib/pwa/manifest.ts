// The v3 web app manifest and the head values that go with it (phase-11 plan §4 S22, §13.2 WP-H "Manifest", §12.3;
// owner WP-H).
//
// A static file cannot follow a build switch, so (choice recorded in the WP-H hand-back and docs): `public/manifest.json`
// stays today's manifest, untouched, for builds with NEXT_PUBLIC_PWA_V3 off; builds with it on serve this manifest from
// the static route `app/app.webmanifest/route.ts` (`/app.webmanifest`, 404 when the switch is off) and point the
// document's `<link rel="manifest">` at it (`MANIFEST_HREF`, read by the root layout's metadata). `id: "/"` is the same
// in both, so an app installed from the old manifest stays the same app. At the post-flip cleanup `public/manifest.json`
// is deleted and the route stays.
import { PWA_V3 } from "@/lib/p11/switches";

/** Where the document's manifest link points on this build. */
export const MANIFEST_HREF: string = PWA_V3 ? "/app.webmanifest" : "/manifest.json";

/** The app colour (light theme `--cb-bg`; the dark theme's `theme-color` meta comes from the root layout's viewport). */
const APP_BG = "#FAF9F6";

const ANY_ICON_SIZES = [72, 96, 128, 144, 152, 192, 384, 512] as const;

export type ManifestIcon = { src: string; sizes: string; type: "image/png"; purpose?: "any" | "maskable" };

export const MANIFEST_V3 = {
  id: "/",
  name: "ReplayChess: Chess Coaching From Your Own Games",
  short_name: "ReplayChess",
  description: "Your Chess.com and Lichess games, analysed. Your recurring mistakes, turned into daily puzzles.",
  start_url: "/home?source=pwa",
  scope: "/",
  display: "standalone",
  orientation: "any",
  background_color: APP_BG,
  theme_color: APP_BG,
  categories: ["education", "games"],
  icons: [
    ...ANY_ICON_SIZES.map((n): ManifestIcon => ({ src: `/icons/icon-${n}x${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any" })),
    { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" } satisfies ManifestIcon,
  ],
  // Chromium wants a 96 px icon per shortcut (DevTools › Application › Manifest warns otherwise).
  shortcuts: [
    { name: "Train", url: "/train?source=pwa", icons: [{ src: "/icons/icon-96x96.png", sizes: "96x96", type: "image/png" }] },
    { name: "Play", url: "/play?source=pwa", icons: [{ src: "/icons/icon-96x96.png", sizes: "96x96", type: "image/png" }] },
    { name: "Mistake Bank", url: "/train/bank?source=pwa", icons: [{ src: "/icons/icon-96x96.png", sizes: "96x96", type: "image/png" }] },
  ],
  // Chromium's richer install dialog: one wide (desktop) and one narrow (phone) screenshot of the Home design fixtures
  // (`/dev/ui/home?state=populated` in the app shell; no account's data, no test-user names: FIX-2, verify-2 plan m3).
  screenshots: [
    { src: "/screenshots/wide-1280x800.png", sizes: "1280x800", type: "image/png", form_factor: "wide", label: "Today's training on the home screen" },
    { src: "/screenshots/narrow-390x844.png", sizes: "390x844", type: "image/png", form_factor: "narrow", label: "Today's training on a phone" },
  ],
} as const;

/** The manifest's media type (served by the route). */
export const MANIFEST_CONTENT_TYPE = "application/manifest+json; charset=utf-8";

/**
 * The root layout's `appleWebApp` and `icons` metadata on PWA_V3 builds (handed to WP0-SHELL's root layout; S22): iOS
 * takes the home-screen title and icon from these, not from the manifest. The 180 px touch icon is opaque (iOS fills
 * transparency with black).
 */
export const PWA_HEAD_METADATA: {
  manifest: string;
  appleWebApp: { capable: boolean; statusBarStyle: "default"; title: string };
  icons: {
    icon: { url: string; sizes: string; type?: string }[];
    shortcut: string;
    apple: { url: string; sizes: string; type: string }[];
  };
} = {
  manifest: MANIFEST_HREF,
  appleWebApp: { capable: true, statusBarStyle: "default", title: "ReplayChess" },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icons/icon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/icons/icon-192x192.png",
    apple: [{ url: "/icons/apple-touch-icon-180.png", sizes: "180x180", type: "image/png" }],
  },
};
