import { createMetadata, safeJsonLd } from "@/lib/seo";
import { BILLING_PLANS, PLAN_NAME, formatPrice } from "@/lib/billing/plans";
import { AppProviders } from "@/components/providers/AppProviders";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { LEGACY_SALES_FAQS, SALES_FAQS } from "@/lib/billing/copy";
import type { Metadata } from "next";

const MONTHLY_PRICE = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY_PRICE = formatPrice(BILLING_PLANS.yearly.priceCents);

export const metadata: Metadata = createMetadata({
  title: "Chess Training Plans and Pricing",
  description: `ReplayChess Coaching from ${MONTHLY_PRICE}/month or ${YEARLY_PRICE}/year: analysis of your Chess.com games, puzzles from your own mistakes, your Weakness Profile and an AI coach. Start with a 7-day free trial.`,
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
// interval ("Coaching Monthly", "Coaching Yearly"); NEXT_PUBLIC_PUBLIC_V3 off keeps today's names.
const OFFER_NAMES = PUBLIC_V3
  ? { monthly: `${PLAN_NAME} Monthly`, yearly: `${PLAN_NAME} Yearly` }
  : { monthly: "Player Monthly", yearly: "Player Yearly" };

const softwareAppJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "ReplayChess",
  applicationCategory: "GameApplication",
  operatingSystem: "Web",
  offers: [
    {
      "@type": "Offer",
      name: OFFER_NAMES.monthly,
      price: (BILLING_PLANS.monthly.priceCents / 100).toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: "https://www.playchess.tech/pricing",
    },
    {
      "@type": "Offer",
      name: OFFER_NAMES.yearly,
      price: (BILLING_PLANS.yearly.priceCents / 100).toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: "https://www.playchess.tech/pricing",
    },
  ],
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
