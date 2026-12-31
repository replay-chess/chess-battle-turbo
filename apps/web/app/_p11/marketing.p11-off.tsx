// The (marketing) layout body with NEXT_PUBLIC_PUBLIC_V3 OFF (the default; interface check R0.1). Owner WP0-SHELL.
// Children only: today's marketing pages draw their own legacy Navbar and Footer, under the root's providers.
// Variant point: a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./marketing.p11-on.tsx instead (config/build/p11.mjs).

export function MarketingLayoutBody({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
