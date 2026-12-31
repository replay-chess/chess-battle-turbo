// /dev/ui/p11/help (phase-11 plan S8; allocation §1.1.4): the v3 Help center in both V3Help states on the page's own
// view and the real content (content/help.ts). Fails closed outside dev/test (app/dev/layout.tsx).
//   state=default|no_results   (no_results starts with the board's query "refund to paypal")
// The real page reaches both: `/help` and typing a query with no answer (e2e/specs/public/marketing.spec.ts).
import type { Metadata } from "next";
import { HelpView } from "@/app/(marketing)/help/_components/HelpView";
import { MarketingTopNav } from "@/components/marketing/TopNav";

export const metadata: Metadata = { title: "Help Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function HelpDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = (await searchParams).state;
  const state = (Array.isArray(s) ? s[0] : s) === "no_results" ? "no_results" : "default";
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text" data-testid="help-demo" data-demo={`V3Help.${state}`}>
      <MarketingTopNav />
      <HelpView initialQuery={state === "no_results" ? "refund to paypal" : undefined} demo />
    </div>
  );
}
