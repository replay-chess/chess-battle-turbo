// The root document with NEXT_PUBLIC_PUBLIC_V3 OFF (the default; phase-11 interface check R0.1, R0.3). Owner WP0-SHELL.
//
// Today's root layout, moved here unchanged (app/layout.tsx keeps the fonts and globals.css and renders
// <RootDocument>): ThemeProvider > ThemeAwareClerkProvider > Providers(SessionWatcher) > GA, Web Analytics, Speed
// Insights, UserSync, PostHogIdentify, the toaster, ThemeColorSync, the service-worker registration, TooltipProvider.
// Two P11 seams, both inert while NEXT_PUBLIC_CONSENT_BAR is off: the consent root and no GA before consent.
//
// Variant point: a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./root.p11-on.tsx in place of this file
// (config/build/p11.mjs `p11Webpack`, a module replacement at resolution), so neither build carries the other
// variant's client modules (R0.3: Clerk and TanStack must not reach the v3 marketing pages through the root layout).
// lib/p11/variants.check.ts keeps the two files' exports identical.
import type { Metadata, Viewport } from "next";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { robotsMetadata } from "@/lib/seo/site-metadata";
import { CHUNK_SCRIPT_GUARD } from "@/lib/pwa/chunk-retry";
import { UserSync } from "@/app/components/UserSync";
import { PostHogIdentify } from "@/app/components/PostHogIdentify";
import { GoogleAnalytics } from "@/app/components/GoogleAnalytics";
import { Analytics } from "@vercel/analytics/next";
import { ThemeProvider } from "@/app/components/ThemeProvider";
import { ThemeAwareClerkProvider } from "@/app/components/ThemeAwareClerkProvider";
import { ThemeAwareToaster } from "@/app/components/ThemeAwareToaster";
import { SampledSpeedInsights } from "@/app/components/SampledSpeedInsights";
import { vercelAnalyticsEnabled, vercelWebAnalyticsEnabled } from "@/lib/analytics/vercel";
import { ThemeColorSync } from "@/app/components/ThemeColorSync";
import { ServiceWorkerRegistration } from "@/app/components/ServiceWorkerRegistration";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SessionWatcher } from "@/components/system/SessionWatcher";
import { Providers } from "@/app/providers";
import { ConsentMount } from "@/components/consent/ConsentMount.consent-off";
import { CONSENT_BAR, PWA_V3 } from "@/lib/p11/switches";
import { CONSENT_HINT_SCRIPT } from "@/lib/consent/hint";
import { PWA_HEAD_METADATA } from "@/lib/pwa/manifest";

// One theme colour; ThemeColorSync follows the app theme (H3). Never set
// maximumScale/userScalable or interactiveWidget (pinch-zoom must keep working).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FAF9F6",
};

export const metadata: Metadata = {
  metadataBase: new URL(BASE_URL),
  title: {
    default: "ReplayChess - Master Chess Through Legendary Games",
    template: "%s | ReplayChess",
  },
  description:
    "Replay iconic positions from famous chess games, test your calculation against the engine, and learn the strategic ideas behind memorable grandmaster moves.",
  openGraph: {
    title: "ReplayChess - Master Chess Through Legendary Games",
    description:
      "Replay iconic positions from famous chess games, test your calculation against the engine, and learn the strategic ideas behind memorable grandmaster moves.",
    url: BASE_URL,
    siteName: "ReplayChess",
    images: [
      {
        url: "/og-image.jpg",
        width: 1200,
        height: 630,
        alt: "ReplayChess - Master chess through legendary games",
      },
    ],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "ReplayChess - Master Chess Through Legendary Games",
    description:
      "Replay iconic positions from famous chess games, test your calculation against the engine, and learn the strategic ideas behind memorable grandmaster moves.",
    images: ["/og-image.jpg"],
  },
  alternates: {
    canonical: BASE_URL,
  },
  // fix-r14b item 6: the header's rule (production builds only).
  robots: robotsMetadata({ NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV, VERCEL_ENV: process.env.VERCEL_ENV }),
  // NEXT_PUBLIC_PWA_V3 builds link the v3 manifest (/app.webmanifest) and the opaque 180 px touch icon (WP-H).
  manifest: PWA_HEAD_METADATA.manifest,
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "ReplayChess",
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icons/icon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/icons/icon-192x192.png",
    apple: PWA_V3 ? PWA_HEAD_METADATA.icons.apple : "/icons/icon-384x384.png",
  },
  other: {
    // Directory ownership verification (directree.io claim)
    "directree-verify": "directree-verify=5514e531baeb842302968314b8bee9cd",
  },
};

