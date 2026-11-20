"use client";

// ClerkScope (phase-11 plan D2, §3 row `ThemeAwareClerkProvider`): the ClerkProvider of the layouts that need Clerk
// (AppProviders), with the appearance following the theme. The appearance only matters for Clerk's prebuilt
// components (the auth kill-switch fallback and steps we do not design). With NEXT_PUBLIC_PUBLIC_V3 off the root
// layout keeps app/components/ThemeAwareClerkProvider.tsx (today's tree, unchanged) and this is not mounted.
import { ClerkProvider } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import { getClerkAppearance } from "@/lib/clerk-theme";

export function ClerkScope({ children }: { children: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  return <ClerkProvider appearance={getClerkAppearance(resolvedTheme)}>{children}</ClerkProvider>;
}
