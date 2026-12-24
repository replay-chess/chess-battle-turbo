// `/` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S1; interface check R0.1, R0.3). A variant point: compiled in place
// of ./LandingPage.p11-off.tsx by config/build/p11.mjs, so an on-build ships none of the pre-v3 landing's client code
// (Navbar, Hero with motion, PricingSection) and an off-build none of this. Static: no request data is read, so the
// page is prerendered and served from the CDN (0 function invocations, D5).
//
// JSON-LD: `SoftwareApplication` (EducationalApplication, the offers "Coaching Monthly" / "Coaching Yearly" and the
// one-time "Coaching Lifetime" from the billing catalog, the trial in the description) linked to the root
// `Organization`, and the `WebSite` (seo-r1: name and URL only; no SearchAction, the site has no search results page).
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { BILLING_PLANS, LIFETIME_PRODUCT, PLAN_KEYS, PLAN_NAME } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { LandingView } from "./LandingView";

const softwareApplicationJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "@id": `${BASE_URL}/#application`,
  name: "ReplayChess",
  url: BASE_URL,
  description: `Chess coaching built from your own games: ReplayChess analyses your Chess.com games, finds the mistakes you keep making and turns them into daily puzzles. Starts with a ${TRIAL_DAYS}-day free trial.`,
  applicationCategory: "EducationalApplication",
  operatingSystem: "Any",
  offers: [
    ...PLAN_KEYS.map((key) => ({
      "@type": "Offer",
      name: `${PLAN_NAME} ${BILLING_PLANS[key].label}`,
      price: (BILLING_PLANS[key].priceCents / 100).toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: `${BASE_URL}/pricing`,
    })),
    {
      "@type": "Offer",
      name: `${PLAN_NAME} ${LIFETIME_PRODUCT.label}`,
      price: (LIFETIME_PRODUCT.priceCents / 100).toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: `${BASE_URL}/pricing`,
    },
  ],
  publisher: { "@id": `${BASE_URL}/#organization` },
};

const webSiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": `${BASE_URL}/#website`,
  name: "ReplayChess",
  url: BASE_URL,
  publisher: { "@id": `${BASE_URL}/#organization` },
};

export function LandingPage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(webSiteJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(softwareApplicationJsonLd) }} />
      <LandingView />
    </>
  );
}
