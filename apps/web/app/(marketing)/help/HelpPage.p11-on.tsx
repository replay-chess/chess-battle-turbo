// `/help` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S8; board V3Help, states `default`, `no_results`). A variant
// point: compiled in place of ./HelpPage.p11-off.tsx by config/build/p11.mjs. Static page: the content is
// content/help.ts (31 answers incl. `fair-use`), rendered on the server into the search island's props and the
// FAQPage JSON-LD; the layout is _components/HelpView.tsx.
import { HELP_ANSWERS } from "@/content/help";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { HelpView } from "./_components/HelpView";

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": `${BASE_URL}/help#faq`,
  mainEntity: HELP_ANSWERS.map((a) => ({
    "@type": "Question",
    name: a.q,
    acceptedAnswer: { "@type": "Answer", text: a.a },
  })),
};

export function HelpPage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(faqJsonLd) }} />
      <HelpView />
    </>
  );
}
