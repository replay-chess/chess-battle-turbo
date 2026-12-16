import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppProviders } from "@/components/providers/AppProviders";
import { devRoutesEnabled } from "@/lib/env";
import { TITLE_TEMPLATE } from "@/lib/seo";

export const metadata: Metadata = {
  // The template passes on to the demos below (a plain string resets it: fix-r5 F10).
  title: { default: "Dev", template: TITLE_TEMPLATE },
  robots: { index: false, follow: false },
};

/**
 * `/dev/**` fails closed (SPEC D11): 404 unless devRoutesEnabled(). The demos use Clerk and TanStack Query: Phase 11's
 * <AppProviders> holds them once NEXT_PUBLIC_PUBLIC_V3 moves them out of the root (off: children only).
 */
export default function DevLayout({ children }: { children: React.ReactNode }) {
  if (!devRoutesEnabled()) notFound();
  return <AppProviders>{children}</AppProviders>;
}
