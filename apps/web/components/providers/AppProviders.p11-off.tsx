// AppProviders, NEXT_PUBLIC_PUBLIC_V3 OFF (the default; phase-11 interface check R0.1, R0.3). Owner WP0-SHELL.
//
// Renders its children only: the root layout keeps today's ClerkProvider, QueryClientProvider, UserSync, PostHog
// identify and TooltipProvider (app/_p11/root.p11-off.tsx), so nothing is mounted twice and a layout that wraps its
// children in <AppProviders> renders exactly what it rendered before. A build with NEXT_PUBLIC_PUBLIC_V3=on compiles
// ./AppProviders.p11-on.tsx in place of this file (config/build/p11.mjs).

export function AppProviders({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
