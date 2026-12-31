// The chrome of a public page that has no v3 board of its own (`/blog/author/*`, `/blog/editorial-policy`), switch OFF:
// today's page exactly (the legacy Navbar and Footer, Clerk and TanStack Query through LegacyPublicPage). A variant
// point (config/build/p11.mjs): NEXT_PUBLIC_PUBLIC_V3=on compiles ./PublicPageChrome.p11-on.tsx in its place, so the
// v3 build never ships the legacy Navbar (FIX-1, verify-1 plan M4). lib/p11/variants.check.ts keeps the exports equal.
import { Footer } from "@/app/components/Footer";
import { Navbar } from "@/app/components/Navbar";
import { LegacyPublicPage } from "./LegacyPublicPage";

/** The page header's top padding: clears the fixed legacy Navbar. */
export const CHROME_HEADER_TOP: string = "pt-32 sm:pt-40";

export function PublicPageChrome({ breadcrumbLabel, children }: { breadcrumbLabel: string; children: React.ReactNode }) {
  return (
    <LegacyPublicPage>
      <div className="min-h-screen bg-cb-bg text-cb-text">
        <Navbar breadcrumbLabel={breadcrumbLabel} />
        {children}
        <Footer />
      </div>
    </LegacyPublicPage>
  );
}