export function RootDocument({
  children,
  fontClassName,
}: Readonly<{
  children: React.ReactNode;
  /** The next/font variables, from app/layout.tsx. */
  fontClassName: string;
}>) {
  return (
    <html
      lang="en"
      className={`light ${fontClassName}`}
      suppressHydrationWarning
    >
      <head>
        {/* A server-rendered chunk <script> that fails before webpack asks for its chunk is taken out of the document,
            so webpack loads the chunk again instead of waiting on the dead tag (lib/pwa/chunk-retry.ts). */}
        <script dangerouslySetInnerHTML={{ __html: CHUNK_SCRIPT_GUARD }} />
        {/* P11 seam: the cookie bar's room before the first paint, for a signed-out first visit (lib/consent/hint.ts). */}
        {CONSENT_BAR ? <script dangerouslySetInnerHTML={{ __html: CONSENT_HINT_SCRIPT }} /> : null}
        {/* Fonts loaded via next/font/google (self-hosted at build time) — no preconnect needed */}
        <link rel="dns-prefetch" href="https://img.clerk.com" />
        <link rel="preconnect" href="https://www.googletagmanager.com" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: safeJsonLd({
              "@context": "https://schema.org",
              "@type": "Organization",
              "@id": `${BASE_URL}/#organization`,
              name: "ReplayChess",
              url: BASE_URL,
              logo: `${BASE_URL}/chess-logo-bnw.png`,
              founder: {
                "@type": "Person",
                name: "Rohit Pandit",
                url: `${BASE_URL}/blog/author/rohit-pandit`,
              },
              sameAs: ["https://x.com/anaestheticdev"],
            }),
          }}
        />
        {process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_WIDGETS !== "0" && (
          <>
            {/* eslint-disable-next-line @next/next/no-sync-scripts -- dev-only widget, as in the pre-P11 root layout */}
            <script
              src="https://unpkg.com/react-scan/dist/auto.global.js"
              crossOrigin="anonymous"
            />
            {/* eslint-disable-next-line @next/next/no-sync-scripts -- dev-only widget, as in the pre-P11 root layout */}
            <script
              src="https://unpkg.com/react-grab/dist/index.global.js"
              crossOrigin="anonymous"
            />
            <script
              src="/pingchat-widget.js"
              data-site="chess-battle-turbo"
              data-owner="@rohit"
              data-convex-url="https://admired-yak-82.convex.cloud"
              data-position="bottom-right"
              data-color="#4ECDC4"
              data-greeting="Chat with other players!"
              defer
            ></script>
          </>
        )}
      </head>
      <body className="bg-cb-bg">
        <ThemeProvider>
          <ThemeAwareClerkProvider>
            {/* The tab's QueryClient (plan 5.4). Inside Clerk: SessionWatcher and UserSync read the session. */}
            <Providers sessionWatcher={<SessionWatcher />}>
              {/* P11 seam (inert while NEXT_PUBLIC_CONSENT_BAR is off): no Google Analytics before consent (D6). */}
              {CONSENT_BAR ? null : <GoogleAnalytics />}
              {/* /_vercel/* scripts exist only on Vercel deployments (lib/analytics/vercel.ts). */}
              {/* Web Analytics only where the Vercel project enables it (VERCEL_WEB_ANALYTICS=1): else its script 404s. */}
              {vercelWebAnalyticsEnabled() && <Analytics />}
              {vercelAnalyticsEnabled() && <SampledSpeedInsights />}
              <UserSync />
              <PostHogIdentify />
              <ThemeAwareToaster />
              <ThemeColorSync />
              <ServiceWorkerRegistration />
              <TooltipProvider>{children}</TooltipProvider>
              {/* P11 seam: the consent bar (WP-G), a variant point compiled only with NEXT_PUBLIC_CONSENT_BAR on. After
                  the page, so "Skip to Content" stays the first Tab stop on a first visit (verify-2 UI m3). */}
              <ConsentMount />
            </Providers>
          </ThemeAwareClerkProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
