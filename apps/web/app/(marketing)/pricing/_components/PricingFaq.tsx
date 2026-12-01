"use client";

// The pricing questions (phase-11 plan S2 "FAQ"; boards V3Pricing `.faqg`, V3iPadPricing): the four SALES_FAQS as
// native `<details>/<summary>` in two columns (Enter/Space toggles, no script needed to read them). Opening one sends
// `pricing_faq_opened` with its id once per page view. Phones have no FAQ on their board (plan S2 P/A).
import { useRef } from "react";
import { SALES_FAQS } from "@/lib/billing/copy";
import { cn } from "@/lib/utils";

export function PricingFaq({ onOpen, className }: { onOpen?: (id: string) => void; className?: string }) {
  const sent = useRef(new Set<string>());
  return (
    <section aria-label="Pricing questions" className={cn("grid grid-cols-2 items-start gap-2", className)} data-testid="pricing-faq">
      {SALES_FAQS.map((faq) => (
        <details
          key={faq.id}
          data-faq={faq.id}
          className="group border border-cb-border bg-cb-surface px-4"
          onToggle={(e) => {
            if (!(e.currentTarget as HTMLDetailsElement).open || sent.current.has(faq.id)) return;
            sent.current.add(faq.id);
            onOpen?.(faq.id);
          }}
        >
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 font-medium [&::-webkit-details-marker]:hidden">
            {faq.question}
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          <p className="m-0 mb-3 text-cb-text-soft">{faq.answer}</p>
        </details>
      ))}
    </section>
  );
}
