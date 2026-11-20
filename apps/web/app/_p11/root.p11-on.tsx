// The root document with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan D2, D3, D6, §3 rows `app/layout.tsx`). Owner WP0-SHELL.
//
// The root keeps only what every page needs: the theme, the consent root (NEXT_PUBLIC_CONSENT_BAR), the toaster,
// Speed Insights (20 %, cookieless, Vercel only) and the theme colour. Clerk, TanStack Query, UserSync, PostHog
// identify, the overlay host and the tooltip provider move to AppProviders in the layouts that need them (D2); Google
// Analytics, Vercel Web Analytics and the Clerk/GTM resource hints are gone (D6). The service worker keeps today's
// registration on every page (marketing pages included: NEXT_PUBLIC_PWA_V3's worker caches public documents); the
// `(app)` layout's AppSwBoot (WP-E) adds the per-user part. The pre-paint auth hint
// sets `html[data-rc-auth]` before the first paint, for pages that draw two chromes (D3, the root 404).
//
// Variant point: compiled in place of ./root.p11-off.tsx when NEXT_PUBLIC_PUBLIC_V3=on (config/build/p11.mjs);
// lib/p11/variants.check.ts keeps the two files' exports identical.
import type { Metadata, Viewport } from "next";
import { safeJsonLd, BASE_URL } from "@/lib/seo";
import { CHUNK_SCRIPT_GUARD } from "@/lib/pwa/chunk-retry";
import { ThemeProvider } from "@/app/components/ThemeProvider";
import { ThemeAwareToaster } from "@/app/components/ThemeAwareToaster";
import { SampledSpeedInsights } from "@/app/components/SampledSpeedInsights";
import { ThemeColorSync } from "@/app/components/ThemeColorSync";
import { ServiceWorkerRegistration } from "@/app/components/ServiceWorkerRegistration";
import { ConsentMount } from "@/components/consent/ConsentMount.consent-off";
import { vercelAnalyticsEnabled } from "@/lib/analytics/vercel";
import { AUTH_HINT_SCRIPT } from "@/lib/auth/auth-hint";
import { CONSENT_HINT_SCRIPT } from "@/lib/consent/hint";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { SITE_METADATA } from "@/lib/seo/site-metadata";

// The first paint follows the system scheme (plan §3 row `app/layout.tsx:33-37`); ThemeColorSync then follows the app
// theme as before. Never set maximumScale/userScalable or interactiveWidget (pinch-zoom must keep working).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF9F6" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

/** From lib/seo/site-metadata.ts (WP-B: the coaching positioning). */
export const metadata: Metadata = SITE_METADATA;

const ORGANIZATION_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": `${BASE_URL}/#organization`,
  name: "ReplayChess",
  url: BASE_URL,
  logo: `${BASE_URL}/chess-logo-bnw.png`,
  founder: { "@type": "Person", name: "Rohit Pandit", url: `${BASE_URL}/blog/author/rohit-pandit` },
  sameAs: ["https://x.com/anaestheticdev"],
};

/** Dev-only third-party widgets: `next dev` only, never in a production app env (plan §3 row `app/layout.tsx:128-149`). */
const DEV_WIDGETS =
  process.env.NODE_ENV === "development" &&
  process.env.NEXT_PUBLIC_DEV_WIDGETS !== "0" &&
  process.env.NEXT_PUBLIC_APP_ENV !== "production";

export function RootDocument({
  children,
  fontClassName,
}: Readonly<{
  children: React.ReactNode;
  /** The next/font variables, from app/layout.tsx. */
  fontClassName: string;
}>) {
  return (
    <html lang="en" className={`light ${fontClassName}`} suppressHydrationWarning>
      <head>
        {/* lib/pwa/chunk-retry.ts: a failed server-rendered chunk <script> is retried by webpack. */}
        <script dangerouslySetInnerHTML={{ __html: CHUNK_SCRIPT_GUARD }} />
        {/* lib/auth/auth-hint.ts: html[data-rc-auth] = "in" | "out" from Clerk's __client_uat cookie (display only). */}
        <script dangerouslySetInnerHTML={{ __html: AUTH_HINT_SCRIPT }} />
        {/* lib/consent/hint.ts: the cookie bar's room before the first paint, for a signed-out first visit. */}
        {CONSENT_BAR ? <script dangerouslySetInnerHTML={{ __html: CONSENT_HINT_SCRIPT }} /> : null}
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(ORGANIZATION_JSON_LD) }} />
        {DEV_WIDGETS && (
          <>
            {/* Dev-only tools that must run before React boots, so synchronous on purpose (never in a production build). */}
            {/* eslint-disable-next-line @next/next/no-sync-scripts */}
            <script src="https://unpkg.com/react-scan/dist/auto.global.js" crossOrigin="anonymous" />
            {/* eslint-disable-next-line @next/next/no-sync-scripts */}
            <script src="https://unpkg.com/react-grab/dist/index.global.js" crossOrigin="anonymous" />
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
          {vercelAnalyticsEnabled() && <SampledSpeedInsights />}
          <ThemeAwareToaster />
          <ThemeColorSync />
          {/* Today's registration of /sw.js (whatever config/pwa/p11.mjs built). WP-E's AppSwBoot posts the user to it. */}
          <ServiceWorkerRegistration />
          {children}
          {/* After the page: "Skip to Content" stays the first Tab stop on a first visit (verify-2 UI m3). */}
          <ConsentMount />
        </ThemeProvider>
      </body>
    </html>
  );
}
