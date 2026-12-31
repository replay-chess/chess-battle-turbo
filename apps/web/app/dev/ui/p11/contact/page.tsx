// /dev/ui/p11/contact (phase-11 plan S9; allocation §1.1.4): the v3 contact page in every V3Contact state on the page's
// own view (the board's sample values; nothing is sent). Fails closed outside dev/test (app/dev/layout.tsx).
//   state=default|sending|sent|error|rate_limited
// The real page reaches every state through POST /api/contact on Postgres (e2e/specs/public/contact.spec.ts).
import type { Metadata } from "next";
import type { ContactFormState } from "@/app/(marketing)/contact/_components/ContactForm";
import { ContactView } from "@/app/(marketing)/contact/_components/ContactView";
import { MarketingTopNav } from "@/components/marketing/TopNav";

export const metadata: Metadata = { title: "Contact Demo", robots: { index: false, follow: false } };

const STATES: readonly ContactFormState[] = ["default", "sending", "sent", "error", "rate_limited"];
type SearchParams = Record<string, string | string[] | undefined>;

export default async function ContactDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = (await searchParams).state;
  const v = Array.isArray(s) ? s[0] : s;
  const state: ContactFormState = (STATES as readonly string[]).includes(v ?? "") ? (v as ContactFormState) : "default";
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text" data-testid="contact-demo" data-demo={`V3Contact.${state}`}>
      <MarketingTopNav />
      <ContactView demoState={state} />
    </div>
  );
}
