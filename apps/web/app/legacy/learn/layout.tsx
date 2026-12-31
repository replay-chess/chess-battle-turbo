// /learn/* (the legacy learn articles; P8 redirects /learn to /legends). The pages draw the legacy Navbar, which uses
// Clerk: Phase 11's <AppProviders> holds Clerk and TanStack Query once NEXT_PUBLIC_PUBLIC_V3 moves them out of the
// root layout (plan D2); off, it renders its children only (today's tree).
import { AppProviders } from "@/components/providers/AppProviders";

export default function LearnLayout({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
