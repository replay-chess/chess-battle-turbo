import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppProviders } from "@/components/providers/AppProviders";
import { devRoutesEnabled } from "@/lib/env";

export const metadata: Metadata = {
  title: "Dev",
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
