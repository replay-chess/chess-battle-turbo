// `/` with NEXT_PUBLIC_PUBLIC_V3 OFF (the default; phase-11 interface check R0.1, R0.2): today's landing, unchanged, in
// LegacyPublicPage. A variant point (R0.3): an on-build compiles ./LandingPage.p11-on.tsx instead (config/build/p11.mjs),
// so the v3 page ships none of this file's client code. Deleted with the legacy marketing components in the post-flip
// cleanup.
import Hero from "@/app/components/Hero";
import { HowToPlay } from "@/app/components/HowToPlay";
import { Navbar } from "@/app/components/Navbar";
import { AgadmatorFeature } from "@/app/components/AgadmatorFeature";
import { Footer } from "@/app/components/Footer";
import { PricingSection } from "@/app/components/PricingSection";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { BILLING_PLANS, PLAN_KEYS, PLAN_NAME } from "@/lib/billing/plans";
import { LegacyPublicPage } from "@/components/marketing/LegacyPublicPage";

// Mirrors the offers published on /pricing so the two never drift.
const planOffers = PLAN_KEYS.map((key) => ({
  "@type": "Offer",
  name: `${PLAN_NAME} ${BILLING_PLANS[key].label}`,
  price: (BILLING_PLANS[key].priceCents / 100).toFixed(2),
  priceCurrency: "USD",
  availability: "https://schema.org/InStock",
  url: `${BASE_URL}/pricing`,
}));

const webAppJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  "@id": `${BASE_URL}/#application`,
  name: "ReplayChess",
  url: BASE_URL,
  description:
    "Replay iconic chess positions from history's greatest games, test your calculation, and learn the plans behind memorable moves.",
  applicationCategory: "GameApplication",
  operatingSystem: "Any",
  offers: planOffers,
  publisher: {
    "@id": `${BASE_URL}/#organization`,
  },
};

function Home() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webAppJsonLd) }}
      />
      <Navbar />
      <div className="w-full bg-cb-bg text-cb-text">
        <div className="h-screen w-full">
          <Hero />
        </div>
        <HowToPlay />
        <AgadmatorFeature />
        <PricingSection />
        <Footer />
      </div>
    </>
  );
}

export function LandingPage() {
  return (
    <LegacyPublicPage>
      <Home />
    </LegacyPublicPage>
  );
}
