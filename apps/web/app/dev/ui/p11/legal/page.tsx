// /dev/ui/p11/legal (phase-11 plan S10; allocation §1.1.4): the legal template with each document (V3Legal `doc`).
// Fails closed outside dev/test (app/dev/layout.tsx).
//   doc=terms|privacy|cookies|licenses
// The real pages are /terms, /privacy, /cookies and /licenses (static; e2e/specs/public/marketing.spec.ts).
import type { Metadata } from "next";
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { COOKIES } from "@/content/legal/cookies";
import { LICENSES } from "@/content/legal/licenses";
import { PRIVACY } from "@/content/legal/privacy";
import { TERMS } from "@/content/legal/terms";

export const metadata: Metadata = { title: "Legal Demo", robots: { index: false, follow: false } };

const DOCS = { terms: TERMS, privacy: PRIVACY, cookies: COOKIES, licenses: LICENSES } as const;
type SearchParams = Record<string, string | string[] | undefined>;

export default async function LegalDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const d = (await searchParams).doc;
  const key = (Array.isArray(d) ? d[0] : d) as keyof typeof DOCS | undefined;
  const doc = key && key in DOCS ? DOCS[key] : TERMS;
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text" data-testid="legal-demo" data-demo={`V3Legal.${doc.id}`}>
      <MarketingTopNav />
      <LegalLayout doc={doc} />
    </div>
  );
}
