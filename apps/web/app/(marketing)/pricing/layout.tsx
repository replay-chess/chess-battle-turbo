import { BASE_URL, createMetadata, safeJsonLd } from "@/lib/seo";
import { BILLING_PLANS, LIFETIME_PRODUCT, PLAN_NAME, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { AppProviders } from "@/components/providers/AppProviders";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { LEGACY_SALES_FAQS, SALES_FAQS } from "@/lib/billing/copy";
import type { Metadata } from "next";

const MONTHLY_PRICE = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY_PRICE = formatPrice(BILLING_PLANS.yearly.priceCents);
const LIFETIME_PRICE = formatPrice(LIFETIME_PRODUCT.priceCents);

// seo-r1: the description names all three prices (the lifetime purchase is on the page) in about 150 characters; the
// trial belongs to the two subscriptions only (lifetime has none).
const PRICING_DESCRIPTION = `AI chess coaching: ${MONTHLY_PRICE} a month or ${YEARLY_PRICE} a year with a ${TRIAL_DAYS}-day free trial, or ${LIFETIME_PRICE} once for life. Your Chess.com games analysed, your mistakes made into puzzles.`;

export const metadata: Metadata = createMetadata({
  title: "Chess Coaching Plans and Pricing",
  description: PRICING_DESCRIPTION,
  path: "/pricing",
});

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  // The questions the page shows: the v3 four (WP-A, lib/billing/copy.ts SALES_FAQS) or, switch off, today's list.
  mainEntity: (PUBLIC_V3 ? SALES_FAQS : LEGACY_SALES_FAQS).map((faq) => ({
    "@type": "Question",
    name: faq.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: faq.answer,
    },
  })),
};

// Offer names (phase-11 plan §3 row `app/pricing/layout.tsx`): the v3 site names the plan from PLAN_NAME and the
// interval ("Coaching Monthly", "Coaching Yearly", seo-r1: and the one-time "Coaching Lifetime" the page sells);
// NEXT_PUBLIC_PUBLIC_V3 off keeps today's names and today's two offers.
const OFFER_NAMES = PUBLIC_V3
  ? { monthly: `${PLAN_NAME} Monthly`, yearly: `${PLAN_NAME} Yearly`, lifetime: `${PLAN_NAME} ${LIFETIME_PRODUCT.label}` }
  : { monthly: "Player Monthly", yearly: "Player Yearly", lifetime: null };

const PRICING_URL = `${BASE_URL}/pricing`;

/** A subscription offer: the price per billing period (UN/CEFACT unit codes MON, ANN). */
function subscriptionOffer(name: string, priceCents: number, unitCode: "MON" | "ANN") {
  const price = (priceCents / 100).toFixed(2);
  return {
    "@type": "Offer",
    name,
    price,
    priceCurrency: "USD",
    priceSpecification: {
      "@type": "UnitPriceSpecification",
      price,
      priceCurrency: "USD",
      referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode },
    },
    availability: "https://schema.org/InStock",
    url: PRICING_URL,
  };
}

// seo-r1: the application node of the landing page (`/#application`, linked to the root Organization), with every
// price the page shows. No rating or review: the site has none to report.
const softwareAppJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "@id": `${BASE_URL}/#application`,
  name: "ReplayChess",
  url: BASE_URL,
  applicationCategory: "EducationalApplication",
  operatingSystem: "Any",
  offers: [
    subscriptionOffer(OFFER_NAMES.monthly, BILLING_PLANS.monthly.priceCents, "MON"),
    subscriptionOffer(OFFER_NAMES.yearly, BILLING_PLANS.yearly.priceCents, "ANN"),
    ...(OFFER_NAMES.lifetime
      ? [
          {
            "@type": "Offer",
            name: OFFER_NAMES.lifetime,
            price: (LIFETIME_PRODUCT.priceCents / 100).toFixed(2),
            priceCurrency: "USD",
            availability: "https://schema.org/InStock",
            url: PRICING_URL,
          },
        ]
      : []),
  ],
  publisher: { "@id": `${BASE_URL}/#organization` },
};

export default function PricingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Phase 11 (plan D2): the pricing page reads the session with clerk-js and starts checkout through TanStack Query, so
  // it mounts AppProviders (off: children only, the root's providers as today).
  return (
    <AppProviders>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(faqJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(softwareAppJsonLd) }}
      />
      {children}
    </AppProviders>
  );
}
