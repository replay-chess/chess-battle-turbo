// /analysis/* (the legacy analysis page, P3 H3/H4). Its client page uses Clerk and TanStack Query; Phase 11's
// <AppProviders> holds them once NEXT_PUBLIC_PUBLIC_V3 moves them out of the root layout (plan D2); off, it renders its
// children only (today's tree). The P3 layout under [gameId] is unchanged.
import { AppProviders } from "@/components/providers/AppProviders";

export default function AnalysisRootLayout({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
