"use client";

// The article rail's CTA (phase-11 plan S7): signed out → "Start 7-day free trial" → /pricing?source=blog:<slug>;
// signed in (the cookie hint, D3) and the post names a catalogue position → "Play This Position" →
// /play/legend/<positionSlug>; otherwise the trial CTA. The server render is the signed-out CTA (the static page knows
// no visitor), and the hint swaps it after hydration.
import Link from "next/link";
import { useAuthHint } from "@/components/marketing/AuthHint";
import { MKT_BTN_PRIMARY } from "@/components/marketing/styles";
import { track } from "@/lib/analytics/track";
import { cn } from "@/lib/utils";
import { railTarget } from "./format";

export function RailCta({ slug, positionSlug, trialDays, forceSignedIn }: { slug: string; positionSlug?: string; trialDays: number; forceSignedIn?: boolean }) {
  const hint = useAuthHint();
  const signedIn = forceSignedIn ?? hint.signedIn;
  const target = railTarget({ slug, positionSlug, signedIn, trialDays });
  return (
    <Link
      href={target.href}
      prefetch={false}
      data-testid="blog-rail-cta"
      data-target={target.kind}
      onClick={() => track("blog_rail_cta_clicked", { slug, signed_in: signedIn, target: target.kind })}
      className={cn(MKT_BTN_PRIMARY, "w-full px-4 py-2.5 text-center leading-[1.3] whitespace-normal")}
    >
      {target.label}
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </Link>
  );
}
